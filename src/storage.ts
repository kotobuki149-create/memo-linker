import type { Memo } from "./types";
import { TAG_GROUPS_KEY, TagGroup, defaultGroups, sanitizeGroups } from "./tagGroups";

export const STORAGE_KEY = "memos";
export const SETTINGS_KEY = "settings";
/** サイドパネルに出すメモ。ページ上のハイライトをクリックしたときに、背景スクリプトが書き込む(ブラウザを閉じると消える) */
export const PANEL_KEY = "panelMemo";
export const HEX_COLOR = /^#[0-9a-f]{6}$/i;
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

export async function loadPalette(): Promise<string[]> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  const p = (r[SETTINGS_KEY] as { palette?: unknown } | undefined)?.palette;
  if (Array.isArray(p) && p.length > 0 && p.every((c) => typeof c === "string" && HEX_COLOR.test(c))) return p as string[];
  return [...DEFAULT_PALETTE];
}

export async function savePalette(palette: string[]): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: { palette } });
}

/** タグ候補。まだ保存されていなければ初期タグ。ユーザーが全部消した場合は空のまま */
export async function loadTagGroups(): Promise<TagGroup[]> {
  const r = await chrome.storage.local.get(TAG_GROUPS_KEY);
  const raw = r[TAG_GROUPS_KEY];
  return raw === undefined ? defaultGroups() : sanitizeGroups(raw);
}

export async function saveTagGroups(groups: TagGroup[]): Promise<void> {
  await chrome.storage.local.set({ [TAG_GROUPS_KEY]: groups });
}
