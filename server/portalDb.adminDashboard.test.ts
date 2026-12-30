import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import { adminDashboard } from "./portalDb";

class SelectBuilder {
  constructor(private readonly results: unknown[][]) {}

  from() {
    return this;
  }

  innerJoin() {
    return this;
  }

  where() {
    return this;
  }

  orderBy() {
    return this;
  }

  limit() {
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown) {
    return Promise.resolve(this.results.shift() ?? []).then(resolve);
  }
}

beforeEach(() => getDbMock.mockReset());

describe("admin manual-payment order totals", () => {
  it("includes logistics in payable total while exposing merchandise separately", async () => {
    const results = [
      [],
      [
        {
          id: 21,
          orderRef: "BIB-ORDER-21",
          buyerName: "Buyer",
          retailerId: null,
          investmentAmount: "12500.00",
          logisticsFee: "25000.00",
          paymentStatus: "pending",
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
      [
        {
          title: "Used clothing bales",
          quantity: 1,
          supplierId: 5,
          amount: "12500.00",
        },
      ],
      [],
    ];
    getDbMock.mockResolvedValue({
      select: () => new SelectBuilder(results),
    });

    const result = await adminDashboard();

    expect(result.pendingOrders[0]).toMatchObject({
      investmentAmount: "12500.00",
      logisticsFee: "25000.00",
      payableAmount: "37500.00",
      amount: "37500.00",
    });
  });
});
