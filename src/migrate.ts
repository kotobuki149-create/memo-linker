/**
 * 旧い形式(日付タグと予定が別々)から、日付を統合した形式への移行(純粋関数)。非破壊で、何度実行しても同じ結果になる(冪等)。
 *  - 予定に紐付いたメモ: 予定の年月日を、メモの日付(単発)に加える。予定が完了なら、その日付を完了にする
 *  - どのメモにも紐付いていない予定: 予定が消えないよう、同じタイトル・日付のメモにする(IDは予定のIDから決める)
 *  - 毎年の日付("MM-DD")・色・重要度・タグ・eventId などは、そのまま残す
 */
import type { CalendarEvent, Memo } from "./types";

/** 日付を統合した保存形式のバージョン。1 = 統合前 */
export const DATA_VERSION = 2;

/** 紐付けのない予定をメモにしたときの、メモのID(予定のIDから決まるので、移行を繰り返しても増えない) */
export const memoIdForEvent = (eventId: string): string => `event-${eventId}`;

export function migrateData(input: { memos: Memo[]; events: CalendarEvent[] }, now = Date.now()): { memos: Memo[]; changed: boolean } {
  const byId = new Map(input.events.map((e) => [e.id, e]));
  const linked = new Set<string>();
  let changed = false;
  const memos = input.memos.map((m) => {
    const e = m.eventId ? byId.get(m.eventId) : undefined;
    if (!e) return m;
    linked.add(e.id);
    const dates = m.dates ?? [];
    const doneDates = m.doneDates ?? [];
    const addDate = !dates.includes(e.date);
    const addDone = e.done === true && !doneDates.includes(e.date);
    if (!addDate && !addDone) return m;
    changed = true;
    return { ...m, dates: addDate ? [...dates, e.date] : dates, ...(addDone ? { doneDates: [...doneDates, e.date] } : {}) };
  });
  const existing = new Set(memos.map((m) => m.id));
  for (const e of input.events) {
    const id = memoIdForEvent(e.id);
    if (linked.has(e.id) || existing.has(id)) continue;
    changed = true;
    memos.push({ id, title: e.title || "(予定)", body: "", tags: [], updatedAt: now, dates: [e.date], ...(e.done ? { doneDates: [e.date] } : {}) });
  }
  return { memos, changed };
}
