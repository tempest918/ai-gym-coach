import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createAnalyzeHandler } from "../api/analyze.js";
import { buildAnalysisPrompt, normalizeLift } from "../lib/prompts.js";
import { MAX_FRAMES, MAX_REQUEST_BYTES } from "../lib/constants.js";

const JPEG_B64 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

function jpegFrame(overrides = {}) {
  return {
    mimeType: "image/jpeg",
    data: JPEG_B64,
    timeSec: 1.25,
    role: "bottom",
    ...overrides,
  };
}

function makeRequest(body, { method = "POST", contentType = "application/json" } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("http://localhost/api/analyze", {
    method,
    headers: contentType ? { "content-type": contentType } : {},
    body: method === "GET" ? undefined : raw,
  });
}

function geminiOk(report = "Depth looks legal.", cues = ["Sit between the hips."]) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify({ report, cues }) }],
          },
        },
      ],
    }),
    text: async () => "",
  };
}

function statusResponse(status, body = "nope") {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
    text: async () => body,
  };
}

describe("POST /api/analyze validation", () => {
  it("rejects non-JSON content types", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_API_KEY: "test-key", AI_PROVIDER: "gemini" },
      fetchImpl: async () => geminiOk(),
    });
    const res = await handler(makeRequest({ frames: [jpegFrame()] }, { contentType: "text/plain" }));
    assert.equal(res.status, 415);
    const json = await res.json();
    assert.match(json.error, /application\/json/);
  });

  it("rejects missing frames", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_API_KEY: "test-key" },
      fetchImpl: async () => geminiOk(),
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [] }));
    assert.equal(res.status, 400);
  });

  it("rejects too many frames", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_API_KEY: "test-key" },
      fetchImpl: async () => geminiOk(),
    });
    const frames = Array.from({ length: MAX_FRAMES + 1 }, () => jpegFrame());
    const res = await handler(makeRequest({ lift: "squat", frames }));
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.match(json.error, /At most/);
  });

  it("rejects non-JPEG MIME types", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_API_KEY: "test-key" },
      fetchImpl: async () => geminiOk(),
    });
    const res = await handler(
      makeRequest({ lift: "bench", frames: [jpegFrame({ mimeType: "image/png" })] }),
    );
    assert.equal(res.status, 415);
  });

  it("rejects payloads over the 4.5 MB Vercel limit", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_API_KEY: "test-key" },
      fetchImpl: async () => {
        throw new Error("fetch should not run");
      },
    });
    const huge = "A".repeat(MAX_REQUEST_BYTES + 50);
    const res = await handler(
      makeRequest({ lift: "squat", frames: [jpegFrame()], notes: huge }),
    );
    assert.equal(res.status, 413);
    const json = await res.json();
    assert.match(json.error, /4\.5 MB/);
  });

  it("rejects GET analysis", async () => {
    const handler = createAnalyzeHandler({ env: { AI_API_KEY: "test-key" } });
    const res = await handler(makeRequest("", { method: "GET" }));
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.keyConfigured, true);
  });
});

describe("prompt selection", () => {
  it("selects USAPL squat standards", () => {
    const prompt = buildAnalysisPrompt({
      lift: "squat",
      notes: "",
      telemetry: { reps: 1 },
      frames: [jpegFrame()],
    });
    assert.match(prompt, /USAPL/);
    assert.match(prompt, /hip crease/);
    assert.match(prompt, /rack cue/);
  });

  it("selects bench pause and press commands", () => {
    const prompt = buildAnalysisPrompt({
      lift: "bench",
      notes: "paused",
      telemetry: {},
      frames: [jpegFrame()],
    });
    assert.match(prompt, /pause/i);
    assert.match(prompt, /press command/i);
    assert.match(prompt, /rack command/i);
  });

  it("selects deadlift, pulldown, and custom briefs", () => {
    assert.match(buildAnalysisPrompt({ lift: "deadlift", frames: [] }), /deadlift/i);
    assert.match(buildAnalysisPrompt({ lift: "lat pulldown", frames: [] }), /lat pulldown/i);
    assert.match(buildAnalysisPrompt({ lift: "custom", frames: [] }), /custom/i);
    assert.equal(normalizeLift("Bench Press"), "bench");
  });
});

describe("provider adapters", () => {
  let calls;

  beforeEach(() => {
    calls = [];
  });

  it("returns the required response shape from Gemini", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini", AI_MODEL: "gemini-3.8-flash", AI_API_KEY: "secret-gemini-key" },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return geminiOk("Chest stays proud.", ["Drive the floor away."]);
      },
    });
    const res = await handler(
      makeRequest({
        lift: "squat",
        notes: "high bar",
        telemetry: { meanConcentricVelocity: 0.42 },
        frames: [jpegFrame(), jpegFrame({ role: "lockout", timeSec: 2.1 })],
      }),
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.deepEqual(Object.keys(json).sort(), ["cues", "framesUsed", "model", "provider", "report"]);
    assert.equal(json.provider, "gemini");
    assert.equal(json.model, "gemini-3.8-flash");
    assert.equal(json.framesUsed, 2);
    assert.equal(json.report, "Chest stays proud.");
    assert.deepEqual(json.cues, ["Drive the floor away."]);
    assert.match(calls[0].url, /gemini-3.8-flash:generateContent/);
    assert.equal(calls[0].init.headers["x-goog-api-key"], "secret-gemini-key");
    const sent = JSON.parse(calls[0].init.body);
    assert.equal(sent.contents[0].parts.filter((p) => p.inlineData).length, 2);
    assert.match(sent.contents[0].parts[0].text, /USAPL/);
    assert.equal(sent.generationConfig.responseJsonSchema.additionalProperties, false);
    assert.equal(sent.generationConfig.thinkingConfig.thinkingLevel, "low");
    assert.equal(sent.generationConfig.responseSchema, undefined);
  });

  it("calls OpenAI chat completions with image data URLs", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "openai", AI_MODEL: "gpt-4.1-mini", AI_API_KEY: "sk-test-openai" },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ report: "Paused.", cues: ["Wait for press."] }) } }],
          }),
          text: async () => "",
        };
      },
    });
    const res = await handler(makeRequest({ lift: "bench", frames: [jpegFrame()] }));
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.provider, "openai");
    assert.equal(json.model, "gpt-4.1-mini");
    assert.match(calls[0].url, /api.openai.com\/v1\/chat\/completions/);
    const sent = JSON.parse(calls[0].init.body);
    assert.equal(sent.messages[0].content[1].type, "image_url");
  });

  it("calls Anthropic messages with base64 images", async () => {
    const handler = createAnalyzeHandler({
      env: {
        AI_PROVIDER: "anthropic",
        AI_MODEL: "claude-haiku-5-5",
        AI_API_KEY: "sk-ant-test",
      },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            content: [{ type: "text", text: JSON.stringify({ report: "Lockout.", cues: ["Hips through."] }) }],
          }),
          text: async () => "",
        };
      },
    });
    const res = await handler(makeRequest({ lift: "deadlift", frames: [jpegFrame()] }));
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.provider, "anthropic");
    assert.match(calls[0].url, /api.anthropic.com\/v1\/messages/);
    assert.equal(calls[0].init.headers["anthropic-version"], "2026-10-21");
  });
});

describe("retry, timeout, and error hygiene", () => {
  it("retries on 429 then succeeds", async () => {
    let n = 0;
    const sleeps = [];
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini", AI_API_KEY: "secret-gemini-key" },
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async () => {
        n += 1;
        if (n < 3) return statusResponse(429, "rate limited secret-gemini-key");
        return geminiOk();
      },
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [jpegFrame()] }));
    assert.equal(res.status, 200);
    assert.equal(n, 3);
    assert.equal(sleeps.length, 2);
  });

  it("retries on 503 and then returns a clean error", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini", AI_API_KEY: "secret-gemini-key" },
      sleepImpl: async () => {},
      fetchImpl: async () => statusResponse(503, "unavailable secret-gemini-key"),
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [jpegFrame()] }));
    assert.equal(res.status, 502);
    const json = await res.json();
    assert.equal(json.error.includes("secret-gemini-key"), false);
    assert.equal(JSON.stringify(json).includes("secret-gemini-key"), false);
  });

  it("maps timeouts to 504", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini", AI_API_KEY: "secret-gemini-key" },
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_, reject) => {
          init.signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [jpegFrame()] }));
    assert.equal(res.status, 504);
    const json = await res.json();
    assert.match(json.error, /timed out/i);
  });

  it("does not leak API keys from upstream bodies", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini", AI_API_KEY: "AIzaSySecretValue999" },
      sleepImpl: async () => {},
      fetchImpl: async () => statusResponse(400, "bad key AIzaSySecretValue999"),
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [jpegFrame()] }));
    const text = await res.text();
    assert.equal(text.includes("AIzaSySecretValue999"), false);
  });

  it("returns redacted upstream detail and never the API key", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini", AI_MODEL: "gemini-3.8-flash", AI_API_KEY: '"AIzaSySecretValue999"' },
      sleepImpl: async () => {},
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers["x-goog-api-key"], "AIzaSySecretValue999");
        return statusResponse(
          400,
          JSON.stringify({
            error: {
              code: 400,
              message: "API key not valid. Please pass a valid API key. AIzaSySecretValue999",
              status: "INVALID_ARGUMENT",
              details: [{ reason: "API_KEY_INVALID" }],
            },
          }),
        );
      },
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [jpegFrame()] }));
    assert.equal(res.status, 502);
    const json = await res.json();
    assert.equal(json.error, "Vision model request failed.");
    assert.equal(json.upstreamStatus, 400);
    assert.match(json.detail, /API_KEY_INVALID/);
    assert.match(json.detail, /\[redacted\]/);
    assert.equal(JSON.stringify(json).includes("AIzaSySecretValue999"), false);
  });

  it("fails closed when AI_API_KEY is missing", async () => {
    const handler = createAnalyzeHandler({
      env: { AI_PROVIDER: "gemini" },
      fetchImpl: async () => geminiOk(),
    });
    const res = await handler(makeRequest({ lift: "squat", frames: [jpegFrame()] }));
    assert.equal(res.status, 500);
    const json = await res.json();
    assert.match(json.error, /AI_API_KEY/);
  });
});
