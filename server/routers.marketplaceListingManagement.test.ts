import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import * as portalDb from "./portalDb";
import { appRouter } from "./routers";

function adminContext(role: "admin" | "super_admin"): TrpcContext {
  return {
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
    portalAccount: null,
    adminAccount: {
      id: 11,
      email: "admin@example.test",
      fullName: "Test Admin",
      role,
      isActive: 1,
      mustChangePassword: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  };
}

function supplierContext(): TrpcContext {
  return {
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
    portalAccount: {
      id: 22,
      role: "supplier",
      approvalStatus: "approved",
    } as NonNullable<TrpcContext["portalAccount"]>,
    adminAccount: null,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("Super Admin marketplace listing procedures", () => {
  it("allows Super Admin search and delegates the search term", async () => {
    const search = vi
      .spyOn(portalDb, "searchAdminMarketplaceListings")
      .mockResolvedValue([]);
    const caller = appRouter.createCaller(adminContext("super_admin"));

    await expect(
      caller.admin.marketplaceListingSearch({ search: "bales" }),
    ).resolves.toEqual([]);
    expect(search).toHaveBeenCalledWith("bales");
  });

  it("rejects an ordinary admin from searching or deleting listings", async () => {
    const search = vi.spyOn(portalDb, "searchAdminMarketplaceListings");
    const remove = vi.spyOn(portalDb, "softDeleteMarketplaceListing");
    const caller = appRouter.createCaller(adminContext("admin"));

    await expect(
      caller.admin.marketplaceListingSearch({ search: "bales" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.admin.deleteMarketplaceListing({ listingId: 8 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(search).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("rejects supplier accounts from marketplace management", async () => {
    const search = vi.spyOn(portalDb, "searchAdminMarketplaceListings");
    const remove = vi.spyOn(portalDb, "softDeleteMarketplaceListing");
    const caller = appRouter.createCaller(supplierContext());

    await expect(
      caller.admin.marketplaceListingSearch({ search: "bales" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      caller.admin.deleteMarketplaceListing({ listingId: 8 }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(search).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("allows Super Admin deletion and delegates the listing ID", async () => {
    const remove = vi
      .spyOn(portalDb, "softDeleteMarketplaceListing")
      .mockResolvedValue({ success: true });
    const caller = appRouter.createCaller(adminContext("super_admin"));

    await expect(
      caller.admin.deleteMarketplaceListing({ listingId: 8 }),
    ).resolves.toEqual({ success: true });
    expect(remove).toHaveBeenCalledWith(8);
  });
});
