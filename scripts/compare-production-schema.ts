async function main() {
  const databaseUrl = process.env.BIB_PRODUCTION_DATABASE_URL;

  if (!databaseUrl) {
    throw new Error(
      "BIB_PRODUCTION_DATABASE_URL is missing from the process environment",
    );
  }

  let url: URL;

  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error(
      "SAFETY STOP: BIB_PRODUCTION_DATABASE_URL must be a valid MySQL connection URL",
    );
  }

  if (
    url.protocol !== "mysql:" ||
    url.hostname !== "gateway01.eu-central-1.prod.aws.tidbcloud.com" ||
    url.pathname !== "/buy_in_bales_prod"
  ) {
    throw new Error(
      "SAFETY STOP: Only the approved buy_in_bales_prod TiDB database is allowed",
    );
  }

  // getDb() reads DATABASE_URL, so give it the URL we have just validated.
  process.env.DATABASE_URL = databaseUrl;

  const { getTableConfig } = await import("drizzle-orm/mysql-core");

  const schema = await import("../drizzle/schema");
  const { getDb } = await import("../server/db");
  const { sql } = await import("drizzle-orm");

  const db = await getDb();

  if (!db) {
    throw new Error("Could not connect to the production database");
  }

  const expectedTables = Object.values(schema)
    .filter((value: any) => value && value[Symbol.for("drizzle:Name")])
    .map((table: any) => getTableConfig(table));

  const [actualRows] = await db.execute(sql`
    SELECT
      TABLE_NAME,
      COLUMN_NAME,
      COLUMN_TYPE,
      IS_NULLABLE,
      COLUMN_DEFAULT,
      EXTRA
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
    ORDER BY TABLE_NAME, ORDINAL_POSITION
  `);

  const actual = actualRows as any[];

  const [actualForeignKeyRows] = await db.execute(sql`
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

  const actualForeignKeys = actualForeignKeyRows as any[];
  const [actualIndexRowsResult] = await db.execute(sql`
    SELECT
      TABLE_NAME,
      INDEX_NAME,
      NON_UNIQUE,
      SEQ_IN_INDEX,
      COLUMN_NAME,
      COLLATION
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME <> '__drizzle_migrations'
    ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
  `);

  const actualIndexRows = actualIndexRowsResult as any[];


  const differences: string[] = [];

  // === INDEX COMPARISON ===

  const expectedIndexes: any[] = [];

  for (const table of expectedTables) {
    const primaryColumns = table.columns
      .filter((column: any) => column.primary || column.isPrimaryKey)
      .map((column: any) => column.name);

    if (primaryColumns.length) {
      expectedIndexes.push({
        table: table.name,
        unique: true,
        columns: primaryColumns,
        type: "PRIMARY",
      });
    }

    for (const column of table.columns) {
      if (column.isUnique) {
        expectedIndexes.push({
          table: table.name,
          unique: true,
          columns: [column.name],
          type: "UNIQUE",
        });
      }
    }

    for (const index of table.indexes) {
      const config = (index as any).config;

      expectedIndexes.push({
        table: table.name,
        unique: Boolean(config.unique),
        columns: config.columns.map((column: any) => column.name),
        type: "INDEX",
      });
    }
  }

  function indexSignature(index: any): string {
    return JSON.stringify({
      table: index.table,
      unique: index.unique,
      columns: index.columns,
    });
  }

  const actualIndexGroups = new Map<string, any[]>();

  for (const row of actualIndexRows) {
    const key = `${row.TABLE_NAME}.${row.INDEX_NAME}`;

    if (!actualIndexGroups.has(key)) {
      actualIndexGroups.set(key, []);
    }

    actualIndexGroups.get(key)!.push(row);
  }

  const actualIndexes = [...actualIndexGroups.values()].map((rows) => {
    const ordered = rows.sort(
      (a, b) => Number(a.SEQ_IN_INDEX) - Number(b.SEQ_IN_INDEX),
    );

    return {
      table: ordered[0].TABLE_NAME,
      name: ordered[0].INDEX_NAME,
      unique: Number(ordered[0].NON_UNIQUE) === 0,
      columns: ordered.map((row) => row.COLUMN_NAME),
    };
  });

  const foreignKeyNames = new Set(
    actualForeignKeys.map((row) =>
      `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`,
    ),
  );

  const actualIndexesRemaining = actualIndexes.filter((index) => {
    if (index.name === "PRIMARY") return true;

    return !foreignKeyNames.has(`${index.table}.${index.name}`);
  });

  for (const expected of expectedIndexes) {
    const signature = indexSignature(expected);
    const foundIndex = actualIndexesRemaining.findIndex(
      (actualIndex) => indexSignature(actualIndex) === signature,
    );

    if (foundIndex === -1) {
      differences.push(`MISSING INDEX: ${signature}`);
    } else {
      actualIndexesRemaining.splice(foundIndex, 1);
    }
  }

  for (const extra of actualIndexesRemaining) {
    differences.push(
      `EXTRA INDEX: ${indexSignature(extra)} (database name: ${extra.name})`,
    );
  }
  const expectedForeignKeys = expectedTables.flatMap((table: any) =>
    table.foreignKeys.map((fk: any) => {
      const reference = fk.reference();

      return {
        table: table.name,
        columns: reference.columns.map((column: any) => column.name),
        foreignTable: reference.foreignTable[Symbol.for("drizzle:Name")],
        foreignColumns: reference.foreignColumns.map((column: any) => column.name),
        onDelete: String(fk.onDelete ?? "restrict").toUpperCase(),
        onUpdate: String(fk.onUpdate ?? "no action").toUpperCase(),
      };
    }),
  );

  const actualForeignKeyGroups = new Map<string, any[]>();

  for (const row of actualForeignKeys) {
    const key = `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`;

    if (!actualForeignKeyGroups.has(key)) {
      actualForeignKeyGroups.set(key, []);
    }

    actualForeignKeyGroups.get(key)!.push(row);
  }

  const actualForeignKeySignatures = [...actualForeignKeyGroups.values()].map(
    (rows) => {
      const ordered = rows.sort(
        (a, b) => Number(a.ORDINAL_POSITION) - Number(b.ORDINAL_POSITION),
      );

      return JSON.stringify({
        table: ordered[0].TABLE_NAME,
        columns: ordered.map((row) => row.COLUMN_NAME),
        foreignTable: ordered[0].REFERENCED_TABLE_NAME,
        foreignColumns: ordered.map((row) => row.REFERENCED_COLUMN_NAME),
        onDelete: String(ordered[0].DELETE_RULE ?? "RESTRICT").toUpperCase(),
        onUpdate: String(ordered[0].UPDATE_RULE ?? "NO ACTION").toUpperCase(),
      });
    },
  );

  const expectedForeignKeySignatures = expectedForeignKeys.map(
    (fk) => JSON.stringify(fk),
  );

  const actualRemaining = [...actualForeignKeySignatures];

  for (const expected of expectedForeignKeySignatures) {
    const index = actualRemaining.indexOf(expected);

    if (index === -1) {
      differences.push(`MISSING OR DIFFERENT FOREIGN KEY: ${expected}`);
    } else {
      actualRemaining.splice(index, 1);
    }
  }

  for (const extra of actualRemaining) {
    differences.push(`EXTRA FOREIGN KEY: ${extra}`);
  }

    function normalizeDefault(value: unknown): string {
    if (value === null || value === undefined) {
      return "NULL";
    }

    if (typeof value === "string" || typeof value === "number") {
      return String(value).trim().replace(/^'(.*)'$/, "$1");
    }

    const chunks = (value as any).queryChunks;

    if (Array.isArray(chunks)) {
      const expression = chunks.map((chunk: any) => {
        if (typeof chunk === "string") return chunk;
        if (Array.isArray(chunk?.value)) return chunk.value.join("");
        return "";
      }).join("").trim();

      if (/^\(?now\(\)\)?$/i.test(expression) ||
          /^current_timestamp(?:\(\))?$/i.test(expression)) {
        return "CURRENT_TIMESTAMP";
      }

      return expression || "UNRECOGNIZED_SQL_DEFAULT";
    }

    return "UNRECOGNIZED_DEFAULT";
  }

  for (const table of expectedTables) {
    const tableName = table.name;
    const actualColumns = actual.filter(
      (column) => column.TABLE_NAME === tableName,
    );

    if (actualColumns.length === 0) {
      differences.push(`MISSING TABLE: ${tableName}`);
      continue;
    }

    for (const column of table.columns) {
      const found = actualColumns.find(
        (item) => item.COLUMN_NAME === column.name,
      );

      if (!found) {
        differences.push(
          `MISSING COLUMN: ${tableName}.${column.name}`,
        );
        continue;
      }

      const expectedType = column.getSQLType().toLowerCase();
      const actualType = String(found.COLUMN_TYPE).toLowerCase();

      if (expectedType !== actualType) {
        differences.push(
          `TYPE: ${tableName}.${column.name}: expected ${expectedType}, found ${actualType}`,
        );
      }

      const expectedNullable = !column.notNull;
      const actualNullable = found.IS_NULLABLE === "YES";

      if (expectedNullable !== actualNullable) {
        differences.push(
          `NULLABILITY: ${tableName}.${column.name}: expected nullable=${expectedNullable}, found nullable=${actualNullable}`,
        );
      }
            const expectedDefault = normalizeDefault(column.default);
      const actualDefault = normalizeDefault(found.COLUMN_DEFAULT);

      if (expectedDefault !== actualDefault) {
        differences.push(
          `DEFAULT: ${tableName}.${column.name}: expected ${expectedDefault}, found ${actualDefault}`,
        );
      }

           const expectedAutoIncrement = Boolean(column.autoIncrement);
      const actualAutoIncrement = String(found.EXTRA)
        .toLowerCase()
        .includes("auto_increment");

           if (expectedAutoIncrement !== actualAutoIncrement) {
        differences.push(
          `AUTO-INCREMENT: ${tableName}.${column.name}: expected ${expectedAutoIncrement}, found ${actualAutoIncrement}`,
        );
      }

      const expectedOnUpdate = Boolean(column.hasOnUpdateNow);
      const actualOnUpdate = /on update\s+current_timestamp(?:\(\d+\))?/i.test(
        String(found.EXTRA),
      );

      if (expectedOnUpdate !== actualOnUpdate) {
        differences.push(
          `ON-UPDATE: ${tableName}.${column.name}: expected ${expectedOnUpdate}, found ${actualOnUpdate}`,
        );
      }
    }

    for (const column of actualColumns) {
      if (!table.columns.some((item) => item.name === column.COLUMN_NAME)) {
        differences.push(
          `EXTRA COLUMN: ${tableName}.${column.COLUMN_NAME}`,
        );
      }
    }
  }

  console.log("\n=== PRODUCTION DATABASE SCHEMA COMPARISON ===");
  console.log(`Expected application tables: ${expectedTables.length}`);
  console.log(`Database columns inspected: ${actual.length}`);
  console.log(`Expected indexes: ${expectedIndexes.length}`);
  console.log(`Database indexes: ${actualIndexes.length}`);
  console.log(`Expected foreign keys: ${expectedForeignKeys.length}`);
  console.log(`Database foreign keys: ${actualForeignKeySignatures.length}`);

  if (differences.length === 0) {
    console.log("\nNo table, column, type, nullability, default, auto-increment, ON UPDATE, foreign-key or index differences found.");
  } else {
    console.log(`\nDifferences found: ${differences.length}`);
    for (const difference of differences) {
      console.log(`- ${difference}`);
    }
  }

  await db.$client.end();
  process.exitCode = differences.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error("Comparison failed:", error.message);
  process.exitCode = 1;
});
