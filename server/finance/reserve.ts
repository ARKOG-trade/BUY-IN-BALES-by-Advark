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

export type ReserveAccountPosition = {
  accountId: number;
  currency: string;
  verifiedCashBalance: string;
  activeAllocations: string;
  paymentPendingAllocations: string;
  refundCommitments: string;
};

export function aggregateReservePositions(
  accounts: readonly ReserveAccountPosition[],
) {
  const totalsByCurrency = new Map<
    string,
    {
      verifiedCashBalance: string;
      activeAllocations: string;
      paymentPendingAllocations: string;
      refundCommitments: string;
    }
  >();

  for (const account of accounts) {
    const totals = totalsByCurrency.get(account.currency) ?? {
      verifiedCashBalance: fromMinorUnits(0n, account.currency),
      activeAllocations: fromMinorUnits(0n, account.currency),
      paymentPendingAllocations: fromMinorUnits(0n, account.currency),
      refundCommitments: fromMinorUnits(0n, account.currency),
    };
    totals.verifiedCashBalance = addMoney(
      totals.verifiedCashBalance,
      account.verifiedCashBalance,
      account.currency,
    );
    totals.activeAllocations = addMoney(
      totals.activeAllocations,
      account.activeAllocations,
      account.currency,
    );
    totals.paymentPendingAllocations = addMoney(
      totals.paymentPendingAllocations,
      account.paymentPendingAllocations,
      account.currency,
    );
    totals.refundCommitments = addMoney(
      totals.refundCommitments,
      account.refundCommitments,
      account.currency,
    );
    totalsByCurrency.set(account.currency, totals);
  }

  return [...totalsByCurrency.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, totals]) => {
      const position = calculateReservePosition({
        ...totals,
        currency,
      });
      return {
        currency,
        ...totals,
        totalCommitted: position.totalCommitted,
        availableBalance: position.availableBalance,
        shortfall: position.shortfall,
      };
    });
}
