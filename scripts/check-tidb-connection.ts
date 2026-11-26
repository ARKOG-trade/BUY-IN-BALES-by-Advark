import "dotenv/config";
import { getDb } from "../server/db";

async function main() {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_URL is missing");

  const pool = (db.$client as any).promise();
  try {
    const [rows] = await pool.query(
      "SELECT DATABASE() AS databaseName, 1 AS connected"
    );
    console.log("Database connection successful:", rows);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(
    "Connection check failed:",
    error?.code ?? "unknown",
    error?.message ?? "Unknown error"
  );
  process.exitCode = 1;
});

