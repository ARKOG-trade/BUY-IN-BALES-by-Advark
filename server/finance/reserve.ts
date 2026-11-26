import {
  addMoney,
  fromMinorUnits,
  subtractMoney,
  toMinorUnits,
} from "./money";

export function calculateReservePosition({
  verifiedCashBalance,
  activeAllocations,
  paymentPendingAllocations = "0",
  refundCommitments,
  currency,
}: {
  verifiedCashBalance: string;
  activeAllocations: string;
  paymentPendingAllocations?: string;
  refundCommitments: string;
  currency: string;
}) {
  const totalCommitted = addMoney(
    addMoney(activeAllocations, paymentPendingAllocations, currency),
    refundCommitments,
    currency,
  );
  const availableBalanceMinorUnits = toMinorUnits(
    verifiedCashBalance,
    currency,
  );
  const totalCommittedMinorUnits = toMinorUnits(totalCommitted, currency);
  const zero = fromMinorUnits(0n, currency);

  if (availableBalanceMinorUnits >= totalCommittedMinorUnits) {
    return {
      totalCommitted,
      availableBalance: subtractMoney(
        verifiedCashBalance,
        totalCommitted,
        currency,
      ),
      shortfall: zero,
    };
  }

  return {
    totalCommitted,
    availableBalance: zero,
    shortfall: subtractMoney(
      totalCommitted,
      verifiedCashBalance,
      currency,
    ),
  };
}
