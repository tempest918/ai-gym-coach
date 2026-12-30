const SMOOTH_WINDOW_S = 0.28;
const LOW_HEIGHT = 0.3;
const HIGH_HEIGHT = 0.7;
const MIN_ROM_FRACTION = 0.6;
const MIN_REP_S = 0.35;
const MIN_GAP_S = 0.45;
const MIN_RANGE_PX = 12;
const MIN_VISIBILITY = 0.5;
const SETUP_DWELL_S = 0.3;
const LOCKOUT_HOLD_S = 0.2;
const VELOCITY_OUTLIER_RATIO = 3;
const HIP_RISE_FRACTION = 0.35;

export function trackingPoint(sample, lift) {
  if (!sample) return null;
  if (sample.p) return visiblePoint(sample.p);
  if (sample.bar && sample.bar.x != null && sample.bar.y != null) return sample.bar;
  if (lift === "squat") return visiblePoint(sample.hip) || visiblePoint(sample.wrist);
  return visiblePoint(sample.wrist) || visiblePoint(sample.hip);
}

function visiblePoint(point) {
  if (!point) return null;
  if (point.v != null && point.v < MIN_VISIBILITY) return null;
  return point;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const w = idx - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return percentile(sorted, 0.5);
}

export function smoothByTime(points, windowS = SMOOTH_WINDOW_S) {
  const half = windowS / 2;
  return points.map((point) => {
    let sum = 0;
    let n = 0;
    for (const other of points) {
      if (Math.abs(other.t - point.t) <= half) {
        sum += other.y;
        n += 1;
      }
    }
    return n ? sum / n : point.y;
  });
}

export function velocitySeries(points, ys) {
  const raw = points.map((point, i) => {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dt = Math.max(0.001, next.t - prev.t);
    const yPrev = ys[Math.max(0, i - 1)];
    const yNext = ys[Math.min(ys.length - 1, i + 1)];
    return { t: point.t, y: (yPrev - yNext) / dt };
  });
  const smoothed = smoothByTime(raw, SMOOTH_WINDOW_S);
  return raw.map((point, i) => smoothed[i]);
}

function concentricMetrics(points, velocities, scale) {
  if (points.length < 2) return { meanV: 0, peakV: 0, rom: 0 };
  const romPx = Math.abs(points[0].y - points[points.length - 1].y);
  const dt = Math.max(0.001, points[points.length - 1].t - points[0].t);
  let peak = 0;
  for (const v of velocities) {
    const speed = scale ? v * scale : v;
    if (speed > peak) peak = speed;
  }
  const rom = scale ? romPx * scale : romPx;
  return { meanV: rom / dt, peakV: peak, rom };
}

function liftStartsAtBottom(lift) {
  return lift === "deadlift";
}

function horizontalTravel(pts, start, end) {
  let minX = pts[start].p.x ?? 0;
  let maxX = minX;
  for (let i = start; i <= end; i += 1) {
    const x = pts[i].p.x ?? minX;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  return maxX - minX;
}

function rackWindow(pts, ys, lift, heightAt, range) {
  if (lift !== "bench" && lift !== "squat") return null;
  const holds = [];
  let start = null;
  let minY = 0;
  let maxY = 0;
  const closeHold = (end) => {
    if (start == null) return;
    const stable = maxY - minY <= Math.max(10, range * 0.12);
    if (stable && pts[end].t - pts[start].t >= 0.22) holds.push({ start, end });
    start = null;
  };
  for (let i = 0; i < pts.length; i += 1) {
    const high = heightAt(ys[i]) >= HIGH_HEIGHT;
    if (high) {
      if (start == null) {
        start = i;
        minY = ys[i];
        maxY = ys[i];
      } else {
        minY = Math.min(minY, ys[i]);
        maxY = Math.max(maxY, ys[i]);
      }
    } else {
      closeHold(i - 1);
    }
  }
  closeHold(pts.length - 1);
  if (holds.length < 2) return null;
  const startIndex = holds[0].start;
  const endIndex = holds[holds.length - 1].end;
  if (endIndex - startIndex < 8) return null;
  return { start: startIndex, end: endIndex };
}

function stableSpan(ys, start, end, range) {
  let minY = ys[start];
  let maxY = ys[start];
  for (let i = start; i <= end; i += 1) {
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  return maxY - minY <= Math.max(14, range * 0.1);
}

function hasSetupDwell(pts, rawYs, bottomI, range) {
  const band = Math.max(14, range * 0.1);
  const floorY = rawYs[bottomI];
  let end = bottomI;
  while (end + 1 < pts.length && rawYs[end + 1] >= floorY - band) end += 1;
  let start = end;
  while (start > 0 && rawYs[start - 1] >= floorY - band) start -= 1;
  for (let i = start; i <= end; i += 1) {
    if (pts[end].t - pts[i].t >= SETUP_DWELL_S && stableSpan(rawYs, i, end, range)) return true;
  }
  return false;
}

function lockoutHoldEnd(pts, ys, lockI, range, heightAt) {
  const band = Math.max(14, range * 0.1);
  const nearLock = (y) => y <= ys[lockI] + band && heightAt(y) >= HIGH_HEIGHT;
  let start = lockI;
  while (start > 0 && nearLock(ys[start - 1])) start -= 1;
  let end = lockI;
  while (end + 1 < pts.length && nearLock(ys[end + 1])) end += 1;
  const held = pts[end].t - pts[start].t >= LOCKOUT_HOLD_S && stableSpan(ys, start, end, range);
  return { end, held };
}

function hipsRiseWithPull(samples, bottomT, lockoutT, wristRom) {
  const hips = (samples || [])
    .filter((sample) => sample.t >= bottomT - 0.05 && sample.t <= lockoutT + 0.05)
    .map((sample) => visiblePoint(sample.hip))
    .filter(Boolean);
  if (hips.length < 4) return true;
  const low = Math.max(...hips.map((p) => p.y));
  const high = Math.min(...hips.map((p) => p.y));
  return low - high >= wristRom * HIP_RISE_FRACTION;
}

function rejectVelocityOutliers(reps) {
  const kept = [];
  for (const rep of reps) {
    if (!kept.length) {
      kept.push(rep);
      continue;
    }
    const reference = median(kept.map((item) => item.meanV));
    if (reference > 0 && rep.meanV > reference * VELOCITY_OUTLIER_RATIO) continue;
    kept.push(rep);
  }
  return kept.map((rep, i) => ({ ...rep, index: i + 1, removed: false }));
}

export function activeReps(reps) {
  return (reps || []).filter((rep) => !rep.removed);
}

export function summarizeReps(reps, options = {}) {
  const active = activeReps(reps);
  const mean = active.length ? active.reduce((sum, rep) => sum + rep.meanV, 0) / active.length : null;
  const peak = active.length ? Math.max(...active.map((rep) => rep.peakV)) : null;
  const rom = active.length ? active.reduce((sum, rep) => sum + rep.rom, 0) / active.length : null;
  return {
    repCount: active.length,
    meanConcentricVelocity: mean,
    peakConcentricVelocity: peak,
    rom,
    reps: active.map((rep, i) => ({
      index: i + 1,
      bottomT: rep.bottomT,
      lockoutT: rep.lockoutT,
      meanV: rep.meanV,
      peakV: rep.peakV,
      rom: rep.rom,
    })),
    metersPerPixel: options.metersPerPixel || null,
  };
}

export function detectReps(samples, lift, options = {}) {
  const scale = options.metersPerPixel || null;
  let pts = (samples || [])
    .map((sample) => {
      const p = trackingPoint(sample, lift);
      return p ? { t: sample.t, y: p.y, p, sample } : null;
    })
    .filter(Boolean);
  if (pts.length < 8) return [];

  let rawYs = pts.map((point) => point.y);
  let ys = smoothByTime(
    pts.map((point) => ({ t: point.t, y: point.y })),
    options.smoothWindowS || SMOOTH_WINDOW_S,
  );
  let sorted = [...ys].sort((a, b) => a - b);
  let topY = percentile(sorted, 0.05);
  let bottomY = percentile(sorted, 0.95);
  let range = bottomY - topY;
  if (!(range >= MIN_RANGE_PX)) return [];

  let heightAt = (y) => (bottomY - y) / range;
  const span = rackWindow(pts, ys, lift, heightAt, range);
  if (span) {
    pts = pts.slice(span.start, span.end + 1);
    rawYs = pts.map((point) => point.y);
    ys = smoothByTime(
      pts.map((point) => ({ t: point.t, y: point.y })),
      options.smoothWindowS || SMOOTH_WINDOW_S,
    );
    sorted = [...ys].sort((a, b) => a - b);
    topY = percentile(sorted, 0.05);
    bottomY = percentile(sorted, 0.95);
    range = bottomY - topY;
    heightAt = (y) => (bottomY - y) / range;
  }
  if (pts.length < 8 || !(range >= MIN_RANGE_PX)) return [];
  const vel = velocitySeries(pts, ys);
  const candidates = [];
  let armed = liftStartsAtBottom(lift) ? heightAt(ys[0]) <= LOW_HEIGHT : false;
  let bottom = null;
  let lastLockoutT = -Infinity;

  if (armed) bottom = { i: 0, t: pts[0].t, y: ys[0] };

  for (let i = 0; i < pts.length; i += 1) {
    const height = heightAt(ys[i]);

    if (height <= LOW_HEIGHT) {
      armed = true;
      if (!bottom || ys[i] >= bottom.y) bottom = { i, t: pts[i].t, y: ys[i] };
      continue;
    }

    if (!armed || !bottom || height < HIGH_HEIGHT) continue;

    let lockI = i;
    let j = i;
    while (j + 1 < pts.length && heightAt(ys[j + 1]) >= HIGH_HEIGHT) {
      j += 1;
      if (ys[j] < ys[lockI]) lockI = j;
    }

    const romPx = bottom.y - ys[lockI];
    const horizontal = horizontalTravel(pts, bottom.i, lockI);
    const verticalOk = lift !== "bench" && lift !== "squat" ? true : romPx >= horizontal;
    const duration = pts[lockI].t - bottom.t;
    const gapOk = bottom.t - lastLockoutT >= MIN_GAP_S;
    const hold = lockoutHoldEnd(pts, ys, lockI, range, heightAt);
    const dwellOk = lift !== "deadlift" || hasSetupDwell(pts, rawYs, bottom.i, range);
    const hipsOk = lift !== "deadlift" || hipsRiseWithPull(samples, bottom.t, pts[lockI].t, romPx);
    if (
      romPx >= range * MIN_ROM_FRACTION &&
      duration >= MIN_REP_S &&
      gapOk &&
      dwellOk &&
      hipsOk &&
      verticalOk &&
      (lift !== "deadlift" || hold.held)
    ) {
      const concentric = [];
      const speeds = [];
      for (let k = bottom.i; k <= lockI; k += 1) {
        concentric.push({ t: pts[k].t, y: ys[k] });
        speeds.push(Math.max(0, vel[k]));
      }
      const metrics = concentricMetrics(concentric, speeds, scale);
      candidates.push({
        index: candidates.length + 1,
        bottomT: bottom.t,
        lockoutT: pts[lockI].t,
        startT: pts[Math.max(0, bottom.i - 1)].t,
        meanV: metrics.meanV,
        peakV: metrics.peakV,
        rom: metrics.rom,
        removed: false,
      });
      lastLockoutT = pts[lockI].t;
    }

    armed = false;
    bottom = null;
    i = Math.max(j, hold.end);
  }

  return rejectVelocityOutliers(candidates);
}
