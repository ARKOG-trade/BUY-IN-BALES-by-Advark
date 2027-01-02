import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import * as portalDb from "./portalDb";
import * as portalAuth from "./portalAuth";

const context = {
  req: {} as TrpcContext["req"],
  res: {} as TrpcContext["res"],
  portalAccount: null,
  adminAccount: null,
} satisfies TrpcContext;

const orderInput = {
  buyerName: "Buyer Name",
  buyerEmail: "buyer@example.test",
  buyerPhone: "123456789",
  deliveryLocation: "Lagos",
  deliveryState: "Lagos",
  mode: "direct" as const,
  paymentProvider: "bank_transfer" as const,
  items: [{ listingId: 1, quantity: 1 }],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("marketplace.placeOrder errors", () => {
  it.each(["supplier", "retailer"] as const)(
    "registers new %s accounts pending approval",
    async role => {
      vi.spyOn(portalDb, "getPortalAccountByEmail").mockResolvedValueOnce(null);
      const createAccount = vi
        .spyOn(portalDb, "createPortalAccount")
        .mockResolvedValueOnce({
          id: 21,
          email: "applicant@example.test",
          passwordHash: "hashed-password",
          fullName: "Applicant Name",
          businessName: "Applicant Business",
          phone: "08000000000",
          location: "Lagos",
          role,
          approvalStatus: "pending",
          performanceSharing: "private",
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      vi.spyOn(portalAuth, "hashPassword").mockResolvedValueOnce(
        "hashed-password",
      );
      vi.spyOn(portalAuth, "startPortalSession").mockResolvedValueOnce();

      const caller = appRouter.createCaller(context);
      await caller.account.register({
        email: "applicant@example.test",
        password: "a-secure-test-password",
        fullName: "Applicant Name",
        businessName: "Applicant Business",
        phone: "08000000000",
        location: "Lagos",
        role,
        performanceSharing: false,
      });

      expect(createAccount).toHaveBeenCalledWith(
        expect.objectContaining({ role, approvalStatus: "pending" }),
      );
    },
  );

  it("requires explicit bank-transfer selection before it creates an order", async () => {
    const placeMarketOrderSpy = vi.spyOn(portalDb, "placeMarketOrder");
    const caller = appRouter.createCaller(context);
    const { paymentProvider: _paymentProvider, ...unselectedPayment } =
      orderInput;

    await expect(
      caller.marketplace.placeOrder(unselectedPayment),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(placeMarketOrderSpy).not.toHaveBeenCalled();
  });

  it("does not pass a browser-supplied delivery fee to order creation", async () => {
    const placeMarketOrderSpy = vi
      .spyOn(portalDb, "placeMarketOrder")
      .mockResolvedValueOnce({
        orderId: 1,
        orderRef: "BIB-TEST-ORDER",
        investmentAmount: "100.00",
        logisticsFee: "10000.00",
        payableAmount: "10100.00",
        profitAmount: "0.00",
        totalPayoutAmount: "0.00",
        paymentStatus: "pending",
      });
    const caller = appRouter.createCaller(context);
    const inputWithUntrustedFee = {
      ...orderInput,
      logisticsFee: "0.00",
    };

    await caller.marketplace.placeOrder(inputWithUntrustedFee);

    expect(placeMarketOrderSpy.mock.calls[0]?.[0]).not.toHaveProperty(
      "logisticsFee",
    );
  });

  it.each([
    "The order must contain at least one item.",
    "One or more listings are unavailable.",
    "Retailer-partner orders require NGN listings.",
    "The requested quantity exceeds the retailer's remaining approved offer.",
  ])("returns BAD_REQUEST for expected validation: %s", async message => {
    vi.spyOn(portalDb, "placeMarketOrder").mockRejectedValueOnce(
      new Error(message),
    );
    const caller = appRouter.createCaller(context);

    await expect(caller.marketplace.placeOrder(orderInput)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message,
    });
  });

  describe("admin bank-transfer permissions", () => {
    it("does not allow an ordinary admin to verify a bank transfer", async () => {
      const caller = appRouter.createCaller({
        ...context,
        adminAccount: {
          id: 8,
          email: "admin@example.test",
          fullName: "Regular Admin",
          role: "admin",
          isActive: 1,
          mustChangePassword: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await expect(
        caller.admin.verifyBankTransfer({ paymentId: 23 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("admin supplier approval permissions", () => {
    it("does not allow an ordinary admin to approve a supplier", async () => {
      const approveSupplier = vi.spyOn(portalDb, "approveSupplier");
      const caller = appRouter.createCaller({
        ...context,
        adminAccount: {
          id: 8,
          email: "admin@example.test",
          fullName: "Regular Admin",
          role: "admin",
          isActive: 1,
          mustChangePassword: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      await expect(
        caller.admin.approveSupplier({ accountId: 23, approved: true }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(approveSupplier).not.toHaveBeenCalled();
    });
  });

  it("preserves the stock-specific business message", async () => {
    const message = "Insufficient available stock for Premium bales.";
    vi.spyOn(portalDb, "placeMarketOrder").mockRejectedValueOnce(
      new Error(message),
    );
    const caller = appRouter.createCaller(context);

    await expect(caller.marketplace.placeOrder(orderInput)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message,
    });
  });

  it("returns a generic internal error for unexpected failures", async () => {
    vi.spyOn(portalDb, "placeMarketOrder").mockRejectedValueOnce(
      new Error("database credentials leaked"),
    );
    const caller = appRouter.createCaller(context);

    await expect(caller.marketplace.placeOrder(orderInput)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to place order right now.",
    });
  });

  describe("marketplace.eligibleRetailers", () => {
    it("passes cart listing quantities to the eligibility query", async () => {
      const items = [
        { listingId: 12, quantity: 2 },
        { listingId: 13, quantity: 1 },
      ];
      const result = [
        { id: 7, businessName: "Approved Retailer", location: "Lagos" },
      ];
      const eligibleRetailersSpy = vi
        .spyOn(portalDb, "eligibleRetailers")
        .mockResolvedValueOnce(result);
      const caller = appRouter.createCaller(context);

      await expect(
        caller.marketplace.eligibleRetailers({ items }),
      ).resolves.toEqual(result);
      expect(eligibleRetailersSpy).toHaveBeenCalledWith({ items });
    });
  });
});
