import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  customerRetailerPartnerships,
  customerRetailerRepayments,
} from "../drizzle/schema";
import {
  submitCustomerRetailerRepayment,
  reviewCustomerRetailerRepayment,
} from "./portalDb";

type TestState = {
  selectResults: unknown[][];
  inserts: Array<{ table: unknown; values: Record<string, unknown> }>;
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

  orderBy() {
    return this;
  }

  innerJoin() {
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

class InsertBuilder {
  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  values(values: Record<string, unknown>) {
    this.state.inserts.push({ table: this.table, values });
    return Promise.resolve({});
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
    inserts: [],
    updates: [],
    locks: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    insert: (table: unknown) => new InsertBuilder(state, table),
    update: (table: unknown) => new UpdateBuilder(state, table),
  };

  getDbMock.mockResolvedValue({
    transaction: (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
  });
}

const partnership = {
  id: 51,
  retailerId: 7,
  principalAmount: "100.00",
  profitAmount: "50.00",
  totalPayoutAmount: "150.00",
  amountRepaid: "20.00",
  status: "partially_repaid",
};

const pendingRepayment = {
  id: 61,
  partnershipId: 51,
  amount: "30.00",
  status: "pending",
};

const verifiedRepayment = {
  ...pendingRepayment,
  status: "pending",
};

beforeEach(() => getDbMock.mockReset());

describe("customer-funded retailer repayment submission", () => {
  it("records a valid repayment as pending", async () => {
    const state = makeState([
      [partnership],
      [pendingRepayment],
    ]);
    installDatabase(state);

    await submitCustomerRetailerRepayment({
      partnershipId: 51,
      retailerId: 7,
      amount: "40.00",
      paymentReference: "BANK-123",
      evidenceUrl: null,
    });

    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0]).toMatchObject({
      table: customerRetailerRepayments,
      values: {
        partnershipId: 51,
        amount: "40.00",
        paymentReference: "BANK-123",
        evidenceUrl: null,
        status: "pending",
      },
    });
    expect(state.locks).toContain(customerRetailerPartnerships);
    expect(state.locks).toContain(customerRetailerRepayments);
  });

  it("rejects a repayment belonging to another retailer", async () => {
    const state = makeState([[]]);
    installDatabase(state);

    await expect(
      submitCustomerRetailerRepayment({
        partnershipId: 51,
        retailerId: 8,
        amount: "10.00",
        paymentReference: "BANK-123",
        evidenceUrl: null,
      }),
    ).rejects.toThrow("Customer repayment record not found.");

    expect(state.inserts).toHaveLength(0);
  });

  it("counts existing pending submissions when checking the available balance", async () => {
    const state = makeState([
      [partnership],
      [
        { amount: "30.00" },
        { amount: "40.00" },
      ],
    ]);
    installDatabase(state);

    await expect(
      submitCustomerRetailerRepayment({
        partnershipId: 51,
        retailerId: 7,
        amount: "61.00",
        paymentReference: "BANK-456",
        evidenceUrl: null,
      }),
    ).rejects.toThrow("This repayment exceeds the available outstanding balance.");

    expect(state.inserts).toHaveLength(0);
  });

  it("allows a submission within the remaining balance after pending amounts", async () => {
    const state = makeState([
      [partnership],
      [{ amount: "30.00" }],
    ]);
    installDatabase(state);

    await submitCustomerRetailerRepayment({
      partnershipId: 51,
      retailerId: 7,
      amount: "99.00",
      paymentReference: null,
      evidenceUrl: "https://example.com/receipt",
    });

    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0].values.amount).toBe("99.00");
  });

  it("requires a payment reference or evidence URL", async () => {
    const state = makeState([
      [partnership],
      [],
    ]);
    installDatabase(state);

    await expect(
      submitCustomerRetailerRepayment({
        partnershipId: 51,
        retailerId: 7,
        amount: "10.00",
        paymentReference: null,
        evidenceUrl: null,
      }),
    ).rejects.toThrow("Provide a payment reference or payment evidence before submitting.");

    expect(state.inserts).toHaveLength(0);
  });

  it("rejects submissions after the partnership has been fully repaid", async () => {
    const state = makeState([
      [{ ...partnership, status: "repaid" }],
    ]);
    installDatabase(state);

    await expect(
      submitCustomerRetailerRepayment({
        partnershipId: 51,
        retailerId: 7,
        amount: "10.00",
        paymentReference: "BANK-789",
        evidenceUrl: null,
      }),
    ).rejects.toThrow("This customer repayment has already been completed.");

    expect(state.inserts).toHaveLength(0);
  });
});

describe("Super Admin customer-funded repayment review", () => {
  it("verifies a repayment and updates the partnership balance", async () => {
    const state = makeState([
      [{ partnershipId: 51 }],
      [partnership],
      [verifiedRepayment],
    ]);
    installDatabase(state);

    await reviewCustomerRetailerRepayment(61, "verified", 99);

    expect(state.updates).toHaveLength(2);
    expect(state.updates).toContainEqual({
      table: customerRetailerPartnerships,
      values: {
        amountRepaid: "50.00",
        status: "partially_repaid",
      },
    });

    expect(state.updates[1]).toMatchObject({
      table: customerRetailerRepayments,
      values: {
        status: "verified",
        reviewedByAdminId: 99,
        rejectionReason: null,
      },
    });
    expect(state.updates[1].values.reviewedAt).toBeInstanceOf(Date);
  });

  it("marks the partnership repaid when the verified balance reaches the full payout", async () => {
    const state = makeState([
      [{ partnershipId: 51 }],
      [{ ...partnership, amountRepaid: "120.00" }],
      [{ ...verifiedRepayment, amount: "30.00" }],
    ]);
    installDatabase(state);

    await reviewCustomerRetailerRepayment(61, "verified", 99);

    expect(state.updates[0]).toMatchObject({
      table: customerRetailerPartnerships,
      values: {
        amountRepaid: "150.00",
        status: "repaid",
      },
    });
  });

  it("rejects a repayment without increasing the partnership balance", async () => {
    const state = makeState([
      [{ partnershipId: 51 }],
      [partnership],
      [verifiedRepayment],
    ]);
    installDatabase(state);

    await reviewCustomerRetailerRepayment(
      61,
      "rejected",
      99,
      "Payment could not be confirmed.",
    );

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: customerRetailerRepayments,
      values: {
        status: "rejected",
        reviewedByAdminId: 99,
        rejectionReason: "Payment could not be confirmed.",
      },
    });
  });

  it("does not review a submission twice", async () => {
    const state = makeState([
      [{ partnershipId: 51 }],
      [partnership],
      [{ ...verifiedRepayment, status: "verified" }],
    ]);
    installDatabase(state);

    await expect(
      reviewCustomerRetailerRepayment(61, "verified", 99),
    ).rejects.toThrow("This repayment submission has already been reviewed.");

    expect(state.updates).toHaveLength(0);
  });

  it("rejects verification that would exceed the total payout", async () => {
    const state = makeState([
      [{ partnershipId: 51 }],
      [{ ...partnership, amountRepaid: "140.00" }],
      [{ ...verifiedRepayment, amount: "20.00" }],
    ]);
    installDatabase(state);

    await expect(
      reviewCustomerRetailerRepayment(61, "verified", 99),
    ).rejects.toThrow("This verification would exceed the outstanding balance.");

    expect(state.updates).toHaveLength(0);
  });

  it("rejects a repayment submission that does not exist", async () => {
    const state = makeState([[]]);
    installDatabase(state);

    await expect(
      reviewCustomerRetailerRepayment(999, "verified", 99),
    ).rejects.toThrow("Customer repayment submission not found.");

    expect(state.updates).toHaveLength(0);
  });
});