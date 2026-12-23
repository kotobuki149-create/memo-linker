import { STORAGE_KEY, HIDDEN_KEY, SUPPRESS_KEY, SETTINGS_KEY, DEFAULT_COLOR, loadMemos, loadHidden, loadSuppressions, loadSettings, sanitizeSettings, ensureMigrated, type Settings } from "./storage";
import { markerColor } from "./colors";
import { pageDateKeys, scheduleOf, type Tier } from "./schedule";
import { snippet } from "./text";
import { buildDateIndex, DateIndex } from "./match";
import type { MemoTags } from "./density";
import { labelsFor, selectTargets, type Matched } from "./candidates";
import { applyHighlights, clearHighlights, hasCandidate, HL_CLASS, CHOOSER_ID } from "./highlight";
import { todayKey } from "./dates";
import type { Memo } from "./types";

const DEBUG = false; // true にすると左下に動作状況を表示する

/** ページ上の判定対象のメモ(異なる有効なタグが3種類以上のもの)。メモごとに独立して判定する */
let memoTags: MemoTags[] = [];
/** いまページ上でマーカーを付けている(優先順位の上位の)メモ。パネルやバッジも、この結果を使う */
let shown: Matched[] = [];
/** このページ(このタブの、いまの読み込み)で、すでに表示したメモ。自動抑制が始まっても、読んでいる最中のマーカーを消さない。再読み込みや別のページでは空に戻る */
const shownHere = new Set<string>();
/** 最後にバックグラウンドへ知らせた内容(同じ結果を、何度も送らないため) */
let lastSent = "";

/** ページ上の関連メモ(優先順位の上位)を、バックグラウンドに知らせる。タブごとのバッジとパネルの一覧は、この結果を使う */
function notify() {
  const payload = JSON.stringify(shown);
  if (payload === lastSent) return;
  lastSent = payload;
  try {
    chrome.runtime.sendMessage({ type: "page-result", matched: shown }).catch(() => {});
  } catch {
    /* 拡張機能が更新された直後などは失敗する。ページの再読み込みで復旧 */
  }
}
let dateIndex: DateIndex = new Map();
let memoById = new Map<string, Memo>();
const pending = new Set<Node>();
let timer: number | undefined;

/** 設定(配色・マーカーの表示)。保存されていなければ初期値 */
let settings: Settings = sanitizeSettings(undefined);
/** メモごとの、予定の段階(自動配色に使う。予定がなければ通常) */
let tierById = new Map<string, Tier>();

/**
 * 該当メモが複数ある場合は、最後に更新したメモの色を使う(同時刻なら先に並んだ方)。
 * 色が保存されているメモはその色、未設定のメモは、設定に応じて、予定の緊急度の色(自動配色)か既定の色(手動配色)。
 */
const colorOf = (ids: string[]): string => {
  let latest: Memo | undefined;
  for (const id of ids) {
    const m = memoById.get(id);
    if (m && (!latest || m.updatedAt > latest.updatedAt)) latest = m;
  }
  return markerColor(latest, latest ? tierById.get(latest.id) : undefined, settings.colorMode, settings.tierColors, settings.palette[0] ?? DEFAULT_COLOR);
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

/** 最後に、ページ全体の評価をした時刻(performance.now の値) */
let lastRender = -Infinity;
/** 動的なページで、全体の評価を続けて行わないための最小の間隔(ミリ秒) */
const RENDER_GAP = 1000;

/** ページ全体の評価をやり直す。メモ単位の表示条件と密度は、ページ全体を見ないと決まらないため、追加分だけでは足りない */
function render() {
  observer.disconnect(); // 自分の変更に反応して無限ループしないようにする
  try {
    clearHighlights();
    document.documentElement.dataset.memoLinkerMarker = settings.markerStyle; // content.css が、控えめ(下線だけ)の見た目に使う
    shown = applyHighlights(memoTags, colorOf, dateIndex, settings.markerStyle !== "off"); // 非表示でも、関連メモの判定(バッジ・パネル)は同じ
    notify();
  } finally {
    lastRender = performance.now();
    observe();
  }
}

function flush() {
  const wait = RENDER_GAP - (performance.now() - lastRender);
  if (wait > 0) {
    timer = window.setTimeout(flush, wait); // 追加された分は、そのままためておく
    return;
  }
  timer = undefined;
  const roots = [...pending].filter((r) => r.isConnected);
  pending.clear();
  // 追加された文章にタグや日付の候補がなければ、何も変わらないので、やり直さない
  if (roots.some((r) => hasCandidate(r, memoTags, dateIndex))) render();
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
    await ensureMigrated(); // 旧い形式のままなら、日付の統合を済ませてから読む(何度呼んでも同じ結果)
    const [memos, hiddenIds, suppressed, st] = await Promise.all([loadMemos(), loadHidden(), loadSuppressions(), loadSettings()]);
    settings = st;
    const hidden = new Set(hiddenIds);
    const now = new Date();
    // 抑制は、表示した時点から始まる。いまこのページに表示しているメモは、抑制が始まっても、このページでは残す
    for (const m of shown) if ((suppressed[m.memoId] ?? 0) > now.getTime()) shownHere.add(m.memoId);
    memoById = new Map(memos.map((m) => [m.id, m]));
    tierById = new Map(memos.map((m) => [m.id, scheduleOf(m, now).tier]));
    memoTags = selectTargets(memos, { hidden, now, suppressed: new Map(Object.entries(suppressed)), keep: shownHere }); // 予定の段階・非表示・自動抑制は、ここで一度だけ反映する
    dateIndex = buildDateIndex(memos.filter((m) => !hidden.has(m.id)), (m) => pageDateKeys(m, now)); // 非表示のメモは、日付のマーカーも出さない。反応させる日付は、schedule.ts が決める
    render();
    const n = document.querySelectorAll("." + HL_CLASS).length;
    badge(`Memo Linker: メモ${memos.length}件 / タグ判定の対象${memoTags.length}件 / 日付${dateIndex.size}種 / ハイライト${n}箇所`);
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
  .tip { pointer-events: none; width: 340px; }
  .head { padding: 6px 10px; font-size: 11px; color: #777; border-bottom: 1px solid #eee; }
  .row { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 7px 10px; }
  button.row { border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }
  button.row:hover { background: #f3f3f3; }
  .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0,0,0,.15); }
  .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row.has-body { align-items: flex-start; }
  .row.has-body .dot { margin-top: 4px; }
  .col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .labels { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
  .lbl { font-size: 11px; padding: 0 6px; color: #444; border: 1px solid #bbb; border-radius: 999px; }
  .b { font-size: 12px; line-height: 1.4; color: #666; overflow: hidden; word-break: break-all;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }`;

function layer(id: string) {
  const host = document.createElement("div");
  host.id = id;
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CARD_CSS;
  root.append(style);
  return { host, root };
}

/** メモの緊急度と重要度の、文字のラベル(いまページに表示しているメモだけ) */
const labelsOf = (id: string): string[] => {
  const m = shown.find((x) => x.memoId === id);
  return m ? labelsFor(m) : [];
};

function rowFor(id: string, tag: "div" | "button", withBody = false): HTMLElement {
  const r = document.createElement(tag);
  r.className = "row";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = colorOf([id]);
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = memoById.get(id)?.title || "(無題)";
  const snip = withBody ? snippet(memoById.get(id)?.body ?? "") : "";
  const labels = withBody ? labelsOf(id) : [];
  if (snip || labels.length) {
    const b = document.createElement("span");
    b.className = "b";
    b.textContent = snip;
    const col = document.createElement("span");
    col.className = "col";
    col.append(t);
    if (labels.length) {
      const l = document.createElement("span");
      l.className = "labels"; // 色だけで伝えないよう、緊急度と重要度を文字でも示す
      for (const text of labels) {
        const c = document.createElement("span");
        c.className = "lbl";
        c.textContent = text;
        l.append(c);
      }
      col.append(l);
    }
    if (snip) col.append(b);
    r.classList.add("has-body");
    r.append(dot, col);
  } else {
    r.append(dot, t);
  }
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
  ids.forEach((id) => card.append(rowFor(id, "div", true)));
  const rect = hl.getBoundingClientRect();
  const h = Math.min(ids.length * 56 + 4, 300);
  card.style.left = Math.max(4, Math.min(rect.left, innerWidth - 350)) + "px";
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
  if (area === "local" && (changes[STORAGE_KEY] || changes[HIDDEN_KEY] || changes[SUPPRESS_KEY] || changes[SETTINGS_KEY])) void refresh();
});

void refresh();
