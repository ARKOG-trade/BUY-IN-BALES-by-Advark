import { processDueBuyerRefunds } from "./reserveDb";
import { processExpiredCheckoutHolds } from "./marketplaceCheckout";

const RESERVE_PROCESSING_INTERVAL_MS = 60_000;
let schedulerStarted = false;

async function processReserveAndCheckout() {
  await Promise.all([processDueBuyerRefunds(), processExpiredCheckoutHolds()]);
}

export function startReserveScheduler(
  processor: () => Promise<unknown> = processReserveAndCheckout,
) {
  if (
    process.env.ENABLE_RESERVE_SCHEDULER === "false" ||
    !process.env.DATABASE_URL ||
    schedulerStarted
  ) {
    return;
  }

  schedulerStarted = true;
  let processing = false;

  const runProcessor = async () => {
    if (processing) return;
    processing = true;
    try {
      await processor();
    } catch (error) {
      console.error("Scheduled reserve and checkout processing failed:", error);
    } finally {
      processing = false;
    }
  };

  void runProcessor();
  setInterval(() => {
    void runProcessor();
  }, RESERVE_PROCESSING_INTERVAL_MS);
}
