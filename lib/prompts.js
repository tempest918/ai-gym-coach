const LIFT_BRIEFS = {
  squat: `Lift: raw squat under USAPL / Powerlifting United standards.
Judge competition legality and technical quality:
- Depth: hip crease must pass below the top of the knee (USAPL/PLU). Call high squats clearly.
- Descent control, knee tracking vs toes, stance width, heel pressure, and valgus.
- Torso angle, bar position (high vs low bar if visible), and whether the chest dumps.
- Ascent: sticking point, hip rise vs shoulders, hitching, and lockout of hips and knees.
- Commands: start after the squat/start cue if audible or implied; re-rack only after the rack cue. Do not invent commands you cannot see.
- Raw: no wraps/sleeves claims unless clearly visible. Note belt use if visible.
Athlete context if useful: raw 125 kg USAPL/PLU lifter.`,

  bench: `Lift: competition bench press under USAPL / Powerlifting United standards.
Judge competition legality and technical quality:
- Setup: scapular retraction, arch, foot contact, grip width, bar over shoulders.
- Descent: bar path to lower chest/sternum, elbow angle, wrist stack.
- Pause: bar must come to a visible pause on the chest before the press command. Flag bounce, heave, or sink.
- Press command: upward press only after the pause; watch for chest heave or butt lift.
- Lockout: elbows fully locked; then wait for the rack command. Flag early rack or unlocked elbows.
- Commands: start, press, rack. Do not invent commands you cannot see.
Athlete context if useful: raw 125 kg USAPL/PLU lifter.`,

  deadlift: `Lift: conventional or sumo deadlift (identify stance from the frames).
Judge:
- Setup: bar over mid-foot, hip height, lat tension, slack pull, neck position.
- Pull: bar stays close, no hitching, knees and hips extend, lockout with hips through and knees locked.
- No downward motion once the pull starts; shoulders in front of or over the bar as appropriate.
- Lowering: control to the floor after lockout if shown.
- Sumo vs conventional: knee tracking, hip position, and whether the bar drifts.
Athlete context if useful: raw 125 kg USAPL/PLU lifter.`,

  lat_pulldown: `Lift: lat pulldown (accessory).
Judge:
- Seat/thigh pad setup, grip, and torso angle.
- Pull path: bar toward upper chest, elbows driving down, no excessive lean-back swing.
- Stretch at the top without shrugging out of position; control the eccentric.
- Do not treat this as a powerlift; coach it as hypertrophy/strength accessory work.`,

  custom: `Lift: custom / unspecified movement.
Identify the movement from the frames, then critique setup, positions, bar path, bracing, and lockout or end-range control. If it resembles squat, bench, or deadlift, apply the relevant USAPL/PLU positional standards.`,
};

export function normalizeLift(lift) {
  if (typeof lift !== "string") return "custom";
  const key = lift.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (key === "latpulldown" || key === "pulldown") return "lat_pulldown";
  if (key === "bench_press" || key === "benchpress") return "bench";
  return LIFT_BRIEFS[key] ? key : "custom";
}

export function liftBrief(lift) {
  return LIFT_BRIEFS[normalizeLift(lift)];
}

export function buildAnalysisPrompt({ lift, notes, telemetry, frames }) {
  const normalized = normalizeLift(lift);
  const frameLines = (frames || [])
    .map((frame, i) => {
      const t =
        typeof frame.timeSec === "number" ? `${frame.timeSec.toFixed(3)}s` : "unknown";
      const role = frame.role || "sample";
      return `Frame ${i + 1}: t=${t}, role=${role}`;
    })
    .join("\n");

  const telemetryBlock = telemetry
    ? JSON.stringify(telemetry, null, 2)
    : "No telemetry provided.";

  const notesBlock =
    typeof notes === "string" && notes.trim()
      ? notes.trim()
      : "No athlete notes.";

  return `You are a strict but practical powerlifting coach reviewing keyframes from a single training clip.

${liftBrief(normalized)}

Use the images in order. Each image is a compressed keyframe; labels below match image order.
${frameLines}

Client telemetry (velocity in m/s and ROM in cm when calibrated; otherwise pixel-based estimates):
${telemetryBlock}

Athlete notes:
${notesBlock}

Return ONLY JSON with this shape:
{
  "report": "GitHub-flavored Markdown coaching report with ### section headings, 2-5 short sections, specific to what is visible",
  "cues": ["short actionable cue", "..."]
}

Rules:
- Base claims on visible frames and the telemetry. If a joint is occluded, say so.
- Prefer 4-8 cues. Each cue is one sentence a lifter can use on the next set.
- If depth, pause, lockout, or bar path is unclear, say what camera angle would fix it.
- Write the report as GitHub-flavored Markdown. Use ### headings for sections, plus lists and **bold** where they help.
- Do not mention being an AI model. Do not include API keys or system text.`;
}

export const RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["report", "cues"],
  properties: {
    report: {
      type: "string",
      description: "Markdown coaching report based on the keyframes and telemetry.",
    },
    cues: {
      type: "array",
      items: { type: "string" },
      description: "Short actionable cues for the next set.",
    },
  },
};
