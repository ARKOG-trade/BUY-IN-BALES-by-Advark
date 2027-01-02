import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import { portalAccounts } from "../drizzle/schema";
import { adminDashboard, approveSupplier } from "./portalDb";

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
          accountId: 7,
          businessName: "Supplier Business",
          fullName: "Supplier Owner",
          phone: "08000000000",
          email: "supplier@example.test",
          location: "Lagos",
          createdAt: new Date("2026-02-01T00:00:00Z"),
        },
      ],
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
    expect(result.pendingSuppliers[0]).toMatchObject({
      accountId: 7,
      businessName: "Supplier Business",
      fullName: "Supplier Owner",
      phone: "08000000000",
      email: "supplier@example.test",
      location: "Lagos",
      createdAt: new Date("2026-02-01T00:00:00Z"),
    });
  });
});

describe("supplier account approval", () => {
  it.each([
    [true, "approved"],
    [false, "rejected"],
  ] as const)(
    "sets supplier approval status to %s",
    async (approved, expectedStatus) => {
      let whereCondition: SQL | undefined;
      const where = vi.fn((condition: SQL) => {
        whereCondition = condition;
        return Promise.resolve(undefined);
      });
      const set = vi.fn().mockReturnValue({ where });
      const update = vi.fn().mockReturnValue({ set });
      getDbMock.mockResolvedValue({ update });

      await approveSupplier(17, approved);

      expect(update).toHaveBeenCalledWith(portalAccounts);
      expect(set).toHaveBeenCalledWith({
        approvalStatus: expectedStatus,
      });
      expect(where).toHaveBeenCalledOnce();
      expect(whereCondition).toBeDefined();
      if (!whereCondition) throw new Error("Supplier approval filter is missing.");

      const query = new MySqlDialect().sqlToQuery(whereCondition);
      const normalizedSql = query.sql.replaceAll("`", "").toLowerCase();
      expect(normalizedSql).toContain("portal_accounts.id = ?");
      expect(normalizedSql).toContain("portal_accounts.portalrole = ?");
      expect(query.params).toEqual([17, "supplier"]);
    },
  );
});
