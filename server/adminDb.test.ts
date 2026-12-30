
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import { adminAccounts, adminSessions } from "../drizzle/schema";
import {
  updateAdminRole,
  setAdminAccountActive,
  updateAdminPassword,
} from "./adminDb";

type TestState = {
  selectResults: unknown[][];
  updates: Array<{
    table: unknown;
    values: Record<string, unknown>;
  }>;
  deletedTables: unknown[];
};

class SelectBuilder {
  constructor(private readonly state: TestState) {}

  from() { return this; }
  where() { return this; }
  for() { return this; }
  limit() { return this; }

  then(
    resolve: (value: unknown[]) => unknown,
    reject?: (error: unknown) => unknown,
  ) {
    return Promise.resolve(
      this.state.selectResults.shift() ?? [],
    ).then(resolve, reject);
  }
}

class UpdateBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where() { return this; }

  then(resolve: (value: unknown) => unknown) {
    this.state.updates.push({
      table: this.table,
      values: this.valuesToWrite,
    });
    return Promise.resolve(resolve({}));
  }
}

class DeleteBuilder {
  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  where() { return this; }

  then(resolve: (value: unknown) => unknown) {
    this.state.deletedTables.push(this.table);
    return Promise.resolve(resolve({}));
  }
}

function makeState(): TestState {
  return {
    selectResults: [],
    updates: [],
    deletedTables: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    update: (table: unknown) => new UpdateBuilder(state, table),
    delete: (table: unknown) => new DeleteBuilder(state, table),
  };

  getDbMock.mockResolvedValue({
    ...tx,
    transaction: (
      callback: (transaction: typeof tx) => Promise<unknown>,
    ) => callback(tx),
  });
}

beforeEach(() => getDbMock.mockReset());

describe("admin account safety", () => {
  it("prevents demoting the last active Super Admin", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 1 }],
      [{ id: 1, role: "super_admin", isActive: 1 }],
      [{ id: 1 }],
    ];

    installDatabase(state);

    await expect(
      updateAdminRole(1, "admin"),
    ).resolves.toBe("last_active_super_admin");

    expect(state.updates).toHaveLength(0);
  });

  it("allows demoting a Super Admin when another active Super Admin remains", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 1 }],
      [{ id: 2, role: "super_admin", isActive: 1 }],
      [{ id: 1 }, { id: 2 }],
    ];

    installDatabase(state);

    await expect(
      updateAdminRole(2, "admin"),
    ).resolves.toBe("updated");

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: adminAccounts,
      values: { role: "admin" },
    });
  });

  it("prevents deactivating the last active Super Admin", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 1 }],
      [{ id: 1, role: "super_admin", isActive: 1 }],
      [{ id: 1 }],
    ];

    installDatabase(state);

    await expect(
      setAdminAccountActive(1, false),
    ).resolves.toBe("last_active_super_admin");

    expect(state.updates).toHaveLength(0);
    expect(state.deletedTables).toHaveLength(0);
  });

  it("allows deactivation when another active Super Admin remains", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 1 }],
      [{ id: 2, role: "super_admin", isActive: 1 }],
      [{ id: 1 }, { id: 2 }],
    ];

    installDatabase(state);

    await expect(
      setAdminAccountActive(2, false),
    ).resolves.toBe("updated");

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: adminAccounts,
      values: { isActive: 0 },
    });
    expect(state.deletedTables).toContain(adminSessions);
  });
    it("updates the password and deletes old sessions together", async () => {
    const state = makeState();

    installDatabase(state);

    await updateAdminPassword(5, "new-password-hash");

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: adminAccounts,
      values: {
        passwordHash: "new-password-hash",
        mustChangePassword: 0,
      },
    });

    expect(state.deletedTables).toContain(adminSessions);
  });
});
