import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import { marketplaceOrderLines, marketplaceOrders } from "../drizzle/schema";
import { adminMarketplaceOrders } from "./portalDb";

class SelectBuilder {
  private source: unknown;

  constructor(
    private readonly results: unknown[][],
    private readonly sources: unknown[],
  ) {}

  from(source: unknown) {
    this.source = source;
    this.sources.push(source);
    return this;
  }

  where() { return this; }
  orderBy() { return this; }
  limit() { return this; }
  offset() { return this; }

  then(
    resolve: (rows: unknown[]) => unknown,
    reject?: (error: unknown) => unknown,
  ) {
    const rows = this.results.shift() ?? [];
    return Promise.resolve(rows).then(resolve, reject);
  }
}

beforeEach(() => getDbMock.mockReset());

describe("admin marketplace orders", () => {
  it("returns paginated order rows with their line-item snapshots", async () => {
    const order = {
      id: 12,
      orderRef: "BIB-ORDER-12",
      buyerName: "Buyer",
      investmentAmount: "250.00",
      logisticsFee: "100.00",
      profitAmount: "0.00",
      totalPayoutAmount: "250.00",
      mode: "direct",
      paymentStatus: "confirmed",
      status: "funded",
      createdAt: new Date("2025-01-01T00:00:00Z"),
    };
    const sources: unknown[] = [];
    const results = [
      [{ total: 1 }],
      [order],
      [
        {
          orderId: 12,
          title: "Bale listing",
          quantity: 2,
          lineAmount: "250.00",
        },
      ],
    ];
    const db = {
      select: () => new SelectBuilder(results, sources),
    };
    getDbMock.mockResolvedValue(db);

    const result = await adminMarketplaceOrders({
      page: 1,
      pageSize: 20,
      mode: "direct",
    });

    expect(result).toEqual({
      rows: [
        {
          ...order,
          payableAmount: "350.00",
          items: [
            {
              title: "Bale listing",
              quantity: 2,
              lineAmount: "250.00",
            },
          ],
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(sources).toEqual([
      marketplaceOrders,
      marketplaceOrders,
      marketplaceOrderLines,
    ]);
  });
});
