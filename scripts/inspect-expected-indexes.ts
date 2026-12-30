import { getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

for (const value of Object.values(schema)) {
  if (!value || !(value as any)[Symbol.for("drizzle:Name")]) continue;

  const table = getTableConfig(value as any);

  console.log(`\nTABLE: ${table.name}`);

  console.log("KEY COLUMNS:", table.columns
    .filter((column: any) => column.primary || column.isPrimaryKey || column.isUnique)
    .map((column: any) => ({
      name: column.name,
      primaryKey: column.primary ?? column.isPrimaryKey ?? false,
      unique: column.isUnique ?? false,
    })));

  console.log("INDEXES:", table.indexes.map((index: any) => {
    const config = index.config;

    return {
      name: config.name,
      unique: config.unique,
      columns: config.columns.map((column: any) => ({
        name: column.name,
        order: column.indexConfig?.order ?? "asc",
      })),
    };
  }));
}
