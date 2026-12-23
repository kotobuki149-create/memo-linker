/**
 * タグを「メモ単位の概念セット」として扱う判定(純粋関数。DOMにも chrome.* にも依存しない)。
 *  - メモは、異なる有効なタグを3種類以上持つときだけ、ページ上の判定対象になる(保存は止めない)
 *  - メモごとに独立して、ページ全体で異なるタグが2種類以上あるかを調べる(他のメモのタグは合算しない)
 *  - 条件を満たしたメモは、前後200文字の窓に入る「同じメモの異なるタグの種類数」を密度とし、
 *    タグごとに、密度が高い順(同点は先頭側)に最大 MAX_PER_TAG 箇所を選ぶ
 * 出現回数は、種類数にも密度にも使わない。
 */
import { CASE_SENSITIVE, MAX_PER_TAG, MIN_TAG_LEN, tagLength } from "./match";
import { Tier, requiredKinds } from "./schedule";
import type { Memo } from "./types";

/** 通常時に、ページ上の判定対象になるために、メモが持つべき異なるタグの数(予定に紐付いたメモは、段階に応じて少なくなる) */
export const MIN_MEMO_TAGS: number = requiredKinds("normal");
/** 通常時の表示条件: そのメモのタグが、ページ全体で異なる種類として何種類以上あるか */
export const MIN_MEMO_KINDS: number = requiredKinds("normal");
/** 密度の窓の半径(前後それぞれの文字数。窓は合計400文字) */
export const DENSITY_RADIUS = 200;

/** メモごとの、ページ上での判定条件 */
export interface Need {
  /** 必要な一致種類数(段階で決まる) */
  need: number;
  tier: Tier;
  /** 予定までの日数(段階が today / soon のとき) */
  days: number | null;
}
const NORMAL: Need = { need: requiredKinds("normal"), tier: "normal", days: null };

export interface MemoTags extends Need {
  memoId: string;
  /** 重要度が「重要」か(優先順位にだけ使う。一致条件は変えない) */
  important: boolean;
  updatedAt: number;
  /** 有効(2文字以上)で重複のないタグ。英字は小文字にそろえてある */
  tags: string[];
}

/** 英字を小文字にそろえ、2文字以上の有効なタグだけを、重複なしで返す */
export function distinctTags(memo: Memo): string[] {
  const seen = new Set<string>();
  for (const raw of memo.tags) {
    const t = raw.trim();
    if (tagLength(t) < MIN_TAG_LEN) continue;
    seen.add(CASE_SENSITIVE ? t : t.toLowerCase());
  }
  return [...seen];
}

/**
 * 判定対象のメモを選ぶ。異なる有効なタグが、必要な一致種類数(needOf)に満たないメモは除く(日付タグは数えない。保存データには触れない)。
 * needOf を省くと、通常時の条件(3種類)。予定に紐付いたメモの条件は、candidates.ts が渡す。
 */
export function buildMemoTags(memos: Memo[], needOf: (m: Memo) => Need = () => NORMAL): MemoTags[] {
  const out: MemoTags[] = [];
  for (const m of memos) {
    const tags = distinctTags(m);
    const n = needOf(m);
    if (tags.length >= n.need) out.push({ memoId: m.id, tags, important: m.importance === "important", updatedAt: m.updatedAt, ...n });
  }
  return out;
}

/** ページ内のタグの出現。pos・end はページ全体での通し位置(文字数) */
export interface Hit {
  pos: number;
  end: number;
  tag: string;
}

/**
 * 1つのメモの出現(hits)から、マーカーを出す出現を選ぶ。戻り値は、hits の添字。
 * 表示条件(異なるタグが need 種類以上)を満たさなければ、空。
 */
export function selectForMemo(hits: readonly Hit[], need = MIN_MEMO_KINDS, radius = DENSITY_RADIUS, maxPerTag = MAX_PER_TAG): number[] {
  return analyzeMemo(hits, need, radius, maxPerTag).chosen;
}

/** selectForMemo と同じ選別に加えて、そのメモの「異なるタグの一致種類数」(入れ子を除く)も返す。優先順位の判定に使う */
export function analyzeMemo(hits: readonly Hit[], need = MIN_MEMO_KINDS, radius = DENSITY_RADIUS, maxPerTag = MAX_PER_TAG): { chosen: number[]; kinds: number } {
  // 位置順(同じ位置なら長い方が先)に並べ、より長い出現に完全に含まれるものを除く(1語で2種類と数えないため)
  const order = hits.map((_, i) => i).sort((a, b) => hits[a].pos - hits[b].pos || hits[b].end - hits[a].end);
  const kept: number[] = [];
  let maxEnd = -1;
  for (const i of order) {
    if (hits[i].end <= maxEnd) continue;
    kept.push(i);
    maxEnd = hits[i].end;
  }
  // 表示条件: 異なるタグが need 種類以上(同じタグが何回出ても1種類)
  const kinds = new Set(kept.map((i) => hits[i].tag)).size;
  if (kinds < need) return { chosen: [], kinds };

  // 密度: 出現ごとに、前後 radius 文字に入る異なるタグの種類数(2ポインタで、出現数に比例する時間)
  const score: number[] = new Array(kept.length);
  const cnt = new Map<string, number>();
  let inWindow = 0;
  let lo = 0;
  let hi = 0;
  for (let k = 0; k < kept.length; k++) {
    const p = hits[kept[k]].pos;
    while (hi < kept.length && hits[kept[hi]].pos <= p + radius) {
      const t = hits[kept[hi++]].tag;
      const c = cnt.get(t) ?? 0;
      if (c === 0) inWindow++;
      cnt.set(t, c + 1);
    }
    while (lo < hi && hits[kept[lo]].pos < p - radius) {
      const t = hits[kept[lo++]].tag;
      const c = (cnt.get(t) ?? 1) - 1;
      cnt.set(t, c);
      if (c === 0) inWindow--;
    }
    score[k] = inWindow;
  }

  // タグごとに、密度が高い順(同点はページの先頭側)に maxPerTag 箇所
  const byTag = new Map<string, number[]>();
  kept.forEach((_, k) => {
    const t = hits[kept[k]].tag;
    const a = byTag.get(t);
    if (a) a.push(k);
    else byTag.set(t, [k]);
  });
  const chosen: number[] = [];
  for (const ks of byTag.values()) {
    ks.sort((a, b) => score[b] - score[a] || a - b);
    for (const k of ks.slice(0, maxPerTag)) chosen.push(kept[k]);
  }
  return { chosen, kinds };
}
