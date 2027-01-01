import { pipeline } from "@huggingface/transformers";
import { packTurns, assignChunksToTurns } from "./pcm.js";

let asr;
let loading;
const RATE = 16000;

// Fastest first: WebGPU (fp32 encoder + q4 decoder, the combination the
// official demos use; fp16 decoders can loop) and only then the previous
// WASM/q8 path, so browsers without WebGPU behave exactly as before.
const ATTEMPTS = [
  { model: "onnx-community/whisper-base.en", device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } },
  { model: "Xenova/whisper-base.en", device: "wasm", dtype: "q8" },
];

async function load() {
  if (asr) return asr;
  loading ??= (async () => {
    postMessage({ type: "status", msg: "인식 모델 불러오는 중… (최초 1회 다운로드)" });
    let lastErr;
    for (const attempt of ATTEMPTS) {
      if (attempt.device === "webgpu" && !globalThis.navigator?.gpu) continue;
      try {
        asr = await pipeline("automatic-speech-recognition", attempt.model, {
          dtype: attempt.dtype,
          device: attempt.device,
          progress_callback: (p) => p.status === "progress" && postMessage({ type: "dl", pct: p.progress }),
        });
        postMessage({ type: "device", device: attempt.device });
        return asr;
      } catch (e) {
        lastErr = e; // fall through to the next device
      }
    }
    loading = null;
    throw lastErr ?? new Error("no STT device available");
  })();
  return loading;
}

async function transcribe(seg) {
  const opts = seg.length > RATE * 30
    ? { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true }
    : { chunk_length_s: 30, return_timestamps: true };
  return asr(seg, opts);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "warm") { try { await load(); } catch { /* reported on the real run */ } return; }
    const { pcm, turns } = data;
    await load();
    // Pack short turns into <=28 s jobs: Whisper pads every call to a 30 s
    // window, so one packed call replaces many mostly-padding calls.
    const jobs = packTurns(turns, RATE);
    let doneTurns = 0;
    for (const job of jobs) {
      postMessage({ type: "progress", done: doneTurns, total: turns.length });
      const seg = pcm.subarray(job.start, job.end);
      let texts;
      if (seg.length < RATE * 0.25) {
        texts = new Map(job.indices.map((i) => [i, ""])); // Whisper hallucinates on very short clips
      } else {
        const out = await transcribe(seg);
        texts = assignChunksToTurns(out.chunks, turns, job.indices, RATE, job.start);
        if (job.indices.length > 1 && ![...texts.values()].some(Boolean) && out.text?.trim()) {
          // Timestamps unusable for this job: fall back to per-turn calls
          // rather than dropping or mis-assigning the text.
          texts = new Map();
          for (const i of job.indices) {
            const t = turns[i];
            const s = pcm.subarray(t.start, t.end);
            texts.set(i, s.length < RATE * 0.25 ? "" : (await transcribe(s)).text.trim());
          }
        } else if (job.indices.length === 1 && !texts.get(job.indices[0])) {
          texts.set(job.indices[0], (out.text ?? "").trim());
        }
      }
      for (const i of job.indices) postMessage({ type: "turn", i, text: texts.get(i) ?? "" });
      doneTurns += job.indices.length;
    }
    postMessage({ type: "done" });
  } catch (e) { postMessage({ type: "error", msg: String(e.message ?? e) }); }
};
