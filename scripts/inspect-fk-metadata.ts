import { getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

for (const value of Object.values(schema)) {
  if (!value || !(value as any)[Symbol.for("drizzle:Name")]) continue;

  const table = getTableConfig(value as any);

  for (const fk of table.foreignKeys) {
    const reference = fk.reference();

    if (
      ["portal_sessions", "marketplace_listings", "customer_retailer_partnerships"]
        .includes(table.name)
    ) {
      console.log("\nTABLE:", table.name);
      console.dir(fk, { depth: 5 });
      console.log("REFERENCE:", reference);
    }
  }
}
