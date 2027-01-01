import { splitTurns, diarizeTurns, invertLabels, filterIntroBeep } from "./pcm.js";
import { initChangelog } from "./changelog.js";
import { serialize, parse, fmtTime, parseStoredList } from "./transcript.js";
import { initLangButton, t, getLang } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const RATE = 16000;
let audio, turns = [], fileName = "", worker, playing, playCtx;
let currentLang = getLang();
let lastStatusType = "idle"; // "idle", "decoding", "loading", "done", "error", etc.
let lastStatusData = null;

function getSpeakerLabel(speaker, lang) {
  if (speaker === "강사") return t("speakerInstructor", lang);
  if (speaker === "학생") return t("speakerStudent", lang);
  return speaker;
}

function updateStatusText(lang) {
  const statusEl = $("status");
  if (!statusEl) return;
  if (lastStatusType === "idle") {
    statusEl.textContent = t("sttDesc", lang);
  } else if (lastStatusType === "decoding") {
    statusEl.textContent = t("sttDecoding", lang);
  } else if (lastStatusType === "loading") {
    statusEl.textContent = t("sttModelLoading", lang);
  } else if (lastStatusType === "dl" && lastStatusData) {
    statusEl.textContent = t("sttModelDownloading", lang)(lastStatusData.pct);
  } else if (lastStatusType === "progress" && lastStatusData) {
    statusEl.textContent = t("sttProgress", lang)(lastStatusData.done, lastStatusData.total);
  } else if (lastStatusType === "done") {
    statusEl.textContent = t("sttDone", lang)(turns.length);
  } else if (lastStatusType === "no_speech") {
    statusEl.textContent = t("sttNoSpeech", lang);
  } else if (lastStatusType === "file_error" && lastStatusData) {
    statusEl.textContent = t("sttFileError", lang)(lastStatusData.msg);
  } else if (lastStatusType === "save_error" && lastStatusData) {
    statusEl.textContent = t("sttSaveError", lang)(lastStatusData.msg);
  } else if (lastStatusType === "saved") {
    statusEl.textContent = t("sttSavedAlert", lang);
  } else if (lastStatusType === "history_loaded") {
    statusEl.textContent = t("sttHistoryLoaded", lang);
  } else if (lastStatusType === "error" && lastStatusData) {
    statusEl.textContent = t("sttError", lang)(lastStatusData.msg);
  }
}

function updateTexts(lang) {
  currentLang = lang;
  document.title = t("sttTitle", lang);
  if ($("title")) $("title").textContent = t("sttTitle", lang);
  if ($("back-link")) $("back-link").textContent = t("backLink", lang);
  if ($("flip")) $("flip").textContent = t("flipLabels", lang);
  if ($("save")) $("save").textContent = t("save", lang);
  if ($("txt")) $("txt").textContent = t("downloadTxt", lang);
  if ($("history-title")) $("history-title").textContent = t("savedHistory", lang);
  if ($("skip-beep-label")) $("skip-beep-label").textContent = t("skipBeep", lang);
  if ($("first-speaker-label")) $("first-speaker-label").textContent = t("firstSpeaker", lang);
  if ($("quality-label")) $("quality-label").textContent = t("quality", lang);
  const fs = $("first-speaker");
  if (fs) [...fs.options].forEach((o) => (o.textContent = getSpeakerLabel(o.value, lang)));
  const q = $("quality");
  if (q) [...q.options].forEach((o) => (o.textContent = t(o.value === "accurate" ? "qualityAccurate" : "qualityFast", lang)));

  updateFilePickerUI(lang);
  updateStatusText(lang);
  render();
  renderHistory();
}

function setFilePickerDisabled(disabled) {
  if ($("file")) $("file").disabled = disabled;
  if ($("skip-beep")) $("skip-beep").disabled = disabled;
  if ($("first-speaker")) $("first-speaker").disabled = disabled;
  if ($("quality")) $("quality").disabled = disabled;
  const picker = $("file-picker");
  if (picker) picker.classList.toggle("disabled", disabled);
}

function updateFilePickerUI(lang) {
  const btn = $("file-btn");
  const nameEl = $("file-name");
  if (btn) btn.textContent = t("chooseFile", lang);
  if (nameEl) {
    if (fileName) {
      nameEl.textContent = fileName;
      nameEl.classList.remove("dim");
    } else {
      nameEl.textContent = t("noFileChosen", lang);
      nameEl.classList.add("dim");
    }
  }
}

const firstSpeaker = () => ($("first-speaker")?.value === "강사" ? "강사" : "학생");
const quality = () => ($("quality")?.value === "accurate" ? "accurate" : "fast");
try {
  const savedFirst = localStorage.getItem("audioweb_first_speaker");
  if (savedFirst === "강사" || savedFirst === "학생") $("first-speaker").value = savedFirst;
  const savedQuality = localStorage.getItem("audioweb_stt_quality");
  if (savedQuality === "fast" || savedQuality === "accurate") $("quality").value = savedQuality;
} catch { /* private mode etc.: defaults (student first, fast) apply */ }
$("first-speaker").onchange = (e) => { try { localStorage.setItem("audioweb_first_speaker", e.target.value); } catch {} };
$("quality").onchange = (e) => {
  try { localStorage.setItem("audioweb_stt_quality", e.target.value); } catch {}
  if (!worker) newWorker();
  worker.postMessage({ type: "warm", quality: quality() });
};

function newWorker() {
  worker = new Worker(new URL("./stt-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data: m }) => {
    const lang = currentLang;
    if (m.type === "device") {
      // Model warm-up finished before a file was picked: back to idle
      // instead of leaving "model download 100%" on screen.
      if (lastStatusType === "loading" || lastStatusType === "dl") {
        lastStatusType = "idle";
        document.getElementById("bar").hidden = true;
        updateStatusText(lang);
      }
    } else if (m.type === "status") {
      lastStatusType = "loading";
      updateStatusText(lang);
    } else if (m.type === "dl") {
      lastStatusType = "dl";
      lastStatusData = { pct: m.pct };
      $("bar").hidden = false;
      $("bar").max = 100;
      $("bar").value = m.pct;
      updateStatusText(lang);
    } else if (m.type === "progress") {
      lastStatusType = "progress";
      lastStatusData = { done: m.done, total: m.total };
      $("bar").hidden = false;
      $("bar").max = m.total;
      $("bar").value = m.done;
      updateStatusText(lang);
    } else if (m.type === "turn") {
      turns[m.i].text = m.text;
      const ta = document.querySelector(`#turns [data-i="${m.i}"] textarea`);
      if (ta) ta.value = m.text;
    } else if (m.type === "done") {
      lastStatusType = "done";
      $("bar").hidden = true;
      updateStatusText(lang);
      setFilePickerDisabled(false);
      $("file").value = ""; // allow re-selecting the same file
    } else if (m.type === "error") {
      lastStatusType = "error";
      lastStatusData = { msg: m.msg };
      $("bar").hidden = true;
      updateStatusText(lang);
      setFilePickerDisabled(false);
      $("file").value = ""; // same-file re-select must fire onchange again
      worker.terminate(); // a failed worker/model is not reused; next run starts fresh
      worker = null;
    }
  };
}

function render() {
  // Preserve textarea focus + caret across full re-renders (language
  // switch, label flip) so editing position is not lost.
  const active = document.activeElement;
  const focusI = active?.closest?.("#turns [data-i]")?.dataset.i;
  const sel = focusI != null && active.tagName === "TEXTAREA"
    ? [active.selectionStart, active.selectionEnd] : null;
  $("turns").innerHTML = "";
  $("tools").hidden = !turns.length;
  turns.forEach((tItem, i) => {
    const d = document.createElement("div");
    d.className = "turn " + tItem.speaker;
    d.dataset.i = i;
    d.innerHTML = `<button class="ghost who" type="button"></button><span class="dim"><button class="ghost play" type="button" style="padding:2px 12px">▶</button> <span class="tm"></span></span><textarea></textarea>`;
    d.querySelector(".who").textContent = getSpeakerLabel(tItem.speaker, currentLang);
    d.querySelector(".tm").textContent = `${fmtTime(tItem.startMs)} – ${fmtTime(tItem.endMs)}`;
    d.querySelector("textarea").value = tItem.text;
    d.querySelector("textarea").oninput = (e) => (tItem.text = e.target.value);
    d.querySelector(".who").onclick = () => {
      tItem.speaker = tItem.speaker === "강사" ? "학생" : "강사";
      d.className = "turn " + tItem.speaker; // in place: no re-render, focus kept
      d.querySelector(".who").textContent = getSpeakerLabel(tItem.speaker, currentLang);
    };
    d.querySelector(".play").onclick = () => play(tItem);
    $("turns").append(d);
  });
  if (sel) {
    const ta = document.querySelector(`#turns [data-i="${focusI}"] textarea`);
    if (ta) { ta.focus(); ta.setSelectionRange(sel[0], sel[1]); }
  }
}

function play(tItem) {
  if (!audio) return;
  try { playing?.stop(); } catch { /* already ended */ }
  playCtx ??= new AudioContext(); // reuse: browsers cap live AudioContexts
  if (playCtx.state === "suspended") playCtx.resume();
  const src = playCtx.createBufferSource();
  src.buffer = audio;
  src.connect(playCtx.destination);
  src.start(0, tItem.startMs / 1000, (tItem.endMs - tItem.startMs) / 1000);
  playing = src;
}

$("flip").onclick = () => {
  const l = invertLabels(turns.map((tItem) => tItem.speaker));
  turns.forEach((tItem, i) => (tItem.speaker = l[i]));
  render();
};

$("txt").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([serialize(turns)], { type: "text/plain" }));
  a.download = (fileName.replace(/\.[^.]+$/, "") || "transcript") + ".txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

const KEY = "audioweb.transcripts";
const store = () => parseStoredList(localStorage.getItem(KEY));

function renderHistory() {
  $("history").innerHTML = "";
  const lang = currentLang;
  const list = store();
  list.forEach((h, idx) => {
    const r = document.createElement("div");
    r.className = "row";
    r.innerHTML = `<span style="flex:1"></span><button class="ghost open" type="button"></button><button class="ghost del" type="button"></button>`;
    r.firstChild.textContent = `${h.name} · ${new Date(h.at).toLocaleString(lang === "en" ? "en-US" : "ko-KR")}`;
    const openBtn = r.querySelector(".open");
    const delBtn = r.querySelector(".del");
    openBtn.textContent = t("open", lang);
    delBtn.textContent = t("delete", lang);

    openBtn.onclick = () => {
      audio = null;
      fileName = h.name;
      updateFilePickerUI(lang);
      turns = parse(h.body);
      render();
      lastStatusType = "history_loaded";
      updateStatusText(lang);
    };
    delBtn.onclick = () => {
      const s = store();
      s.splice(idx, 1);
      try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* keep UI in sync below */ }
      renderHistory();
    };
    $("history").append(r);
  });
  if (!list.length) {
    $("history").innerHTML = `<p class="dim">${t("noHistory", lang)}</p>`;
  }
}

$("save").onclick = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify([{ name: fileName, at: Date.now(), body: serialize(turns) }, ...store()]));
  } catch (err) { // quota exceeded etc.: tell the user instead of dying silently
    lastStatusType = "save_error";
    lastStatusData = { msg: err.message ?? err };
    updateStatusText(currentLang);
    return;
  }
  renderHistory();
  lastStatusType = "saved";
  updateStatusText(currentLang);
};

$("file").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  fileName = f.name;
  updateFilePickerUI(currentLang);
  turns = [];
  render();
  setFilePickerDisabled(true);
  try {
    lastStatusType = "decoding";
    updateStatusText(currentLang);
    const ctx = new AudioContext({ sampleRate: RATE });
    try {
      audio = await ctx.decodeAudioData(await f.arrayBuffer());
    } finally {
      ctx.close(); // decode-only context; the AudioBuffer stays usable for playback
    }
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / audio.numberOfChannels;
    }
    let ranges = splitTurns(mono, RATE);
    if ($("skip-beep")?.checked) {
      ranges = filterIntroBeep(ranges, mono, RATE);
    }
    if (!ranges.length) {
      lastStatusType = "no_speech";
      updateStatusText(currentLang);
      setFilePickerDisabled(false);
      e.target.value = "";
      return;
    }
    // Refine merged turns at short pauses, label by voice, merge back:
    // quick turn-taking used to collapse the dialogue into one speaker.
    const diarized = diarizeTurns(mono, RATE, ranges, { firstSpeaker: firstSpeaker() });
    ranges = diarized.turns;
    const who = diarized.labels;
    turns = ranges.map((r, i) => ({
      startMs: Math.round((r.start / RATE) * 1000),
      endMs: Math.round((r.end / RATE) * 1000),
      speaker: who[i],
      text: "",
    }));
    render();
    // Transfer mono.buffer (zero-copy): mono is detached here and never
    // reused on this side. Playback uses the separate `audio` buffer, and
    // a retry re-decodes from the re-selected file.
    if (!worker) newWorker();
    worker.postMessage({ pcm: mono, turns: ranges, quality: quality() }, [mono.buffer]);
  } catch (err) {
    lastStatusType = "file_error";
    lastStatusData = { msg: err.message ?? err };
    updateStatusText(currentLang);
    setFilePickerDisabled(false);
    e.target.value = "";
  }
};

initLangButton("lang-btn", updateTexts);
initChangelog();
$("file-picker")?.addEventListener("pointerdown", () => {
  if (!worker) newWorker();
  worker.postMessage({ type: "warm", quality: quality() });
});
// Start loading the model as soon as the page opens, not after the file
// is picked: the download then overlaps with choosing the file.
if (!worker) newWorker();
worker.postMessage({ type: "warm", quality: quality() });
