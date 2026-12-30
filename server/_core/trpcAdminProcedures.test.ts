import { describe, expect, it } from "vitest";
import type { TrpcContext } from "./context";
import {
  adminPasswordChangeProcedure,
  adminProcedure,
  router,
  superAdminProcedure,
} from "./trpc";

type AdminAccount = NonNullable<TrpcContext["adminAccount"]>;

function makeAdmin(
  role: "admin" | "super_admin" = "admin",
  mustChangePassword: 0 | 1 = 0,
): AdminAccount {
  return {
    id: 1,
    email: "admin@example.test",
    fullName: "Test Admin",
    role,
    isActive: 1,
    mustChangePassword,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function makeContext(adminAccount: AdminAccount | null): TrpcContext {
  return {
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
    portalAccount: null,
    adminAccount,
  };
}

const protectedTestRouter = router({
  admin: adminProcedure.query(() => "allowed"),
  adminPasswordChange: adminPasswordChangeProcedure.query(() => "allowed"),
  superAdmin: superAdminProcedure.query(() => "allowed"),
});

describe("admin tRPC procedures", () => {
  it("rejects adminProcedure when there is no admin account", async () => {
    const caller = protectedTestRouter.createCaller(makeContext(null));

    await expect(caller.admin()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("rejects temporary-password admins from adminProcedure", async () => {
    const caller = protectedTestRouter.createCaller(
      makeContext(makeAdmin("admin", 1)),
    );

    await expect(caller.admin()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "You must change your temporary password before continuing.",
    });
  });

  it("allows an admin with a changed password through adminProcedure", async () => {
    const caller = protectedTestRouter.createCaller(
      makeContext(makeAdmin("admin", 0)),
    );

    await expect(caller.admin()).resolves.toBe("allowed");
  });

  it("allows a Super Admin with a changed password through adminProcedure", async () => {
    const caller = protectedTestRouter.createCaller(
      makeContext(makeAdmin("super_admin", 0)),
    );

    await expect(caller.admin()).resolves.toBe("allowed");
  });

  it("allows an authenticated temporary-password admin through adminPasswordChangeProcedure", async () => {
    const caller = protectedTestRouter.createCaller(
      makeContext(makeAdmin("admin", 1)),
    );

    await expect(caller.adminPasswordChange()).resolves.toBe("allowed");
  });

  it("rejects adminPasswordChangeProcedure when there is no admin account", async () => {
    const caller = protectedTestRouter.createCaller(makeContext(null));

    await expect(caller.adminPasswordChange()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("rejects an ordinary admin from superAdminProcedure", async () => {
    const caller = protectedTestRouter.createCaller(
      makeContext(makeAdmin("admin", 0)),
    );

    await expect(caller.superAdmin()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("allows a Super Admin through superAdminProcedure", async () => {
    const caller = protectedTestRouter.createCaller(
      makeContext(makeAdmin("super_admin", 0)),
    );

    await expect(caller.superAdmin()).resolves.toBe("allowed");
  });
});
