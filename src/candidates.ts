/**
 * ページ上で判定するメモを決める(純粋関数)。マーカー・バッジ・パネルが、同じ結果を共有するための入口。
 *  1. メモの日付から、メモごとの段階と必要な一致種類数を決める(schedule.ts。日付なし・完了・期限を過ぎたものは、通常)
 *  2. ユーザーが非表示にしたメモを除く(ページを調べる前に除くので、計算・表示枠を占有しない)
 *  2'. 自動の再表示抑制中のメモを除く(非表示とは別の状態。いまのページで表示済みのものは残す)
 *  3. 登録タグ(有効で重複なし)が、必要な一致種類数に満たないメモを除く
 * 非表示は、タグ・予定・重要度がどう変わっても、ユーザーが再表示するまで外れない。
 */
import type { Memo } from "./types";
import { MemoTags, buildMemoTags } from "./density";
import { RULES } from "./rules";
import { TIER_RANK, Tier, requiredKinds, scheduleOf, tierLabel } from "./schedule";

export interface PageContext {
  /** ユーザーが非表示にしたメモのID(再表示するまで有効) */
  hidden: ReadonlySet<string>;
  now: Date;
  /** 自動の再表示抑制: メモID → 抑制の終了時刻(ms)。非表示とは別の状態で、時間が来れば自然に解ける */
  suppressed?: ReadonlyMap<string, number>;
  /** 抑制中でも除かない(いまのページですでに表示しているため、読んでいる最中に消さない)メモのID */
  keep?: ReadonlySet<string>;
}

export function selectTargets(memos: Memo[], ctx: PageContext): MemoTags[] {
  const isSuppressed = (id: string) => (ctx.suppressed?.get(id) ?? 0) > ctx.now.getTime() && !ctx.keep?.has(id); // 終了時刻ちょうどからは、候補に戻る
  const visible = memos.filter((m) => !ctx.hidden.has(m.id) && !isSuppressed(m.id));
  return buildMemoTags(visible, (m) => {
    const { tier, days } = scheduleOf(m, ctx.now); // 日付と完了から、段階と必要な一致数を決める(schedule.ts)
    return { need: requiredKinds(tier), tier, days };
  });
}

/** ページ上で条件を満たしたメモ(優先順位をつける対象) */
export interface Matched {
  memoId: string;
  tier: Tier;
  /** 予定までの日数(段階が today / soon のとき) */
  days: number | null;
  important: boolean;
  /** ページ上で一致した、異なるタグの種類数 */
  kinds: number;
  updatedAt: number;
}

/**
 * 優先順位で並べ、上位 max 件(既定3件)を返す。複雑なスコアは使わず、次の順に比べるだけ:
 * 緊急度(当日→期限が近い→通常) → 予定までの日数(近い順) → 重要度(重要が先) → 一致した種類数(多い順) → 更新の新しさ → ID
 * 重要度は、並びにだけ使う(一致条件は緩和しない)。非表示のメモは、ここに届く前に除かれている。
 */
export function rankMatched(matched: readonly Matched[], max: number = RULES.maxCandidates): Matched[] {
  const key = (m: Matched) => [TIER_RANK[m.tier], m.days ?? Number.MAX_SAFE_INTEGER, m.important ? 0 : 1, -m.kinds, -m.updatedAt];
  return [...matched]
    .sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
      return a.memoId < b.memoId ? -1 : a.memoId > b.memoId ? 1 : 0;
    })
    .slice(0, Math.max(0, max));
}

/** 緊急度と重要度を、色に頼らず文字で伝えるためのラベル(吹き出しとパネルで共有) */
export function labelsFor(m: Pick<Matched, "tier" | "days" | "important">): string[] {
  const out: string[] = [];
  const t = tierLabel(m.tier, m.days);
  if (t) out.push(t);
  if (m.important) out.push("重要");
  return out;
}
