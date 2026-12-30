import { getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

for (const value of Object.values(schema)) {
  if (!value || !(value as any)[Symbol.for("drizzle:Name")]) continue;

  const table = getTableConfig(value as any);

  for (const column of table.columns) {
    if (column.name === "updatedAt" && column.hasDefault) {
      console.log(`${table.name}.${column.name}`, {
        hasOnUpdateNow: (column as any).hasOnUpdateNow,
        onUpdateFn: typeof (column as any).onUpdateFn,
        properties: Object.keys(column),
      });
    }
  }
}
