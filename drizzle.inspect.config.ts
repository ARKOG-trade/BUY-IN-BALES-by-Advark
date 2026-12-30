
import { defineConfig } from "drizzle-kit";
import dotenv from "dotenv";

dotenv.config({ path: ".env.test", override: true });

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required in .env.test to run migrations");
}

const databaseUrl = new URL(connectionString);

if (databaseUrl.pathname !== "/test") {
  throw new Error(
    `Migration blocked: expected the test database, received "${databaseUrl.pathname.slice(1)}"`,
  );
}

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./tmp-db-inspection",
  dialect: "mysql",
  dbCredentials: {
    host: databaseUrl.hostname,
    port: Number(databaseUrl.port || 3306),
    user: decodeURIComponent(databaseUrl.username),
    password: decodeURIComponent(databaseUrl.password),
    database: "test",
    ssl: {
      minVersion: "TLSv1.2",
    },
  },
});

