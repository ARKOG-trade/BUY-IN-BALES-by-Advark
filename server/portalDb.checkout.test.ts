import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  reserveAllocations,
  reserveTransactions,
} from "../drizzle/schema";
import { confirmOrderPayment } from "./portalDb";

type TestState = {
  order: Record<string, any>;
  lines: Array<Record<string, any>>;
  listings: Array<Record<string, any>>;
  allocation: Record<string, any> | null;
  transactions: Array<Record<string, any>>;
  stockUpdates: number;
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
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown) {
    let rows: unknown[] = [];
    if (this.source === marketplaceOrders) rows = [this.state.order];
    if (this.source === marketplaceOrderLines) rows = this.state.lines;
    if (this.source === marketplaceListings) rows = this.state.listings;
    if (this.source === reserveAllocations && this.state.allocation) {
      rows = [this.state.allocation];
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
  mode?: "direct" | "retailer_partner";
  hasHold?: boolean;
} = {}): TestState {
  const now = new Date();
  return {
    order: {
      id: 21,
      orderRef: "BIB-MANUAL",
      mode,
      investmentAmount: "100.00",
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
    stockUpdates: 0,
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

  it("preserves the rule that funded orders cannot be unconfirmed", async () => {
    const state = makeState();
    state.order.status = "funded";
    installDatabase(state);

    await expect(
      confirmOrderPayment(state.order.id, false),
    ).rejects.toThrow("A funded order cannot be unconfirmed");
  });
});
