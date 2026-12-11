import { loadMemos, STORAGE_KEY, PANEL_KEY } from "./storage";
import { todayKey } from "./dates";

const PAGE = () => chrome.runtime.getURL("memos.html");

/** ツールバーのバッジに「今日(PCの日付)が日付タグのメモ」の件数を出す */
async function updateBadge() {
  try {
    const key = todayKey();
    const n = (await loadMemos()).filter((m) => m.dates?.includes(key)).length;
    await chrome.action.setBadgeText({ text: n ? String(n) : "" });
    await chrome.action.setBadgeBackgroundColor({ color: "#2f6fed" });
    await chrome.action.setTitle({ title: n ? `今日のメモ ${n}件(クリックでメモを開く)` : "メモを開く" });
  } catch (e) {
    console.error("[Memo Linker] badge", e);
  }
}

chrome.alarms.create("badge", { periodInMinutes: 30 }); // 日付が変わったらバッジを更新するため
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "badge") void updateBadge();
});
chrome.runtime.onInstalled.addListener(() => void updateBadge());
chrome.runtime.onStartup.addListener(() => void updateBadge());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[STORAGE_KEY]) void updateBadge();
});
void updateBadge();

/** ページ上のハイライトのクリック: メモを、ページの横のサイドパネルに出す。出せなければ、新しいタブで開く */
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== "open-memo" || typeof msg.id !== "string") return;
  const id: string = msg.id;
  const openInTab = () => void chrome.tabs.create({ url: PAGE() + "#" + encodeURIComponent(id) });
  const windowId = sender.tab?.windowId;
  if (windowId === undefined) return openInTab();
  try {
    // サイドパネルは、ユーザー操作の直後でないと開けない。await などをはさまず、いちばん先に呼ぶ
    chrome.sidePanel.open({ windowId }).catch(openInTab);
  } catch {
    openInTab();
  }
  void chrome.storage.session.set({ [PANEL_KEY]: { id, n: Date.now() } }); // パネルは、読み込み時と、この値が変わったときに表示を切り替える
});

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: PAGE() });
});
