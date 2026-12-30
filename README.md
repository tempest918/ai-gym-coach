# AI Gym Coach

A local-first lifting video coach: upload a clip, get a MediaPipe pose overlay with bar/hip velocity telemetry, then send compressed keyframes to a serverless proxy for an AI form critique.

The browser never sees an API key. `/api/analyze` holds `AI_API_KEY` and talks to the vision provider.

## Why Gemini 3.8 Flash

Gemini 2.5 Flash was a reasonable many-image default, but it is deprecated. Google now routes `gemini-2.5-flash` to `gemini-3.5-flash-lite`.

This app defaults to **`gemini-3.8-flash`** because form critique is a quality-sensitive vision task: squat depth, bench pause, lockout, and bar path have to be judged across several JPEG keyframes, not captioned. Flash-class latency still fits Vercel's 30s function budget, and a typical 8–16 frame request is cheap even after Gemini 3.8 Flash list prices step up on 1 Jan 2027.

If you want the cheapest current Flash-Lite successor to 2.5 Flash, set `AI_MODEL=gemini-3.5-flash-lite`. For a stronger Gemini 4 pass, set `AI_MODEL=gemini-helium`. OpenAI and Anthropic adapters are included if you switch `AI_PROVIDER`.

## Setup

1. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Copy env vars:

```bash
cp .env.example .env.local
```

3. Put the key in `.env.local`:

```
AI_PROVIDER=gemini
AI_MODEL=gemini-3.8-flash
AI_API_KEY=your-gemini-api-key
```

4. Install and run locally:

```bash
npm install
npx vercel dev
```

`npm run dev` is the same `vercel dev` command. For a no-Vercel smoke server:

```bash
AI_API_KEY=... npm start
```

Then open `http://localhost:3000`.

## Using the app

1. Upload a phone or gym clip. Portrait video is fine.
2. Trim the working set, step frames, and play at 0.25x / 0.5x / 1x.
3. Scan the clip so MediaPipe PoseLandmarker can track the body.
4. Optional: pause and tap both edges of a 450 mm plate to calibrate pixels to meters.
5. Review auto-detected reps, mean/peak concentric velocity, and ROM. Jump to the best or worst rep.
6. Run **AI form critique**. The client extracts JPEG keyframes (≤768 px long edge, quality 0.7), prefers rep bottoms, mid-concentric, and lockouts, and refuses to send a body over Vercel's 4.5 MB request limit.
7. Export an annotated WebM, copy the summary, or reopen a past report from history (IndexedDB, with a `localStorage` fallback).

Wrist tracking is the bar-path proxy for bench, deadlift, and pulldown. Squat reps and ROM use hip tracking.

## Tests

```bash
npm test
```

The suite mocks `fetch` and covers validation failures, the 4.5 MB limit, lift-specific prompts, 429/503 retries, timeouts, and the `{ report, cues, model, provider, framesUsed }` response shape.

## Vercel environment variables

Set these on the Vercel project (Production and Preview):

| Name | Example | Notes |
| --- | --- | --- |
| `AI_PROVIDER` | `gemini` | `gemini`, `openai`, or `anthropic` |
| `AI_MODEL` | `gemini-3.8-flash` | Optional; each provider has a default |
| `AI_API_KEY` | `...` | Server-only. Never prefix with `NEXT_PUBLIC_` or put it in frontend code |

## GitHub Actions deploy

`.github/workflows/deploy.yml` builds and deploys through the Vercel CLI. Add these **repository secrets**:

| Secret | Purpose |
| --- | --- |
| `VERCEL_TOKEN` | Vercel access token with deploy rights |
| `VERCEL_ORG_ID` | Vercel team/user ID |

The workflow intentionally omits `VERCEL_PROJECT_ID`. On the first run, `vercel pull --yes` auto-links/provisions the project.

Until those two secrets exist, the first Actions run on `main` is expected to fail at `vercel pull`. After the secrets are added, re-run the workflow.

Pushes to `main` deploy production. Pull requests get a preview URL comment.

## API

`POST /api/analyze`

```json
{
  "lift": "squat",
  "notes": "high bar, belt",
  "telemetry": { "repCount": 3, "meanConcentricVelocity": 0.41 },
  "frames": [{ "mimeType": "image/jpeg", "data": "<base64>", "timeSec": 1.2, "role": "bottom" }]
}
```

Success:

```json
{
  "report": "...",
  "cues": ["..."],
  "model": "gemini-3.8-flash",
  "provider": "gemini",
  "framesUsed": 8
}
```

`GET /api/analyze` returns a health payload and whether a server key is configured. It never returns the key.
