import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import {
  bankTransferPayments,
  marketplaceOrderLines,
  marketplaceOrders,
  paystackPayments,
} from "../drizzle/schema";
import { getDb } from "./db";
import { fromMinorUnits, toMinorUnits } from "./finance/money";
import { confirmOrderPaymentInTransaction } from "./portalDb";
import { getOrderPayableAmount } from "./marketplaceLogistics";
import {
  createBankTransferReceiptDownloadUrl,
  deleteBankTransferReceipt,
  sanitizeReceiptFileName,
  uploadBankTransferReceipt,
} from "./r2Storage";
import {
  releaseCheckoutHoldInTransaction,
  type MarketplaceTransaction,
} from "./marketplaceCheckout";
import { hashBankTransferAccessToken } from "./bankTransferConfig";

const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;

type ReceiptInput = {
  bytes: Buffer;
  contentType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  fileName: string;
};

function dbOrThrow() {
  return getDb().then(db => {
    if (!db) throw new Error("The bank transfer database is not available.");
    return db;
  });
}

function tokenMatches(storedHash: string, accessToken: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(accessToken)) return false;
  const expected = Buffer.from(storedHash, "hex");
  const supplied = Buffer.from(hashBankTransferAccessToken(accessToken), "hex");
  return (
    expected.length === supplied.length && timingSafeEqual(expected, supplied)
  );
}

function validateReceipt(receipt: ReceiptInput) {
  if (
    receipt.bytes.length === 0 ||
    receipt.bytes.length > MAX_RECEIPT_BYTES
  ) {
    throw new Error("Receipt must be no larger than 4 MiB.");
  }
  const bytes = receipt.bytes;
  const valid =
    (receipt.contentType === "image/jpeg" &&
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff) ||
    (receipt.contentType === "image/png" &&
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      )) ||
    (receipt.contentType === "image/webp" &&
      bytes.length >= 12 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP") ||
    (receipt.contentType === "application/pdf" &&
      bytes.subarray(0, 5).toString("ascii") === "%PDF-");
  if (!valid) throw new Error("Receipt content does not match its file type.");
}

async function findAuthorizedTransfer(
  transferReference: string,
  accessToken: string,
) {
  const db = await dbOrThrow();
  const result = (
    await db
      .select({ payment: bankTransferPayments, order: marketplaceOrders })
      .from(bankTransferPayments)
      .innerJoin(
        marketplaceOrders,
        eq(bankTransferPayments.orderId, marketplaceOrders.id),
      )
      .where(eq(bankTransferPayments.transferReference, transferReference))
      .limit(1)
  )[0];
  if (!result || !tokenMatches(result.payment.customerAccessTokenHash, accessToken)) {
    throw new Error("Bank transfer access details are invalid.");
  }
  return result;
}

export async function getBankTransferStatus(
  transferReference: string,
  accessToken: string,
) {
  const { payment, order } = await findAuthorizedTransfer(
    transferReference,
    accessToken,
  );
  return {
    transferReference: payment.transferReference,
    status: payment.status,
    expectedAmount: fromMinorUnits(payment.expectedAmount, payment.currency),
    currency: payment.currency,
    customerNotifiedAt: payment.customerNotifiedAt,
    reservationExpiresAt: payment.reservationExpiresAt,
    orderRef: order.orderRef,
  };
}

export async function notifyBankTransfer(
  transferReference: string,
  accessToken: string,
  receipt?: ReceiptInput,
) {
  const initial = await findAuthorizedTransfer(transferReference, accessToken);
  const now = new Date();
  if (initial.payment.status === "verified") {
    return { status: "verified" as const };
  }
  if (
    initial.payment.status === "expired" ||
    initial.order.status !== "payment_pending" ||
    initial.order.paymentStatus !== "pending"
  ) {
    return { status: "expired" as const };
  }
  const holdExpired = initial.payment.reservationExpiresAt <= now;
  if (receipt && !holdExpired) validateReceipt(receipt);

  const uploaded = receipt && !holdExpired
    ? await uploadBankTransferReceipt(
        initial.order.id,
        receipt.bytes,
        receipt.contentType,
        receipt.fileName,
      )
    : undefined;
  const db = await dbOrThrow();
  let result: {
    status: "customer_notified" | "verified" | "expired";
    previousReceiptStorageKey?: string | null;
  };
  try {
    result = await db.transaction(async tx => {
      const order = (
        await tx
          .select()
          .from(marketplaceOrders)
          .where(eq(marketplaceOrders.id, initial.order.id))
          .limit(1)
          .for("update")
      )[0];
      const payment = (
        await tx
          .select()
          .from(bankTransferPayments)
          .where(eq(bankTransferPayments.id, initial.payment.id))
          .limit(1)
          .for("update")
      )[0];
      if (
        !order ||
        !payment ||
        !tokenMatches(payment.customerAccessTokenHash, accessToken)
      ) {
        throw new Error("Bank transfer access details are invalid.");
      }
      const transactionNow = new Date();
      if (payment.status === "verified" && order.status === "funded") {
        return { status: "verified" as const };
      }
      if (
        payment.status === "expired" ||
        payment.reservationExpiresAt <= transactionNow ||
        order.status !== "payment_pending" ||
        order.paymentStatus !== "pending"
      ) {
        if (
          order.status === "payment_pending" &&
          order.paymentStatus === "pending" &&
          order.stockReservedAt
        ) {
          await releaseCheckoutHoldInTransaction(tx, order, transactionNow);
        } else if (payment.status !== "expired") {
          await tx
            .update(bankTransferPayments)
            .set({ status: "expired" })
            .where(eq(bankTransferPayments.id, payment.id));
        }
        return { status: "expired" as const };
      }
      if (order.paymentProvider !== "bank_transfer") {
        throw new Error("This order belongs to a different payment provider.");
      }
      const previousReceiptStorageKey = payment.receiptStorageKey;
      await tx
        .update(bankTransferPayments)
        .set({
          status: "customer_notified",
          customerNotifiedAt: transactionNow,
          ...(uploaded
            ? {
                receiptStorageKey: uploaded.key,
                receiptFileName: uploaded.fileName,
              }
            : {}),
        })
        .where(eq(bankTransferPayments.id, payment.id));
      return {
        status: "customer_notified" as const,
        previousReceiptStorageKey,
      };
    });
  } catch (error) {
    if (uploaded) await deleteBankTransferReceipt(uploaded.key);
    throw error;
  }
  if (uploaded && result.status !== "customer_notified") {
    await deleteBankTransferReceipt(uploaded.key);
  }
  if (
    uploaded &&
    result.status === "customer_notified" &&
    result.previousReceiptStorageKey &&
    result.previousReceiptStorageKey !== uploaded.key
  ) {
    try {
      await deleteBankTransferReceipt(result.previousReceiptStorageKey);
    } catch (error) {
      console.error(
        "[BankTransfer] Failed to delete replaced transfer receipt:",
        error,
      );
    }
  }
  return result;
}

export async function adminBankTransferPayments(input: {
  page: number;
  pageSize: number;
  search?: string;
  status?: "pending" | "customer_notified" | "verified" | "rejected" | "expired";
}) {
  const db = await dbOrThrow();
  const search = input.search?.trim();
  const pattern = search ? `%${search}%` : undefined;
  const where = and(
    input.status ? eq(bankTransferPayments.status, input.status) : undefined,
    pattern
      ? or(
          like(bankTransferPayments.transferReference, pattern),
          like(marketplaceOrders.orderRef, pattern),
          like(marketplaceOrders.buyerName, pattern),
          like(marketplaceOrders.buyerEmail, pattern),
        )
      : undefined,
  );
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(bankTransferPayments)
    .innerJoin(
      marketplaceOrders,
      eq(bankTransferPayments.orderId, marketplaceOrders.id),
    )
    .where(where);
  const records = await db
    .select({
      id: bankTransferPayments.id,
      transferReference: bankTransferPayments.transferReference,
      expectedAmount: bankTransferPayments.expectedAmount,
      currency: bankTransferPayments.currency,
      paymentStatus: bankTransferPayments.status,
      customerNotifiedAt: bankTransferPayments.customerNotifiedAt,
      receiptFileName: bankTransferPayments.receiptFileName,
      reservationExpiresAt: bankTransferPayments.reservationExpiresAt,
      verifiedAt: bankTransferPayments.verifiedAt,
      verifiedByAdminId: bankTransferPayments.verifiedByAdminId,
      rejectionReason: bankTransferPayments.rejectionReason,
      orderId: marketplaceOrders.id,
      orderRef: marketplaceOrders.orderRef,
      buyerName: marketplaceOrders.buyerName,
      buyerEmail: marketplaceOrders.buyerEmail,
      buyerPhone: marketplaceOrders.buyerPhone,
      deliveryLocation: marketplaceOrders.deliveryLocation,
      mode: marketplaceOrders.mode,
      investmentAmount: marketplaceOrders.investmentAmount,
      logisticsFee: marketplaceOrders.logisticsFee,
      orderStatus: marketplaceOrders.status,
      orderPaymentStatus: marketplaceOrders.paymentStatus,
    })
    .from(bankTransferPayments)
    .innerJoin(
      marketplaceOrders,
      eq(bankTransferPayments.orderId, marketplaceOrders.id),
    )
    .where(where)
    .orderBy(desc(bankTransferPayments.createdAt), desc(bankTransferPayments.id))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize);
  const orderIds = records.map(record => record.orderId);
  const items = orderIds.length
    ? await db
        .select({
          orderId: marketplaceOrderLines.orderId,
          title: marketplaceOrderLines.titleSnapshot,
          quantity: marketplaceOrderLines.quantity,
          unitPrice: marketplaceOrderLines.unitPrice,
          lineAmount: marketplaceOrderLines.lineAmount,
        })
        .from(marketplaceOrderLines)
        .where(inArray(marketplaceOrderLines.orderId, orderIds))
    : [];
  const itemsByOrder = new Map<
    number,
    Array<{
      title: string;
      quantity: number;
      unitPrice: string;
      lineAmount: string;
    }>
  >();
  for (const item of items) {
    const orderItems = itemsByOrder.get(item.orderId) ?? [];
    orderItems.push({
      title: item.title,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineAmount: item.lineAmount,
    });
    itemsByOrder.set(item.orderId, orderItems);
  }
  return {
    rows: records.map(record => ({
      ...record,
      expectedAmount: fromMinorUnits(record.expectedAmount, record.currency),
      payableAmount: fromMinorUnits(record.expectedAmount, record.currency),
      items: itemsByOrder.get(record.orderId) ?? [],
    })),
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function verifyBankTransferPayment(
  paymentId: number,
  adminId: number,
) {
  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const initial = (
      await tx
        .select()
        .from(bankTransferPayments)
        .where(eq(bankTransferPayments.id, paymentId))
        .limit(1)
    )[0];
    if (!initial) throw new Error("Bank transfer payment not found.");
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, initial.orderId))
        .limit(1)
        .for("update")
    )[0];
    const payment = (
      await tx
        .select()
        .from(bankTransferPayments)
        .where(eq(bankTransferPayments.id, paymentId))
        .limit(1)
        .for("update")
    )[0];
    if (!order || !payment) throw new Error("Bank transfer payment not found.");
    if (
      payment.status === "verified" &&
      order.status === "funded" &&
      order.paymentProvider === "bank_transfer"
    ) {
      return { status: "verified" as const, alreadyVerified: true };
    }
    if (
      order.paymentProvider !== "bank_transfer" ||
      order.status !== "payment_pending" ||
      order.paymentStatus !== "pending"
    ) {
      throw new Error("This order cannot be verified as a bank transfer.");
    }
    const now = new Date();
    if (
      payment.reservationExpiresAt <= now ||
      !order.stockReservedAt ||
      !order.paymentExpiresAt ||
      order.paymentExpiresAt <= now
    ) {
      if (order.stockReservedAt) {
        await releaseCheckoutHoldInTransaction(tx, order, now);
      } else {
        await tx
          .update(bankTransferPayments)
          .set({ status: "expired" })
          .where(eq(bankTransferPayments.id, payment.id));
      }
      return { status: "expired" as const, alreadyVerified: false };
    }
    if (
      payment.status !== "pending" &&
      payment.status !== "customer_notified"
    ) {
      throw new Error("This bank transfer is not eligible for verification.");
    }
    const expectedAmount = toMinorUnits(
      getOrderPayableAmount(order.investmentAmount, order.logisticsFee),
      "NGN",
    );
    if (
      payment.currency !== "NGN" ||
      payment.expectedAmount !== expectedAmount
    ) {
      throw new Error("The expected bank transfer amount does not match the order.");
    }
    await confirmOrderPaymentInTransaction(tx, order, now, "bank_transfer");
    await tx
      .update(bankTransferPayments)
      .set({
        status: "verified",
        verifiedAt: now,
        verifiedByAdminId: adminId,
      })
      .where(eq(bankTransferPayments.id, payment.id));
    return { status: "verified" as const, alreadyVerified: false };
  });
}

export async function rejectBankTransferPayment(
  paymentId: number,
  adminId: number,
  reason: string,
) {
  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const initial = (
      await tx
        .select()
        .from(bankTransferPayments)
        .where(eq(bankTransferPayments.id, paymentId))
        .limit(1)
    )[0];
    if (!initial) throw new Error("Bank transfer payment not found.");
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, initial.orderId))
        .limit(1)
        .for("update")
    )[0];
    const payment = (
      await tx
        .select()
        .from(bankTransferPayments)
        .where(eq(bankTransferPayments.id, paymentId))
        .limit(1)
        .for("update")
    )[0];
    if (!order || !payment) throw new Error("Bank transfer payment not found.");
    if (
      order.paymentProvider !== "bank_transfer" ||
      order.status !== "payment_pending" ||
      order.paymentStatus !== "pending" ||
      payment.status === "verified" ||
      payment.status === "expired"
    ) {
      throw new Error("This bank transfer cannot be rejected.");
    }
    const now = new Date();
    if (payment.reservationExpiresAt <= now) {
      if (order.stockReservedAt) {
        await releaseCheckoutHoldInTransaction(tx, order, now);
      } else {
        await tx
          .update(bankTransferPayments)
          .set({ status: "expired" })
          .where(eq(bankTransferPayments.id, payment.id));
      }
      return { status: "expired" as const };
    }
    await tx
      .update(bankTransferPayments)
      .set({
        status: "rejected",
        rejectedAt: now,
        rejectedByAdminId: adminId,
        rejectionReason: reason,
      })
      .where(eq(bankTransferPayments.id, payment.id));
    return { status: "rejected" as const };
  });
}

export async function getBankTransferReceiptDownload(paymentId: number) {
  const db = await dbOrThrow();
  const payment = (
    await db
      .select({
        receiptStorageKey: bankTransferPayments.receiptStorageKey,
        receiptFileName: bankTransferPayments.receiptFileName,
      })
      .from(bankTransferPayments)
      .where(eq(bankTransferPayments.id, paymentId))
      .limit(1)
  )[0];
  if (!payment?.receiptStorageKey || !payment.receiptFileName) {
    throw new Error("No receipt was provided for this transfer.");
  }
  return {
    fileName: sanitizeReceiptFileName(payment.receiptFileName),
    url: await createBankTransferReceiptDownloadUrl(
      payment.receiptStorageKey,
      payment.receiptFileName,
    ),
  };
}
