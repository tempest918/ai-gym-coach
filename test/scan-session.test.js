import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cancelScan,
  completeScanFrame,
  createScanCursor,
  pauseScan,
  resumeScan,
  scanAction,
  scanProgress,
  waitWithWatchdog,
} from "../public/scan-session.js";

describe("scan pause and resume", () => {
  it("pauses at the last processed frame and resumes from the same index", () => {
    const cursor = createScanCursor([0, 0.1, 0.2, 0.3]);
    completeScanFrame(cursor, { t: 0 });
    completeScanFrame(cursor, { t: 0.1 });
    pauseScan(cursor);
    assert.equal(scanAction(cursor), "pause");
    assert.equal(cursor.index, 2);
    assert.equal(cursor.frames.length, 2);
    resumeScan(cursor);
    assert.equal(scanAction(cursor), "run");
    assert.equal(cursor.times[cursor.index], 0.2);
  });

  it("cancels instead of resuming", () => {
    const cursor = createScanCursor([0, 0.1]);
    pauseScan(cursor);
    cancelScan(cursor);
    assert.equal(scanAction(cursor), "cancel");
  });

  it("reports frame progress and percent", () => {
    assert.deepEqual(scanProgress(3, 12), {
      done: 3,
      total: 12,
      pct: 25,
      label: "Scanning pose 3/12 (25%)",
    });
  });
});

describe("seek watchdog", () => {
  it("retries a stalled wait and then succeeds", async () => {
    let attempts = 0;
    const result = await waitWithWatchdog(
      () => {
        attempts += 1;
        if (attempts < 3) return new Promise(() => {});
        return "seeked";
      },
      { timeoutMs: 20, retries: 2 },
    );
    assert.equal(result, "seeked");
    assert.equal(attempts, 3);
  });

  it("stops waiting when the page is hidden", async () => {
    await assert.rejects(
      () => waitWithWatchdog(() => new Promise(() => {}), { timeoutMs: 20, retries: 2, isHidden: () => true }),
      (err) => err.code === "hidden",
    );
  });
});
