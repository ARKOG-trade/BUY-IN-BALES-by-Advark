import { and, desc, eq, inArray, lte } from "drizzle-orm";
import {
  buyerRefunds,
  buyerRemittances,
  marketplaceOrders,
  reserveAccounts,
  reserveAllocations,
  reserveDeposits,
  reserveTransactions,
} from "../drizzle/schema";
import { getDb } from "./db";
import {
  addMoney,
  fromMinorUnits,
  getCurrencyMinorUnits,
  subtractMoney,
  toMinorUnits,
} from "./finance/money";
import { calculateReservePosition } from "./finance/reserve";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new Error("The reserve database is not available.");
  return db;
}

type ReserveDatabase = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type ReserveDbTransaction = Parameters<
  Parameters<ReserveDatabase["transaction"]>[0]
>[0];
export type ReserveOrderContext = Pick<
  typeof marketplaceOrders.$inferSelect,
  | "id"
  | "mode"
  | "status"
  | "repaymentDueAt"
  | "investmentAmount"
  | "totalPayoutAmount"
  | "orderRef"
>;

export class ReserveDepositError extends Error {
  constructor(
    message: string,
    readonly code: "BAD_REQUEST" | "CONFLICT" | "NOT_FOUND"
  ) {
    super(message);
    this.name = "ReserveDepositError";
  }
}

export class BuyerRefundError extends Error {
  constructor(
    message: string,
    readonly code: "BAD_REQUEST" | "CONFLICT" | "NOT_FOUND"
  ) {
    super(message);
    this.name = "BuyerRefundError";
  }
}

function isDuplicateEntry(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ER_DUP_ENTRY"
  );
}

function normalizeDepositAmount(amount: string, currency: string) {
  let minorUnits: bigint;
  try {
    minorUnits = toMinorUnits(amount, currency);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      throw new ReserveDepositError(error.message, "BAD_REQUEST");
    }
    throw error;
  }
  if (minorUnits <= 0n) {
    throw new ReserveDepositError(
      "Deposit amount must be greater than zero.",
      "BAD_REQUEST"
    );
  }
  return fromMinorUnits(minorUnits, currency);
}

export async function recordReserveDeposit(input: {
  amount: string;
  currency: string;
  paymentReference: string;
  depositDate: Date;
  adminId: number;
}) {
  const amount = normalizeDepositAmount(input.amount, input.currency);
  const paymentReference = input.paymentReference.trim();
  if (!paymentReference || paymentReference.length > 160) {
    throw new ReserveDepositError(
      "Payment reference must be between 1 and 160 characters.",
      "BAD_REQUEST"
    );
  }
  if (
    !(input.depositDate instanceof Date) ||
    Number.isNaN(input.depositDate.getTime())
  ) {
    throw new ReserveDepositError("Deposit date is invalid.", "BAD_REQUEST");
  }

  const db = await dbOrThrow();
  return db.transaction(async tx => {
    await tx
      .insert(reserveAccounts)
      .values({ currency: input.currency })
      .onDuplicateKeyUpdate({ set: { currency: input.currency } });

    const account = (
      await tx
        .select()
        .from(reserveAccounts)
        .where(eq(reserveAccounts.currency, input.currency))
        .limit(1)
    )[0];
    if (!account) throw new Error("Could not load the reserve account.");

    try {
      await tx.insert(reserveDeposits).values({
        reserveAccountId: account.id,
        amount,
        currency: input.currency,
        paymentReference,
        depositDate: input.depositDate,
        status: "pending",
        recordedByAdminId: input.adminId,
      });
    } catch (error) {
      if (isDuplicateEntry(error)) {
        throw new ReserveDepositError(
          "A reserve deposit with this currency and payment reference already exists.",
          "CONFLICT"
        );
      }
      throw error;
    }

    const deposit = (
      await tx
        .select()
        .from(reserveDeposits)
        .where(
          and(
            eq(reserveDeposits.currency, input.currency),
            eq(reserveDeposits.paymentReference, paymentReference)
          )
        )
        .limit(1)
    )[0];
    if (!deposit) throw new Error("Could not load the new reserve deposit.");
    return deposit;
  });
}

export async function reviewReserveDeposit(input: {
  depositId: number;
  decision: "verified" | "rejected";
  adminId: number;
  note: string | null;
}) {
  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const deposit = (
      await tx
        .select()
        .from(reserveDeposits)
        .where(eq(reserveDeposits.id, input.depositId))
        .limit(1)
        .for("update")
    )[0];
    if (!deposit) {
      throw new ReserveDepositError("Reserve deposit not found.", "NOT_FOUND");
    }
    if (deposit.status !== "pending") {
      throw new ReserveDepositError(
        "This reserve deposit has already been reviewed.",
        "CONFLICT"
      );
    }

    const reviewedAt = new Date();
    if (input.decision === "rejected") {
      await tx
        .update(reserveDeposits)
        .set({
          status: "rejected",
          verifiedByAdminId: input.adminId,
          verifiedAt: reviewedAt,
          reviewerNote: input.note,
        })
        .where(
          and(
            eq(reserveDeposits.id, input.depositId),
            eq(reserveDeposits.status, "pending")
          )
        );
      return { depositId: deposit.id, status: "rejected" as const };
    }

    const account = (
      await tx
        .select()
        .from(reserveAccounts)
        .where(eq(reserveAccounts.id, deposit.reserveAccountId))
        .limit(1)
        .for("update")
    )[0];
    if (!account) {
      throw new ReserveDepositError(
        "Reserve account for this deposit was not found.",
        "NOT_FOUND"
      );
    }

    const eventKey = `reserve-deposit:${deposit.id}:verified`;
    const existingCredit = (
      await tx
        .select({ id: reserveTransactions.id })
        .from(reserveTransactions)
        .where(eq(reserveTransactions.eventKey, eventKey))
        .limit(1)
    )[0];
    if (existingCredit) {
      throw new ReserveDepositError(
        "This reserve deposit already has a ledger credit.",
        "CONFLICT"
      );
    }

    const verifiedCashBalance = addMoney(
      normalizeStoredAmount(account.verifiedCashBalance, deposit.currency),
      normalizeStoredAmount(deposit.amount, deposit.currency),
      deposit.currency
    );
    await tx
      .update(reserveAccounts)
      .set({ verifiedCashBalance })
      .where(eq(reserveAccounts.id, account.id));
    await tx
      .update(reserveDeposits)
      .set({
        status: "verified",
        verifiedByAdminId: input.adminId,
        verifiedAt: reviewedAt,
        reviewerNote: input.note,
      })
      .where(
        and(
          eq(reserveDeposits.id, input.depositId),
          eq(reserveDeposits.status, "pending")
        )
      );
    await tx.insert(reserveTransactions).values({
      reserveAccountId: account.id,
      currency: deposit.currency,
      amount: deposit.amount,
      transactionType: "deposit",
      direction: "credit",
      eventKey,
      referenceType: "reserve_deposit",
      referenceId: deposit.id,
      description: `Verified reserve deposit: ${deposit.paymentReference}`,
      performedByAdminId: input.adminId,
    });

    return { depositId: deposit.id, status: "verified" as const };
  });
}

export async function recordBuyerRefund(input: {
  refundId: number;
  paymentReference: string;
  adminId: number;
}) {
  if (typeof input.paymentReference !== "string") {
    throw new BuyerRefundError(
      "Payment reference must be a string.",
      "BAD_REQUEST"
    );
  }
  const paymentReference = input.paymentReference.trim();
  if (!paymentReference || paymentReference.length > 160) {
    throw new BuyerRefundError(
      "Payment reference must be between 1 and 160 characters.",
      "BAD_REQUEST"
    );
  }

  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const refund = (
      await tx
        .select()
        .from(buyerRefunds)
        .where(eq(buyerRefunds.id, input.refundId))
        .limit(1)
        .for("update")
    )[0];
    if (!refund) {
      throw new BuyerRefundError("Buyer refund not found.", "NOT_FOUND");
    }
    if (refund.status !== "due") {
      throw new BuyerRefundError(
        "Only a due buyer refund can be recorded.",
        "CONFLICT"
      );
    }

    await tx
      .update(buyerRefunds)
      .set({
        status: "recorded",
        paymentReference,
        recordedByAdminId: input.adminId,
        recordedAt: new Date(),
      })
      .where(
        and(eq(buyerRefunds.id, input.refundId), eq(buyerRefunds.status, "due"))
      );

    return { refundId: refund.id, status: "recorded" as const };
  });
}

export async function verifyBuyerRefund(input: {
  refundId: number;
  adminId: number;
}) {
  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const refund = (
      await tx
        .select()
        .from(buyerRefunds)
        .where(eq(buyerRefunds.id, input.refundId))
        .limit(1)
        .for("update")
    )[0];
    if (!refund) {
      throw new BuyerRefundError("Buyer refund not found.", "NOT_FOUND");
    }
    if (refund.status !== "recorded") {
      throw new BuyerRefundError(
        "Only a recorded buyer refund can be verified.",
        "CONFLICT"
      );
    }
    if (refund.allocationId === null) {
      throw new BuyerRefundError(
        "Reserve allocation for this buyer refund was not found.",
        "NOT_FOUND"
      );
    }

    const allocation = (
      await tx
        .select()
        .from(reserveAllocations)
        .where(eq(reserveAllocations.id, refund.allocationId))
        .limit(1)
        .for("update")
    )[0];
    if (!allocation) {
      throw new BuyerRefundError(
        "Reserve allocation for this buyer refund was not found.",
        "NOT_FOUND"
      );
    }
    if (
      allocation.orderId !== refund.orderId ||
      allocation.reserveAccountId !== refund.reserveAccountId ||
      allocation.status !== "refund_committed" ||
      allocation.currency !== refund.currency
    ) {
      throw new BuyerRefundError(
        "Reserve allocation does not match this buyer refund.",
        "CONFLICT"
      );
    }

    const account = (
      await tx
        .select()
        .from(reserveAccounts)
        .where(eq(reserveAccounts.id, refund.reserveAccountId))
        .limit(1)
        .for("update")
    )[0];
    if (!account) {
      throw new BuyerRefundError(
        "Reserve account for this buyer refund was not found.",
        "NOT_FOUND"
      );
    }
    if (
      account.currency !== refund.currency ||
      allocation.currency !== account.currency
    ) {
      throw new BuyerRefundError(
        "Buyer refund, allocation, and reserve account currencies must match.",
        "CONFLICT"
      );
    }

    let refundAmount: string;
    let refundMinorUnits: bigint;
    let allocationMinorUnits: bigint;
    let verifiedCashBalance: string;
    let cashMinorUnits: bigint;
    try {
      refundAmount = normalizeStoredAmount(refund.amount, refund.currency);
      refundMinorUnits = toMinorUnits(refundAmount, refund.currency);
      allocationMinorUnits = toMinorUnits(
        normalizeStoredAmount(allocation.amount, refund.currency),
        refund.currency
      );
      verifiedCashBalance = normalizeStoredAmount(
        account.verifiedCashBalance,
        refund.currency
      );
      cashMinorUnits = toMinorUnits(verifiedCashBalance, refund.currency);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        throw new BuyerRefundError(
          "Buyer refund, allocation, or reserve cash amount is invalid for its currency.",
          "CONFLICT"
        );
      }
      throw error;
    }
    if (refundMinorUnits <= 0n) {
      throw new BuyerRefundError(
        "Buyer refund amount must be greater than zero.",
        "CONFLICT"
      );
    }
    if (allocationMinorUnits !== refundMinorUnits) {
      throw new BuyerRefundError(
        "Reserve allocation amount does not match the buyer refund amount.",
        "CONFLICT"
      );
    }
    if (cashMinorUnits < refundMinorUnits) {
      throw new BuyerRefundError(
        "Reserve account has insufficient verified cash for this buyer refund.",
        "CONFLICT"
      );
    }

    const eventKey = `buyer-refund:${refund.id}:verified`;
    const existingDebit = (
      await tx
        .select({ id: reserveTransactions.id })
        .from(reserveTransactions)
        .where(eq(reserveTransactions.eventKey, eventKey))
        .limit(1)
        .for("update")
    )[0];
    if (existingDebit) {
      throw new BuyerRefundError(
        "This buyer refund already has a verification ledger entry.",
        "CONFLICT"
      );
    }

    const verifiedCashAfterRefund = subtractMoney(
      verifiedCashBalance,
      refundAmount,
      refund.currency
    );
    const verifiedAt = new Date();
    await tx
      .update(reserveAccounts)
      .set({ verifiedCashBalance: verifiedCashAfterRefund })
      .where(eq(reserveAccounts.id, account.id));
    await tx
      .update(buyerRefunds)
      .set({
        status: "verified",
        verifiedByAdminId: input.adminId,
        verifiedAt,
      })
      .where(
        and(eq(buyerRefunds.id, refund.id), eq(buyerRefunds.status, "recorded"))
      );
    await tx
      .update(reserveAllocations)
      .set({ status: "consumed" })
      .where(
        and(
          eq(reserveAllocations.id, allocation.id),
          eq(reserveAllocations.status, "refund_committed")
        )
      );
    await tx.insert(reserveTransactions).values({
      reserveAccountId: account.id,
      currency: refund.currency,
      amount: refundAmount,
      transactionType: "buyer_refund",
      direction: "debit",
      eventKey,
      referenceType: "buyer_refund",
      referenceId: refund.id,
      description: `Verified buyer refund ${refund.id} with payment reference ${refund.paymentReference ?? ""}.`,
      performedByAdminId: input.adminId,
    });

    return { refundId: refund.id, status: "verified" as const };
  });
}

export function normalizeStoredAmount(amount: string, currency: string) {
  const minorUnits = getCurrencyMinorUnits(currency);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) {
    throw new TypeError("Stored reserve amount is not a valid decimal.");
  }

  const wholePart = match[1];
  if (wholePart === undefined) {
    throw new TypeError("Stored reserve amount is not a valid decimal.");
  }
  const fractionalPart = match[2] ?? "";
  if (
    fractionalPart.length > minorUnits &&
    /[1-9]/.test(fractionalPart.slice(minorUnits))
  ) {
    throw new RangeError(
      `Stored ${currency} amount exceeds its supported decimal precision.`
    );
  }

  const normalizedFraction = fractionalPart.slice(0, minorUnits);
  return normalizedFraction ? `${wholePart}.${normalizedFraction}` : wholePart;
}

export async function getReserveBalances() {
  const db = await dbOrThrow();
  const accounts = await db.select().from(reserveAccounts);
  const amountsByAccount = new Map<
    number,
    {
      activeAllocations: string;
      paymentPendingAllocations: string;
      refundCommitments: string;
    }
  >();

  for (const account of accounts) {
    const zero = fromMinorUnits(0n, account.currency);
    amountsByAccount.set(account.id, {
      activeAllocations: zero,
      paymentPendingAllocations: zero,
      refundCommitments: zero,
    });
  }

  if (accounts.length > 0) {
    const allocations = await db
      .select({
        reserveAccountId: reserveAllocations.reserveAccountId,
        amount: reserveAllocations.amount,
        currency: reserveAllocations.currency,
        status: reserveAllocations.status,
      })
      .from(reserveAllocations)
      .where(
        inArray(reserveAllocations.status, [
          "active",
          "payment_pending",
          "refund_committed",
        ])
      );
    const accountsById = new Map(
      accounts.map(account => [account.id, account])
    );

    for (const allocation of allocations) {
      const account = accountsById.get(allocation.reserveAccountId);
      if (!account) {
        throw new Error(
          "A reserve allocation references a missing reserve account."
        );
      }
      if (allocation.currency !== account.currency) {
        throw new Error(
          "A reserve allocation currency does not match its reserve account."
        );
      }

      const amounts = amountsByAccount.get(account.id);
      if (!amounts) {
        throw new Error("Could not calculate reserve allocation totals.");
      }
      const amount = normalizeStoredAmount(allocation.amount, account.currency);
      if (allocation.status === "active") {
        amounts.activeAllocations = addMoney(
          amounts.activeAllocations,
          amount,
          account.currency
        );
      } else if (allocation.status === "payment_pending") {
        amounts.paymentPendingAllocations = addMoney(
          amounts.paymentPendingAllocations,
          amount,
          account.currency
        );
      } else {
        amounts.refundCommitments = addMoney(
          amounts.refundCommitments,
          amount,
          account.currency
        );
      }
    }
  }

  return accounts.map(account => {
    const amounts = amountsByAccount.get(account.id);
    if (!amounts) {
      throw new Error("Could not calculate reserve account balances.");
    }
    const verifiedCashBalance = normalizeStoredAmount(
      account.verifiedCashBalance,
      account.currency
    );
    const position = calculateReservePosition({
      verifiedCashBalance,
      activeAllocations: amounts.activeAllocations,
      paymentPendingAllocations: amounts.paymentPendingAllocations,
      refundCommitments: amounts.refundCommitments,
      currency: account.currency,
    });
    return {
      accountId: account.id,
      currency: account.currency,
      verifiedCashBalance,
      activeAllocations: amounts.activeAllocations,
      paymentPendingAllocations: amounts.paymentPendingAllocations,
      refundCommitments: amounts.refundCommitments,
      availableBalance: position.availableBalance,
      shortfall: position.shortfall,
    };
  });
}

const DEFAULT_LEDGER_PAGE_SIZE = 50;
const MAX_LEDGER_PAGE_SIZE = 100;

function validateReserveListInput(
  input: {
    currency?: string;
    page?: number;
    pageSize?: number;
  },
  label: string
) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError(`${label} filters must be an object.`);
  }

  const page = input.page === undefined ? 1 : input.page;
  const pageSize =
    input.pageSize === undefined ? DEFAULT_LEDGER_PAGE_SIZE : input.pageSize;
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new RangeError(`${label} page must be a positive integer.`);
  }
  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_LEDGER_PAGE_SIZE
  ) {
    throw new RangeError(
      `${label} page size must be between 1 and ${MAX_LEDGER_PAGE_SIZE}.`
    );
  }
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) {
    throw new RangeError(`${label} page is too large.`);
  }

  if (input.currency !== undefined) {
    if (
      typeof input.currency !== "string" ||
      !/^[A-Z]{3}$/.test(input.currency)
    ) {
      throw new TypeError(`${label} currency must be a 3-letter code.`);
    }
    try {
      getCurrencyMinorUnits(input.currency);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new RangeError(`Unsupported ${label.toLowerCase()} currency.`);
      }
      throw error;
    }
  }

  return { pageSize, offset };
}

function validateReserveListStatus(
  status: string | undefined,
  allowedStatuses: readonly string[],
  label: string
) {
  if (status !== undefined && !allowedStatuses.includes(status)) {
    throw new TypeError(`${label} status is invalid.`);
  }
}

export async function listReserveTransactions(
  input: {
    currency?: string;
    page?: number;
    pageSize?: number;
  } = {}
) {
  const { pageSize, offset } = validateReserveListInput(input, "Reserve ledger");

  const db = await dbOrThrow();
  if (input.currency !== undefined) {
    const account = (
      await db
        .select({ id: reserveAccounts.id })
        .from(reserveAccounts)
        .where(eq(reserveAccounts.currency, input.currency))
        .limit(1)
    )[0];
    if (!account) return [];
  }

  const rows = await db
    .select({
      id: reserveTransactions.id,
      currency: reserveTransactions.currency,
      amount: reserveTransactions.amount,
      transactionType: reserveTransactions.transactionType,
      direction: reserveTransactions.direction,
      referenceType: reserveTransactions.referenceType,
      referenceId: reserveTransactions.referenceId,
      description: reserveTransactions.description,
      performedByAdminId: reserveTransactions.performedByAdminId,
      createdAt: reserveTransactions.createdAt,
    })
    .from(reserveTransactions)
    .where(
      input.currency
        ? eq(reserveTransactions.currency, input.currency)
        : undefined
    )
    .orderBy(desc(reserveTransactions.createdAt), desc(reserveTransactions.id))
    .limit(pageSize)
    .offset(offset);

  return rows.map(row => ({
    ...row,
    amount: formatReserveAmount(row.amount, row.currency),
  }));
}

export async function listReserveDeposits(
  input: {
    currency?: string;
    status?: "pending" | "verified" | "rejected";
    page?: number;
    pageSize?: number;
  } = {}
) {
  const { pageSize, offset } = validateReserveListInput(
    input,
    "Reserve deposit"
  );
  validateReserveListStatus(
    input.status,
    ["pending", "verified", "rejected"],
    "Reserve deposit"
  );

  const db = await dbOrThrow();
  const rows = await db
    .select({
      id: reserveDeposits.id,
      amount: reserveDeposits.amount,
      currency: reserveDeposits.currency,
      paymentReference: reserveDeposits.paymentReference,
      depositDate: reserveDeposits.depositDate,
      status: reserveDeposits.status,
      recordedByAdminId: reserveDeposits.recordedByAdminId,
      verifiedByAdminId: reserveDeposits.verifiedByAdminId,
      recordedAt: reserveDeposits.recordedAt,
      verifiedAt: reserveDeposits.verifiedAt,
      reviewerNote: reserveDeposits.reviewerNote,
      createdAt: reserveDeposits.createdAt,
      updatedAt: reserveDeposits.updatedAt,
    })
    .from(reserveDeposits)
    .where(
      and(
        input.currency
          ? eq(reserveDeposits.currency, input.currency)
          : undefined,
        input.status ? eq(reserveDeposits.status, input.status) : undefined
      )
    )
    .orderBy(desc(reserveDeposits.createdAt), desc(reserveDeposits.id))
    .limit(pageSize)
    .offset(offset);

  return rows.map(row => ({
    ...row,
    amount: formatReserveAmount(row.amount, row.currency),
  }));
}

export async function listBuyerRefunds(
  input: {
    currency?: string;
    status?: "due" | "recorded" | "verified";
    page?: number;
    pageSize?: number;
  } = {}
) {
  const { pageSize, offset } = validateReserveListInput(
    input,
    "Buyer refund"
  );
  validateReserveListStatus(
    input.status,
    ["due", "recorded", "verified"],
    "Buyer refund"
  );

  const db = await dbOrThrow();
  const rows = await db
    .select({
      id: buyerRefunds.id,
      orderId: buyerRefunds.orderId,
      orderRef: marketplaceOrders.orderRef,
      buyerName: marketplaceOrders.buyerName,
      buyerEmail: marketplaceOrders.buyerEmail,
      buyerPhone: marketplaceOrders.buyerPhone,
      amount: buyerRefunds.amount,
      currency: buyerRefunds.currency,
      dueAt: buyerRefunds.dueAt,
      status: buyerRefunds.status,
      paymentReference: buyerRefunds.paymentReference,
      recordedByAdminId: buyerRefunds.recordedByAdminId,
      verifiedByAdminId: buyerRefunds.verifiedByAdminId,
      recordedAt: buyerRefunds.recordedAt,
      verifiedAt: buyerRefunds.verifiedAt,
      reviewerNote: buyerRefunds.reviewerNote,
      createdAt: buyerRefunds.createdAt,
      updatedAt: buyerRefunds.updatedAt,
    })
    .from(buyerRefunds)
    .leftJoin(marketplaceOrders, eq(marketplaceOrders.id, buyerRefunds.orderId))
    .where(
      and(
        input.currency
          ? eq(buyerRefunds.currency, input.currency)
          : undefined,
        input.status ? eq(buyerRefunds.status, input.status) : undefined
      )
    )
    .orderBy(desc(buyerRefunds.createdAt), desc(buyerRefunds.id))
    .limit(pageSize)
    .offset(offset);

  return rows.map(row => ({
    ...row,
    amount: formatReserveAmount(row.amount, row.currency),
  }));
}

export async function ensureDueBuyerRefundInTransaction(
  tx: ReserveDbTransaction,
  order: ReserveOrderContext,
  now: Date
) {
  if (
    order.mode !== "retailer_partner" ||
    order.status !== "funded" ||
    !order.repaymentDueAt ||
    order.repaymentDueAt > now
  ) {
    return false;
  }

  const existingRefund = (
    await tx
      .select({ id: buyerRefunds.id })
      .from(buyerRefunds)
      .where(eq(buyerRefunds.orderId, order.id))
      .limit(1)
      .for("update")
  )[0];
  if (existingRefund) return false;

  const successfulRemittances = await tx
    .select({ amount: buyerRemittances.amount })
    .from(buyerRemittances)
    .where(
      and(
        eq(buyerRemittances.orderId, order.id),
        eq(buyerRemittances.status, "successful")
      )
    )
    .for("update");
  let successfulTotal = fromMinorUnits(0n, "NGN");
  for (const remittance of successfulRemittances) {
    successfulTotal = addMoney(
      successfulTotal,
      normalizeStoredAmount(remittance.amount, "NGN"),
      "NGN"
    );
  }
  if (
    toMinorUnits(successfulTotal, "NGN") >=
    toMinorUnits(normalizeStoredAmount(order.totalPayoutAmount, "NGN"), "NGN")
  ) {
    return false;
  }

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
      `Missing reserve allocation for retailer-partner order ${order.orderRef}.`
    );
  }
  if (allocation.currency !== "NGN") {
    throw new Error(
      `Reserve allocation currency must be NGN for order ${order.orderRef}; received ${allocation.currency}.`
    );
  }
  if (allocation.status !== "active") {
    throw new Error(
      `Reserve allocation status must be active for order ${order.orderRef}; received ${allocation.status}.`
    );
  }

  const reserveAccount = (
    await tx
      .select({ id: reserveAccounts.id })
      .from(reserveAccounts)
      .where(
        and(
          eq(reserveAccounts.id, allocation.reserveAccountId),
          eq(reserveAccounts.currency, "NGN")
        )
      )
      .limit(1)
      .for("update")
  )[0];
  if (!reserveAccount) {
    throw new Error(
      `Missing matching NGN reserve account for reserve allocation ${allocation.id} on order ${order.orderRef}.`
    );
  }

  const principal = normalizeStoredAmount(order.investmentAmount, "NGN");
  const allocationAmount = normalizeStoredAmount(allocation.amount, "NGN");
  if (
    toMinorUnits(principal, "NGN") !== toMinorUnits(allocationAmount, "NGN")
  ) {
    throw new Error(
      `Reserve allocation amount ${allocationAmount} does not exactly match order principal ${principal} for order ${order.orderRef}.`
    );
  }

  await tx
    .update(reserveAllocations)
    .set({ status: "refund_committed" })
    .where(
      and(
        eq(reserveAllocations.id, allocation.id),
        eq(reserveAllocations.orderId, order.id),
        eq(reserveAllocations.reserveAccountId, reserveAccount.id),
        eq(reserveAllocations.currency, "NGN"),
        eq(reserveAllocations.status, "active")
      )
    );
  await tx.insert(buyerRefunds).values({
    reserveAccountId: reserveAccount.id,
    orderId: order.id,
    allocationId: allocation.id,
    amount: principal,
    currency: "NGN",
    status: "due",
    dueAt: order.repaymentDueAt,
  });

  const refund = (
    await tx
      .select({ id: buyerRefunds.id })
      .from(buyerRefunds)
      .where(eq(buyerRefunds.orderId, order.id))
      .limit(1)
  )[0];
  if (!refund) {
    throw new Error("Could not load the new buyer refund obligation.");
  }
  await tx.insert(reserveTransactions).values({
    reserveAccountId: reserveAccount.id,
    currency: "NGN",
    amount: principal,
    transactionType: "buyer_refund",
    direction: "memo",
    eventKey: `buyer-refund-commitment:order:${order.id}:refund:${refund.id}`,
    referenceType: "buyer_refund",
    referenceId: refund.id,
    description: `Converted reserve allocation ${allocation.id} for retailer-partner order ${order.orderRef} to a buyer refund commitment.`,
  });

  return true;
}

export async function processDueBuyerRefunds() {
  const db = await dbOrThrow();
  const now = new Date();
  const dueOrders = await db
    .select({ id: marketplaceOrders.id })
    .from(marketplaceOrders)
    .where(
      and(
        eq(marketplaceOrders.mode, "retailer_partner"),
        eq(marketplaceOrders.status, "funded"),
        lte(marketplaceOrders.repaymentDueAt, now)
      )
    );

  let refundsCreated = 0;
  for (const candidate of dueOrders) {
    const created = await db.transaction(async tx => {
      const order = (
        await tx
          .select()
          .from(marketplaceOrders)
          .where(eq(marketplaceOrders.id, candidate.id))
          .limit(1)
          .for("update")
      )[0];
      if (!order) return false;
      return ensureDueBuyerRefundInTransaction(tx, order, now);
    });
    if (created) refundsCreated += 1;
  }

  return refundsCreated;
}

function formatReserveAmount(amount: string, currency: string) {
  return fromMinorUnits(
    toMinorUnits(normalizeStoredAmount(amount, currency), currency),
    currency
  );
}
