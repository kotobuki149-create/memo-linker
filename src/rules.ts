/**
 * 日付に関係しない、表示まわりの数値。
 * 日付・期限に関する数値(段階・一致数・日数)は、schedule.ts にある。
 */
export const RULES = {
  /** 自動的な再表示の抑制の長さ(ミリ秒) */
  suppressMs: 60 * 60 * 1000,
  /** 表示候補の最大件数 */
  maxCandidates: 3,
} as const;
