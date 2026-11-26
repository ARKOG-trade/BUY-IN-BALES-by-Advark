import { describe, expect, it } from "vitest";
import { calculateReservePosition } from "./reserve";

describe("calculateReservePosition", () => {
  it("calculates available funds after active allocations and refund commitments", () => {
    expect(
      calculateReservePosition({
        verifiedCashBalance: "100.00",
        activeAllocations: "30.00",
        refundCommitments: "20.25",
        currency: "NGN",
      }),
    ).toEqual({
      totalCommitted: "50.25",
      availableBalance: "49.75",
      shortfall: "0.00",
    });

  });

  it("counts payment-pending holds once as committed reserve", () => {
    expect(
      calculateReservePosition({
        verifiedCashBalance: "100.00",
        activeAllocations: "20.00",
        paymentPendingAllocations: "30.00",
        refundCommitments: "10.00",
        currency: "NGN",
      }),
    ).toEqual({
      totalCommitted: "60.00",
      availableBalance: "40.00",
      shortfall: "0.00",
    });
  });

  it("returns zero amounts for an empty reserve", () => {
    expect(
      calculateReservePosition({
        verifiedCashBalance: "0",
        activeAllocations: "0.00",
        refundCommitments: "0.00",
        currency: "USD",
      }),
    ).toEqual({
      totalCommitted: "0.00",
      availableBalance: "0.00",
      shortfall: "0.00",
    });
  });

  it("reports exact exhaustion without a shortfall", () => {
    expect(
      calculateReservePosition({
        verifiedCashBalance: "50.00",
        activeAllocations: "30.25",
        refundCommitments: "19.75",
        currency: "GBP",
      }),
    ).toEqual({
      totalCommitted: "50.00",
      availableBalance: "0.00",
      shortfall: "0.00",
    });
  });

  it("reports a shortfall separately and never returns a negative balance", () => {
    expect(
      calculateReservePosition({
        verifiedCashBalance: "20.00",
        activeAllocations: "10.50",
        refundCommitments: "15.00",
        currency: "USD",
      }),
    ).toEqual({
      totalCommitted: "25.50",
      availableBalance: "0.00",
      shortfall: "5.50",
    });
  });

  it("supports JPY's zero-decimal precision", () => {
    expect(
      calculateReservePosition({
        verifiedCashBalance: "1000",
        activeAllocations: "400",
        refundCommitments: "200",
        currency: "JPY",
      }),
    ).toEqual({
      totalCommitted: "600",
      availableBalance: "400",
      shortfall: "0",
    });
  });

  it("rejects invalid reserve amounts and unsupported currencies", () => {
    const calculate = (input: {
      verifiedCashBalance?: string;
      activeAllocations?: string;
      refundCommitments?: string;
      currency?: string;
    }) =>
      calculateReservePosition({
        verifiedCashBalance: input.verifiedCashBalance ?? "10.00",
        activeAllocations: input.activeAllocations ?? "2.00",
        refundCommitments: input.refundCommitments ?? "3.00",
        currency: input.currency ?? "NGN",
      });

    expect(() => calculate({ activeAllocations: "not-money" })).toThrow();
    expect(() => calculate({ refundCommitments: "-1.00" })).toThrow();
    expect(() => calculate({ verifiedCashBalance: "10.001" })).toThrow();
    expect(() => calculate({ currency: "CAD" })).toThrow(
      "Unsupported currency",
    );
    expect(() =>
      calculate({
        verifiedCashBalance: "10.5",
        activeAllocations: "1",
        refundCommitments: "0",
        currency: "JPY",
      }),
    ).toThrow("decimal places");
  });
});
