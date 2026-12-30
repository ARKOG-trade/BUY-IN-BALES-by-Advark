import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  processDueBuyerRefundsMock,
  processExpiredCheckoutHoldsMock,
} = vi.hoisted(() => ({
  processDueBuyerRefundsMock: vi.fn(),
  processExpiredCheckoutHoldsMock: vi.fn(),
}));
vi.mock("./reserveDb", () => ({
  processDueBuyerRefunds: processDueBuyerRefundsMock,
}));
vi.mock("./marketplaceCheckout", () => ({
  processExpiredCheckoutHolds: processExpiredCheckoutHoldsMock,
}));

describe("startReserveScheduler", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalEnableReserveScheduler = process.env.ENABLE_RESERVE_SCHEDULER;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    processDueBuyerRefundsMock.mockReset().mockResolvedValue(0);
    processExpiredCheckoutHoldsMock.mockReset().mockResolvedValue(0);
    process.env.DATABASE_URL = "test-database-url";
    delete process.env.ENABLE_RESERVE_SCHEDULER;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    if (originalEnableReserveScheduler === undefined) {
      delete process.env.ENABLE_RESERVE_SCHEDULER;
    } else {
      process.env.ENABLE_RESERVE_SCHEDULER = originalEnableReserveScheduler;
    }
    vi.restoreAllMocks();
  });

  async function loadScheduler() {
    return import("./reserveScheduler");
  }

  it("runs the processor immediately and every 60 seconds", async () => {
    const processor = vi.fn().mockResolvedValue(0);
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler(processor);
    expect(processor).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(processor).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(processor).toHaveBeenCalledTimes(2);
  });

  it("prevents overlapping processor executions", async () => {
    let finishRun!: () => void;
    const processor = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finishRun = resolve;
        }),
    );
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler(processor);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(processor).toHaveBeenCalledTimes(1);

    finishRun();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(processor).toHaveBeenCalledTimes(2);
  });

  it("logs failures and continues with later runs", async () => {
    const processor = vi
      .fn()
      .mockRejectedValueOnce(new Error("processor failed"))
      .mockResolvedValue(0);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler(processor);
    await vi.advanceTimersByTimeAsync(0);
    expect(errorSpy).toHaveBeenCalledWith(
      "Scheduled reserve and checkout processing failed:",
      expect.any(Error),
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(processor).toHaveBeenCalledTimes(2);
  });

  it("does not start without DATABASE_URL", async () => {
    delete process.env.DATABASE_URL;
    const processor = vi.fn().mockResolvedValue(0);
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler(processor);

    expect(processor).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start when ENABLE_RESERVE_SCHEDULER is false", async () => {
    process.env.ENABLE_RESERVE_SCHEDULER = "false";
    const processor = vi.fn().mockResolvedValue(0);
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler(processor);

    expect(processor).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores duplicate start requests", async () => {
    const processor = vi.fn().mockResolvedValue(0);
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler(processor);
    startReserveScheduler(processor);

    expect(processor).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("runs refund and checkout expiry processors by default", async () => {
    const { startReserveScheduler } = await loadScheduler();

    startReserveScheduler();
    await vi.advanceTimersByTimeAsync(0);

    expect(processDueBuyerRefundsMock).toHaveBeenCalledTimes(1);
    expect(processExpiredCheckoutHoldsMock).toHaveBeenCalledTimes(1);
  });

  it("waits for both default processors to settle before stopping after one rejects", async () => {
    const refundError = new Error("refund processor failed");
    processDueBuyerRefundsMock.mockRejectedValue(refundError);
    let finishCheckout!: () => void;
    processExpiredCheckoutHoldsMock.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finishCheckout = resolve;
        }),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { startReserveScheduler, stopReserveScheduler } =
      await loadScheduler();

    startReserveScheduler();
    const stopped = stopReserveScheduler();
    let stopResolved = false;
    void stopped.then(() => {
      stopResolved = true;
    });

    await Promise.resolve();
    expect(processDueBuyerRefundsMock).toHaveBeenCalledOnce();
    expect(processExpiredCheckoutHoldsMock).toHaveBeenCalledOnce();
    expect(stopResolved).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();

    finishCheckout();
    await stopped;

    expect(stopResolved).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith(
      "Scheduled reserve and checkout processing failed:",
      refundError,
    );
  });

  it("stops future cycles and waits for the current processor to finish", async () => {
    let finishRun!: () => void;
    const processor = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finishRun = resolve;
        }),
    );
    const { startReserveScheduler, stopReserveScheduler } =
      await loadScheduler();

    startReserveScheduler(processor);
    const stopped = stopReserveScheduler();

    expect(processor).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    let stopResolved = false;
    void stopped.then(() => {
      stopResolved = true;
    });

    await vi.advanceTimersByTimeAsync(120_000);
    expect(processor).toHaveBeenCalledOnce();
    expect(stopResolved).toBe(false);

    finishRun();
    await stopped;
    expect(stopResolved).toBe(true);

    startReserveScheduler(processor);
    expect(processor).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
