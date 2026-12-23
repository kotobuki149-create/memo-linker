export interface Memo {
  id: string;
  title: string;
  body: string;
  tags: string[];
  updatedAt: number;
  /** マーカーの色(#rrggbb)。未設定ならデフォルト色 */
  color?: string;
  /**
   * 日付。"MM-DD" は毎年くり返す日付(これまでの日付タグ)、"YYYY-MM-DD" は単発の日付(これまでの予定の日付を含む)。
   * 新しく設定できるのは1つだけ(複数の日付を持つ古いメモは、そのまま読める)。判定は schedule.ts
   */
  dates?: string[];
  /** 完了した「発生日」("YYYY-MM-DD")。単発の日付ならその日付、毎年の日付ならその年の発生日 */
  doneDates?: string[];
  /** 【旧】紐付けた予定のID。予定は日付に統合した(移行ずみ)。判定には使わない。データは消さずに残す */
  eventId?: string;
  /** 重要度。未設定なら通常。表示の優先順位にだけ使う */
  importance?: "important";
}

/** 【旧】MemoLinker の中で管理していた予定。日付に統合した。移行と、古い書き出しファイルの読み込みにだけ使う */
export interface CalendarEvent {
  id: string;
  title: string;
  /** "YYYY-MM-DD" */
  date: string;
  done?: boolean;
}
