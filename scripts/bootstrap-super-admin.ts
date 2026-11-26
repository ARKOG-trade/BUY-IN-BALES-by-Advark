
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import type { Pool as CallbackPool } from "mysql2";
import { getDb } from "../server/db";
import { adminAccounts } from "../drizzle/schema";
import {
  createAdminAccount,
  getAdminAccountByEmail,
} from "../server/adminDb";
import { hashPassword } from "../server/portalAuth";

const LOCK_NAME = "buyinbales_super_admin_bootstrap_v1";

async function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin as NodeJS.ReadStream & {
    setRawMode?: (mode: boolean) => void;
  };

  if (!stdin.isTTY || !stdin.setRawMode) {
    throw new Error("Hidden password input requires an interactive terminal.");
  }

  return new Promise((resolve, reject) => {
    let value = "";

    process.stdout.write(prompt);
    stdin.setRawMode!(true);
    stdin.setEncoding("utf8");
    stdin.resume();

    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode!(false);
      process.stdout.write("\n");
    };

    const onData = (chunk: string | Buffer) => {
      for (const character of chunk.toString()) {
        if (character === "\u0003") {
          cleanup();
          reject(new Error("Setup cancelled."));
          return;
        }

        if (character === "\r" || character === "\n") {
          cleanup();
          resolve(value);
          return;
        }

        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
          continue;
        }

        if (character >= " ") value += character;
      }
    };

    stdin.on("data", onData);
  });
}

async function hasAnyAdminAccount(db: NonNullable<Awaited<ReturnType<typeof getDb>>>) {
  const existing = await db
    .select({ id: adminAccounts.id })
    .from(adminAccounts)
    .limit(1);

  return existing.length > 0;
}

async function main() {
  const db = await getDb();

  if (!db) {
    throw new Error("DATABASE_URL is missing or the database is unavailable.");
  }

  // Early check avoids prompting when setup has already been completed.
  if (await hasAnyAdminAccount(db)) {
    throw new Error(
      "An administrator account already exists. Bootstrap is one-time and cannot be repeated."
    );
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  let email: string;
  let fullName: string;

  try {
    email = (await rl.question("Super Admin email: ")).trim().toLowerCase();
    fullName = (await rl.question("Super Admin full name: ")).trim();
  } finally {
    rl.close();
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Please provide a valid email address.");
  }

  if (!fullName || fullName.length > 120) {
    throw new Error("Full name must contain between 1 and 120 characters.");
  }

  const password = await readHidden(
    "Create password (minimum 14 characters): "
  );

  if (password.length < 14) {
    throw new Error("Password must contain at least 14 characters.");
  }

  const confirmation = await readHidden("Confirm password: ");

  if (password !== confirmation) {
    throw new Error("The passwords do not match.");
  }

  const passwordHash = await hashPassword(password);

  // Acquire a dedicated connection: MySQL advisory locks belong to
  // the connection that acquired them.
  const callbackPool = db.$client as CallbackPool;
  const pool = callbackPool.promise();
  const connection = await pool.getConnection();

  let lockAcquired = false;

  try {
    const [lockRows] = await connection.query(
      "SELECT GET_LOCK(?, 10) AS acquired",
      [LOCK_NAME]
    );

    const lockRow = (
      lockRows as unknown as Array<{ acquired: number | null }>
    )[0];

    if (Number(lockRow?.acquired) !== 1) {
      throw new Error(
        "Could not acquire the Super Admin bootstrap lock. Please try again."
      );
    }

    lockAcquired = true;

    // Repeat the check while holding the lock to prevent concurrent bootstrap.
    if (await hasAnyAdminAccount(db)) {
      throw new Error(
        "An administrator account already exists. Bootstrap is one-time and cannot be repeated."
      );
    }

    if (await getAdminAccountByEmail(email)) {
      throw new Error(
        "An administrator account already uses this email address."
      );
    }

    await createAdminAccount({
      email,
      fullName,
      passwordHash,
      role: "super_admin",
    });

    console.log(`Super Admin account created for ${email}.`);
    console.log("Keep the credentials private.");
  } finally {
    if (lockAcquired) {
      try {
        await connection.query(
          "SELECT RELEASE_LOCK(?) AS released",
          [LOCK_NAME]
        );
      } catch (error) {
        console.error(
          "[Bootstrap] Could not explicitly release advisory lock:",
          error
        );
      }
    }

    connection.release();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : "Unknown setup error.";

  console.error(`Super Admin bootstrap failed: ${message}`);
  process.exitCode = 1;
});

