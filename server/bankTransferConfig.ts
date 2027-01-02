import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { bankTransferPayments, marketplaceOrders, paystackPayments } from "../drizzle/schema";
import type { MarketplaceTransaction } from "./marketplaceCheckout";
import { getOrderPayableAmount } from "./marketplaceLogistics";
import { toMinorUnits } from "./finance/money";

export const BANK_TRANSFER_BENEFICIARY =
  "Advark Advertising and Marketing Ltd";

export const BANK_TRANSFER_HOLD_DURATION_MS = 60 * 60 * 1000;

export function getBankTransferDetails() {
  const bankName = process.env.BANK_TRANSFER_BANK_NAME?.trim();
  const accountNumber = process.env.BANK_TRANSFER_ACCOUNT_NUMBER?.trim();
  if (
    !bankName ||
    bankName.length > 120 ||
    !/^[0-9]{6,34}$/.test(accountNumber ?? "")
  ) {
    return null;
  }
  return {
    beneficiary: BANK_TRANSFER_BENEFICIARY,
    bankName,
    accountNumber,
  };
}

export function hashBankTransferAccessToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function createBankTransferPaymentInTransaction(
  tx: MarketplaceTransaction,
  order: typeof marketplaceOrders.$inferSelect,
  now: Date,
) {
  if (order.paymentProvider !== "bank_transfer") {
    throw new Error("The order is not assigned to bank transfer.");
  }
  if (!order.paymentExpiresAt) {
    throw new Error("The bank transfer reservation expiry is missing.");
  }
  const paystackAttempt = (
    await tx
      .select({ id: paystackPayments.id })
      .from(paystackPayments)
      .where(eq(paystackPayments.orderId, order.id))
      .limit(1)
      .for("update")
  )[0];
  if (paystackAttempt) {
    throw new Error("This order already has a Paystack payment attempt.");
  }

  const transferReference = `BIB-${randomBytes(16).toString("hex").toUpperCase()}`;
  const accessToken = randomBytes(32).toString("base64url");
  await tx.insert(bankTransferPayments).values({
    orderId: order.id,
    transferReference,
    expectedAmount: toMinorUnits(
      getOrderPayableAmount(order.investmentAmount, order.logisticsFee),
      "NGN",
    ),
    currency: "NGN",
    status: "pending",
    reservationExpiresAt: order.paymentExpiresAt,
    customerAccessTokenHash: hashBankTransferAccessToken(accessToken),
    createdAt: now,
    updatedAt: now,
  });
  return { transferReference, accessToken };
}
