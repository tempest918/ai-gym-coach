import { buildAnalysisPrompt } from "../lib/prompts.js";
import { runVisionAnalysis, sanitizeApiKey } from "../lib/providers.js";
import { HttpError, redactSecrets, validateAnalyzeBody } from "../lib/validate.js";

export const config = {
  runtime: "nodejs",
  maxDuration: 30,
};

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function publicError(err, apiKey) {
  if (err instanceof HttpError) {
    const payload = { error: redactSecrets(err.message, [apiKey]) };
    if (err.extras?.upstreamStatus) payload.upstreamStatus = err.extras.upstreamStatus;
    if (err.extras?.detail) payload.detail = redactSecrets(err.extras.detail, [apiKey]);
    return jsonResponse(err.status, payload);
  }
  return jsonResponse(500, { error: "Unexpected server error." });
}

export function createAnalyzeHandler(deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const timeoutMs = deps.timeoutMs;
  const sleepImpl = deps.sleepImpl;

  return async function handleAnalyze(request) {
    const apiKey = sanitizeApiKey(env.AI_API_KEY);
    try {
      if (request.method === "GET") {
        return jsonResponse(200, {
          ok: true,
          service: "ai-gym-coach",
          provider: String(env.AI_PROVIDER || "gemini"),
          model: String(env.AI_MODEL || "gemini-3.8-flash"),
          keyConfigured: Boolean(apiKey),
        });
      }
      if (request.method !== "POST") {
        return jsonResponse(405, { error: "Use POST /api/analyze." });
      }

      const contentType = request.headers.get("content-type") || "";
      if (!contentType.toLowerCase().includes("application/json")) {
        throw new HttpError(415, "Content-Type must be application/json.");
      }

      const raw = await request.text();
      const rawBytes = Buffer.byteLength(raw, "utf8");
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "Request body must be valid JSON.");
      }

      const validated = validateAnalyzeBody(body, rawBytes);
      const prompt = buildAnalysisPrompt(validated);
      const result = await runVisionAnalysis({
        prompt,
        frames: validated.frames,
        env,
        fetchImpl,
        timeoutMs,
        sleepImpl,
      });

      return jsonResponse(200, {
        report: result.report,
        cues: result.cues,
        model: result.model,
        provider: result.provider,
        framesUsed: validated.frames.length,
      });
    } catch (err) {
      return publicError(err, apiKey);
    }
  };
}

const defaultHandler = createAnalyzeHandler();

export async function POST(request) {
  return defaultHandler(request);
}

export async function GET(request) {
  return defaultHandler(request);
}

export default {
  fetch(request) {
    return defaultHandler(request);
  },
};

export { buildAnalysisPrompt, validateAnalyzeBody };
