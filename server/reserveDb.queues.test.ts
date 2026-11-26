import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  getReserveBalances,
  listBuyerRefunds,
  listReserveDeposits,
} from "./reserveDb";
import { reserveAccounts, reserveAllocations } from "../drizzle/schema";

function createQuery(rows: Record<string, unknown>[]) {
  const query = {
    selection: {} as Record<string, unknown>,
    source: undefined as unknown,
    whereClause: undefined as unknown,
    joins: [] as unknown[],
    ordering: [] as unknown[],
    limitValue: 0,
    offsetValue: 0,
    from(source: unknown) {
      this.source = source;
      return this;
    },
    leftJoin(table: unknown, condition: unknown) {
      this.joins.push({ table, condition });
      return this;
    },
    where(condition: unknown) {
      this.whereClause = condition;
      return this;
    },
    orderBy(...columns: unknown[]) {
      this.ordering = columns;
      return this;
    },
    limit(value: number) {
      this.limitValue = value;
      return this;
    },
    offset(value: number) {
      this.offsetValue = value;
      return this;
    },
    then(resolve: (value: Record<string, unknown>[]) => unknown) {
      return Promise.resolve(rows).then(resolve);
    },
  };
  return query;
}

describe("reserve queue listing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns filtered reserve deposits with pagination and verification fields", async () => {
    const query = createQuery([
      {
        id: 8,
        amount: "125.00000000",
        currency: "NGN",
        paymentReference: "payment-8",
        depositDate: new Date("2026-01-02T00:00:00Z"),
        status: "pending",
        recordedByAdminId: 3,
        verifiedByAdminId: null,
        recordedAt: new Date("2026-01-03T00:00:00Z"),
        verifiedAt: null,
        reviewerNote: null,
        createdAt: new Date("2026-01-03T00:00:00Z"),
        updatedAt: new Date("2026-01-03T00:00:00Z"),
      },
    ]);
    getDbMock.mockResolvedValue({
      select: vi.fn((selection: Record<string, unknown>) => {
        query.selection = selection;
        return query;
      }),
    });

    const deposits = await listReserveDeposits({
      currency: "NGN",
      status: "pending",
      page: 2,
      pageSize: 10,
    });

    expect(deposits).toHaveLength(1);
    expect(deposits[0]).toMatchObject({
      id: 8,
      amount: "125.00",
      paymentReference: "payment-8",
      recordedByAdminId: 3,
      verifiedByAdminId: null,
    });
    expect(query.limitValue).toBe(10);
    expect(query.offsetValue).toBe(10);
    expect(query.ordering).toHaveLength(2);
    expect(query.whereClause).toBeDefined();
    expect(Object.keys(query.selection)).toEqual(
      expect.arrayContaining([
        "id",
        "depositDate",
        "recordedByAdminId",
        "verifiedByAdminId",
        "reviewerNote",
        "createdAt",
        "updatedAt",
      ])
    );
  });

  it("returns buyer, order, and refund details with filtered pagination", async () => {
    const query = createQuery([
      {
        id: 11,
        orderId: 41,
        orderRef: "ORDER-41",
        buyerName: "Buyer Name",
        buyerEmail: "buyer@example.test",
        buyerPhone: "+10000000000",
        amount: "50.00000000",
        currency: "USD",
        dueAt: new Date("2026-02-01T00:00:00Z"),
        status: "due",
        paymentReference: null,
        recordedByAdminId: null,
        verifiedByAdminId: null,
        recordedAt: null,
        verifiedAt: null,
        reviewerNote: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);
    getDbMock.mockResolvedValue({
      select: vi.fn((selection: Record<string, unknown>) => {
        query.selection = selection;
        return query;
      }),
    });

    const refunds = await listBuyerRefunds({
      currency: "USD",
      status: "due",
      page: 3,
      pageSize: 5,
    });

    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      id: 11,
      orderId: 41,
      orderRef: "ORDER-41",
      buyerName: "Buyer Name",
      buyerEmail: "buyer@example.test",
      amount: "50.00",
      dueAt: new Date("2026-02-01T00:00:00Z"),
      recordedByAdminId: null,
      verifiedByAdminId: null,
    });
    expect(query.joins).toHaveLength(1);
    expect(query.limitValue).toBe(5);
    expect(query.offsetValue).toBe(10);
    expect(query.ordering).toHaveLength(2);
    expect(query.whereClause).toBeDefined();
  });

  it("rejects invalid pagination and filter values before querying", async () => {
    await expect(listReserveDeposits({ pageSize: 101 })).rejects.toThrow(
      "Reserve deposit page size"
    );
    await expect(
      listBuyerRefunds({ currency: "CAD" as "USD" })
    ).rejects.toThrow("Unsupported buyer refund currency");
    await expect(
      listBuyerRefunds({ status: "pending" as "due" })
    ).rejects.toThrow("Buyer refund status is invalid");
    expect(getDbMock).not.toHaveBeenCalled();
  });

  it("counts payment-pending holds as committed reserve", async () => {
    const account = {
      id: 3,
      currency: "NGN",
      verifiedCashBalance: "100.00000000",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const allocation = {
      reserveAccountId: 3,
      amount: "35.00000000",
      currency: "NGN",
      status: "payment_pending",
    };
    let source: unknown;
    const query = {
      from(table: unknown) {
        source = table;
        return this;
      },
      where() {
        return this;
      },
      then(resolve: (rows: unknown[]) => unknown) {
        return Promise.resolve(
          source === reserveAccounts
            ? [account]
            : source === reserveAllocations
              ? [allocation]
              : [],
        ).then(resolve);
      },
    };
    getDbMock.mockResolvedValue({ select: () => query });

    await expect(getReserveBalances()).resolves.toMatchObject([
      {
        activeAllocations: "0.00",
        paymentPendingAllocations: "35.00",
        refundCommitments: "0.00",
        availableBalance: "65.00",
      },
    ]);
  });
});
