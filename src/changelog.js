import { getLang, t } from "./i18n.js";

export const APP_VERSION = "1.1.0";

// Newest first.  Keep entries short and user-facing; both languages.
export const CHANGELOG = [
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

// Adds a "변경사항 vX.Y.Z" button to the top bar and a modal listing the
// changelog.  Display-only: it never touches the page's main controls.
export function initChangelog() {
  const bar = document.querySelector(".top-bar");
  if (!bar || document.getElementById("changelog-btn")) return;
  const btn = document.createElement("button");
  btn.id = "changelog-btn";
  btn.type = "button";
  btn.className = "lang-btn";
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
  bar.insertBefore(btn, document.getElementById("lang-btn"));
  document.body.append(dialog);
}
