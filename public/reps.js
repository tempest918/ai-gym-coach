const SMOOTH_WINDOW_S = 0.2;
const LOW_HEIGHT = 0.3;
const HIGH_HEIGHT = 0.7;
const MIN_ROM_FRACTION = 0.6;
const MIN_REP_S = 0.35;
const MIN_GAP_S = 0.45;
const MIN_RANGE_PX = 12;

export function trackingPoint(sample, lift) {
  if (!sample) return null;
  if (sample.p) return sample.p;
  if (lift === "squat") return sample.hip || sample.wrist || null;
  if (lift === "lat_pulldown" || lift === "bench") return sample.wrist || sample.hip || null;
  return sample.wrist || sample.hip || null;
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

function concentricMetrics(points, scale) {
  if (points.length < 2) return { meanV: 0, peakV: 0, rom: 0 };
  let peak = 0;
  const romPx = Math.abs(points[0].y - points[points.length - 1].y);
  const dt = Math.max(0.001, points[points.length - 1].t - points[0].t);
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.abs(points[i].y - points[i - 1].y);
    const step = Math.max(0.001, points[i].t - points[i - 1].t);
    const v = (scale ? d * scale : d) / step;
    if (v > peak) peak = v;
  }
  const rom = scale ? romPx * scale : romPx;
  return { meanV: rom / dt, peakV: peak, rom };
}

function liftStartsAtBottom(lift) {
  return lift === "deadlift";
}

export function detectReps(samples, lift, options = {}) {
  const scale = options.metersPerPixel || null;
  const pts = (samples || [])
    .map((sample) => {
      const p = trackingPoint(sample, lift);
      return p ? { t: sample.t, y: p.y, p } : null;
    })
    .filter(Boolean);
  if (pts.length < 8) return [];

  const ys = smoothByTime(pts, options.smoothWindowS || SMOOTH_WINDOW_S);
  const sorted = [...ys].sort((a, b) => a - b);
  const topY = percentile(sorted, 0.05);
  const bottomY = percentile(sorted, 0.95);
  const range = bottomY - topY;
  if (!(range >= MIN_RANGE_PX)) return [];

  const heightAt = (y) => (bottomY - y) / range;
  const reps = [];
  let armed = liftStartsAtBottom(lift) ? heightAt(ys[0]) <= LOW_HEIGHT : false;
  let bottom = null;
  let lastLockoutT = -Infinity;

  if (armed) {
    bottom = { i: 0, t: pts[0].t, y: ys[0] };
  }

  for (let i = 0; i < pts.length; i += 1) {
    const height = heightAt(ys[i]);

    if (height <= LOW_HEIGHT) {
      armed = true;
      if (!bottom || ys[i] >= bottom.y) {
        bottom = { i, t: pts[i].t, y: ys[i] };
      }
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
    const duration = pts[lockI].t - bottom.t;
    const gapOk = bottom.t - lastLockoutT >= MIN_GAP_S;
    if (romPx >= range * MIN_ROM_FRACTION && duration >= MIN_REP_S && gapOk) {
      const concentric = [];
      for (let k = bottom.i; k <= lockI; k += 1) {
        concentric.push({ t: pts[k].t, y: ys[k] });
      }
      const metrics = concentricMetrics(concentric, scale);
      reps.push({
        index: reps.length + 1,
        bottomT: bottom.t,
        lockoutT: pts[lockI].t,
        startT: pts[Math.max(0, bottom.i - 1)].t,
        meanV: metrics.meanV,
        peakV: metrics.peakV,
        rom: metrics.rom,
      });
      lastLockoutT = pts[lockI].t;
    }

    armed = false;
    bottom = null;
    i = j;
  }

  return reps;
}
