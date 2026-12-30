import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  customerRetailerPartnerships,
  marketplaceOrders,
  portalAccounts,
  retailerOrderAllocations,
} from "../drizzle/schema";
import {
  acceptCustomerFundedAllocation,
  completeCustomerFundedAllocation,
} from "./portalDb";

type TestState = {
  selectResults: unknown[][];
  updates: Array<{ table: unknown; values: Record<string, unknown> }>;
  locks: unknown[];
};

class SelectBuilder {
  private source: unknown;
  private locked = false;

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

  for() {
    this.locked = true;
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown) {
    if (this.locked) this.state.locks.push(this.source);
    const rows = this.state.selectResults.shift() ?? [];
    return Promise.resolve(rows).then(resolve);
  }
}

class UpdateBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where() {
    return this;
  }

  then(resolve: (result: unknown) => unknown) {
    this.state.updates.push({
      table: this.table,
      values: this.valuesToWrite,
    });
    return Promise.resolve(resolve({}));
  }
}

function makeState(selectResults: unknown[][]): TestState {
  return {
    selectResults: [...selectResults],
    updates: [],
    locks: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    update: (table: unknown) => new UpdateBuilder(state, table),
  };

  getDbMock.mockResolvedValue({
    transaction: (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
  });
}

const approvedRetailer = {
  id: 7,
  role: "retailer",
  approvalStatus: "approved",
};

const pendingAllocation = {
  id: 41,
  orderId: 21,
  retailerId: 7,
  quantity: 2,
  principalAmount: "100.00",
  status: "pending",
};

const acceptedAllocation = {
  ...pendingAllocation,
  status: "accepted",
  acceptedAt: new Date("2026-12-20T10:00:00.000Z"),
};

const fundedOrder = {
  id: 21,
  status: "funded",
  mode: "customer_funded",
};

const partnership = {
  id: 51,
  allocationId: 41,
  principalAmount: "100.00",
  profitAmount: "50.00",
  totalPayoutAmount: "150.00",
  amountRepaid: "20.00",
  status: "partially_repaid",
};

beforeEach(() => getDbMock.mockReset());

describe("customer-funded retailer allocation handling", () => {
  it("accepts a pending allocation for its approved retailer", async () => {
    const state = makeState([
      [approvedRetailer],
      [pendingAllocation],
      [fundedOrder],
      [partnership],
      [],
    ]);
    installDatabase(state);

    await acceptCustomerFundedAllocation(41, 7);

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: retailerOrderAllocations,
      values: { status: "accepted" },
    });
    expect(state.updates[0].values.acceptedAt).toBeInstanceOf(Date);
    expect(state.locks).toContain(portalAccounts);
    expect(state.locks).toContain(retailerOrderAllocations);
    expect(state.locks).toContain(marketplaceOrders);
  });

  it("rejects acceptance when the allocation belongs to another retailer", async () => {
    const state = makeState([
      [approvedRetailer],
      [],
    ]);
    installDatabase(state);

    await expect(
      acceptCustomerFundedAllocation(41, 8),
    ).rejects.toThrow("Customer-funded allocation not found.");

    expect(state.updates).toHaveLength(0);
  });

  it("rejects an account that is not an approved retailer", async () => {
    const state = makeState([
      { id: 7, role: "supplier", approvalStatus: "approved" },
    ]);
    installDatabase(state);

    await expect(
      acceptCustomerFundedAllocation(41, 7),
    ).rejects.toThrow(
      "Only approved retailers can accept customer-funded orders.",
    );

    expect(state.updates).toHaveLength(0);
  });

  it("rejects acceptance when another customer-funded allocation is active", async () => {
    const state = makeState([
      [approvedRetailer],
      [pendingAllocation],
      [fundedOrder],
      [partnership],
      [{ id: 99 }],
    ]);
    installDatabase(state);

    await expect(
      acceptCustomerFundedAllocation(41, 7),
    ).rejects.toThrow(
      "Complete your current customer-funded order before accepting another.",
    );

    expect(state.updates).toHaveLength(0);
    expect(state.locks.filter(table => table === portalAccounts)).toHaveLength(1);
    expect(state.locks.filter(table => table === retailerOrderAllocations)).toHaveLength(2);
  });

  it("rejects an allocation whose order is not funded", async () => {
    const state = makeState([
      [approvedRetailer],
      [pendingAllocation],
      [{ id: 21, status: "payment_pending", mode: "customer_funded" }],
    ]);
    installDatabase(state);

    await expect(
      acceptCustomerFundedAllocation(41, 7),
    ).rejects.toThrow(
      "Only funded customer-funded allocations can be accepted.",
    );

    expect(state.updates).toHaveLength(0);
  });

  it("completes an accepted allocation without changing its repayment record", async () => {
    const state = makeState([
      [approvedRetailer],
      [acceptedAllocation],
      [fundedOrder],
    ]);
    installDatabase(state);

    await completeCustomerFundedAllocation(41, 7);

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: retailerOrderAllocations,
      values: { status: "completed" },
    });
    expect(state.updates[0].values.completedAt).toBeInstanceOf(Date);
    expect(state.locks).toContain(portalAccounts);
    expect(state.locks).toContain(retailerOrderAllocations);
    expect(state.locks).toContain(marketplaceOrders);
    expect(state.updates.some(item =>
      item.table === customerRetailerPartnerships
    )).toBe(false);
  });

  it("does not complete an allocation that has not been accepted", async () => {
    const state = makeState([
      [approvedRetailer],
      [pendingAllocation],
      [fundedOrder],
    ]);
    installDatabase(state);

    await expect(
      completeCustomerFundedAllocation(41, 7),
    ).rejects.toThrow("Only an accepted allocation can be completed.");

    expect(state.updates).toHaveLength(0);
  });
});