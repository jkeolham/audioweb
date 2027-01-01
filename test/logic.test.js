import test from "node:test";
import assert from "node:assert/strict";
import { resample, splitTurns, labelTurns, invertLabels, floatToInt16, filterIntroBeep, isBeepTone } from "../src/pcm.js";
import { serialize, parse, fmtTime } from "../src/transcript.js";
import { t, translations, getLang, setLang, toggleLang, resolveLang } from "../src/i18n.js";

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


// --- v1.1.0: voice speaker labels, packed ASR jobs, changelog ---
import { assignSpeakers, packTurns, assignChunksToTurns } from "../src/pcm.js";
import { APP_VERSION, CHANGELOG } from "../src/changelog.js";

// Two synthetic voices: low pitch/dark formants vs high pitch/bright formants.
const voice = (sec, rate, f0, formants) =>
  Float32Array.from({ length: Math.floor(sec * rate) }, (_, i) => {
    const t = i / rate;
    const vib = 1 + 0.01 * Math.sin(2 * Math.PI * 5 * t);
    let v = 0.35 * Math.sin(2 * Math.PI * f0 * vib * t) + 0.18 * Math.sin(2 * Math.PI * 2 * f0 * vib * t);
    formants.forEach((f, k) => { v += (0.22 / (k + 1)) * Math.sin(2 * Math.PI * f * t + k); });
    return v * (0.8 + 0.2 * Math.sin(2 * Math.PI * 3 * t));
  });

test("assignSpeakers groups by voice, not by alternation", () => {
  const r = 16000;
  const A = () => voice(2, r, 110, [500, 1000, 2500]);
  const B = () => voice(2, r, 220, [900, 1800, 3200]);
  // Instructor speaks twice in a row: alternating labels would flip wrongly.
  const x = cat(A(), silence(0.8, r), A(), silence(0.8, r), B(), silence(0.8, r), A(), silence(0.8, r), B());
  const turns = splitTurns(x, r);
  assert.equal(turns.length, 5);
  const { labels, method } = assignSpeakers(x, r, turns);
  assert.equal(method, "voice");
  assert.deepEqual(labels, ["강사", "강사", "학생", "강사", "학생"]);
});

test("assignSpeakers falls back to alternating for identical voices", () => {
  const r = 16000;
  const A = () => voice(2, r, 140, [600, 1200, 2600]);
  const x = cat(A(), silence(0.8, r), A(), silence(0.8, r), A());
  const turns = splitTurns(x, r);
  const { labels, method } = assignSpeakers(x, r, turns);
  assert.equal(method, "alternate");
  assert.deepEqual(labels, ["강사", "학생", "강사"]);
});

test("packTurns budgets by speech, not wall-clock span", () => {
  const r = 16000;
  const turns = [
    { start: 0, end: 2 * r }, { start: 3 * r, end: 5 * r },
    { start: 6 * r, end: 8 * r }, { start: 40 * r, end: 42 * r },
    { start: 43 * r, end: 75 * r }, { start: 76 * r, end: 78 * r },
  ];
  const jobs = packTurns(turns, r);
  // The long pause before turn 3 no longer wastes a job: pauses are
  // removed from the packed audio, so only speech duration counts.
  assert.deepEqual(jobs.map((j) => j.indices), [[0, 1, 2, 3], [4], [5]]);
});

test("assignChunksToTurns splits a boundary-spanning chunk by overlap", () => {
  const r = 16000;
  const turns = [{ start: 0, end: 4 * r }, { start: 5 * r, end: 9 * r }];
  const chunks = [
    { timestamp: [0.2, 3.8], text: "hello there" },
    { timestamp: [3.0, 6.0], text: "one two three four" }, // spans the boundary
    { timestamp: [6.2, 8.8], text: "thank you" },
  ];
  const texts = assignChunksToTurns(chunks, turns, [0, 1], r, 0);
  assert.equal(texts.get(0), "hello there one two");
  assert.equal(texts.get(1), "three four thank you");
});

test("changelog lists the current version first, both languages", () => {
  assert.equal(CHANGELOG[0].version, APP_VERSION);
  for (const e of CHANGELOG) {
    assert.ok(e.ko.length && e.en.length, e.version);
  }
  const versions = CHANGELOG.map((e) => e.version);
  assert.deepEqual(versions, [...versions].sort().reverse());
  assert.ok(t("changelog", "ko") && t("changelog", "en"));
});

test("resolveLang keeps the saved choice, else follows the browser", () => {
  assert.equal(resolveLang("en", "ko-KR"), "en");
  assert.equal(resolveLang("ko", "en-US"), "ko");
  assert.equal(resolveLang(null, "en-US"), "en");
  assert.equal(resolveLang(null, "ko-KR"), "ko");
  assert.equal(resolveLang("fr", ""), "ko");
});

// --- v1.2.0: quick turn-taking diarization, first speaker, packed audio ---
import { diarizeTurns, refineTurns, buildPackedSegment } from "../src/pcm.js";

test("diarizeTurns separates quick turn-taking merged into one coarse turn", () => {
  const r = 16000;
  const S = (sec, seed) => voice(sec, r, 212, [820, 1450, 2850]);
  const T = (sec, seed) => voice(sec, r, 186, [660, 1180, 2600]);
  // Student speaks first; 0.3 s pauses are below splitTurns' 500 ms
  // silence, so the coarse split is a single turn (the reported bug:
  // the whole dialogue recognised as one person, labelled instructor).
  const x = cat(silence(0.4, r), S(2.5), silence(0.3, r), T(4), silence(0.3, r),
    S(3), silence(0.3, r), T(3.5), silence(0.3, r), S(2), silence(0.3, r), T(4.5));
  const coarse = splitTurns(x, r);
  assert.equal(coarse.length, 1);
  const d = diarizeTurns(x, r, coarse, { firstSpeaker: "학생" });
  assert.equal(d.method, "voice");
  assert.deepEqual(d.labels, ["학생", "강사", "학생", "강사", "학생", "강사"]);
  assert.equal(d.turns.length, 6);
});

test("diarizeTurns honours firstSpeaker=instructor", () => {
  const r = 16000;
  const A = () => voice(2, r, 110, [500, 1000, 2500]);
  const B = () => voice(2, r, 220, [900, 1800, 3200]);
  const x = cat(A(), silence(0.8, r), B(), silence(0.8, r), A());
  const d = diarizeTurns(x, r, splitTurns(x, r), { firstSpeaker: "강사" });
  assert.deepEqual(d.labels, ["강사", "학생", "강사"]);
});

test("assignSpeakers tolerates a turn too short for a voiceprint", () => {
  const r = 16000;
  const A = () => voice(2, r, 110, [500, 1000, 2500]);
  const B = () => voice(2, r, 220, [900, 1800, 3200]);
  const x = cat(A(), silence(0.8, r), B(), silence(0.8, r), tone(0.06, r, 900), silence(0.8, r), A());
  const turns = splitTurns(x, r, { minTurnMs: 50 });
  const { labels, method } = assignSpeakers(x, r, turns, { firstSpeaker: "학생" });
  assert.equal(method, "voice");
  assert.equal(labels[0], "학생");
  assert.equal(labels[1], "강사");
  assert.equal(labels[labels.length - 1], "학생");
});

test("refineTurns caps a long monologue piece", () => {
  const r = 16000;
  const x = voice(40, r, 150, [700, 1300, 2700]);
  const pieces = refineTurns(x, r, [{ start: 0, end: x.length }]);
  assert.ok(pieces.length >= 3);
  for (const piece of pieces) assert.ok((piece.end - piece.start) / r <= 16.5);
});

test("buildPackedSegment removes inter-turn pauses and maps ranges", () => {
  const r = 16000;
  const pcm = new Float32Array(20 * r).fill(0.5);
  const turns = [{ start: 0, end: 2 * r }, { start: 10 * r, end: 13 * r }];
  const { seg, virtual } = buildPackedSegment(pcm, turns, [0, 1], r);
  assert.equal(seg.length, Math.floor(5.25 * r));
  assert.deepEqual(virtual[0], { start: 0, end: 2 * r });
  assert.deepEqual(virtual[1], { start: Math.floor(2.25 * r), end: Math.floor(5.25 * r) });
  // Chunks in segment coordinates land on the right turns.
  const texts = assignChunksToTurns(
    [{ timestamp: [0.1, 1.9], text: "hello" }, { timestamp: [2.4, 5.1], text: "hi there" }],
    virtual, [0, 1], r, 0);
  assert.equal(texts.get(0), "hello");
  assert.equal(texts.get(1), "hi there");
});

test("labelTurns can start with the student", () => {
  assert.deepEqual(labelTurns(3, "학생"), ["학생", "강사", "학생"]);
});
