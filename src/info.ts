/**
 * 機能のタイトルの横に置く「!」ボタン。説明文は、押したときだけ開く(もう一度押す・Esc・外側のクリックで閉じる)。
 * 開閉は document 全体のイベントで受けるので、あとから作った(画面を描き直した)ボタンも、そのまま動く。
 */
let seq = 0;

const close = (btn: Element) => {
  btn.setAttribute("aria-expanded", "false");
  const pop = document.getElementById(btn.getAttribute("aria-controls") ?? "");
  if (pop) pop.hidden = true;
};

document.addEventListener("click", (e) => {
  const hit = (e.target as Element | null)?.closest?.("button.info") ?? null;
  document.querySelectorAll("button.info[aria-expanded='true']").forEach((b) => {
    if (b !== hit) close(b);
  });
  if (!hit) return;
  if (hit.getAttribute("aria-expanded") === "true") return close(hit);
  const pop = document.getElementById(hit.getAttribute("aria-controls") ?? "");
  if (!pop) return;
  hit.setAttribute("aria-expanded", "true");
  pop.hidden = false;
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll("button.info[aria-expanded='true']").forEach(close);
});

/** 画面を組み立てるときに使う、「!」ボタンと説明文の組(説明文は、好きな場所に置く) */
export function makeInfo(label: string, text: string): { btn: HTMLButtonElement; pop: HTMLElement } {
  const id = `info-pop-${++seq}`;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "info";
  btn.textContent = "!";
  btn.setAttribute("aria-label", label);
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-controls", id);
  const pop = document.createElement("p");
  pop.id = id;
  pop.className = "info-pop";
  pop.setAttribute("role", "note");
  pop.hidden = true;
  pop.textContent = text;
  return { btn, pop };
}
