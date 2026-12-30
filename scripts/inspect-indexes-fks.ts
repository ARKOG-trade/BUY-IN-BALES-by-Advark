import { getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

for (const value of Object.values(schema)) {
  if (!value || !(value as any)[Symbol.for("drizzle:Name")]) continue;

  const table = getTableConfig(value as any);

  if (table.indexes.length || table.foreignKeys.length) {
    console.log(`\nTABLE: ${table.name}`);

    for (const index of table.indexes) {
      const config = (index as any).config;
      console.log("INDEX:", {
        name: config?.name,
        unique: config?.unique,
        columns: config?.columns?.map((column: any) => ({
          name: column.name,
          order: column.indexConfig?.order,
        })),
      });
    }

    for (const foreignKey of table.foreignKeys) {
      const reference = foreignKey.reference();
      console.log("FOREIGN KEY:", {
        name: (foreignKey as any).getName?.(),
        columns: reference.columns.map((column: any) => column.name),
        foreignTable: (reference.foreignTable as any)[Symbol.for("drizzle:Name")],
        foreignColumns: reference.foreignColumns.map((column: any) => column.name),
        onDelete: reference.onDelete,
        onUpdate: reference.onUpdate,
      });
    }
  }
}
