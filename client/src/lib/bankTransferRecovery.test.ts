import { describe, expect, it } from "vitest";
import {
  clearBankTransferRecovery,
  latestBankTransferRecovery,
  restoreBankTransferRecoveries,
  saveBankTransferRecovery,
  tryClearBankTransferRecovery,
  type BankTransferRecovery,
} from "./bankTransferRecovery";

class MemoryStorage {
  private values = new Map<string, string>();
  failGet = false;
  failSet = false;
  failRemove = false;

  getItem(key: string) {
    if (this.failGet) throw new Error("getItem failed");
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    if (this.failSet) throw new Error("setItem failed");
    this.values.set(key, value);
  }

  removeItem(key: string) {
    if (this.failRemove) throw new Error("removeItem failed");
    this.values.delete(key);
  }
}

function recovery(index: number): BankTransferRecovery {
  return {
    transferReference: `BIB-${String(index).padStart(32, "0")}`,
    customerAccessToken: String(index).repeat(43),
    orderRef: `BIB-ORDER-${index}`,
    payableAmount: "10000.00",
    paymentExpiresAt: "2027-01-01T12:00:00.000Z",
  };
}

describe("bank transfer session recovery", () => {
  it("persists credentials and restores the latest transfer after a refresh", () => {
    const storage = new MemoryStorage();
    const saved = recovery(1);

    expect(saveBankTransferRecovery(storage, saved)).toBe(true);
    expect(latestBankTransferRecovery(storage)).toEqual(saved);
  });

  it("preserves existing active credentials when another transfer is saved", () => {
    const storage = new MemoryStorage();
    const first = recovery(1);
    const second = recovery(2);

    saveBankTransferRecovery(storage, first);
    saveBankTransferRecovery(storage, second);

    expect(restoreBankTransferRecoveries(storage)).toEqual([first, second]);
    expect(latestBankTransferRecovery(storage)).toEqual(second);
  });

  it("clears only the verified or expired transfer credentials", () => {
    const storage = new MemoryStorage();
    const first = recovery(1);
    const second = recovery(2);
    saveBankTransferRecovery(storage, first);
    saveBankTransferRecovery(storage, second);

    clearBankTransferRecovery(storage, first.transferReference);

    expect(restoreBankTransferRecoveries(storage)).toEqual([second]);
  });

  it("removes malformed and incomplete stored credentials safely", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      "buy-in-bales:bank-transfer-recovery",
      JSON.stringify({
        version: 1,
        transfers: [recovery(1), { transferReference: "BIB-BROKEN" }],
      }),
    );

    expect(restoreBankTransferRecoveries(storage)).toEqual([recovery(1)]);
    expect(latestBankTransferRecovery(storage)).toEqual(recovery(1));

    storage.setItem(
      "buy-in-bales:bank-transfer-recovery",
      "{not valid json",
    );
    expect(restoreBankTransferRecoveries(storage)).toEqual([]);
    expect(
      storage.getItem("buy-in-bales:bank-transfer-recovery"),
    ).toBeNull();
  });

  it("propagates getItem failures instead of reporting persistence success", () => {
    const storage = new MemoryStorage();
    storage.failGet = true;

    expect(() => saveBankTransferRecovery(storage, recovery(1))).toThrow(
      "getItem failed",
    );
    expect(() => latestBankTransferRecovery(storage)).toThrow("getItem failed");
  });

  it("does not report success when setItem fails", () => {
    const storage = new MemoryStorage();
    storage.failSet = true;

    expect(() => saveBankTransferRecovery(storage, recovery(1))).toThrow(
      "setItem failed",
    );
  });

  it("preserves existing recovery records when saving a new record fails", () => {
    const storage = new MemoryStorage();
    const existing = recovery(1);
    saveBankTransferRecovery(storage, existing);
    storage.failSet = true;

    expect(() => saveBankTransferRecovery(storage, recovery(2))).toThrow(
      "setItem failed",
    );

    storage.failSet = false;
    expect(restoreBankTransferRecoveries(storage)).toEqual([existing]);
  });

  it("propagates removeItem failures without losing the existing recovery", () => {
    const storage = new MemoryStorage();
    const existing = recovery(1);
    saveBankTransferRecovery(storage, existing);
    storage.failRemove = true;

    expect(() =>
      clearBankTransferRecovery(storage, existing.transferReference),
    ).toThrow("removeItem failed");
    expect(
      tryClearBankTransferRecovery(storage, existing.transferReference),
    ).toBe(false);

    storage.failRemove = false;
    expect(latestBankTransferRecovery(storage)).toEqual(existing);
  });
});
