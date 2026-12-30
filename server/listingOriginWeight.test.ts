import { describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import { marketplaceListings, marketplaceOrders, marketplaceOrderLines } from "../drizzle/schema";
import { listingFields } from "./routers";
import { placeMarketOrder } from "./portalDb";

const validListing = {
  title: "Premium bales",
  category: "Clothing",
  grade: "Grade A",
  description: "Selected wearable clothing bales.",
  imageUrl: null,
  baleOrigin: "United Kingdom",
  weightKg: "75.5",
  quantityAvailable: 20,
  price: "10000",
  location: "Lagos",
};

describe("supplier bale origin and weight validation", () => {
  it("accepts a valid fractional weight", () => {
    expect(listingFields.parse(validListing).weightKg).toBe("75.5");
  });

  it("rejects a missing bale origin", () => {
    expect(listingFields.safeParse({ ...validListing, baleOrigin: "   " }).success).toBe(false);
  });

  it("rejects a missing weight", () => {
    expect(listingFields.safeParse({ ...validListing, weightKg: "" }).success).toBe(false);
  });

  it("rejects zero and negative weights", () => {
    expect(listingFields.safeParse({ ...validListing, weightKg: "0" }).success).toBe(false);
    expect(listingFields.safeParse({ ...validListing, weightKg: "-1.5" }).success).toBe(false);
  });

  it("rejects malformed weights and excessive precision", () => {
    expect(listingFields.safeParse({ ...validListing, weightKg: "abc" }).success).toBe(false);
    expect(listingFields.safeParse({ ...validListing, weightKg: "75.555" }).success).toBe(false);
  });

  it("rejects unreasonable weights", () => {
    expect(listingFields.safeParse({ ...validListing, weightKg: "5000.01" }).success).toBe(false);
  });
});

describe("marketplace order line snapshots", () => {
  it("retains the listing origin and weight at order creation", async () => {
    const listing = {
      id: 8,
      supplierId: 3,
      title: "Imported bale",
      status: "published",
      quantityAvailable: 10,
      price: "12000.00",
      baleOrigin: "United Kingdom",
      weightKg: "75.50",
    };
    let insertedLines: Record<string, unknown>[] = [];
    let orderInserted = false;
    const lockedTables: unknown[] = [];

    const selectBuilder = () => {
      let source: unknown;
      return {
      from(table: unknown) {
        source = table;
        return this;
      },
      where() {
        return this;
      },
      limit() {
        return this;
      },
      orderBy() {
        return this;
      },
      for() {
        lockedTables.push(source);
        return this;
      },
      then(resolve: (rows: unknown[]) => unknown) {
        if (source === marketplaceListings) return Promise.resolve(resolve([listing]));
        if (source === marketplaceOrders) {
          return Promise.resolve(resolve(orderInserted ? [{
            id: 44,
            orderRef: "BIB-TEST",
          }] : []));
        }
        return Promise.resolve(resolve([]));
      },
    }};

    const insertBuilder = (table: unknown) => ({
      values(values: unknown) {
        if (table === marketplaceOrders) orderInserted = true;
        if (table === marketplaceOrderLines) {
          insertedLines = Array.isArray(values) ? values as Record<string, unknown>[] : [values as Record<string, unknown>];
        }
        return Promise.resolve({});
      },
    });

    const listingUpdates: unknown[] = [];
    const tx = {
      select: () => selectBuilder(),
      insert: (table: unknown) => insertBuilder(table),
      update: (table: unknown) => ({
        set() {
          listingUpdates.push(table);
          return this;
        },
        where() {
          return Promise.resolve({});
        },
      }),
    };

    getDbMock.mockResolvedValue({
      select: () => selectBuilder(),
      transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
    });

    await placeMarketOrder({
      buyerName: "Buyer",
      buyerEmail: "buyer@example.test",
      buyerPhone: "08000000000",
      deliveryLocation: "Lagos",
      deliveryState: "Lagos",
      mode: "direct",
      retailerId: null,
      items: [
        { listingId: 8, quantity: 2 },
        { listingId: 8, quantity: 1 },
      ],
    });

    expect(insertedLines).toHaveLength(1);
    expect(insertedLines[0]).toMatchObject({
      baleOriginSnapshot: "United Kingdom",
      weightKgSnapshot: "75.50",
      quantity: 3,
      unitPrice: "12000.00",
      lineAmount: "36000.00",
    });
    expect(lockedTables).toContain(marketplaceListings);
    expect(listingUpdates).toEqual([marketplaceListings]);

    listing.baleOrigin = "United States";
    listing.weightKg = "90.00";
    expect(insertedLines[0].baleOriginSnapshot).toBe("United Kingdom");
    expect(insertedLines[0].weightKgSnapshot).toBe("75.50");

    listing.quantityAvailable = 2;
    insertedLines = [];
    orderInserted = false;
    listingUpdates.length = 0;
    await expect(
      placeMarketOrder({
        buyerName: "Buyer",
        buyerEmail: "buyer@example.test",
        buyerPhone: "08000000000",
        deliveryLocation: "Lagos",
        deliveryState: "Lagos",
        mode: "direct",
        retailerId: null,
        items: [
          { listingId: 8, quantity: 2 },
          { listingId: 8, quantity: 1 },
        ],
      }),
    ).rejects.toThrow("Insufficient available stock");
    expect(orderInserted).toBe(false);
    expect(listingUpdates).toHaveLength(0);
  });
});
