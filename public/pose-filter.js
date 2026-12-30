export const VISIBILITY_MIN = 0.5;
export const HOLD_FRAMES = 4;
export const MAX_GAP_FRAMES = 3;
export const OUTLIER_TORSO_FRACTION = 0.55;

export const POSE_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
];

const TORSO = [11, 12, 23, 24];

export function landmarkVisibility(landmark) {
  if (!landmark) return 0;
  const visibility = landmark.visibility ?? landmark.presence ?? 1;
  return Number.isFinite(visibility) ? visibility : 0;
}

export function isVisible(landmark, minVisibility = VISIBILITY_MIN) {
  return Boolean(landmark) && landmarkVisibility(landmark) >= minVisibility;
}

function alpha(cutoff, dt) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / Math.max(dt, 1e-3));
}

export class OneEuroFilter {
  constructor({ minCutoff = 1.2, beta = 0.4, dCutoff = 1 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }

  reset() {
    this.time = null;
    this.value = null;
    this.derivative = 0;
  }

  filter(value, timeSec) {
    if (this.time == null || timeSec <= this.time) {
      this.time = timeSec;
      this.value = value;
      this.derivative = 0;
      return value;
    }
    const dt = timeSec - this.time;
    const rawDerivative = (value - this.value) / dt;
    const dAlpha = alpha(this.dCutoff, dt);
    this.derivative = dAlpha * rawDerivative + (1 - dAlpha) * this.derivative;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.derivative);
    const vAlpha = alpha(cutoff, dt);
    this.value = vAlpha * value + (1 - vAlpha) * this.value;
    this.time = timeSec;
    return this.value;
  }
}

function midpoint(a, b) {
  if (!a && !b) return null;
  if (!a) return { x: b.x, y: b.y };
  if (!b) return { x: a.x, y: a.y };
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function torsoLength(landmarks) {
  if (!landmarks) return 0;
  const shoulder = midpoint(
    isVisible(landmarks[11]) ? landmarks[11] : null,
    isVisible(landmarks[12]) ? landmarks[12] : null,
  );
  const hip = midpoint(
    isVisible(landmarks[23]) ? landmarks[23] : null,
    isVisible(landmarks[24]) ? landmarks[24] : null,
  );
  if (!shoulder || !hip) return 0;
  return Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
}

function poseBounds(landmarks) {
  const visible = (landmarks || []).filter((lm) => isVisible(lm));
  if (!visible.length) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const lm of visible) {
    minX = Math.min(minX, lm.x);
    minY = Math.min(minY, lm.y);
    maxX = Math.max(maxX, lm.x);
    maxY = Math.max(maxY, lm.y);
  }
  return {
    area: Math.max(0.001, (maxX - minX) * (maxY - minY)),
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

export function pickPrimaryPose(landmarkSets, previousCenter = null) {
  const poses = (landmarkSets || []).filter((set) => Array.isArray(set) && set.length);
  if (!poses.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const landmarks of poses) {
    const bounds = poseBounds(landmarks);
    if (!bounds) continue;
    const centerDist = Math.hypot(bounds.cx - 0.5, bounds.cy - 0.5);
    const continuity = previousCenter
      ? Math.hypot(bounds.cx - previousCenter.x, bounds.cy - previousCenter.y)
      : centerDist;
    const score = bounds.area * 2.2 + (1 - centerDist) + (previousCenter ? 1 - continuity : 0);
    if (score > bestScore) {
      bestScore = score;
      best = { landmarks, center: { x: bounds.cx, y: bounds.cy } };
    }
  }
  return best;
}

function cloneLandmark(landmark, x, y, visibility) {
  return {
    x,
    y,
    z: landmark?.z ?? 0,
    visibility,
    presence: landmark?.presence ?? visibility,
  };
}

export function gateLandmarks(landmarks, previous, holdCounts, minVisibility = VISIBILITY_MIN) {
  const next = [];
  const holds = holdCounts ? [...holdCounts] : Array(landmarks.length).fill(0);
  for (let i = 0; i < landmarks.length; i += 1) {
    const landmark = landmarks[i];
    if (isVisible(landmark, minVisibility)) {
      holds[i] = 0;
      next.push(cloneLandmark(landmark, landmark.x, landmark.y, landmarkVisibility(landmark)));
      continue;
    }
    const held = previous?.[i];
    if (held && isVisible(held, minVisibility) && holds[i] < HOLD_FRAMES) {
      holds[i] += 1;
      next.push(cloneLandmark(held, held.x, held.y, held.visibility));
      continue;
    }
    holds[i] = HOLD_FRAMES;
    next.push(cloneLandmark(landmark, landmark?.x ?? 0, landmark?.y ?? 0, 0));
  }
  return { landmarks: next, holdCounts: holds };
}

export function rejectOutliers(landmarks, previous, torso) {
  if (!previous) return landmarks.map((lm) => ({ ...lm }));
  const limit = Math.max(0.04, (torso || 0.18) * OUTLIER_TORSO_FRACTION);
  return landmarks.map((landmark, i) => {
    const prev = previous[i];
    if (!isVisible(landmark) || !isVisible(prev)) return { ...landmark };
    const jump = Math.hypot(landmark.x - prev.x, landmark.y - prev.y);
    if (jump <= limit) return { ...landmark };
    return cloneLandmark(prev, prev.x, prev.y, prev.visibility);
  });
}

export function interpolateGaps(frames, maxGap = MAX_GAP_FRAMES) {
  const out = frames.map((frame) => ({
    t: frame.t,
    landmarks: frame.landmarks.map((lm) => ({ ...lm })),
  }));
  if (!out.length) return out;
  const count = out[0].landmarks.length;
  for (let i = 0; i < count; i += 1) {
    let last = -1;
    for (let f = 0; f < out.length; f += 1) {
      if (!isVisible(out[f].landmarks[i])) continue;
      if (last >= 0 && f - last - 1 > 0 && f - last - 1 <= maxGap) {
        const a = out[last].landmarks[i];
        const b = out[f].landmarks[i];
        for (let g = last + 1; g < f; g += 1) {
          const u = (g - last) / (f - last);
          out[g].landmarks[i] = cloneLandmark(
            a,
            a.x + (b.x - a.x) * u,
            a.y + (b.y - a.y) * u,
            Math.min(landmarkVisibility(a), landmarkVisibility(b)),
          );
        }
      }
      last = f;
    }
  }
  return out;
}

function filterSeries(frames) {
  const filters = [];
  return frames.map((frame) => ({
    t: frame.t,
    landmarks: frame.landmarks.map((landmark, i) => {
      if (!filters[i]) filters[i] = { x: new OneEuroFilter(), y: new OneEuroFilter() };
      if (!isVisible(landmark)) {
        filters[i].x.reset();
        filters[i].y.reset();
        return { ...landmark, visibility: 0 };
      }
      return cloneLandmark(
        landmark,
        filters[i].x.filter(landmark.x, frame.t),
        filters[i].y.filter(landmark.y, frame.t),
        landmarkVisibility(landmark),
      );
    }),
  }));
}

export function stabilizeScan(frames) {
  const gated = [];
  let previous = null;
  let holds = null;
  for (const frame of frames) {
    const gatedFrame = gateLandmarks(frame.landmarks || [], previous, holds);
    holds = gatedFrame.holdCounts;
    const torso = torsoLength(gatedFrame.landmarks) || torsoLength(previous);
    const cleaned = rejectOutliers(gatedFrame.landmarks, previous, torso);
    gated.push({ t: frame.t, landmarks: cleaned });
    previous = cleaned;
  }
  return filterSeries(interpolateGaps(gated));
}

export function createLiveStabilizer() {
  let previous = null;
  let holds = null;
  let lastTime = null;
  const filters = [];

  return {
    reset() {
      previous = null;
      holds = null;
      lastTime = null;
      for (const pair of filters) {
        pair?.x.reset();
        pair?.y.reset();
      }
    },
    push(landmarks, timeSec) {
      if (!landmarks) return null;
      if (lastTime != null && timeSec + 1e-4 < lastTime) this.reset();
      const gated = gateLandmarks(landmarks, previous, holds);
      holds = gated.holdCounts;
      const cleaned = rejectOutliers(gated.landmarks, previous, torsoLength(gated.landmarks) || torsoLength(previous));
      const filtered = cleaned.map((landmark, i) => {
        if (!filters[i]) filters[i] = { x: new OneEuroFilter(), y: new OneEuroFilter() };
        if (!isVisible(landmark)) {
          filters[i].x.reset();
          filters[i].y.reset();
          return { ...landmark, visibility: 0 };
        }
        return cloneLandmark(
          landmark,
          filters[i].x.filter(landmark.x, timeSec),
          filters[i].y.filter(landmark.y, timeSec),
          landmarkVisibility(landmark),
        );
      });
      previous = filtered;
      lastTime = timeSec;
      return filtered;
    },
  };
}

function visiblePair(landmarks, left, right) {
  const a = isVisible(landmarks?.[left]) ? landmarks[left] : null;
  const b = isVisible(landmarks?.[right]) ? landmarks[right] : null;
  return midpoint(a, b);
}

export function wristMidpoint(landmarks) {
  return visiblePair(landmarks, 15, 16);
}

export function hipMidpoint(landmarks) {
  return visiblePair(landmarks, 23, 24);
}

export function toPixelPoint(point, width, height) {
  if (!point) return null;
  return { x: point.x * width, y: point.y * height, v: 1 };
}

export function trackingQuality(frames) {
  if (!frames.length) return 0;
  let good = 0;
  for (const frame of frames) {
    const landmarks = frame.landmarks || [];
    const visibleTorso = TORSO.filter((index) => isVisible(landmarks[index])).length;
    if (visibleTorso >= 3) good += 1;
  }
  return good / frames.length;
}

export function trackingHint(lift, quality) {
  if (quality >= 0.6) return "";
  if (lift === "bench") return "Arm tracking is weak on this bench angle. The scan will track the plate automatically; film from the side if the plate is hidden.";
  return "Tracking is weak. Film side-on at roughly hip height with the whole body in frame.";
}
