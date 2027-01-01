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

export function splitTurns(x, rate, { threshold, minSilenceMs = 500, minTurnMs = 250 } = {}) {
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

export const otherSpeaker = (s) => (s === "강사" ? "학생" : "강사");
export const labelTurns = (n, first = "강사") =>
  Array.from({ length: n }, (_, i) => (i % 2 ? otherSpeaker(first) : first));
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


// ---------------------------------------------------------------------------
// Voice-based speaker labelling.
//
// The old labelling simply alternated instructor/student per turn, so two
// consecutive turns by the same person (or a short back-channel) shifted
// every following label and the dialogue looked mixed up.  Instead each
// turn gets a compact voiceprint (MFCC-like spectral envelope + pitch) and
// the turns are clustered into two speakers.  The cluster containing the
// first turn is the instructor (the caller speaks first, as before).  When
// the two voices are not separable with confidence we fall back to the old
// alternating labels rather than guessing.
// ---------------------------------------------------------------------------

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi; cwi = cwr * wi + cwi * wr; cwr = nwr;
      }
    }
  }
}

const MEL_BANDS = 16;
const melOf = (f) => 2595 * Math.log10(1 + f / 700);
const freqOf = (m) => 700 * (10 ** (m / 2595) - 1);

export function speakerFeature(x, rate, turn) {
  const N = 1024, hop = Math.floor(rate * 0.1);
  const start = Math.max(0, turn.start), end = Math.min(x.length, turn.end);
  if (end - start < N / 2) return null;
  // Frame energies first, so quiet frames (pauses inside the turn) are skipped.
  const frames = [];
  let peakRms = 0;
  for (let s = start; s + N <= end; s += hop) {
    let e = 0;
    for (let i = 0; i < N; i++) e += x[s + i] * x[s + i];
    const rms = Math.sqrt(e / N);
    frames.push({ s, rms });
    if (rms > peakRms) peakRms = rms;
  }
  if (!frames.length || peakRms <= 0) return null;
  const voiced = frames.filter((f) => f.rms >= Math.max(0.004, peakRms * 0.3));
  const use = (voiced.length ? voiced : frames).slice(0, 60);

  const lo = melOf(80), hi = melOf(Math.min(4000, rate / 2));
  const edges = Array.from({ length: MEL_BANDS + 2 }, (_, i) => freqOf(lo + ((hi - lo) * i) / (MEL_BANDS + 1)));
  const mfcc = new Array(8).fill(0);
  const f0s = [];
  let centroidLog = 0, centroidN = 0;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (const { s } of use) {
    let mean = 0;
    for (let i = 0; i < N; i++) mean += x[s + i];
    mean /= N;
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
      re[i] = (x[s + i] - mean) * w; im[i] = 0;
    }
    fft(re, im);
    const bands = new Array(MEL_BANDS).fill(0);
    let magSum = 0, weighted = 0;
    for (let bin = 1; bin < N / 2; bin++) {
      const f = (bin * rate) / N;
      if (f < 60 || f > 4500) continue;
      const mag = Math.hypot(re[bin], im[bin]);
      magSum += mag; weighted += mag * f;
      for (let b = 0; b < MEL_BANDS; b++) {
        if (f >= edges[b] && f <= edges[b + 2]) {
          const w = f <= edges[b + 1]
            ? (f - edges[b]) / Math.max(1, edges[b + 1] - edges[b])
            : (edges[b + 2] - f) / Math.max(1, edges[b + 2] - edges[b + 1]);
          bands[b] += w * mag * mag;
        }
      }
    }
    if (magSum > 0) { centroidLog += Math.log(weighted / magSum); centroidN++; }
    const logBands = bands.map((v) => Math.log(v + 1e-9));
    for (let c = 1; c <= 8; c++) {
      let sum = 0;
      for (let b = 0; b < MEL_BANDS; b++) sum += logBands[b] * Math.cos((Math.PI * c * (b + 0.5)) / MEL_BANDS);
      mfcc[c - 1] += sum;
    }
    // Pitch by autocorrelation on the raw frame (70-300 Hz).
    const minLag = Math.floor(rate / 300), maxLag = Math.floor(rate / 70);
    let bestLag = 0, bestCorr = 0, energy = 0;
    for (let i = 0; i < N; i++) energy += (x[s + i] - mean) ** 2;
    if (energy > 0) {
      for (let lag = minLag; lag <= maxLag && lag < N; lag++) {
        let corr = 0;
        for (let i = 0; i + lag < N; i++) corr += (x[s + i] - mean) * (x[s + i + lag] - mean);
        corr /= energy;
        if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
      }
      if (bestLag && bestCorr > 0.35) f0s.push(Math.log(rate / bestLag));
    }
  }
  const n = use.length;
  f0s.sort((a, b) => a - b);
  const f0 = f0s.length ? f0s[Math.floor(f0s.length / 2)] : Math.log(150);
  return [
    ...mfcc.map((v) => (v / n) * 0.35),
    (f0 - Math.log(150)) * 1.4,
    centroidN ? (centroidLog / centroidN - Math.log(1200)) * 0.6 : 0,
  ];
}

const dist = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

export function assignSpeakers(x, rate, turns, { firstSpeaker = "강사" } = {}) {
  const fallback = { labels: labelTurns(turns.length, firstSpeaker), method: "alternate", separation: 0 };
  if (turns.length < 2) return fallback;
  const feats = turns.map((t) => speakerFeature(x, rate, t));
  // A turn too short for a voiceprint (a back-channel "yeah") must not
  // disable voice labelling for the whole file: cluster the turns that
  // have features and let the rest inherit a neighbour's label below.
  const valid = feats.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  if (valid.length < 2) return fallback;
  const weights = turns.map((t) => Math.min(3, Math.sqrt(Math.max(0.1, (t.end - t.start) / rate))));

  const kmeans = (seedA, seedB) => {
    let centroids = [feats[seedA], feats[seedB]];
    let assign = new Map(valid.map((i) => [i, 0]));
    for (let iter = 0; iter < 24; iter++) {
      const next = new Map(valid.map((i) => [i, dist(feats[i], centroids[0]) <= dist(feats[i], centroids[1]) ? 0 : 1]));
      const changed = valid.some((i) => next.get(i) !== assign.get(i));
      assign = next;
      centroids = [0, 1].map((c) => {
        const members = valid.filter((i) => assign.get(i) === c);
        if (!members.length) return centroids[c];
        return feats[valid[0]].map((_, d) => {
          let sum = 0, w = 0;
          for (const i of members) { sum += feats[i][d] * weights[i]; w += weights[i]; }
          return sum / w;
        });
      });
      if (!changed) break;
    }
    let inertia = 0, wsum = 0;
    const durations = [0, 0];
    for (const i of valid) {
      inertia += weights[i] * dist(feats[i], centroids[assign.get(i)]) ** 2;
      wsum += weights[i];
      durations[assign.get(i)] += turns[i].end - turns[i].start;
    }
    return {
      assign, centroids,
      within: Math.sqrt(inertia / Math.max(1e-9, wsum)),
      separation: dist(centroids[0], centroids[1]),
      minorityShare: Math.min(...durations) / Math.max(1, durations[0] + durations[1]),
    };
  };

  // Seed candidates: the first turn against its farthest / a mid-distance
  // turn, and the most-distant pair among a sample.  A single farthest
  // seed can be a noise outlier, which used to collapse the clustering
  // onto one real speaker plus the blip (and then fall back entirely).
  const first = valid[0];
  const byDistFromFirst = [...valid].sort((a, b) => dist(feats[b], feats[first]) - dist(feats[a], feats[first]));
  const sample = valid.filter((_, k) => k % Math.max(1, Math.floor(valid.length / 40)) === 0).slice(0, 40);
  let farPair = [first, byDistFromFirst[0]], farDist = -1;
  for (const a of sample) for (const b of sample) {
    const d = dist(feats[a], feats[b]);
    if (d > farDist) { farDist = d; farPair = [a, b]; }
  }
  const seedPairs = [
    [first, byDistFromFirst[0]],
    farPair,
    [first, byDistFromFirst[Math.floor(byDistFromFirst.length / 2)]],
  ].filter(([a, b]) => a !== b);
  const runs = seedPairs.map(([a, b]) => kmeans(a, b)).filter((r) => r.minorityShare >= 0.04);
  if (!runs.length) return fallback;
  runs.sort((a, b) => a.within - b.within);
  const best = runs[0];
  const { assign, centroids, separation, within } = best;
  // Accept when the voices are clearly apart in absolute terms, or when
  // they are consistently apart relative to how much each voice varies
  // turn to turn (two similar voices on a phone line).
  if (!(separation >= 0.5 || (separation >= 0.3 && separation >= 2 * within))) {
    return { ...fallback, separation };
  }
  // Smooth very short, ambiguous turns between two turns of one speaker.
  for (let k = 1; k + 1 < valid.length; k++) {
    const i = valid[k], prev = valid[k - 1], next = valid[k + 1];
    const dur = (turns[i].end - turns[i].start) / rate;
    if (dur >= 0.6 || assign.get(prev) !== assign.get(next) || assign.get(i) === assign.get(prev)) continue;
    const d0 = dist(feats[i], centroids[assign.get(i)]), d1 = dist(feats[i], centroids[assign.get(prev)]);
    if (d1 < d0 * 1.15) assign.set(i, assign.get(prev));
  }
  const firstCluster = assign.get(first);
  const labels = turns.map((_, i) => {
    if (assign.has(i)) return assign.get(i) === firstCluster ? firstSpeaker : otherSpeaker(firstSpeaker);
    // No voiceprint: inherit the nearest labelled neighbour.
    for (let d = 1; d < turns.length; d++) {
      if (assign.has(i - d)) return assign.get(i - d) === firstCluster ? firstSpeaker : otherSpeaker(firstSpeaker);
      if (assign.has(i + d)) return assign.get(i + d) === firstCluster ? firstSpeaker : otherSpeaker(firstSpeaker);
    }
    return firstSpeaker;
  });
  return { labels, method: "voice", separation };
}

// ---------------------------------------------------------------------------
// Turn refinement + diarization orchestration.
//
// splitTurns needs a 500 ms pause to end a turn, but phone-English
// turn-taking is often quicker than that, so a whole conversation could
// merge into ONE turn and be labelled as a single speaker.  Refine long
// turns at shorter silence valleys (>=120 ms), label the pieces by voice,
// then merge consecutive pieces of the same speaker back together.  If
// the voices are not separable we keep the original coarse turns with
// alternating labels, exactly as before.
// ---------------------------------------------------------------------------

export function refineTurns(x, rate, turns, { minValleyMs = 120, minPieceMs = 500, maxPieceMs = 14000 } = {}) {
  const win = Math.floor(rate * 0.02);
  const peaks = [];
  for (let w = 0; w * win < x.length; w++) {
    let peak = 0;
    for (let i = w * win, e = Math.min(i + win, x.length); i < e; i++) peak = Math.max(peak, Math.abs(x[i]));
    peaks.push(peak);
  }
  const thr = adaptiveThreshold(peaks);
  const minValley = Math.ceil(minValleyMs / 20);
  const minPiece = Math.floor((minPieceMs / 1000) * rate);
  const out = [];
  for (const turn of turns) {
    if ((turn.end - turn.start) / rate < 3.5) { out.push(turn); continue; }
    // Silence valleys strictly inside the turn.
    const cuts = [];
    let runStart = -1;
    const w0 = Math.floor(turn.start / win), w1 = Math.ceil(turn.end / win);
    for (let w = w0; w <= w1; w++) {
      const silent = w < peaks.length && peaks[w] < thr;
      if (silent && runStart < 0) runStart = w;
      if (!silent && runStart >= 0) {
        if (w - runStart >= minValley) cuts.push(Math.floor(((runStart + w) / 2) * win));
        runStart = -1;
      }
    }
    let pieces = [];
    let start = turn.start;
    for (const cut of cuts) {
      if (cut - start >= minPiece && turn.end - cut >= minPiece) {
        pieces.push({ start, end: cut });
        start = cut;
      }
    }
    pieces.push({ start, end: turn.end });
    // Cap very long pieces (one speaker monologuing, or no valley at
    // all) at the quietest window near each maxPiece boundary so ASR
    // jobs and voiceprints stay bounded.
    const capped = [];
    for (const piece of pieces) {
      let s = piece.start;
      while ((piece.end - s) / rate > maxPieceMs / 1000) {
        const target = s + Math.floor((maxPieceMs / 1000) * rate);
        const lo = Math.max(s + minPiece, target - 2 * rate);
        const hi = Math.min(piece.end - minPiece, target + 2 * rate);
        let bestW = Math.floor(target / win), bestPeak = Infinity;
        for (let w = Math.floor(lo / win); w * win < hi; w++) {
          if (peaks[w] < bestPeak) { bestPeak = peaks[w]; bestW = w; }
        }
        const cut = Math.min(hi, Math.max(lo, bestW * win));
        capped.push({ start: s, end: cut });
        s = cut;
      }
      capped.push({ start: s, end: piece.end });
    }
    out.push(...capped);
  }
  return out;
}

export function mergeSameSpeaker(turns, labels, rate, { maxGapMs = 2000 } = {}) {
  const outTurns = [], outLabels = [];
  turns.forEach((t, i) => {
    const prev = outTurns[outTurns.length - 1];
    if (prev && outLabels[outLabels.length - 1] === labels[i] &&
        ((t.start - prev.end) / rate) * 1000 <= maxGapMs) {
      prev.end = t.end;
    } else {
      outTurns.push({ ...t });
      outLabels.push(labels[i]);
    }
  });
  return { turns: outTurns, labels: outLabels };
}

export function diarizeTurns(x, rate, turns, { firstSpeaker = "강사" } = {}) {
  const refined = refineTurns(x, rate, turns);
  const a = assignSpeakers(x, rate, refined, { firstSpeaker });
  if (a.method !== "voice") {
    return { turns, labels: labelTurns(turns.length, firstSpeaker), method: a.method, separation: a.separation };
  }
  const merged = mergeSameSpeaker(refined, a.labels, rate);
  return { ...merged, method: a.method, separation: a.separation };
}


// ---------------------------------------------------------------------------
// Pack consecutive turns into one ASR job.  Whisper pads every call to a
// 30 s window, so transcribing many short phone-English turns one by one
// wastes most of the compute.  A packed job is transcribed once with
// segment timestamps and the text is mapped back to its turns.
//
// The packed audio is the turns concatenated with a short silence
// between them (buildPackedSegment), NOT the original span: the pauses
// between turns (often seconds of thinking time) used to be fed to the
// model as well, so a 28 s job could be half silence.  Packing is
// therefore budgeted by speech duration, not wall-clock span.

export function packTurns(turns, rate, { maxSpeechSec = 28, gapSec = 0.25 } = {}) {
  const jobs = [];
  turns.forEach((t, i) => {
    const dur = (t.end - t.start) / rate;
    const job = jobs[jobs.length - 1];
    if (job && job.speechSec + gapSec + dur <= maxSpeechSec) {
      job.indices.push(i);
      job.end = t.end;
      job.speechSec += gapSec + dur;
    } else {
      jobs.push({ start: t.start, end: t.end, indices: [i], speechSec: dur });
    }
  });
  return jobs;
}

// Concatenate a job's turns with gapSec of silence between them.
// Returns the segment plus virtual turn ranges (indexed by the original
// turn index) in segment coordinates, for assignChunksToTurns.
export function buildPackedSegment(pcm, turns, indices, rate, { gapSec = 0.25 } = {}) {
  const gap = Math.floor(gapSec * rate);
  const total = indices.reduce((s, i) => s + (turns[i].end - turns[i].start), 0) +
    gap * Math.max(0, indices.length - 1);
  const seg = new Float32Array(total);
  const virtual = [];
  let pos = 0;
  indices.forEach((i, k) => {
    if (k) pos += gap;
    const t = turns[i];
    seg.set(pcm.subarray(t.start, t.end), pos);
    virtual[i] = { start: pos, end: pos + (t.end - t.start) };
    pos += t.end - t.start;
  });
  return { seg, virtual };
}

// Map timestamped ASR chunks (seconds, relative to the job start) back to
// turn indices.  A chunk spanning a speaker boundary is split between the
// turns it overlaps, in proportion to the overlap, so words do not leak
// into the neighbouring speaker's turn wholesale.
export function assignChunksToTurns(chunks, turns, indices, rate, jobStart) {
  const texts = new Map(indices.map((i) => [i, []]));
  for (const chunk of chunks ?? []) {
    const words = String(chunk.text ?? "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const [cs, ce] = chunk.timestamp ?? [null, null];
    if (cs == null) { texts.get(indices[0]).push(...words); continue; }
    const start = jobStart + cs * rate;
    const end = jobStart + (ce ?? cs) * rate;
    const overlaps = indices
      .map((i) => ({ i, ov: Math.max(0, Math.min(end, turns[i].end) - Math.max(start, turns[i].start)) }))
      .filter((o) => o.ov > 0);
    if (!overlaps.length) {
      // Timestamp drifted into a pause: nearest turn by midpoint.
      const mid = (start + end) / 2;
      const near = indices.reduce((a, i) =>
        Math.abs((turns[i].start + turns[i].end) / 2 - mid) < Math.abs((turns[a].start + turns[a].end) / 2 - mid) ? i : a, indices[0]);
      texts.get(near).push(...words);
      continue;
    }
    if (overlaps.length === 1) { texts.get(overlaps[0].i).push(...words); continue; }
    const total = overlaps.reduce((s, o) => s + o.ov, 0);
    let pos = 0, acc = 0;
    overlaps.forEach((o, k) => {
      acc += o.ov / total;
      const upto = k === overlaps.length - 1 ? words.length : Math.round(acc * words.length);
      texts.get(o.i).push(...words.slice(pos, Math.max(pos, upto)));
      pos = Math.max(pos, upto);
    });
  }
  return new Map([...texts].map(([i, w]) => [i, w.join(" ")]));
}
