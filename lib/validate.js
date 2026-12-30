import {
  ALLOWED_LIFTS,
  ALLOWED_MIME,
  MAX_FRAME_BYTES,
  MAX_FRAMES,
  MAX_NOTES_CHARS,
  MAX_REQUEST_BYTES,
  MIN_FRAMES,
} from "./constants.js";
import { normalizeLift } from "./prompts.js";

export class HttpError extends Error {
  constructor(status, message, extras = {}) {
    super(message);
    this.status = status;
    this.extras = extras;
  }
}

export function jsonByteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function decodeBase64Payload(data) {
  if (typeof data !== "string" || !data) {
    throw new HttpError(400, "Each frame must include base64 image data.");
  }
  const cleaned = data.includes(",") ? data.slice(data.indexOf(",") + 1) : data;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(cleaned)) {
    throw new HttpError(400, "Frame data is not valid base64.");
  }
  let buf;
  try {
    buf = Buffer.from(cleaned.replace(/\s+/g, ""), "base64");
  } catch {
    throw new HttpError(400, "Frame data is not valid base64.");
  }
  if (!buf.length) {
    throw new HttpError(400, "Frame data decoded to an empty image.");
  }
  return { cleaned: cleaned.replace(/\s+/g, ""), buf };
}

function assertJpeg(buf) {
  if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new HttpError(415, "Frames must be JPEG images.");
  }
}

export function validateAnalyzeBody(body, rawBytes) {
  if (typeof rawBytes === "number" && rawBytes > MAX_REQUEST_BYTES) {
    throw new HttpError(
      413,
      `Request is ${rawBytes} bytes, over Vercel's 4.5 MB limit. Reduce frames or JPEG quality.`,
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "JSON body must be an object.");
  }

  const encodedSize = jsonByteLength(body);
  if (encodedSize > MAX_REQUEST_BYTES) {
    throw new HttpError(
      413,
      `Request is ${encodedSize} bytes, over Vercel's 4.5 MB limit. Reduce frames or JPEG quality.`,
    );
  }

  const liftRaw = body.lift ?? body.preset ?? "custom";
  if (typeof liftRaw !== "string") {
    throw new HttpError(400, "lift must be a string.");
  }
  const lift = normalizeLift(liftRaw);
  if (!ALLOWED_LIFTS.has(lift) && lift !== "custom") {
    throw new HttpError(400, "Unknown lift preset.");
  }

  if (body.notes != null) {
    if (typeof body.notes !== "string") {
      throw new HttpError(400, "notes must be a string.");
    }
    if (body.notes.length > MAX_NOTES_CHARS) {
      throw new HttpError(400, `notes must be <= ${MAX_NOTES_CHARS} characters.`);
    }
  }

  if (body.telemetry != null && (typeof body.telemetry !== "object" || Array.isArray(body.telemetry))) {
    throw new HttpError(400, "telemetry must be an object.");
  }

  if (!Array.isArray(body.frames)) {
    throw new HttpError(400, "frames must be an array of JPEG keyframes.");
  }
  if (body.frames.length < MIN_FRAMES) {
    throw new HttpError(400, "At least one keyframe is required.");
  }
  if (body.frames.length > MAX_FRAMES) {
    throw new HttpError(400, `At most ${MAX_FRAMES} keyframes are allowed.`);
  }

  const frames = body.frames.map((frame, index) => {
    if (!frame || typeof frame !== "object") {
      throw new HttpError(400, `Frame ${index + 1} is invalid.`);
    }
    const mime = String(frame.mimeType || frame.mime || "image/jpeg").toLowerCase();
    if (!ALLOWED_MIME.has(mime)) {
      throw new HttpError(415, `Frame ${index + 1} MIME type must be image/jpeg.`);
    }
    const { cleaned, buf } = decodeBase64Payload(frame.data || frame.base64 || "");
    if (buf.length > MAX_FRAME_BYTES) {
      throw new HttpError(413, `Frame ${index + 1} exceeds the per-frame size limit.`);
    }
    assertJpeg(buf);
    return {
      mimeType: "image/jpeg",
      data: cleaned,
      timeSec: typeof frame.timeSec === "number" ? frame.timeSec : null,
      role: typeof frame.role === "string" ? frame.role.slice(0, 40) : "sample",
    };
  });

  return {
    lift,
    notes: typeof body.notes === "string" ? body.notes : "",
    telemetry: body.telemetry && typeof body.telemetry === "object" ? body.telemetry : {},
    frames,
    requestBytes: encodedSize,
  };
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (secret && typeof secret === "string" && secret.length >= 6) {
      out = out.split(secret).join("[redacted]");
    }
  }
  out = out.replace(/AIza[0-9A-Za-z_-]{10,}/g, "[redacted]");
  out = out.replace(/sk-[A-Za-z0-9_-]{10,}/g, "[redacted]");
  out = out.replace(/sk-ant-[A-Za-z0-9_-]{10,}/g, "[redacted]");
  return out;
}
