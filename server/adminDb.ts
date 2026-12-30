import { and, eq, asc } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  adminAccounts,
  adminSessions,
  type AdminAccount,
} from "../drizzle/schema";
import { getDb } from "./db";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) {
    throw new Error("The administrator database is not available.");
  }
  return db;
}

export type PublicAdminAccount = Omit<AdminAccount, "passwordHash">;

export function toPublicAdminAccount(
  account: AdminAccount,
): PublicAdminAccount {
  const { passwordHash: _passwordHash, ...safe } = account;
  return safe;
}

export async function getAdminAccountByEmail(email: string) {
  const db = await dbOrThrow();

  return (
    (await db
      .select()
      .from(adminAccounts)
      .where(eq(adminAccounts.email, email))
      .limit(1))[0] ?? null
  );
}

export async function getAdminAccountById(id: number) {
  const db = await dbOrThrow();

  return (
    (await db
      .select()
      .from(adminAccounts)
      .where(eq(adminAccounts.id, id))
      .limit(1))[0] ?? null
  );
}

export async function listAdminAccounts(): Promise<PublicAdminAccount[]> {
  const db = await dbOrThrow();

  const accounts = await db
    .select()
    .from(adminAccounts)
    .orderBy(asc(adminAccounts.createdAt));

  return accounts.map(toPublicAdminAccount);
}

export async function createAdminAccount(input: {
  email: string;
  passwordHash: string;
  fullName: string;
  role: "admin" | "super_admin";
  mustChangePassword?: number;
}) {
  const db = await dbOrThrow();

  await db.insert(adminAccounts).values({
    ...input,
    isActive: 1,
    mustChangePassword: input.mustChangePassword ?? 0,
  });

  const account = await getAdminAccountByEmail(input.email);

  if (!account) {
    throw new Error("Could not load the new administrator account.");
  }

  return account;
}


export async function updateAdminPassword(
  accountId: number,
  passwordHash: string,
) {
  const db = await dbOrThrow();

  await db.transaction(async tx => {
    await tx
      .update(adminAccounts)
      .set({
        passwordHash,
        mustChangePassword: 0,
      })
      .where(eq(adminAccounts.id, accountId));

    await tx
      .delete(adminSessions)
      .where(eq(adminSessions.accountId, accountId));
  });
}


export async function updateAdminRole(
  accountId: number,
  role: "admin" | "super_admin",
): Promise<"updated" | "not_found" | "last_active_super_admin"> {
  const db = await dbOrThrow();

  return db.transaction(async tx => {
    const lock = await tx
      .select({ id: adminAccounts.id })
      .from(adminAccounts)
      .where(eq(adminAccounts.id, 1))
      .for("update");

    if (lock.length === 0) {
      throw new Error("The administrator lock account (ID 1) is missing.");
    }

    const target = (
      await tx
        .select()
        .from(adminAccounts)
        .where(eq(adminAccounts.id, accountId))
        .for("update")
        .limit(1)
    )[0];

    if (!target) {
      return "not_found";
    }

    if (
      target.role === "super_admin" &&
      target.isActive === 1 &&
      role !== "super_admin"
    ) {
      const activeSuperAdmins = await tx
        .select({ id: adminAccounts.id })
        .from(adminAccounts)
        .where(
          and(
            eq(adminAccounts.role, "super_admin"),
            eq(adminAccounts.isActive, 1),
          ),
        )
        .for("update");

      if (activeSuperAdmins.length <= 1) {
        return "last_active_super_admin";
      }
    }

    await tx
      .update(adminAccounts)
      .set({ role })
      .where(eq(adminAccounts.id, accountId));

    return "updated";
  });
}

export async function deleteAdminSessionsForAccount(accountId: number) {
  const db = await dbOrThrow();

  await db
    .delete(adminSessions)
    .where(eq(adminSessions.accountId, accountId));
}

export async function setAdminAccountActive(
  accountId: number,
  isActive: boolean,
): Promise<"updated" | "not_found" | "last_active_super_admin"> {
  const db = await dbOrThrow();

  return db.transaction(async tx => {
    const lock = await tx
      .select({ id: adminAccounts.id })
      .from(adminAccounts)
      .where(eq(adminAccounts.id, 1))
      .for("update");

    if (lock.length === 0) {
      throw new Error("The administrator lock account (ID 1) is missing.");
    }

    const target = (
      await tx
        .select()
        .from(adminAccounts)
        .where(eq(adminAccounts.id, accountId))
        .for("update")
        .limit(1)
    )[0];

    if (!target) {
      return "not_found";
    }

    if (
      target.role === "super_admin" &&
      target.isActive === 1 &&
      !isActive
    ) {
      const activeSuperAdmins = await tx
        .select({ id: adminAccounts.id })
        .from(adminAccounts)
        .where(
          and(
            eq(adminAccounts.role, "super_admin"),
            eq(adminAccounts.isActive, 1),
          ),
        )
        .for("update");

      if (activeSuperAdmins.length <= 1) {
        return "last_active_super_admin";
      }
    }

    await tx
      .update(adminAccounts)
      .set({ isActive: isActive ? 1 : 0 })
      .where(eq(adminAccounts.id, accountId));

    if (!isActive) {
      await tx
        .delete(adminSessions)
        .where(eq(adminSessions.accountId, accountId));
    }

    return "updated";
  });
}


export function hashAdminSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function createAdminSession(
  accountId: number,
  token: string,
  expiresAt: Date,
) {
  const db = await dbOrThrow();

  await db.insert(adminSessions).values({
    accountId,
    tokenHash: hashAdminSessionToken(token),
    expiresAt,
  });
}

export async function getAdminAccountBySessionToken(
  token: string,
): Promise<PublicAdminAccount | null> {
  const db = await dbOrThrow();

  const session = (
    await db
      .select()
      .from(adminSessions)
      .where(eq(adminSessions.tokenHash, hashAdminSessionToken(token)))
      .limit(1)
  )[0];

  if (!session || session.expiresAt.getTime() <= Date.now()) {
    return null;
  }

  const account = await getAdminAccountById(session.accountId);

  if (!account || account.isActive !== 1) {
    return null;
  }

  return toPublicAdminAccount(account);
}

export async function deleteAdminSession(token: string) {
  const db = await dbOrThrow();

  await db
    .delete(adminSessions)
    .where(eq(adminSessions.tokenHash, hashAdminSessionToken(token)));
}
