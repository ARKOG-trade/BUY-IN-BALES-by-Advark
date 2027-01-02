export type BankTransferRecovery = {
  transferReference: string;
  customerAccessToken: string;
  orderRef: string;
  payableAmount: string;
  paymentExpiresAt: string;
};

type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const STORAGE_KEY = "buy-in-bales:bank-transfer-recovery";

function normalizeRecovery(value: unknown): BankTransferRecovery | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.transferReference !== "string" ||
    !/^BIB-[A-F0-9]{32}$/.test(record.transferReference) ||
    typeof record.customerAccessToken !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(record.customerAccessToken) ||
    typeof record.orderRef !== "string" ||
    record.orderRef.trim().length === 0 ||
    record.orderRef.length > 64 ||
    typeof record.payableAmount !== "string" ||
    !/^\d+(?:\.\d{1,2})?$/.test(record.payableAmount) ||
    Number(record.payableAmount) <= 0 ||
    typeof record.paymentExpiresAt !== "string" ||
    !Number.isFinite(Date.parse(record.paymentExpiresAt))
  ) {
    return null;
  }

  return {
    transferReference: record.transferReference,
    customerAccessToken: record.customerAccessToken,
    orderRef: record.orderRef,
    payableAmount: record.payableAmount,
    paymentExpiresAt: new Date(record.paymentExpiresAt).toISOString(),
  };
}

export function restoreBankTransferRecoveries(
  storage: RecoveryStorage,
): BankTransferRecovery[] {
  const serialized = storage.getItem(STORAGE_KEY);
  if (serialized === null) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    storage.removeItem(STORAGE_KEY);
    return [];
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("version" in parsed) ||
    parsed.version !== 1 ||
    !("transfers" in parsed) ||
    !Array.isArray(parsed.transfers)
  ) {
    storage.removeItem(STORAGE_KEY);
    return [];
  }

  const recoveries: BankTransferRecovery[] = [];
  const references = new Set<string>();
  for (const candidate of parsed.transfers) {
    const recovery = normalizeRecovery(candidate);
    if (!recovery || references.has(recovery.transferReference)) continue;
    recoveries.push(recovery);
    references.add(recovery.transferReference);
  }

  if (recoveries.length !== parsed.transfers.length) {
    if (recoveries.length === 0) {
      storage.removeItem(STORAGE_KEY);
    } else {
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: 1, transfers: recoveries }),
      );
    }
  }
  return recoveries;
}

export function latestBankTransferRecovery(
  storage: RecoveryStorage,
): BankTransferRecovery | null {
  const recoveries = restoreBankTransferRecoveries(storage);
  return recoveries[recoveries.length - 1] ?? null;
}

export function saveBankTransferRecovery(
  storage: RecoveryStorage,
  candidate: unknown,
): boolean {
  const recovery = normalizeRecovery(candidate);
  if (!recovery) return false;

  const recoveries = restoreBankTransferRecoveries(storage);
  if (
    recoveries.some(
      existing => existing.transferReference === recovery.transferReference,
    )
  ) {
    return true;
  }

  storage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, transfers: [...recoveries, recovery] }),
  );
  return true;
}

export function clearBankTransferRecovery(
  storage: RecoveryStorage,
  transferReference: string,
): void {
  const recoveries = restoreBankTransferRecoveries(storage).filter(
    recovery => recovery.transferReference !== transferReference,
  );
  if (recoveries.length === 0) {
    storage.removeItem(STORAGE_KEY);
  } else {
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, transfers: recoveries }),
    );
  }
}

export function tryClearBankTransferRecovery(
  storage: RecoveryStorage,
  transferReference: string,
): boolean {
  try {
    clearBankTransferRecovery(storage, transferReference);
    return true;
  } catch {
    return false;
  }
}

export function restoreLatestBankTransferRecovery():
  | BankTransferRecovery
  | null {
  try {
    return typeof window === "undefined"
      ? null
      : latestBankTransferRecovery(window.sessionStorage);
  } catch {
    return null;
  }
}

export function saveBrowserBankTransferRecovery(
  candidate: unknown,
): boolean {
  if (typeof window === "undefined") return false;
  return saveBankTransferRecovery(window.sessionStorage, candidate);
}

export function clearBrowserBankTransferRecovery(
  transferReference: string,
): boolean {
  try {
    if (typeof window === "undefined") return false;
    return tryClearBankTransferRecovery(
      window.sessionStorage,
      transferReference,
    );
  } catch {
    return false;
  }
}
