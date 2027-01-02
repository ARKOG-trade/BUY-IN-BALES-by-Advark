import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import {
  bankTransferPayments,
  customerRetailerPartnerships,
  marketplaceOrderLines,
  marketplaceOrders,
  paystackPayments,
  reserveAllocations,
  retailerOrderAllocations,
} from "../drizzle/schema";
import { getDb } from "./db";
import { fromMinorUnits, toMinorUnits } from "./finance/money";
import {
  activatePartnerAllocationInTransaction,
  ensureCheckoutHoldInTransaction,
  releaseCheckoutHoldInTransaction,
  type MarketplaceTransaction,
} from "./marketplaceCheckout";
import { addCalendarMonths } from "./portalDb";
import { getOrderPayableAmount } from "./marketplaceLogistics";

type PaystackKeys = { secretKey: string };
type PaystackPayload = {
  status?: boolean;
  message?: string;
  data?: {
    status?: string;
    reference?: string;
    amount?: number | string;
    currency?: string;
    id?: number | string;
    paid_at?: string;
    authorization_url?: string;
    access_code?: string;
  };
};

function getPaystackKeys(): PaystackKeys {
  const mode = process.env.PAYSTACK_MODE;
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (mode !== "test" && mode !== "live") {
    throw new Error("PAYSTACK_MODE must be explicitly set to test or live.");
  }
  const expectedPrefix = mode === "test" ? "sk_test_" : "sk_live_";
  if (!secretKey?.startsWith(expectedPrefix)) {
    throw new Error(`PAYSTACK_SECRET_KEY must begin with ${expectedPrefix}.`);
  }
  return { secretKey };
}

export function verifyPaystackWebhookSignature(
  body: Buffer,
  signature: string | undefined,
) {
  const { secretKey } = getPaystackKeys();
  if (!signature || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  const expected = createHmac("sha512", secretKey).update(body).digest();
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function getPaystackCallbackUrl(request: {
  protocol: string;
  get(name: string): string | undefined;
}) {
  const configuredOrigin = process.env.APP_URL;
  const isProduction = process.env.NODE_ENV === "production";
  if (isProduction && !configuredOrigin) {
    throw new Error("APP_URL must be configured for Paystack callbacks.");
  }
  const origin =
    configuredOrigin ??
    `${request.protocol}://${request.get("host") ?? ""}`;
  let baseUrl: URL;
  try {
    baseUrl = new URL(origin);
  } catch {
    throw new Error("Paystack callback URL is not configured correctly.");
  }
  if (
    (baseUrl.protocol !== "https:" && baseUrl.protocol !== "http:") ||
    !baseUrl.hostname ||
    baseUrl.username ||
    baseUrl.password ||
    (isProduction && baseUrl.protocol !== "https:")
  ) {
    throw new Error("Paystack callback URL is not configured correctly.");
  }
  return new URL("/api/paystack/callback", baseUrl).toString();
}

async function paystackRequest(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
) {
  const { secretKey } = getPaystackKeys();
  const response = await fetch(`https://api.paystack.co${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let payload: PaystackPayload;
  try {
    payload = (await response.json()) as PaystackPayload;
  } catch {
    throw new Error("Paystack returned an unreadable response.");
  }
  if (!response.ok || payload.status !== true || !payload.data) {
    throw new Error("Paystack could not complete the payment request.");
  }
  return payload.data;
}

function parseMinorUnits(value: number | string | undefined) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

function parseTransactionId(value: number | string | undefined) {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return null;
}

async function getLockedPayment(
  tx: MarketplaceTransaction,
  paymentId: number,
) {
  return (
    await tx
      .select()
      .from(paystackPayments)
      .where(eq(paystackPayments.id, paymentId))
      .limit(1)
      .for("update")
  )[0];
}

async function setPaymentException(
  paymentId: number,
  status: "refund_required" | "reconciliation_required",
  transactionId: string | null,
  paidAt: Date,
) {
  const db = await getDb();
  if (!db) throw new Error("The payment database is not available.");
  return db.transaction(async tx => {
    const initial = (
      await tx
        .select()
        .from(paystackPayments)
        .where(eq(paystackPayments.id, paymentId))
        .limit(1)
    )[0];
    if (!initial) throw new Error("The payment attempt was not found.");
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, initial.orderId))
        .limit(1)
        .for("update")
    )[0];
    if (!order) throw new Error("The payment order was not found.");
    const payment = await getLockedPayment(tx, paymentId);
    if (!payment) throw new Error("The payment attempt was not found.");
    if (payment.status === "successful") {
      return { status: "successful" as const, orderRef: order.orderRef };
    }
    const existingTransaction = transactionId
      ? (
          await tx
            .select({ id: paystackPayments.id })
            .from(paystackPayments)
            .where(
              and(
                eq(paystackPayments.transactionId, transactionId),
                ne(paystackPayments.id, paymentId),
              ),
            )
            .limit(1)
        )[0]
      : undefined;
    const needsRefund =
      order.status === "funded" ||
      payment.status !== "initialized" ||
      !order.stockReservedAt ||
      !order.paymentExpiresAt ||
      order.paymentExpiresAt <= new Date();
    const finalStatus = needsRefund ? "refund_required" : status;
    await tx
      .update(paystackPayments)
      .set({
        status: finalStatus,
        transactionId:
          payment.transactionId ??
          (existingTransaction ? null : transactionId),
        ...(existingTransaction && transactionId
          ? { observedTransactionId: transactionId }
          : {}),
        paidAt,
      })
      .where(eq(paystackPayments.id, paymentId));
    return {
      status: finalStatus,
      orderRef: order.orderRef,
    };
  });
}

async function recordTerminalFailure(
  paymentId: number,
  failureStatus: "failed" | "expired" = "failed",
) {
  const db = await getDb();
  if (!db) throw new Error("The payment database is not available.");
  await db.transaction(async tx => {
    const initial = (
      await tx
        .select()
        .from(paystackPayments)
        .where(eq(paystackPayments.id, paymentId))
        .limit(1)
    )[0];
    if (!initial) throw new Error("The payment attempt was not found.");
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, initial.orderId))
        .limit(1)
        .for("update")
    )[0];
    if (!order) return;
    const payment = await getLockedPayment(tx, paymentId);
    if (!payment || payment.status !== "initialized") return;
    if (
      order.paymentProvider !== "bank_transfer" &&
      order.status !== "funded" &&
      order.paymentStatus !== "confirmed"
    ) {
      await releaseCheckoutHoldInTransaction(tx, order, new Date());
    }
    await tx
      .update(paystackPayments)
      .set({ status: failureStatus })
      .where(eq(paystackPayments.id, paymentId));
  });
}

export async function initializePaystackPayment(
  orderRef: string,
  callbackUrl: string,
) {
  getPaystackKeys();
  const db = await getDb();
  if (!db) throw new Error("The payment database is not available.");
  const reference = `bib_${randomBytes(24).toString("hex")}`;
  const now = new Date();
  const payment = await db.transaction(async tx => {
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.orderRef, orderRef))
        .limit(1)
        .for("update")
    )[0];
    if (!order) throw new Error("Order not found.");
    if (order.status !== "payment_pending" || order.paymentStatus !== "pending") {
      throw new Error("This order is no longer awaiting payment.");
    }
    if (order.paymentProvider !== "paystack") {
      throw new Error("This order belongs to a different payment provider.");
    }
    const bankTransfer = (
      await tx
        .select({ id: bankTransferPayments.id })
        .from(bankTransferPayments)
        .where(eq(bankTransferPayments.orderId, order.id))
        .limit(1)
        .for("update")
    )[0];
    if (bankTransfer) {
      throw new Error("This order belongs to a different payment provider.");
    }
    const unresolvedSuccessfulPayment = (
      await tx
        .select({ id: paystackPayments.id })
        .from(paystackPayments)
        .where(
          and(
            eq(paystackPayments.orderId, order.id),
            inArray(paystackPayments.status, [
              "refund_required",
              "reconciliation_required",
            ]),
          ),
        )
        .limit(1)
        .for("update")
    )[0];
    if (unresolvedSuccessfulPayment) {
      throw new Error(
        "A prior payment requires review before retrying checkout.",
      );
    }
    await ensureCheckoutHoldInTransaction(tx, order, now);
    const activeAttempt = (
      await tx
        .select({ id: paystackPayments.id })
        .from(paystackPayments)
        .where(
          and(
            eq(paystackPayments.orderId, order.id),
            eq(paystackPayments.status, "initialized"),
          ),
        )
        .limit(1)
        .for("update")
    )[0];
    if (activeAttempt) {
      throw new Error("A payment attempt is already active for this order.");
    }
    await tx
      .update(marketplaceOrders)
      .set({ paymentProvider: "paystack" })
      .where(eq(marketplaceOrders.id, order.id));

    const amount = toMinorUnits(
      getOrderPayableAmount(order.investmentAmount, order.logisticsFee),
      "NGN",
    );
    const numericAmount = Number(amount);
    if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0) {
      throw new Error("Order amount is outside Paystack's supported range.");
    }
    await tx.insert(paystackPayments).values({
      orderId: order.id,
      reference,
      amount,
      currency: "NGN",
      status: "initialized",
    });
    const created = (
      await tx
        .select()
        .from(paystackPayments)
        .where(eq(paystackPayments.reference, reference))
        .limit(1)
    )[0];
    if (!created) throw new Error("Could not save the Paystack payment attempt.");
    return { payment: created, email: order.buyerEmail, numericAmount, orderRef };
  });

  try {
    const data = await paystackRequest("POST", "/transaction/initialize", {
      email: payment.email,
      amount: payment.numericAmount,
      currency: "NGN",
      reference,
      callback_url: callbackUrl,
    });
    const authorizationUrl = data.authorization_url;
    const accessCode = data.access_code;
    if (
      typeof authorizationUrl !== "string" ||
      typeof accessCode !== "string" ||
      !authorizationUrl ||
      !accessCode ||
      data.reference !== reference
    ) {
      throw new Error("Paystack returned incomplete checkout details.");
    }
    const authUrl = new URL(authorizationUrl);
    if (
      authUrl.protocol !== "https:" ||
      authUrl.hostname !== "checkout.paystack.com"
    ) {
      throw new Error("Paystack returned an invalid checkout URL.");
    }
    await db.transaction(async tx => {
      const order = (
        await tx
          .select()
          .from(marketplaceOrders)
          .where(eq(marketplaceOrders.id, payment.payment.orderId))
          .limit(1)
          .for("update")
      )[0];
      const lockedPayment = await getLockedPayment(tx, payment.payment.id);
      if (
        !order ||
        order.status !== "payment_pending" ||
        order.paymentStatus !== "pending" ||
        !order.stockReservedAt ||
        !order.paymentExpiresAt ||
        order.paymentExpiresAt <= new Date() ||
        lockedPayment?.status !== "initialized"
      ) {
        throw new Error("The checkout hold expired during initialization.");
      }
      await tx
        .update(paystackPayments)
        .set({ authorizationUrl, accessCode })
        .where(
          and(
            eq(paystackPayments.id, payment.payment.id),
            eq(paystackPayments.status, "initialized"),
          ),
        );
    });
    return {
      authorizationUrl,
      orderRef: payment.orderRef,
      paymentReference: reference,
    };
  } catch {
    await recordTerminalFailure(payment.payment.id);
    throw new Error("Paystack could not initialize payment. Please retry.");
  }
}

export async function verifyPaystackPayment(reference: string) {
  if (!reference || reference.length > 100) {
    throw new Error("Payment reference is invalid.");
  }
  getPaystackKeys();
  const db = await getDb();
  if (!db) throw new Error("The payment database is not available.");
  const payment = (
    await db
      .select()
      .from(paystackPayments)
      .where(eq(paystackPayments.reference, reference))
      .limit(1)
  )[0];
  if (!payment) throw new Error("Payment reference not found.");
  if (payment.status === "successful") {
    const order = (
      await db
        .select({
          orderRef: marketplaceOrders.orderRef,
          paymentProvider: marketplaceOrders.paymentProvider,
        })
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, payment.orderId))
        .limit(1)
    )[0];
    if (
      order?.paymentProvider &&
      order.paymentProvider !== "paystack"
    ) {
      return {
        status: "refund_required" as const,
        orderRef: order.orderRef,
      };
    }
    return { status: payment.status, orderRef: order?.orderRef ?? null };
  }

  const verified = await paystackRequest(
    "GET",
    `/transaction/verify/${encodeURIComponent(reference)}`,
  );
  if (verified.status !== "success") {
    if (verified.status === "expired") {
      await recordTerminalFailure(payment.id, "expired");
      return { status: "expired" as const, orderRef: null };
    }
    if (["failed", "abandoned", "reversed"].includes(verified.status ?? "")) {
      await recordTerminalFailure(payment.id);
      return { status: "failed" as const, orderRef: null };
    }
    return { status: payment.status, orderRef: null };
  }

  const transactionId = parseTransactionId(verified.id);
  const parsedPaidAt =
    typeof verified.paid_at === "string" ? new Date(verified.paid_at) : null;
  const paidAt =
    parsedPaidAt && !Number.isNaN(parsedPaidAt.getTime())
      ? parsedPaidAt
      : new Date();
  if (
    verified.reference !== reference ||
    parseMinorUnits(verified.amount) !== payment.amount ||
    verified.currency !== "NGN" ||
    payment.currency !== "NGN" ||
    !transactionId
  ) {
    return setPaymentException(
      payment.id,
      "reconciliation_required",
      transactionId,
      paidAt,
    );
  }

  return db.transaction(async tx => {
    const initial = (
      await tx
        .select()
        .from(paystackPayments)
        .where(eq(paystackPayments.id, payment.id))
        .limit(1)
    )[0];
    if (!initial) throw new Error("The payment attempt was not found.");
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, initial.orderId))
        .limit(1)
        .for("update")
    )[0];
    if (!order) throw new Error("The payment order was not found.");
    const lockedPayment = await getLockedPayment(tx, payment.id);
    if (!lockedPayment) throw new Error("The payment attempt was not found.");
    if (
      order.paymentProvider === "bank_transfer" ||
      order.paymentProvider === "manual"
    ) {
      await tx
        .update(paystackPayments)
        .set({ status: "refund_required", transactionId, paidAt })
        .where(eq(paystackPayments.id, payment.id));
      return { status: "refund_required" as const, orderRef: order.orderRef };
    }
    if (lockedPayment.status === "successful" && order.status === "funded") {
      return { status: "successful" as const, orderRef: order.orderRef };
    }
    const expectedPayableAmount = toMinorUnits(
      getOrderPayableAmount(order.investmentAmount, order.logisticsFee),
      "NGN",
    );
    if (lockedPayment.amount !== expectedPayableAmount) {
      await tx
        .update(paystackPayments)
        .set({ status: "reconciliation_required", transactionId, paidAt })
        .where(eq(paystackPayments.id, payment.id));
      return {
        status: "reconciliation_required" as const,
        orderRef: order.orderRef,
      };
    }
    const duplicateTransaction = (
      await tx
        .select({ id: paystackPayments.id })
        .from(paystackPayments)
        .where(
          and(
            eq(paystackPayments.transactionId, transactionId),
            ne(paystackPayments.id, payment.id),
          ),
        )
        .limit(1)
        .for("update")
    )[0];
    if (duplicateTransaction) {
      const status =
        order.status === "funded" ? "refund_required" : "reconciliation_required";
      await tx
        .update(paystackPayments)
        .set({
          status,
          transactionId: lockedPayment.transactionId,
          observedTransactionId: transactionId,
          paidAt,
        })
        .where(eq(paystackPayments.id, payment.id));
      return { status, orderRef: order.orderRef };
    }
    if (
      order.status !== "payment_pending" ||
      order.paymentStatus !== "pending" ||
      lockedPayment.status !== "initialized" ||
      !order.stockReservedAt ||
      !order.paymentExpiresAt ||
      order.paymentExpiresAt <= new Date()
    ) {
      await tx
        .update(paystackPayments)
        .set({ status: "refund_required", transactionId, paidAt })
        .where(eq(paystackPayments.id, payment.id));
      return { status: "refund_required" as const, orderRef: order.orderRef };
    }

    const otherSuccessfulAttempt = (
      await tx
        .select({ id: paystackPayments.id })
        .from(paystackPayments)
        .where(
          and(
            eq(paystackPayments.orderId, order.id),
            eq(paystackPayments.status, "successful"),
            ne(paystackPayments.id, payment.id),
          ),
        )
        .limit(1)
        .for("update")
    )[0];
    if (otherSuccessfulAttempt) {
      await tx
        .update(paystackPayments)
        .set({ status: "refund_required", transactionId, paidAt })
        .where(eq(paystackPayments.id, payment.id));
      return { status: "refund_required" as const, orderRef: order.orderRef };
    }

    if (order.mode === "retailer_partner") {
      const allocation = (
        await tx
          .select()
          .from(reserveAllocations)
          .where(eq(reserveAllocations.orderId, order.id))
          .limit(1)
          .for("update")
      )[0];
      if (!allocation || allocation.status !== "payment_pending") {
        await tx
          .update(paystackPayments)
          .set({
            status: "reconciliation_required",
            transactionId,
            paidAt,
          })
          .where(eq(paystackPayments.id, payment.id));
        return {
          status: "reconciliation_required" as const,
          orderRef: order.orderRef,
        };
      }
      await activatePartnerAllocationInTransaction(tx, order);
    }

    if (order.mode === "customer_funded") {
      const lines = await tx
        .select({
          retailerId: marketplaceOrderLines.retailerId,
          quantity: marketplaceOrderLines.quantity,
          lineAmount: marketplaceOrderLines.lineAmount,
        })
        .from(marketplaceOrderLines)
        .where(eq(marketplaceOrderLines.orderId, order.id));

      const retailerPrincipals = new Map<
        number,
        { quantity: number; principalMinor: bigint }
      >();

      for (const line of lines) {
        if (line.retailerId === null) {
          throw new Error(
            "Customer-funded order contains a line without a retailer.",
          );
        }

        const current = retailerPrincipals.get(line.retailerId) ?? {
          quantity: 0,
          principalMinor: 0n,
        };

        current.quantity += line.quantity;
        current.principalMinor += toMinorUnits(line.lineAmount, "NGN");
        retailerPrincipals.set(line.retailerId, current);
      }

      const totalPrincipalMinor = [...retailerPrincipals.values()].reduce(
        (sum, item) => sum + item.principalMinor,
        0n,
      );

      if (
        retailerPrincipals.size === 0 ||
        totalPrincipalMinor !== toMinorUnits(order.investmentAmount, "NGN")
      ) {
        throw new Error(
          "Customer-funded retailer allocations do not match the order principal.",
        );
      }

      for (const [retailerId, item] of [...retailerPrincipals.entries()].sort(
        ([a], [b]) => a - b,
      )) {
        const principal = fromMinorUnits(item.principalMinor, "NGN");
        const profit = fromMinorUnits(
          (item.principalMinor + 1n) / 2n,
          "NGN",
        );
        const totalPayout = fromMinorUnits(
          item.principalMinor + (item.principalMinor + 1n) / 2n,
          "NGN",
        );

        await tx.insert(retailerOrderAllocations).values({
          orderId: order.id,
          retailerId,
          quantity: item.quantity,
          principalAmount: principal,
          status: "pending",
        });

        const allocation = (
          await tx
            .select({ id: retailerOrderAllocations.id })
            .from(retailerOrderAllocations)
            .where(
              and(
                eq(retailerOrderAllocations.orderId, order.id),
                eq(retailerOrderAllocations.retailerId, retailerId),
              ),
            )
            .limit(1)
        )[0];

        if (!allocation) {
          throw new Error("Could not retrieve the retailer order allocation.");
        }

        await tx.insert(customerRetailerPartnerships).values({
          allocationId: allocation.id,
          customerName: order.buyerName,
          customerEmail: order.buyerEmail,
          retailerId,
          principalAmount: principal,
          profitAmount: profit,
          totalPayoutAmount: totalPayout,
          fundedAt: paidAt,
          dueAt: addCalendarMonths(paidAt, 3),
          status: "active",
        });
      }
    }
    await tx
      .update(paystackPayments)
      .set({ status: "successful", transactionId, paidAt })
      .where(
        and(
          eq(paystackPayments.id, payment.id),
          eq(paystackPayments.status, "initialized"),
        ),
      );
    await tx
      .update(marketplaceOrders)
      .set({
        paymentStatus: "confirmed",
        status: "funded",
        paymentProvider: "paystack",
        manualPaymentConfirmed: 0,
        fundedAt: paidAt,
        repaymentDueAt:
          order.mode === "retailer_partner"
            ? addCalendarMonths(paidAt, 3)
            : null,
        paymentExpiresAt: null,
      })
      .where(eq(marketplaceOrders.id, order.id));
    return { status: "successful" as const, orderRef: order.orderRef };
  });
}

export async function getPaystackPaymentStatus(reference: string) {
  if (!reference || reference.length > 100) {
    throw new Error("Payment reference is invalid.");
  }
  const db = await getDb();
  if (!db) throw new Error("The payment database is not available.");
  const payment = (
    await db
      .select({
        status: paystackPayments.status,
        orderRef: marketplaceOrders.orderRef,
        mode: marketplaceOrders.mode,
        investmentAmount: marketplaceOrders.investmentAmount,
        logisticsFee: marketplaceOrders.logisticsFee,
        profitAmount: marketplaceOrders.profitAmount,
        totalPayoutAmount: marketplaceOrders.totalPayoutAmount,
        paymentProvider: marketplaceOrders.paymentProvider,
      })
      .from(paystackPayments)
      .innerJoin(
        marketplaceOrders,
        eq(paystackPayments.orderId, marketplaceOrders.id),
      )
      .where(eq(paystackPayments.reference, reference))
      .limit(1)
  )[0];
  if (!payment) throw new Error("Payment reference not found.");
  const { paymentProvider, ...publicPayment } = payment;
  return {
    ...publicPayment,
    status:
      paymentProvider && paymentProvider !== "paystack"
        ? "refund_required"
        : payment.status,
    payableAmount: getOrderPayableAmount(
      payment.investmentAmount,
      payment.logisticsFee,
    ),
  };
}
