import type { Memo } from "./types";
import { findDates } from "./dates";

const WORD = /[\p{Script=Latin}\p{Nd}]/u;
/** 英数字の端は、前後が英数字でないときだけ一致(art は start に反応しない)。日本語は部分一致のまま */
export const atBoundary = (hay: string, i: number, end: number): boolean =>
  !(WORD.test(hay[i]) && WORD.test(hay[i - 1] ?? "")) && !(WORD.test(hay[end - 1]) && WORD.test(hay[end] ?? ""));

/** 英字の大文字小文字を区別するか(false = 区別しない) */
export const CASE_SENSITIVE = false;
/** これより短いタグは無効(1文字のタグでページ全体が色付きになるのを防ぐ) */
export const MIN_TAG_LEN = 2;
/** 同じタグがハイライトされる上限(1ページあたり)。超えた分は反応しない */
export const MAX_PER_TAG = 2;

/** タグの長さ(サロゲートペアは1文字として数える) */
export const tagLength = (t: string): number => [...t].length;

export interface TagEntry {
  tag: string;
  memoIds: string[];
}
export interface MatchRange {
  start: number;
  end: number;
  memoIds: string[];
  /** この範囲を作ったタグ(日付だけの範囲では空)。ページ内の件数の集計に使う */
  tags: string[];
  /** 今日の日付に一致した範囲を含む */
  today?: boolean;
}
/** タグごとの、ページ内でのハイライト件数 */
export type TagCounts = Map<string, number>;
/** "MM-DD" → その日付を持つメモID */
export type DateIndex = Map<string, string[]>;

export function buildTagEntries(memos: Memo[]): TagEntry[] {
  const map = new Map<string, Set<string>>();
  for (const m of memos) {
    for (const raw of m.tags) {
      const t = raw.trim();
      if (tagLength(t) < MIN_TAG_LEN) continue;
      const key = CASE_SENSITIVE ? t : t.toLowerCase();
      let set = map.get(key);
      if (!set) map.set(key, (set = new Set()));
      set.add(m.id);
    }
  }
  return [...map].map(([tag, ids]) => ({ tag, memoIds: [...ids] }));
}

/** 日付のキー("MM-DD")→メモID。キーは、既定では、毎年の日付(旧い日付タグ)。呼び出し側(content.ts)が、schedule.ts の判定に基づくキーを渡す */
export function buildDateIndex(memos: Memo[], keysOf: (m: Memo) => string[] = (m) => m.dates ?? []): DateIndex {
  const map = new Map<string, Set<string>>();
  for (const m of memos) {
    for (const k of keysOf(m)) {
      if (!/^\d{2}-\d{2}$/.test(k)) continue;
      let set = map.get(k);
      if (!set) map.set(k, (set = new Set()));
      set.add(m.id);
    }
  }
  return new Map([...map].map(([k, s]) => [k, [...s]]));
}

/** text 内でタグ・日付に一致する範囲を返す。重なる範囲は1つにまとめ、メモIDも合算する。 */
export function findRanges(
  text: string,
  entries: TagEntry[],
  dateIndex?: DateIndex,
  todayKey?: string,
  counts?: TagCounts,
): MatchRange[] {
  const lowered = CASE_SENSITIVE ? text : text.toLowerCase();
  const hay = lowered.length === text.length ? lowered : text;
  const found: MatchRange[] = [];
  for (const e of entries) {
    if (e.tag.length > hay.length) continue;
    let used = counts?.get(e.tag) ?? 0;
    let i = hay.indexOf(e.tag);
    while (i !== -1 && used < MAX_PER_TAG) {
      if (!atBoundary(hay, i, i + e.tag.length)) {
        i = hay.indexOf(e.tag, i + 1);
        continue;
      }
      found.push({ start: i, end: i + e.tag.length, memoIds: e.memoIds, tags: [e.tag] });
      used++;
      i = hay.indexOf(e.tag, i + 1);
    }
    counts?.set(e.tag, used);
  }
  if (dateIndex && dateIndex.size) {
    for (const h of findDates(text)) {
      const ids = dateIndex.get(h.key);
      if (ids) found.push({ start: h.start, end: h.end, memoIds: ids, tags: [], today: h.key === todayKey });
    }
  }
  return mergeRanges(found);
}

/** 重なる範囲を1つにまとめ、メモID・タグ・「今日」のフラグを合算する */
export function mergeRanges(found: MatchRange[]): MatchRange[] {
  if (!found.length) return [];
  found = [...found].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: MatchRange[] = [];
  for (const r of found) {
    const last = merged[merged.length - 1];
    if (last && r.start < last.end) {
      last.end = Math.max(last.end, r.end);
      last.memoIds = [...new Set([...last.memoIds, ...r.memoIds])];
      last.tags = [...new Set([...last.tags, ...r.tags])];
      last.today = !!(last.today || r.today);
    } else {
      merged.push({ ...r, memoIds: [...r.memoIds], tags: [...r.tags] });
    }
  }
  return merged;
}
