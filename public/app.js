import {
  clientPointToVideoPixel,
  containContentBox,
  videoPixelToContent,
} from "./overlay-map.js";
import { renderInlineMarkdown, renderMarkdown } from "./markdown.js";

const MEDIAPIPE_VERSION = "1.5.0";
const WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";

const PLATE_M = 0.45;
const MAX_REQUEST_BYTES = Math.floor(4.5 * 1024 * 1024);
const MAX_EDGE = 768;
const JPEG_QUALITY = 0.7;
const HISTORY_KEY = "ai-gym-coach-history";
const IDB_NAME = "ai-gym-coach";
const IDB_STORE = "sessions";

const LANDMARK = {
  lWrist: 15,
  rWrist: 16,
  lHip: 23,
  rHip: 24,
};

const els = {
  fileInput: document.getElementById("fileInput"),
  dropzone: document.getElementById("dropzone"),
  liftSelect: document.getElementById("liftSelect"),
  notesInput: document.getElementById("notesInput"),
  video: document.getElementById("video"),
  overlay: document.getElementById("overlay"),
  stage: document.getElementById("stage"),
  playBtn: document.getElementById("playBtn"),
  stepBackBtn: document.getElementById("stepBackBtn"),
  stepFwdBtn: document.getElementById("stepFwdBtn"),
  trimStart: document.getElementById("trimStart"),
  trimEnd: document.getElementById("trimEnd"),
  trimStartLabel: document.getElementById("trimStartLabel"),
  trimEndLabel: document.getElementById("trimEndLabel"),
  timeLabel: document.getElementById("timeLabel"),
  trackWrist: document.getElementById("trackWrist"),
  trackHip: document.getElementById("trackHip"),
  showPose: document.getElementById("showPose"),
  calibrateBtn: document.getElementById("calibrateBtn"),
  clearCalBtn: document.getElementById("clearCalBtn"),
  calLabel: document.getElementById("calLabel"),
  scanBtn: document.getElementById("scanBtn"),
  analyzeBtn: document.getElementById("analyzeBtn"),
  workStatus: document.getElementById("workStatus"),
  modelStatus: document.getElementById("modelStatus"),
  repCount: document.getElementById("repCount"),
  meanVel: document.getElementById("meanVel"),
  peakVel: document.getElementById("peakVel"),
  romVal: document.getElementById("romVal"),
  repTable: document.getElementById("repTable"),
  bestRepBtn: document.getElementById("bestRepBtn"),
  worstRepBtn: document.getElementById("worstRepBtn"),
  velChart: document.getElementById("velChart"),
  reportPanel: document.getElementById("reportPanel"),
  reportBody: document.getElementById("reportBody"),
  cueList: document.getElementById("cueList"),
  reportMeta: document.getElementById("reportMeta"),
  copyBtn: document.getElementById("copyBtn"),
  exportBtn: document.getElementById("exportBtn"),
  historyList: document.getElementById("historyList"),
};

const state = {
  landmarker: null,
  drawing: null,
  poseLib: null,
  videoUrl: null,
  duration: 0,
  fps: 30,
  trimStart: 0,
  trimEnd: 0,
  speed: 1,
  samples: [],
  reps: [],
  calibration: null,
  calibrating: false,
  calPoints: [],
  lastPose: null,
  scanning: false,
  lastReport: null,
  raf: 0,
};

function setStatus(text) {
  els.workStatus.textContent = text || "";
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function mid(a, b) {
  if (!a && !b) return null;
  if (!a) return { x: b.x, y: b.y };
  if (!b) return { x: a.x, y: a.y };
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function metersPerPixel() {
  return state.calibration?.metersPerPixel || null;
}

function formatVel(v) {
  if (v == null || Number.isNaN(v)) return "—";
  return metersPerPixel() ? `${v.toFixed(2)} m/s` : `${v.toFixed(1)} px/s`;
}

function formatRom(v) {
  if (v == null || Number.isNaN(v)) return "—";
  return metersPerPixel() ? `${(v * 100).toFixed(1)} cm` : `${v.toFixed(0)} px`;
}

function videoSize() {
  return {
    w: els.video.videoWidth || 1,
    h: els.video.videoHeight || 1,
  };
}

function videoContentBox() {
  const { w, h } = videoSize();
  const rect = els.video.getBoundingClientRect();
  const stageRect = els.stage.getBoundingClientRect();
  const content = containContentBox(rect.width, rect.height, w, h);
  return {
    videoWidth: w,
    videoHeight: h,
    left: rect.left + content.offsetX,
    top: rect.top + content.offsetY,
    width: content.width,
    height: content.height,
    stageLeft: stageRect.left,
    stageTop: stageRect.top,
  };
}

function resizeOverlay() {
  const box = videoContentBox();
  const dpr = window.devicePixelRatio || 1;
  els.overlay.style.left = `${box.left - box.stageLeft}px`;
  els.overlay.style.top = `${box.top - box.stageTop}px`;
  els.overlay.style.width = `${box.width}px`;
  els.overlay.style.height = `${box.height}px`;
  els.overlay.width = Math.max(1, Math.round(box.width * dpr));
  els.overlay.height = Math.max(1, Math.round(box.height * dpr));
  return box;
}

function toOverlayPoint(point, box) {
  const mapped = videoPixelToContent(
    point.x,
    point.y,
    box.videoWidth,
    box.videoHeight,
    els.overlay.width,
    els.overlay.height,
  );
  return mapped;
}

function sampleAt(time) {
  if (!state.samples.length) return null;
  let best = state.samples[0];
  let bestDt = Math.abs(best.t - time);
  for (const s of state.samples) {
    const dt = Math.abs(s.t - time);
    if (dt < bestDt) {
      best = s;
      bestDt = dt;
    }
  }
  return best;
}

function trackingPoint(sample, lift) {
  if (!sample) return null;
  if (lift === "squat") return sample.hip || sample.wrist;
  if (lift === "lat_pulldown" || lift === "bench") return sample.wrist || sample.hip;
  return sample.wrist || sample.hip;
}

async function loadPose() {
  try {
    const vision = await import(
      `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`
    );
    const fileset = await vision.FilesetResolver.forVisionTasks(WASM_ROOT);
    const options = {
      baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
      runningMode: "VIDEO",
      numPoses: 1,
    };
    try {
      state.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, options);
    } catch {
      options.baseOptions.delegate = "CPU";
      state.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, options);
    }
    state.poseLib = vision;
    els.modelStatus.textContent = "MediaPipe Pose ready";
  } catch (err) {
    console.error(err);
    els.modelStatus.textContent = "MediaPipe failed to load";
    setStatus("Pose model could not load. Check network access to the MediaPipe CDN.");
  }
}

function poseFromResult(result, t) {
  const lm = result?.landmarks?.[0];
  if (!lm) return null;
  const { w, h } = videoSize();
  const px = (p) => ({ x: p.x * w, y: p.y * h, v: p.visibility ?? 1 });
  const leftW = px(lm[LANDMARK.lWrist]);
  const rightW = px(lm[LANDMARK.rWrist]);
  const leftH = px(lm[LANDMARK.lHip]);
  const rightH = px(lm[LANDMARK.rHip]);
  return {
    t,
    landmarks: lm,
    wrist: mid(leftW, rightW),
    hip: mid(leftH, rightH),
  };
}

function detectPose(time) {
  if (!state.landmarker || els.video.readyState < 2) return null;
  const ts = Math.max(0, time * 1000);
  const result = state.landmarker.detectForVideo(els.video, ts);
  return poseFromResult(result, time);
}

function drawScene(pose) {
  const ctx = els.overlay.getContext("2d");
  const box = resizeOverlay();
  const dpr = window.devicePixelRatio || 1;
  // DrawingUtils maps normalized landmarks onto canvas.width/height (bitmap pixels).
  // Keep the transform at identity so that mapping fills the displayed video content box.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, els.overlay.width, els.overlay.height);

  if (els.showPose.checked && pose?.landmarks && state.poseLib) {
    const drawing = new state.poseLib.DrawingUtils(ctx);
    drawing.drawConnectors(pose.landmarks, state.poseLib.PoseLandmarker.POSE_CONNECTIONS, {
      color: "#5ce1ff",
      lineWidth: 3 * dpr,
    });
    drawing.drawLandmarks(pose.landmarks, { color: "#d6ff4b", radius: 3 * dpr });
  }

  const lift = els.liftSelect.value;
  const path = state.samples.filter((s) => s.t >= state.trimStart && s.t <= els.video.currentTime + 0.001);
  const drawPath = (key, color) => {
    const pts = path.map((s) => s[key]).filter(Boolean);
    if (pts.length < 2) return;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.shadowColor = color;
    ctx.shadowBlur = 16 * dpr;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * dpr;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const mapped = toOverlayPoint(p, box);
      if (i === 0) ctx.moveTo(mapped.x, mapped.y);
      else ctx.lineTo(mapped.x, mapped.y);
    });
    ctx.stroke();
    ctx.restore();
  };
  if (els.trackWrist.checked) drawPath("wrist", "#d6ff4b");
  if (els.trackHip.checked) drawPath("hip", "#ff7ad9");

  const live = pose || sampleAt(els.video.currentTime);
  const mark = trackingPoint(live, lift);
  if (mark) {
    const mapped = toOverlayPoint(mark, box);
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(mapped.x, mapped.y, 5 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }

  if (state.calibration?.points) {
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2 * dpr;
    const [a, b] = state.calibration.points.map((p) => toOverlayPoint(p, box));
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (const p of state.calPoints) {
    const mapped = toOverlayPoint(p, box);
    ctx.fillStyle = "#ff6b6b";
    ctx.beginPath();
    ctx.arc(mapped.x, mapped.y, 6 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
}

function smooth(values, radius = 2) {
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let k = i - radius; k <= i + radius; k += 1) {
      if (k >= 0 && k < values.length) {
        sum += values[k];
        n += 1;
      }
    }
    return sum / n;
  });
}

function detectReps(samples, lift) {
  const pts = samples
    .map((s) => ({ t: s.t, p: trackingPoint(s, lift) }))
    .filter((s) => s.p);
  if (pts.length < 8) return [];
  const ys = smooth(pts.map((s) => s.p.y), 2);
  const ysRange = Math.max(...ys) - Math.min(...ys);
  const minAmp = Math.max(12, ysRange * 0.18);
  const bottoms = [];
  for (let i = 2; i < ys.length - 2; i += 1) {
    const y = ys[i];
    if (y >= ys[i - 1] && y >= ys[i + 1] && y >= ys[i - 2] && y >= ys[i + 2]) {
      if (!bottoms.length || pts[i].t - bottoms[bottoms.length - 1].t > 0.45) {
        bottoms.push({ i, t: pts[i].t, y });
      }
    }
  }
  const reps = [];
  for (let b = 0; b < bottoms.length; b += 1) {
    const bottom = bottoms[b];
    const nextT = bottoms[b + 1]?.t ?? pts[pts.length - 1].t + 0.01;
    let lockI = bottom.i;
    let lockY = ys[bottom.i];
    for (let i = bottom.i; i < ys.length && pts[i].t <= nextT; i += 1) {
      if (ys[i] < lockY) {
        lockY = ys[i];
        lockI = i;
      }
    }
    const amp = bottom.y - lockY;
    if (amp < minAmp) continue;
    const startI = Math.max(0, bottom.i - 1);
    const concentric = [];
    for (let i = bottom.i; i <= lockI; i += 1) concentric.push({ ...pts[i], y: ys[i] });
    const metrics = concentricMetrics(concentric);
    reps.push({
      index: reps.length + 1,
      bottomT: bottom.t,
      lockoutT: pts[lockI].t,
      startT: pts[startI].t,
      meanV: metrics.meanV,
      peakV: metrics.peakV,
      rom: metrics.rom,
    });
  }
  return reps;
}

function concentricMetrics(points) {
  if (points.length < 2) return { meanV: 0, peakV: 0, rom: 0 };
  const scale = metersPerPixel();
  let peak = 0;
  const romPx = Math.abs(points[0].p.y - points[points.length - 1].p.y);
  const dt = Math.max(0.001, points[points.length - 1].t - points[0].t);
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.abs(points[i].p.y - points[i - 1].p.y);
    const step = Math.max(0.001, points[i].t - points[i - 1].t);
    const v = (scale ? d * scale : d) / step;
    if (v > peak) peak = v;
  }
  const rom = scale ? romPx * scale : romPx;
  const meanV = rom / dt;
  return { meanV, peakV: peak, rom };
}

function summarizeTelemetry() {
  const scale = metersPerPixel();
  const reps = state.reps;
  const mean =
    reps.length > 0 ? reps.reduce((s, r) => s + r.meanV, 0) / reps.length : null;
  const peak = reps.length > 0 ? Math.max(...reps.map((r) => r.peakV)) : null;
  const rom = reps.length > 0 ? reps.reduce((s, r) => s + r.rom, 0) / reps.length : null;
  return {
    calibrated: Boolean(scale),
    metersPerPixel: scale,
    plateMeters: PLATE_M,
    repCount: reps.length,
    meanConcentricVelocity: mean,
    peakConcentricVelocity: peak,
    rom,
    units: scale
      ? { velocity: "m/s", rom: "m" }
      : { velocity: "px/s", rom: "px" },
    trim: { start: state.trimStart, end: state.trimEnd },
    reps: reps.map((r) => ({
      index: r.index,
      bottomT: r.bottomT,
      lockoutT: r.lockoutT,
      meanV: r.meanV,
      peakV: r.peakV,
      rom: r.rom,
    })),
  };
}

function renderMetrics() {
  const tel = summarizeTelemetry();
  els.repCount.textContent = String(tel.repCount);
  els.meanVel.textContent = formatVel(tel.meanConcentricVelocity);
  els.peakVel.textContent = formatVel(tel.peakConcentricVelocity);
  els.romVal.textContent = formatRom(tel.rom);
  els.bestRepBtn.disabled = !state.reps.length;
  els.worstRepBtn.disabled = !state.reps.length;
  if (!state.reps.length) {
    els.repTable.innerHTML = `<tr><td colspan="7">No reps detected in the trimmed range.</td></tr>`;
  } else {
    els.repTable.innerHTML = state.reps
      .map(
        (r) => `<tr>
          <td>${r.index}</td>
          <td>${r.bottomT.toFixed(2)}s</td>
          <td>${r.lockoutT.toFixed(2)}s</td>
          <td>${formatVel(r.meanV)}</td>
          <td>${formatVel(r.peakV)}</td>
          <td>${formatRom(r.rom)}</td>
          <td><button type="button" data-jump="${r.bottomT}">Jump</button></td>
        </tr>`,
      )
      .join("");
  }
  drawVelocityChart();
}

function drawVelocityChart() {
  const canvas = els.velChart;
  const ctx = canvas.getContext("2d");
  const width = canvas.clientWidth || 600;
  canvas.width = width * devicePixelRatio;
  canvas.height = 140 * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, 140);
  const lift = els.liftSelect.value;
  const pts = state.samples
    .filter((s) => s.t >= state.trimStart && s.t <= state.trimEnd)
    .map((s) => ({ t: s.t, p: trackingPoint(s, lift) }))
    .filter((s) => s.p);
  if (pts.length < 2) return;
  const scale = metersPerPixel();
  const series = [];
  for (let i = 1; i < pts.length; i += 1) {
    const dt = Math.max(0.001, pts[i].t - pts[i - 1].t);
    const dy = pts[i - 1].p.y - pts[i].p.y;
    series.push({ t: pts[i].t, v: (scale ? dy * scale : dy) / dt });
  }
  const maxAbs = Math.max(0.1, ...series.map((s) => Math.abs(s.v)));
  ctx.strokeStyle = "#2a313c";
  ctx.beginPath();
  ctx.moveTo(0, 70);
  ctx.lineTo(width, 70);
  ctx.stroke();
  ctx.strokeStyle = "#d6ff4b";
  ctx.lineWidth = 2;
  ctx.beginPath();
  series.forEach((s, i) => {
    const x = ((s.t - state.trimStart) / Math.max(0.001, state.trimEnd - state.trimStart)) * width;
    const y = 70 - (s.v / maxAbs) * 58;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function seekTo(time) {
  const t = clamp(time, state.trimStart, state.trimEnd || state.duration);
  els.video.currentTime = t;
}

async function waitForSeek(time) {
  if (Math.abs(els.video.currentTime - time) < 0.001) return;
  await new Promise((resolve) => {
    const onSeeked = () => {
      els.video.removeEventListener("seeked", onSeeked);
      resolve();
    };
    els.video.addEventListener("seeked", onSeeked);
    els.video.currentTime = time;
  });
}

async function scanClip() {
  if (!state.landmarker) {
    setStatus("Pose model is still loading.");
    return;
  }
  state.scanning = true;
  els.scanBtn.disabled = true;
  els.video.pause();
  const start = state.trimStart;
  const end = state.trimEnd;
  const step = 1 / Math.min(30, state.fps || 30);
  const samples = [];
  const total = Math.max(1, Math.ceil((end - start) / step));
  let i = 0;
  try {
    for (let t = start; t <= end + 1e-4; t += step) {
      i += 1;
      setStatus(`Scanning pose ${i}/${total}…`);
      await waitForSeek(Math.min(t, end));
      const pose = detectPose(els.video.currentTime);
      if (pose) samples.push(pose);
      state.lastPose = pose;
      drawScene(pose);
    }
    state.samples = samples;
    state.reps = detectReps(samples, els.liftSelect.value);
    renderMetrics();
    els.analyzeBtn.disabled = samples.length === 0;
    els.exportBtn.disabled = false;
    setStatus(
      samples.length
        ? `Scan complete: ${samples.length} pose frames, ${state.reps.length} reps.`
        : "No pose detected. Try a clearer side or 45° view.",
    );
  } finally {
    state.scanning = false;
    els.scanBtn.disabled = false;
  }
}

function pickKeyframeTimes() {
  const times = [];
  if (state.reps.length) {
    for (const rep of state.reps) {
      const mid = (rep.bottomT + rep.lockoutT) / 2;
      times.push({ t: Math.max(state.trimStart, rep.bottomT - 0.12), role: "descent" });
      times.push({ t: rep.bottomT, role: "bottom" });
      times.push({ t: mid, role: "mid_concentric" });
      times.push({ t: rep.lockoutT, role: "lockout" });
    }
  } else {
    const n = 8;
    for (let i = 0; i < n; i += 1) {
      const t = state.trimStart + ((state.trimEnd - state.trimStart) * i) / Math.max(1, n - 1);
      times.push({ t, role: "sample" });
    }
  }
  const uniq = [];
  for (const item of times) {
    if (!uniq.some((u) => Math.abs(u.t - item.t) < 0.04)) uniq.push(item);
  }
  return uniq.slice(0, 16);
}

function canvasToJpeg(sourceCanvas, quality) {
  return new Promise((resolve) => {
    sourceCanvas.toBlob(
      (blob) => resolve(blob),
      "image/jpeg",
      quality,
    );
  });
}

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function extractKeyframes(times, quality, maxEdge) {
  const { w, h } = videoSize();
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  const frames = [];
  for (const item of times) {
    await waitForSeek(item.t);
    ctx.drawImage(els.video, 0, 0, cw, ch);
    const blob = await canvasToJpeg(canvas, quality);
    frames.push({
      mimeType: "image/jpeg",
      data: await blobToBase64(blob),
      timeSec: item.t,
      role: item.role,
    });
  }
  return frames;
}

function payloadBytes(payload) {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

async function buildAnalyzePayload() {
  let times = pickKeyframeTimes();
  let quality = JPEG_QUALITY;
  let maxEdge = MAX_EDGE;
  let frames = await extractKeyframes(times, quality, maxEdge);
  let payload = {
    lift: els.liftSelect.value,
    notes: els.notesInput.value.trim(),
    telemetry: summarizeTelemetry(),
    frames,
  };
  let reduced = false;
  while (payloadBytes(payload) > MAX_REQUEST_BYTES && (frames.length > 4 || quality > 0.45 || maxEdge > 480)) {
    reduced = true;
    if (frames.length > 6) {
      times = times.filter((_, i) => i % 2 === 0 || times[i].role === "bottom" || times[i].role === "lockout");
      if (times.length === frames.length) times = times.slice(0, Math.max(4, times.length - 2));
    } else if (quality > 0.45) {
      quality = Math.max(0.45, quality - 0.1);
    } else {
      maxEdge = Math.max(480, maxEdge - 80);
    }
    frames = await extractKeyframes(times.slice(0, 16), quality, maxEdge);
    payload = { ...payload, frames };
  }
  if (payloadBytes(payload) > MAX_REQUEST_BYTES) {
    throw new Error("Payload still exceeds Vercel's 4.5 MB limit after reducing frames and quality.");
  }
  return { payload, reduced, bytes: payloadBytes(payload) };
}

async function runCritique() {
  els.analyzeBtn.disabled = true;
  try {
    if (!state.samples.length) await scanClip();
    setStatus("Extracting keyframes…");
    const { payload, reduced, bytes } = await buildAnalyzePayload();
    if (reduced) {
      setStatus(`Payload was over 4.5 MB, so frames/quality were reduced (${(bytes / 1024 / 1024).toFixed(2)} MB). Sending…`);
    } else {
      setStatus(`Sending ${payload.frames.length} frames (${(bytes / 1024 / 1024).toFixed(2)} MB)…`);
    }
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = json.detail ? ` ${json.detail}` : "";
      throw new Error(`${json.error || `Analyze failed (${res.status})`}${detail}`);
    }
    state.lastReport = { ...json, telemetry: payload.telemetry, lift: payload.lift, notes: payload.notes };
    renderReport(state.lastReport);
    await saveHistory(state.lastReport);
    setStatus("Critique ready.");
  } catch (err) {
    setStatus(err.message || "Analyze failed.");
  } finally {
    els.analyzeBtn.disabled = false;
  }
}

function renderReport(entry) {
  els.reportPanel.hidden = false;
  els.reportMeta.textContent = `${entry.provider || "model"} · ${entry.model || ""} · ${entry.framesUsed || 0} frames`;
  els.reportBody.innerHTML = renderMarkdown(entry.report || "");
  els.cueList.innerHTML = (entry.cues || [])
    .map((c) => `<li>${renderInlineMarkdown(c)}</li>`)
    .join("");
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function summaryText(entry = state.lastReport) {
  if (!entry) return "";
  const tel = entry.telemetry || {};
  const cues = (entry.cues || []).map((c) => `- ${c}`).join("\n");
  return [
    `AI Gym Coach — ${entry.lift || els.liftSelect.value}`,
    `Reps: ${tel.repCount ?? "—"}`,
    `Mean concentric: ${formatVel(tel.meanConcentricVelocity)}`,
    `Peak concentric: ${formatVel(tel.peakConcentricVelocity)}`,
    `ROM: ${formatRom(tel.rom)}`,
    "",
    entry.report || "",
    "",
    "Cues:",
    cues,
  ].join("\n");
}

function openHistoryDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveHistory(entry) {
  const record = {
    id: `${Date.now()}`,
    createdAt: new Date().toISOString(),
    ...entry,
  };
  try {
    const db = await openHistoryDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const prev = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    prev.unshift(record);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(prev.slice(0, 30)));
  }
  await renderHistory();
}

async function loadHistory() {
  try {
    const db = await openHistoryDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  }
}

async function renderHistory() {
  const items = await loadHistory();
  if (!items.length) {
    els.historyList.innerHTML = `<p class="hint">No saved reports yet.</p>`;
    return;
  }
  els.historyList.innerHTML = items
    .slice(0, 12)
    .map(
      (item) =>
        `<button type="button" data-history="${item.id}">${escapeHtml(item.createdAt)} · ${escapeHtml(item.lift || "lift")} · ${item.telemetry?.repCount ?? 0} reps</button>`,
    )
    .join("");
  els.historyList.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = items.find((x) => x.id === btn.dataset.history);
      if (found) {
        state.lastReport = found;
        renderReport(found);
      }
    });
  });
}

async function exportWebm() {
  if (!els.video.src) return;
  setStatus("Exporting annotated WebM…");
  const { w, h } = videoSize();
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  const stream = canvas.captureStream(30);
  const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? "video/webm;codecs=vp9"
    : "video/webm";
  const recorder = new MediaRecorder(stream, { mimeType: mime });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const done = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  recorder.start();
  els.video.pause();
  const step = 1 / 30;
  for (let t = state.trimStart; t <= state.trimEnd; t += step) {
    await waitForSeek(Math.min(t, state.trimEnd));
    const pose = sampleAt(els.video.currentTime) || detectPose(els.video.currentTime);
    ctx.drawImage(els.video, 0, 0, w, h);
    if (els.showPose.checked && pose?.landmarks && state.poseLib) {
      const drawing = new state.poseLib.DrawingUtils(ctx);
      drawing.drawConnectors(pose.landmarks, state.poseLib.PoseLandmarker.POSE_CONNECTIONS, {
        color: "#5ce1ff",
        lineWidth: 3,
      });
      drawing.drawLandmarks(pose.landmarks, { color: "#d6ff4b", radius: 3 });
    }
    const path = state.samples.filter((s) => s.t <= els.video.currentTime);
    const stroke = (key, color) => {
      const pts = path.map((s) => s[key]).filter(Boolean);
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
      ctx.shadowBlur = 0;
    };
    if (els.trackWrist.checked) stroke("wrist", "#d6ff4b");
    if (els.trackHip.checked) stroke("hip", "#ff7ad9");
  }
  recorder.stop();
  await done;
  const blob = new Blob(chunks, { type: "video/webm" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `gym-coach-${els.liftSelect.value}.webm`;
  a.click();
  setStatus("Export complete.");
}

function enableControls(on) {
  [
    els.playBtn,
    els.stepBackBtn,
    els.stepFwdBtn,
    els.trimStart,
    els.trimEnd,
    els.calibrateBtn,
    els.clearCalBtn,
    els.scanBtn,
    els.exportBtn,
  ].forEach((el) => {
    el.disabled = !on;
  });
}

async function onFile(file) {
  if (!file) return;
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  state.videoUrl = URL.createObjectURL(file);
  els.video.src = state.videoUrl;
  els.stage.classList.add("has-video");
  await new Promise((resolve) => {
    els.video.onloadedmetadata = resolve;
  });
  state.duration = els.video.duration || 0;
  state.trimStart = 0;
  state.trimEnd = state.duration;
  state.samples = [];
  state.reps = [];
  state.lastPose = null;
  els.trimStart.max = String(state.duration);
  els.trimEnd.max = String(state.duration);
  els.trimStart.value = "0";
  els.trimEnd.value = String(state.duration);
  els.trimStartLabel.textContent = "0.00s";
  els.trimEndLabel.textContent = `${state.duration.toFixed(2)}s`;
  enableControls(true);
  els.analyzeBtn.disabled = false;
  renderMetrics();
  seekTo(0);
  drawScene(null);
}

function tick() {
  if (!state.scanning && els.video.readyState >= 2) {
    if (els.video.currentTime >= state.trimEnd && !els.video.paused) {
      els.video.pause();
      els.playBtn.textContent = "Play";
    }
    if (els.video.currentTime < state.trimStart) els.video.currentTime = state.trimStart;
    els.timeLabel.textContent = `${els.video.currentTime.toFixed(2)}s`;
    let pose = state.lastPose;
    if (!els.video.paused && state.landmarker) {
      pose = detectPose(els.video.currentTime) || pose;
      state.lastPose = pose;
    } else if (state.samples.length) {
      pose = sampleAt(els.video.currentTime) || pose;
    }
    drawScene(pose);
  }
  state.raf = requestAnimationFrame(tick);
}

function overlayPointFromEvent(ev) {
  const box = videoContentBox();
  const { w, h } = videoSize();
  return clientPointToVideoPixel(
    ev.clientX,
    ev.clientY,
    { left: box.left, top: box.top, width: box.width, height: box.height },
    w,
    h,
  );
}

function bindUi() {
  els.fileInput.addEventListener("change", () => onFile(els.fileInput.files[0]));
  els.dropzone.addEventListener("dragover", (e) => e.preventDefault());
  els.dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    onFile(e.dataTransfer.files[0]);
  });
  els.playBtn.addEventListener("click", async () => {
    if (els.video.paused) {
      if (els.video.currentTime >= state.trimEnd - 0.02) seekTo(state.trimStart);
      els.video.playbackRate = state.speed;
      await els.video.play();
      els.playBtn.textContent = "Pause";
    } else {
      els.video.pause();
      els.playBtn.textContent = "Play";
    }
  });
  els.stepBackBtn.addEventListener("click", () => {
    els.video.pause();
    seekTo(els.video.currentTime - 1 / state.fps);
  });
  els.stepFwdBtn.addEventListener("click", () => {
    els.video.pause();
    seekTo(els.video.currentTime + 1 / state.fps);
  });
  document.querySelectorAll("[data-speed]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.speed = Number(btn.dataset.speed);
      els.video.playbackRate = state.speed;
      document.querySelectorAll("[data-speed]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  const syncTrim = () => {
    let a = Number(els.trimStart.value);
    let b = Number(els.trimEnd.value);
    if (a > b) [a, b] = [b, a];
    state.trimStart = a;
    state.trimEnd = b;
    els.trimStartLabel.textContent = `${a.toFixed(2)}s`;
    els.trimEndLabel.textContent = `${b.toFixed(2)}s`;
    if (els.video.currentTime < a || els.video.currentTime > b) seekTo(a);
  };
  els.trimStart.addEventListener("input", syncTrim);
  els.trimEnd.addEventListener("input", syncTrim);
  els.scanBtn.addEventListener("click", () => scanClip());
  els.analyzeBtn.addEventListener("click", () => runCritique());
  els.exportBtn.addEventListener("click", () => exportWebm());
  els.calibrateBtn.addEventListener("click", () => {
    state.calibrating = true;
    state.calPoints = [];
    els.stage.classList.add("calibrating");
    setStatus("Tap both edges of a 450 mm plate.");
  });
  els.clearCalBtn.addEventListener("click", () => {
    state.calibration = null;
    state.calPoints = [];
    els.calLabel.textContent = "Scale: uncalibrated (px units)";
    renderMetrics();
  });
  els.overlay.addEventListener("click", (ev) => {
    if (!state.calibrating) return;
    state.calPoints.push(overlayPointFromEvent(ev));
    if (state.calPoints.length === 2) {
      const px = dist(state.calPoints[0], state.calPoints[1]);
      if (px < 4) {
        setStatus("Those points are too close. Try again.");
        state.calPoints = [];
        return;
      }
      state.calibration = {
        metersPerPixel: PLATE_M / px,
        points: [...state.calPoints],
      };
      state.calibrating = false;
      els.stage.classList.remove("calibrating");
      els.calLabel.textContent = `Scale: ${(PLATE_M / px).toExponential(3)} m/px from 450 mm plate`;
      if (state.samples.length) {
        state.reps = detectReps(state.samples, els.liftSelect.value);
        renderMetrics();
      }
      setStatus("Calibration saved. Velocity is now in m/s and ROM in cm.");
    }
  });
  els.repTable.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-jump]");
    if (btn) seekTo(Number(btn.dataset.jump));
  });
  els.bestRepBtn.addEventListener("click", () => {
    const best = [...state.reps].sort((a, b) => b.meanV - a.meanV)[0];
    if (best) seekTo(best.bottomT);
  });
  els.worstRepBtn.addEventListener("click", () => {
    const worst = [...state.reps].sort((a, b) => a.meanV - b.meanV)[0];
    if (worst) seekTo(worst.bottomT);
  });
  els.copyBtn.addEventListener("click", async () => {
    const text = summaryText();
    await navigator.clipboard.writeText(text);
    setStatus("Summary copied.");
  });
  els.liftSelect.addEventListener("change", () => {
    if (state.samples.length) {
      state.reps = detectReps(state.samples, els.liftSelect.value);
      renderMetrics();
    }
  });
  window.addEventListener("resize", () => drawScene(state.lastPose));
}

bindUi();
renderHistory();
loadPose();
tick();
