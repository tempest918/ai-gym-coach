import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectReps, summarizeReps } from "../public/reps.js";

const FPS = 30;
const TOP = 120;
const BOTTOM = 420;

function sample(t, y) {
  return { t, wrist: { x: 200, y }, hip: { x: 200, y: y + 40 } };
}

function series(segments) {
  const out = [];
  let t = 0;
  for (const segment of segments) {
    const steps = Math.max(1, Math.round(segment.seconds * FPS));
    for (let i = 0; i < steps; i += 1) {
      const u = steps === 1 ? 1 : i / (steps - 1);
      const y = segment.from + (segment.to - segment.from) * u;
      const wobble = segment.wobble ? Math.sin(i * 1.7) * segment.wobble : 0;
      out.push(sample(t, y + wobble));
      t += 1 / FPS;
    }
  }
  return out;
}

describe("detectReps hysteresis", () => {
  it("counts a deadlift single with a mid-pull stall and a lower/reset as 1", () => {
    const samples = series([
      { seconds: 0.45, from: BOTTOM, to: BOTTOM },
      { seconds: 1.6, from: BOTTOM, to: 280 },
      { seconds: 0.8, from: 280, to: 286, wobble: 8 },
      { seconds: 2.1, from: 286, to: TOP },
      { seconds: 0.5, from: TOP, to: TOP },
      { seconds: 1.3, from: TOP, to: BOTTOM },
      { seconds: 0.8, from: BOTTOM, to: BOTTOM, wobble: 10 },
    ]);
    const reps = detectReps(samples, "deadlift");
    assert.equal(reps.length, 1);
    assert.ok(reps[0].lockoutT > reps[0].bottomT);
    assert.ok(reps[0].lockoutT - reps[0].bottomT > 3);
  });

  it("counts a 3-rep squat as 3", () => {
    const segments = [{ seconds: 0.3, from: TOP, to: TOP }];
    for (let rep = 0; rep < 3; rep += 1) {
      segments.push({ seconds: 0.9, from: TOP, to: BOTTOM });
      segments.push({ seconds: 0.15, from: BOTTOM, to: BOTTOM });
      segments.push({ seconds: 0.8, from: BOTTOM, to: TOP });
      segments.push({ seconds: 0.25, from: TOP, to: TOP });
    }
    const reps = detectReps(series(segments), "squat");
    assert.equal(reps.length, 3);
  });

  it("does not invent reps from noisy jitter", () => {
    const samples = series([
      { seconds: 3, from: 250, to: 250, wobble: 6 },
    ]);
    assert.equal(detectReps(samples, "deadlift").length, 0);
    assert.equal(detectReps(samples, "squat").length, 0);
  });

  it("keeps a 5 s grind single as 1 rep", () => {
    const samples = series([
      { seconds: 0.45, from: BOTTOM, to: BOTTOM },
      { seconds: 5.2, from: BOTTOM, to: TOP, wobble: 5 },
      { seconds: 0.4, from: TOP, to: TOP },
      { seconds: 1.1, from: TOP, to: BOTTOM },
    ]);
    const reps = detectReps(samples, "deadlift");
    assert.equal(reps.length, 1);
    assert.ok(reps[0].lockoutT - reps[0].bottomT >= 4.5);
  });

  it("counts a second deadlift only after the bar returns to the floor and locks out again", () => {
    const samples = series([
      { seconds: 0.45, from: BOTTOM, to: BOTTOM },
      { seconds: 1.2, from: BOTTOM, to: TOP },
      { seconds: 0.3, from: TOP, to: TOP },
      { seconds: 1.0, from: TOP, to: BOTTOM },
      { seconds: 0.45, from: BOTTOM, to: BOTTOM },
      { seconds: 1.2, from: BOTTOM, to: TOP },
      { seconds: 0.3, from: TOP, to: TOP },
    ]);
    assert.equal(detectReps(samples, "deadlift").length, 2);
  });
});

function benchSeries(segments) {
  const out = [];
  let t = 0;
  let x = 180;
  for (const segment of segments) {
    const steps = Math.max(1, Math.round(segment.seconds * FPS));
    for (let i = 0; i < steps; i += 1) {
      const u = steps === 1 ? 1 : i / (steps - 1);
      const y = segment.from + (segment.to - segment.from) * u;
      if (segment.dx) x += segment.dx / steps;
      out.push({ t, bar: { x, y }, wrist: { x, y }, hip: { x, y: y + 30 } });
      t += 1 / FPS;
    }
  }
  return out;
}

describe("bench rack phases", () => {
  it("counts a bench single with unrack drift and rerack as 1", () => {
    const samples = benchSeries([
      { seconds: 0.35, from: TOP, to: TOP },
      { seconds: 0.7, from: TOP, to: TOP, dx: 70 },
      { seconds: 0.3, from: TOP, to: TOP },
      { seconds: 0.8, from: TOP, to: BOTTOM },
      { seconds: 0.2, from: BOTTOM, to: BOTTOM },
      { seconds: 0.7, from: BOTTOM, to: TOP },
      { seconds: 0.35, from: TOP, to: TOP },
      { seconds: 0.7, from: TOP, to: TOP, dx: -70 },
      { seconds: 0.3, from: TOP, to: TOP },
    ]);
    assert.equal(detectReps(samples, "bench").length, 1);
  });

  it("counts a 3-rep bench as 3", () => {
    const segments = [{ seconds: 0.35, from: TOP, to: TOP }];
    for (let rep = 0; rep < 3; rep += 1) {
      segments.push({ seconds: 0.75, from: TOP, to: BOTTOM });
      segments.push({ seconds: 0.18, from: BOTTOM, to: BOTTOM });
      segments.push({ seconds: 0.7, from: BOTTOM, to: TOP });
      segments.push({ seconds: 0.28, from: TOP, to: TOP });
    }
    assert.equal(detectReps(benchSeries(segments), "bench").length, 3);
  });

  it("counts a grinding deadlift single followed by a fast unloaded stand-up as 1", () => {
    const samples = series([
      { seconds: 0.4, from: BOTTOM, to: BOTTOM },
      { seconds: 5.0, from: BOTTOM, to: TOP, wobble: 4 },
      { seconds: 0.4, from: TOP, to: TOP },
      { seconds: 1.2, from: TOP, to: BOTTOM },
      { seconds: 0.45, from: BOTTOM, to: BOTTOM },
      { seconds: 0.7, from: BOTTOM, to: TOP },
      { seconds: 0.3, from: TOP, to: TOP },
    ]);
    const reps = detectReps(samples, "deadlift");
    assert.equal(reps.length, 1);
    assert.ok(reps[0].lockoutT - reps[0].bottomT > 4);
  });

  it("drops low-visibility landmarks instead of tracking them", () => {
    const samples = series([
      { seconds: 0.4, from: BOTTOM, to: BOTTOM },
      { seconds: 1.4, from: BOTTOM, to: TOP },
      { seconds: 0.3, from: TOP, to: TOP },
    ]).map((sample) => ({
      ...sample,
      wrist: { ...sample.wrist, v: 0.2 },
      hip: { ...sample.hip, v: 0.2 },
    }));
    assert.equal(detectReps(samples, "deadlift").length, 0);
  });
});

describe("manual rep exclusion", () => {
  it("recomputes count, mean, peak, and ROM when a rep is removed and restored", () => {
    const segments = [{ seconds: 0.3, from: TOP, to: TOP }];
    for (let rep = 0; rep < 3; rep += 1) {
      segments.push({ seconds: 0.9, from: TOP, to: BOTTOM });
      segments.push({ seconds: 0.15, from: BOTTOM, to: BOTTOM });
      segments.push({ seconds: 0.8, from: BOTTOM, to: TOP });
      segments.push({ seconds: 0.25, from: TOP, to: TOP });
    }
    const reps = detectReps(series(segments), "squat");
    assert.equal(reps.length, 3);
    const before = summarizeReps(reps);
    reps[1].removed = true;
    const removed = summarizeReps(reps);
    assert.equal(removed.repCount, 2);
    assert.equal(removed.reps.length, 2);
    assert.equal(removed.reps.some((rep) => rep.bottomT === reps[1].bottomT), false);
    const expectedMean = (reps[0].meanV + reps[2].meanV) / 2;
    assert.ok(Math.abs(removed.meanConcentricVelocity - expectedMean) < 1e-9);
    assert.equal(removed.peakConcentricVelocity, Math.max(reps[0].peakV, reps[2].peakV));
    reps[1].removed = false;
    const restored = summarizeReps(reps);
    assert.equal(restored.repCount, before.repCount);
    assert.equal(restored.meanConcentricVelocity, before.meanConcentricVelocity);
    assert.equal(restored.rom, before.rom);
  });
});
