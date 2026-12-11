import { STORAGE_KEY, DEFAULT_COLOR, HEX_COLOR, loadMemos } from "./storage";
import { buildTagEntries, buildDateIndex, TagEntry, DateIndex } from "./match";
import { applyHighlights, clearHighlights, HL_CLASS, CHOOSER_ID } from "./highlight";
import { todayKey } from "./dates";
import type { Memo } from "./types";

const DEBUG = false; // true にすると左下に動作状況を表示する

let entries: TagEntry[] = [];
let dateIndex: DateIndex = new Map();
let memoById = new Map<string, Memo>();
const pending = new Set<Node>();
let timer: number | undefined;

/** 該当メモが複数ある場合は、最後に更新したメモの色を使う(同時刻なら先に並んだ方) */
const colorOf = (ids: string[]): string => {
  let latest: Memo | undefined;
  for (const id of ids) {
    const m = memoById.get(id);
    if (m && (!latest || m.updatedAt > latest.updatedAt)) latest = m;
  }
  const c = latest?.color;
  return c && HEX_COLOR.test(c) ? c : DEFAULT_COLOR;
};

// ---------- ハイライトの適用と監視 ----------
const observer = new MutationObserver((records) => {
  for (const r of records) {
    if (r.type === "characterData") pending.add(r.target);
    else
      r.addedNodes.forEach((n) => {
        if (n.nodeType === Node.ELEMENT_NODE || n.nodeType === Node.TEXT_NODE) pending.add(n);
      });
  }
  if (pending.size && timer === undefined) timer = window.setTimeout(flush, 300);
});

function observe() {
  if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}

function apply(roots: Node[]) {
  observer.disconnect(); // 自分の変更に反応して無限ループしないようにする
  try {
    for (const r of roots) if (r.isConnected) applyHighlights(r, entries, colorOf, dateIndex);
  } finally {
    observe();
  }
}

function flush() {
  timer = undefined;
  const roots = [...pending];
  pending.clear();
  apply(roots);
}

function badge(text: string) {
  if (!DEBUG || window !== window.top) return;
  let b = document.getElementById("memo-linker-debug");
  if (!b) {
    b = document.createElement("div");
    b.id = "memo-linker-debug";
    b.style.cssText =
      "position:fixed;left:8px;bottom:8px;z-index:2147483647;background:#222;color:#fff;font:12px sans-serif;padding:4px 8px;border-radius:4px;opacity:.85;pointer-events:none";
    document.documentElement.append(b);
  }
  b.textContent = text;
}

/** 「今日」の強調を最後に適用した日付(MM-DD)。日付をまたいだかの判定に使う */
let appliedDay = todayKey();

async function refresh() {
  appliedDay = todayKey();
  try {
    const memos = await loadMemos();
    memoById = new Map(memos.map((m) => [m.id, m]));
    entries = buildTagEntries(memos);
    dateIndex = buildDateIndex(memos);
    observer.disconnect();
    clearHighlights();
    apply([document.body]);
    const n = document.querySelectorAll("." + HL_CLASS).length;
    badge(`Memo Linker: メモ${memos.length}件 / タグ${entries.length}種 / 日付${dateIndex.size}種 / ハイライト${n}箇所`);
  } catch (e) {
    console.error("[Memo Linker]", e);
    badge("Memo Linker エラー: " + String(e));
  }
}

function openMemo(id: string) {
  try {
    chrome.runtime.sendMessage({ type: "open-memo", id }).catch(() => {});
  } catch {
    /* 拡張機能が更新された直後などは失敗する。ページの再読み込みで復旧 */
  }
}

// ---------- 吹き出し(ホバー)とメニュー(クリック・右クリック) ----------
const CARD_CSS = `
  :host { all: initial; }
  .card { position: fixed; z-index: 2147483647; box-sizing: border-box; background: #fff; color: #222;
    border: 1px solid #d6d6d6; border-radius: 8px; box-shadow: 0 4px 14px rgba(0,0,0,.18);
    font: 13px/1.4 system-ui, "Yu Gothic UI", Meiryo, sans-serif; width: 270px; max-height: 300px; overflow: auto; }
  .tip { pointer-events: none; }
  .head { padding: 6px 10px; font-size: 11px; color: #777; border-bottom: 1px solid #eee; }
  .row { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 7px 10px; }
  button.row { border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }
  button.row:hover { background: #f3f3f3; }
  .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0,0,0,.15); }
  .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`;

function layer(id: string) {
  const host = document.createElement("div");
  host.id = id;
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CARD_CSS;
  root.append(style);
  return { host, root };
}

function rowFor(id: string, tag: "div" | "button"): HTMLElement {
  const r = document.createElement(tag);
  r.className = "row";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = colorOf([id]);
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = memoById.get(id)?.title || "(無題)";
  r.append(dot, t);
  return r;
}

let menu: HTMLElement | null = null;
function closeMenu() {
  menu?.remove();
  menu = null;
}

function showMenu(x: number, y: number, ids: string[], heading: string) {
  closeMenu();
  hideTip();
  const { host, root } = layer(CHOOSER_ID);
  const card = document.createElement("div");
  card.className = "card";
  const h = Math.min(ids.length * 32 + 34, 300);
  card.style.left = Math.max(4, Math.min(x, innerWidth - 280)) + "px";
  card.style.top = Math.max(4, Math.min(y + 6, innerHeight - h - 4)) + "px";
  const head = document.createElement("div");
  head.className = "head";
  head.textContent = heading;
  card.append(head);
  for (const id of ids) {
    const b = rowFor(id, "button");
    b.onclick = () => {
      openMemo(id);
      closeMenu();
    };
    card.append(b);
  }
  root.append(card);
  document.documentElement.append(host);
  menu = host;
}

let tip: HTMLElement | null = null;
let tipFor: HTMLElement | null = null;
let tipTimer: number | undefined;

function hideTip() {
  window.clearTimeout(tipTimer);
  tip?.remove();
  tip = null;
  tipFor = null;
}

function showTip(hl: HTMLElement) {
  if (menu || !hl.isConnected) return;
  const ids = memoIdsOf(hl);
  if (!ids.length) return;
  const { host, root } = layer("memo-linker-tip");
  const card = document.createElement("div");
  card.className = "card tip";
  ids.forEach((id) => card.append(rowFor(id, "div")));
  const rect = hl.getBoundingClientRect();
  const h = Math.min(ids.length * 32 + 4, 300);
  card.style.left = Math.max(4, Math.min(rect.left, innerWidth - 280)) + "px";
  if (rect.bottom + h + 10 > innerHeight && rect.top > h + 10) card.style.bottom = innerHeight - rect.top + 6 + "px";
  else card.style.top = rect.bottom + 6 + "px";
  root.append(card);
  document.documentElement.append(host);
  tip = host;
}

// ---------- イベント ----------
const hlFrom = (e: Event) => (e.target as Element | null)?.closest?.("." + HL_CLASS) as HTMLElement | null;
/** リンクやボタンの中のハイライトか(元の動作を優先する対象) */
const INTERACTIVE = 'a[href], button, summary, [role="button"], [role="link"]';
const inInteractive = (hl: HTMLElement) => hl.closest(INTERACTIVE) !== null;
const memoIdsOf = (hl: HTMLElement) => (hl.dataset.memoIds ?? "").split(",").filter((id) => memoById.has(id));

function activate(e: MouseEvent, hl: HTMLElement) {
  e.preventDefault();
  e.stopPropagation();
  hideTip();
  const ids = memoIdsOf(hl);
  if (ids.length === 1) {
    closeMenu();
    openMemo(ids[0]);
  } else if (ids.length > 1) {
    showMenu(e.clientX, e.clientY, ids, "開くメモを選択");
  }
}

document.addEventListener(
  "click",
  (e) => {
    if (e.target === menu) return;
    const hl = hlFrom(e);
    if (!hl) {
      closeMenu();
      return;
    }
    // リンク・ボタンの中は通常のクリックで元の動作に任せ、Ctrl(Mac は ⌘)+クリックでメモを開く
    if (inInteractive(hl) && !(e.ctrlKey || e.metaKey)) {
      closeMenu();
      return;
    }
    activate(e, hl);
  },
  true,
);
document.addEventListener(
  "auxclick", // 中クリック
  (e) => {
    const hl = e.button === 1 ? hlFrom(e) : null;
    if (hl && !inInteractive(hl)) activate(e, hl); // リンク内の中クリックはブラウザ標準(新しいタブでリンクを開く)
  },
  true,
);
document.addEventListener(
  "contextmenu", // 右クリック: 該当メモの一覧メニューを出す
  (e) => {
    if (e.target === menu) return;
    // 文字を選択しているときはブラウザ標準のメニュー(コピーなど)を優先する
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      closeMenu();
      return;
    }
    const hl = hlFrom(e);
    const ids = hl ? memoIdsOf(hl) : [];
    if (!hl || !ids.length) {
      closeMenu();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    hideTip();
    showMenu(e.clientX, e.clientY, ids, "メモを開く");
  },
  true,
);
document.addEventListener(
  "mouseover",
  (e) => {
    const hl = hlFrom(e);
    if (!hl || hl === tipFor) return;
    hideTip();
    tipFor = hl;
    tipTimer = window.setTimeout(() => showTip(hl), 120);
  },
  true,
);
document.addEventListener(
  "mouseout",
  (e) => {
    const hl = hlFrom(e);
    if (!hl) return;
    const to = (e as MouseEvent).relatedTarget as Node | null;
    if (to && hl.contains(to)) return;
    hideTip();
  },
  true,
);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeMenu();
    hideTip();
  }
});
window.addEventListener(
  "scroll",
  () => {
    closeMenu();
    hideTip();
  },
  { capture: true, passive: true },
);

// タブが表示状態に戻ったとき、日付が変わっていれば「今日」の強調を付け直す(スリープ復帰などにも対応)
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && todayKey() !== appliedDay) void refresh();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[STORAGE_KEY]) void refresh();
});

void refresh();
