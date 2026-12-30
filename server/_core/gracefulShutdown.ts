import type { Server } from "node:http";
import { closeDb } from "../db";
import { stopReserveScheduler } from "../reserveScheduler";

const SHUTDOWN_TIMEOUT_MS = 30_000;

export function registerGracefulShutdown(server: Server): void {
  let shutdownStarted = false;

  const shutdown = (signal: NodeJS.Signals) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    console.info(`[Shutdown] Received ${signal}; beginning graceful shutdown.`);

    const timeout = setTimeout(() => {
      console.error("[Shutdown] Graceful shutdown timed out; forcing exit.");
      server.closeAllConnections();
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);

    const schedulerStopped = stopReserveScheduler();
    const httpServerClosed = new Promise<void>((resolve, reject) => {
      server.close(error => (error ? reject(error) : resolve()));
    });

    void (async () => {
      const results = await Promise.allSettled([
        schedulerStopped,
        httpServerClosed,
      ]);
      const shutdownFailed = results.some(result => result.status === "rejected");
      if (shutdownFailed) {
        console.error(
          "[Shutdown] Scheduler or HTTP server did not stop cleanly.",
        );
      }

      let databaseClosed = false;
      try {
        await closeDb();
        databaseClosed = true;
      } catch {
        console.error("[Shutdown] Database pool did not close cleanly.");
      }

      if (shutdownFailed || !databaseClosed) {
        process.exitCode = 1;
        return;
      }

      clearTimeout(timeout);
      console.info("[Shutdown] Scheduler, HTTP server, and database stopped.");
    })();
  };

  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
