import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import * as portalDb from "./portalDb";

const context = {
  req: {} as TrpcContext["req"],
  res: {} as TrpcContext["res"],
  user: null,
  portalAccount: null,
  adminAccount: null,
} satisfies TrpcContext;

const orderInput = {
  buyerName: "Buyer Name",
  buyerEmail: "buyer@example.test",
  buyerPhone: "123456789",
  deliveryLocation: "Lagos",
  mode: "direct" as const,
  items: [{ listingId: 1, quantity: 1 }],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("marketplace.placeOrder errors", () => {
  it.each([
    "The order must contain at least one item.",
    "One or more listings are unavailable.",
    "Retailer-partner orders require NGN listings.",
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
});
