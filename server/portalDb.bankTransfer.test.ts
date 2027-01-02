import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  bankTransferPayments,
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  paystackPayments,
} from "../drizzle/schema";
import { BANK_TRANSFER_HOLD_DURATION_MS } from "./bankTransferConfig";
import { placeMarketOrder } from "./portalDb";

type State = {
  listing: Record<string, any>;
  order: Record<string, any> | null;
  lines: Array<Record<string, any>>;
  payments: Array<Record<string, any>>;
  stockUpdates: number;
};

class SelectBuilder {
  private source: unknown;

  constructor(private readonly state: State) {}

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
    const rows =
      this.source === marketplaceListings
        ? [this.state.listing]
        : this.source === marketplaceOrders && this.state.order
          ? [this.state.order]
          : this.source === bankTransferPayments
            ? this.state.payments
            : this.source === paystackPayments
              ? []
              : [];
    return Promise.resolve(rows).then(resolve);
  }
}

class MutationBuilder {
  private valuesToWrite: Record<string, any> = {};

  constructor(
    private readonly state: State,
    private readonly table: unknown,
    private readonly operation: "insert" | "update",
  ) {}

  values(values: Record<string, any>) {
    this.valuesToWrite = values;
    return this;
  }

  set(values: Record<string, any>) {
    this.valuesToWrite = values;
    return this;
  }

  where() {
    return this;
  }

  then(resolve: (result: unknown) => unknown) {
    if (this.operation === "insert" && this.table === marketplaceOrders) {
      this.state.order = { id: 44, ...this.valuesToWrite };
    } else if (
      this.operation === "insert" &&
      this.table === marketplaceOrderLines
    ) {
      this.state.lines.push(this.valuesToWrite);
    } else if (
      this.operation === "insert" &&
      this.table === bankTransferPayments
    ) {
      this.state.payments.push({
        id: 45,
        ...this.valuesToWrite,
      });
    } else if (
      this.operation === "update" &&
      this.table === marketplaceListings
    ) {
      this.state.stockUpdates += 1;
    }
    return Promise.resolve(resolve({}));
  }
}

function makeState(): State {
  return {
    listing: {
      id: 7,
      supplierId: 3,
      title: "Premium bales",
      status: "published",
      quantityAvailable: 5,
      price: "100.00",
      currency: "NGN",
      baleOrigin: null,
      weightKg: null,
    },
    order: null,
    lines: [],
    payments: [],
    stockUpdates: 0,
  };
}

function installDatabase(state: State) {
  const tx = {
    select: () => new SelectBuilder(state),
    insert: (table: unknown) => new MutationBuilder(state, table, "insert"),
    update: (table: unknown) => new MutationBuilder(state, table, "update"),
  };
  getDbMock.mockResolvedValue({
    transaction: (callback: (transaction: typeof tx) => unknown) =>
      callback(tx),
  });
}

beforeEach(() => {
  getDbMock.mockReset();
  vi.stubEnv("BANK_TRANSFER_BANK_NAME", "Configured Test Bank");
  vi.stubEnv("BANK_TRANSFER_ACCOUNT_NUMBER", "1234567890");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("bank transfer order creation", () => {
  it("creates the transfer and starts an exact one-hour stock hold after selection", async () => {
    const state = makeState();
    installDatabase(state);

    const result = await placeMarketOrder({
      buyerName: "Test Buyer",
      buyerEmail: "buyer@example.test",
      buyerPhone: "08000000000",
      deliveryLocation: "Lagos, Ikeja",
      deliveryState: "Lagos",
      mode: "direct",
      paymentProvider: "bank_transfer",
      retailerId: null,
      items: [{ listingId: 7, quantity: 1 }],
    });

    expect(result.paymentExpiresAt.getTime() - state.order!.stockReservedAt.getTime())
      .toBe(BANK_TRANSFER_HOLD_DURATION_MS);
    expect(state.order).toMatchObject({
      paymentProvider: "bank_transfer",
      status: "payment_pending",
      paymentStatus: "pending",
    });
    expect(state.payments).toHaveLength(1);
    expect(state.payments[0]).toMatchObject({
      orderId: 44,
      expectedAmount: 1_010_000n,
      currency: "NGN",
      status: "pending",
      reservationExpiresAt: result.paymentExpiresAt,
    });
    expect(result.transferReference).toMatch(/^BIB-[A-F0-9]{32}$/);
    expect(result.customerAccessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.stockUpdates).toBe(1);
  });

  it("fails before creating an order if account details are not configured", async () => {
    const state = makeState();
    installDatabase(state);
    vi.stubEnv("BANK_TRANSFER_ACCOUNT_NUMBER", "");

    await expect(
      placeMarketOrder({
        buyerName: "Test Buyer",
        buyerEmail: "buyer@example.test",
        buyerPhone: "08000000000",
        deliveryLocation: "Lagos",
        deliveryState: "Lagos",
        mode: "direct",
        paymentProvider: "bank_transfer",
        retailerId: null,
        items: [{ listingId: 7, quantity: 1 }],
      }),
    ).rejects.toThrow("Bank transfer payment details are not configured.");

    expect(state.order).toBeNull();
    expect(state.stockUpdates).toBe(0);
  });
});
