import { getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";
import { inspect } from "node:util";

for (const value of Object.values(schema)) {
  if (!value || !(value as any)[Symbol.for("drizzle:Name")]) continue;

  const table = getTableConfig(value as any);

  for (const column of table.columns) {
    if (!column.hasDefault && !column.onUpdateFn) continue;

    console.log(`\n${table.name}.${column.name}`);
    console.log("Default:", inspect(column.default, { depth: 4 }));
    console.log("Default function:", inspect(column.defaultFn));
    console.log("Update function:", inspect(column.onUpdateFn));
  }
}
