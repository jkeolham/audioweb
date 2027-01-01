import { pipeline } from "@huggingface/transformers";
import { packTurns, buildPackedSegment, assignChunksToTurns } from "./pcm.js";

const RATE = 16000;
const models = new Map(); // quality -> Promise<{asr, attemptIndex}>

// "fast" (default) uses whisper-tiny.en: roughly 2-3x faster than base
// and a much smaller first download, which is what made conversions feel
// stuck.  "accurate" keeps the previous whisper-base.en.  Within each
// quality, WebGPU first and only then the WASM/q8 path.
const ATTEMPTS = {
  fast: [
    { model: "onnx-community/whisper-tiny.en", device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } },
    { model: "Xenova/whisper-tiny.en", device: "wasm", dtype: "q8" },
  ],
  accurate: [
    { model: "onnx-community/whisper-base.en", device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } },
    { model: "Xenova/whisper-base.en", device: "wasm", dtype: "q8" },
  ],
};

async function webgpuUsable() {
  // navigator.gpu existing is not enough: headless / blocked GPUs report
  // the API but hand out no adapter, and the session then fails at
  // inference time instead of falling back.
  try {
    return !!(await globalThis.navigator?.gpu?.requestAdapter());
  } catch {
    return false;
  }
}

function load(quality = "fast", fromAttempt = 0) {
  const key = quality + ":" + fromAttempt;
  if (!models.has(key)) {
    models.set(key, (async () => {
      postMessage({ type: "status", msg: "인식 모델 불러오는 중… (최초 1회 다운로드)" });
      let lastErr;
      const attempts = ATTEMPTS[quality] ?? ATTEMPTS.fast;
      for (let i = fromAttempt; i < attempts.length; i++) {
        const attempt = attempts[i];
        if (attempt.device === "webgpu" && !(await webgpuUsable())) continue;
        try {
          const asr = await pipeline("automatic-speech-recognition", attempt.model, {
            dtype: attempt.dtype,
            device: attempt.device,
            progress_callback: (p) => p.status === "progress" && postMessage({ type: "dl", pct: p.progress }),
          });
          postMessage({ type: "device", device: attempt.device, quality });
          return { asr, attemptIndex: i };
        } catch (e) {
          lastErr = e; // fall through to the next device
        }
      }
      models.delete(key);
      throw lastErr ?? new Error("no STT device available");
    })());
  }
  return models.get(key);
}

async function transcribe(quality, seg, { timestamps }) {
  // Inference can still fail on a device that loaded fine (driver /
  // adapter loss): retry the same segment on the next attempt instead
  // of failing the whole conversion.
  let fromAttempt = 0;
  for (;;) {
    const { asr, attemptIndex } = await load(quality, fromAttempt);
    try {
      return await runAsr(asr, seg, { timestamps });
    } catch (e) {
      const attempts = ATTEMPTS[quality] ?? ATTEMPTS.fast;
      if (attemptIndex + 1 >= attempts.length) throw e;
      fromAttempt = attemptIndex + 1;
    }
  }
}

async function runAsr(asr, seg, { timestamps }) {
  const sec = seg.length / RATE;
  const opts = {
    return_timestamps: timestamps,
    // Greedy decoding with a duration-based cap: without a cap a
    // hallucination loop on a noisy segment generates until the model
    // limit, which looks like the conversion hanging.  ~14 tokens/s is
    // well above real English speech plus timestamp tokens.
    num_beams: 1,
    max_new_tokens: Math.min(448, Math.ceil(sec * 14) + 24),
  };
  if (sec > 30) {
    // Only chunk when needed; forcing chunk_length_s on short segments
    // made the pipeline pad/split work it did not have to do.
    opts.chunk_length_s = 30;
    opts.stride_length_s = 3;
    opts.return_timestamps = true;
  }
  return asr(seg, opts);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "warm") { try { await load(data.quality); } catch { /* reported on the real run */ } return; }
    const { pcm, turns, quality } = data;
    await load(quality);
    // Pack short turns into <=28 s-of-speech jobs, with the pauses
    // between turns removed (see packTurns/buildPackedSegment).
    const jobs = packTurns(turns, RATE);
    let doneTurns = 0;
    for (const job of jobs) {
      postMessage({ type: "progress", done: doneTurns, total: turns.length });
      const { seg, virtual } = buildPackedSegment(pcm, turns, job.indices, RATE);
      let texts;
      if (seg.length < RATE * 0.25) {
        texts = new Map(job.indices.map((i) => [i, ""])); // Whisper hallucinates on very short clips
      } else if (job.indices.length === 1) {
        // Single turn: no timestamps needed, decode plain text.
        const out = await transcribe(quality, seg, { timestamps: false });
        texts = new Map([[job.indices[0], (out.text ?? "").trim()]]);
      } else {
        const out = await transcribe(quality, seg, { timestamps: true });
        texts = assignChunksToTurns(out.chunks, virtual, job.indices, RATE, 0);
        if (![...texts.values()].some(Boolean) && out.text?.trim()) {
          // Timestamps unusable for this job: fall back to per-turn calls
          // rather than dropping or mis-assigning the text.
          texts = new Map();
          for (const i of job.indices) {
            const t = turns[i];
            const s = pcm.subarray(t.start, t.end);
            texts.set(i, s.length < RATE * 0.25 ? "" : (await transcribe(quality, s, { timestamps: false })).text.trim());
          }
        }
      }
      for (const i of job.indices) postMessage({ type: "turn", i, text: texts.get(i) ?? "" });
      doneTurns += job.indices.length;
    }
    postMessage({ type: "done" });
  } catch (e) { postMessage({ type: "error", msg: String(e.message ?? e) }); }
};
