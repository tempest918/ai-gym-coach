import {
  DEFAULT_MODELS,
  DEFAULT_PROVIDER,
  MAX_RETRIES,
  RETRY_STATUSES,
  UPSTREAM_TIMEOUT_MS,
} from "./constants.js";
import { RESPONSE_SCHEMA } from "./prompts.js";
import { HttpError, redactSecrets } from "./validate.js";

function sleep(ms, sleepImpl) {
  if (sleepImpl) return sleepImpl(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt) {
  return Math.min(4000, 300 * 2 ** attempt);
}

export function sanitizeApiKey(value) {
  let key = String(value || "").trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  return key;
}

export function resolveProviderConfig(env = process.env) {
  const provider = String(env.AI_PROVIDER || DEFAULT_PROVIDER)
    .trim()
    .toLowerCase();
  if (!DEFAULT_MODELS[provider]) {
    throw new HttpError(500, `Unsupported AI_PROVIDER "${provider}". Use gemini, openai, or anthropic.`);
  }
  const model = String(env.AI_MODEL || DEFAULT_MODELS[provider]).trim();
  const apiKey = sanitizeApiKey(env.AI_API_KEY);
  if (!apiKey) {
    throw new HttpError(500, "AI_API_KEY is not configured on the server.");
  }
  return { provider, model, apiKey };
}

async function fetchWithRetry(url, init, { fetchImpl, timeoutMs, sleepImpl, apiKey }) {
  let lastError;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      if (RETRY_STATUSES.has(response.status) && attempt < MAX_RETRIES - 1) {
        lastError = new HttpError(response.status, `Upstream returned ${response.status}`);
        await sleep(backoffMs(attempt), sleepImpl);
        continue;
      }
      return response;
    } catch (err) {
      if (err?.name === "AbortError") {
        throw new HttpError(504, "Vision model request timed out.");
      }
      lastError = err;
      if (attempt < MAX_RETRIES - 1) {
        await sleep(backoffMs(attempt), sleepImpl);
        continue;
      }
      throw new HttpError(502, "Failed to reach the vision model.");
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new HttpError(502, "Vision model request failed.");
}

function parseModelJson(text) {
  if (!text || typeof text !== "string") {
    throw new HttpError(502, "Vision model returned an empty response.");
  }
  const trimmed = text.trim();
  const unfenced = trimmed
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "");
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(unfenced.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    return { report: unfenced, cues: [] };
  }
}

function normalizeCritique(parsed) {
  const report =
    typeof parsed?.report === "string" && parsed.report.trim()
      ? parsed.report.trim()
      : typeof parsed?.text === "string"
        ? parsed.text.trim()
        : "";
  const cues = Array.isArray(parsed?.cues)
    ? parsed.cues.map((c) => String(c).trim()).filter(Boolean).slice(0, 12)
    : [];
  if (!report) {
    throw new HttpError(502, "Vision model returned no coaching report.");
  }
  return { report, cues };
}

async function readUpstreamError(response, { apiKey, provider, model }) {
  let detail = "";
  try {
    const body = await response.text();
    detail = redactSecrets(body, [apiKey]).slice(0, 1500);
  } catch {
    detail = "";
  }
  const status = response.status >= 400 && response.status < 600 ? response.status : 502;
  const mapped = status === 401 || status === 403 ? 502 : status === 429 ? 429 : status >= 500 ? 502 : 502;
  console.error("Vision model request failed", {
    provider,
    model,
    upstreamStatus: status,
    detail: detail || undefined,
  });
  throw new HttpError(mapped, "Vision model request failed.", {
    upstreamStatus: status,
    detail: detail || undefined,
  });
}

async function callGemini({ prompt, frames, model, apiKey, fetchImpl, timeoutMs, sleepImpl }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const parts = [{ text: prompt }];
  for (const frame of frames) {
    parts.push({
      inlineData: { mimeType: "image/jpeg", data: frame.data },
    });
  }
  const payload = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseMimeType: "application/json",
      // Current Gemini docs recommend JSON Schema via responseJsonSchema.
      // responseSchema is the deprecated OpenAPI subset and does not list additionalProperties.
      responseJsonSchema: RESPONSE_SCHEMA,
      maxOutputTokens: 4096,
      thinkingConfig: { thinkingLevel: "low" },
    },
  };
  const response = await fetchWithRetry(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
    },
    { fetchImpl, timeoutMs, sleepImpl, apiKey },
  );
  if (!response.ok) await readUpstreamError(response, { apiKey, provider: "gemini", model });
  const json = await response.json();
  const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  return normalizeCritique(parseModelJson(text));
}

async function callOpenAI({ prompt, frames, model, apiKey, fetchImpl, timeoutMs, sleepImpl }) {
  const content = [{ type: "text", text: prompt }];
  for (const frame of frames) {
    content.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${frame.data}`, detail: "high" },
    });
  }
  const response = await fetchWithRetry(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content }],
        max_tokens: 4096,
      }),
    },
    { fetchImpl, timeoutMs, sleepImpl, apiKey },
  );
  if (!response.ok) await readUpstreamError(response, { apiKey, provider: "openai", model });
  const json = await response.json();
  const text = json?.choices?.[0]?.message?.content || "";
  return normalizeCritique(parseModelJson(text));
}

async function callAnthropic({ prompt, frames, model, apiKey, fetchImpl, timeoutMs, sleepImpl }) {
  const content = [];
  for (const frame of frames) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: frame.data },
    });
  }
  content.push({ type: "text", text: prompt });
  const response = await fetchWithRetry(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2026-10-21",
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        messages: [{ role: "user", content }],
      }),
    },
    { fetchImpl, timeoutMs, sleepImpl, apiKey },
  );
  if (!response.ok) await readUpstreamError(response, { apiKey, provider: "anthropic", model });
  const json = await response.json();
  const text = Array.isArray(json?.content)
    ? json.content.filter((b) => b.type === "text").map((b) => b.text).join("\n")
    : "";
  return normalizeCritique(parseModelJson(text));
}

const ADAPTERS = {
  gemini: callGemini,
  openai: callOpenAI,
  anthropic: callAnthropic,
};

export async function runVisionAnalysis({
  prompt,
  frames,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  sleepImpl,
}) {
  const { provider, model, apiKey } = resolveProviderConfig(env);
  const adapter = ADAPTERS[provider];
  const critique = await adapter({
    prompt,
    frames,
    model,
    apiKey,
    fetchImpl,
    timeoutMs,
    sleepImpl,
  });
  return { ...critique, model, provider };
}
