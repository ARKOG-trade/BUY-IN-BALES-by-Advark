import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  paystackPayments,
  reserveAllocations,
  reserveTransactions,
  retailerOrderAllocations,
  customerRetailerPartnerships,
} from "../drizzle/schema";
import {
  addCalendarMonths,
  confirmOrderPayment,
  confirmOrderPaymentInTransaction,
} from "./portalDb";

type TestState = {
  order: Record<string, any>;
  paystackAttempts: Array<Record<string, any>>;
  lines: Array<Record<string, any>>;
  listings: Array<Record<string, any>>;
  allocation: Record<string, any> | null;
  transactions: Array<Record<string, any>>;
  retailerAllocations: Array<Record<string, any>>;
  partnerships: Array<Record<string, any>>;
  nextRetailerAllocationId: number;
  stockUpdates: number;
  lockedTables: unknown[];
};

class SelectBuilder {
  private source: unknown;

  constructor(private readonly state: TestState) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  where() {
    return this;
  }

  limit() {
    return this;
  }

  orderBy() {
    return this;
  }

  for() {
    if (this.source) this.state.lockedTables.push(this.source);
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown) {
    let rows: unknown[] = [];
    if (this.source === marketplaceOrders) rows = [this.state.order];
    if (this.source === paystackPayments) {
      rows = this.state.paystackAttempts.filter(attempt =>
        ["initialized", "refund_required", "reconciliation_required"].includes(
          attempt.status,
        ),
      );
    }
    if (this.source === marketplaceOrderLines) rows = this.state.lines;
    if (this.source === marketplaceListings) rows = this.state.listings;
    if (this.source === reserveAllocations && this.state.allocation) {
      rows = [this.state.allocation];
    }
    if (this.source === retailerOrderAllocations) {
      rows = this.state.retailerAllocations.slice(-1);
    }
    return Promise.resolve(rows).then(resolve);
  }
}

class MutationBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
    private readonly operation: "insert" | "update",
  ) {}

  values(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where() {
    return this;
  }

  then(resolve: (result: unknown) => unknown) {
    if (this.operation === "insert" && this.table === reserveTransactions) {
      this.state.transactions.push(this.valuesToWrite);
    } else if (
      this.operation === "insert" &&
      this.table === retailerOrderAllocations
    ) {
      this.state.retailerAllocations.push({
        id: this.state.nextRetailerAllocationId++,
        ...this.valuesToWrite,
      });
    } else if (
      this.operation === "insert" &&
      this.table === customerRetailerPartnerships
    ) {
      this.state.partnerships.push(this.valuesToWrite);
    } else if (this.operation === "update") {
      if (this.table === marketplaceOrders) {
        Object.assign(this.state.order, this.valuesToWrite);
      } else if (
        this.table === marketplaceListings &&
        this.valuesToWrite.quantityAvailable
      ) {
        this.state.stockUpdates += 1;
      } else if (
        this.table === reserveAllocations &&
        this.state.allocation
      ) {
        Object.assign(this.state.allocation, this.valuesToWrite);
      }
    }
    return Promise.resolve(resolve({}));
  }
}

function makeState({
  mode = "direct",
  hasHold = false,
}: {
  mode?: "direct" | "retailer_partner" | "customer_funded";
  hasHold?: boolean;
} = {}): TestState {
  const now = new Date();
  return {
    order: {
      id: 21,
      orderRef: "BIB-MANUAL",
      mode,
      buyerName: "Test Buyer",
      buyerEmail: "buyer@example.com",
      investmentAmount: "100.00",
      logisticsFee: "0.00",
      totalPayoutAmount: mode === "direct" ? "0.00" : "150.00",
      paymentStatus: "pending",
      status: "payment_pending",
      manualPaymentConfirmed: 0,
      stockReservedAt: hasHold ? now : null,
      paymentExpiresAt: hasHold
        ? new Date(now.getTime() + 10 * 60 * 1000)
        : null,
      fundedAt: null,
      repaymentDueAt: null,
    },
    paystackAttempts: [],
    lines: [{ listingId: 7, quantity: 2 }],
    listings: [
      {
        id: 7,
        status: "published",
        quantityAvailable: hasHold ? 8 : 10,
        currency: "NGN",
      },
    ],
    allocation:
      mode === "retailer_partner" && hasHold
        ? {
            id: 30,
            orderId: 21,
            reserveAccountId: 4,
            amount: "100.00000000",
            currency: "NGN",
            status: "payment_pending",
          }
        : null,
    transactions: [],
    retailerAllocations: [],
    partnerships: [],
    nextRetailerAllocationId: 100,
    stockUpdates: 0,
    lockedTables: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    update: (table: unknown) => new MutationBuilder(state, table, "update"),
    insert: (table: unknown) => new MutationBuilder(state, table, "insert"),
  };
  getDbMock.mockResolvedValue({
    transaction: (callback: (transaction: any) => Promise<unknown>) =>
      callback(tx),
  });
}

beforeEach(() => getDbMock.mockReset());

describe("manual order payment compatibility with checkout holds", () => {
  it("keeps legacy manual confirmation and deducts stock exactly once", async () => {
    const state = makeState();
    installDatabase(state);

    await confirmOrderPayment(state.order.id, true);

    expect(state.order).toMatchObject({
      status: "funded",
      paymentStatus: "confirmed",
      manualPaymentConfirmed: 1,
    });
    expect(state.stockUpdates).toBe(1);
  });

  it("does not deduct stock again when manual confirmation uses an active hold", async () => {
    const state = makeState({ hasHold: true });
    installDatabase(state);

    await confirmOrderPayment(state.order.id, true);

    expect(state.order.status).toBe("funded");
    expect(state.stockUpdates).toBe(0);
  });

  it("confirms a bank transfer without deducting its reserved stock again", async () => {
    const state = makeState({ hasHold: true });
    const stockReservedAt = state.order.stockReservedAt;
    state.order.paymentProvider = "bank_transfer";
    installDatabase(state);
    const db = await getDbMock();

    await db.transaction((tx: any) =>
      confirmOrderPaymentInTransaction(
        tx,
        state.order,
        new Date(),
        "bank_transfer",
      ),
    );

    expect(state.order).toMatchObject({
      status: "funded",
      paymentStatus: "confirmed",
      paymentProvider: "bank_transfer",
      paymentExpiresAt: null,
    });
    expect(state.order.stockReservedAt).toEqual(stockReservedAt);
    expect(state.stockUpdates).toBe(0);
  });

  it.each([
    "initialized",
    "refund_required",
    "reconciliation_required",
  ] as const)(
    "rejects manual confirmation while a Paystack attempt is %s",
    async status => {
      const state = makeState({ mode: "customer_funded" });
      state.order.paymentProvider = "paystack";
      state.lines = [
        { listingId: 7, retailerId: 101, quantity: 2, lineAmount: "100.00" },
      ];
      state.paystackAttempts = [
        { id: 55, orderId: state.order.id, status },
      ];
      installDatabase(state);

      await expect(
        confirmOrderPayment(state.order.id, true),
      ).rejects.toThrow(
        "A Paystack payment attempt must be resolved before manually confirming this order.",
      );

      expect(state.lockedTables).toContain(marketplaceOrders);
      expect(state.lockedTables).toContain(paystackPayments);
      expect(state.order.status).toBe("payment_pending");
      expect(state.retailerAllocations).toHaveLength(0);
      expect(state.partnerships).toHaveLength(0);
      expect(state.stockUpdates).toBe(0);
    },
  );

  it.each(["failed", "expired"] as const)(
    "allows manual bank-transfer confirmation after a terminal Paystack %s attempt",
    async status => {
      const state = makeState({ mode: "customer_funded" });
      state.lines = [
        { listingId: 7, retailerId: 101, quantity: 2, lineAmount: "100.00" },
      ];
      state.paystackAttempts = [
        { id: 55, orderId: state.order.id, status },
      ];
      installDatabase(state);

      await confirmOrderPayment(state.order.id, true);

      expect(state.order).toMatchObject({
        status: "funded",
        paymentStatus: "confirmed",
        manualPaymentConfirmed: 1,
      });
      expect(state.retailerAllocations).toHaveLength(1);
      expect(state.partnerships).toHaveLength(1);
    },
  );

  it("activates a partner reserve hold without creating a duplicate allocation", async () => {
    const state = makeState({ mode: "retailer_partner", hasHold: true });
    installDatabase(state);

    await confirmOrderPayment(state.order.id, true);

    expect(state.allocation?.status).toBe("active");
    expect(state.stockUpdates).toBe(0);
    expect(state.transactions).toHaveLength(1);
    expect(state.order.manualPaymentConfirmed).toBe(1);
    expect(state.order.repaymentDueAt).toBeInstanceOf(Date);
  });

  it("creates customer-funded allocations and repayment records for each retailer", async () => {
    const state = makeState({ mode: "customer_funded" });
    state.order.logisticsFee = "10000.00";
    state.lines = [
      { listingId: 7, retailerId: 101, quantity: 1, lineAmount: "60.00" },
      { listingId: 7, retailerId: 202, quantity: 1, lineAmount: "40.00" },
    ];
    installDatabase(state);

    await confirmOrderPayment(state.order.id, true);

    expect(state.order).toMatchObject({
      status: "funded",
      paymentStatus: "confirmed",
      manualPaymentConfirmed: 1,
      repaymentDueAt: null,
    });
    expect(state.retailerAllocations).toHaveLength(2);
    expect(state.partnerships).toHaveLength(2);

    expect(state.retailerAllocations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orderId: 21,
          retailerId: 101,
          quantity: 1,
          principalAmount: "60.00",
          status: "pending",
        }),
        expect.objectContaining({
          orderId: 21,
          retailerId: 202,
          quantity: 1,
          principalAmount: "40.00",
          status: "pending",
        }),
      ]),
    );

    const first = state.partnerships.find(item => item.retailerId === 101);
    const second = state.partnerships.find(item => item.retailerId === 202);

    expect(first).toMatchObject({
      customerName: "Test Buyer",
      customerEmail: "buyer@example.com",
      principalAmount: "60.00",
      profitAmount: "30.00",
      totalPayoutAmount: "90.00",
      status: "active",
    });
    expect(second).toMatchObject({
      customerName: "Test Buyer",
      customerEmail: "buyer@example.com",
      principalAmount: "40.00",
      profitAmount: "20.00",
      totalPayoutAmount: "60.00",
      status: "active",
    });
    expect(first.dueAt).toEqual(addCalendarMonths(first.fundedAt, 3));
    expect(second.dueAt).toEqual(addCalendarMonths(second.fundedAt, 3));
    expect(state.stockUpdates).toBe(1);
  });

  it("does not create duplicate customer-funded records on repeated confirmation", async () => {
    const state = makeState({ mode: "customer_funded" });
    state.lines = [
      { listingId: 7, retailerId: 101, quantity: 1, lineAmount: "60.00" },
      { listingId: 7, retailerId: 202, quantity: 1, lineAmount: "40.00" },
    ];
    installDatabase(state);

    await confirmOrderPayment(state.order.id, true);
    await confirmOrderPayment(state.order.id, true);

    expect(state.retailerAllocations).toHaveLength(2);
    expect(state.partnerships).toHaveLength(2);
    expect(state.stockUpdates).toBe(1);
  });

  it("does not create customer-funded records when the checkout hold has expired", async () => {
    const state = makeState({ mode: "customer_funded", hasHold: true });
    state.lines = [
      { listingId: 7, retailerId: 101, quantity: 1, lineAmount: "100.00" },
    ];
    state.order.paymentExpiresAt = new Date(Date.now() - 60_000);
    installDatabase(state);

    await expect(
      confirmOrderPayment(state.order.id, true),
    ).rejects.toThrow("The checkout stock hold has expired.");

    expect(state.retailerAllocations).toHaveLength(0);
    expect(state.partnerships).toHaveLength(0);
    expect(state.order.status).toBe("payment_pending");
  });

  it("preserves the rule that funded orders cannot be unconfirmed", async () => {
    const state = makeState();
    state.order.status = "funded";
    installDatabase(state);

    await expect(
      confirmOrderPayment(state.order.id, false),
    ).rejects.toThrow("A funded order cannot be unconfirmed");
  });
});
