/**
 * マーカーの色の決め方(純粋関数)。
 *  - メモに色が保存されている(手動で選んだ色。既存メモの色を含む)なら、いつもその色を使う(勝手に変えない)
 *  - 色が未設定のメモ: 「自動配色」なら、予定の緊急度(通常 / 期限が近い / 当日)に応じた色。「手動配色」なら、既定の色
 * 色だけで緊急度・重要度を伝えないよう、文字のラベルは別に出す(candidates.ts の labelsFor)。
 */
import type { Tier } from "./schedule";

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export type ColorMode = "auto" | "manual";
/** ページ上のタグのマーカーの表示: 通常 / 控えめ(下線だけ) / 非表示(バッジとパネルで確認する) */
export type MarkerStyle = "normal" | "subtle" | "off";

export interface TierColors {
  normal: string;
  soon: string;
  today: string;
}
/** 自動配色の初期色(通常=従来の黄)。マーカーの文字色 #1a1a1a に対して、どれもコントラスト比が7以上 */
export const DEFAULT_TIER_COLORS: TierColors = { normal: "#fff176", soon: "#ffb74d", today: "#ff8a80" };

/** マーカーの文字色(content.css と同じ) */
export const MARKER_TEXT_COLOR = "#1a1a1a";
/** 文字が読める最低のコントラスト比(WCAG AA の本文の基準) */
export const MIN_CONTRAST = 4.5;

const isHex = (c: unknown): c is string => typeof c === "string" && HEX_COLOR.test(c);

export function sanitizeTierColors(raw: unknown): TierColors {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof TierColors, unknown>>;
  return {
    normal: isHex(r.normal) ? r.normal : DEFAULT_TIER_COLORS.normal,
    soon: isHex(r.soon) ? r.soon : DEFAULT_TIER_COLORS.soon,
    today: isHex(r.today) ? r.today : DEFAULT_TIER_COLORS.today,
  };
}

/** マーカー(や一覧の点)の色。tier は、そのメモの予定の段階(予定なしなら通常) */
export function markerColor(memo: { color?: string } | undefined, tier: Tier | undefined, mode: ColorMode, tierColors: TierColors, fallback: string): string {
  if (isHex(memo?.color)) return memo.color; // 手動の色(既存メモの色を含む)は、いつも尊重する
  if (mode === "auto") return tierColors[tier ?? "normal"];
  return fallback;
}

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** 2色のコントラスト比(1〜21)。色が不正なら 0 */
export function contrastRatio(a: string, b: string): number {
  if (!isHex(a) || !isHex(b)) return 0;
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
