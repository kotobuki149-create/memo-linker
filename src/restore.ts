import { migrateData } from "./migrate";
import { sanitizeEvents } from "./storage";
import type { Memo } from "./types";

/** 移行前の控えを、いまのメモに足す(上書きも削除もしない)。消えたメモは戻し、内容が違うメモは写しとして加える。何度実行しても増えない */
export function restoreFromBackup(current: Memo[], backup: unknown): { memos: Memo[]; added: number } {
  const b = (backup ?? {}) as { memos?: unknown; events?: unknown };
  const valid = (Array.isArray(b.memos) ? (b.memos as Memo[]) : []).filter((m) => m && typeof m.id === "string" && typeof m.title === "string" && typeof m.body === "string" && Array.isArray(m.tags));
  const old = migrateData({ memos: valid, events: sanitizeEvents(b.events) }).memos;
  const byId = new Map(current.map((m) => [m.id, m]));
  const out = [...current];
  for (const m of old) {
    const now = byId.get(m.id);
    if (!now) out.push(m);
    else if (now.title !== m.title || now.body !== m.body || JSON.stringify(now.tags) !== JSON.stringify(m.tags)) {
      const id = `backup-${m.id}`;
      if (!byId.has(id)) out.push({ ...m, id, title: m.title + "(移行前の写し)" });
    }
  }
  return { memos: out, added: out.length - current.length };
}
