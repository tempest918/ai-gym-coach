export function scanProgress(done, total) {
  const safeTotal = Math.max(1, total);
  const clamped = Math.max(0, Math.min(done, safeTotal));
  const pct = Math.round((clamped / safeTotal) * 100);
  return {
    done: clamped,
    total: safeTotal,
    pct,
    label: `Scanning pose ${clamped}/${safeTotal} (${pct}%)`,
  };
}

export function createScanCursor(times) {
  return {
    times: [...times],
    index: 0,
    paused: false,
    cancelled: false,
    frames: [],
  };
}

export function pauseScan(cursor) {
  if (!cursor.cancelled) cursor.paused = true;
  return cursor;
}

export function resumeScan(cursor) {
  if (!cursor.cancelled) cursor.paused = false;
  return cursor;
}

export function cancelScan(cursor) {
  cursor.cancelled = true;
  cursor.paused = false;
  return cursor;
}

export function scanAction(cursor) {
  if (cursor.cancelled) return "cancel";
  if (cursor.paused) return "pause";
  if (cursor.index >= cursor.times.length) return "done";
  return "run";
}

export function completeScanFrame(cursor, frame) {
  cursor.frames.push(frame);
  cursor.index += 1;
  return cursor;
}

export function withTimeout(promise, ms, message = "Timed out") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message);
      err.code = "timeout";
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function waitWithWatchdog(startWait, options = {}) {
  const timeoutMs = options.timeoutMs ?? 2500;
  const retries = options.retries ?? 2;
  const isHidden = options.isHidden || (() => false);
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (isHidden()) {
      const err = new Error("paused");
      err.code = "hidden";
      throw err;
    }
    try {
      return await withTimeout(Promise.resolve().then(startWait), timeoutMs, "Seek timed out");
    } catch (err) {
      lastError = err;
      if (err.code === "hidden") throw err;
    }
  }
  throw lastError;
}

export function wakeLockSupported(nav = globalThis.navigator) {
  return Boolean(nav?.wakeLock?.request);
}

export async function acquireWakeLock(nav = globalThis.navigator) {
  if (!wakeLockSupported(nav)) return null;
  try {
    return await nav.wakeLock.request("screen");
  } catch {
    return null;
  }
}

export async function releaseWakeLock(lock) {
  if (!lock) return;
  try {
    await lock.release();
  } catch {
    // Releasing an already-released lock is fine.
  }
}
