import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListings,
  marketplaceOrders,
  portalAccounts,
} from "../drizzle/schema";
import { placeMarketOrder } from "./portalDb";

describe("retailer-partner order eligibility", () => {
  beforeEach(() => getDbMock.mockReset());

  it("locks and revalidates the retailer inside the order transaction", async () => {
    const listing = {
      id: 8,
      supplierId: 3,
      title: "Premium bales",
      status: "published",
      quantityAvailable: 10,
      price: "10000.00",
      currency: "NGN",
      baleOrigin: null,
      weightKg: null,
    };
    const lockedTables: unknown[] = [];
    const insertedTables: unknown[] = [];
    const select = () => {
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
          if (source === marketplaceListings) {
            return Promise.resolve(resolve([listing]));
          }
          if (source === portalAccounts) {
            return Promise.resolve(
              resolve([{ id: 7, role: "retailer", approvalStatus: "rejected" }]),
            );
          }
          return Promise.resolve(resolve([]));
        },
      };
    };
    const tx = {
      select,
      insert(table: unknown) {
        insertedTables.push(table);
        return {
          values() {
            return Promise.resolve({});
          },
        };
      },
      update() {
        return {
          set() {
            return this;
          },
          where() {
            return Promise.resolve({});
          },
        };
      },
    };
    getDbMock.mockResolvedValue({
      transaction: (callback: (transaction: typeof tx) => unknown) =>
        callback(tx),
    });

    await expect(
      placeMarketOrder({
        buyerName: "Buyer",
        buyerEmail: "buyer@example.test",
        buyerPhone: "08000000000",
        deliveryLocation: "Lagos",
        deliveryState: "Lagos",
        mode: "retailer_partner",
        retailerId: 7,
        items: [{ listingId: 8, quantity: 1 }],
      }),
    ).rejects.toThrow("The selected retailer is not eligible.");

    expect(lockedTables).toContain(marketplaceListings);
    expect(lockedTables).toContain(portalAccounts);
    expect(insertedTables).not.toContain(marketplaceOrders);
  });
});
