import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListings,
  portalAccounts,
  retailerListingOffers,
} from "../drizzle/schema";
import {
  getRetailerListingOffers,
  submitRetailerListingOffer,
} from "./portalDb";

type TestState = {
  selectResults: unknown[][];
  inserts: Array<Record<string, unknown>>;
  updates: Array<{
    table: unknown;
    values: Record<string, unknown>;
  }>;
};

class SelectBuilder {
  constructor(private readonly state: TestState) {}

  from() { return this; }
where() { return this; }
  limit() { return this; }
  for() { return this; }
  innerJoin() { return this; }
  orderBy() { return this; }

  then(
    resolve: (value: unknown[]) => unknown,
    reject?: (error: unknown) => unknown,
  ) {
    return Promise.resolve(this.state.selectResults.shift() ?? [])
      .then(resolve, reject);
  }
}

class InsertBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(private readonly state: TestState) {}

  values(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  async $returningId() {
    this.state.inserts.push(this.valuesToWrite);
    return [{ id: 99 }];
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

  where() { return this; }

  then(resolve: (value: unknown) => unknown) {
    this.state.updates.push({
      table: this.table,
      values: this.valuesToWrite,
    });
    return Promise.resolve(resolve({}));
  }
}

function makeState(): TestState {
  return {
    selectResults: [],
    inserts: [],
    updates: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    insert: () => new InsertBuilder(state),
    update: (table: unknown) => new UpdateBuilder(state, table),
  };

  getDbMock.mockResolvedValue({
    ...tx,
    transaction: (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
  });
}

function retailer(
  role = "retailer",
  approvalStatus = "approved",
) {
  return { id: 7, role, approvalStatus };
}

function listing(
  status = "published",
  quantityAvailable = 20,
) {
  return {
    id: 34,
    supplierId: 2,
    title: "Test bale",
    status,
    quantityAvailable,
  };
}

function offer(overrides: Record<string, unknown> = {}) {
  return {
    id: 12,
    listingId: 34,
    retailerId: 7,
    requestedQuantity: 10,
    approvedQuantity: 0,
    status: "pending",
    reviewedByAdminId: null,
    reviewedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

beforeEach(() => getDbMock.mockReset());

describe("retailer listing offer submission", () => {
  it("creates an offer for an approved retailer", async () => {
    const state = makeState();
    state.selectResults = [
      [retailer()],
      [listing()],
      [],
      [offer({ id: 99, requestedQuantity: 6 })],
    ];
    installDatabase(state);

    const result = await submitRetailerListingOffer(7, 34, 6);

    expect(result).toMatchObject({
      id: 99,
      listingId: 34,
      retailerId: 7,
      requestedQuantity: 6,
    });
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0]).toMatchObject({
      listingId: 34,
      retailerId: 7,
      requestedQuantity: 6,
    });
  });

  it("rejects an account that is not an approved retailer", async () => {
    const state = makeState();
    state.selectResults = [[retailer("supplier", "approved")]];
    installDatabase(state);

    await expect(
      submitRetailerListingOffer(7, 34, 6),
    ).rejects.toThrow("Only approved retailers can submit offers.");

    expect(state.inserts).toHaveLength(0);
  });

  it("rejects a retailer whose approval is pending", async () => {
    const state = makeState();
    state.selectResults = [[retailer("retailer", "pending")]];
    installDatabase(state);

    await expect(
      submitRetailerListingOffer(7, 34, 6),
    ).rejects.toThrow("Only approved retailers can submit offers.");
  });

  it("rejects an unavailable listing", async () => {
    const state = makeState();
    state.selectResults = [
      [retailer()],
      [listing("archived", 20)],
    ];
    installDatabase(state);

    await expect(
      submitRetailerListingOffer(7, 34, 6),
    ).rejects.toThrow("This listing is not currently available.");

    expect(state.inserts).toHaveLength(0);
  });

  it("rejects a request above available stock", async () => {
    const state = makeState();
    state.selectResults = [
      [retailer()],
      [listing("published", 5)],
    ];
    installDatabase(state);

    await expect(
      submitRetailerListingOffer(7, 34, 6),
    ).rejects.toThrow(
      "Requested quantity cannot exceed the listing's available stock.",
    );
  });

  it("rejects zero, negative, and fractional quantities", async () => {
    const state = makeState();
    installDatabase(state);

    for (const quantity of [0, -1, 2.5]) {
      await expect(
        submitRetailerListingOffer(7, 34, quantity),
      ).rejects.toThrow(
        "Requested quantity must be a positive whole number.",
      );
    }

    expect(getDbMock).not.toHaveBeenCalled();
  });

  it("resets a rejected offer to pending when resubmitted", async () => {
    const state = makeState();
    state.selectResults = [
      [retailer()],
      [listing()],
      [offer({
        status: "rejected",
        approvedQuantity: 0,
        reviewedByAdminId: 5,
        reviewedAt: new Date(),
      })],
      [offer({ requestedQuantity: 8 })],
    ];
    installDatabase(state);

    const result = await submitRetailerListingOffer(7, 34, 8);

    expect(result).toMatchObject({
      requestedQuantity: 8,
      status: "pending",
    });
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: retailerListingOffers,
      values: {
        requestedQuantity: 8,
        approvedQuantity: 0,
        status: "pending",
        reviewedByAdminId: null,
        reviewedAt: null,
      },
    });
    expect(state.inserts).toHaveLength(0);
  });

  it("does not allow a retailer to change an approved offer", async () => {
    const state = makeState();
    state.selectResults = [
      [retailer()],
      [listing()],
      [offer({ status: "approved", approvedQuantity: 6 })],
    ];
    installDatabase(state);

    await expect(
      submitRetailerListingOffer(7, 34, 8),
    ).rejects.toThrow(
      "An approved offer cannot be changed. Contact Super Admin for review.",
    );

    expect(state.inserts).toHaveLength(0);
    expect(state.updates).toHaveLength(0);
  });
});

describe("retailer listing offer retrieval", () => {
  it("returns the offers selected for the requested retailer", async () => {
    const state = makeState();
    const retailerOffers = [
      {
        id: 12,
        listingId: 34,
        listingTitle: "Test bale",
        listingPrice: "100000.00",
        listingLocation: "Lagos",
        requestedQuantity: 10,
        approvedQuantity: 6,
        status: "approved",
      },
    ];
    state.selectResults = [retailerOffers];
    installDatabase(state);

    const result = await getRetailerListingOffers(7);

    expect(result).toEqual(retailerOffers);
  });

  it("returns an empty list when the retailer has no offers", async () => {
    const state = makeState();
    state.selectResults = [[]];
    installDatabase(state);

    await expect(getRetailerListingOffers(8)).resolves.toEqual([]);
  });
});
