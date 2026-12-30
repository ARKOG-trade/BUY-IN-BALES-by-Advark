import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { closeDbMock, stopReserveSchedulerMock } = vi.hoisted(() => ({
  closeDbMock: vi.fn(),
  stopReserveSchedulerMock: vi.fn(),
}));

vi.mock("../db", () => ({ closeDb: closeDbMock }));
vi.mock("../reserveScheduler", () => ({
  stopReserveScheduler: stopReserveSchedulerMock,
}));

import { registerGracefulShutdown } from "./gracefulShutdown";

let server: Server | undefined;
let signalListenersBefore: {
  SIGINT: NodeJS.SignalsListener[];
  SIGTERM: NodeJS.SignalsListener[];
};

function waitForListening(serverToStart: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    serverToStart.once("error", reject);
    serverToStart.listen(0, "127.0.0.1", resolve);
  });
}

beforeEach(() => {
  vi.useRealTimers();
  signalListenersBefore = {
    SIGINT: process.listeners("SIGINT") as NodeJS.SignalsListener[],
    SIGTERM: process.listeners("SIGTERM") as NodeJS.SignalsListener[],
  };
  stopReserveSchedulerMock.mockReset().mockResolvedValue(undefined);
  closeDbMock.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  if (server?.listening) {
    await new Promise<void>(resolve => server!.close(() => resolve()));
  }
  server = undefined;

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const existing = new Set(signalListenersBefore[signal]);
    for (const listener of process.listeners(signal)) {
      if (!existing.has(listener as NodeJS.SignalsListener)) {
        process.removeListener(signal, listener);
      }
    }
  }
  vi.restoreAllMocks();
});

describe("graceful HTTP server shutdown", () => {
  it("stops accepting requests, waits for in-flight work, and closes resources once", async () => {
    let finishRequest!: () => void;
    let requestStarted!: () => void;
    const started = new Promise<void>(resolve => {
      requestStarted = resolve;
    });
    server = createServer((_request, response) => {
      void new Promise<void>(resolve => {
        finishRequest = resolve;
      }).then(() => {
        response.end("finished");
      });
      requestStarted();
    });
    await waitForListening(server);
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not determine test server address.");
    }
    registerGracefulShutdown(server);

    const request = fetch(`http://127.0.0.1:${address.port}`, {
      headers: { connection: "close" },
    });
    await started;
    process.emit("SIGTERM", "SIGTERM");
    process.emit("SIGINT", "SIGINT");

    expect(stopReserveSchedulerMock).toHaveBeenCalledOnce();
    expect(server.listening).toBe(false);
    expect(closeDbMock).not.toHaveBeenCalled();

    finishRequest();
    const response = await request;
    expect(response.status).toBe(200);
    await response.text();
    await vi.waitFor(() => {
      expect(closeDbMock).toHaveBeenCalledOnce();
    });
  });
});
