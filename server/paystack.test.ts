import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import {
  bankTransferPayments,
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  retailerOrderAllocations,
  customerRetailerPartnerships,
  paystackPayments,
  reserveAccounts,
  reserveAllocations,
  reserveTransactions,
} from "../drizzle/schema";
import {
  CHECKOUT_HOLD_DURATION_MS,
  processExpiredCheckoutHolds,
  reservePartnerPrincipal,
} from "./marketplaceCheckout";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));
const originalMode = process.env.PAYSTACK_MODE;
const originalPublicKey = process.env.PAYSTACK_PUBLIC_KEY;
const originalSecretKey = process.env.PAYSTACK_SECRET_KEY;
const originalNodeEnv = process.env.NODE_ENV;
const originalAppUrl = process.env.APP_URL;

import {
  getPaystackCallbackUrl,
  initializePaystackPayment,
  verifyPaystackPayment,
  verifyPaystackWebhookSignature,
} from "./paystack";
import { registerPaystackRoutes } from "./paystackRoutes";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

type TestState = {
  order: Record<string, any>;
  payment: Record<string, any> | null;
  bankTransfer: Record<string, any> | null;
  otherPayments: Array<Record<string, any>>;
  providerTransactionId: string | null;
  allocation: Record<string, any> | null;
  retailerAllocations: Array<Record<string, any>>;
  partnerships: Array<Record<string, any>>;
  nextRetailerAllocationId: number;
  lines: Array<Record<string, any>>;
  listings: Array<Record<string, any>>;
  transactions: Array<Record<string, any>>;
  nextPaymentId: number;
  checkActiveAttempt: boolean;
  reserveAccount: Record<string, any> | null;
  commitments: Array<Record<string, any>>;
  stockAdjustments: number;
  paymentIdProjectionCount: number;
};

class SelectBuilder {
  private source: unknown;
  private condition: unknown;

  constructor(
    private readonly state: TestState,
    private readonly selection?: Record<string, unknown>,
  ) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  innerJoin() {
    return this;
  }

  where(condition?: unknown) {
    this.condition = condition;
    return this;
  }

  limit() {
    return this;
  }

  for() {
    return this;
  }

  orderBy() {
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) {
    let rows: unknown[] = [];
    if (this.source === marketplaceOrders) rows = [this.state.order];
    if (this.source === marketplaceOrderLines) rows = this.state.lines;
    if (this.source === retailerOrderAllocations) {
      const latest = this.state.retailerAllocations.at(-1);
      rows = latest ? [latest] : [];
    }
    if (this.source === marketplaceListings) rows = this.state.listings;
    if (this.source === reserveAccounts) {
      rows = this.state.reserveAccount ? [this.state.reserveAccount] : [];
    }
    if (this.source === reserveAllocations) {
      rows =
        this.selection && Object.keys(this.selection).length > 0
          ? this.state.commitments
          : this.state.allocation
            ? [this.state.allocation]
            : [];
    }
    if (this.source === paystackPayments) {
      if (!this.selection || Object.keys(this.selection).length === 0) {
        rows = this.state.payment ? [this.state.payment] : [];
      } else if (
        Object.keys(this.selection).length === 1 &&
        "id" in this.selection &&
        hasColumnReference(this.condition, "transactionId") &&
        hasColumnReference(this.condition, "id") &&
        this.state.providerTransactionId
      ) {
        const duplicate = this.state.otherPayments.find(
          other =>
            other.id !== this.state.payment?.id &&
            other.transactionId === this.state.providerTransactionId,
        );
        rows = duplicate ? [{ id: duplicate.id }] : [];
      } else if (
        this.state.checkActiveAttempt &&
        this.state.paymentIdProjectionCount === 1 &&
        this.state.payment?.status === "initialized"
      ) {
        rows = [{ id: this.state.payment.id }];
      } else if (
        this.state.paymentIdProjectionCount === 0 &&
        ["refund_required", "reconciliation_required"].includes(
          this.state.payment?.status,
        )
      ) {
        rows = [{ id: this.state.payment?.id }];
      }
      if (this.source === bankTransferPayments) {
        rows = this.state.bankTransfer ? [this.state.bankTransfer] : [];
      }
      if (this.selection && Object.keys(this.selection).length > 0) {
        this.state.paymentIdProjectionCount += 1;
      }
    }
    return Promise.resolve(rows).then(resolve, reject);
  }
}

function hasColumnReference(
    value: unknown,
    columnName: string,
    seen = new Set<object>(),
): boolean {
    if (Array.isArray(value)) {
      return value.some(item => hasColumnReference(item, columnName, seen));
    }
    if (typeof value !== "object" || value === null || seen.has(value)) {
      return false;
    }
    seen.add(value);
    const chunk = value as {
      name?: unknown;
      table?: unknown;
      queryChunks?: unknown;
    };
    if (chunk.name === columnName && chunk.table) return true;
    return (
      Array.isArray(chunk.queryChunks) &&
      chunk.queryChunks.some(item => hasColumnReference(item, columnName, seen))
    );
}

class MutationBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
    private readonly operation: "insert" | "update",
  ) {}

  values(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where() {
    return this;
  }

  then(resolve: (result: unknown) => unknown, reject?: (error: unknown) => unknown) {
    try {
      if (this.operation === "insert" && this.table === paystackPayments) {
        this.state.payment = {
          ...this.valuesToWrite,
          id: this.state.nextPaymentId++,
          paidAt: null,
        };
      } else if (
        this.operation === "insert" &&
        this.table === reserveTransactions
      ) {
        this.state.transactions.push(this.valuesToWrite);
      } else if (
        this.operation === "insert" &&
        this.table === retailerOrderAllocations
      ) {
        this.state.retailerAllocations.push({
          ...this.valuesToWrite,
          id: this.state.nextRetailerAllocationId++,
        });
      } else if (
        this.operation === "insert" &&
        this.table === customerRetailerPartnerships
      ) {
        this.state.partnerships.push(this.valuesToWrite);
      } else if (this.operation === "update") {
        if (this.table === marketplaceOrders) {
          Object.assign(this.state.order, this.valuesToWrite);
        } else if (this.table === paystackPayments && this.state.payment) {
          Object.assign(this.state.payment, this.valuesToWrite);
        } else if (
          this.table === bankTransferPayments &&
          this.state.bankTransfer
        ) {
          Object.assign(this.state.bankTransfer, this.valuesToWrite);
        } else if (
          this.table === reserveAllocations &&
          this.state.allocation
        ) {
          Object.assign(this.state.allocation, this.valuesToWrite);
        } else if (this.table === marketplaceListings) {
          if (this.valuesToWrite.quantityAvailable) {
            this.state.stockAdjustments += 1;
          }
        }
      } else if (this.operation === "insert" && this.table === reserveAllocations) {
        this.state.allocation = { ...this.valuesToWrite, id: 99 };
      }
      return Promise.resolve(resolve({}));
    } catch (error) {
      return Promise.reject(reject?.(error));
    }
  }
}

function makeState(
  mode: "direct" | "retailer_partner" | "customer_funded" = "direct",
): TestState {
  const now = new Date();
  return {
    order: {
      id: 12,
      orderRef: "BIB-TEST-ORDER",
      buyerName: "Test Buyer",
      buyerEmail: "buyer@example.test",
      mode,
      investmentAmount: "12500.00",
      logisticsFee: "0.00",
      profitAmount: mode === "direct" ? "0.00" : "6250.00",
      totalPayoutAmount: mode === "direct" ? "0.00" : "18750.00",
      paymentProvider: "paystack",
      paymentStatus: "pending",
      status: "payment_pending",
      manualPaymentConfirmed: 0,
      stockReservedAt: now,
      paymentExpiresAt: new Date(now.getTime() + 10 * 60 * 1000),
      fundedAt: null,
      repaymentDueAt: null,
    },
    payment: {
      id: 20,
      orderId: 12,
      reference: "bib_test_reference",
      amount: 1_250_000n,
      currency: "NGN",
      status: "initialized",
      transactionId: null,
      observedTransactionId: null,
      authorizationUrl: null,
      accessCode: null,
      paidAt: null,
    },
    bankTransfer: null,
    otherPayments: [],
    providerTransactionId: null,
    allocation:
      mode === "retailer_partner"
        ? {
            id: 31,
            orderId: 12,
            reserveAccountId: 4,
            amount: "12500.00000000",
            currency: "NGN",
            status: "payment_pending",
          }
        : null,
    retailerAllocations: [],
    partnerships: [],
    nextRetailerAllocationId: 100,
    lines: [{ listingId: 3, quantity: 2 }],
    listings: [
      {
        id: 3,
        status: "published",
        quantityAvailable: 8,
        currency: "NGN",
      },
    ],
    transactions: [],
    nextPaymentId: 21,
    checkActiveAttempt: false,
    reserveAccount: null,
    commitments: [],
    stockAdjustments: 0,
    paymentIdProjectionCount: 0,
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: (selection?: Record<string, unknown>) =>
      new SelectBuilder(state, selection),
    insert: (table: unknown) => new MutationBuilder(state, table, "insert"),
    update: (table: unknown) => new MutationBuilder(state, table, "update"),
  };
  let tail = Promise.resolve();
  const db = {
    select: tx.select,
    insert: tx.insert,
    update: tx.update,
    transaction: <T>(callback: (transaction: any) => Promise<T>) => {
      const result = tail.then(() => {
        state.paymentIdProjectionCount = 0;
        return callback(tx);
      });
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
  getDbMock.mockResolvedValue(db);
  return tx;
}

function paystackResponse(data: Record<string, unknown>) {
  return {
    ok: true,
    json: async () => ({ status: true, data }),
  };
}

beforeEach(() => {
  getDbMock.mockReset();
  process.env.PAYSTACK_MODE = "test";
  delete process.env.PAYSTACK_PUBLIC_KEY;
  process.env.PAYSTACK_SECRET_KEY = "sk_test_unit_test_only";
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalMode === undefined) delete process.env.PAYSTACK_MODE;
  else process.env.PAYSTACK_MODE = originalMode;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = originalAppUrl;
  if (originalPublicKey === undefined) delete process.env.PAYSTACK_PUBLIC_KEY;
  else process.env.PAYSTACK_PUBLIC_KEY = originalPublicKey;
  if (originalSecretKey === undefined) delete process.env.PAYSTACK_SECRET_KEY;
  else process.env.PAYSTACK_SECRET_KEY = originalSecretKey;
});

describe("Paystack checkout", () => {
  it("rejects public Paystack initialization for a pending order without a provider", async () => {
    const state = makeState();
    state.order.paymentProvider = null;
    state.payment = null;
    installDatabase(state);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const caller = appRouter.createCaller({
      req: {
        protocol: "https",
        get: () => "shop.example.test",
      } as TrpcContext["req"],
      res: {} as TrpcContext["res"],
      portalAccount: null,
      adminAccount: null,
    });

    await expect(
      caller.marketplace.initializePayment({
        orderRef: state.order.orderRef,
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "This order belongs to a different payment provider.",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.order.paymentProvider).toBeNull();
  });

  it("retains the existing fifteen-minute Paystack hold", async () => {
    const state = makeState();
    state.payment = null;
    state.order.stockReservedAt = null;
    state.order.paymentExpiresAt = null;
    state.checkActiveAttempt = true;
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return paystackResponse({
          status: "true",
          reference: body.reference,
          authorization_url: "https://checkout.paystack.com/session",
          access_code: "test_access_code",
        });
      }),
    );

    await initializePaystackPayment(
      state.order.orderRef,
      "https://shop.example.test/api/paystack/callback",
    );

    expect(CHECKOUT_HOLD_DURATION_MS).toBe(15 * 60 * 1000);
    expect(
      state.order.paymentExpiresAt.getTime() -
        state.order.stockReservedAt.getTime(),
    ).toBe(15 * 60 * 1000);
  });

  it("does not initialize Paystack for a bank-transfer order", async () => {
    const state = makeState();
    state.order.paymentProvider = "bank_transfer";
    installDatabase(state);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      initializePaystackPayment(
        state.order.orderRef,
        "https://shop.example.test/api/paystack/callback",
      ),
    ).rejects.toThrow("This order belongs to a different payment provider.");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("initializes direct checkout from saved order data using exact kobo", async () => {
    const state = makeState();
    state.payment = null;
    state.checkActiveAttempt = true;
    installDatabase(state);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return paystackResponse({
        status: "true",
        reference: body.reference,
        authorization_url: "https://checkout.paystack.com/session",
        access_code: "test_access_code",
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const initialized = await initializePaystackPayment(
      state.order.orderRef,
      "https://shop.example.test/api/paystack/callback",
    );

    const [, request] = fetchMock.mock.calls[0] ?? [];
    const body = JSON.parse(String(request?.body)) as Record<string, unknown>;
    expect(initialized).toMatchObject({
      authorizationUrl: "https://checkout.paystack.com/session",
      orderRef: state.order.orderRef,
    });
    expect(body).toMatchObject({
      email: "buyer@example.test",
      amount: 1_250_000,
      currency: "NGN",
    });
    expect(request?.headers).toMatchObject({
      Authorization: "Bearer sk_test_unit_test_only",
    });
  });

  it("includes the persisted logistics fee in the Paystack amount", async () => {
    const state = makeState();
    state.order.logisticsFee = "10000.00";
    state.payment = null;
    state.checkActiveAttempt = true;
    installDatabase(state);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return paystackResponse({
        status: "true",
        reference: body.reference,
        authorization_url: "https://checkout.paystack.com/session",
        access_code: "test_access_code",
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await initializePaystackPayment(
      state.order.orderRef,
      "https://shop.example.test/api/paystack/callback",
    );

    const [, request] = fetchMock.mock.calls[0] ?? [];
    const body = JSON.parse(String(request?.body)) as Record<string, unknown>;
    expect(body.amount).toBe(2_250_000);
    expect(state.payment?.amount).toBe(2_250_000n);
  });

  it("requires the persisted full payable amount before funding an order", async () => {
    const state = makeState();
    state.order.logisticsFee = "10000.00";
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7801,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "reconciliation_required" });
    expect(state.order.status).toBe("payment_pending");
    expect(state.payment?.status).toBe("reconciliation_required");
    expect(state.retailerAllocations).toHaveLength(0);
  });

  it("creates customer-funded allocations and repayment records for each retailer only once", async () => {
    const state = makeState("customer_funded");
    state.order.logisticsFee = "10000.00";
    if (state.payment) state.payment.amount = 2_250_000n;
    state.lines = [
      {
        listingId: 3,
        retailerId: 101,
        quantity: 1,
        lineAmount: "7500.00",
      },
      {
        listingId: 3,
        retailerId: 202,
        quantity: 1,
        lineAmount: "5000.00",
      },
    ];
    installDatabase(state);

    const fetchMock = vi.fn().mockResolvedValue(
      paystackResponse({
        status: "success",
        reference: state.payment?.reference,
        amount: 2_250_000,
        currency: "NGN",
        id: 7796,
        paid_at: "2026-01-15T12:00:00.000Z",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await verifyPaystackPayment("bib_test_reference");
    await verifyPaystackPayment("bib_test_reference");

    expect(state.order).toMatchObject({
      status: "funded",
      paymentStatus: "confirmed",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(state.retailerAllocations).toHaveLength(2);
    expect(state.retailerAllocations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orderId: 12,
          retailerId: 101,
          quantity: 1,
          principalAmount: "7500.00",
          status: "pending",
        }),
        expect.objectContaining({
          orderId: 12,
          retailerId: 202,
          quantity: 1,
          principalAmount: "5000.00",
          status: "pending",
        }),
      ]),
    );

    expect(state.partnerships).toHaveLength(2);
    expect(state.partnerships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          retailerId: 101,
          principalAmount: "7500.00",
          profitAmount: "3750.00",
          totalPayoutAmount: "11250.00",
          fundedAt: new Date("2026-01-15T12:00:00.000Z"),
          dueAt: new Date("2026-04-15T12:00:00.000Z"),
          status: "active",
        }),
        expect.objectContaining({
          retailerId: 202,
          principalAmount: "5000.00",
          profitAmount: "2500.00",
          totalPayoutAmount: "7500.00",
          fundedAt: new Date("2026-01-15T12:00:00.000Z"),
          dueAt: new Date("2026-04-15T12:00:00.000Z"),
          status: "active",
        }),
      ]),
    );
  });
  it("funds a direct order only after server verification", async () => {
    const state = makeState();
    installDatabase(state);
    const fetchMock = vi.fn().mockResolvedValue(
      paystackResponse({
        status: "success",
        reference: state.payment?.reference,
        amount: 1_250_000,
        currency: "NGN",
        id: 7788,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "successful" });
    expect(state.order).toMatchObject({
      status: "funded",
      paymentStatus: "confirmed",
      manualPaymentConfirmed: 0,
    });
    expect(state.payment).toMatchObject({
      status: "successful",
      transactionId: "7788",
    });
    expect(state.listings[0]?.quantityAvailable).toBe(8);
  });

  it("activates the existing partner reserve allocation without inserting another", async () => {
    const state = makeState("retailer_partner");
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7789,
        }),
      ),
    );

    await verifyPaystackPayment("bib_test_reference");

    expect(state.allocation?.status).toBe("active");
    expect(
      state.transactions.filter(row =>
        String(row.eventKey).startsWith("reserve-allocation-activation:"),
      ),
    ).toHaveLength(1);
  });

  it.each([
    ["amount", { amount: 1_249_999 }],
    ["currency", { currency: "USD" }],
    ["reference", { reference: "some_other_reference" }],
  ])("does not fund an order for a mismatched verified %s", async (_label, overrides) => {
    const state = makeState();
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7790,
          ...overrides,
        }),
      ),
    );

    await verifyPaystackPayment("bib_test_reference");
    expect(state.order.status).toBe("payment_pending");
    expect(state.payment?.status).toBe("reconciliation_required");
  });

  it.each(["direct", "retailer_partner"] as const)(
    "keeps %s checkout holds intact when verification fetch fails",
    async mode => {
      const state = makeState(mode);
      const stockReservedAt = state.order.stockReservedAt;
      const paymentExpiresAt = state.order.paymentExpiresAt;
      installDatabase(state);
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")));

      await expect(
        verifyPaystackPayment("bib_test_reference"),
      ).rejects.toThrow("network unavailable");
      expect(state.payment?.status).toBe("initialized");
      expect(state.order).toMatchObject({
        status: "payment_pending",
        paymentStatus: "pending",
        stockReservedAt,
        paymentExpiresAt,
      });
      expect(state.listings[0]?.quantityAvailable).toBe(8);
      expect(state.stockAdjustments).toBe(0);
      if (mode === "retailer_partner") {
        expect(state.allocation?.status).toBe("payment_pending");
      }
    },
  );

  it("preserves duplicate transaction evidence during normal verification", async () => {
    const state = makeState("retailer_partner");
    state.providerTransactionId = "7799";
    state.otherPayments.push({
      id: 21,
      orderId: 99,
      status: "successful",
      transactionId: "7799",
    });
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7799,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "reconciliation_required" });
    expect(state.payment).toMatchObject({
      status: "reconciliation_required",
      transactionId: null,
      observedTransactionId: "7799",
    });
    expect(state.otherPayments[0]?.transactionId).toBe("7799");
    expect(state.listings[0]?.quantityAvailable).toBe(8);
    expect(state.order).toMatchObject({
      status: "payment_pending",
      paymentStatus: "pending",
    });
    expect(state.allocation?.status).toBe("payment_pending");
    expect(state.transactions).toHaveLength(0);
    expect(state.stockAdjustments).toBe(0);
  });

  it("preserves duplicate transaction evidence in the exception path", async () => {
    const state = makeState();
    state.payment!.status = "refund_required";
    state.payment!.transactionId = "7788";
    state.providerTransactionId = "7799";
    state.otherPayments.push({
      id: 21,
      orderId: 99,
      status: "successful",
      transactionId: "7799",
    });
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: "other_reference",
          amount: 1_250_000,
          currency: "NGN",
          id: 7799,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "refund_required" });
    expect(state.payment).toMatchObject({
      status: "refund_required",
      transactionId: "7788",
      observedTransactionId: "7799",
    });
    expect(state.otherPayments[0]?.transactionId).toBe("7799");
    expect(state.order.status).toBe("payment_pending");
  });

  it("blocks retry while an external successful payment needs reconciliation", async () => {
    const state = makeState();
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: state.payment?.reference,
          amount: 1_249_999,
          currency: "NGN",
          id: 7798,
        }),
      ),
    );
    await verifyPaystackPayment("bib_test_reference");

    await expect(
      initializePaystackPayment(
        state.order.orderRef,
        "https://shop.example.test/api/paystack/callback",
      ),
    ).rejects.toThrow("A prior payment requires review");
  });

  it("does not treat pending Paystack status as paid", async () => {
    const state = makeState();
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "pending",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7791,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "initialized" });
    expect(state.order.status).toBe("payment_pending");
  });

  it("releases checkout after a terminal Paystack failure", async () => {
    const state = makeState();
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "failed",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7792,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "failed" });
    expect(state.payment?.status).toBe("failed");
    expect(state.order.stockReservedAt).toBeNull();
    expect(state.order.paymentExpiresAt).toBeNull();
  });

  it("records provider-expired attempts as expired and releases their holds", async () => {
    const state = makeState();
    installDatabase(state);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "expired",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7797,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "expired" });
    expect(state.payment?.status).toBe("expired");
    expect(state.order.stockReservedAt).toBeNull();
  });

  it("processes a duplicate verified callback idempotently", async () => {
    const state = makeState();
    installDatabase(state);
    const fetchMock = vi.fn().mockResolvedValue(
      paystackResponse({
        status: "success",
        reference: state.payment?.reference,
        amount: 1_250_000,
        currency: "NGN",
        id: 7793,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await verifyPaystackPayment("bib_test_reference");
    await verifyPaystackPayment("bib_test_reference");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.order.status).toBe("funded");
  });

  it("rejects a second concurrent active initialization", async () => {
    const state = makeState();
    state.payment = null;
    state.checkActiveAttempt = true;
    installDatabase(state);
    const fetchMock = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return paystackResponse({
        status: "true",
        reference: body.reference,
        authorization_url: "https://checkout.paystack.com/session",
        access_code: "test_access_code",
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = await initializePaystackPayment(
      state.order.orderRef,
      "https://shop.example.test/api/paystack/callback",
    );
    await expect(
      initializePaystackPayment(
        state.order.orderRef,
        "https://shop.example.test/api/paystack/callback",
      ),
    ).rejects.toThrow("A payment attempt is already active");
    expect(state.payment?.reference).toBe(first.paymentReference);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows safe retry after failed initialization and hold release", async () => {
    const state = makeState();
    state.payment = null;
    state.checkActiveAttempt = true;
    installDatabase(state);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return paystackResponse({
          status: "true",
          reference: body.reference,
          authorization_url: "https://checkout.paystack.com/session",
          access_code: "test_access_code",
        });
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      initializePaystackPayment(
        state.order.orderRef,
        "https://shop.example.test/api/paystack/callback",
      ),
    ).rejects.toThrow("Please retry");
    const previousReference = state.payment?.reference;
    const retry = await initializePaystackPayment(
      state.order.orderRef,
      "https://shop.example.test/api/paystack/callback",
    );
    expect(retry.paymentReference).not.toBe(previousReference);
    expect(state.order.stockReservedAt).toBeInstanceOf(Date);
    expect(state.payment?.status).toBe("initialized");
  });

  it("releases an expired stock hold once and expires initialized attempts", async () => {
    const state = makeState();
    state.order.paymentExpiresAt = new Date(Date.now() - 1000);
    installDatabase(state);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(1);
    expect(state.order.stockReservedAt).toBeNull();
    expect(state.order.paymentExpiresAt).toBeNull();
    expect(state.payment?.status).toBe("expired");
    expect(state.stockAdjustments).toBe(1);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(0);
    expect(state.stockAdjustments).toBe(1);
  });

  it("marks an expired bank transfer and releases its held stock", async () => {
    const state = makeState();
    state.order.paymentProvider = "bank_transfer";
    state.order.paymentExpiresAt = new Date(Date.now() - 1000);
    state.bankTransfer = {
      id: 33,
      orderId: state.order.id,
      status: "customer_notified",
    };
    installDatabase(state);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(1);

    expect(state.bankTransfer.status).toBe("expired");
    expect(state.order.stockReservedAt).toBeNull();
    expect(state.order.paymentExpiresAt).toBeNull();
    expect(state.stockAdjustments).toBe(1);
  });

  it("releases a pending retailer reserve allocation when a bank hold expires", async () => {
    const state = makeState("retailer_partner");
    state.order.paymentProvider = "bank_transfer";
    state.order.paymentExpiresAt = new Date(Date.now() - 1000);
    state.bankTransfer = {
      id: 34,
      orderId: state.order.id,
      status: "customer_notified",
    };
    installDatabase(state);

    await expect(processExpiredCheckoutHolds()).resolves.toBe(1);

    expect(state.bankTransfer.status).toBe("expired");
    expect(state.allocation?.status).toBe("released");
    expect(
      state.transactions.some(row =>
        String(row.eventKey).startsWith(
          "reserve-allocation-hold-release:order:",
        ),
      ),
    ).toBe(true);
  });

  it("flags a verified late success after hold expiry for refund", async () => {
    const state = makeState();
    state.order.paymentExpiresAt = new Date(Date.now() - 1000);
    installDatabase(state);
    await processExpiredCheckoutHolds();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        paystackResponse({
          status: "success",
          reference: state.payment?.reference,
          amount: 1_250_000,
          currency: "NGN",
          id: 7794,
        }),
      ),
    );

    await expect(
      verifyPaystackPayment("bib_test_reference"),
    ).resolves.toMatchObject({ status: "refund_required" });
    expect(state.order.status).toBe("payment_pending");
  });

  it("serializes concurrent settlement so an order is funded only once", async () => {
    const state = makeState("retailer_partner");
    installDatabase(state);
    const fetchMock = vi.fn().mockResolvedValue(
      paystackResponse({
        status: "success",
        reference: state.payment?.reference,
        amount: 1_250_000,
        currency: "NGN",
        id: 7795,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const outcomes = await Promise.all([
      verifyPaystackPayment("bib_test_reference"),
      verifyPaystackPayment("bib_test_reference"),
    ]);

    expect(outcomes.map(outcome => outcome.status)).toEqual([
      "successful",
      "successful",
    ]);
    expect(state.transactions.filter(row =>
      String(row.eventKey).startsWith("reserve-allocation-activation:"),
    )).toHaveLength(1);
  });

  it("rejects partner allocation when available reserve is insufficient", async () => {
    const state = makeState("retailer_partner");
    state.allocation = null;
    state.reserveAccount = {
      id: 4,
      currency: "NGN",
      verifiedCashBalance: "20000.00000000",
    };
    state.commitments = [
      { amount: "10000.00000000", status: "active" },
    ];
    const tx = installDatabase(state);

    await expect(
      reservePartnerPrincipal(tx as any, state.order as any),
    ).rejects.toThrow("Insufficient available NGN reserve");
    expect(state.allocation).toBeNull();
    expect(state.transactions).toHaveLength(0);
  });

  it("keeps logistics out of retailer-partner reserve principal", async () => {
    const state = makeState("retailer_partner");
    state.order.logisticsFee = "25000.00";
    state.allocation = null;
    state.reserveAccount = {
      id: 4,
      currency: "NGN",
      verifiedCashBalance: "50000.00000000",
    };
    state.commitments = [];
    const tx = installDatabase(state);

    await reservePartnerPrincipal(tx as any, state.order as any);

    expect(state.allocation?.amount).toBe("12500.00");
    expect(state.transactions[0]?.amount).toBe("12500.00");
  });

  it("handles duplicate charge-success webhook deliveries idempotently", async () => {
    const state = makeState();
    installDatabase(state);
    const fetchMock = vi.fn().mockResolvedValue(
      paystackResponse({
        status: "success",
        reference: state.payment?.reference,
        amount: 1_250_000,
        currency: "NGN",
        id: 7796,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const handlers = new Map<string, Array<(...args: any[]) => unknown>>();
    const app = {
      post(path: string, ...routes: Array<(...args: any[]) => unknown>) {
        handlers.set(path, routes);
      },
      get(path: string, ...routes: Array<(...args: any[]) => unknown>) {
        handlers.set(path, routes);
      },
    };
    registerPaystackRoutes(app as any);
    const body = Buffer.from(
      JSON.stringify({
        event: "charge.success",
        data: { reference: "bib_test_reference" },
      }),
    );
    const signature = createHmac("sha512", "sk_test_unit_test_only")
      .update(body)
      .digest("hex");
    const handler = handlers.get("/api/paystack/webhook")?.[1];
    if (!handler) throw new Error("Webhook handler was not registered.");

    const deliver = async () => {
      const responseState: { code?: number } = {};
      const response = {
        status(code: number) {
          responseState.code = code;
          return this;
        },
        json() {
          return this;
        },
        send() {
          return this;
        },
      };
      await handler(
        {
          body,
          get: () => signature,
        },
        response,
      );
      return responseState.code;
    };
    expect(await deliver()).toBe(200);
    expect(await deliver()).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.order.status).toBe("funded");
  });

  it("validates the original webhook bytes with a test-key HMAC", () => {
    const body = Buffer.from('{"event":"charge.success"}');
    const signature = createHmac("sha512", "sk_test_unit_test_only")
      .update(body)
      .digest("hex");

    expect(verifyPaystackWebhookSignature(body, signature)).toBe(true);
    expect(verifyPaystackWebhookSignature(body, "invalid")).toBe(false);
    expect(verifyPaystackWebhookSignature(body, undefined)).toBe(false);
  });

  it.each([
    ["test", "sk_test_unit_test_only"],
    ["live", "sk_live_unit_test_only"],
  ] as const)(
    "uses the %s secret key without requiring a public key",
    async (mode, secretKey) => {
      process.env.PAYSTACK_MODE = mode;
      process.env.PAYSTACK_SECRET_KEY = secretKey;
      expect(process.env.PAYSTACK_PUBLIC_KEY).toBeUndefined();
      const state = makeState();
      state.payment = null;
      state.checkActiveAttempt = true;
      installDatabase(state);
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return paystackResponse({
          status: "true",
          reference: body.reference,
          authorization_url: "https://checkout.paystack.com/session",
          access_code: "test_access_code",
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      await initializePaystackPayment(
        state.order.orderRef,
        "https://shop.example.test/api/paystack/callback",
      );

      expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
        Authorization: `Bearer ${secretKey}`,
      });
    },
  );

  it.each([
    ["test", "sk_live_unit_test_only"],
    ["live", "sk_test_unit_test_only"],
  ] as const)(
    "rejects a %s mode secret key with the other mode's prefix",
    async (mode, secretKey) => {
      process.env.PAYSTACK_MODE = mode;
      process.env.PAYSTACK_SECRET_KEY = secretKey;
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        initializePaystackPayment(
          "BIB-TEST-ORDER",
          "https://shop.example.test/api/paystack/callback",
        ),
      ).rejects.toThrow("PAYSTACK_SECRET_KEY");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "", "production", "Test"] as const)(
    "fails closed for PAYSTACK_MODE=%s",
    async mode => {
      if (mode === undefined) delete process.env.PAYSTACK_MODE;
      else process.env.PAYSTACK_MODE = mode;
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        initializePaystackPayment(
          "BIB-TEST-ORDER",
          "https://shop.example.test/api/paystack/callback",
        ),
      ).rejects.toThrow("PAYSTACK_MODE");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["test", "sk_test_unit_test_only", "sk_live_unit_test_only"],
    ["live", "sk_live_unit_test_only", "sk_test_unit_test_only"],
  ] as const)(
    "verifies webhook signatures with the selected %s-mode secret",
    (mode, selectedSecret, otherSecret) => {
      process.env.PAYSTACK_MODE = mode;
      process.env.PAYSTACK_SECRET_KEY = selectedSecret;
      const body = Buffer.from('{"event":"charge.success"}');
      const signatureForSelectedKey = createHmac("sha512", selectedSecret)
        .update(body)
        .digest("hex");
      const signatureForOtherKey = createHmac("sha512", otherSecret)
        .update(body)
        .digest("hex");

      expect(
        verifyPaystackWebhookSignature(body, signatureForSelectedKey),
      ).toBe(true);
      expect(
        verifyPaystackWebhookSignature(body, signatureForOtherKey),
      ).toBe(false);
    },
  );

  it("fails closed when the configured secret key does not match the mode", () => {
    process.env.PAYSTACK_MODE = "live";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_unit_test_only";

    expect(() =>
      verifyPaystackWebhookSignature(Buffer.from("body"), "invalid"),
    ).toThrow("PAYSTACK_SECRET_KEY");
  });
});

describe("Paystack callback URL", () => {
  const request = (protocol = "https", host = "shop.example.test") => ({
    protocol,
    get: (name: string) => (name === "host" ? host : undefined),
  });

  it("accepts a valid HTTPS APP_URL in production", () => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "https://shop.example.test";

    expect(getPaystackCallbackUrl(request())).toBe(
      "https://shop.example.test/api/paystack/callback",
    );
  });

  it("requires APP_URL in production instead of falling back to request host", () => {
    process.env.NODE_ENV = "production";
    delete process.env.APP_URL;
    const get = vi.fn(() => "shop.example.test");

    expect(() =>
      getPaystackCallbackUrl({ protocol: "https", get }),
    ).toThrow("APP_URL must be configured");
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects HTTP APP_URL in production", () => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "http://shop.example.test";

    expect(() => getPaystackCallbackUrl(request())).toThrow(
      "not configured correctly",
    );
  });

  it("rejects malformed APP_URL values", () => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "not a valid URL";

    expect(() => getPaystackCallbackUrl(request())).toThrow(
      "not configured correctly",
    );
  });

  it.each([
    ["unsupported protocol", "ftp://shop.example.test"],
    ["embedded credentials", "https://user:pass@shop.example.test"],
  ])("rejects APP_URL with %s", (_description, appUrl) => {
    process.env.NODE_ENV = "development";
    process.env.APP_URL = appUrl;

    expect(() => getPaystackCallbackUrl(request())).toThrow(
      "not configured correctly",
    );
  });

  it("uses the request host as the development fallback", () => {
    process.env.NODE_ENV = "development";
    delete process.env.APP_URL;

    expect(getPaystackCallbackUrl(request("https", "dev.example.test"))).toBe(
      "https://dev.example.test/api/paystack/callback",
    );
  });

  it("allows local HTTP callback URLs in development", () => {
    process.env.NODE_ENV = "development";
    process.env.APP_URL = "http://localhost:3000";

    expect(getPaystackCallbackUrl(request("http", "localhost:3000"))).toBe(
      "http://localhost:3000/api/paystack/callback",
    );
  });
});
