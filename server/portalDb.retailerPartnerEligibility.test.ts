import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));
vi.mock("./marketplaceCheckout", () => ({
  CHECKOUT_HOLD_DURATION_MS: 15 * 60 * 1000,
  reservePartnerPrincipal: vi.fn(),
  activatePartnerAllocationInTransaction: vi.fn(),
}));

import {
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  portalAccounts,
  retailerListingOffers,
} from "../drizzle/schema";
import { eligibleRetailers, placeMarketOrder } from "./portalDb";

type TestState = {
  listings: Array<Record<string, any>>;
  retailer: Record<string, any>;
  offers: Array<Record<string, any>>;
  offerResponses: Array<Array<Record<string, any>>>;
  commitments: Array<Array<Record<string, any>>>;
  insertedOrder: Record<string, any> | null;
  insertedLines: Array<Record<string, any>>;
  lockedTables: unknown[];
  orderUpdates: Array<Record<string, any>>;
};

class SelectBuilder {
  private source: unknown;

  constructor(private readonly state: TestState) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  innerJoin() { return this; }
  where() { return this; }
  limit() { return this; }
  orderBy() { return this; }
  for() {
    this.state.lockedTables.push(this.source);
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) {
    let rows: unknown[] = [];
    if (this.source === marketplaceListings) rows = this.state.listings;
    if (this.source === portalAccounts) rows = [this.state.retailer];
    if (this.source === retailerListingOffers) {
      rows =
        this.state.offerResponses.shift() ??
        this.state.offers;
    }
    if (this.source === marketplaceOrderLines) {
      rows = this.state.commitments.shift() ?? [];
    }
    if (this.source === marketplaceOrders && this.state.insertedOrder) {
      rows = [{ id: 55, ...this.state.insertedOrder }];
    }
    return Promise.resolve(rows).then(resolve, reject);
  }
}

class InsertBuilder {
  private valuesToWrite: any;

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  values(values: any) {
    this.valuesToWrite = values;
    return this;
  }

  then(resolve: (result: unknown) => unknown) {
    if (this.table === marketplaceOrders) {
      this.state.insertedOrder = this.valuesToWrite;
    } else if (this.table === marketplaceOrderLines) {
      this.state.insertedLines = this.valuesToWrite;
    }
    return Promise.resolve(resolve({}));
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
    if (this.table === marketplaceListings) {
      this.state.orderUpdates.push(this.valuesToWrite);
    }
    return Promise.resolve(resolve({}));
  }
}

function makeState(): TestState {
  return {
    listings: [],
    retailer: {
      id: 7,
      role: "retailer",
      approvalStatus: "approved",
      businessName: "Approved Retailer",
      location: "Lagos",
    },
    offers: [],
    offerResponses: [],
    commitments: [],
    insertedOrder: null,
    insertedLines: [],
    lockedTables: [],
    orderUpdates: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    insert: (table: unknown) => new InsertBuilder(state, table),
    update: (table: unknown) => new UpdateBuilder(state, table),
  };
  getDbMock.mockResolvedValue({
    ...tx,
    transaction: (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
  });
}

function listing(id: number, quantityAvailable = 10) {
  return {
    id,
    supplierId: 3,
    title: `Bale ${id}`,
    status: "published",
    quantityAvailable,
    price: "100.00",
    currency: "NGN",
    baleOrigin: null,
    weightKg: null,
  };
}

function offer(listingId: number, overrides: Record<string, unknown> = {}) {
  return {
    retailerId: 7,
    listingId,
    approvedQuantity: 10,
    status: "approved",
    offerStatus: "approved",
    retailerRole: "retailer",
    approvalStatus: "approved",
    businessName: "Approved Retailer",
    location: "Lagos",
    ...overrides,
  };
}

beforeEach(() => getDbMock.mockReset());

describe("cart-specific eligible retailers", () => {
  it("returns an approved retailer with enough quantity for a single listing", async () => {
    const state = makeState();
    state.listings = [listing(11)];
    state.offers = [offer(11)];
    installDatabase(state);

    await expect(
      eligibleRetailers({ items: [{ listingId: 11, quantity: 2 }] }),
    ).resolves.toEqual([
      { id: 7, businessName: "Approved Retailer", location: "Lagos" },
    ]);
  });

  it("does not offer retailers or permit checkout for a soft-deleted listing", async () => {
    const state = makeState();
    state.listings = [
      { ...listing(11), deletedAt: new Date() },
    ];
    state.offers = [offer(11)];
    installDatabase(state);

    await expect(
      eligibleRetailers({ items: [{ listingId: 11, quantity: 1 }] }),
    ).resolves.toEqual([]);

    await expect(
      placeMarketOrder({
        buyerName: "Buyer",
        buyerEmail: "buyer@example.test",
        buyerPhone: "08000000000",
        deliveryLocation: "Lagos",
        deliveryState: "Lagos",
        mode: "direct",
        items: [{ listingId: 11, quantity: 1 }],
      }),
    ).rejects.toThrow("Insufficient available stock for Bale 11.");
    expect(state.insertedOrder).toBeNull();
  });

  it("does not return retailers with no offer, a pending offer, or a rejected offer", async () => {
    const state = makeState();
    state.listings = [listing(11)];
    state.offers = [
      offer(11, { retailerId: 8, offerStatus: "pending" }),
      offer(11, { retailerId: 9, offerStatus: "rejected" }),
    ];
    installDatabase(state);

    await expect(
      eligibleRetailers({ items: [{ listingId: 11, quantity: 1 }] }),
    ).resolves.toEqual([]);
  });

  it("excludes an approved offer when committed orders leave insufficient quantity", async () => {
    const state = makeState();
    state.listings = [listing(11)];
    state.offers = [offer(11, { approvedQuantity: 5 })];
    state.commitments = [[{ listingId: 11, retailerId: 7, quantity: 4 }]];
    installDatabase(state);

    await expect(
      eligibleRetailers({ items: [{ listingId: 11, quantity: 2 }] }),
    ).resolves.toEqual([]);
  });

  it("returns a retailer approved with enough remaining quantity for every listing", async () => {
    const state = makeState();
    state.listings = [listing(11), listing(12)];
    state.offers = [
      offer(11, { approvedQuantity: 5 }),
      offer(12, { approvedQuantity: 6 }),
    ];
    installDatabase(state);

    await expect(
      eligibleRetailers({
        items: [
          { listingId: 11, quantity: 2 },
          { listingId: 12, quantity: 3 },
        ],
      }),
    ).resolves.toEqual([
      { id: 7, businessName: "Approved Retailer", location: "Lagos" },
    ]);
  });

  it("does not return a retailer approved for only some cart listings", async () => {
    const state = makeState();
    state.listings = [listing(11), listing(12)];
    state.offers = [offer(11)];
    installDatabase(state);

    await expect(
      eligibleRetailers({
        items: [
          { listingId: 11, quantity: 1 },
          { listingId: 12, quantity: 1 },
        ],
      }),
    ).resolves.toEqual([]);
  });
});

describe("Retailer-Partner order capacity enforcement", () => {
  function orderInput(items: { listingId: number; quantity: number }[]) {
    return {
      buyerName: "Buyer",
      buyerEmail: "buyer@example.test",
      buyerPhone: "08000000000",
      deliveryLocation: "Lagos",
      deliveryState: "Lagos",
      mode: "retailer_partner" as const,
      retailerId: 7,
      items,
    };
  }

  it("rejects a non-canonical delivery state before accessing the database", async () => {
    const state = makeState();
    installDatabase(state);

    await expect(
      placeMarketOrder({
        ...orderInput([{ listingId: 11, quantity: 1 }]),
        deliveryState: "Atlantis",
        deliveryLocation: "Atlantis",
      }),
    ).rejects.toThrow("Delivery state is invalid.");

    expect(getDbMock).not.toHaveBeenCalled();
  });

  it("accepts multiple listings within approved quantities and stores the retailer on each line", async () => {
    const state = makeState();
    state.listings = [listing(11), listing(12)];
    state.offerResponses = [
      [offer(11, { approvedQuantity: 5 })],
      [offer(12, { approvedQuantity: 6 })],
    ];
    state.commitments = [[], []];
    installDatabase(state);

    const input = {
      ...orderInput([
        { listingId: 11, quantity: 2 },
        { listingId: 12, quantity: 3 },
      ]),
      logisticsFee: "0.00",
    };
    const result = await placeMarketOrder(input);

    expect(state.insertedOrder?.retailerId).toBe(7);
    expect(state.insertedOrder).toMatchObject({
      investmentAmount: "500.00",
      logisticsFee: "15000.00",
    });
    expect(result).toMatchObject({
      investmentAmount: "500.00",
      logisticsFee: "15000.00",
      payableAmount: "15500.00",
      profitAmount: "250.00",
      totalPayoutAmount: "750.00",
    });
    expect(state.insertedLines).toHaveLength(2);
    expect(state.insertedLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ listingId: 11, retailerId: 7, quantity: 2 }),
        expect.objectContaining({ listingId: 12, retailerId: 7, quantity: 3 }),
      ]),
    );
    expect(state.lockedTables).toContain(retailerListingOffers);
    expect(state.lockedTables).toContain(marketplaceOrderLines);
  });

  it("rejects a quantity that would exceed the retailer's remaining approved offer", async () => {
    const state = makeState();
    state.listings = [listing(11)];
    state.offerResponses = [[offer(11, { approvedQuantity: 5 })]];
    state.commitments = [[{ quantity: 4 }]];
    installDatabase(state);

    await expect(
      placeMarketOrder(orderInput([{ listingId: 11, quantity: 2 }])),
    ).rejects.toThrow(
      "The requested quantity exceeds the retailer's remaining approved offer.",
    );

    expect(state.insertedOrder).toBeNull();
    expect(state.insertedLines).toHaveLength(0);
  });
});
