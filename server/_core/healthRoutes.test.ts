import { createServer, type Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("../db", () => ({ getDb: getDbMock }));

import { registerHealthRoutes } from "./healthRoutes";

let originalDatabaseUrl: string | undefined;
let server: Server | undefined;
let baseUrl = "";

async function startTestServer() {
  const app = express();
  registerHealthRoutes(app);
  server = createServer(app);

  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine test server address.");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
}

beforeEach(() => {
  originalDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "mysql://test-only.invalid/test";
  getDbMock.mockReset();
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server!.close(error => (error ? reject(error) : resolve()));
    });
    server = undefined;
  }

  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  vi.restoreAllMocks();
});

describe("health and readiness endpoints", () => {
  it("returns 200 when the readiness query succeeds", async () => {
    const execute = vi.fn().mockResolvedValue([{ 1: 1 }]);
    getDbMock.mockResolvedValue({ execute });
    await startTestServer();

    const response = await fetch(`${baseUrl}/api/ready`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ready" });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("returns 503 when DATABASE_URL is missing", async () => {
    delete process.env.DATABASE_URL;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    await startTestServer();

    const response = await fetch(`${baseUrl}/api/ready`);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ status: "error" });
    expect(getDbMock).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      "[Readiness] DATABASE_URL is not configured.",
    );
  });

  it("returns 503 with a generic body when the readiness query fails", async () => {
    const error = new Error("sensitive SQL and credentials must not be returned");
    const execute = vi.fn().mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    getDbMock.mockResolvedValue({ execute });
    await startTestServer();

    const response = await fetch(`${baseUrl}/api/ready`);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toEqual({ status: "error" });
    expect(JSON.stringify(body)).not.toContain("sensitive");
    expect(log).toHaveBeenCalledWith(
      "[Readiness] Database readiness query failed.",
    );
    expect(log).not.toHaveBeenCalledWith(expect.anything(), error);
  });

  it("returns 503 when establishing the database connection fails", async () => {
    const error = new Error("connection details must not be returned");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    getDbMock.mockRejectedValue(error);
    await startTestServer();

    const response = await fetch(`${baseUrl}/api/ready`);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toEqual({ status: "error" });
    expect(JSON.stringify(body)).not.toContain("connection details");
    expect(log).toHaveBeenCalledWith(
      "[Readiness] Database readiness query failed.",
    );
  });

  it("returns 503 when the database connection is unavailable", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    getDbMock.mockResolvedValue(null);
    await startTestServer();

    const response = await fetch(`${baseUrl}/api/ready`);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ status: "error" });
    expect(log).toHaveBeenCalledWith("[Readiness] Database is unavailable.");
  });

  it("keeps the existing health endpoint as a lightweight liveness check", async () => {
    await startTestServer();

    const response = await fetch(`${baseUrl}/api/health`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
    expect(getDbMock).not.toHaveBeenCalled();
  });
});
