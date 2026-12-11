import { findRanges, TagEntry, DateIndex, TagCounts } from "./match";
import { todayKey } from "./dates";

export const HL_CLASS = "memo-linker-hl";
export const CHOOSER_ID = "memo-linker-chooser";
const SKIP_SELECTOR = [
  "script", "style", "noscript", "textarea", "input", "select", "option", "iframe",
  "." + HL_CLASS,
  '[id^="memo-linker-"]',
  // 検索欄・入力欄まわり(入力欄、検索フォーム、サジェスト候補など)
  '[role="searchbox"]', '[role="combobox"]', '[role="textbox"]', '[role="search"]', '[role="listbox"]',
  "[aria-autocomplete]",
  '[contenteditable]:not([contenteditable="false"])',
].join(",");

function isSkippable(node: Node): boolean {
  const p = node.parentElement;
  return !p || p.isContentEditable || p.closest(SKIP_SELECTOR) !== null;
}

export type ColorOf = (memoIds: string[]) => string;

/** ハイライト(span)ごとの、その範囲を作ったタグ。ページ内のタグ別件数の集計に使う */
const spanTags = new WeakMap<Element, string[]>();

/** いまページ上に残っているハイライトから、タグ別の件数を数える(ページの書き換えで消えた分は数えない) */
function countExisting(): TagCounts {
  const counts: TagCounts = new Map();
  document.querySelectorAll("." + HL_CLASS).forEach((s) => {
    for (const t of spanTags.get(s) ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  });
  return counts;
}

function wrap(t: Text, ranges: ReturnType<typeof findRanges>, colorOf: ColorOf) {
  if (!ranges.length) return;
  const text = t.data;
  const frag = document.createDocumentFragment();
  let pos = 0;
  for (const r of ranges) {
    if (r.start > pos) frag.append(text.slice(pos, r.start));
    const span = document.createElement("span");
    span.className = HL_CLASS;
    if (r.today) span.classList.add("memo-linker-today");
    span.dataset.memoIds = r.memoIds.join(",");
    spanTags.set(span, r.tags);
    span.style.setProperty("--ml-c", colorOf(r.memoIds));
    span.textContent = text.slice(r.start, r.end);
    frag.append(span);
    pos = r.end;
  }
  if (pos < text.length) frag.append(text.slice(pos));
  t.replaceWith(frag);
}

export function applyHighlights(root: Node, entries: TagEntry[], colorOf: ColorOf, dateIndex: DateIndex = new Map()): void {
  if (!entries.length && !dateIndex.size) return;
  const minLen = Math.min(...entries.map((e) => e.tag.length), dateIndex.size ? 4 : Infinity);
  const today = todayKey();
  const targets: Text[] = [];
  const consider = (t: Text) => {
    if (t.data.length >= minLen && !isSkippable(t)) targets.push(t);
  };
  if (root.nodeType === Node.TEXT_NODE) {
    consider(root as Text);
  } else {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = w.nextNode())) consider(n as Text);
  }
  const counts = countExisting();
  for (const t of targets) wrap(t, findRanges(t.data, entries, dateIndex, today, counts), colorOf);
}

export function clearHighlights(): void {
  const spans = document.querySelectorAll("." + HL_CLASS);
  if (!spans.length) return;
  spans.forEach((s) => s.replaceWith(document.createTextNode(s.textContent ?? "")));
  document.body.normalize();
}
