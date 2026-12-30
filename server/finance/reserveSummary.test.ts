import { describe, expect, it } from "vitest";
import { aggregateReservePositions } from "./reserve";

describe("aggregateReservePositions", () => {
  it("returns no currencies when there are no reserve accounts", () => {
    expect(aggregateReservePositions([])).toEqual([]);
  });

  it("aggregates same-currency accounts before calculating availability", () => {
    const summary = aggregateReservePositions([
      {
        accountId: 1,
        currency: "NGN",
        verifiedCashBalance: "100.00",
        activeAllocations: "70.00",
        paymentPendingAllocations: "0.00",
        refundCommitments: "0.00",
      },
      {
        accountId: 2,
        currency: "NGN",
        verifiedCashBalance: "50.00",
        activeAllocations: "20.00",
        paymentPendingAllocations: "40.00",
        refundCommitments: "30.00",
      },
      {
        accountId: 3,
        currency: "USD",
        verifiedCashBalance: "200.00",
        activeAllocations: "25.00",
        paymentPendingAllocations: "5.00",
        refundCommitments: "10.00",
      },
    ]);

    expect(summary).toEqual([
      {
        currency: "NGN",
        verifiedCashBalance: "150.00",
        activeAllocations: "90.00",
        paymentPendingAllocations: "40.00",
        refundCommitments: "30.00",
        totalCommitted: "160.00",
        availableBalance: "0.00",
        shortfall: "10.00",
      },
      {
        currency: "USD",
        verifiedCashBalance: "200.00",
        activeAllocations: "25.00",
        paymentPendingAllocations: "5.00",
        refundCommitments: "10.00",
        totalCommitted: "40.00",
        availableBalance: "160.00",
        shortfall: "0.00",
      },
    ]);
    expect(summary[0]).not.toHaveProperty("accountId");
    expect(summary[0]).not.toHaveProperty("orderId");
  });
});
