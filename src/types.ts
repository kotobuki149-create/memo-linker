export interface Memo {
  id: string;
  title: string;
  body: string;
  tags: string[];
  updatedAt: number;
  /** マーカーの色(#rrggbb)。未設定ならデフォルト色 */
  color?: string;
  /** 日付タグ("MM-DD" 形式。年は問わず毎年一致する) */
  dates?: string[];
}
