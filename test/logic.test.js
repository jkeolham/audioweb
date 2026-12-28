import test from "node:test";
import assert from "node:assert/strict";
import { resample, splitTurns, labelTurns, invertLabels, floatToInt16, filterIntroBeep, isBeepTone } from "../src/pcm.js";
import { serialize, parse, fmtTime } from "../src/transcript.js";
import { t, translations, getLang, setLang, toggleLang } from "../src/i18n.js";
import { loadTranscripts, saveTranscripts, MAX_TRANSCRIPTS, TRANSCRIPTS_KEY } from "../src/storage.js";
import { readFileSync } from "node:fs";

const tone = (sec, rate, freq = 1000, amp = 0.5) =>
  Float32Array.from({ length: Math.floor(sec * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));
const speechSim = (sec, rate, amp = 0.5) => {
  // Voice simulation with multiple formant-like frequencies and frequency modulation
  return Float32Array.from({ length: Math.floor(sec * rate) }, (_, i) => {
    const f0 = 120 + 30 * Math.sin((2 * Math.PI * 3 * i) / rate);
    const s = Math.sin((2 * Math.PI * f0 * i) / rate) * 0.4 +
              Math.sin((2 * Math.PI * 700 * i) / rate) * 0.3 +
              Math.sin((2 * Math.PI * 2400 * i) / rate) * 0.2 +
              (Math.random() - 0.5) * 0.1;
    return amp * s;
  });
};
const silence = (sec, rate) => new Float32Array(Math.floor(sec * rate));
const cat = (...a) => { const o = new Float32Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

test("resample 48k->16k yields a third of the samples", () => {
  assert.equal(resample(tone(1, 48000), 48000, 16000).length, 16000);
});
test("resample same rate returns same data", () => {
  const x = tone(1, 16000); assert.deepEqual(resample(x, 16000, 16000), x);
});
test("splitTurns finds two turns separated by a long pause", () => {
  const r = 16000, x = cat(tone(2, r), silence(1, r), tone(2, r));
  const tTurns = splitTurns(x, r);
  assert.equal(tTurns.length, 2);
  assert.ok(tTurns[0].start < 0.1 * r && Math.abs(tTurns[0].end - 2 * r) < 0.2 * r);
  assert.ok(Math.abs(tTurns[1].start - 3 * r) < 0.2 * r);
});
test("splitTurns keeps a short pause inside one turn", () => {
  const r = 16000;
  assert.equal(splitTurns(cat(tone(1, r), silence(0.3, r), tone(1, r)), r).length, 1);
});
test("splitTurns drops blips shorter than minTurn", () => {
  const r = 16000;
  assert.equal(splitTurns(cat(tone(0.1, r), silence(1, r), tone(2, r)), r).length, 1);
});
test("splitTurns on all-silence returns no turns", () => {
  assert.deepEqual(splitTurns(silence(5, 16000), 16000), []);
});
test("labelTurns alternates starting with instructor", () => {
  assert.deepEqual(labelTurns(3), ["강사", "학생", "강사"]);
});
test("invertLabels swaps every label", () => {
  assert.deepEqual(invertLabels(["강사", "학생"]), ["학생", "강사"]);
});
test("floatToInt16 clamps", () => {
  assert.deepEqual([...floatToInt16(Float32Array.of(2, -2, 0))], [32767, -32768, 0]);
});
test("transcript round-trips including colons in text", () => {
  const turns = [{ startMs: 0, endMs: 5400, speaker: "강사", text: "Hi: how are you?" }, { startMs: 61000, endMs: 63200, speaker: "학생", text: "Fine." }];
  assert.deepEqual(parse(serialize(turns)), turns);
});
test("fmtTime formats mm:ss.t", () => assert.equal(fmtTime(61250), "01:01.2"));

// i18n tests
test("i18n translations cover both ko and en", () => {
  assert.ok(translations.ko);
  assert.ok(translations.en);
  assert.equal(t("makeMp3", "ko"), "mp3 만들기");
  assert.equal(t("makeMp3", "en"), "Generate MP3");
  assert.equal(t("preview", "ko"), "미리듣기");
  assert.equal(t("preview", "en"), "Preview");
  assert.equal(t("stopPreview", "ko"), "정지");
  assert.equal(t("stopPreview", "en"), "Stop");
  assert.equal(t("sttTitle", "ko"), "mp3 → 텍스트");
  assert.equal(t("sttTitle", "en"), "MP3 → Text");
  assert.equal(t("chooseFile", "ko"), "파일 선택");
  assert.equal(t("chooseFile", "en"), "Choose File");
  assert.equal(t("noFileChosen", "ko"), "선택된 파일 없음");
  assert.equal(t("noFileChosen", "en"), "No file chosen");
  assert.equal(t("skipBeep", "ko"), "초반 비프음 스킵");
  assert.equal(t("skipBeep", "en"), "Skip intro beep");
});

test("i18n dynamic formatting functions work in both languages", () => {
  assert.equal(translations.ko.ttsConverting(2, 5), "3/5 문장 변환 중");
  assert.equal(translations.en.ttsConverting(2, 5), "Converting sentence 3/5");
  assert.equal(translations.ko.sttDone(4), "완료: 4개 턴. 틀린 부분은 직접 고칠 수 있어요.");
  assert.equal(translations.en.sttDone(4), "Completed: 4 turns. You can edit any mistakes directly.");
});

test("isBeepTone detects pure sine tones and rejects speech-like audio", () => {
  const r = 16000;
  const beep1k = tone(0.4, r, 1000);
  const beep800 = tone(0.3, r, 800);
  const voice = speechSim(0.8, r);

  assert.equal(isBeepTone(beep1k, r), true, "1000Hz pure tone should be detected as beep");
  assert.equal(isBeepTone(beep800, r), true, "800Hz pure tone should be detected as beep");
  assert.equal(isBeepTone(voice, r), false, "Voice simulation should not be detected as beep");
});

test("filterIntroBeep removes only early beep turns within first 3.5s", () => {
  const r = 16000;
  // Scenario: 0.2s silence + 0.4s beep(1kHz) + 1s silence + 2s voice + 1s silence + 0.4s beep(mid-call)
  const introBeep = tone(0.4, r, 1000);
  const voiceTurn = speechSim(2.0, r);
  const midBeep = tone(0.4, r, 1000);

  const fullAudio = cat(
    silence(0.2, r),
    introBeep,
    silence(1.0, r),
    voiceTurn,
    silence(1.0, r),
    midBeep
  );

  const turns = splitTurns(fullAudio, r);
  assert.equal(turns.length, 3, "Original audio should have 3 turns (intro beep, voice, mid beep)");

  const filtered = filterIntroBeep(turns, fullAudio, r);
  assert.equal(filtered.length, 2, "Intro beep should be filtered out, leaving 2 turns");
  assert.ok(filtered[0].start >= 1.5 * r, "First turn should now be the voice turn");
  assert.ok(filtered[1].start >= 4.5 * r, "Second turn should be the mid-call beep");
});

test("filterIntroBeep keeps all turns when first turn is speech", () => {
  const r = 16000;
  const voiceTurn = speechSim(2.0, r);
  const fullAudio = cat(silence(0.2, r), voiceTurn, silence(1.0, r), voiceTurn);
  const turns = splitTurns(fullAudio, r);
  assert.equal(turns.length, 2);

  const filtered = filterIntroBeep(turns, fullAudio, r);
  assert.equal(filtered.length, 2, "No turns should be removed if first turn is voice");
});

// --- review fixes (item: stt codebase improvement) ---
import { adaptiveThreshold } from "../src/pcm.js";
import { parseStoredList } from "../src/transcript.js";

test("parse skips stray lines and keeps broken lines as continuations", () => {
  const body = "garbage before\n[00:00.0-00:02.0] 강사: Hello\nnot a header\n[00:02.0-00:03.0] 학생: Hi\n";
  assert.deepEqual(parse(body), [
    { startMs: 0, endMs: 2000, speaker: "강사", text: "Hello\nnot a header" },
    { startMs: 2000, endMs: 3000, speaker: "학생", text: "Hi" },
  ]);
});
test("transcript round-trips multi-line edited text", () => {
  const turns = [{ startMs: 0, endMs: 5400, speaker: "강사", text: "line one\nline two\n\nline four" }];
  assert.deepEqual(parse(serialize(turns)), turns);
});
test("parseStoredList tolerates corrupt or non-array storage", () => {
  assert.deepEqual(parseStoredList("{broken"), []);
  assert.deepEqual(parseStoredList('{"a":1}'), []);
  assert.deepEqual(parseStoredList(null), []);
  assert.deepEqual(parseStoredList('[{"name":"x"}]'), [{ name: "x" }]);
});
test("splitTurns detects quiet speech below the old fixed threshold", () => {
  const r = 16000;
  const x = cat(tone(2, r, 1000, 0.008), silence(1, r), tone(2, r, 1000, 0.008));
  assert.equal(splitTurns(x, r).length, 2);
});
test("splitTurns ignores a constant noise floor above the old threshold", () => {
  const r = 16000;
  const noise = (sec) => Float32Array.from({ length: sec * r }, () => 0.03);
  const x = cat(noise(1), tone(2, r, 1000, 0.5), noise(1), tone(2, r, 1000, 0.5), noise(1));
  // noise added under speech too, like a real recording
  for (let i = 0; i < x.length; i++) x[i] += 0.03;
  assert.equal(splitTurns(x, r).length, 2);
});
test("splitTurns explicit threshold still wins over adaptive", () => {
  const r = 16000;
  const x = cat(tone(2, r, 1000, 0.008), silence(1, r), tone(2, r, 1000, 0.008));
  assert.equal(splitTurns(x, r, { threshold: 0.015 }).length, 0);
});
test("adaptiveThreshold clamps for silence and all-speech", () => {
  assert.equal(adaptiveThreshold([]), 0.015);
  assert.equal(adaptiveThreshold([0, 0, 0]), 0.004);
  assert.ok(adaptiveThreshold([0.5, 0.5, 0.5]) <= 0.1);
});

// --- speaker assignment ---
import { assignSpeakers, mergeSameSpeaker } from "../src/pcm.js";

const voice = (sec, rate, f0, amp = 0.5) =>
  Float32Array.from({ length: Math.floor(sec * rate) }, (_, i) => {
    const t = i / rate;
    return amp * (Math.sin(2 * Math.PI * f0 * t) * 0.5 +
      Math.sin(2 * Math.PI * f0 * 2 * t) * 0.25 +
      Math.sin(2 * Math.PI * f0 * 3 * t) * 0.15);
  });

test("assignSpeakers keeps same-speaker consecutive turns on one label", () => {
  const r = 16000;
  // instructor, instructor again after a pause, student, instructor,
  // student, student: alternation would flip everything after turn 2.
  const x = cat(voice(1.5, r, 110), silence(0.8, r), voice(1.5, r, 115), silence(0.8, r),
    voice(1.5, r, 220), silence(0.8, r), voice(1.5, r, 108), silence(0.8, r),
    voice(1.5, r, 225), silence(0.8, r), voice(1.5, r, 215));
  const ranges = splitTurns(x, r);
  assert.equal(ranges.length, 6);
  assert.deepEqual(assignSpeakers(ranges, x, r),
    ["강사", "강사", "학생", "강사", "학생", "학생"]);
});

test("assignSpeakers uses stereo channel balance when pitch is identical", () => {
  const r = 16000;
  const seg = (ch) => { // same voice, hard-panned to one channel
    const v = voice(1.5, r, 150), sil = silence(0.8, r);
    const quiet = silence(2.3, r); return ch === 0 ? [cat(v, sil), quiet] : [quiet, cat(v, sil)];
  };
  const parts = [seg(0), seg(0), seg(1), seg(0), seg(1)];
  const L = cat(...parts.map((p) => p[0])), R = cat(...parts.map((p) => p[1]));
  const mono = Float32Array.from(L, (v, i) => (v + R[i]) / 2);
  const ranges = splitTurns(mono, r);
  assert.equal(ranges.length, 5);
  assert.deepEqual(assignSpeakers(ranges, mono, r, [L, R]),
    ["강사", "강사", "학생", "강사", "학생"]);
});

test("mergeSameSpeaker merges short-gap same-label turns only", () => {
  const r = 16000;
  const ranges = [{ start: 0, end: r }, { start: 2 * r, end: 3 * r }, { start: 10 * r, end: 11 * r }, { start: 12 * r, end: 13 * r }];
  const merged = mergeSameSpeaker(ranges, ["강사", "강사", "강사", "학생"], r);
  assert.deepEqual(merged.labels, ["강사", "강사", "학생"]);
  assert.deepEqual(merged.ranges[0], { start: 0, end: 3 * r });
});

test("splitTurns defaults catch short replies and 0.5s pauses", () => {
  const r = 16000;
  const x = cat(voice(1, r, 110), silence(0.5, r), voice(0.2, r, 220), silence(0.5, r), voice(1, r, 110));
  assert.equal(splitTurns(x, r).length, 3);
});

// Phase 1 hotfix regressions
test("transcript round-trips newlines, CR and literal backslash-n", () => {
  const turns = [
    { startMs: 0, endMs: 1000, speaker: "강사", text: "line1\nline2\r\nline3" },
    { startMs: 1000, endMs: 2000, speaker: "학생", text: "literal \\n and \\\\ backslash" },
  ];
  const body = serialize(turns);
  assert.equal(body.trim().split("\n").length, 2, "one physical line per turn");
  assert.deepEqual(parse(body), turns);
});
test("transcript parses legacy unescaped format", () => {
  assert.deepEqual(
    parse("[00:00.0-00:05.4] 강사: Hi: how are you?\n[01:01.0-01:03.2] 학생: Fine.\n"),
    [{ startMs: 0, endMs: 5400, speaker: "강사", text: "Hi: how are you?" },
     { startMs: 61000, endMs: 63200, speaker: "학생", text: "Fine." }]);
  assert.deepEqual(parse(""), []);
  assert.throws(() => parse("garbage line\n"), /bad line/);
});
test("[hidden] CSS rule cannot be overridden by .btn/.row display", () => {
  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
});
const fakeStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
};
test("loadTranscripts recovers from corrupt or non-array storage", () => {
  assert.deepEqual(loadTranscripts(fakeStorage({ [TRANSCRIPTS_KEY]: "{corrupt" })), []);
  assert.deepEqual(loadTranscripts(fakeStorage({ [TRANSCRIPTS_KEY]: '{"a":1}' })), []);
  assert.deepEqual(loadTranscripts(fakeStorage()), []);
  assert.deepEqual(loadTranscripts(null), []);
  const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
  assert.deepEqual(loadTranscripts(throwing), []);
  const good = fakeStorage({ [TRANSCRIPTS_KEY]: JSON.stringify([{ name: "a", body: "x" }, { name: "bad" }, null]) });
  assert.deepEqual(loadTranscripts(good), [{ name: "a", body: "x" }]);
});
test("saveTranscripts caps at 50 and trims oldest on quota errors", () => {
  const st = fakeStorage();
  const many = Array.from({ length: 80 }, (_, i) => ({ name: `t${i}`, body: "x" }));
  const saved = saveTranscripts(many, st);
  assert.equal(saved.length, MAX_TRANSCRIPTS);
  assert.equal(saved[0].name, "t0");
  assert.equal(loadTranscripts(st).length, MAX_TRANSCRIPTS);

  let calls = 0;
  const quota = {
    getItem: () => null,
    setItem: (k, v) => { calls++; if (JSON.parse(v).length > 4) { const e = new Error("quota"); e.name = "QuotaExceededError"; throw e; } },
  };
  const trimmed = saveTranscripts(many.slice(0, 50), quota);
  assert.ok(trimmed.length <= 4 && trimmed[0].name === "t0", "newest kept, oldest dropped");
  assert.ok(calls > 1);

  const alwaysFull = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  assert.equal(saveTranscripts(many.slice(0, 3), alwaysFull), null);
  assert.equal(saveTranscripts(many, null), null);
});
