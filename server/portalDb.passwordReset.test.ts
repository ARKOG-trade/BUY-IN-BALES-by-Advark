
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  portalAccounts,
  portalPasswordResets,
  portalSessions,
} from "../drizzle/schema";

import {
  createPortalPasswordReset,
  consumePortalPasswordReset,
  invalidatePortalPasswordReset,
} from "./portalDb";

type TestState = {
  selectResults: unknown[][];
  inserts: Array<Record<string, unknown>>;
  updates: Array<{
    table: unknown;
    values: Record<string, unknown>;
    condition: unknown;
  }>;
  deletedTables: unknown[];
  deleteConditions: unknown[];
  selectConditions: unknown[];
  accounts: Array<Record<string, any>>;
  resets: Array<Record<string, any>>;
  sessions: Array<Record<string, any>>;
};

class SelectBuilder {
  private condition: unknown;

  constructor(private readonly state: TestState) {}

  from() {
    return this;
  }

  where(condition: unknown) {
    this.condition = condition;
    this.state.selectConditions.push(condition);
    return this;
  }

  orderBy() {
    return this;
  }

  limit() {
    return this;
  }

  for() {
    return this;
  }

  then(
    resolve: (value: unknown[]) => unknown,
    reject?: (error: unknown) => unknown,
  ) {
    return Promise.resolve(
      this.state.selectResults.shift() ?? [],
    ).then(resolve, reject);
  }
}

class InsertBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(private readonly state: TestState) {}

  values(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  then(resolve: (value: unknown) => unknown) {
    this.state.inserts.push(this.valuesToWrite);

    this.state.resets.push({
      ...this.valuesToWrite,
      id: this.state.resets.length + 1,
      usedAt: null,
      createdAt: new Date(),
    });

    return Promise.resolve(resolve({}));
  }
}

class UpdateBuilder {
  private valuesToWrite: Record<string, unknown> = {};
  private condition: unknown;

  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  set(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  where(condition: unknown) {
    this.condition = condition;
    return this;
  }

  then(resolve: (value: unknown) => unknown) {
    this.state.updates.push({
      table: this.table,
      values: this.valuesToWrite,
      condition: this.condition,
    });

    if (this.table === portalAccounts) {
      this.state.accounts.forEach(account => {
        Object.assign(account, this.valuesToWrite);
      });
    }

    if (this.table === portalPasswordResets) {
      this.state.resets.forEach(reset => {
        Object.assign(reset, this.valuesToWrite);
      });
    }

    return Promise.resolve(resolve({}));
  }
}

class DeleteBuilder {
  constructor(
    private readonly state: TestState,
    private readonly table: unknown,
  ) {}

  where(condition: unknown) {
    this.state.deleteConditions.push(condition);
    return this;
  }

  then(resolve: (value: unknown) => unknown) {
    this.state.deletedTables.push(this.table);

    if (this.table === portalSessions) {
      this.state.sessions.length = 0;
    }

    return Promise.resolve(resolve({}));
  }
}

function makeState(): TestState {
  return {
    selectResults: [],
    inserts: [],
    updates: [],
    deletedTables: [],
    deleteConditions: [],
    selectConditions: [],
    accounts: [],
    resets: [],
    sessions: [],
  };
}

function installDatabase(state: TestState) {
  const tx = {
    select: () => new SelectBuilder(state),
    insert: () => new InsertBuilder(state),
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

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

beforeEach(() => getDbMock.mockReset());

describe("portal password reset database functions", () => {
  it("creates a hashed reset token for an eligible retailer", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 1, role: "retailer" }],
      [],
    ];

    installDatabase(state);

    const expiresAt = new Date(Date.now() + 30 * 60_000);

    await expect(
      createPortalPasswordReset(1, "test-reset-token", expiresAt),
    ).resolves.toBe(true);

    expect(state.inserts).toHaveLength(1);

    expect(state.inserts[0]).toMatchObject({
      accountId: 1,
      tokenHash: hashToken("test-reset-token"),
      expiresAt,
    });

    expect(state.inserts[0].tokenHash).not.toBe(
      "test-reset-token",
    );
  });

  it("creates a reset token for an eligible supplier", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 2, role: "supplier" }],
      [],
    ];

    installDatabase(state);

    await expect(
      createPortalPasswordReset(
        2,
        "supplier-reset-token",
        new Date(Date.now() + 30 * 60_000),
      ),
    ).resolves.toBe(true);

    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0].accountId).toBe(2);
  });

  it("rejects accounts that do not exist or are not retailers or suppliers", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 2, role: "wholesaler" }],
    ];

    installDatabase(state);

    await expect(
      createPortalPasswordReset(
        2,
        "test-token",
        new Date(Date.now() + 60_000),
      ),
    ).resolves.toBe(false);

    expect(state.inserts).toHaveLength(0);
  });

  it("rejects an account that does not exist", async () => {
    const state = makeState();

    state.selectResults = [[]];

    installDatabase(state);

    await expect(
      createPortalPasswordReset(
        99,
        "missing-account-token",
        new Date(Date.now() + 60_000),
      ),
    ).resolves.toBe(false);

    expect(state.inserts).toHaveLength(0);
  });

  it("throttles another reset request within 60 seconds", async () => {
    const state = makeState();

    state.selectResults = [
      [{ id: 1, role: "supplier" }],
      [{ createdAt: new Date() }],
    ];

    installDatabase(state);

    await expect(
      createPortalPasswordReset(
        1,
        "another-token",
        new Date(Date.now() + 60_000),
      ),
    ).resolves.toBe(false);

    expect(state.inserts).toHaveLength(0);
  });

  it("changes the password, invalidates reset tokens and deletes existing sessions", async () => {
    const state = makeState();
    const token = "valid-reset-token";

    state.selectResults = [
      [{
        id: 1,
        accountId: 7,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 30 * 60_000),
        usedAt: null,
      }],
      [{
        id: 7,
        role: "retailer",
        passwordHash: "old-hash",
      }],
    ];

    state.accounts = [
      {
        id: 7,
        role: "retailer",
        passwordHash: "old-hash",
      },
    ];

    state.resets = [
      { id: 1, accountId: 7, usedAt: null },
    ];

    state.sessions = [
      { id: 1, accountId: 7 },
      { id: 2, accountId: 7 },
    ];

    installDatabase(state);

    await expect(
      consumePortalPasswordReset(token, "new-password-hash"),
    ).resolves.toBe(true);

    expect(state.accounts[0].passwordHash).toBe(
      "new-password-hash",
    );

    expect(state.resets[0].usedAt).toBeInstanceOf(Date);
    expect(state.sessions).toHaveLength(0);

    expect(
      state.updates.map(update => update.table),
    ).toContain(portalAccounts);

    expect(
      state.updates.map(update => update.table),
    ).toContain(portalPasswordResets);

    expect(state.deletedTables).toContain(portalSessions);
  });

  it("rejects an expired reset token", async () => {
    const state = makeState();

    state.selectResults = [
      [{
        id: 1,
        accountId: 7,
        tokenHash: hashToken("expired-token"),
        expiresAt: new Date(Date.now() - 60_000),
        usedAt: null,
      }],
    ];

    installDatabase(state);

    await expect(
      consumePortalPasswordReset(
        "expired-token",
        "new-hash",
      ),
    ).resolves.toBe(false);

    expect(state.updates).toHaveLength(0);
    expect(state.deletedTables).toHaveLength(0);
  });

  it("rejects a reset token that has already been used", async () => {
    const state = makeState();

    state.selectResults = [
      [{
        id: 1,
        accountId: 7,
        tokenHash: hashToken("used-token"),
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: new Date(),
      }],
    ];

    installDatabase(state);

    await expect(
      consumePortalPasswordReset(
        "used-token",
        "new-hash",
      ),
    ).resolves.toBe(false);

    expect(state.updates).toHaveLength(0);
    expect(state.deletedTables).toHaveLength(0);
  });

  it("rejects a reset token that does not exist", async () => {
    const state = makeState();

    state.selectResults = [[]];

    installDatabase(state);

    await expect(
      consumePortalPasswordReset(
        "nonexistent-token",
        "new-hash",
      ),
    ).resolves.toBe(false);

    expect(state.updates).toHaveLength(0);
    expect(state.deletedTables).toHaveLength(0);
  });

  it("rejects a reset when the account no longer exists", async () => {
    const state = makeState();

    state.selectResults = [
      [{
        id: 1,
        accountId: 7,
        tokenHash: hashToken("orphaned-token"),
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: null,
      }],
      [],
    ];

    installDatabase(state);

    await expect(
      consumePortalPasswordReset(
        "orphaned-token",
        "new-hash",
      ),
    ).resolves.toBe(false);

    expect(state.updates).toHaveLength(0);
    expect(state.deletedTables).toHaveLength(0);
  });

  it("rejects a reset when the account is no longer eligible", async () => {
    const state = makeState();

    state.selectResults = [
      [{
        id: 1,
        accountId: 7,
        tokenHash: hashToken("ineligible-token"),
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: null,
      }],
      [{
        id: 7,
        role: "wholesaler",
        passwordHash: "old-hash",
      }],
    ];

    installDatabase(state);

    await expect(
      consumePortalPasswordReset(
        "ineligible-token",
        "new-hash",
      ),
    ).resolves.toBe(false);

    expect(state.updates).toHaveLength(0);
    expect(state.deletedTables).toHaveLength(0);
  });

  it("invalidates a reset token after an email failure", async () => {
    const state = makeState();

    state.resets = [
      {
        id: 1,
        tokenHash: hashToken("failed-email-token"),
        usedAt: null,
      },
    ];

    installDatabase(state);

    await invalidatePortalPasswordReset(
      "failed-email-token",
    );

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].table).toBe(
      portalPasswordResets,
    );

    expect(state.updates[0].values.usedAt).toBeInstanceOf(
      Date,
    );

    expect(state.updates[0].condition).toBeDefined();
  });
});
