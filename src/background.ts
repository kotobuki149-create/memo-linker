import { PANEL_KEY, TAB_RESULTS_KEY, ensureMigrated } from "./storage";
import type { Matched } from "./candidates";

const PAGE = () => chrome.runtime.getURL("memos.html");

// ---------- 保存形式の移行(日付と予定の統合) ----------
// 拡張機能を更新したあと・ブラウザの起動時に、まだなら一度だけ行う。管理画面・ページからも、同じ確認(冪等)を行う
const migrate = () => void ensureMigrated().catch((e) => console.error("[Memo Linker] migrate", e));
chrome.runtime.onInstalled?.addListener(migrate);
chrome.runtime.onStartup?.addListener(migrate);
migrate();

// ---------- タブごとの関連メモ(バッジとサイドパネルの一覧) ----------
/** ページ(content.ts)から届いた結果を、安全な形に整える(上位3件まで) */
function sanitizeMatched(raw: unknown): Matched[] {
  if (!Array.isArray(raw)) return [];
  const out: Matched[] = [];
  for (const r of raw as Partial<Matched>[]) {
    if (!r || typeof r.memoId !== "string" || !r.memoId) continue;
    if (r.tier !== "today" && r.tier !== "soon" && r.tier !== "normal") continue;
    out.push({
      memoId: r.memoId,
      tier: r.tier,
      days: typeof r.days === "number" ? r.days : null,
      important: r.important === true,
      kinds: typeof r.kinds === "number" ? r.kinds : 0,
      updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
    });
  }
  return out.slice(0, 3);
}

/** 書き込みが重ならないよう、順番に行う */
let chain: Promise<unknown> = Promise.resolve();
const queue = (fn: () => Promise<unknown>) => {
  chain = chain.then(fn).catch((e) => console.error("[Memo Linker]", e));
};

/**
 * そのタブの結果を保存し、バッジに件数を出す。バッジに件数が出ただけでは、自動の再表示抑制は始まらない
 * (抑制の起点は、サイドパネルでメモが実際に表示された時点)。
 */
function setTabResult(tabId: number, list: Matched[]) {
  queue(async () => {
    const r = await chrome.storage.session.get(TAB_RESULTS_KEY);
    const all: Record<string, Matched[]> = { ...(r[TAB_RESULTS_KEY] as Record<string, Matched[]> | undefined) };
    if (list.length) all[String(tabId)] = list;
    else delete all[String(tabId)];
    await chrome.storage.session.set({ [TAB_RESULTS_KEY]: all });
    await chrome.action.setBadgeText({ tabId, text: list.length ? String(list.length) : "" });
  });
}

void chrome.action.setBadgeBackgroundColor({ color: "#2f6fed" }).catch(() => {});
// ページを読み込み直す・閉じたら、そのタブの結果を消す(新しいページのコンテンツスクリプトが、改めて知らせる)
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "loading") setTabResult(tabId, []);
  // 再読み込みされないページ内遷移では、コンテンツスクリプトが残るので、送り直してもらう
  if (info.status === "complete") chrome.tabs.sendMessage?.(tabId, { type: "resend" })?.catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => setTabResult(tabId, []));

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg) return;
  // ページ上の関連メモ(優先順位の上位)
  if (msg.type === "page-result") {
    if (sender.tab?.id !== undefined) setTabResult(sender.tab.id, sanitizeMatched(msg.matched));
    return;
  }
  // ページ上のハイライトのクリック: メモを、ページの横のサイドパネルに出す。出せなければ、新しいタブで開く
  if (msg.type !== "open-memo" || typeof msg.id !== "string") return;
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

/** ツールバーのアイコン: サイドパネルを開く(自動では開かない)。開けなければ、メモ管理画面を新しいタブで開く */
chrome.action.onClicked.addListener((tab) => {
  const openManager = () => void chrome.tabs.create({ url: PAGE() });
  if (tab.windowId === undefined) return openManager();
  try {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(openManager);
  } catch {
    openManager();
  }
  void chrome.storage.session.set({ [PANEL_KEY]: { id: "", n: Date.now() } }); // id が空 = 一覧(このページに関連するメモ)を出す
});
