import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  adminAccounts,
  adminSessions,
  type AdminAccount,
} from "../drizzle/schema";
import { getDb } from "./db";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new Error("The administrator database is not available.");
  return db;
}

export type PublicAdminAccount = Omit<AdminAccount, "passwordHash">;

export function toPublicAdminAccount(account: AdminAccount): PublicAdminAccount {
  const { passwordHash: _passwordHash, ...safe } = account;
  return safe;
}

export async function getAdminAccountByEmail(email: string) {
  const db = await dbOrThrow();
  return (
    (await db.select().from(adminAccounts)
      .where(eq(adminAccounts.email, email)).limit(1))[0] ?? null
  );
}

export async function getAdminAccountById(id: number) {
  const db = await dbOrThrow();
  return (
    (await db.select().from(adminAccounts)
      .where(eq(adminAccounts.id, id)).limit(1))[0] ?? null
  );
}

export async function createAdminAccount(input: {
  email: string;
  passwordHash: string;
  fullName: string;
  role: "admin" | "super_admin";
}) {
  const db = await dbOrThrow();
  await db.insert(adminAccounts).values({ ...input, isActive: 1 });
  const account = await getAdminAccountByEmail(input.email);
  if (!account) throw new Error("Could not load the new administrator account.");
  return account;
}

export function hashAdminSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function createAdminSession(
  accountId: number,
  token: string,
  expiresAt: Date
) {
  const db = await dbOrThrow();
  await db.insert(adminSessions).values({
    accountId,
    tokenHash: hashAdminSessionToken(token),
    expiresAt,
  });
}

export async function getAdminAccountBySessionToken(token: string): Promise<PublicAdminAccount | null> {
  const db = await dbOrThrow();
  const session = (
    await db.select().from(adminSessions)
      .where(eq(adminSessions.tokenHash, hashAdminSessionToken(token)))
      .limit(1)
  )[0];

  if (!session || session.expiresAt.getTime() <= Date.now()) return null;

  const account = await getAdminAccountById(session.accountId);
  if (!account || account.isActive !== 1) return null;

  return toPublicAdminAccount(account);
}

export async function deleteAdminSession(token: string) {
  const db = await dbOrThrow();
  await db.delete(adminSessions)
    .where(eq(adminSessions.tokenHash, hashAdminSessionToken(token)));
}