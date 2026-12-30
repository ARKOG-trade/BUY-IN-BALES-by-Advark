import { processDueBuyerRefunds } from "./reserveDb";
import { processExpiredCheckoutHolds } from "./marketplaceCheckout";

const RESERVE_PROCESSING_INTERVAL_MS = 60_000;
let schedulerStarted = false;
let schedulerStopping = false;
let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let processingCycle: Promise<void> | null = null;

async function processReserveAndCheckout() {
  const results = await Promise.allSettled([
    Promise.resolve().then(() => processDueBuyerRefunds()),
    Promise.resolve().then(() => processExpiredCheckoutHolds()),
  ]);
  const errors = results
    .filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    )
    .map(result => result.reason);

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Reserve and checkout processing failed.");
  }
}

export function startReserveScheduler(
  processor: () => Promise<unknown> = processReserveAndCheckout,
) {
  if (
    process.env.ENABLE_RESERVE_SCHEDULER === "false" ||
    !process.env.DATABASE_URL ||
    schedulerStarted ||
    schedulerStopping
  ) {
    return;
  }

  schedulerStarted = true;

  const runProcessor = () => {
    if (schedulerStopping || processingCycle) return;

    let cycle!: Promise<void>;
    cycle = (async () => {
      try {
        await processor();
      } catch (error) {
        console.error("Scheduled reserve and checkout processing failed:", error);
      } finally {
        if (processingCycle === cycle) processingCycle = null;
      }
    })();
    processingCycle = cycle;
  };

  runProcessor();
  schedulerInterval = setInterval(runProcessor, RESERVE_PROCESSING_INTERVAL_MS);
}

export async function stopReserveScheduler(): Promise<void> {
  schedulerStopping = true;
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
  if (processingCycle) await processingCycle;
}
