import { randomUUID } from "node:crypto";
import {
  createPool,
  type Pool as PromisePool,
  type RowDataPacket,
} from "mysql2/promise";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { reservePartnerPrincipalMock } = vi.hoisted(() => ({
  reservePartnerPrincipalMock: vi.fn(),
}));

vi.mock("../marketplaceCheckout", () => ({
  activatePartnerAllocationInTransaction: vi.fn(),
  CHECKOUT_HOLD_DURATION_MS: 15 * 60 * 1000,
  reservePartnerPrincipal: reservePartnerPrincipalMock,
}));

import { eq, inArray, like, or } from "drizzle-orm";
import {
  marketplaceListings,
  marketplaceOrderLines,
  marketplaceOrders,
  portalAccounts,
  retailerListingOffers,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { placeMarketOrder } from "../portalDb";
import { assertTidbDevelopmentTarget } from "./tidbTargetGuard";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type LockWaitRow = RowDataPacket & {
  TRX_ID: string | number;
  CURRENT_HOLDING_TRX_ID: string | number;
  KEY_INFO: string | null;
};
type KeyInfo = {
  db_name?: string;
  table_name?: string;
  handle_value?: string | number;
};
type TestOrder = {
  listingId: number;
  quantity: number;
};

const runId = randomUUID();
assertTidbDevelopmentTarget();
const fixtureTag = `tidb-concurrency-${runId}`;
const emailFor = (label: string) => `${fixtureTag}-${label}@example.invalid`;
const orderIds = new Set<number>();
const listingIds = new Set<number>();
const offerIds = new Set<number>();

let db: Database | null = null;
let monitorPool: PromisePool | null = null;
let supplierId = 0;
let retailerId = 0;
let testNumber = 0;

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("The guarded development database URL is unavailable.");
  }

  db = await getDb();
  if (!db) throw new Error("Could not initialize the guarded development DB.");

  const url = new URL(connectionString);
  monitorPool = createPool({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\/+/, "")),
    ssl: { minVersion: "TLSv1.2" },
    connectionLimit: 3,
    supportBigNumbers: true,
    bigNumberStrings: true,
  });

  reservePartnerPrincipalMock.mockResolvedValue(undefined);

  const [supplier] = await db
    .insert(portalAccounts)
    .values({
      email: emailFor("supplier"),
      passwordHash: "integration-test-only",
      fullName: "Concurrency Test Supplier",
      businessName: "Concurrency Test Supplier",
      location: "Test location",
      role: "supplier",
      approvalStatus: "approved",
    })
    .$returningId();
  if (!supplier) throw new Error("Could not create the test supplier.");
  supplierId = supplier.id;

  const [retailer] = await db
    .insert(portalAccounts)
    .values({
      email: emailFor("retailer"),
      passwordHash: "integration-test-only",
      fullName: "Concurrency Test Retailer",
      businessName: "Concurrency Test Retailer",
      location: "Test location",
      role: "retailer",
      approvalStatus: "approved",
    })
    .$returningId();
  if (!retailer) throw new Error("Could not create the test retailer.");
  retailerId = retailer.id;
});

afterAll(async () => {
  const cleanupErrors: string[] = [];
  const cleanupStep = async (
    label: string,
    operation: () => Promise<unknown>,
  ) => {
    try {
      await operation();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      cleanupErrors.push(`${label}: ${message}`);
      console.error(`[fixture cleanup] ${label} failed: ${message}`);
    }
  };

  if (db) {
    let orderDiscoverySucceeded = false;
    await cleanupStep("discover committed test orders", async () => {
      const rows = await db!
        .select({ id: marketplaceOrders.id })
        .from(marketplaceOrders)
        .where(like(marketplaceOrders.buyerEmail, `${fixtureTag}%`));
      for (const row of rows) orderIds.add(row.id);
      orderDiscoverySucceeded = true;
    });

    await cleanupStep("discover test listings", async () => {
      const rows = await db!
        .select({ id: marketplaceListings.id })
        .from(marketplaceListings)
        .where(like(marketplaceListings.title, `${fixtureTag}%`));
      for (const row of rows) listingIds.add(row.id);
    });

    await cleanupStep("discover test offers", async () => {
      if (listingIds.size === 0) return;
      const rows = await db!
        .select({ id: retailerListingOffers.id })
        .from(retailerListingOffers)
        .where(inArray(retailerListingOffers.listingId, [...listingIds]));
      for (const row of rows) offerIds.add(row.id);
    });

    const createdOrderIds = [...orderIds];
    let orderLineCleanupSucceeded = false;

    await cleanupStep(
      "identify and delete order lines for fixture-tagged orders",
      async () => {
        const rows = await db!
          .select({ id: marketplaceOrderLines.id })
          .from(marketplaceOrderLines)
          .innerJoin(
            marketplaceOrders,
            eq(marketplaceOrderLines.orderId, marketplaceOrders.id),
          )
          .where(like(marketplaceOrders.buyerEmail, `${fixtureTag}%`));

        const lineIds = rows.map(row => row.id);
        if (lineIds.length) {
          await db!
            .delete(marketplaceOrderLines)
            .where(inArray(marketplaceOrderLines.id, lineIds));
        }
        orderLineCleanupSucceeded = true;
      },
    );

    if (!orderLineCleanupSucceeded && orderDiscoverySucceeded && createdOrderIds.length) {
      await cleanupStep(
        "fallback delete test order lines by discovered order IDs",
        async () => {
          await db!
            .delete(marketplaceOrderLines)
            .where(inArray(marketplaceOrderLines.orderId, createdOrderIds));
          orderLineCleanupSucceeded = true;
        },
      );
    }

    if (orderLineCleanupSucceeded) {
      await cleanupStep("delete fixture-tagged test orders", () =>
        db!
          .delete(marketplaceOrders)
          .where(like(marketplaceOrders.buyerEmail, `${fixtureTag}%`)),
      );
    } else {
      const message =
        "parent test order deletion skipped: fixture-tagged order lines could not be identified or deleted";
      cleanupErrors.push(message);
      console.error(`[fixture cleanup] ${message}`);
    }

    const createdOfferIds = [...offerIds];
    const createdListingIds = [...listingIds];
    if (createdOfferIds.length || createdListingIds.length) {
      await cleanupStep("delete test retailer offers", () =>
        db!
          .delete(retailerListingOffers)
          .where(
            createdOfferIds.length && createdListingIds.length
              ? or(
                  inArray(retailerListingOffers.id, createdOfferIds),
                  inArray(retailerListingOffers.listingId, createdListingIds),
                )
              : createdOfferIds.length
                ? inArray(retailerListingOffers.id, createdOfferIds)
                : inArray(retailerListingOffers.listingId, createdListingIds),
          ),
      );
    }

    if (createdListingIds.length) {
      await cleanupStep("delete test listings", () =>
        db!
          .delete(marketplaceListings)
          .where(
            or(
              inArray(marketplaceListings.id, createdListingIds),
              like(marketplaceListings.title, `${fixtureTag}%`),
            ),
          ),
      );
    } else {
      await cleanupStep("delete test listings by fixture tag", () =>
        db!
          .delete(marketplaceListings)
          .where(like(marketplaceListings.title, `${fixtureTag}%`)),
      );
    }

    const accountIds = [supplierId, retailerId].filter(id => id > 0);
    await cleanupStep("delete test portal accounts", () =>
      db!
        .delete(portalAccounts)
        .where(
          accountIds.length
            ? or(
                inArray(portalAccounts.id, accountIds),
                like(portalAccounts.email, `${fixtureTag}%`),
              )
            : like(portalAccounts.email, `${fixtureTag}%`),
        ),
    );
  } else {
    cleanupErrors.push("fixture database unavailable; database cleanup was skipped");
  }

  await cleanupStep("close TiDB monitor pool", async () => {
    if (monitorPool) await monitorPool.end();
  });
  await cleanupStep("close Drizzle database pool", async () => {
    if (db) await db.$client.end();
  });

  if (cleanupErrors.length) {
    throw new Error(
      `Fixture cleanup incomplete (${cleanupErrors.length} failure(s)): ${cleanupErrors.join("; ")}`,
    );
  }
});

async function createListing(approvedQuantity = 5): Promise<number> {
  if (!db || supplierId <= 0 || retailerId <= 0) {
    throw new Error("Test fixture accounts are unavailable.");
  }

  const [listing] = await db
    .insert(marketplaceListings)
    .values({
      supplierId,
      title: `${fixtureTag} bale`,
      category: "Integration test",
      grade: "Test",
      description: "Isolated concurrency integration fixture.",
      quantityAvailable: 100,
      price: "100.00",
      currency: "NGN",
      location: "Test location",
      status: "published",
    })
    .$returningId();
  if (!listing) throw new Error("Could not create the test listing.");
  listingIds.add(listing.id);

  const [offer] = await db
    .insert(retailerListingOffers)
    .values({
      listingId: listing.id,
      retailerId,
      requestedQuantity: approvedQuantity,
      approvedQuantity,
      status: "approved",
    })
    .$returningId();
  if (!offer) throw new Error("Could not create the test offer.");
  offerIds.add(offer.id);

  return listing.id;
}

function orderInput(
  items: TestOrder[],
  buyerLabel = `buyer-${++testNumber}`,
) {
  return {
    buyerName: "Concurrency Test Buyer",
    buyerEmail: emailFor(buyerLabel),
    buyerPhone: "08000000000",
    deliveryLocation: "Lagos, Test location",
    deliveryState: "Lagos",
    mode: "retailer_partner" as const,
    retailerId,
    items,
  };
}

async function placeTrackedOrder(input: ReturnType<typeof orderInput>) {
  try {
    const result = await placeMarketOrder(input);
    orderIds.add(result.orderId);
    return result;
  } catch (error) {
    if (db) {
      try {
        const rows = await db
          .select({ id: marketplaceOrders.id })
          .from(marketplaceOrders)
          .where(eq(marketplaceOrders.buyerEmail, input.buyerEmail));
        for (const row of rows) orderIds.add(row.id);
      } catch (recoveryError) {
        const message =
          recoveryError instanceof Error
            ? recoveryError.message
            : String(recoveryError);
        console.error(
          `[fixture cleanup] Could not recover committed order for ${input.buyerEmail}: ${message}`,
        );
      }
    }
    throw error;
  }
}

async function seedCommittedOrder(
  listingId: number,
  quantity: number,
  status: "funded" | "payment_pending",
  paymentExpiresAt: Date | null = null,
) {
  if (!db) throw new Error("Test database is unavailable.");

  const funded = status === "funded";
  const label = `seed-${++testNumber}`;
  const [order] = await db
    .insert(marketplaceOrders)
    .values({
      orderRef: `BIB-TIDC-${runId.replace(/-/g, "").slice(0, 20)}-${testNumber}`,
      buyerName: "Concurrency Test Seed",
      buyerEmail: emailFor(label),
      buyerPhone: "08000000000",
      deliveryLocation: "Test location",
      mode: "retailer_partner",
      retailerId,
      investmentAmount: "100.00",
      profitAmount: "50.00",
      totalPayoutAmount: "150.00",
      paymentStatus: funded ? "confirmed" : "pending",
      status,
      manualPaymentConfirmed: funded ? 1 : 0,
      fundedAt: funded ? new Date() : null,
      paymentExpiresAt: funded ? null : paymentExpiresAt,
      stockReservedAt: funded ? null : new Date(),
    })
    .$returningId();
  if (!order) throw new Error("Could not create the committed-order fixture.");
  orderIds.add(order.id);

  await db.insert(marketplaceOrderLines).values({
    orderId: order.id,
    listingId,
    supplierId,
    retailerId,
    titleSnapshot: `${fixtureTag} bale`,
    baleOriginSnapshot: null,
    weightKgSnapshot: null,
    quantity,
    unitPrice: "100.00",
    lineAmount: `${(quantity * 100).toFixed(2)}`,
  });
}

async function waitForListingLockWaiters(
  listingId: number,
  blockerTransactionId: string,
): Promise<void> {
  if (!db || !monitorPool) throw new Error("Test database is unavailable.");
  const deadline = Date.now() + 30_000;
  const databaseName = decodeURIComponent(
    new URL(process.env.DATABASE_URL!).pathname.replace(/^\/+/, ""),
  );

  while (Date.now() < deadline) {
    let rows: LockWaitRow[];
    try {
      [rows] = await monitorPool.query<LockWaitRow[]>(
        "SELECT TRX_ID, CURRENT_HOLDING_TRX_ID, KEY_INFO FROM information_schema.DATA_LOCK_WAITS",
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "unknown TiDB error";
      throw new Error(
        `Cannot inspect TiDB DATA_LOCK_WAITS; concurrency is unverified. ${message}`,
      );
    }

    const waitingTransactions = new Set<string>();
    for (const row of rows) {
      if (!row.KEY_INFO) continue;
      let keyInfo: KeyInfo;
      try {
        keyInfo = JSON.parse(row.KEY_INFO) as KeyInfo;
      } catch {
        continue;
      }
      if (
        keyInfo.db_name === databaseName &&
        keyInfo.table_name === "marketplace_listings" &&
        Number(keyInfo.handle_value) === listingId &&
        String(row.CURRENT_HOLDING_TRX_ID) === blockerTransactionId
      ) {
        waitingTransactions.add(String(row.TRX_ID));
      }
    }
    if (waitingTransactions.size >= 2) return;
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }

  throw new Error(
    "Two transactions were not observed waiting on the fixture listing lock; concurrency is unverified.",
  );
}

async function runBlockedConcurrentOrders(
  listingId: number,
  inputs: [ReturnType<typeof orderInput>, ReturnType<typeof orderInput>],
) {
  if (!monitorPool) throw new Error("Lock-monitor pool is unavailable.");

  const blocker = await monitorPool.getConnection();
  let blockerTransactionId: string;
  try {
    await blocker.beginTransaction();
    await blocker.execute(
      "SELECT id FROM marketplace_listings WHERE id = ? FOR UPDATE",
      [listingId],
    );
    const [tsoRows] = await blocker.query<
      (RowDataPacket & { transactionId: string | number })[]
    >("SELECT TIDB_CURRENT_TSO() AS transactionId");
    const transactionId = tsoRows[0]?.transactionId;
    if (transactionId === undefined || transactionId === null) {
      throw new Error("TiDB did not return the blocking transaction ID.");
    }
    blockerTransactionId = String(transactionId);
  } catch (error) {
    try {
      await blocker.rollback();
    } finally {
      blocker.release();
    }
    throw error;
  }

  const outcomesPromise = Promise.allSettled(
    inputs.map(input => placeTrackedOrder(input)),
  );
  let waitError: unknown;
  let waitFailed = false;
  try {
    await waitForListingLockWaiters(listingId, blockerTransactionId);
  } catch (error) {
    waitFailed = true;
    waitError = error;
  } finally {
    try {
      if (waitFailed) {
        await blocker.rollback();
      } else {
        await blocker.commit();
      }
    } finally {
      blocker.release();
    }
  }

  const outcomes = await outcomesPromise;
  if (waitFailed) throw waitError;
  return outcomes;
}

function expectCapacityRejection(
  outcome: PromiseSettledResult<Awaited<ReturnType<typeof placeMarketOrder>>>,
) {
  expect(outcome.status).toBe("rejected");
  if (outcome.status === "rejected") {
    expect(outcome.reason).toMatchObject({
      message:
        "The requested quantity exceeds the retailer's remaining approved offer.",
    });
  }
}

describe("TiDB Retailer-Partner order concurrency", () => {
  it("allows only one of two simultaneous requests for 3 of 5 approved units", async () => {
    const listingId = await createListing(5);
    const outcomes = await runBlockedConcurrentOrders(listingId, [
      orderInput([{ listingId, quantity: 3 }], "three-a"),
      orderInput([{ listingId, quantity: 3 }], "three-b"),
    ]);

    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(outcome => outcome.status === "rejected");
    expect(rejected).toBeDefined();
    if (rejected) expectCapacityRejection(rejected);

    const successfulIds = outcomes.flatMap(outcome =>
      outcome.status === "fulfilled" ? [outcome.value.orderId] : [],
    );
    expect(successfulIds).toHaveLength(1);
    const lines = await db!
      .select({ quantity: marketplaceOrderLines.quantity })
      .from(marketplaceOrderLines)
      .where(inArray(marketplaceOrderLines.orderId, successfulIds));
    expect(lines.reduce((total, line) => total + line.quantity, 0)).toBe(3);
  });

  it("allows both simultaneous requests for 2 of 5 approved units", async () => {
    const listingId = await createListing(5);
    const outcomes = await runBlockedConcurrentOrders(listingId, [
      orderInput([{ listingId, quantity: 2 }], "two-a"),
      orderInput([{ listingId, quantity: 2 }], "two-b"),
    ]);

    expect(outcomes.every(outcome => outcome.status === "fulfilled")).toBe(true);
    const successfulIds = outcomes.flatMap(outcome =>
      outcome.status === "fulfilled" ? [outcome.value.orderId] : [],
    );
    expect(successfulIds).toHaveLength(2);
    const lines = await db!
      .select({ quantity: marketplaceOrderLines.quantity })
      .from(marketplaceOrderLines)
      .where(inArray(marketplaceOrderLines.orderId, successfulIds));
    expect(lines.reduce((total, line) => total + line.quantity, 0)).toBe(4);
  });

  it("counts existing funded orders against approved quantity", async () => {
    const listingId = await createListing(5);
    await seedCommittedOrder(listingId, 3, "funded");

    await expect(
      placeTrackedOrder(orderInput([{ listingId, quantity: 3 }])),
    ).rejects.toThrow(
      "The requested quantity exceeds the retailer's remaining approved offer.",
    );
  });

  it("counts an unexpired payment hold against approved quantity", async () => {
    const listingId = await createListing(5);
    await seedCommittedOrder(
      listingId,
      3,
      "payment_pending",
      new Date(Date.now() + 5 * 60 * 1000),
    );

    await expect(
      placeTrackedOrder(orderInput([{ listingId, quantity: 3 }])),
    ).rejects.toThrow(
      "The requested quantity exceeds the retailer's remaining approved offer.",
    );
  });

  it("does not count an expired payment hold against approved quantity", async () => {
    const listingId = await createListing(5);
    await seedCommittedOrder(
      listingId,
      3,
      "payment_pending",
      new Date(Date.now() - 5 * 60 * 1000),
    );

    await expect(
      placeTrackedOrder(orderInput([{ listingId, quantity: 3 }])),
    ).resolves.toMatchObject({ paymentStatus: "pending" });
  });

  it("rolls back all writes when one listing lacks sufficient approved capacity", async () => {
    const firstListingId = await createListing(5);
    const secondListingId = await createListing(1);
    const before = await db!
      .select({
        id: marketplaceListings.id,
        quantityAvailable: marketplaceListings.quantityAvailable,
      })
      .from(marketplaceListings)
      .where(inArray(marketplaceListings.id, [firstListingId, secondListingId]));
    const input = orderInput([
      { listingId: firstListingId, quantity: 2 },
      { listingId: secondListingId, quantity: 2 },
    ]);

    await expect(placeTrackedOrder(input)).rejects.toThrow(
      "The requested quantity exceeds the retailer's remaining approved offer.",
    );

    const after = await db!
      .select({
        id: marketplaceListings.id,
        quantityAvailable: marketplaceListings.quantityAvailable,
      })
      .from(marketplaceListings)
      .where(inArray(marketplaceListings.id, [firstListingId, secondListingId]));
    expect(after).toEqual(before);
    const persistedOrders = await db!
      .select({ id: marketplaceOrders.id })
      .from(marketplaceOrders)
      .where(eq(marketplaceOrders.buyerEmail, input.buyerEmail));
    expect(persistedOrders).toHaveLength(0);
    const persistedLines = await db!
      .select({ id: marketplaceOrderLines.id })
      .from(marketplaceOrderLines)
      .innerJoin(
        marketplaceOrders,
        eq(marketplaceOrderLines.orderId, marketplaceOrders.id),
      )
      .where(eq(marketplaceOrders.buyerEmail, input.buyerEmail));
    expect(persistedLines).toHaveLength(0);
  });
});
