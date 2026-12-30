import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import * as email from "./email";
import * as portalDb from "./portalDb";
import { appRouter } from "./routers";

const originalAppUrl = process.env.APP_URL;
const originalNodeEnv = process.env.NODE_ENV;

const context = {
  req: {} as TrpcContext["req"],
  res: {} as TrpcContext["res"],
  portalAccount: null,
  adminAccount: null,
} satisfies TrpcContext;

const genericResponse = {
  success: true,
  message:
    "If an eligible account exists, password recovery instructions will be sent to its registered email address.",
};

const testAccount = {
  id: 17,
  email: "customer@example.test",
  passwordHash: "not-used-by-this-procedure",
  fullName: "Test Customer",
  businessName: "Test Business",
  phone: null,
  location: "Test location",
  role: "retailer" as const,
  approvalStatus: "approved" as const,
  performanceSharing: "private" as const,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
} satisfies NonNullable<
  Awaited<ReturnType<typeof portalDb.getPortalAccountByEmail>>
>;

const caller = () => appRouter.createCaller(context);
const requestReset = () =>
  caller().account.requestPasswordReset({ email: testAccount.email });

beforeEach(() => {
  process.env.APP_URL = "https://shop.example.test";
  process.env.NODE_ENV = "test";

  vi.spyOn(portalDb, "getPortalAccountByEmail").mockResolvedValue(testAccount);
  vi.spyOn(portalDb, "createPortalPasswordReset").mockResolvedValue(true);
  vi.spyOn(portalDb, "invalidatePortalPasswordReset").mockResolvedValue();
  vi.spyOn(email, "sendPortalPasswordResetEmail").mockResolvedValue();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  if (originalAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = originalAppUrl;

  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;

  vi.restoreAllMocks();
});

describe("account.requestPasswordReset URL configuration", () => {
  it("keeps the generic response when APP_URL is missing", async () => {
    delete process.env.APP_URL;

    await expect(requestReset()).resolves.toEqual(genericResponse);

    expect(email.sendPortalPasswordResetEmail).not.toHaveBeenCalled();
    expect(portalDb.invalidatePortalPasswordReset).toHaveBeenCalledOnce();
  });

  it("keeps the generic response when APP_URL is malformed", async () => {
    process.env.APP_URL = "not a valid URL";

    await expect(requestReset()).resolves.toEqual(genericResponse);

    expect(email.sendPortalPasswordResetEmail).not.toHaveBeenCalled();
    expect(portalDb.invalidatePortalPasswordReset).toHaveBeenCalledOnce();
  });

  it("rejects HTTP APP_URL in production without exposing the configuration error", async () => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "http://shop.example.test";

    await expect(requestReset()).resolves.toEqual(genericResponse);

    expect(email.sendPortalPasswordResetEmail).not.toHaveBeenCalled();
    expect(portalDb.invalidatePortalPasswordReset).toHaveBeenCalledOnce();
  });

  it("accepts HTTPS APP_URL in production", async () => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "https://shop.example.test";

    await expect(requestReset()).resolves.toEqual(genericResponse);

    expect(email.sendPortalPasswordResetEmail).toHaveBeenCalledOnce();
    expect(portalDb.invalidatePortalPasswordReset).not.toHaveBeenCalled();
  });

  it.each([
    "https://user@shop.example.test",
    "https://user:password@shop.example.test",
  ])("rejects APP_URL with embedded credentials: %s", async appUrl => {
    process.env.APP_URL = appUrl;

    await expect(requestReset()).resolves.toEqual(genericResponse);

    expect(email.sendPortalPasswordResetEmail).not.toHaveBeenCalled();
    expect(portalDb.invalidatePortalPasswordReset).toHaveBeenCalledOnce();
  });

  it("sends a reset URL with the correct path and URL-encoded token", async () => {
    process.env.APP_URL = "https://shop.example.test/base/path";

    await expect(requestReset()).resolves.toEqual(genericResponse);

    const [, sentUrl] = vi.mocked(email.sendPortalPasswordResetEmail).mock
      .calls[0]!;
    const [, storedToken] = vi.mocked(portalDb.createPortalPasswordReset).mock
      .calls[0]!;
    const resetUrl = new URL(sentUrl);
    const token = resetUrl.searchParams.get("token");

    expect(resetUrl.origin).toBe("https://shop.example.test");
    expect(resetUrl.pathname).toBe("/reset-password");
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token).toBe(storedToken);
    expect(resetUrl.search).toBe(`?token=${encodeURIComponent(token!)}`);
    expect(portalDb.invalidatePortalPasswordReset).not.toHaveBeenCalled();
  });
});
