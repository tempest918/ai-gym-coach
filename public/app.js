import {
  clientPointToVideoPixel,
  containContentBox,
  videoPixelToContent,
} from "./overlay-map.js";
import { renderInlineMarkdown, renderMarkdown } from "./markdown.js";
import { detectReps, summarizeReps, trackingPoint, velocitySeries, smoothByTime } from "./reps.js";
import { friendlyPoseError, nextPoseTimestamp } from "./pose-time.js";
import {
  acquireWakeLock,
  cancelScan,
  completeScanFrame,
  createScanCursor,
  pauseScan,
  releaseWakeLock,
  resumeScan,
  scanAction,
  scanProgress,
  waitWithWatchdog,
  wakeLockSupported,
} from "./scan-session.js";
import {
  POSE_CONNECTIONS,
  createLiveStabilizer,
  hipMidpoint,
  isVisible,
  pickPrimaryPose,
  stabilizeScan,
  toPixelPoint,
  trackingHint,
  trackingQuality,
  wristMidpoint,
} from "./pose-filter.js";
import {
  calibrationFromPlate,
  createBarTracker,
  detectPlates,
  downscaleGray,
  pickPlate,
  toGrayscale,
  trackBarFrame,
} from "./bar-tracker.js";
import {
  displayUnits,
  hintsVisible,
  loadSettings,
  saveSettings,
} from "./settings.js";

const MEDIAPIPE_VERSION = "1.5.0";
const WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const MODEL_URLS = {
  fast: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
  full: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
  accurate: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task",
};

const MAX_REQUEST_BYTES = Math.floor(4.5 * 1024 * 1024);
const MAX_EDGE = 768;
const JPEG_QUALITY = 0.7;
const HISTORY_KEY = "ai-gym-coach-history";
const GUIDE_KEY = "ai-gym-coach-film-guide";
const FILM_GUIDES = {
  squat: {
    image: "squat-v2",
    alt: "Side view of a squat filmed from hip height, with the whole body and near plate inside the phone frame.",
    tips: [
      "Film side-on at 90 degrees.",
      "Put the phone at hip height, about 3 m away.",
      "Keep the whole body and the near plate in frame.",
      "Keep the rack uprights from covering the plate.",
    ],
  },
  bench: {
    image: "bench",
    alt: "Side view of a bench press filmed at bench height, with the near plate unobstructed.",
    tips: [
      "Film side-on at bench height, about 2-3 m away.",
      "Do not film from the feet or the head end.",
      "Keep the near plate clear of the uprights and J-hooks.",
      "Keep the whole lifter in frame.",
    ],
  },
  deadlift: {
    image: "deadlift",
    alt: "Side view of a deadlift filmed from knee-to-hip height on a level platform.",
    tips: [
      "Film side-on at knee-to-hip height, about 3 m away.",
      "Keep the whole body and the plate in frame.",
      "Use a level platform.",
    ],
  },
  custom: {
    image: null,
    alt: "",
    tips: [
      "Film side-on so the bar path and the whole body stay visible.",
    ],
  },
};
const COMMON_FILM_TIPS = [
  "Portrait or landscape both work.",
  "Keep the phone steady, ideally on a tripod.",
  "Use good light and do not zoom.",
];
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
  filmGuide: document.getElementById("filmGuide"),
  guidePicture: document.getElementById("guidePicture"),
  guideWebp: document.getElementById("guideWebp"),
  guideImage: document.getElementById("guideImage"),
  guideTips: document.getElementById("guideTips"),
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
  settingsBtn: document.getElementById("settingsBtn"),
  settingsDialog: document.getElementById("settingsDialog"),
  settingsCloseBtn: document.getElementById("settingsCloseBtn"),
  showTips: document.getElementById("showTips"),
  hideTipsBtn: document.getElementById("hideTipsBtn"),
  tipsOffNote: document.getElementById("tipsOffNote"),
  trackWrist: document.getElementById("trackWrist"),
  trackHip: document.getElementById("trackHip"),
  showPose: document.getElementById("showPose"),
  showTrail: document.getElementById("showTrail"),
  qualitySelect: document.getElementById("qualitySelect"),
  barModeSelect: document.getElementById("barModeSelect"),
  plateMm: document.getElementById("plateMm"),
  unitsSelect: document.getElementById("unitsSelect"),
  trackQuality: document.getElementById("trackQuality"),
  trackHint: document.getElementById("trackHint"),
  barHint: document.getElementById("barHint"),
  trackBarBtn: document.getElementById("trackBarBtn"),
  clearBarBtn: document.getElementById("clearBarBtn"),
  barLabel: document.getElementById("barLabel"),
  calibrateBtn: document.getElementById("calibrateBtn"),
  clearCalBtn: document.getElementById("clearCalBtn"),
  calLabel: document.getElementById("calLabel"),
  scanBtn: document.getElementById("scanBtn"),
  cancelScanBtn: document.getElementById("cancelScanBtn"),
  wakeHint: document.getElementById("wakeHint"),
  rescanNote: document.getElementById("rescanNote"),
  clearHistoryBtn: document.getElementById("clearHistoryBtn"),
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
  barOverride: null,
  barPick: false,
  barSource: "wrist",
  barCanvas: null,
  calPoints: [],
  lastPose: null,
  scanning: false,
  scan: null,
  workCount: 0,
  wakeLock: null,
  scanResume: null,
  poseTs: -1,
  poseCenter: null,
  liveStabilizer: createLiveStabilizer(),
  lastReport: null,
  reportFromScan: false,
  raf: 0,
  settings: loadSettings(),
  settingsReturnFocus: null,
  tipsNoteTimer: 0,
};

function setStatus(text) {
  els.workStatus.textContent = text || "";
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function mid(a, b) {
  const left = a && (a.v == null || a.v >= 0.5) ? a : null;
  const right = b && (b.v == null || b.v >= 0.5) ? b : null;
  if (!left && !right) return null;
  if (!left) return { x: right.x, y: right.y, v: right.v ?? 1 };
  if (!right) return { x: left.x, y: left.y, v: left.v ?? 1 };
  return {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
    v: Math.min(left.v ?? 1, right.v ?? 1),
  };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function metersPerPixel() {
  return state.calibration?.metersPerPixel || null;
}

function plateMeters() {
  return state.settings.plateMm / 1000;
}

function formatVel(v) {
  if (v == null || Number.isNaN(v)) return "—";
  const scale = metersPerPixel();
  if (displayUnits(state.settings, Boolean(scale)) === "metric") return `${v.toFixed(2)} m/s`;
  const px = scale ? v / scale : v;
  return `${px.toFixed(1)} px/s`;
}

function formatRom(v) {
  if (v == null || Number.isNaN(v)) return "—";
  const scale = metersPerPixel();
  if (displayUnits(state.settings, Boolean(scale)) === "metric") return `${(v * 100).toFixed(1)} cm`;
  const px = scale ? v / scale : v;
  return `${px.toFixed(0)} px`;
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

function modelUrl() {
  return MODEL_URLS[els.qualitySelect?.value] || MODEL_URLS.full;
}

async function loadPose() {
  els.modelStatus.textContent = "Pose model loading…";
  try {
    const vision = state.poseLib || await import(
      `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`
    );
    const fileset = state.fileset || await vision.FilesetResolver.forVisionTasks(WASM_ROOT);
    state.fileset = fileset;
    if (state.landmarker?.close) state.landmarker.close();
    const options = {
      baseOptions: { modelAssetPath: modelUrl(), delegate: "GPU" },
      runningMode: "VIDEO",
      numPoses: 3,
      minPoseDetectionConfidence: 0.6,
      minPosePresenceConfidence: 0.6,
      minTrackingConfidence: 0.6,
    };
    try {
      state.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, options);
    } catch {
      options.baseOptions.delegate = "CPU";
      state.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, options);
    }
    state.poseLib = vision;
    state.poseTs = -1;
    resetTracking();
    const label = els.qualitySelect.value === "fast" ? "Lite" : els.qualitySelect.value === "accurate" ? "Heavy" : "Full";
    els.modelStatus.textContent = `MediaPipe Pose ${label} ready`;
  } catch (err) {
    console.error(err);
    els.modelStatus.textContent = "MediaPipe failed to load";
    setStatus("Pose model could not load. Check network access to the MediaPipe CDN.");
  }
}

function resetTracking() {
  state.poseCenter = null;
  state.liveStabilizer.reset();
}

function sampleFromLandmarks(landmarks, t) {
  if (!landmarks) return null;
  const { w, h } = videoSize();
  return {
    t,
    landmarks,
    wrist: toPixelPoint(wristMidpoint(landmarks), w, h),
    hip: toPixelPoint(hipMidpoint(landmarks), w, h),
  };
}

function detectRawPose() {
  if (!state.landmarker || els.video.readyState < 2) return null;
  state.poseTs = nextPoseTimestamp(state.poseTs, performance.now());
  try {
    const result = state.landmarker.detectForVideo(els.video, state.poseTs);
    const picked = pickPrimaryPose(result?.landmarks, state.poseCenter);
    if (picked) state.poseCenter = picked.center;
    return picked?.landmarks || null;
  } catch (err) {
    console.error(err);
    throw new Error(friendlyPoseError(err));
  }
}

function detectPose(time) {
  const raw = detectRawPose();
  if (!raw) return null;
  return sampleFromLandmarks(state.liveStabilizer.push(raw, time), time);
}

function armVisibility(landmarks) {
  const ids = [11, 12, 13, 14, 15, 16];
  const visible = ids.filter((id) => isVisible(landmarks[id])).length;
  return visible / ids.length;
}

function drawPose(ctx, landmarks, dpr) {
  ctx.save();
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = "#5ce1ff";
  ctx.fillStyle = "#d6ff4b";
  const hideArms = els.liftSelect.value === "bench" && armVisibility(landmarks) < 0.67;
  for (const [a, b] of POSE_CONNECTIONS) {
    if (hideArms && (a >= 11 && a <= 22 || b >= 11 && b <= 22)) continue;
    const start = landmarks[a];
    const end = landmarks[b];
    if (!isVisible(start) || !isVisible(end)) continue;
    ctx.beginPath();
    ctx.moveTo(start.x * els.overlay.width, start.y * els.overlay.height);
    ctx.lineTo(end.x * els.overlay.width, end.y * els.overlay.height);
    ctx.stroke();
  }
  for (let i = 0; i < landmarks.length; i += 1) {
    const landmark = landmarks[i];
    if (hideArms && i >= 11 && i <= 22) continue;
    if (!isVisible(landmark)) continue;
    ctx.beginPath();
    ctx.arc(landmark.x * els.overlay.width, landmark.y * els.overlay.height, 3 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawScene(pose) {
  const ctx = els.overlay.getContext("2d");
  const box = resizeOverlay();
  const dpr = window.devicePixelRatio || 1;
  // DrawingUtils maps normalized landmarks onto canvas.width/height (bitmap pixels).
  // Keep the transform at identity so that mapping fills the displayed video content box.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, els.overlay.width, els.overlay.height);

  if (els.showPose.checked && pose?.landmarks) {
    drawPose(ctx, pose.landmarks, dpr);
  }

  const lift = els.liftSelect.value;
  const path = state.samples.filter((s) => s.t >= state.trimStart && s.t <= els.video.currentTime + 0.001);
  const drawPath = (key, color) => {
    const pts = path.map((s) => s[key]);
    if (pts.filter(Boolean).length < 2) return;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.shadowColor = color;
    ctx.shadowBlur = 16 * dpr;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * dpr;
    ctx.beginPath();
    let drawing = false;
    pts.forEach((p) => {
      if (!p) {
        drawing = false;
        return;
      }
      const mapped = toOverlayPoint(p, box);
      if (!drawing) ctx.moveTo(mapped.x, mapped.y);
      else ctx.lineTo(mapped.x, mapped.y);
      drawing = true;
    });
    ctx.stroke();
    ctx.restore();
  };
  if (els.showTrail.checked) {
    if (state.samples.some((sample) => sample.bar)) drawPath("bar", "#d6ff4b");
    else if (els.trackWrist.checked) drawPath("wrist", "#d6ff4b");
    if (els.trackHip.checked) drawPath("hip", "#ff7ad9");
  }
  const barNow = sampleAt(els.video.currentTime)?.bar || state.barOverride;
  if (barNow?.x != null) {
    const mapped = toOverlayPoint(barNow, box);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.moveTo(mapped.x - 8 * dpr, mapped.y);
    ctx.lineTo(mapped.x + 8 * dpr, mapped.y);
    ctx.moveTo(mapped.x, mapped.y - 8 * dpr);
    ctx.lineTo(mapped.x, mapped.y + 8 * dpr);
    ctx.stroke();
  }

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

function countedReps() {
  return state.reps.filter((rep) => !rep.removed);
}

function summarizeTelemetry() {
  const scale = metersPerPixel();
  const summary = summarizeReps(state.reps, { metersPerPixel: scale });
  return {
    calibrated: Boolean(scale),
    metersPerPixel: scale,
    plateMeters: plateMeters(),
    repCount: summary.repCount,
    meanConcentricVelocity: summary.meanConcentricVelocity,
    peakConcentricVelocity: summary.peakConcentricVelocity,
    rom: summary.rom,
    units: scale
      ? { velocity: "m/s", rom: "m" }
      : { velocity: "px/s", rom: "px" },
    trim: { start: state.trimStart, end: state.trimEnd },
    barSource: state.barSource,
    reps: summary.reps,
  };
}

function renderMetrics() {
  const tel = summarizeTelemetry();
  els.repCount.textContent = String(tel.repCount);
  els.meanVel.textContent = formatVel(tel.meanConcentricVelocity);
  els.peakVel.textContent = formatVel(tel.peakConcentricVelocity);
  els.romVal.textContent = formatRom(tel.rom);
  const active = countedReps();
  els.bestRepBtn.disabled = !active.length;
  els.worstRepBtn.disabled = !active.length;
  if (!state.reps.length) {
    els.repTable.innerHTML = `<tr><td colspan="8">No reps detected in the trimmed range.</td></tr>`;
  } else {
    els.repTable.innerHTML = state.reps
      .map(
        (r) => `<tr class="${r.removed ? "removed" : ""}">
          <td>${r.index}</td>
          <td>${r.bottomT.toFixed(2)}s</td>
          <td>${r.lockoutT.toFixed(2)}s</td>
          <td>${formatVel(r.meanV)}</td>
          <td>${formatVel(r.peakV)}</td>
          <td>${formatRom(r.rom)}</td>
          <td><button type="button" data-jump="${r.bottomT}">Jump</button></td>
          <td><button type="button" data-rep-toggle="${r.index}">${r.removed ? "Restore" : "Remove"}</button></td>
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
  const ys = smoothByTime(pts.map((s) => ({ t: s.t, y: s.p.y })));
  const series = velocitySeries(pts, ys).map((v, i) => ({
    t: pts[i].t,
    v: scale ? v * scale : v,
  }));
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
  resetTracking();
  els.video.currentTime = t;
}

function waitForVideoFrame() {
  if (els.video.paused || typeof els.video.requestVideoFrameCallback !== "function") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    els.video.requestVideoFrameCallback(() => resolve());
  });
}

function seekOnce(time) {
  return new Promise((resolve, reject) => {
    const finish = (err) => {
      els.video.removeEventListener("seeked", onSeeked);
      document.removeEventListener("visibilitychange", onVisibility);
      if (err) reject(err);
      else resolve();
    };
    const onSeeked = () => {
      waitForVideoFrame().then(() => finish(), finish);
    };
    const onVisibility = () => {
      if (!document.hidden) return;
      const err = new Error("paused");
      err.code = "hidden";
      finish(err);
    };
    els.video.addEventListener("seeked", onSeeked);
    document.addEventListener("visibilitychange", onVisibility);
    if (Math.abs(els.video.currentTime - time) < 0.001 && els.video.readyState >= 2) {
      onSeeked();
      return;
    }
    els.video.currentTime = time;
  });
}

async function waitForSeek(time) {
  await waitWithWatchdog(() => seekOnce(time), {
    timeoutMs: 2500,
    retries: 2,
    isHidden: () => document.hidden,
  });
}

async function acquireWorkLock() {
  if (state.wakeLock) return;
  state.wakeLock = await acquireWakeLock();
  if (!wakeLockSupported() && hintsVisible(state.settings)) els.wakeHint.hidden = false;
}

async function releaseWorkLock() {
  const lock = state.wakeLock;
  state.wakeLock = null;
  await releaseWakeLock(lock);
  if (state.workCount === 0) els.wakeHint.hidden = true;
}

async function beginWork() {
  state.workCount += 1;
  await acquireWorkLock();
}

async function endWork() {
  state.workCount = Math.max(0, state.workCount - 1);
  if (state.workCount === 0) await releaseWorkLock();
}

function waitUntilVisibleOrCancel() {
  if (!document.hidden || state.scan?.cancelled) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (!document.hidden || state.scan?.cancelled) {
        document.removeEventListener("visibilitychange", check);
        state.scanResume = null;
        resolve();
      }
    };
    state.scanResume = check;
    document.addEventListener("visibilitychange", check);
  });
}

function grabGrayFrame() {
  const { w, h } = videoSize();
  const canvas = state.barCanvas || document.createElement("canvas");
  state.barCanvas = canvas;
  const scale = Math.min(1, 180 / Math.max(w, h));
  canvas.width = Math.max(8, Math.round(w * scale));
  canvas.height = Math.max(8, Math.round(h * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(els.video, 0, 0, canvas.width, canvas.height);
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return {
    gray: toGrayscale(rgba, canvas.width, canvas.height),
    width: canvas.width,
    height: canvas.height,
    scale,
  };
}

function wristsInFrame(landmarks, frame) {
  if (!landmarks) return [];
  return [15, 16]
    .filter((id) => isVisible(landmarks[id]))
    .map((id) => ({ x: landmarks[id].x * frame.width, y: landmarks[id].y * frame.height }));
}

function seedTracker(frame, point, time) {
  return createBarTracker(
    { x: point.x, y: point.y, radius: Math.max(4, Math.round(point.radius || 6)), t: time },
    frame,
  );
}

function updateBarLabel() {
  if (state.settings.barMode === "wrists" && !state.barOverride) {
    els.barLabel.textContent = "Bar: wrists only";
    els.barHint.textContent = "Wrist tracking is on. Switch back to Auto plate in Settings to track the bar from the plate.";
    return;
  }
  els.barHint.textContent = "Each scan auto-detects the plate and tracks the bar. Use Adjust bar point if it locks onto the wrong spot.";
  if (state.barSource === "plate" && state.calibration?.auto) {
    els.barLabel.textContent = state.calibration.approximate
      ? "Bar: auto-detected plate (calibration approximate)"
      : "Bar: auto-detected plate (calibrated)";
  } else if (state.barSource === "plate") {
    els.barLabel.textContent = state.barOverride ? "Bar: manual point" : "Bar: auto-detected plate";
  } else {
    els.barLabel.textContent = "Bar: wrists (no plate found)";
  }
}

async function scanClip() {
  if (!state.landmarker) {
    setStatus("Pose model is still loading.");
    return;
  }
  state.scanning = true;
  els.scanBtn.disabled = true;
  els.cancelScanBtn.hidden = false;
  els.video.pause();
  const start = state.trimStart;
  const end = state.trimEnd;
  const step = 1 / Math.min(30, state.fps || 30);
  const times = [];
  for (let t = start; t <= end + 1e-4; t += step) times.push(Math.min(t, end));
  state.scan = createScanCursor(times);
  state.scan.barTracker = null;
  state.scan.barFrames = [];
  state.scan.plate = null;
  resetTracking();
  await beginWork();
  try {
    while (scanAction(state.scan) !== "done") {
      const action = scanAction(state.scan);
      if (action === "cancel") break;
      if (action === "pause" || document.hidden) {
        pauseScan(state.scan);
        const progress = scanProgress(state.scan.index, state.scan.times.length);
        setStatus(`Scan paused at frame ${progress.done}/${progress.total} (${progress.pct}%).`);
        await waitUntilVisibleOrCancel();
        if (state.scan.cancelled) break;
        resumeScan(state.scan);
        await acquireWorkLock();
        continue;
      }
      const index = state.scan.index;
      setStatus(scanProgress(index + 1, state.scan.times.length).label);
      try {
        await waitForSeek(state.scan.times[index]);
      } catch (err) {
        if (err.code === "hidden" || document.hidden) {
          pauseScan(state.scan);
          continue;
        }
        throw new Error("Scan stalled while seeking. Try again with the screen on.");
      }
      const raw = detectRawPose();
      const time = els.video.currentTime;
      const gray = grabGrayFrame();
      state.scan.scale = gray.scale;
      let bar = null;
      if (!state.scan.barTracker) {
        let seed = null;
        if (state.barOverride) {
          seed = {
            x: state.barOverride.x * gray.scale,
            y: state.barOverride.y * gray.scale,
            radius: 6,
          };
        } else if (state.settings.barMode !== "wrists") {
          const plate = pickPlate(detectPlates(gray.gray, gray.width, gray.height), wristsInFrame(raw, gray));
          if (plate) {
            seed = plate;
            state.scan.plate = plate;
          }
        }
        if (seed) state.scan.barTracker = seedTracker(gray, seed, time);
      }
      if (state.scan.barTracker) {
        const tracked = trackBarFrame(state.scan.barTracker, gray, time);
        if (!tracked && !state.barOverride && state.settings.barMode !== "wrists") {
          const plate = pickPlate(detectPlates(gray.gray, gray.width, gray.height), wristsInFrame(raw, gray));
          if (plate) {
            state.scan.plate = plate;
            state.scan.barTracker = seedTracker(gray, plate, time);
            bar = { x: plate.x / gray.scale, y: plate.y / gray.scale };
          }
        } else if (tracked) {
          bar = { x: tracked.x / gray.scale, y: tracked.y / gray.scale };
        }
      }
      if (bar) state.scan.barFrames.push({ t: time, bar });
      const frame = raw ? { t: time, landmarks: raw } : null;
      if (frame) {
        const preview = sampleFromLandmarks(state.liveStabilizer.push(raw, time), time);
        preview.bar = bar;
        state.lastPose = preview;
        drawScene(preview);
      }
      completeScanFrame(state.scan, frame);
    }
    if (state.scan.cancelled) {
      setStatus("Scan cancelled.");
      return;
    }
    const rawFrames = state.scan.frames.filter(Boolean);
    const samples = stabilizeScan(rawFrames).map((frame) => sampleFromLandmarks(frame.landmarks, frame.t));
    for (const sample of samples) {
      const hit = state.scan.barFrames.find((item) => Math.abs(item.t - sample.t) < 0.04);
      if (hit) sample.bar = hit.bar;
    }
    if (!samples.length && state.scan.barFrames.length) {
      for (const hit of state.scan.barFrames) samples.push({ t: hit.t, bar: hit.bar, landmarks: null, wrist: null, hip: null });
    }
    state.barSource = samples.some((sample) => sample.bar) ? "plate" : "wrist";
    if (state.barSource === "plate" && state.scan.plate && !state.calibration?.manual) {
      const diameterPx = state.scan.plate.diameter / (state.scan.scale || 1);
      const auto = calibrationFromPlate({
        ...state.scan.plate,
        diameter: diameterPx,
      }, plateMeters());
      if (auto.calibrated) {
        state.calibration = {
          metersPerPixel: auto.metersPerPixel,
          auto: true,
          approximate: false,
          points: null,
          diameterPx,
        };
        els.calLabel.textContent = `Scale: auto from plate, ${(auto.metersPerPixel).toExponential(3)} m/px`;
      } else {
        els.calLabel.textContent = "Scale: plate seen at an angle, calibration approximate or unavailable";
      }
    }
    updateBarLabel();
    state.samples = samples;
    state.reps = detectReps(samples, els.liftSelect.value, { metersPerPixel: metersPerPixel() });
    renderMetrics();
    renderTrackingQuality(samples);
    els.analyzeBtn.disabled = samples.length === 0;
    els.exportBtn.disabled = false;
    els.rescanNote.hidden = true;
    setStatus(
      samples.length
        ? `Scan complete: ${samples.length} pose frames, ${countedReps().length} reps.`
        : "No pose detected. Try a clearer side or 45° view.",
    );
  } catch (err) {
    setStatus(err.message || "Pose scan failed. Try again.");
  } finally {
    state.scanning = false;
    state.scan = null;
    els.scanBtn.disabled = false;
    els.cancelScanBtn.hidden = true;
    await endWork();
  }
}

function renderTrackingQuality(frames = state.samples) {
  const quality = trackingQuality(frames);
  els.trackQuality.textContent = frames.length
    ? `Tracking quality: ${Math.round(quality * 100)}% of frames`
    : "Tracking quality: scan a clip";
  const hint = els.liftSelect.value === "bench" && !state.barOverride
    ? "Bench arms are often hidden from the foot end. The scan tracks the plate automatically."
    : trackingHint(els.liftSelect.value, quality);
  const showHint = Boolean(hint) && hintsVisible(state.settings);
  els.trackHint.hidden = !showHint;
  els.trackHint.textContent = hint || "";
}

function pickKeyframeTimes() {
  const times = [];
  if (countedReps().length) {
    for (const rep of countedReps()) {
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
  await beginWork();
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
    state.reportFromScan = true;
    renderReport(state.lastReport);
    await saveHistory(state.lastReport);
    setStatus("Critique ready.");
  } catch (err) {
    setStatus(err.message || "Analyze failed.");
  } finally {
    els.analyzeBtn.disabled = false;
    await endWork();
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
    `Bar path: ${tel.barSource === "plate" ? "plate tracking" : "wrist tracking"}`,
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
    id: entry.id || `${Date.now()}`,
    createdAt: entry.createdAt || new Date().toISOString(),
    ...entry,
  };
  state.lastReport = record;
  try {
    const db = await openHistoryDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const prev = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]").filter((item) => item.id !== record.id);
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

async function clearHistory() {
  if (!window.confirm("Clear all saved reports?")) return;
  try {
    const db = await openHistoryDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    localStorage.removeItem(HISTORY_KEY);
  }
  localStorage.removeItem(HISTORY_KEY);
  await renderHistory();
  setStatus("History cleared.");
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
        state.reportFromScan = false;
        renderReport(found);
      }
    });
  });
}

async function exportWebm() {
  if (!els.video.src) return;
  setStatus("Exporting annotated WebM…");
  await beginWork();
  try {
    await exportWebmFrames();
  } catch (err) {
    setStatus(err.message || "Export failed. Try scanning the clip again.");
  } finally {
    await endWork();
  }
}

async function exportWebmFrames() {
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
    if (els.showPose.checked && pose?.landmarks) {
      ctx.save();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#5ce1ff";
      ctx.fillStyle = "#d6ff4b";
      for (const [a, b] of POSE_CONNECTIONS) {
        const start = pose.landmarks[a];
        const end = pose.landmarks[b];
        if (!isVisible(start) || !isVisible(end)) continue;
        ctx.beginPath();
        ctx.moveTo(start.x * w, start.y * h);
        ctx.lineTo(end.x * w, end.y * h);
        ctx.stroke();
      }
      for (const landmark of pose.landmarks) {
        if (!isVisible(landmark)) continue;
        ctx.beginPath();
        ctx.arc(landmark.x * w, landmark.y * h, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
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
    if (els.showTrail.checked) {
      if (state.samples.some((sample) => sample.bar)) stroke("bar", "#d6ff4b");
      else if (els.trackWrist.checked) stroke("wrist", "#d6ff4b");
      if (els.trackHip.checked) stroke("hip", "#ff7ad9");
    }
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
    els.trackBarBtn,
    els.clearBarBtn,
    els.calibrateBtn,
    els.clearCalBtn,
    els.scanBtn,
    els.exportBtn,
  ].forEach((el) => {
    el.disabled = !on;
  });
}

function renderFilmGuide() {
  const guide = FILM_GUIDES[els.liftSelect.value] || FILM_GUIDES.custom;
  const tips = [...guide.tips, ...COMMON_FILM_TIPS];
  els.guideTips.innerHTML = tips.map((tip) => `<li>${escapeHtml(tip)}</li>`).join("");
  if (!guide.image) {
    els.guidePicture.hidden = true;
    els.guideImage.removeAttribute("src");
    els.guideWebp.removeAttribute("srcset");
    els.guideImage.alt = "";
    return;
  }
  els.guidePicture.hidden = false;
  els.guideWebp.srcset = `/guides/angle-${guide.image}.webp`;
  els.guideImage.src = `/guides/angle-${guide.image}.jpg`;
  els.guideImage.alt = guide.alt;
}

function restoreFilmGuide() {
  const saved = localStorage.getItem(GUIDE_KEY);
  els.filmGuide.open = saved == null ? true : saved === "open";
}

function persistSettings() {
  state.settings = saveSettings(state.settings);
}

function applySettingsToUi() {
  els.showTips.checked = state.settings.showTips;
  els.trackWrist.checked = state.settings.showWrist;
  els.trackHip.checked = state.settings.showHip;
  els.showPose.checked = state.settings.showPose;
  els.showTrail.checked = state.settings.showTrail;
  els.qualitySelect.value = state.settings.quality;
  els.barModeSelect.value = state.settings.barMode;
  els.plateMm.value = String(state.settings.plateMm);
  els.unitsSelect.value = state.settings.units;
  applyHintVisibility();
  updateBarLabel();
}

function applyHintVisibility() {
  const show = hintsVisible(state.settings);
  els.filmGuide.hidden = !show;
  els.barHint.hidden = !show;
  if (!show) {
    els.trackHint.hidden = true;
    els.wakeHint.hidden = true;
  } else if (state.samples.length) {
    renderTrackingQuality(state.samples);
  }
}

function setTipsVisible(show, announce = false) {
  state.settings.showTips = show;
  persistSettings();
  els.showTips.checked = show;
  applyHintVisibility();
  if (!show && announce) {
    els.tipsOffNote.hidden = false;
    clearTimeout(state.tipsNoteTimer);
    state.tipsNoteTimer = setTimeout(() => {
      els.tipsOffNote.hidden = true;
    }, 4000);
  } else if (show) {
    els.tipsOffNote.hidden = true;
  }
}

function noteRescanNeeded() {
  els.rescanNote.hidden = false;
}

function applyPlateDiameter() {
  const next = Number(els.plateMm.value);
  state.settings.plateMm = next;
  persistSettings();
  els.plateMm.value = String(state.settings.plateMm);
  if (!state.calibration) return;
  if (state.calibration.points?.length === 2) {
    const px = dist(state.calibration.points[0], state.calibration.points[1]);
    if (px >= 4) state.calibration.metersPerPixel = plateMeters() / px;
  } else if (state.calibration.diameterPx) {
    state.calibration.metersPerPixel = plateMeters() / state.calibration.diameterPx;
  }
  els.calLabel.textContent = `Scale: ${state.calibration.metersPerPixel.toExponential(3)} m/px from ${state.settings.plateMm} mm plate`;
  if (state.samples.length) {
    state.reps = detectReps(state.samples, els.liftSelect.value, { metersPerPixel: metersPerPixel() });
    renderMetrics();
  }
}

function focusableIn(root) {
  return [...root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.getClientRects().length);
}

function openSettings() {
  state.settingsReturnFocus = document.activeElement;
  els.settingsDialog.showModal();
  const first = focusableIn(els.settingsDialog)[0];
  first?.focus();
}

function closeSettings() {
  if (els.settingsDialog.open) els.settingsDialog.close();
  state.settingsReturnFocus?.focus?.();
}

function rememberFilmGuide() {
  localStorage.setItem(GUIDE_KEY, els.filmGuide.open ? "open" : "closed");
}

async function onFile(file) {
  if (!file) return;
  if (localStorage.getItem(GUIDE_KEY) == null) {
    els.filmGuide.open = false;
    rememberFilmGuide();
  }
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
  state.barOverride = null;
  state.barSource = "wrist";
  state.lastPose = null;
  updateBarLabel();
  resetTracking();
  renderTrackingQuality([]);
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
      try {
        pose = detectPose(els.video.currentTime) || pose;
        state.lastPose = pose;
      } catch (err) {
        els.video.pause();
        els.playBtn.textContent = "Play";
        setStatus(err.message || "Pose tracking failed. Try scanning the clip again.");
      }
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
  els.cancelScanBtn.addEventListener("click", () => {
    if (!state.scan) return;
    cancelScan(state.scan);
    state.scanResume?.();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (state.scanning && state.scan) pauseScan(state.scan);
      return;
    }
    if (state.workCount > 0) acquireWorkLock();
    state.scanResume?.();
  });
  els.analyzeBtn.addEventListener("click", () => runCritique());
  els.exportBtn.addEventListener("click", () => exportWebm());
  els.trackBarBtn.addEventListener("click", () => {
    state.barPick = true;
    state.calibrating = false;
    els.stage.classList.add("calibrating");
    setStatus("Pause, then tap the plate center or bar end.");
  });
  els.clearBarBtn.addEventListener("click", () => {
    state.barOverride = null;
    state.barPick = false;
    els.stage.classList.remove("calibrating");
    updateBarLabel();
    setStatus("Manual bar point cleared. The next scan will auto-detect the plate.");
  });
  els.calibrateBtn.addEventListener("click", () => {
    closeSettings();
    state.calibrating = true;
    state.calPoints = [];
    els.stage.classList.add("calibrating");
    setStatus(`Tap both edges of a ${state.settings.plateMm} mm plate.`);
  });
  els.clearCalBtn.addEventListener("click", () => {
    state.calibration = null;
    state.calPoints = [];
    els.calLabel.textContent = "Scale: uncalibrated (px units)";
    renderMetrics();
  });
  els.overlay.addEventListener("click", (ev) => {
    if (state.barPick) {
      const point = overlayPointFromEvent(ev);
      state.barOverride = { ...point, t: els.video.currentTime };
      state.barPick = false;
      state.barSource = "plate";
      els.stage.classList.remove("calibrating");
      updateBarLabel();
      drawScene(state.lastPose);
      setStatus("Bar point set. Scan the clip to track it.");
      return;
    }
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
        metersPerPixel: plateMeters() / px,
        manual: true,
        points: [...state.calPoints],
      };
      state.calibrating = false;
      els.stage.classList.remove("calibrating");
      els.calLabel.textContent = `Scale: ${(plateMeters() / px).toExponential(3)} m/px from ${state.settings.plateMm} mm plate`;
      if (state.samples.length) {
        state.reps = detectReps(state.samples, els.liftSelect.value, { metersPerPixel: metersPerPixel() });
        renderMetrics();
      }
      setStatus("Calibration saved. Velocity is now in m/s and ROM in cm.");
    }
  });
  els.repTable.addEventListener("click", async (ev) => {
    const jump = ev.target.closest("button[data-jump]");
    if (jump) seekTo(Number(jump.dataset.jump));
    const toggle = ev.target.closest("button[data-rep-toggle]");
    if (!toggle) return;
    const rep = state.reps.find((item) => String(item.index) === toggle.dataset.repToggle);
    if (!rep) return;
    rep.removed = !rep.removed;
    renderMetrics();
    if (state.lastReport && state.reportFromScan) {
      state.lastReport = { ...state.lastReport, telemetry: summarizeTelemetry() };
      renderReport(state.lastReport);
      await saveHistory(state.lastReport);
    }
    setStatus(rep.removed ? `Rep ${rep.index} removed from the count.` : `Rep ${rep.index} restored.`);
  });
  els.bestRepBtn.addEventListener("click", () => {
    const best = [...countedReps()].sort((a, b) => b.meanV - a.meanV)[0];
    if (best) seekTo(best.bottomT);
  });
  els.worstRepBtn.addEventListener("click", () => {
    const worst = [...countedReps()].sort((a, b) => a.meanV - b.meanV)[0];
    if (worst) seekTo(worst.bottomT);
  });
  els.copyBtn.addEventListener("click", async () => {
    const text = summaryText();
    await navigator.clipboard.writeText(text);
    setStatus("Summary copied.");
  });
  els.liftSelect.addEventListener("change", () => {
    renderFilmGuide();
    if (state.samples.length) {
      state.reps = detectReps(state.samples, els.liftSelect.value, { metersPerPixel: metersPerPixel() });
      renderMetrics();
      renderTrackingQuality(state.samples);
    }
  });
  els.qualitySelect.addEventListener("change", () => {
    state.settings.quality = els.qualitySelect.value;
    persistSettings();
    noteRescanNeeded();
    loadPose();
  });
  els.barModeSelect.addEventListener("change", () => {
    state.settings.barMode = els.barModeSelect.value;
    persistSettings();
    noteRescanNeeded();
    updateBarLabel();
  });
  els.unitsSelect.addEventListener("change", () => {
    state.settings.units = els.unitsSelect.value;
    persistSettings();
    renderMetrics();
  });
  els.plateMm.addEventListener("change", () => applyPlateDiameter());
  const persistDisplay = () => {
    state.settings.showTips = els.showTips.checked;
    state.settings.showWrist = els.trackWrist.checked;
    state.settings.showHip = els.trackHip.checked;
    state.settings.showPose = els.showPose.checked;
    state.settings.showTrail = els.showTrail.checked;
    persistSettings();
    if (state.settings.showTips) els.tipsOffNote.hidden = true;
    applyHintVisibility();
    drawScene(state.lastPose);
  };
  [els.showTips, els.trackWrist, els.trackHip, els.showPose, els.showTrail].forEach((el) => {
    el.addEventListener("change", persistDisplay);
  });
  els.hideTipsBtn.addEventListener("click", () => setTipsVisible(false, true));
  els.settingsBtn.addEventListener("click", () => openSettings());
  els.settingsCloseBtn.addEventListener("click", () => closeSettings());
  els.settingsDialog.addEventListener("click", (ev) => {
    if (ev.target === els.settingsDialog) closeSettings();
  });
  els.settingsDialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    closeSettings();
  });
  els.settingsDialog.addEventListener("keydown", (ev) => {
    if (ev.key !== "Tab") return;
    const items = focusableIn(els.settingsDialog);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  });
  els.clearHistoryBtn.addEventListener("click", () => clearHistory());
  els.filmGuide.addEventListener("toggle", rememberFilmGuide);
  window.addEventListener("resize", () => drawScene(state.lastPose));
}

bindUi();
applySettingsToUi();
restoreFilmGuide();
renderFilmGuide();
renderHistory();
loadPose();
tick();
