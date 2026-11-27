
import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { PublicPortalAccount } from "../portalDb";
import type { PublicAdminAccount } from "../adminDb";
import { getPortalAccountBySessionToken } from "../portalDb";
import { getCurrentAdmin } from "../adminAuth";
import { readPortalToken } from "../portalAuth";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  portalAccount: PublicPortalAccount | null;
  adminAccount: PublicAdminAccount | null;
};

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let portalAccount: PublicPortalAccount | null = null;
  let adminAccount: PublicAdminAccount | null = null;

  try {
    const token = readPortalToken(opts.req);
    if (token) portalAccount = await getPortalAccountBySessionToken(token);
  } catch (error) {
    console.error(
      "[Portal auth] Session lookup failed",
      error instanceof Error ? error.message : "unknown error"
    );
  }

  try {
    adminAccount = await getCurrentAdmin(opts.req);
  } catch (error) {
    console.error(
      "[Admin auth] Session lookup failed",
      error instanceof Error ? error.message : "unknown error"
    );
  }

  return { req: opts.req, res: opts.res, portalAccount, adminAccount };
}
