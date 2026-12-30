import { sql } from "drizzle-orm";
import type { Express } from "express";
import { getDb } from "../db";

export function registerHealthRoutes(app: Express) {
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  app.get("/api/ready", async (_req, res) => {
    if (!process.env.DATABASE_URL) {
      console.warn("[Readiness] DATABASE_URL is not configured.");
      return res.status(503).json({ status: "error" });
    }

    try {
      const db = await getDb();
      if (!db) {
        console.error("[Readiness] Database is unavailable.");
        return res.status(503).json({ status: "error" });
      }

      await db.execute(sql`SELECT 1`);
      return res.status(200).json({ status: "ready" });
    } catch {
      console.error("[Readiness] Database readiness query failed.");
      return res.status(503).json({ status: "error" });
    }
  });
}
