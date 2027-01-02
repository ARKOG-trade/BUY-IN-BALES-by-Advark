import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  bankTransferPayments,
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  paystackPayments,
  reserveAllocations,
} from "../drizzle/schema";
import { BANK_TRANSFER_HOLD_DURATION_MS } from "./bankTransferConfig";
import { processExpiredCheckoutHolds } from "./marketplaceCheckout";

type Order = Record<string, any> & { id: number };
type State = {
  orders: Order[];
  candidates: Order[];
  lines: Array<Record<string, any>>;
  listings: Array<Record<string, any>>;
  bankPayments: Array<Record<string, any>>;
  paystackPayments: Array<Record<string, any>>;
  stockReleases: Map<number, number>;
};

class SelectBuilder {
  private source: unknown;

  constructor(
    private readonly state: State,
    private readonly selection: Record<string, unknown> | undefined,
    private readonly order?: Order,
  ) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  where() {
    return this;
  }

  limit() {
    return this;
  }

  orderBy() {
    return this;
  }

  for() {
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown) {
    let rows: unknown[] = [];
    if (this.source === marketplaceOrders) {
      if (this.selection) {
        const now = new Date();
        this.state.candidates = this.state.orders.filter(
          order =>
            order.status === "payment_pending" &&
            order.paymentStatus === "pending" &&
            order.paymentExpiresAt instanceof Date &&
            order.paymentExpiresAt <= now,
        );
        rows = this.state.candidates.map(({ id }) => ({ id }));
      } else if (this.order) {
        rows = [this.order];
      }
    } else if (this.source === marketplaceOrderLines && this.order) {
      rows = this.state.lines.filter(line => line.orderId === this.order!.id);
    } else if (this.source === marketplaceListings && this.order) {
      const listingIds = new Set(
        this.state.lines
          .filter(line => line.orderId === this.order!.id)
          .map(line => line.listingId),
      );
      rows = this.state.listings.filter(listing => listingIds.has(listing.id));
    } else if (this.source === reserveAllocations) {
      rows = [];
    }
    return Promise.resolve(rows).then(resolve);
  }
}

class MutationBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: State,
    private readonly table: unknown,
    private readonly order: Order,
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
      for (const line of this.state.lines.filter(
        item => item.orderId === this.order.id,
      )) {
        const listing = this.state.listings.find(
          item => item.id === line.listingId,
        );
        if (listing) listing.quantityAvailable += line.quantity;
      }
      this.state.stockReleases.set(
        this.order.id,
        (this.state.stockReleases.get(this.order.id) ?? 0) + 1,
      );
    } else if (this.table === marketplaceOrders) {
      Object.assign(this.order, this.valuesToWrite);
    } else if (this.table === bankTransferPayments) {
      for (const payment of this.state.bankPayments) {
        if (payment.orderId === this.order.id) {
          Object.assign(payment, this.valuesToWrite);
        }
      }
    } else if (this.table === paystackPayments) {
      for (const payment of this.state.paystackPayments) {
        if (
          payment.orderId === this.order.id &&
          payment.status === "initialized"
        ) {
          Object.assign(payment, this.valuesToWrite);
        }
      }
    }
    return Promise.resolve(resolve({}));
  }
}

function makeOrder(id: number, now: Date, expiresAt: Date): Order {
  return {
    id,
    orderRef: `BIB-EXPIRY-${id}`,
    paymentProvider: "bank_transfer",
    status: "payment_pending",
    paymentStatus: "pending",
    stockReservedAt: now,
    paymentExpiresAt: expiresAt,
  };
}

function makeState(orders: Order[]): State {
  const lines = orders.map((order, index) => ({
    orderId: order.id,
    listingId: index + 1,
    quantity: index + 2,
  }));
  return {
    orders,
    candidates: [],
    lines,
    listings: lines.map(line => ({
      id: line.listingId,
      quantityAvailable: 10 - line.quantity,
    })),
    bankPayments: orders.map(order => ({
      id: order.id + 100,
      orderId: order.id,
      status: "customer_notified",
    })),
    paystackPayments: [],
    stockReleases: new Map(),
  };
}

function installDatabase(state: State) {
  let transactionIndex = 0;
  let transactionTail = Promise.resolve();
  getDbMock.mockResolvedValue({
    select: (selection?: Record<string, unknown>) =>
      new SelectBuilder(state, selection),
    transaction: <T>(callback: (tx: any) => Promise<T>) => {
      const order =
        state.candidates[transactionIndex++ % state.candidates.length];
      const tx = {
        select: (selection?: Record<string, unknown>) =>
          new SelectBuilder(state, selection, order),
        update: (table: unknown) => new MutationBuilder(state, table, order),
      };
      const result = transactionTail.then(() => callback(tx));
      transactionTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T12:00:00.000Z"));
  getDbMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("bank-transfer checkout expiry", () => {
  it("holds stock for one hour and releases it at the deadline", async () => {
    const startedAt = new Date();
    const expiresAt = new Date(
      startedAt.getTime() + BANK_TRANSFER_HOLD_DURATION_MS,
    );
    const order = makeOrder(1, startedAt, expiresAt);
    const state = makeState([order]);
    installDatabase(state);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(0);
    expect(state.listings[0].quantityAvailable).toBe(8);
    expect(order.stockReservedAt).toEqual(startedAt);

    await vi.advanceTimersByTimeAsync(BANK_TRANSFER_HOLD_DURATION_MS - 1);
    await expect(processExpiredCheckoutHolds()).resolves.toBe(0);
    expect(state.listings[0].quantityAvailable).toBe(8);

    await vi.advanceTimersByTimeAsync(1);
    await expect(processExpiredCheckoutHolds()).resolves.toBe(1);

    expect(order).toMatchObject({
      status: "cancelled",
      paymentStatus: "pending",
      stockReservedAt: null,
      paymentExpiresAt: null,
    });
    expect(state.bankPayments[0].status).toBe("expired");
    expect(state.listings[0].quantityAvailable).toBe(10);
    expect(state.stockReleases.get(order.id)).toBe(1);
  });

  it("does not expire a verified order", async () => {
    const startedAt = new Date();
    const order = makeOrder(
      1,
      startedAt,
      new Date(startedAt.getTime() + BANK_TRANSFER_HOLD_DURATION_MS),
    );
    order.status = "funded";
    order.paymentStatus = "confirmed";
    order.stockReservedAt = null;
    const state = makeState([order]);
    state.bankPayments[0].status = "verified";
    installDatabase(state);
    await vi.advanceTimersByTimeAsync(BANK_TRANSFER_HOLD_DURATION_MS);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(0);

    expect(order.status).toBe("funded");
    expect(order.paymentStatus).toBe("confirmed");
    expect(state.bankPayments[0].status).toBe("verified");
    expect(state.stockReleases.size).toBe(0);
  });

  it("expires multiple orders and releases each stock hold only once", async () => {
    const now = new Date();
    const orders = [
      makeOrder(1, new Date(now.getTime() - 2_000), new Date(now.getTime() - 1_000)),
      makeOrder(2, new Date(now.getTime() - 2_000), new Date(now.getTime() - 1_000)),
    ];
    const state = makeState(orders);
    installDatabase(state);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(2);
    await expect(processExpiredCheckoutHolds()).resolves.toBe(0);

    expect(orders.map(order => order.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(state.bankPayments.map(payment => payment.status)).toEqual([
      "expired",
      "expired",
    ]);
    expect(state.listings.map(listing => listing.quantityAvailable)).toEqual([
      10,
      10,
    ]);
    expect([...state.stockReleases.values()]).toEqual([1, 1]);
  });

  it("does not release the same hold twice during concurrent expiry runs", async () => {
    const now = new Date();
    const order = makeOrder(
      1,
      new Date(now.getTime() - 2_000),
      new Date(now.getTime() - 1_000),
    );
    const state = makeState([order]);
    installDatabase(state);

    const results = await Promise.all([
      processExpiredCheckoutHolds(),
      processExpiredCheckoutHolds(),
    ]);

    expect(results.reduce((total, released) => total + released, 0)).toBe(1);
    expect(state.listings[0].quantityAvailable).toBe(10);
    expect(state.stockReleases.get(order.id)).toBe(1);
  });

  it("surfaces database failures to the scheduler", async () => {
    getDbMock.mockRejectedValue(new Error("database unavailable"));

    await expect(processExpiredCheckoutHolds()).rejects.toThrow(
      "database unavailable",
    );
  });
});
