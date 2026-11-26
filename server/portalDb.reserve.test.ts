import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  buyerRefunds,
  buyerRemittances,
  marketplaceOrders,
  reserveAccounts,
  reserveAllocations,
  reserveTransactions,
} from "../drizzle/schema";
import type { ReserveDbTransaction } from "./reserveDb";
import { processDueBuyerRefunds } from "./reserveDb";
import { RemittanceReviewError, reviewRemittance } from "./portalDb";

type TestState = {
  workflow: "review" | "process";
  order: typeof marketplaceOrders.$inferSelect;
  remittance: typeof buyerRemittances.$inferSelect;
  successfulRemittances: Array<{ amount: string }>;
  allocation: typeof reserveAllocations.$inferSelect;
  allocationPresent: boolean;
  account: typeof reserveAccounts.$inferSelect;
  accountPresent: boolean;
  refunds: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  remittanceSelectCount: number;
  nextRefundId: number;
};

function selectRows(state: TestState, source: unknown): unknown[] {
  if (source === marketplaceOrders) return [state.order];
  if (source === buyerRemittances) {
    state.remittanceSelectCount += 1;
    if (state.workflow === "review" && state.remittanceSelectCount <= 2) {
      return [state.remittance];
    }
    return [
      ...state.successfulRemittances,
      ...(state.remittance.status === "successful"
        ? [{ amount: state.remittance.amount }]
        : []),
    ];
  }
  if (source === buyerRefunds) {
    return state.refunds.filter(refund => refund.orderId === state.order.id);
  }
  if (source === reserveAllocations) {
    return state.allocationPresent ? [state.allocation] : [];
  }
  if (source === reserveAccounts) {
    return state.accountPresent ? [state.account] : [];
  }
  if (source === reserveTransactions) return [];
  return [];
}

class SelectBuilder {
  private source: unknown;

  constructor(private readonly state: TestState) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  where(..._conditions: unknown[]) {
    return this;
  }

  limit(_limit: number) {
    return this;
  }

  for(_lock: "update") {
    return this;
  }

  orderBy(..._columns: unknown[]) {
    return this;
  }

  offset(_offset: number) {
    return this;
  }

  then(resolve: (value: unknown[]) => unknown) {
    return Promise.resolve(resolve(selectRows(this.state, this.source)));
  }
}

class MutationBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
    private readonly operation: "update" | "insert"
  ) {}

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  values(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where(..._conditions: unknown[]) {
    return this;
  }

  then(resolve: (value: unknown) => unknown) {
    if (this.operation === "update") {
      if (this.table === buyerRemittances) {
        Object.assign(this.state.remittance, this.valuesToWrite);
      } else if (this.table === reserveAllocations) {
        Object.assign(this.state.allocation, this.valuesToWrite);
      } else if (this.table === reserveAccounts) {
        Object.assign(this.state.account, this.valuesToWrite);
      }
    } else if (this.table === buyerRefunds) {
      this.state.refunds.push({
        ...this.valuesToWrite,
        id: this.state.nextRefundId++,
      });
    } else if (this.table === reserveTransactions) {
      this.state.transactions.push(this.valuesToWrite);
    }
    return Promise.resolve(resolve({}));
  }
}

function makeDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    update: (table: unknown) => new MutationBuilder(state, table, "update"),
    insert: (table: unknown) => new MutationBuilder(state, table, "insert"),
  };
  return {
    select: () => new SelectBuilder(state),
    transaction: <T>(
      callback: (transaction: ReserveDbTransaction) => Promise<T>
    ) => callback(tx as unknown as ReserveDbTransaction),
  };
}

function makeState({
  deadline = new Date(Date.now() + 60 * 60 * 1000),
  remittanceAmount = "150.00",
  successfulAmounts = [],
  workflow = "review",
}: {
  deadline?: Date;
  remittanceAmount?: string;
  successfulAmounts?: string[];
  workflow?: "review" | "process";
} = {}): TestState {
  const now = new Date();
  return {
    workflow,
    order: {
      id: 42,
      orderRef: "BIB-42",
      buyerName: "Buyer",
      buyerEmail: "buyer@example.test",
      buyerPhone: "0000000000",
      deliveryLocation: "Lagos",
      mode: "retailer_partner",
      retailerId: 7,
      investmentAmount: "100.00",
      profitAmount: "50.00",
      totalPayoutAmount: "150.00",
      paymentStatus: "confirmed",
      status: "funded",
      manualPaymentConfirmed: 1,
      fundedAt: now,
      repaymentDueAt: deadline,
      createdAt: now,
      updatedAt: now,
    },
    remittance: {
      id: 19,
      orderId: 42,
      retailerId: 7,
      amount: remittanceAmount,
      note: null,
      status: "recorded",
      reviewedByAdminId: null,
      reviewedAt: null,
      createdAt: now,
    },
    successfulRemittances: successfulAmounts.map(amount => ({ amount })),
    allocation: {
      id: 23,
      reserveAccountId: 31,
      orderId: 42,
      amount: "100.00000000",
      currency: "NGN",
      status: "active",
      allocatedAt: now,
      releasedAt: null,
      consumedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    allocationPresent: true,
    account: {
      id: 31,
      currency: "NGN",
      verifiedCashBalance: "20.00000000",
      createdAt: now,
      updatedAt: now,
    },
    accountPresent: true,
    refunds: [],
    transactions: [],
    remittanceSelectCount: 0,
    nextRefundId: 51,
  };
}

function useDatabase(state: TestState) {
  getDbMock.mockResolvedValue(makeDatabase(state) as never);
}

beforeEach(() => {
  getDbMock.mockReset();
});

describe("retailer remittance reserve accounting", () => {
  it("releases an active allocation exactly once after full pre-deadline payout", async () => {
    const state = makeState({ remittanceAmount: "150.00" });
    useDatabase(state);

    await reviewRemittance(state.remittance.id, "successful", 5);

    expect(state.allocation.status).toBe("released");
    expect(
      state.transactions.filter(
        entry => entry.transactionType === "allocation_release"
      )
    ).toHaveLength(1);
    expect(state.transactions[0]).toMatchObject({
      amount: "100.00",
      direction: "memo",
      eventKey: "reserve-allocation-release:order:42",
    });

    state.remittanceSelectCount = 0;
    await expect(
      reviewRemittance(state.remittance.id, "successful", 5)
    ).rejects.toBeInstanceOf(RemittanceReviewError);
    expect(
      state.transactions.filter(
        entry => entry.transactionType === "allocation_release"
      )
    ).toHaveLength(1);
  });

  it("keeps the active allocation for a partial pre-deadline payout", async () => {
    const state = makeState({ remittanceAmount: "50.00" });
    useDatabase(state);

    await reviewRemittance(state.remittance.id, "successful", 5);

    expect(state.allocation.status).toBe("active");
    expect(
      state.transactions.filter(
        entry => entry.transactionType === "allocation_release"
      )
    ).toHaveLength(0);
  });

  it("creates a principal-only refund commitment for partial repayment at deadline", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      remittanceAmount: "60.00",
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    useDatabase(state);

    expect(await processDueBuyerRefunds()).toBe(1);
    expect(state.allocation.status).toBe("refund_committed");
    expect(state.refunds).toHaveLength(1);
    expect(state.refunds[0]).toMatchObject({
      amount: "100.00",
      currency: "NGN",
      status: "due",
      reserveAccountId: state.account.id,
      allocationId: state.allocation.id,
      orderId: state.order.id,
      dueAt: state.order.repaymentDueAt,
    });
  });

  it("records late repayment as recovery without changing the refund commitment", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      remittanceAmount: "30.00",
      successfulAmounts: ["20.00"],
    });
    useDatabase(state);

    await reviewRemittance(state.remittance.id, "successful", 5);

    expect(state.account.verifiedCashBalance).toBe("50.00");
    expect(state.allocation.status).toBe("refund_committed");
    expect(state.refunds).toHaveLength(1);
    expect(state.refunds[0]).toMatchObject({
      amount: "100.00",
      status: "due",
    });
    expect(
      state.transactions.filter(
        entry => entry.transactionType === "retailer_recovery"
      )
    ).toEqual([
      expect.objectContaining({
        amount: "30.00",
        direction: "credit",
        eventKey: "retailer-recovery:remittance:19",
        referenceType: "buyer_remittance",
        referenceId: state.remittance.id,
      }),
    ]);

    state.remittanceSelectCount = 0;
    await expect(
      reviewRemittance(state.remittance.id, "successful", 5)
    ).rejects.toBeInstanceOf(RemittanceReviewError);
    expect(
      state.transactions.filter(
        entry => entry.transactionType === "retailer_recovery"
      )
    ).toHaveLength(1);
    expect(state.account.verifiedCashBalance).toBe("50.00");
    expect(state.allocation.status).toBe("refund_committed");
  });

  it("does not change reserve state for a failed remittance", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      remittanceAmount: "30.00",
      successfulAmounts: ["20.00"],
    });
    useDatabase(state);

    await reviewRemittance(state.remittance.id, "failed", 5);

    expect(state.remittance.status).toBe("failed");
    expect(state.account.verifiedCashBalance).toBe("20.00000000");
    expect(state.allocation.status).toBe("active");
    expect(state.refunds).toHaveLength(0);
    expect(state.transactions).toHaveLength(0);
  });

  it("throws when the overdue order has no reserve allocation", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    state.allocationPresent = false;
    useDatabase(state);

    await expect(processDueBuyerRefunds()).rejects.toThrow(
      "Missing reserve allocation"
    );
  });

  it("throws when the reserve allocation currency is not NGN", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    state.allocation.currency = "USD";
    useDatabase(state);

    await expect(processDueBuyerRefunds()).rejects.toThrow(
      "Reserve allocation currency must be NGN"
    );
  });

  it("throws when the reserve allocation is not active", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    state.allocation.status = "released";
    useDatabase(state);

    await expect(processDueBuyerRefunds()).rejects.toThrow(
      "Reserve allocation status must be active"
    );
  });

  it("throws when the matching NGN reserve account is missing", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    state.accountPresent = false;
    useDatabase(state);

    await expect(processDueBuyerRefunds()).rejects.toThrow(
      "Missing matching NGN reserve account"
    );
  });

  it("throws when the allocation amount differs from the order principal", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    state.allocation.amount = "90.00000000";
    useDatabase(state);

    await expect(processDueBuyerRefunds()).rejects.toThrow(
      "does not exactly match order principal"
    );
  });

  it("returns no action when the order is not eligible or not yet due", async () => {
    const ineligible = makeState({
      deadline: new Date(Date.now() - 1000),
      workflow: "process",
    });
    ineligible.order.status = "pending";
    useDatabase(ineligible);
    expect(await processDueBuyerRefunds()).toBe(0);

    const notDue = makeState({
      deadline: new Date(Date.now() + 60 * 1000),
      workflow: "process",
    });
    useDatabase(notDue);
    expect(await processDueBuyerRefunds()).toBe(0);
  });

  it("returns no action when a buyer refund already exists", async () => {
    const state = makeState({
      deadline: new Date(Date.now() - 1000),
      successfulAmounts: ["50.00"],
      workflow: "process",
    });
    state.refunds.push({ id: 88, orderId: state.order.id });
    useDatabase(state);

    expect(await processDueBuyerRefunds()).toBe(0);
    expect(state.allocation.status).toBe("active");
  });

  it("does not create a due refund after full successful payout before deadline", async () => {
    const state = makeState({ remittanceAmount: "150.00" });
    useDatabase(state);

    await reviewRemittance(state.remittance.id, "successful", 5);
    expect(state.allocation.status).toBe("released");

    state.order.repaymentDueAt = new Date(Date.now() - 1000);
    state.workflow = "process";
    state.remittanceSelectCount = 0;
    useDatabase(state);

    expect(await processDueBuyerRefunds()).toBe(0);
    expect(state.refunds).toHaveLength(0);
    expect(state.allocation.status).toBe("released");
  });
});
