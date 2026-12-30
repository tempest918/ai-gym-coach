import { OneEuroFilter } from "./pose-filter.js";

const CONFIDENCE_MIN = 0.52;
const LOST_HOLD_FRAMES = 5;
const TEMPLATE_REFRESH = 0.08;
const SCALES = [0.92, 1, 1.08];

export function toGrayscale(rgba, width, height) {
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) {
    gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return gray;
}

export function downscaleGray(gray, width, height, maxEdge = 180) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const w = Math.max(8, Math.round(width * scale));
  const h = Math.max(8, Math.round(height * scale));
  if (w === width && h === height) return { gray, width, height, scale: 1 };
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(height - 1, Math.round(y / scale));
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(width - 1, Math.round(x / scale));
      out[y * w + x] = gray[sy * width + sx];
    }
  }
  return { gray: out, width: w, height: h, scale };
}

function samplePatch(gray, width, height, cx, cy, radius, scale = 1) {
  const size = radius * 2 + 1;
  const patch = new Float32Array(size * size);
  for (let y = -radius; y <= radius; y += 1) {
    for (let x = -radius; x <= radius; x += 1) {
      const sx = Math.round(cx + x * scale);
      const sy = Math.round(cy + y * scale);
      const inside = sx >= 0 && sy >= 0 && sx < width && sy < height;
      patch[(y + radius) * size + (x + radius)] = inside ? gray[sy * width + sx] : 0;
    }
  }
  return patch;
}

export function nccScore(search, template) {
  const n = template.length;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i += 1) {
    sumA += search[i];
    sumB += template[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i += 1) {
    const a = search[i] - meanA;
    const b = template[i] - meanB;
    num += a * b;
    denA += a * a;
    denB += b * b;
  }
  const den = Math.sqrt(denA * denB);
  return den < 1e-6 ? 0 : num / den;
}

export function createBarTracker(seed, frame) {
  const radius = seed.radius || Math.max(4, Math.round(Math.min(frame.width, frame.height) * 0.045));
  const tracker = {
    x: seed.x,
    y: seed.y,
    radius,
    search: Math.max(radius * 3, Math.round(Math.min(frame.width, frame.height) * 0.16)),
    template: samplePatch(frame.gray, frame.width, frame.height, seed.x, seed.y, radius),
    lost: 0,
    confidence: 1,
    filterX: new OneEuroFilter({ minCutoff: 1.4, beta: 0.35, dCutoff: 1 }),
    filterY: new OneEuroFilter({ minCutoff: 1.4, beta: 0.35, dCutoff: 1 }),
  };
  tracker.filterX.filter(seed.x, seed.t || 0);
  tracker.filterY.filter(seed.y, seed.t || 0);
  return tracker;
}

function bestMatch(tracker, frame) {
  let best = { score: -1, x: tracker.x, y: tracker.y, scale: 1 };
  const x0 = Math.max(tracker.radius, Math.round(tracker.x - tracker.search));
  const x1 = Math.min(frame.width - tracker.radius - 1, Math.round(tracker.x + tracker.search));
  const y0 = Math.max(tracker.radius, Math.round(tracker.y - tracker.search));
  const y1 = Math.min(frame.height - tracker.radius - 1, Math.round(tracker.y + tracker.search));
  for (const scale of SCALES) {
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const patch = samplePatch(frame.gray, frame.width, frame.height, x, y, tracker.radius, scale);
        const score = nccScore(patch, tracker.template);
        if (score > best.score) best = { score, x, y, scale };
      }
    }
  }
  return best;
}

export function trackBarFrame(tracker, frame, timeSec) {
  const match = bestMatch(tracker, frame);
  const jump = Math.hypot(match.x - tracker.x, match.y - tracker.y);
  const maxJump = tracker.search * 0.85;
  if (match.score < CONFIDENCE_MIN || jump > maxJump) {
    tracker.lost += 1;
    tracker.confidence = Math.max(0, match.score);
    if (tracker.lost > LOST_HOLD_FRAMES) return null;
    return { x: tracker.x, y: tracker.y, confidence: tracker.confidence, held: true };
  }

  tracker.lost = 0;
  tracker.confidence = match.score;
  const next = samplePatch(frame.gray, frame.width, frame.height, match.x, match.y, tracker.radius, match.scale);
  for (let i = 0; i < tracker.template.length; i += 1) {
    tracker.template[i] = tracker.template[i] * (1 - TEMPLATE_REFRESH) + next[i] * TEMPLATE_REFRESH;
  }
  tracker.x = tracker.filterX.filter(match.x, timeSec);
  tracker.y = tracker.filterY.filter(match.y, timeSec);
  return { x: tracker.x, y: tracker.y, confidence: match.score, held: false };
}

function sobelMagnitude(gray, width, height) {
  const mag = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx =
        -gray[i - width - 1] + gray[i - width + 1] +
        -2 * gray[i - 1] + 2 * gray[i + 1] +
        -gray[i + width - 1] + gray[i + width + 1];
      const gy =
        -gray[i - width - 1] - 2 * gray[i - width] - gray[i - width + 1] +
        gray[i + width - 1] + 2 * gray[i + width] + gray[i + width + 1];
      mag[i] = Math.hypot(gx, gy);
    }
  }
  return mag;
}

function edgeComponents(mag, width, height, threshold) {
  const seen = new Uint8Array(width * height);
  const components = [];
  const stack = [];
  for (let i = 0; i < mag.length; i += 1) {
    if (seen[i] || mag[i] < threshold) continue;
    const pixels = [];
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const cur = stack.pop();
      pixels.push(cur);
      const x = cur % width;
      const y = (cur - x) / width;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ni = ny * width + nx;
          if (seen[ni] || mag[ni] < threshold) continue;
          seen[ni] = 1;
          stack.push(ni);
        }
      }
    }
    if (pixels.length >= 18) components.push(pixels);
  }
  return components;
}

function fitEllipse(pixels, width) {
  let sx = 0;
  let sy = 0;
  for (const i of pixels) {
    sx += i % width;
    sy += (i - (i % width)) / width;
  }
  const cx = sx / pixels.length;
  const cy = sy / pixels.length;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const i of pixels) {
    const dx = (i % width) - cx;
    const dy = (i - (i % width)) / width - cy;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  xx /= pixels.length;
  yy /= pixels.length;
  xy /= pixels.length;
  const trace = xx + yy;
  const det = Math.sqrt(Math.max(0, (xx - yy) * (xx - yy) + 4 * xy * xy));
  const majorStd = Math.sqrt(Math.max(0, (trace + det) / 2));
  const minorStd = Math.sqrt(Math.max(0, (trace - det) / 2));
  let radial = 0;
  for (const i of pixels) {
    const dx = (i % width) - cx;
    const dy = (i - (i % width)) / width - cy;
    radial += Math.hypot(dx, dy);
  }
  const radius = radial / pixels.length;
  const aspect = majorStd > 0 ? minorStd / majorStd : 0;
  return { x: cx, y: cy, major: radius, minor: radius * aspect, diameter: radius * 2, aspect };
}

export function detectPlates(gray, width, height) {
  const mag = sobelMagnitude(gray, width, height);
  const sorted = [...mag].sort((a, b) => a - b);
  const threshold = Math.max(24, sorted[Math.floor(sorted.length * 0.92)] || 24);
  const plates = [];
  for (const pixels of edgeComponents(mag, width, height, threshold)) {
    const ellipse = fitEllipse(pixels, width);
    if (ellipse.major < 4 || ellipse.aspect < 0.35) continue;
    plates.push({
      ...ellipse,
      radius: ellipse.major,
      score: ellipse.major * ellipse.aspect,
    });
  }
  return plates.sort((a, b) => b.score - a.score);
}

export function pickPlate(plates, wrists = []) {
  if (!plates.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const plate of plates) {
    let proximity = 0;
    if (wrists.length) {
      const dist = Math.min(...wrists.map((wrist) => Math.hypot(plate.x - wrist.x, plate.y - wrist.y)));
      proximity = 1 / (1 + dist / Math.max(8, plate.radius));
    }
    const score = plate.radius * 1.6 + plate.aspect * 8 + proximity * 12;
    if (score > bestScore) {
      bestScore = score;
      best = plate;
    }
  }
  return best;
}

export function calibrationFromPlate(plate, plateMeters = 0.45) {
  if (!plate || plate.aspect < 0.85) {
    return { calibrated: false, approximate: Boolean(plate), metersPerPixel: null, diameterPx: plate?.diameter || null };
  }
  return {
    calibrated: true,
    approximate: false,
    metersPerPixel: plateMeters / plate.diameter,
    diameterPx: plate.diameter,
  };
}

export function trackBarSeries(frames, seed) {
  if (!frames.length) return [];
  const tracker = createBarTracker({ ...seed, t: frames[0].t }, frames[0]);
  return frames.map((frame, index) => {
    if (index === 0) return { t: frame.t, x: seed.x, y: seed.y, confidence: 1 };
    const point = trackBarFrame(tracker, frame, frame.t);
    return point ? { t: frame.t, ...point } : { t: frame.t, x: null, y: null, confidence: 0 };
  });
}
