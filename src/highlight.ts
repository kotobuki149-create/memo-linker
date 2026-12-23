import { CASE_SENSITIVE, DateIndex, MatchRange, mergeRanges } from "./match";
import { Hit, MemoTags, MIN_MEMO_KINDS, analyzeMemo } from "./density";
import { Matched, rankMatched } from "./candidates";
import { findDates, todayKey } from "./dates";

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

function wrap(t: Text, ranges: MatchRange[], colorOf: ColorOf) {
  if (!ranges.length) return;
  const text = t.data;
  const frag = document.createDocumentFragment();
  let pos = 0;
  for (const r of ranges) {
    if (r.start > pos) frag.append(text.slice(pos, r.start));
    const span = document.createElement("span");
    span.className = HL_CLASS;
    if (r.today) span.classList.add("memo-linker-today");
    if (r.tags.length) span.dataset.mlTag = "1"; // タグに由来するマーカー(「控えめ」の表示は、これだけに効く)
    span.dataset.memoIds = r.memoIds.join(",");
    span.style.setProperty("--ml-c", colorOf(r.memoIds));
    span.textContent = text.slice(r.start, r.end);
    frag.append(span);
    pos = r.end;
  }
  if (pos < text.length) frag.append(text.slice(pos));
  t.replaceWith(frag);
}

/** タグの照合用に、英字を小文字にした文字列を返す(小文字化で長さが変わる文字があるときは、元の文字列) */
function haystack(text: string): string {
  const lowered = CASE_SENSITIVE ? text : text.toLowerCase();
  return lowered.length === text.length ? lowered : text;
}

/** ページ内のテキストノードを文書順に集める。base は、そのノードの先頭の、ページ全体での通し位置(文字数)。空白だけのノードは数えない */
function collectNodes(root: Node): { node: Text; base: number }[] {
  const out: { node: Text; base: number }[] = [];
  let base = 0;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = w.nextNode())) {
    const t = n as Text;
    if (isSkippable(t) || !t.data.trim()) continue;
    out.push({ node: t, base });
    base += t.data.length;
  }
  return out;
}

const tagMemosOf = (sets: MemoTags[]): Map<string, string[]> => {
  const m = new Map<string, string[]>();
  for (const s of sets)
    for (const t of s.tags) {
      const a = m.get(t);
      if (a) a.push(s.memoId);
      else m.set(t, [s.memoId]);
    }
  return m;
};

/**
 * ページ全体を最初から最後まで走査し、メモごとに表示条件と密度を判定して、選ばれた語にマーカーを付ける。
 * 日付は別枠で、通常のタグの種類数や密度に関係なく、一致すれば表示する(選別のあとにタグと統合する)。
 * 条件を満たしたメモは、優先順位をつけて、上位3件のメモだけにマーカーを付ける(マーカーとパネルの判定を食い違わせないため)。
 * 戻り値は、その上位のメモ(優先順位の順)。showTagMarkers が false のときは、タグのマーカーを出さない(判定と戻り値は同じ。日付のマーカーは、この設定の対象外)。
 * 呼ぶ前に、前回のマーカーを clearHighlights() で外しておくこと。
 */
export function applyHighlights(sets: MemoTags[], colorOf: ColorOf, dateIndex: DateIndex = new Map(), showTagMarkers = true): Matched[] {
  if (!document.body || (!sets.length && !dateIndex.size)) return [];
  const tagMemos = tagMemosOf(sets);
  const tags = [...tagMemos.keys()];
  const minLen = Math.min(...tags.map((t) => t.length), dateIndex.size ? 4 : Infinity);
  const today = todayKey();
  const nodes = collectNodes(document.body);

  // 1. 走査(DOMは変えない): すべての出現を、ページ全体での位置つきで集める
  type Located = Hit & { n: number; s: number; e: number };
  const located: Located[] = [];
  if (tags.length) {
    nodes.forEach(({ node, base }, n) => {
      const hay = haystack(node.data);
      if (hay.length < minLen) return;
      for (const t of tags) {
        if (t.length > hay.length) continue;
        for (let i = hay.indexOf(t); i !== -1; i = hay.indexOf(t, i + 1)) {
          located.push({ pos: base + i, end: base + i + t.length, tag: t, n, s: i, e: i + t.length });
        }
      }
    });
  }

  // 2. メモごとに独立して選ぶ(他のメモのタグは、種類数にも密度にも入れない)
  const byMemo = new Map<string, number[]>();
  located.forEach((h, idx) => {
    for (const id of tagMemos.get(h.tag) ?? []) {
      const a = byMemo.get(id);
      if (a) a.push(idx);
      else byMemo.set(id, [idx]);
    }
  });
  const setOf = new Map(sets.map((s) => [s.memoId, s])); // メモごとの必要な一致種類数など(予定に応じて変わる)
  const picks = new Map<string, number[]>(); // 条件を満たしたメモ → そのメモが選んだ出現
  const matched: Matched[] = [];
  for (const [id, idxs] of byMemo) {
    const s = setOf.get(id)!;
    const { chosen: ks, kinds } = analyzeMemo(idxs.map((i) => located[i]), s.need ?? MIN_MEMO_KINDS);
    if (!ks.length) continue;
    picks.set(id, ks.map((k) => idxs[k]));
    matched.push({ memoId: id, tier: s.tier, days: s.days, important: s.important, kinds, updatedAt: s.updatedAt });
  }
  // 優先順位をつけ、上位のメモだけを表示対象にする(非表示のメモは、ここに届く前に除かれている)
  const top = rankMatched(matched);
  const chosen = new Map<number, Set<string>>(); // 出現 → それを選んだメモ
  for (const m of top) {
    for (const idx of picks.get(m.memoId)!) {
      const set = chosen.get(idx);
      if (set) set.add(m.memoId);
      else chosen.set(idx, new Set([m.memoId]));
    }
  }

  // 3. ノードごとに、選ばれた範囲と日付の範囲を統合して包む
  const perNode = new Map<number, MatchRange[]>();
  const add = (n: number, r: MatchRange) => {
    const a = perNode.get(n);
    if (a) a.push(r);
    else perNode.set(n, [r]);
  };
  if (showTagMarkers) {
    for (const [idx, ids] of chosen) {
      const h = located[idx];
      add(h.n, { start: h.s, end: h.e, memoIds: [...ids], tags: [h.tag] });
    }
  }
  if (dateIndex.size) {
    nodes.forEach(({ node }, n) => {
      if (node.data.length < 4) return;
      for (const d of findDates(node.data)) {
        const ids = dateIndex.get(d.key);
        if (ids) add(n, { start: d.start, end: d.end, memoIds: ids, tags: [], today: d.key === today });
      }
    });
  }
  for (const [n, ranges] of perNode) wrap(nodes[n].node, mergeRanges(ranges), colorOf);
  return top;
}

/** root の中に、タグまたは日付に一致しうる文字があるか(動的に追加された文章で、全体の評価をやり直すかの先行判定) */
export function hasCandidate(root: Node, sets: MemoTags[], dateIndex: DateIndex = new Map()): boolean {
  const tags = [...tagMemosOf(sets).keys()];
  const check = (t: Text) => {
    if (isSkippable(t) || !t.data.trim()) return false;
    const hay = haystack(t.data);
    if (tags.some((tag) => hay.includes(tag))) return true;
    return dateIndex.size > 0 && findDates(t.data).some((d) => dateIndex.has(d.key));
  };
  if (root.nodeType === Node.TEXT_NODE) return check(root as Text);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = w.nextNode())) if (check(n as Text)) return true;
  return false;
}

/** マーカーを外して元の文字に戻す。結合し直すのは、外した場所の親だけ(ページ全体のテキストノードを触らないため) */
export function clearHighlights(): void {
  const spans = document.querySelectorAll("." + HL_CLASS);
  if (!spans.length) return;
  const parents = new Set<Node>();
  spans.forEach((s) => {
    if (s.parentNode) parents.add(s.parentNode);
    s.replaceWith(document.createTextNode(s.textContent ?? ""));
  });
  parents.forEach((p) => p.normalize());
}
