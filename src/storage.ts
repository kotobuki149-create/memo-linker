import type { CalendarEvent, Memo } from "./types";
import { ColorMode, HEX_COLOR, MarkerStyle, TierColors, sanitizeTierColors } from "./colors";
import { DATA_VERSION, migrateData } from "./migrate";

export { HEX_COLOR };
import { TAG_GROUPS_KEY, TagGroup, defaultGroups, sanitizeGroups } from "./tagGroups";

export const STORAGE_KEY = "memos";
export const SETTINGS_KEY = "settings";
/** 予定(MemoLinker の中で管理する) */
export const EVENTS_KEY = "events";
/** ユーザーが非表示にしたメモのID。再表示するまで有効(自動の再表示抑制とは、別のキーで管理する) */
export const HIDDEN_KEY = "hiddenMemos";
/** 保存形式のバージョン(日付の統合の移行を済ませたか) */
export const DATA_VERSION_KEY = "dataVersion";
/** 移行の直前の、メモと予定の写し(失わないための控え。消さない) */
export const BACKUP_KEY = "backup_v1";
/** 自動の再表示抑制: メモID → 終了時刻(ms)。非表示とは別のキー・別の仕組み。ブラウザを再起動しても保つ */
export const SUPPRESS_KEY = "suppressions";
/** タブごとの、ページ上の関連メモ(優先順位の上位)。storage.session に置く(ブラウザを閉じると消える) */
export const TAB_RESULTS_KEY = "tabResults";
/** サイドパネルに出すメモ。ページ上のハイライトをクリックしたときに、背景スクリプトが書き込む(ブラウザを閉じると消える) */
export const PANEL_KEY = "panelMemo";
/** デフォルトのマーカー色: 黄・ピンク・黄緑 */
export const DEFAULT_PALETTE = ["#fff176", "#ffb3d1", "#c6ef6b"];
export const DEFAULT_COLOR = DEFAULT_PALETTE[0];

export async function loadMemos(): Promise<Memo[]> {
  const r = await chrome.storage.local.get(STORAGE_KEY);
  return (r[STORAGE_KEY] as Memo[] | undefined) ?? [];
}

export async function saveMemos(memos: Memo[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: memos });
}

/** 設定。保存されていない項目は、初期値になる */
export interface Settings {
  /** 手動で選べる色のパレット */
  palette: string[];
  /** 自動配色(色が未設定のメモを、予定の緊急度で塗り分ける)か、手動配色(既定の色)か */
  colorMode: ColorMode;
  /** 自動配色の、段階ごとの色 */
  tierColors: TierColors;
  /** ページ上のタグのマーカーの表示 */
  markerStyle: MarkerStyle;
}

/** 保存データは信用せず、読むときに整える */
export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const p = r.palette;
  const palette = Array.isArray(p) && p.length > 0 && p.every((c) => typeof c === "string" && HEX_COLOR.test(c)) ? (p as string[]) : [...DEFAULT_PALETTE];
  return {
    palette,
    colorMode: r.colorMode === "manual" ? "manual" : "auto",
    tierColors: sanitizeTierColors(r.tierColors),
    markerStyle: r.markerStyle === "subtle" || r.markerStyle === "off" ? r.markerStyle : "normal",
  };
}

export async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  return sanitizeSettings(r[SETTINGS_KEY]);
}

/** 変えた項目だけを、いまの設定に統合して保存する(ほかの項目を消さない) */
export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  const cur = r[SETTINGS_KEY] && typeof r[SETTINGS_KEY] === "object" ? (r[SETTINGS_KEY] as Record<string, unknown>) : {};
  await chrome.storage.local.set({ [SETTINGS_KEY]: { ...cur, ...patch } });
}

export const loadPalette = async (): Promise<string[]> => (await loadSettings()).palette;
export const savePalette = (palette: string[]): Promise<void> => saveSettings({ palette });

/** タグ候補。まだ保存されていなければ初期タグ。ユーザーが全部消した場合は空のまま */
export async function loadTagGroups(): Promise<TagGroup[]> {
  const r = await chrome.storage.local.get(TAG_GROUPS_KEY);
  const raw = r[TAG_GROUPS_KEY];
  return raw === undefined ? defaultGroups() : sanitizeGroups(raw);
}

export async function saveTagGroups(groups: TagGroup[]): Promise<void> {
  await chrome.storage.local.set({ [TAG_GROUPS_KEY]: groups });
}

/** 文字列のID配列を、安全な形に整える(不正な項目と重複を捨てる) */
export function sanitizeIds(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string" && x !== ""))] : [];
}

export async function loadHidden(): Promise<string[]> {
  const r = await chrome.storage.local.get(HIDDEN_KEY);
  return sanitizeIds(r[HIDDEN_KEY]);
}

export async function saveHidden(ids: string[]): Promise<void> {
  await chrome.storage.local.set({ [HIDDEN_KEY]: ids });
}

const validDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // 2月30日などを除く
};

/** 予定を、安全な形に整える(不正な項目・日付・重複IDを捨てる)。保存データも、読み込んだファイルも、信用せずに通す */
export function sanitizeEvents(raw: unknown): CalendarEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: CalendarEvent[] = [];
  const seen = new Set<string>();
  for (const e of raw as Partial<CalendarEvent>[]) {
    if (!e || typeof e.id !== "string" || !e.id || seen.has(e.id) || !validDate(e.date)) continue;
    seen.add(e.id);
    out.push({ id: e.id, title: typeof e.title === "string" ? e.title : "", date: e.date, ...(e.done === true ? { done: true } : {}) });
  }
  return out;
}

export async function loadEvents(): Promise<CalendarEvent[]> {
  const r = await chrome.storage.local.get(EVENTS_KEY);
  return sanitizeEvents(r[EVENTS_KEY]);
}

export async function saveEvents(events: CalendarEvent[]): Promise<void> {
  await chrome.storage.local.set({ [EVENTS_KEY]: events });
}

/** 自動抑制を、安全な形に整える(不正な項目と、終了時刻を過ぎたものを捨てる) */
export function sanitizeSuppressions(raw: unknown, now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, until] of Object.entries(raw as Record<string, unknown>)) {
      if (id && typeof until === "number" && Number.isFinite(until) && until > now) out[id] = until;
    }
  }
  return out;
}

export async function loadSuppressions(now = Date.now()): Promise<Record<string, number>> {
  const r = await chrome.storage.local.get(SUPPRESS_KEY);
  return sanitizeSuppressions(r[SUPPRESS_KEY], now);
}

export async function saveSuppressions(map: Record<string, number>): Promise<void> {
  await chrome.storage.local.set({ [SUPPRESS_KEY]: map });
}

/**
 * 日付の統合への移行を、まだなら一度だけ行う(予定を日付に統合し、紐付けのない予定をメモにする)。
 * 移行の直前に、メモと予定の写しを控えとして残す。元の予定(events)・eventId・色などは消さない。
 * 背景・管理画面・ページのどこから呼んでも、同じ結果になる(冪等)。戻り値は、今回、移行を行ったか。
 */
export async function ensureMigrated(now = Date.now()): Promise<boolean> {
  const r = await chrome.storage.local.get([DATA_VERSION_KEY, STORAGE_KEY, EVENTS_KEY, BACKUP_KEY]);
  if (typeof r[DATA_VERSION_KEY] === "number" && r[DATA_VERSION_KEY] >= DATA_VERSION) return false;
  const rawMemos = Array.isArray(r[STORAGE_KEY]) ? (r[STORAGE_KEY] as Memo[]) : [];
  const events = sanitizeEvents(r[EVENTS_KEY]);
  const out: Record<string, unknown> = { [DATA_VERSION_KEY]: DATA_VERSION };
  if (r[BACKUP_KEY] === undefined && (rawMemos.length || events.length)) out[BACKUP_KEY] = { savedAt: now, memos: rawMemos, events: r[EVENTS_KEY] ?? [] };
  const res = migrateData({ memos: rawMemos, events }, now);
  if (res.changed) out[STORAGE_KEY] = res.memos;
  await chrome.storage.local.set(out); // 1回の保存で、すべて書く
  return true;
}
