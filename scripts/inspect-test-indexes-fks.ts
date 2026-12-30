import dotenv from "dotenv";

dotenv.config({ path: ".env.test", override: true });

async function main() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl || new URL(databaseUrl).pathname !== "/test") {
    throw new Error("SAFETY STOP: This inspection must use the /test database.");
  }

  const { getDb } = await import("../server/db");
  const { sql } = await import("drizzle-orm");
  const db = await getDb();

  if (!db) throw new Error("Could not connect to test database.");

  try {
    const [indexes] = await db.execute(sql`
      SELECT
        TABLE_NAME,
        INDEX_NAME,
        NON_UNIQUE,
        SEQ_IN_INDEX,
        COLUMN_NAME
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME <> '__drizzle_migrations'
      ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
    `);

    const [foreignKeys] = await db.execute(sql`
      SELECT
        k.TABLE_NAME,
        k.CONSTRAINT_NAME,
        k.COLUMN_NAME,
        k.REFERENCED_TABLE_NAME,
        k.REFERENCED_COLUMN_NAME,
        k.ORDINAL_POSITION,
        r.UPDATE_RULE,
        r.DELETE_RULE
      FROM information_schema.KEY_COLUMN_USAGE k
      LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
        ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
        AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
        AND r.TABLE_NAME = k.TABLE_NAME
      WHERE k.TABLE_SCHEMA = DATABASE()
        AND k.REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION
    `);

    console.log("\n=== ACTUAL TEST DATABASE INDEXES ===");
    console.log(JSON.stringify(indexes, null, 2));

    console.log("\n=== ACTUAL TEST DATABASE FOREIGN KEYS ===");
    console.log(JSON.stringify(foreignKeys, null, 2));
  } finally {
    await db.$client.end();
  }
}

main().catch((error) => {
  console.error("Inspection failed:", error.message);
  process.exitCode = 1;
});
