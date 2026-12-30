export function nextPoseTimestamp(lastTs, nowMs) {
  const now = Math.max(0, Math.round(Number(nowMs) || 0));
  if (!Number.isFinite(lastTs) || lastTs < 0) return now;
  return Math.max(lastTs + 1, now);
}

export function friendlyPoseError(err) {
  const message = String(err?.message || err || "");
  if (/timestamp mismatch|INVALID_ARGUMENT|norm_rect/i.test(message)) {
    return "Pose tracking lost sync. Scan the clip again.";
  }
  return "Pose tracking failed. Try scanning the clip again.";
}
