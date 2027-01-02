import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListingImages,
  marketplaceListings,
} from "../drizzle/schema";
import {
  publicListings,
  searchAdminMarketplaceListings,
  softDeleteMarketplaceListing,
} from "./portalDb";

type TestState = {
  listingRows: Array<Record<string, any>>;
  imageRows: Array<Record<string, any>>;
  conditions: SQL[];
  updates: Array<Record<string, unknown>>;
  locks: string[];
  deletes: number;
};

class SelectBuilder {
  private source: unknown;

  constructor(private readonly state: TestState) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  innerJoin() {
    return this;
  }

  where(condition: SQL) {
    this.state.conditions.push(condition);
    return this;
  }

  orderBy() {
    return this;
  }

  limit() {
    return this;
  }

  for(lock: string) {
    this.state.locks.push(lock);
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown) {
    const rows =
      this.source === marketplaceListingImages
        ? this.state.imageRows
        : this.state.listingRows;
    return Promise.resolve(rows).then(resolve);
  }
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    update: vi.fn(() => ({
      set: (values: Record<string, unknown>) => {
        state.updates.push(values);
        return {
          where: () => Promise.resolve(undefined),
        };
      },
    })),
    delete: vi.fn(() => {
      state.deletes += 1;
      throw new Error("Physical listing deletion is not allowed.");
    }),
  };
  getDbMock.mockResolvedValue({
    ...tx,
    transaction: (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
  });
}

function makeState(): TestState {
  return {
    listingRows: [],
    imageRows: [],
    conditions: [],
    updates: [],
    locks: [],
    deletes: 0,
  };
}

beforeEach(() => getDbMock.mockReset());

describe("Super Admin marketplace listing management", () => {
  it("searches listing and supplier fields while excluding previously deleted listings", async () => {
    const state = makeState();
    state.listingRows = [
      {
        id: 8,
        title: "Cotton bales",
        imageUrl: "/cover.jpg",
        price: "125.00",
        currency: "NGN",
        status: "archived",
        supplierName: "Example Textiles",
        supplierFullName: "Supplier Owner",
      },
    ];
    state.imageRows = [];
    installDatabase(state);

    const results = await searchAdminMarketplaceListings("textiles");

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: 8,
      title: "Cotton bales",
      supplierName: "Example Textiles",
      status: "archived",
      imageUrl: "/cover.jpg",
      images: ["/cover.jpg"],
    });
    const query = new MySqlDialect().sqlToQuery(state.conditions[0]);
    expect(query.sql.toLowerCase()).toContain("deletedat");
    expect(query.sql.toLowerCase()).toContain("is null");
    expect(query.params).toContain("%textiles%");
    expect(query.sql.toLowerCase()).toContain("businessname");
  });

  it("excludes soft-deleted listings from public marketplace results", async () => {
    const state = makeState();
    state.listingRows = [];
    installDatabase(state);

    await publicListings();

    const query = new MySqlDialect().sqlToQuery(state.conditions[0]);
    expect(query.sql.toLowerCase()).toContain("deletedat");
    expect(query.sql.toLowerCase()).toContain("is null");
    expect(query.params).toContain("published");
  });

  it("soft-deletes under a row lock and preserves historical listing rows", async () => {
    const state = makeState();
    state.listingRows = [{ id: 8, deletedAt: null }];
    installDatabase(state);

    await expect(softDeleteMarketplaceListing(8)).resolves.toEqual({
      success: true,
    });

    expect(state.locks).toEqual(["update"]);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({ status: "archived" });
    expect(state.updates[0].deletedAt).toBeInstanceOf(Date);
    expect(state.deletes).toBe(0);
  });

  it("does not process a listing that was already soft-deleted", async () => {
    const state = makeState();
    state.listingRows = [{ id: 8, deletedAt: new Date() }];
    installDatabase(state);

    await expect(softDeleteMarketplaceListing(8)).rejects.toThrow(
      "Marketplace listing not found or already deleted.",
    );
    expect(state.updates).toHaveLength(0);
    expect(state.deletes).toBe(0);
  });
});
