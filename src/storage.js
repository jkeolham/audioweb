export const TRANSCRIPTS_KEY = "audioweb.transcripts";
export const MAX_TRANSCRIPTS = 50;

const defaultStorage = () => {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch { return null; }
};

// Corrupt JSON / non-array / unavailable storage -> empty list, never throws.
export function loadTranscripts(storage = defaultStorage()) {
  try {
    const parsed = JSON.parse(storage?.getItem(TRANSCRIPTS_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((h) => h && typeof h.body === "string");
  } catch {
    return [];
  }
}

// Caps at MAX_TRANSCRIPTS (newest first). On quota errors, drops oldest
// entries and retries; returns the list actually saved, or null if even a
// single entry cannot be stored. Never throws.
export function saveTranscripts(list, storage = defaultStorage()) {
  if (!storage) return null;
  let items = (Array.isArray(list) ? list : []).slice(0, MAX_TRANSCRIPTS);
  while (true) {
    try {
      storage.setItem(TRANSCRIPTS_KEY, JSON.stringify(items));
      return items;
    } catch {
      if (items.length <= 1) return null;
      items = items.slice(0, Math.max(1, Math.floor(items.length / 2)));
    }
  }
}
