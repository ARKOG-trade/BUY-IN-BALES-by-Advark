
import { describe, expect, it } from "vitest";
import type { TrpcContext } from "./context";
import { appRouter } from "../routers";

function makeContext(
  role: "retailer" | "supplier",
  approvalStatus: "pending" | "approved",
): TrpcContext {
  return {
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
    adminAccount: null,
    portalAccount: {
      id: 999,
      role,
      approvalStatus,
    } as NonNullable<TrpcContext["portalAccount"]>,
  };
}

describe("retailer approval middleware", () => {
  it("blocks pending retailers from retailer procedures", async () => {
    const caller = appRouter.createCaller(makeContext("retailer", "pending"));

    await expect(caller.retailer.snapshot()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Your retailer account is awaiting approval.",
    });
  });

  it("continues to reject non-retailer accounts", async () => {
    const caller = appRouter.createCaller(makeContext("supplier", "approved"));

    await expect(caller.retailer.snapshot()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "This feature is for retailer accounts.",
    });
  });
});
