export function fmtTime(ms) {
  const t = Math.floor(ms / 100), m = Math.floor(t / 600), s = Math.floor((t % 600) / 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${t % 10}`;
}
const toMs = (s) => { const [m, r] = s.split(":"); return Math.round((+m * 60 + +r) * 1000); };

export const serialize = (turns) =>
  turns.map((t) => `[${fmtTime(t.startMs)}-${fmtTime(t.endMs)}] ${t.speaker}: ${t.text}`).join("\n") + "\n";

// Tolerant parse: a line that is not a turn header is a continuation of the
// previous turn's text (so multi-line edited text round-trips), and stray
// lines before the first header are skipped instead of failing the open.
// (A continuation line that itself looks like a header is inherently
// ambiguous in this plain-text format and starts a new turn.)
export function parse(text) {
  const turns = [];
  const lines = String(text ?? "").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop(); // serialize's trailing \n
  for (const l of lines) {
    const m = l.match(/^\[(\d+:\d+\.\d)-(\d+:\d+\.\d)\] (강사|학생): ([\s\S]*)$/);
    if (m) turns.push({ startMs: toMs(m[1]), endMs: toMs(m[2]), speaker: m[3], text: m[4] });
    else if (turns.length) turns[turns.length - 1].text += "\n" + l;
  }
  return turns;
}

// localStorage history list: corrupt JSON or a non-array value must not
// break the whole history UI.
export function parseStoredList(raw) {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
