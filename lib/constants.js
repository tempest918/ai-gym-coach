export const MAX_REQUEST_BYTES = Math.floor(4.5 * 1024 * 1024);
export const MAX_FRAMES = 16;
export const MIN_FRAMES = 1;
export const MAX_FRAME_BYTES = 900 * 1024;
export const MAX_NOTES_CHARS = 2000;
export const ALLOWED_MIME = new Set(["image/jpeg", "image/jpg"]);
export const ALLOWED_LIFTS = new Set([
  "squat",
  "bench",
  "deadlift",
  "lat_pulldown",
  "custom",
]);

export const DEFAULT_PROVIDER = "gemini";
export const DEFAULT_MODELS = {
  gemini: "gemini-3.8-flash",
  openai: "gpt-4.1-mini",
  anthropic: "claude-haiku-5-5",
};

export const UPSTREAM_TIMEOUT_MS = 25_000;
export const MAX_RETRIES = 3;
export const RETRY_STATUSES = new Set([429, 503]);
