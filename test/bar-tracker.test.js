import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectPlates, trackBarSeries } from "../public/bar-tracker.js";

function blobFrame(width, height, cx, cy, radius = 6) {
  const gray = new Float32Array(width * height);
  gray.fill(18);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= radius) gray[y * width + x] = 220 - d * 8;
    }
  }
  return { gray, width, height };
}

describe("plate detector", () => {
  it("finds the center and radius of a dark disc", () => {
    const width = 96;
    const height = 96;
    const gray = new Float32Array(width * height);
    gray.fill(190);
    const cx = 41;
    const cy = 37;
    const radius = 16;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (Math.hypot(x - cx, y - cy) <= radius) gray[y * width + x] = 28;
      }
    }
    const plates = detectPlates(gray, width, height);
    assert.ok(plates.length >= 1);
    const plate = plates[0];
    assert.ok(Math.hypot(plate.x - cx, plate.y - cy) < 3, `center ${plate.x},${plate.y}`);
    assert.ok(Math.abs(plate.radius - radius) < 4, `radius ${plate.radius}`);
  });
});

describe("bar tracker", () => {
  it("follows a moving blob within tolerance", () => {
    const frames = [];
    const truth = [];
    for (let i = 0; i < 18; i += 1) {
      const x = 28 + i * 1.5;
      const y = 40 + Math.sin(i / 3) * 6;
      truth.push({ x, y });
      frames.push({ t: i / 30, ...blobFrame(96, 96, x, y) });
    }
    const tracked = trackBarSeries(frames, { x: truth[0].x, y: truth[0].y, radius: 6 });
    for (let i = 0; i < tracked.length; i += 1) {
      assert.ok(tracked[i].x != null, `frame ${i} lost the blob`);
      const err = Math.hypot(tracked[i].x - truth[i].x, tracked[i].y - truth[i].y);
      assert.ok(err < 3.5, `frame ${i} error ${err}`);
    }
  });

  it("holds briefly, then drops the point when the plate disappears", () => {
    const frames = [];
    for (let i = 0; i < 4; i += 1) frames.push({ t: i / 30, ...blobFrame(80, 80, 30, 36) });
    for (let i = 4; i < 12; i += 1) {
      const blank = blobFrame(80, 80, 30, 36);
      blank.gray.fill(18);
      frames.push({ t: i / 30, ...blank });
    }
    const tracked = trackBarSeries(frames, { x: 30, y: 36, radius: 6 });
    assert.ok(tracked[5].x != null);
    assert.equal(tracked[tracked.length - 1].x, null);
  });
});
