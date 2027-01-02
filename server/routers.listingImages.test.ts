import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import * as portalDb from "./portalDb";
import * as r2Storage from "./r2Storage";
import { appRouter } from "./routers";

const supplierContext = {
  req: {} as TrpcContext["req"],
  res: {} as TrpcContext["res"],
  portalAccount: { id: 42, role: "supplier", approvalStatus: "approved" } as NonNullable<
    TrpcContext["portalAccount"]
  >,
  adminAccount: null,
} satisfies TrpcContext;

const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
const dataUrl = (mime: string, bytes: Buffer) =>
  `data:${mime};base64,${bytes.toString("base64")}`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("supplier.uploadListingPhoto", () => {
  it("requires listing ownership association and returns gallery data", async () => {
    const stored = {
      key: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
      url: "/marketplace-images/marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
    };
    vi.spyOn(r2Storage, "uploadMarketplaceImage").mockResolvedValue(stored);
    const associate = vi
      .spyOn(portalDb, "associateListingImage")
      .mockResolvedValue({
        displayOrder: 1,
        images: ["/marketplace-images/cover.jpg", stored.url],
        imageUrl: "/marketplace-images/cover.jpg",
      });

    const caller = appRouter.createCaller(supplierContext);
    await expect(
      caller.supplier.uploadListingPhoto({
        listingId: 7,
        imageDataUrl: dataUrl("image/jpeg", validJpeg),
      }),
    ).resolves.toEqual({
      displayOrder: 1,
      images: ["/marketplace-images/cover.jpg", stored.url],
      imageUrl: "/marketplace-images/cover.jpg",
    });
    expect(associate).toHaveBeenCalledWith(7, 42, stored.key);
  });

  it.each([
    ["unsupported MIME type", "data:image/gif;base64,R0lGODlh"],
    ["mismatched magic bytes", dataUrl("image/png", validJpeg)],
    ["noncanonical base64 padding", "data:image/jpeg;base64,Zh=="],
  ])("rejects %s before uploading", async (_label, imageDataUrl) => {
    const upload = vi.spyOn(r2Storage, "uploadMarketplaceImage");
    const caller = appRouter.createCaller(supplierContext);

    await expect(
      caller.supplier.uploadListingPhoto({
        listingId: 7,
        imageDataUrl,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects decoded images larger than 4 MiB", async () => {
    const upload = vi.spyOn(r2Storage, "uploadMarketplaceImage");
    const caller = appRouter.createCaller(supplierContext);
    const oversizedImage = Buffer.alloc(4 * 1024 * 1024 + 1);

    await expect(
      caller.supplier.uploadListingPhoto({
        listingId: 7,
        imageDataUrl: dataUrl("image/jpeg", oversizedImage),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(upload).not.toHaveBeenCalled();
  });

  it("deletes the uploaded object if database association fails", async () => {
    const stored = {
      key: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
      url: "/marketplace-images/marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
    };
    vi.spyOn(r2Storage, "uploadMarketplaceImage").mockResolvedValue(stored);
    const remove = vi
      .spyOn(r2Storage, "deleteMarketplaceImage")
      .mockResolvedValue();
    vi.spyOn(portalDb, "associateListingImage").mockRejectedValue(
      new Error("Listing not found or does not belong to this supplier."),
    );
    const caller = appRouter.createCaller(supplierContext);

    await expect(
      caller.supplier.uploadListingPhoto({
        listingId: 7,
        imageDataUrl: dataUrl("image/jpeg", validJpeg),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(remove).toHaveBeenCalledWith(42, stored.key);
  });

  it("cleans up an upload rejected by the five-photo limit", async () => {
    const stored = {
      key: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
      url: "/marketplace-images/marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
    };
    vi.spyOn(r2Storage, "uploadMarketplaceImage").mockResolvedValue(stored);
    const remove = vi
      .spyOn(r2Storage, "deleteMarketplaceImage")
      .mockResolvedValue();
    vi.spyOn(portalDb, "associateListingImage").mockRejectedValue(
      new Error("A listing can have no more than five images."),
    );
    const caller = appRouter.createCaller(supplierContext);

    await expect(
      caller.supplier.uploadListingPhoto({
        listingId: 7,
        imageDataUrl: dataUrl("image/jpeg", validJpeg),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(remove).toHaveBeenCalledWith(42, stored.key);
  });
});
