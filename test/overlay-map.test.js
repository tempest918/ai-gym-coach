import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clientPointToVideoPixel,
  containContentBox,
  videoPixelToContent,
} from "../public/overlay-map.js";

describe("overlay content mapping", () => {
  it("fills the element when aspect ratios match", () => {
    const box = containContentBox(360, 640, 720, 1280);
    assert.equal(box.offsetX, 0);
    assert.equal(box.offsetY, 0);
    assert.equal(box.width, 360);
    assert.equal(box.height, 640);
  });

  it("pillarboxes a portrait video inside a wider element", () => {
    const box = containContentBox(400, 400, 720, 1280);
    assert.equal(box.height, 400);
    assert.equal(box.width, 225);
    assert.equal(box.offsetX, 87.5);
    assert.equal(box.offsetY, 0);
  });

  it("letterboxes a landscape video inside a taller element", () => {
    const box = containContentBox(400, 400, 1280, 720);
    assert.equal(box.width, 400);
    assert.equal(box.height, 225);
    assert.equal(box.offsetX, 0);
    assert.equal(box.offsetY, 87.5);
  });

  it("maps video pixels onto the content box", () => {
    const mapped = videoPixelToContent(360, 640, 720, 1280, 360, 640);
    assert.equal(mapped.x, 180);
    assert.equal(mapped.y, 320);
  });

  it("maps a content-box click back to video pixels", () => {
    const point = clientPointToVideoPixel(
      150,
      220,
      { left: 50, top: 20, width: 200, height: 400 },
      720,
      1280,
    );
    assert.equal(point.x, 360);
    assert.equal(point.y, 640);
  });
});
