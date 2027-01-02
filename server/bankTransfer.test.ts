import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getDbMock,
  confirmOrderPaymentMock,
  releaseCheckoutHoldMock,
  deleteReceiptMock,
  uploadReceiptMock,
  createReceiptUrlMock,
} = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  confirmOrderPaymentMock: vi.fn(),
  releaseCheckoutHoldMock: vi.fn(),
  deleteReceiptMock: vi.fn(),
  uploadReceiptMock: vi.fn(),
  createReceiptUrlMock: vi.fn(),
}));

vi.mock("./db", () => ({ getDb: getDbMock }));
vi.mock("./portalDb", () => ({
  confirmOrderPaymentInTransaction: confirmOrderPaymentMock,
}));
vi.mock("./marketplaceCheckout", () => ({
  releaseCheckoutHoldInTransaction: releaseCheckoutHoldMock,
}));
vi.mock("./r2Storage", () => ({
  createBankTransferReceiptDownloadUrl: createReceiptUrlMock,
  deleteBankTransferReceipt: deleteReceiptMock,
  sanitizeReceiptFileName: (name: string) => name,
  uploadBankTransferReceipt: uploadReceiptMock,
}));

import {
  bankTransferPayments,
  marketplaceOrders,
  paystackPayments,
} from "../drizzle/schema";
import { hashBankTransferAccessToken } from "./bankTransferConfig";
import {
  getBankTransferStatus,
  notifyBankTransfer,
  rejectBankTransferPayment,
  verifyBankTransferPayment,
} from "./bankTransfer";

type State = {
  order: Record<string, any>;
  payment: Record<string, any>;
  paystackAttempts: Array<Record<string, any>>;
  releasedStock: number;
  failTransaction?: boolean;
};

class SelectBuilder {
  private source: unknown;

  constructor(
    private readonly state: State,
    private readonly selection?: Record<string, unknown>,
  ) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  innerJoin() {
    return this;
  }

  where() {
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

  then(resolve: (rows: unknown[]) => unknown) {
    let rows: unknown[] = [];
    if (
      this.source === bankTransferPayments &&
      this.selection &&
      "payment" in this.selection
    ) {
      rows = [{ payment: this.state.payment, order: this.state.order }];
    } else if (this.source === bankTransferPayments) {
      rows = [this.state.payment];
    } else if (this.source === marketplaceOrders) {
      rows = [this.state.order];
    } else if (this.source === paystackPayments) {
      rows = this.state.paystackAttempts;
    }
    return Promise.resolve(rows).then(resolve);
  }
}

class MutationBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: State,
    private readonly table: unknown,
  ) {}

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where() {
    return this;
  }

  then(resolve: (result: unknown) => unknown) {
    if (this.table === bankTransferPayments) {
      Object.assign(this.state.payment, this.valuesToWrite);
    } else if (this.table === marketplaceOrders) {
      Object.assign(this.state.order, this.valuesToWrite);
    }
    return Promise.resolve(resolve({}));
  }
}

function makeState(): State {
  const now = new Date();
  const accessToken = "a".repeat(43);
  return {
    order: {
      id: 12,
      orderRef: "BIB-TEST-ORDER",
      buyerName: "Buyer Name",
      buyerEmail: "buyer@example.test",
      buyerPhone: "08000000000",
      mode: "retailer_partner",
      investmentAmount: "100.00",
      logisticsFee: "10000.00",
      paymentProvider: "bank_transfer",
      paymentStatus: "pending",
      status: "payment_pending",
      stockReservedAt: new Date(now.getTime() - 1000),
      paymentExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    },
    payment: {
      id: 23,
      orderId: 12,
      transferReference: "BIB-0123456789ABCDEF0123456789ABCDEF",
      expectedAmount: 1_010_000n,
      currency: "NGN",
      status: "pending",
      reservationExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
      customerAccessTokenHash: hashBankTransferAccessToken(accessToken),
      customerNotifiedAt: null,
      verifiedAt: null,
      verifiedByAdminId: null,
    },
    paystackAttempts: [],
    releasedStock: 0,
  };
}

function installDatabase(state: State) {
  const tx = {
    select: (selection?: Record<string, unknown>) =>
      new SelectBuilder(state, selection),
    update: (table: unknown) => new MutationBuilder(state, table),
  };
  let transactionTail = Promise.resolve();
  getDbMock.mockResolvedValue({
    select: tx.select,
    transaction: (callback: (transaction: typeof tx) => unknown) => {
      const result = transactionTail.then(() => {
        if (state.failTransaction) throw new Error("transaction failed");
        return callback(tx);
      });
      transactionTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  });
}

const transferReference = "BIB-0123456789ABCDEF0123456789ABCDEF";
const customerAccessToken = "a".repeat(43);
const replacementReceipt = {
  bytes: Buffer.from("%PDF-test"),
  contentType: "application/pdf" as const,
  fileName: "replacement.pdf",
};

beforeEach(() => {
  getDbMock.mockReset();
  confirmOrderPaymentMock.mockReset();
  releaseCheckoutHoldMock.mockReset();
  deleteReceiptMock.mockReset().mockResolvedValue(undefined);
  uploadReceiptMock.mockReset();
  createReceiptUrlMock.mockReset();
});

describe("bank transfer checkout", () => {
  it("keeps transfer notification separate from payment confirmation and does not extend the hold", async () => {
    const state = makeState();
    const originalExpiry = state.order.paymentExpiresAt;
    installDatabase(state);

    await expect(
      notifyBankTransfer(transferReference, customerAccessToken),
    ).resolves.toEqual({ status: "customer_notified" });

    expect(state.payment.status).toBe("customer_notified");
    expect(state.payment.customerNotifiedAt).toBeInstanceOf(Date);
    expect(state.order.status).toBe("payment_pending");
    expect(state.order.paymentStatus).toBe("pending");
    expect(state.order.paymentExpiresAt).toEqual(originalExpiry);
    expect(confirmOrderPaymentMock).not.toHaveBeenCalled();
  });

  it("deletes the previous receipt after replacing it and retains the new reference", async () => {
    const state = makeState();
    state.payment.receiptStorageKey = "old-receipt-key";
    installDatabase(state);
    uploadReceiptMock.mockResolvedValue({
      key: "new-receipt-key",
      fileName: "replacement.pdf",
    });
    deleteReceiptMock.mockImplementation(async key => {
      if (key === "old-receipt-key") {
        expect(state.payment.receiptStorageKey).toBe("new-receipt-key");
      }
    });

    await expect(
      notifyBankTransfer(
        transferReference,
        customerAccessToken,
        replacementReceipt,
      ),
    ).resolves.toMatchObject({ status: "customer_notified" });

    expect(state.payment.receiptStorageKey).toBe("new-receipt-key");
    expect(deleteReceiptMock).toHaveBeenCalledTimes(1);
    expect(deleteReceiptMock).toHaveBeenCalledWith("old-receipt-key");
  });

  it("does not delete the receipt when the replacement uses the same storage key", async () => {
    const state = makeState();
    state.payment.receiptStorageKey = "same-receipt-key";
    installDatabase(state);
    uploadReceiptMock.mockResolvedValue({
      key: "same-receipt-key",
      fileName: "replacement.pdf",
    });

    await expect(
      notifyBankTransfer(
        transferReference,
        customerAccessToken,
        replacementReceipt,
      ),
    ).resolves.toMatchObject({ status: "customer_notified" });

    expect(state.payment.receiptStorageKey).toBe("same-receipt-key");
    expect(deleteReceiptMock).not.toHaveBeenCalled();
  });

  it("keeps the previous receipt and cleans up the new upload when the transaction fails", async () => {
    const state = makeState();
    state.payment.receiptStorageKey = "old-receipt-key";
    state.failTransaction = true;
    installDatabase(state);
    uploadReceiptMock.mockResolvedValue({
      key: "new-receipt-key",
      fileName: "replacement.pdf",
    });

    await expect(
      notifyBankTransfer(
        transferReference,
        customerAccessToken,
        replacementReceipt,
      ),
    ).rejects.toThrow("transaction failed");

    expect(state.payment.receiptStorageKey).toBe("old-receipt-key");
    expect(deleteReceiptMock).toHaveBeenCalledTimes(1);
    expect(deleteReceiptMock).toHaveBeenCalledWith("new-receipt-key");
  });

  it("does not fail successful submission when deleting the previous receipt fails", async () => {
    const state = makeState();
    state.payment.receiptStorageKey = "old-receipt-key";
    installDatabase(state);
    uploadReceiptMock.mockResolvedValue({
      key: "new-receipt-key",
      fileName: "replacement.pdf",
    });
    deleteReceiptMock.mockImplementation(async key => {
      if (key === "old-receipt-key") throw new Error("R2 unavailable");
    });
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await expect(
        notifyBankTransfer(
          transferReference,
          customerAccessToken,
          replacementReceipt,
        ),
      ).resolves.toMatchObject({ status: "customer_notified" });
      expect(state.payment.receiptStorageKey).toBe("new-receipt-key");
      expect(consoleError).toHaveBeenCalledWith(
        "[BankTransfer] Failed to delete replaced transfer receipt:",
        expect.any(Error),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not delete the existing receipt when submitting without a replacement", async () => {
    const state = makeState();
    state.payment.receiptStorageKey = "existing-receipt-key";
    installDatabase(state);

    await expect(
      notifyBankTransfer(transferReference, customerAccessToken),
    ).resolves.toMatchObject({ status: "customer_notified" });

    expect(state.payment.receiptStorageKey).toBe("existing-receipt-key");
    expect(deleteReceiptMock).not.toHaveBeenCalled();
  });

  it("requires the private customer access token to load transfer status", async () => {
    const state = makeState();
    installDatabase(state);

    await expect(
      getBankTransferStatus(transferReference, "invalid"),
    ).rejects.toThrow("Bank transfer access details are invalid.");
  });

  it("verifies the exact expected amount including logistics and funds once", async () => {
    const state = makeState();
    state.payment.status = "customer_notified";
    installDatabase(state);
    confirmOrderPaymentMock.mockImplementation(
      async (_tx, order, now, provider) => {
        Object.assign(order, {
          status: "funded",
          paymentStatus: "confirmed",
          paymentProvider: provider,
          fundedAt: now,
          paymentExpiresAt: null,
        });
      },
    );

    await expect(verifyBankTransferPayment(23, 9)).resolves.toMatchObject({
      status: "verified",
      alreadyVerified: false,
    });

    expect(confirmOrderPaymentMock).toHaveBeenCalledWith(
      expect.anything(),
      state.order,
      expect.any(Date),
      "bank_transfer",
    );
    expect(state.payment).toMatchObject({
      status: "verified",
      verifiedByAdminId: 9,
    });
    expect(state.payment.verifiedAt).toBeInstanceOf(Date);
    expect(state.order).toMatchObject({
      status: "funded",
      paymentStatus: "confirmed",
      paymentExpiresAt: null,
    });
    expect(state.order.stockReservedAt).toBeInstanceOf(Date);
    expect(state.releasedStock).toBe(0);

    await expect(
      getBankTransferStatus(transferReference, customerAccessToken),
    ).resolves.toMatchObject({
      status: "verified",
      orderRef: state.order.orderRef,
    });
  });

  it("is idempotent when two admins concurrently verify the same transfer", async () => {
    const state = makeState();
    state.payment.status = "customer_notified";
    installDatabase(state);
    confirmOrderPaymentMock.mockImplementation(
      async (_tx, order, now, provider) => {
        Object.assign(order, {
          status: "funded",
          paymentStatus: "confirmed",
          paymentProvider: provider,
          fundedAt: now,
          paymentExpiresAt: null,
        });
      },
    );

    const results = await Promise.all([
      verifyBankTransferPayment(23, 9),
      verifyBankTransferPayment(23, 10),
    ]);

    expect(results).toEqual([
      { status: "verified", alreadyVerified: false },
      { status: "verified", alreadyVerified: true },
    ]);
    expect(confirmOrderPaymentMock).toHaveBeenCalledTimes(1);
    expect(state.payment.verifiedByAdminId).toBe(9);
  });

  it("does not fund a transfer with a mismatched expected amount", async () => {
    const state = makeState();
    state.payment.status = "customer_notified";
    state.payment.expectedAmount = 10_000n;
    installDatabase(state);

    await expect(verifyBankTransferPayment(23, 9)).rejects.toThrow(
      "The expected bank transfer amount does not match the order.",
    );
    expect(state.order.status).toBe("payment_pending");
    expect(confirmOrderPaymentMock).not.toHaveBeenCalled();
  });

  it("does not fund a rejected transfer", async () => {
    const state = makeState();
    state.payment.status = "rejected";
    installDatabase(state);

    await expect(verifyBankTransferPayment(23, 9)).rejects.toThrow(
      "This bank transfer is not eligible for verification.",
    );
    expect(state.order.status).toBe("payment_pending");
    expect(confirmOrderPaymentMock).not.toHaveBeenCalled();
  });

  it("rejects incorrect transfers without releasing the active stock hold", async () => {
    const state = makeState();
    state.payment.status = "customer_notified";
    const expiry = state.order.paymentExpiresAt;
    installDatabase(state);

    await expect(
      rejectBankTransferPayment(23, 9, "No matching bank credit."),
    ).resolves.toEqual({ status: "rejected" });

    expect(state.payment).toMatchObject({
      status: "rejected",
      rejectedByAdminId: 9,
      rejectionReason: "No matching bank credit.",
    });
    expect(state.payment.rejectedAt).toBeInstanceOf(Date);
    expect(state.order.paymentStatus).toBe("pending");
    expect(state.order.status).toBe("payment_pending");
    expect(state.order.paymentExpiresAt).toEqual(expiry);
    expect(releaseCheckoutHoldMock).not.toHaveBeenCalled();
    expect(confirmOrderPaymentMock).not.toHaveBeenCalled();
  });

  it("expires and releases stock rather than funding a late verification", async () => {
    const state = makeState();
    state.payment.status = "customer_notified";
    state.payment.reservationExpiresAt = new Date(Date.now() - 1000);
    state.order.paymentExpiresAt = state.payment.reservationExpiresAt;
    installDatabase(state);
    releaseCheckoutHoldMock.mockImplementation(
      async (_tx, order, now) => {
        state.releasedStock += 1;
        order.status = "cancelled";
        order.stockReservedAt = null;
        order.paymentExpiresAt = null;
        state.payment.status = "expired";
        state.payment.expiredAt = now;
      },
    );

    await expect(verifyBankTransferPayment(23, 9)).resolves.toEqual({
      status: "expired",
      alreadyVerified: false,
    });

    expect(state.releasedStock).toBe(1);
    expect(state.payment.status).toBe("expired");
    expect(state.order.status).toBe("cancelled");
    expect(confirmOrderPaymentMock).not.toHaveBeenCalled();
  });

  it("blocks bank verification when the order belongs to Paystack", async () => {
    const state = makeState();
    state.order.paymentProvider = "paystack";
    state.payment.status = "customer_notified";
    installDatabase(state);

    await expect(verifyBankTransferPayment(23, 9)).rejects.toThrow(
      "This order cannot be verified as a bank transfer.",
    );
    expect(confirmOrderPaymentMock).not.toHaveBeenCalled();
  });
});
