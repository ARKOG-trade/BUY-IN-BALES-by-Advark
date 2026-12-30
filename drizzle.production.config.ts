import { defineConfig } from "drizzle-kit";

export function validateProductionDatabaseUrl(
  connectionString: string | undefined,
): URL {
  if (!connectionString) {
    throw new Error(
      "BIB_PRODUCTION_DATABASE_URL is required to load the production migration configuration.",
    );
  }

  let databaseUrl: URL;
  try {
    databaseUrl = new URL(connectionString);
  } catch {
    throw new Error(
      "BIB_PRODUCTION_DATABASE_URL must be a valid MySQL connection URL.",
    );
  }

  if (
  databaseUrl.protocol !== "mysql:" ||
  databaseUrl.hostname !== "gateway01.eu-central-1.prod.aws.tidbcloud.com" ||
  databaseUrl.pathname !== "/buy_in_bales_prod"
) {
    throw new Error(
      "Production migration configuration permits only the buy_in_bales_prod database.",
    );
  }

  return databaseUrl;
}

const databaseUrl = validateProductionDatabaseUrl(
  process.env.BIB_PRODUCTION_DATABASE_URL,
);

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./drizzle",
  dialect: "mysql",
  dbCredentials: {
    host: databaseUrl.hostname,
    port: Number(databaseUrl.port || 3306),
    user: decodeURIComponent(databaseUrl.username),
    password: decodeURIComponent(databaseUrl.password),
    database: "buy_in_bales_prod",
    ssl: {
      minVersion: "TLSv1.2",
    },
  },
});
