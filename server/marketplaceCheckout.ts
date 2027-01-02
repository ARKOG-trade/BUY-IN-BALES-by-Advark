import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import {
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  bankTransferPayments,
  paystackPayments,
  reserveAccounts,
  reserveAllocations,
  reserveTransactions,
} from "../drizzle/schema";
import { getDb } from "./db";
import { addMoney, fromMinorUnits, toMinorUnits } from "./finance/money";
import { calculateReservePosition } from "./finance/reserve";
import { normalizeStoredAmount } from "./reserveDb";
import { BANK_TRANSFER_HOLD_DURATION_MS } from "./bankTransferConfig";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type MarketplaceTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];
type MarketplaceOrder = typeof marketplaceOrders.$inferSelect;

export const CHECKOUT_HOLD_DURATION_MS = 15 * 60 * 1000;

export async function reservePartnerPrincipal(
  tx: MarketplaceTransaction,
  order: MarketplaceOrder,
  allocationStatus: "active" | "payment_pending" = "payment_pending",
) {
  if (order.mode !== "retailer_partner") return;

  const account = (
    await tx
      .select()
      .from(reserveAccounts)
      .where(eq(reserveAccounts.currency, "NGN"))
      .limit(1)
      .for("update")
  )[0];
  if (!account) {
    throw new Error(
      "Insufficient available NGN reserve; no NGN reserve account exists.",
    );
  }

  const existingAllocation = (
    await tx
      .select()
      .from(reserveAllocations)
      .where(eq(reserveAllocations.orderId, order.id))
      .limit(1)
      .for("update")
  )[0];
  if (
    existingAllocation &&
    existingAllocation.status !== "released" &&
    existingAllocation.status !== "payment_pending"
  ) {
    throw new Error("This order already has a non-releasable reserve allocation.");
  }
  if (existingAllocation?.status === allocationStatus) {
    if (
      existingAllocation.reserveAccountId !== account.id ||
      existingAllocation.currency !== "NGN" ||
      toMinorUnits(normalizeStoredAmount(existingAllocation.amount, "NGN"), "NGN") !==
        toMinorUnits(order.investmentAmount, "NGN")
    ) {
      throw new Error("The existing reserve hold does not match this order.");
    }
    return;
  }

  const commitments = await tx
    .select({
      amount: reserveAllocations.amount,
      status: reserveAllocations.status,
    })
    .from(reserveAllocations)
    .where(
      and(
        eq(reserveAllocations.reserveAccountId, account.id),
        eq(reserveAllocations.currency, "NGN"),
        inArray(reserveAllocations.status, [
          "active",
          "payment_pending",
          "refund_committed",
        ]),
      ),
    )
    .for("update");

  let activeAllocations = "0.00";
  let paymentPendingAllocations = "0.00";
  let refundCommitments = "0.00";
  for (const commitment of commitments) {
    if (commitment.status === "active") {
      activeAllocations = addMoney(
        activeAllocations,
        normalizeStoredAmount(commitment.amount, "NGN"),
        "NGN",
      );
    } else if (commitment.status === "payment_pending") {
      paymentPendingAllocations = addMoney(
        paymentPendingAllocations,
        normalizeStoredAmount(commitment.amount, "NGN"),
        "NGN",
      );
    } else {
      refundCommitments = addMoney(
        refundCommitments,
        normalizeStoredAmount(commitment.amount, "NGN"),
        "NGN",
      );
    }
  }
  const position = calculateReservePosition({
    verifiedCashBalance: normalizeStoredAmount(
      account.verifiedCashBalance,
      "NGN",
    ),
    activeAllocations,
    paymentPendingAllocations,
    refundCommitments,
    currency: "NGN",
  });
  if (
    toMinorUnits(position.availableBalance, "NGN") <
    toMinorUnits(order.investmentAmount, "NGN")
  ) {
    throw new Error(
      `Insufficient available NGN reserve for this order's principal. Available: ${position.availableBalance}; required: ${order.investmentAmount}.`,
    );
  }

  if (existingAllocation) {
    await tx
      .update(reserveAllocations)
      .set({
        reserveAccountId: account.id,
        amount: order.investmentAmount,
        currency: "NGN",
        status: allocationStatus,
        allocatedAt: new Date(),
        releasedAt: null,
        consumedAt: null,
      })
      .where(eq(reserveAllocations.id, existingAllocation.id));
  } else {
    await tx.insert(reserveAllocations).values({
      reserveAccountId: account.id,
      orderId: order.id,
      amount: order.investmentAmount,
      currency: "NGN",
      status: allocationStatus,
    });
  }
  await tx.insert(reserveTransactions).values({
    reserveAccountId: account.id,
    currency: "NGN",
    amount: order.investmentAmount,
    transactionType: "allocation",
    direction: "memo",
    eventKey:
      allocationStatus === "payment_pending"
        ? `reserve-allocation-hold:order:${order.id}:${randomUUID()}`
        : `reserve-allocation:order:${order.id}:${randomUUID()}`,
    referenceType: "marketplace_order",
    referenceId: order.id,
    description:
      allocationStatus === "payment_pending"
        ? `Held NGN reserve principal for checkout on retailer-partner order ${order.orderRef}.`
        : `Committed NGN reserve principal for retailer-partner order ${order.orderRef}.`,
  });
}

export async function activatePartnerAllocationInTransaction(
  tx: MarketplaceTransaction,
  order: MarketplaceOrder,
) {
  if (order.mode !== "retailer_partner") return;
  const allocation = (
    await tx
      .select()
      .from(reserveAllocations)
      .where(eq(reserveAllocations.orderId, order.id))
      .limit(1)
      .for("update")
  )[0];
  if (!allocation) {
    throw new Error(
      `Missing reserve allocation for retailer-partner order ${order.orderRef}.`,
    );
  }
  if (
    allocation.currency !== "NGN" ||
    toMinorUnits(normalizeStoredAmount(allocation.amount, "NGN"), "NGN") !==
      toMinorUnits(order.investmentAmount, "NGN")
  ) {
    throw new Error("The reserve allocation does not match the order principal.");
  }
  if (allocation.status === "active") return;
  if (allocation.status !== "payment_pending") {
    throw new Error("The retailer-partner reserve hold is not payable.");
  }
  await tx
    .update(reserveAllocations)
    .set({ status: "active", releasedAt: null, consumedAt: null })
    .where(
      and(
        eq(reserveAllocations.id, allocation.id),
        eq(reserveAllocations.status, "payment_pending"),
      ),
    );
  await tx.insert(reserveTransactions).values({
    reserveAccountId: allocation.reserveAccountId,
    currency: "NGN",
    amount: allocation.amount,
    transactionType: "allocation",
    direction: "memo",
    eventKey: `reserve-allocation-activation:order:${order.id}`,
    referenceType: "marketplace_order",
    referenceId: order.id,
    description: `Activated the existing checkout reserve hold for retailer-partner order ${order.orderRef}.`,
  });
}

async function lockOrderListingRows(
  tx: MarketplaceTransaction,
  orderId: number,
) {
  const lines = await tx
    .select({
      listingId: marketplaceOrderLines.listingId,
      quantity: marketplaceOrderLines.quantity,
    })
    .from(marketplaceOrderLines)
    .where(eq(marketplaceOrderLines.orderId, orderId));
  const quantities = new Map<number, number>();
  for (const line of lines) {
    quantities.set(
      line.listingId,
      (quantities.get(line.listingId) ?? 0) + line.quantity,
    );
  }
  const sortedQuantities = [...quantities.entries()].sort(
    ([left], [right]) => left - right,
  );
  if (sortedQuantities.length === 0) {
    throw new Error("The order has no stock lines to hold.");
  }
  const listingIds = sortedQuantities.map(([listingId]) => listingId);
  const listings = await tx
    .select()
    .from(marketplaceListings)
    .where(inArray(marketplaceListings.id, listingIds))
    .orderBy(asc(marketplaceListings.id))
    .for("update");
  if (listings.length !== listingIds.length)
    throw new Error("One or more order listings are unavailable.");
  return { listings, sortedQuantities };
}

async function lockOrderListings(
  tx: MarketplaceTransaction,
  orderId: number,
) {
  const { listings, sortedQuantities } = await lockOrderListingRows(tx, orderId);
  for (const [listingId, quantity] of sortedQuantities) {
    const listing = listings.find(item => item.id === listingId);
    if (
      !listing ||
      listing.status !== "published" ||
      listing.quantityAvailable < quantity
    ) {
      throw new Error(
        `Insufficient available stock for ${listing?.title ?? "an order listing"}.`,
      );
    }
  }
  return { listings, sortedQuantities };
}

export async function releaseCheckoutHoldInTransaction(
  tx: MarketplaceTransaction,
  order: MarketplaceOrder,
  now: Date,
) {
  if (order.status === "funded" || order.paymentStatus === "confirmed") {
    throw new Error("A funded order's checkout hold cannot be released.");
  }
  if (order.stockReservedAt) {
    const { sortedQuantities } = await lockOrderListingRows(tx, order.id);
    for (const [listingId, quantity] of sortedQuantities) {
      await tx
        .update(marketplaceListings)
        .set({
          quantityAvailable: sql`${marketplaceListings.quantityAvailable} + ${quantity}`,
        })
        .where(eq(marketplaceListings.id, listingId));
    }
  }

  const allocation = (
    await tx
      .select()
      .from(reserveAllocations)
      .where(eq(reserveAllocations.orderId, order.id))
      .limit(1)
      .for("update")
  )[0];
  if (allocation?.status === "payment_pending") {
    await tx
      .update(reserveAllocations)
      .set({ status: "released", releasedAt: now })
      .where(
        and(
          eq(reserveAllocations.id, allocation.id),
          eq(reserveAllocations.status, "payment_pending"),
        ),
      );
    await tx.insert(reserveTransactions).values({
      reserveAccountId: allocation.reserveAccountId,
      currency: allocation.currency,
      amount: allocation.amount,
      transactionType: "allocation_release",
      direction: "memo",
      eventKey: `reserve-allocation-hold-release:order:${order.id}:${randomUUID()}`,
      referenceType: "marketplace_order",
      referenceId: order.id,
      description: `Released pending checkout reserve hold for retailer-partner order ${order.orderRef}.`,
    });
  }

  await tx
    .update(paystackPayments)
    .set({ status: "expired" })
    .where(
      and(
        eq(paystackPayments.orderId, order.id),
        eq(paystackPayments.status, "initialized"),
      ),
    );
  await tx
    .update(bankTransferPayments)
    .set({ status: "expired" })
    .where(
      and(
        eq(bankTransferPayments.orderId, order.id),
        inArray(bankTransferPayments.status, [
          "pending",
          "customer_notified",
          "rejected",
        ]),
      ),
    );
  await tx
    .update(marketplaceOrders)
    .set({
      ...(order.paymentProvider === "bank_transfer"
        ? { status: "cancelled" as const }
        : {}),
      paymentExpiresAt: null,
      stockReservedAt: null,
    })
    .where(eq(marketplaceOrders.id, order.id));
}

export async function ensureCheckoutHoldInTransaction(
  tx: MarketplaceTransaction,
  order: MarketplaceOrder,
  now: Date,
) {
  if (order.status !== "payment_pending" || order.paymentStatus !== "pending") {
    throw new Error("This order is no longer awaiting payment.");
  }
  if (
    order.stockReservedAt &&
    order.paymentExpiresAt &&
    order.paymentExpiresAt > now
  ) {
    if (order.mode === "retailer_partner") {
      const allocation = (
        await tx
          .select()
          .from(reserveAllocations)
          .where(eq(reserveAllocations.orderId, order.id))
          .limit(1)
          .for("update")
      )[0];
      if (
        !allocation ||
        allocation.status !== "payment_pending" ||
        allocation.currency !== "NGN" ||
        toMinorUnits(normalizeStoredAmount(allocation.amount, "NGN"), "NGN") !==
          toMinorUnits(order.investmentAmount, "NGN")
      ) {
        throw new Error("The retailer-partner reserve hold is unavailable.");
      }
    }
    return order;
  }

  await releaseCheckoutHoldInTransaction(tx, order, now);

  const { listings, sortedQuantities } = await lockOrderListings(tx, order.id);
  if (
    order.mode === "retailer_partner" &&
    listings.some(listing => listing.currency !== "NGN")
  ) {
    throw new Error("Retailer-partner orders require NGN listings.");
  }
  for (const [listingId, quantity] of sortedQuantities) {
    await tx
      .update(marketplaceListings)
      .set({
        quantityAvailable: sql`${marketplaceListings.quantityAvailable} - ${quantity}`,
      })
      .where(eq(marketplaceListings.id, listingId));
  }
  await reservePartnerPrincipal(tx, order);

  const paymentExpiresAt = new Date(now.getTime() + CHECKOUT_HOLD_DURATION_MS);
  await tx
    .update(marketplaceOrders)
    .set({ stockReservedAt: now, paymentExpiresAt })
    .where(eq(marketplaceOrders.id, order.id));
  return { ...order, stockReservedAt: now, paymentExpiresAt };
}

export async function processExpiredCheckoutHolds(now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("The checkout database is not available.");
  const candidates = await db
    .select({ id: marketplaceOrders.id })
    .from(marketplaceOrders)
    .where(
      and(
        eq(marketplaceOrders.status, "payment_pending"),
        eq(marketplaceOrders.paymentStatus, "pending"),
        lte(marketplaceOrders.paymentExpiresAt, now),
      ),
    );
  let released = 0;
  for (const candidate of candidates) {
    const didRelease = await db.transaction(async tx => {
      const order = (
        await tx
          .select()
          .from(marketplaceOrders)
          .where(eq(marketplaceOrders.id, candidate.id))
          .limit(1)
          .for("update")
      )[0];
      if (
        !order ||
        order.status !== "payment_pending" ||
        order.paymentStatus !== "pending" ||
        !order.paymentExpiresAt ||
        order.paymentExpiresAt > now
      ) {
        return false;
      }
      await releaseCheckoutHoldInTransaction(tx, order, now);
      return true;
    });
    if (didRelease) released += 1;
  }
  return released;
}
