export function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor((x.length * to) / from), out = new Float32Array(n), k = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * k, j = Math.floor(p), f = p - j;
    out[i] = x[j] * (1 - f) + (x[j + 1] ?? x[j]) * f;
  }
  return out;
}

export function floatToInt16(x) {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) { const v = Math.max(-1, Math.min(1, x[i])); out[i] = v < 0 ? v * 32768 : v * 32767; }
  return out;
}

// Adaptive threshold from the window-peak distribution: the 10th
// percentile approximates the noise floor (pauses), the max the speech
// level. Quiet recordings get a lower bar than the old fixed 0.015 and
// noisy ones a bar above the floor. Clamped so all-speech (floor near
// speech level) and near-silence stay sane. An explicit threshold wins.
export function adaptiveThreshold(peaks) {
  if (!peaks.length) return 0.015;
  const sorted = [...peaks].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const max = sorted[sorted.length - 1];
  return Math.min(0.1, Math.max(0.004, floor * 2, max * 0.05));
}

export function splitTurns(x, rate, { threshold, minSilenceMs = 400, minTurnMs = 150 } = {}) {
  const win = Math.floor(rate * 0.02), minSil = Math.ceil(minSilenceMs / 20), turns = [];
  const peaks = [];
  for (let w = 0; w * win < x.length; w++) {
    let peak = 0;
    for (let i = w * win, e = Math.min(i + win, x.length); i < e; i++) peak = Math.max(peak, Math.abs(x[i]));
    peaks.push(peak);
  }
  const thr = threshold ?? adaptiveThreshold(peaks);
  let start = -1, lastVoice = -1, silent = 0;
  const close = () => {
    if (start >= 0 && ((lastVoice - start) / rate) * 1000 >= minTurnMs) turns.push({ start, end: lastVoice });
    start = -1;
  };
  peaks.forEach((peak, w) => {
    if (peak >= thr) { if (start < 0) start = w * win; lastVoice = Math.min((w + 1) * win, x.length); silent = 0; }
    else if (start >= 0 && ++silent >= minSil) close();
  });
  close();
  return turns;
}

export const labelTurns = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? "학생" : "강사"));
export const invertLabels = (l) => l.map((s) => (s === "강사" ? "학생" : "강사"));

export function isBeepTone(samples, rate, { minFreq = 300, maxFreq = 3500, maxCv = 0.18 } = {}) {
  if (!samples || samples.length < rate * 0.05) return false;

  const zc = [];
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1] < 0 && samples[i] >= 0) || (samples[i - 1] > 0 && samples[i] <= 0)) {
      zc.push(i);
    }
  }

  if (zc.length < 15) return false;

  const intervals = [];
  for (let i = 1; i < zc.length; i++) {
    intervals.push(zc[i] - zc[i - 1]);
  }

  const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  if (mean <= 0) return false;

  const estimatedFreq = rate / (2 * mean);
  if (estimatedFreq < minFreq || estimatedFreq > maxFreq) return false;

  let variance = 0;
  for (const iv of intervals) {
    const diff = iv - mean;
    variance += diff * diff;
  }
  const std = Math.sqrt(variance / intervals.length);
  const cv = std / mean;

  return cv <= maxCv;
}

export function filterIntroBeep(turns, fullAudio, rate, { maxStartSec = 3.5, maxDurationSec = 1.2 } = {}) {
  if (!turns || !turns.length) return [];
  const result = [];
  let pastIntro = false;

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const startSec = t.start / rate;
    const durSec = (t.end - t.start) / rate;

    if (!pastIntro && startSec <= maxStartSec && durSec <= maxDurationSec) {
      const seg = fullAudio.subarray(t.start, t.end);
      if (isBeepTone(seg, rate)) {
        continue;
      } else {
        pastIntro = true;
      }
    } else {
      pastIntro = true;
    }
    result.push(t);
  }

  return result;
}

// --- Speaker assignment (item 16) ---
// Previously labels simply alternated (i%2), so one speaker pausing
// mid-thought split into two turns and flipped every later label.
// Now each turn gets acoustic features and turns are split into two
// deterministic clusters; the cluster holding the first turn is the
// instructor (same assumption as before, flip button still fixes it).

function framePitch(x, rate, start, len) {
  // Normalized autocorrelation pitch, 70-400 Hz. Returns Hz or 0.
  const minLag = Math.floor(rate / 400), maxLag = Math.min(Math.floor(rate / 70), len - 1);
  let energy = 0;
  for (let i = 0; i < len; i++) energy += x[start + i] * x[start + i];
  if (energy <= 1e-9) return 0;
  let bestLag = 0, best = 0.3; // require a reasonably periodic frame
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < len; i++) s += x[start + i] * x[start + i + lag];
    const v = s / energy;
    if (v > best) { best = v; bestLag = lag; }
  }
  return bestLag ? rate / bestLag : 0;
}

const BANDS = [200, 400, 800, 1600, 3200];
function bandEnergies(x, rate, start, len) {
  return BANDS.map((f) => {
    const w = (2 * Math.PI * f) / rate, cw = Math.cos(w), coeff = 2 * cw;
    let s0 = 0, s1 = 0, s2 = 0;
    for (let i = 0; i < len; i++) { s0 = x[start + i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
    return Math.max(1e-12, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  });
}

const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// Feature vector per turn: [logPitch, logCentroid, zcr, logRms, channelBalance]
// channelBalance is log(L/R energy) when stereo channels are supplied
// (phone recordings often put each party on its own channel), else 0.
export function turnFeatures(x, rate, range, channels = null) {
  const len = Math.max(0, range.end - range.start);
  const frameLen = Math.min(len, Math.floor(rate * 0.04));
  const pitches = [], centroids = [];
  let zc = 0, sq = 0;
  for (let i = range.start; i < range.end; i++) {
    sq += x[i] * x[i];
    if (i > range.start && (x[i - 1] < 0) !== (x[i] < 0)) zc++;
  }
  if (frameLen > rate * 0.02) {
    const step = Math.max(frameLen, Math.floor(len / 24));
    for (let s = range.start; s + frameLen <= range.end; s += step) {
      const p = framePitch(x, rate, s, frameLen);
      if (p) pitches.push(Math.log(p));
      const be = bandEnergies(x, rate, s, frameLen);
      const tot = be.reduce((a, b) => a + b, 0);
      centroids.push(be.reduce((a, e, i) => a + e * Math.log(BANDS[i]), 0) / tot);
    }
  }
  let balance = 0;
  if (channels && channels.length >= 2) {
    let el = 0, er = 0;
    for (let i = range.start; i < range.end; i++) { el += channels[0][i] ** 2; er += channels[1][i] ** 2; }
    balance = Math.log((el + 1e-12) / (er + 1e-12));
  }
  return [
    pitches.length ? median(pitches) : Math.log(150),
    centroids.length ? median(centroids) : Math.log(800),
    len ? zc / len : 0,
    Math.log(Math.sqrt(sq / Math.max(1, len)) + 1e-9),
    balance,
  ];
}

const WEIGHTS = [2, 1, 0.5, 0.5, 3];

export function assignSpeakers(ranges, x, rate, channels = null) {
  const n = ranges.length;
  if (n === 0) return [];
  if (n === 1) return ["강사"];
  const feats = ranges.map((r) => turnFeatures(x, rate, r, channels));
  // z-score each dimension across turns so units do not dominate
  const dims = feats[0].length, z = feats.map((f) => [...f]);
  for (let d = 0; d < dims; d++) {
    const mean = feats.reduce((a, f) => a + f[d], 0) / n;
    const sd = Math.sqrt(feats.reduce((a, f) => a + (f[d] - mean) ** 2, 0) / n);
    for (let i = 0; i < n; i++) z[i][d] = sd > 1e-9 ? Math.max(-3, Math.min(3, (feats[i][d] - mean) / sd)) : 0;
  }
  const dist2 = (a, b) => a.reduce((s, v, d) => s + WEIGHTS[d] * (v - b[d]) ** 2, 0);
  // deterministic init: the two most dissimilar turns
  let ci = 0, cj = 1, best = -1;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const d = dist2(z[i], z[j]);
    if (d > best) { best = d; ci = i; cj = j; }
  }
  let centroids = [[...z[ci]], [...z[cj]]];
  let assign = new Array(n).fill(0);
  const w = ranges.map((r) => Math.sqrt(Math.max(1, r.end - r.start)));
  for (let iter = 0; iter < 50; iter++) {
    const next = z.map((f) => (dist2(f, centroids[0]) <= dist2(f, centroids[1]) ? 0 : 1));
    if (next.every((v, i) => v === assign[i]) && iter > 0) break;
    assign = next;
    centroids = [0, 1].map((c) => {
      const idx = z.map((_, i) => i).filter((i) => assign[i] === c);
      if (!idx.length) return centroids[c];
      const tw = idx.reduce((a, i) => a + w[i], 0);
      return centroids[c].map((_, d) => idx.reduce((a, i) => a + z[i][d] * w[i], 0) / tw);
    });
  }
  // If the two clusters are not actually distinguishable, clustering is
  // noise: fall back to the old alternation rather than invent speakers.
  if (Math.sqrt(dist2(centroids[0], centroids[1])) < 0.8) return labelTurns(n);
  const instructorCluster = assign[0];
  return assign.map((c) => (c === instructorCluster ? "강사" : "학생"));
}

// Merge adjacent turns assigned to the same speaker (a pause inside one
// person's speech) when the gap is short; long gaps stay separate turns
// with the same label so timestamps remain honest.
export function mergeSameSpeaker(ranges, labels, rate, maxGapMs = 3000) {
  const outRanges = [], outLabels = [];
  ranges.forEach((r, i) => {
    const last = outRanges[outRanges.length - 1];
    if (last && outLabels[outLabels.length - 1] === labels[i] &&
        ((r.start - last.end) / rate) * 1000 <= maxGapMs) {
      last.end = r.end;
    } else {
      outRanges.push({ ...r });
      outLabels.push(labels[i]);
    }
  });
  return { ranges: outRanges, labels: outLabels };
}
