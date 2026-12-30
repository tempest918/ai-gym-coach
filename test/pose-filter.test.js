import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  OneEuroFilter,
  gateLandmarks,
  pickPrimaryPose,
  rejectOutliers,
  stabilizeScan,
  trackingQuality,
  wristMidpoint,
} from "../public/pose-filter.js";

function landmark(x, y, visibility = 1) {
  return { x, y, z: 0, visibility };
}

function body(overrides = {}) {
  const landmarks = Array.from({ length: 33 }, () => landmark(0.5, 0.5, 0));
  landmarks[11] = landmark(0.42, 0.32);
  landmarks[12] = landmark(0.58, 0.32);
  landmarks[15] = landmark(0.4, 0.55);
  landmarks[16] = landmark(0.6, 0.55);
  landmarks[23] = landmark(0.45, 0.62);
  landmarks[24] = landmark(0.55, 0.62);
  for (const [index, value] of Object.entries(overrides)) landmarks[index] = value;
  return landmarks;
}

describe("pose filtering", () => {
  it("smooths a noisy stationary signal with a One Euro filter", () => {
    const filter = new OneEuroFilter({ minCutoff: 1, beta: 0.2, dCutoff: 1 });
    const raw = [];
    const filtered = [];
    for (let i = 0; i < 30; i += 1) {
      const value = 0.5 + (i % 2 === 0 ? 0.04 : -0.04);
      raw.push(value);
      filtered.push(filter.filter(value, i / 30));
    }
    const variance = (values) => {
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
    };
    assert.ok(variance(filtered.slice(5)) < variance(raw.slice(5)) * 0.5);
  });

  it("holds a briefly missing landmark, then hides it", () => {
    const visible = body();
    let previous = visible;
    let holds = null;
    const hidden = body({ 15: landmark(0.1, 0.1, 0.1) });
    for (let i = 0; i < 4; i += 1) {
      const gated = gateLandmarks(hidden, previous, holds);
      holds = gated.holdCounts;
      previous = gated.landmarks;
      assert.equal(gated.landmarks[15].visibility >= 0.5, true);
      assert.equal(gated.landmarks[15].x, 0.4);
    }
    const dropped = gateLandmarks(hidden, previous, holds);
    assert.equal(dropped.landmarks[15].visibility, 0);
  });

  it("rejects a landmark jump larger than a fraction of torso length", () => {
    const previous = body();
    const jumped = body({ 15: landmark(0.95, 0.05) });
    const cleaned = rejectOutliers(jumped, previous, 0.3);
    assert.equal(cleaned[15].x, previous[15].x);
    assert.equal(cleaned[15].y, previous[15].y);
  });

  it("locks onto the larger, more central person", () => {
    const lifter = body();
    const spotter = body().map((lm) => ({ ...lm, x: lm.x * 0.25 + 0.75, y: lm.y * 0.25 + 0.05 }));
    const picked = pickPrimaryPose([spotter, lifter]);
    assert.equal(picked.landmarks[11].x, lifter[11].x);
  });

  it("uses the visible wrist when the other wrist is occluded", () => {
    const landmarks = body({ 16: landmark(0.9, 0.2, 0.1) });
    const wrist = wristMidpoint(landmarks);
    assert.equal(wrist.x, 0.4);
    assert.equal(wrist.y, 0.55);
  });

  it("interpolates a short gap and reports tracking quality", () => {
    const frames = [0, 1, 2, 3].map((i) => ({
      t: i / 30,
      landmarks: i === 1 || i === 2 ? body({ 15: landmark(0.2, 0.2, 0.05) }) : body(),
    }));
    const stable = stabilizeScan(frames);
    assert.ok(stable[1].landmarks[15].visibility >= 0.5);
    assert.ok(stable[1].landmarks[15].x > 0.3);
    assert.ok(trackingQuality(stable) > 0.9);
  });
});
