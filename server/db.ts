
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2";

let _db: ReturnType<typeof drizzle> | null = null;
let _pool: ReturnType<typeof createPool> | null = null;
let _closePromise: Promise<void> | null = null;

// Lazily create the Drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (_closePromise) await _closePromise;

  if (!_db && process.env.DATABASE_URL) {
    try {
      const url = new URL(process.env.DATABASE_URL);

      const pool = createPool({
        host: url.hostname,
        port: Number(url.port || 3306),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        database: url.pathname.slice(1),
        ssl: {
          minVersion: "TLSv1.2",
        },
      });

      _pool = pool;
      _db = drizzle(pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
      _pool = null;
    }
  }

  return _db;
}

export async function closeDb(): Promise<void> {
  if (_closePromise) return _closePromise;
  if (!_pool) {
    _db = null;
    return;
  }

  const pool = _pool;
  _pool = null;
  _db = null;
  _closePromise = new Promise<void>((resolve, reject) => {
    pool.end(error => (error ? reject(error) : resolve()));
  }).finally(() => {
    _closePromise = null;
  });

  return _closePromise;
}

// TODO: add feature queries here as your schema grows.
