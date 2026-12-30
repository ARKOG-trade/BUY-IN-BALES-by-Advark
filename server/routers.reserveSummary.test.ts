import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import * as reserveDb from "./reserveDb";

const context = {
  req: {} as TrpcContext["req"],
  res: {} as TrpcContext["res"],
  portalAccount: null,
  adminAccount: null,
} satisfies TrpcContext;

afterEach(() => vi.restoreAllMocks());

describe("marketplace.reserveSummary", () => {
  it("is public and returns only aggregate currency summaries", async () => {
    vi.spyOn(reserveDb, "getReserveBalances").mockResolvedValue([
      {
        accountId: 7,
        currency: "NGN",
        verifiedCashBalance: "100.00",
        activeAllocations: "30.00",
        paymentPendingAllocations: "20.00",
        refundCommitments: "10.00",
        availableBalance: "40.00",
        shortfall: "0.00",
      },
    ]);

    const caller = appRouter.createCaller(context);
    const result = await caller.marketplace.reserveSummary();

    expect(result).toEqual([
      {
        currency: "NGN",
        verifiedCashBalance: "100.00",
        activeAllocations: "30.00",
        paymentPendingAllocations: "20.00",
        refundCommitments: "10.00",
        totalCommitted: "60.00",
        availableBalance: "40.00",
        shortfall: "0.00",
      },
    ]);
    expect(result[0]).not.toHaveProperty("accountId");
    expect(result[0]).not.toHaveProperty("orderId");
    expect(Object.keys(result[0] ?? {}).sort()).toEqual([
      "activeAllocations",
      "availableBalance",
      "currency",
      "paymentPendingAllocations",
      "refundCommitments",
      "shortfall",
      "totalCommitted",
      "verifiedCashBalance",
    ]);
  });

  it("returns an empty summary when no reserve accounts exist", async () => {
    vi.spyOn(reserveDb, "getReserveBalances").mockResolvedValue([]);

    const caller = appRouter.createCaller(context);

    await expect(caller.marketplace.reserveSummary()).resolves.toEqual([]);
  });
});
