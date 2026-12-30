import dotenv from "dotenv";
dotenv.config({ path: ".env.test", override: true });
import { getDb } from "../server/db";
import { sql } from "drizzle-orm";

async function inspect() {
  const db = await getDb();

  if (!db) {
    throw new Error("DATABASE_URL is unavailable.");
  }

  const [tables] = await db.execute(sql`
    SELECT TABLE_NAME
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
    ORDER BY TABLE_NAME
  `);

  console.log("\n=== RELEVANT DATABASE TABLES ===");
  console.log(tables);

  const [columns] = await db.execute(sql`
    SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND (
        (TABLE_NAME = "admin_accounts"
          AND COLUMN_NAME = "mustChangePassword")
        OR TABLE_NAME = "portal_password_resets"
      )
    ORDER BY TABLE_NAME, ORDINAL_POSITION
  `);

  console.log("\n=== REQUIRED COLUMNS ===");
  console.log(columns);

  const [history] = await db.execute(sql`
    SELECT COUNT(*) AS migration_records
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = "__drizzle_migrations"
  `);

  console.log("\n=== DRIZZLE MIGRATION HISTORY TABLE ===");
  console.log(history);

  if (Number(history[0].migration_records) > 0) {
    const [records] = await db.execute(sql`
      SELECT id, hash, created_at
      FROM __drizzle_migrations
      ORDER BY created_at
    `);

    console.log("\n=== APPLIED MIGRATIONS ===");
    console.log(records);
  }
}

inspect().catch((error) => {
  console.error("Inspection failed:", error.message);
  process.exitCode = 1;
});

