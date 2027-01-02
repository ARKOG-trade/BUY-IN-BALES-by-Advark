
import { describe, expect, it } from "vitest";
import type { TrpcContext } from "./context";
import { appRouter } from "../routers";
import { supplierProcedure } from "./portalProcedures";
import { router } from "./trpc";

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

const supplierTestRouter = router({
  protectedOperation: supplierProcedure.query(({ ctx }) => ctx.portalAccount.id),
});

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

describe("supplier approval middleware", () => {
  it("blocks pending suppliers from supplier procedures", async () => {
    const caller = supplierTestRouter.createCaller(
      makeContext("supplier", "pending"),
    );

    await expect(caller.protectedOperation()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Your supplier account is awaiting approval.",
    });
  });

  it("allows approved suppliers through supplier procedures", async () => {
    const caller = supplierTestRouter.createCaller(
      makeContext("supplier", "approved"),
    );

    await expect(caller.protectedOperation()).resolves.toBe(999);
  });

  it("rejects approved non-suppliers from supplier procedures", async () => {
    const caller = supplierTestRouter.createCaller(
      makeContext("retailer", "approved"),
    );

    await expect(caller.protectedOperation()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "This feature is for supplier accounts.",
    });
  });
});
