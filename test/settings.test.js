import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  displayUnits,
  hintsVisible,
  loadSettings,
  normalizeSettings,
  saveSettings,
} from "../public/settings.js";

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    },
  };
}

describe("settings persistence", () => {
  it("uses defaults when nothing is stored", () => {
    const settings = loadSettings(memoryStorage());
    assert.deepEqual(settings, DEFAULT_SETTINGS);
    assert.equal(settings.showTips, true);
    assert.equal(settings.quality, "full");
    assert.equal(settings.barMode, "auto");
    assert.equal(settings.plateMm, 450);
  });

  it("persists changes under the versioned key and ignores bad values", () => {
    const storage = memoryStorage();
    const saved = saveSettings({ showTips: false, quality: "accurate", plateMm: 25, units: "metric" }, storage);
    assert.equal(saved.showTips, false);
    assert.equal(saved.quality, "accurate");
    assert.equal(saved.plateMm, 450);
    assert.equal(JSON.parse(storage.getItem(SETTINGS_KEY)).version, 1);
    assert.deepEqual(loadSettings(storage), saved);
  });

  it("falls back to defaults when stored JSON is invalid", () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: "{not json" });
    assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  });
});

describe("hint gating", () => {
  it("hides coaching hints when tips are turned off", () => {
    assert.equal(hintsVisible(DEFAULT_SETTINGS), true);
    assert.equal(hintsVisible({ ...DEFAULT_SETTINGS, showTips: false }), false);
    assert.equal(normalizeSettings({ showTips: false }).showTips, false);
  });

  it("keeps pixel units until a clip is calibrated", () => {
    assert.equal(displayUnits(DEFAULT_SETTINGS, false), "px");
    assert.equal(displayUnits(DEFAULT_SETTINGS, true), "metric");
    assert.equal(displayUnits({ ...DEFAULT_SETTINGS, units: "px" }, true), "px");
  });
});
