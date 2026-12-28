import { splitTurns, assignSpeakers, mergeSameSpeaker, invertLabels, filterIntroBeep } from "./pcm.js";
import { serialize, parse, fmtTime } from "./transcript.js";
import { initLangButton, t, getLang } from "./i18n.js";
import { loadTranscripts, saveTranscripts } from "./storage.js";

const $ = (id) => document.getElementById(id);
const RATE = 16000;
let audio, turns = [], fileName = "", worker, playing, playCtx, wakeLock, currentJobId = 0;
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

  updateFilePickerUI(lang);
  updateStatusText(lang);
  render();
  renderHistory();
}

function setFilePickerDisabled(disabled) {
  if ($("file")) $("file").disabled = disabled;
  if ($("skip-beep")) $("skip-beep").disabled = disabled;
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

async function acquireWakeLock() {
  try {
    const sentinel = (await navigator.wakeLock?.request("screen")) ?? null;
    wakeLock = sentinel;
    sentinel?.addEventListener?.("release", () => { if (wakeLock === sentinel) wakeLock = null; });
  } catch { wakeLock = null; /* unsupported / denied: ignore */ }
}
function releaseWakeLock() {
  try { wakeLock?.release(); } catch { /* ignore */ }
  wakeLock = null;
}
function unlockAfterWorkerFailure(msg) {
  releaseWakeLock();
  lastStatusType = "error";
  lastStatusData = { msg };
  if ($("bar")) $("bar").hidden = true;
  updateStatusText(currentLang);
  setFilePickerDisabled(false);
  // A crashed worker may never answer again; recreate it on the next job.
  try { worker?.terminate(); } catch { /* ignore */ }
  worker = null;
}

function newWorker() {
  worker = new Worker(new URL("./stt-worker.js", import.meta.url), { type: "module" });
  worker.onerror = (e) => unlockAfterWorkerFailure(e.message || "worker error");
  worker.onmessageerror = () => unlockAfterWorkerFailure("worker message error");
  worker.onmessage = ({ data: m }) => {
    if (m.jobId !== undefined && m.jobId !== currentJobId) return; // stale job
    const lang = currentLang;
    if (m.type === "status") {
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
      if (!turns[m.i]) return;
      turns[m.i].text = m.text;
      const ta = document.querySelector(`#turns [data-i="${m.i}"] textarea`);
      if (ta) ta.value = m.text;
    } else if (m.type === "done") {
      releaseWakeLock();
      lastStatusType = "done";
      $("bar").hidden = true;
      updateStatusText(lang);
      setFilePickerDisabled(false);
      $("file").value = ""; // allow re-selecting the same file
    } else if (m.type === "error") {
      releaseWakeLock();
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
  try { playing?.stop(); } catch { /* already stopped */ }
  // Reuse one AudioContext instead of leaking a new one per play.
  if (!playCtx || playCtx.state === "closed") {
    const AC = window.AudioContext || window.webkitAudioContext;
    playCtx = new AC();
  }
  if (playCtx.state === "suspended") playCtx.resume().catch(() => {});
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

const store = () => loadTranscripts();

function renderHistory() {
  $("history").innerHTML = "";
  const lang = currentLang;
  const list = store();
  list.forEach((h, idx) => {
    const r = document.createElement("div");
    r.className = "row";
    r.innerHTML = `<span style="flex:1"></span><button class="ghost open" type="button"></button><button class="ghost del" type="button"></button>`;
    r.firstChild.textContent = `${h.name} · ${new Date(h.at).toLocaleString()}`;
    const openBtn = r.querySelector(".open");
    const delBtn = r.querySelector(".del");
    openBtn.textContent = t("open", lang);
    delBtn.textContent = t("delete", lang);

    openBtn.onclick = () => {
      try {
        const parsed = parse(h.body);
        audio = null;
        fileName = h.name;
        updateFilePickerUI(lang);
        turns = parsed;
        render();
        lastStatusType = "history_loaded";
        updateStatusText(lang);
      } catch (err) {
        // Corrupt saved line: keep current turns, tell the user, stay usable.
        lastStatusType = "error";
        lastStatusData = { msg: err.message ?? String(err) };
        updateStatusText(lang);
      }
    };
    delBtn.onclick = () => {
      const s = store();
      s.splice(idx, 1);
      saveTranscripts(s);
      renderHistory();
    };
    $("history").append(r);
  });
  if (!list.length) {
    $("history").innerHTML = `<p class="dim">${t("noHistory", lang)}</p>`;
  }
}

$("save").onclick = () => {
  const saved = saveTranscripts([{ name: fileName, at: Date.now(), body: serialize(turns) }, ...store()]);
  renderHistory();
  if (saved) {
    lastStatusType = "saved";
  } else {
    lastStatusType = "save_error";
    lastStatusData = { msg: "storage full" };
  }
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
  const jobId = ++currentJobId;
  acquireWakeLock();
  try {
    lastStatusType = "decoding";
    updateStatusText(currentLang);
    const ctx = new AudioContext({ sampleRate: RATE });
    try {
      audio = await ctx.decodeAudioData(await f.arrayBuffer());
    } finally {
      // Decode-only context; the AudioBuffer stays usable for playback.
      ctx.close().catch(() => {});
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
      releaseWakeLock();
      lastStatusType = "no_speech";
      updateStatusText(currentLang);
      setFilePickerDisabled(false);
      e.target.value = "";
      return;
    }
    // Speaker labels from acoustic clustering (channel balance first
    // when stereo), not turn alternation: a mid-thought pause must not
    // flip every later label. Adjacent same-speaker turns merge.
    const channels = audio.numberOfChannels >= 2
      ? [audio.getChannelData(0), audio.getChannelData(1)] : null;
    const merged = mergeSameSpeaker(ranges, assignSpeakers(ranges, mono, RATE, channels), RATE);
    ranges = merged.ranges;
    const who = merged.labels;
    turns = ranges.map((r, i) => ({
      startMs: Math.round((r.start / RATE) * 1000),
      endMs: Math.round((r.end / RATE) * 1000),
      speaker: who[i],
      text: "",
    }));
    render();
    if (!worker) newWorker();
    // Transfer mono.buffer (zero-copy): mono is detached here and never
    // reused on this side. Playback uses the separate `audio` buffer, and
    // a retry re-decodes from the re-selected file.
    worker.postMessage({ jobId, pcm: mono, turns: ranges }, [mono.buffer]);
  } catch (err) {
    releaseWakeLock();
    lastStatusType = "file_error";
    lastStatusData = { msg: err.message ?? err };
    updateStatusText(currentLang);
    setFilePickerDisabled(false);
    e.target.value = "";
  }
};

initLangButton("lang-btn", updateTexts);
