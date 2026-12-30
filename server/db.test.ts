import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createPoolMock, drizzleMock } = vi.hoisted(() => ({
  createPoolMock: vi.fn(),
  drizzleMock: vi.fn(),
}));

vi.mock("mysql2", () => ({ createPool: createPoolMock }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: drizzleMock }));

const originalDatabaseUrl = process.env.DATABASE_URL;

beforeEach(() => {
  vi.resetModules();
  process.env.DATABASE_URL = "mysql://user:password@database.invalid/test";
  createPoolMock.mockReset();
  drizzleMock.mockReset();
});

afterEach(() => {
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  vi.restoreAllMocks();
});

describe("database pool lifecycle", () => {
  it("closes safely when the pool was never initialized", async () => {
    const { closeDb } = await import("./db");

    await expect(closeDb()).resolves.toBeUndefined();
    expect(createPoolMock).not.toHaveBeenCalled();
  });

  it("closes an initialized pool once and safely handles repeat calls", async () => {
    const pool = {
      end: vi.fn((callback: (error?: Error | null) => void) => callback()),
    };
    createPoolMock.mockReturnValue(pool);
    drizzleMock.mockReturnValue({ pool });
    const { closeDb, getDb } = await import("./db");

    await expect(getDb()).resolves.toEqual({ pool });
    await expect(Promise.all([closeDb(), closeDb()])).resolves.toEqual([
      undefined,
      undefined,
    ]);
    await expect(closeDb()).resolves.toBeUndefined();

    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("waits for pool closure before lazily creating a new pool", async () => {
    let finishClose!: (error?: Error | null) => void;
    const firstPool = {
      end: vi.fn((callback: (error?: Error | null) => void) => {
        finishClose = callback;
      }),
    };
    const secondPool = { end: vi.fn((callback: () => void) => callback()) };
    createPoolMock.mockReturnValueOnce(firstPool).mockReturnValueOnce(secondPool);
    drizzleMock.mockReturnValueOnce({ id: "first" }).mockReturnValueOnce({
      id: "second",
    });
    const { closeDb, getDb } = await import("./db");

    await getDb();
    const closing = closeDb();
    const nextDb = getDb();
    await Promise.resolve();
    expect(createPoolMock).toHaveBeenCalledOnce();

    finishClose();
    await closing;
    await expect(nextDb).resolves.toEqual({ id: "second" });
    expect(createPoolMock).toHaveBeenCalledTimes(2);
  });
});
