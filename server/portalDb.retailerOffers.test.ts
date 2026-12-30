import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListings,
  retailerListingOffers,
} from "../drizzle/schema";
import { reviewRetailerListingOffer } from "./portalDb";

type TestState = {
  offer: typeof retailerListingOffers.$inferSelect;
  listing: typeof marketplaceListings.$inferSelect;
};

function makeState(): TestState {
  return {
    offer: {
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
    } as typeof retailerListingOffers.$inferSelect,
    listing: {
      id: 34,
      status: "published",
      quantityAvailable: 20,
    } as typeof marketplaceListings.$inferSelect,
  };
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

  then(resolve: (value: unknown[]) => unknown) {
    if (this.source === retailerListingOffers) {
      return Promise.resolve(resolve([this.state.offer]));
    }
    if (this.source === marketplaceListings) {
      return Promise.resolve(resolve([this.state.listing]));
    }
    return Promise.resolve(resolve([]));
  }
}

class MutationBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where(..._conditions: unknown[]) {
    return this;
  }

  then(resolve: (value: unknown) => unknown) {
    if (this.table === retailerListingOffers) {
      Object.assign(this.state.offer, this.valuesToWrite);
    }
    return Promise.resolve(resolve({}));
  }
}

function makeDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    update: (table: unknown) => new MutationBuilder(state, table),
  };

  return {
    transaction: <T>(callback: (transaction: any) => Promise<T>) =>
      callback(tx),
  };
}

function useDatabase(state: TestState) {
  getDbMock.mockResolvedValue(makeDatabase(state));
}

beforeEach(() => {
  getDbMock.mockReset();
});

describe("retailer listing offer review", () => {
  it("approves the full requested quantity", async () => {
    const state = makeState();
    useDatabase(state);

    const result = await reviewRetailerListingOffer(12, "approved", 5, 10);

    expect(result).toMatchObject({
      id: 12,
      status: "approved",
      approvedQuantity: 10,
      reviewedByAdminId: 5,
    });
    expect(result.reviewedAt).toBeInstanceOf(Date);
    expect(state.offer.status).toBe("approved");
    expect(state.offer.approvedQuantity).toBe(10);
  });

  it("allows Super Admin to approve less than the requested quantity", async () => {
    const state = makeState();
    useDatabase(state);

    const result = await reviewRetailerListingOffer(12, "approved", 5, 6);

    expect(result.status).toBe("approved");
    expect(result.approvedQuantity).toBe(6);
    expect(state.offer.approvedQuantity).toBe(6);
  });

  it("rejects an offer and records zero approved quantity", async () => {
    const state = makeState();
    useDatabase(state);

    const result = await reviewRetailerListingOffer(12, "rejected", 5);

    expect(result).toMatchObject({
      status: "rejected",
      approvedQuantity: 0,
      reviewedByAdminId: 5,
    });
    expect(result.reviewedAt).toBeInstanceOf(Date);
    expect(state.offer.status).toBe("rejected");
    expect(state.offer.approvedQuantity).toBe(0);
  });

  it("does not reduce listing stock when an offer is approved", async () => {
    const state = makeState();
    const originalStock = state.listing.quantityAvailable;
    useDatabase(state);

    await reviewRetailerListingOffer(12, "approved", 5, 6);

    expect(state.listing.quantityAvailable).toBe(originalStock);
  });

  it("rejects approval above the retailer's requested quantity", async () => {
    const state = makeState();
    useDatabase(state);

    await expect(
      reviewRetailerListingOffer(12, "approved", 5, 11)
    ).rejects.toThrow("Approved quantity cannot exceed the requested quantity.");
  });

  it("rejects approval above available listing stock", async () => {
    const state = makeState();
    state.listing.quantityAvailable = 5;
    useDatabase(state);

    await expect(
      reviewRetailerListingOffer(12, "approved", 5, 6)
    ).rejects.toThrow("Approved quantity exceeds the listing's available stock.");
  });

  it("rejects approval when the listing is no longer published", async () => {
    const state = makeState();
    state.listing.status = "draft";
    useDatabase(state);

    await expect(
      reviewRetailerListingOffer(12, "approved", 5, 5)
    ).rejects.toThrow("This listing is not currently available for approval.");
  });

  it("does not allow an offer to be reviewed more than once", async () => {
    const state = makeState();
    state.offer.status = "approved";
    useDatabase(state);

    await expect(
      reviewRetailerListingOffer(12, "approved", 5, 5)
    ).rejects.toThrow("Only pending retailer offers can be reviewed.");
  });

  it("rejects zero or fractional approved quantities", async () => {
    const state = makeState();
    useDatabase(state);

    await expect(
      reviewRetailerListingOffer(12, "approved", 5, 0)
    ).rejects.toThrow("Approved quantity must be a positive whole number.");

    await expect(
      reviewRetailerListingOffer(12, "approved", 5, 2.5)
    ).rejects.toThrow("Approved quantity must be a positive whole number.");
  });
});
