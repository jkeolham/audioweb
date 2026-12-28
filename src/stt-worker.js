import { pipeline } from "@huggingface/transformers";

let asr, initPromise, latestJobId;
const RATE = 16000;

// Share one in-flight initialization; clear it on failure so a retry can reload.
function ensureAsr(jobId) {
  latestJobId = jobId;
  if (asr) return Promise.resolve(asr);
  if (!initPromise) {
    postMessage({ type: "status", jobId, msg: "인식 모델 불러오는 중… (최초 1회 다운로드)" });
    initPromise = pipeline("automatic-speech-recognition", "Xenova/whisper-base.en", {
      dtype: "q8", device: "wasm",
      progress_callback: (p) => p.status === "progress" && postMessage({ type: "dl", jobId: latestJobId, pct: p.progress }),
    }).then((m) => { asr = m; return m; })
      .catch((e) => { initPromise = null; throw e; });
  }
  return initPromise;
}

async function handle({ jobId, pcm, turns }) {
  try {
    const model = await ensureAsr(jobId);
    for (let i = 0; i < turns.length; i++) {
      postMessage({ type: "progress", jobId, done: i, total: turns.length });
      const { start, end } = turns[i];
      const seg = pcm.subarray(start, end);
      // Whisper hallucinates on very short clips
      // Long turns: overlap chunks with a stride so speech at chunk
      // boundaries is not dropped.
      const opts = seg.length > RATE * 30
        ? { chunk_length_s: 30, stride_length_s: 5 }
        : { chunk_length_s: 30 };
      const text = seg.length < RATE * 0.25 ? "" : (await model(seg, opts)).text.trim();
      postMessage({ type: "turn", jobId, i, text });
    }
    postMessage({ type: "done", jobId });
  } catch (e) { postMessage({ type: "error", jobId, msg: String(e.message ?? e) }); }
}

// Serialize jobs so a second message cannot interleave with a running one;
// the main thread ignores stale jobIds.
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
