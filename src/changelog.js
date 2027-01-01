import { getLang, t } from "./i18n.js";

export const APP_VERSION = "1.2.0";

// Newest first.  Keep entries short and user-facing; both languages.
export const CHANGELOG = [
  {
    version: "1.2.0",
    ko: [
      "변환 속도 개선: 기본 인식을 가벼운 모델로 바꾸고(정확도 우선 선택 가능), 턴 사이 침묵을 빼고 묶어 변환하며, 페이지를 열 때부터 모델을 준비합니다.",
      "화자 분리 수정: 짧은 쉼으로 빠르게 주고받는 대화도 두 사람으로 나눠 인식합니다.",
      "첫 발화자 선택 추가: 학생이 먼저 말하는 녹음은 학생으로 시작할 수 있습니다(기본값 학생).",
    ],
    en: [
      "Faster transcription: a lighter default model (Accurate still selectable), pauses between turns are removed before transcribing, and the model starts loading when the page opens.",
      "Speaker fix: quick turn-taking with short pauses is now separated into two speakers.",
      "First-speaker choice: recordings where the student speaks first can start as Student (the new default).",
    ],
  },
  {
    version: "1.1.1",
    ko: [
      "원래 테마로 복원: 상단 바를 기존 모습으로 되돌리고 변경사항은 하단 링크로 옮겼습니다.",
      "언어 표시 수정: 저장한 언어를 따르고, 처음에는 브라우저 언어로 표시합니다.",
      "파일을 고르기 전에는 저장·다운로드 버튼이 보이지 않게 고쳤습니다.",
    ],
    en: [
      "Restored the original theme: the top bar is back to its previous layout and the changelog moved to a footer link.",
      "Fixed language display: your saved language is kept, and the first visit follows the browser language.",
      "Save/download buttons no longer show before a file is chosen.",
    ],
  },
  {
    version: "1.1.0",
    ko: [
      "mp3 변환 속도 향상: WebGPU가 되면 GPU로 인식하고, 짧은 턴들을 묶어 한 번에 변환합니다.",
      "강사/학생 구분 개선: 번갈아 붙이던 라벨을 목소리 특징으로 나눠 같은 사람이 이어 말해도 섞이지 않습니다.",
      "버전별 변경사항 메뉴 추가 (지금 보고 있는 이 창).",
    ],
    en: [
      "Faster MP3 transcription: uses WebGPU when available and transcribes packed short turns in one pass.",
      "Better instructor/student labels: turns are grouped by voice instead of simply alternating.",
      "Added this version changelog menu.",
    ],
  },
  {
    version: "1.0.2",
    ko: [
      "초반 비프음 스킵 옵션 추가.",
      "조용한 녹음도 잡아내는 적응형 음성 감지, 긴 턴 변환 누락 방지.",
      "저장한 기록이 깨져 있어도 열 수 있게 개선.",
    ],
    en: [
      "Added the intro-beep skip option.",
      "Adaptive voice detection for quiet recordings; long turns no longer drop speech at chunk boundaries.",
      "Saved transcripts open even if the stored data is partially damaged.",
    ],
  },
  {
    version: "1.0.1",
    ko: [
      "한국어/영어 언어 전환 버튼 추가.",
      "텍스트 음성 미리듣기와 정지 기능 추가.",
    ],
    en: [
      "Added the Korean/English language toggle.",
      "Added voice preview and stop for text-to-speech.",
    ],
  },
  {
    version: "1.0.0",
    ko: ["첫 공개: 브라우저 안에서 동작하는 텍스트→mp3, mp3→텍스트 변환과 오프라인 PWA."],
    en: ["First release: on-device text-to-MP3 and MP3-to-text conversion with offline PWA support."],
  },
];

// Adds a quiet "변경사항 vX.Y.Z" link at the foot of the page and a modal
// listing the changelog.  Display-only, and kept out of the top bar so the
// original header (back link + language toggle) stays as it was.
export function initChangelog() {
  const main = document.querySelector("main");
  if (!main || document.getElementById("changelog-btn")) return;
  const btn = document.createElement("button");
  btn.id = "changelog-btn";
  btn.type = "button";
  btn.className = "changelog-link";
  const dialog = document.createElement("dialog");
  dialog.id = "changelog-dialog";
  dialog.className = "changelog";
  const render = () => {
    const lang = getLang();
    btn.textContent = `${t("changelog", lang)} v${APP_VERSION}`;
    dialog.innerHTML = "";
    const head = document.createElement("div");
    head.className = "row";
    head.style.justifyContent = "space-between";
    const title = document.createElement("b");
    title.textContent = t("changelogTitle", lang);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ghost";
    close.textContent = t("close", lang);
    close.onclick = () => dialog.close();
    head.append(title, close);
    dialog.append(head);
    for (const entry of CHANGELOG) {
      const h = document.createElement("h3");
      h.textContent = `v${entry.version}` + (entry.version === APP_VERSION ? ` · ${t("currentVersion", lang)}` : "");
      const ul = document.createElement("ul");
      for (const line of entry[lang] ?? entry.ko) {
        const li = document.createElement("li");
        li.textContent = line;
        ul.append(li);
      }
      dialog.append(h, ul);
    }
  };
  btn.onclick = () => { render(); dialog.showModal(); };
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  // Re-label when the language toggle flips (it rewrites its own text).
  document.getElementById("lang-btn")?.addEventListener("click", () => setTimeout(render, 0));
  render();
  const foot = document.createElement("p");
  foot.className = "changelog-foot";
  foot.append(btn);
  main.append(foot);
  document.body.append(dialog);
}
