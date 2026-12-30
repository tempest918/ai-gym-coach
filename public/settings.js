export const SETTINGS_KEY = "ai-gym-coach-settings-v1";

export const DEFAULT_SETTINGS = {
  version: 1,
  showTips: true,
  showWrist: true,
  showHip: true,
  showPose: true,
  showTrail: true,
  quality: "full",
  barMode: "auto",
  plateMm: 450,
  units: "metric",
};

const QUALITIES = new Set(["fast", "full", "accurate"]);
const BAR_MODES = new Set(["auto", "wrists"]);
const UNITS = new Set(["metric", "px"]);

export function normalizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const plateMm = Number(input.plateMm);
  return {
    version: 1,
    showTips: input.showTips !== false,
    showWrist: input.showWrist !== false,
    showHip: input.showHip !== false,
    showPose: input.showPose !== false,
    showTrail: input.showTrail !== false,
    quality: QUALITIES.has(input.quality) ? input.quality : DEFAULT_SETTINGS.quality,
    barMode: BAR_MODES.has(input.barMode) ? input.barMode : DEFAULT_SETTINGS.barMode,
    plateMm: Number.isFinite(plateMm) && plateMm >= 100 && plateMm <= 1000 ? plateMm : DEFAULT_SETTINGS.plateMm,
    units: UNITS.has(input.units) ? input.units : DEFAULT_SETTINGS.units,
  };
}

export function loadSettings(storage = globalThis.localStorage) {
  try {
    return normalizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY) || "null"));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  const next = normalizeSettings(settings);
  storage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export function hintsVisible(settings) {
  return normalizeSettings(settings).showTips;
}

export function displayUnits(settings, calibrated) {
  if (!calibrated) return "px";
  return normalizeSettings(settings).units === "px" ? "px" : "metric";
}
