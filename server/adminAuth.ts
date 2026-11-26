import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { parse as parseCookies } from "cookie";
import { hashPassword, verifyPassword } from "./portalAuth";
import {
  createAdminSession,
  deleteAdminSession,
  getAdminAccountBySessionToken,
} from "./adminDb";

export const ADMIN_COOKIE_NAME = "bib_admin_session";
export const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;

function adminCookieOptions(req: Request) {
  const forwardedProto = req.get("x-forwarded-proto")
    ?.split(",")[0]?.trim().toLowerCase();
  const isPublicHttps = forwardedProto === "https";

  return {
    httpOnly: true,
    path: "/",
    sameSite: isPublicHttps ? ("none" as const) : ("lax" as const),
    secure: isPublicHttps,
  };
}

export { hashPassword, verifyPassword };

export function newAdminSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function readAdminToken(req: Request) {
  const cookies = parseCookies(req.headers.cookie ?? "");
  return cookies[ADMIN_COOKIE_NAME];
}

export async function startAdminSession(
  req: Request,
  res: Response,
  accountId: number
) {
  const token = newAdminSessionToken();
  await createAdminSession(
    accountId,
    token,
    new Date(Date.now() + ADMIN_SESSION_MS)
  );
  res.cookie(ADMIN_COOKIE_NAME, token, {
    ...adminCookieOptions(req),
    maxAge: ADMIN_SESSION_MS,
  });
}

export async function getCurrentAdmin(req: Request) {
  const token = readAdminToken(req);
  return token ? getAdminAccountBySessionToken(token) : null;
}

export async function endAdminSession(req: Request, res: Response) {
  const token = readAdminToken(req);
  if (token) await deleteAdminSession(token);
  res.clearCookie(ADMIN_COOKIE_NAME, adminCookieOptions(req));
}