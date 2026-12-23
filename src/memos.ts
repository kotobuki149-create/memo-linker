import { loadMemos, saveMemos, loadSettings, saveSettings, type Settings, loadTagGroups, saveTagGroups, loadHidden, saveHidden, sanitizeIds, sanitizeEvents, ensureMigrated, loadSuppressions, saveSuppressions, STORAGE_KEY, SETTINGS_KEY, HIDDEN_KEY, SUPPRESS_KEY, TAB_RESULTS_KEY, PANEL_KEY, HEX_COLOR } from "./storage";
import { TAG_GROUPS_KEY, TagGroup, mergeGroups, sanitizeGroups, sameTag } from "./tagGroups";
import { createTagPicker } from "./tagPicker";
import "./info"; // 「!」ボタンの開閉(画面全体のイベントを受ける)
import { todayKey } from "./dates";
import { MIN_TAG_LEN, tagLength } from "./match";
import { RULES } from "./rules";
import { entryLabel, helpText, markDone, memoOccursOn, nextOccurrence, normalizeDates, normalizeDoneDates, scheduleOf, soonLabel, stateText, unmarkDone } from "./schedule";
import { migrateData } from "./migrate";
import { ColorMode, DEFAULT_TIER_COLORS, MARKER_TEXT_COLOR, MIN_CONTRAST, MarkerStyle, TierColors, contrastRatio, markerColor } from "./colors";
import { labelsFor, type Matched } from "./candidates";
import { snippet } from "./text";
import type { Memo } from "./types";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const list = el("list");
const titleI = el<HTMLInputElement>("title");
const tagsI = el<HTMLInputElement>("tags");
const tagsErrorEl = el("tags-error");
const bodyI = el<HTMLTextAreaElement>("body");
const statusEl = el("status");
const delBtn = el<HTMLButtonElement>("delete");
const hideBtn = el<HTMLButtonElement>("hide");
const suppressNote = el("suppress-note");
const suppressText = el("suppress-text");
const plItems = el("pl-items");
const plEmpty = el("pl-empty");
const hiddenNote = el("hidden-note");
const impNormal = el<HTMLButtonElement>("imp-normal");
const impImportant = el<HTMLButtonElement>("imp-important");
const importI = el<HTMLInputElement>("import");
const dateYearly = el<HTMLInputElement>("date-yearly");
const dateAddBox = el("date-add");
const swatchesEl = el("swatches");
const colorAutoBtn = el<HTMLButtonElement>("color-auto");
const tabSet = el("tab-set");
const setPane = el("settings");
const setMsg = el("set-msg");
const dateChips = el("date-chips");
const addDateI = el<HTMLInputElement>("add-date");
const editorPane = el("editor");
const calPane = el("calendar");
const tabMemo = el("tab-memo");
const tabCal = el("tab-cal");
const calLabel = el("cal-label");
const calGrid = el("cal-grid");
const dayPanel = el("day-panel");

let memos: Memo[] = [];
let palette: string[] = [];
/** 自動配色(色が未設定のメモを、予定の緊急度で塗り分ける)か、手動配色か。設定タブで切り替える */
let colorMode: ColorMode = "auto";
let tierColors: TierColors = { ...DEFAULT_TIER_COLORS };
let markerStyle: MarkerStyle = "normal";
let tagGroups: TagGroup[] = [];
/** ユーザーが非表示にしたメモのID(自動の再表示抑制とは別の状態。再表示するまで有効) */
let hidden = new Set<string>();
/** 自動の再表示抑制(メモID → 終了時刻)。ユーザーによる非表示(hidden)とは別の状態 */
let suppressions: Record<string, number> = {};
/** サイドパネル: いま開いているタブの、ページ上の関連メモ(優先順位の上位) */
let tabMatched: Matched[] = [];
/** いま開いているメモの重要度(未設定なら通常)。表示の優先順位にだけ使う */
let currentImportance: "important" | undefined;
let currentId: string | null = null;
/** いま開いているメモの、手動で選んだ色。未設定(自動)なら undefined */
let currentColor: string | undefined;
let currentDates: string[] = [];
/** いま開いているメモの、完了した発生日("YYYY-MM-DD")。判定は schedule.ts */
let currentDoneDates: string[] = [];
let mode: "memo" | "cal" | "set" = "memo";
const now = new Date();
let calYear = now.getFullYear();
let calMonth = now.getMonth();
let selectedKey = todayKey();
let selectedYear = now.getFullYear(); // 予定は年つきで扱う(selectedKey は月日だけ)

/** 成功などの短い通知を表示しておく時間(ミリ秒) */
const STATUS_MS = 4000;
let statusTimer: number | undefined;
/** 状態表示。通常は一定時間で消える。失敗などの重要なメッセージは sticky にして、次に操作するまで残す */
const say = (msg: string, sticky = false) => {
  window.clearTimeout(statusTimer);
  statusEl.textContent = msg;
  if (msg && !sticky) statusTimer = window.setTimeout(() => (statusEl.textContent = ""), STATUS_MS);
};
/** 編集を始めたら、前の通知は古いので消す */
const clearStatus = () => say("");
const pad2 = (n: number) => String(n).padStart(2, "0");
const keyOf = (month: number, day: number) => `${pad2(month)}-${pad2(day)}`;
const parseTags = (s: string) => [...new Set(s.split(/[,、\n]/).map((t) => t.trim()).filter(Boolean))];
const shortTags = (tags: string[]) => tags.filter((t) => tagLength(t) < MIN_TAG_LEN);
const shortTagMessage = (tags: string[]) =>
  `${[...new Set(shortTags(tags))].map((t) => `『${t}』`).join("")}は${MIN_TAG_LEN}文字未満のため無効です。${MIN_TAG_LEN}文字以上にするか、削除してください`;

function validateTagsReset() {
  tagsErrorEl.hidden = true;
  tagsErrorEl.textContent = "";
  tagsI.classList.remove("invalid");
  tagsI.removeAttribute("aria-invalid");
}

/** タグ欄の入力を確かめ、2文字未満のタグがあれば右側(または直下)に赤字で出す。問題がなければ消す。戻り値は「保存してよいか」 */
function validateTags(): boolean {
  const tags = [...picker.getSelected(), ...parseTags(tagsI.value)]; // 選んだタグと、入力欄に書いてまだ追加していないタグ
  const bad = shortTags(tags).length > 0;
  tagsErrorEl.hidden = !bad;
  tagsErrorEl.textContent = bad ? shortTagMessage(tags) : "";
  if (bad && tagsFolded) setTagsFolded(false, false); // 警告が見えないまま保存できなくならないよう、折りたたんでいても開く
  tagsI.classList.toggle("invalid", bad);
  tagsI.setAttribute("aria-invalid", String(bad));
  return !bad;
}
/** 入力欄に書いたタグを検査し、問題がなければ選択に加えて入力欄を空にする。戻り値は「保存してよいか」 */
function commitPending(): boolean {
  if (!validateTags()) return false;
  const pending = parseTags(tagsI.value);
  if (pending.length) {
    picker.addSelected(pending);
    tagsI.value = "";
  }
  return true;
}

const picker = createTagPicker(el("tag-picker"), {
  getGroups: () => tagGroups,
  saveGroups: async (next) => {
    try {
      await saveTagGroups(next);
      tagGroups = next;
      return true;
    } catch (e) {
      say("タグ候補の保存に失敗しました: " + String(e), true);
      return false;
    }
  },
  allMemoTags: () => memos.flatMap((m) => m.tags),
  countMemosWithTag: (tag) => memos.filter((m) => m.tags.some((t) => sameTag(t, tag))).length,
  // 名前変更は既存メモにも反映する。メモの更新時刻は変えない(マーカー色の優先順位が変わってしまうため)
  renameInMemos: (oldName, newName) =>
    enqueue(() => persist(memos.map((m) => (m.tags.some((t) => sameTag(t, oldName)) ? { ...m, tags: [...new Set(m.tags.map((t) => (sameTag(t, oldName) ? newName : t)))] } : m)))),
  confirm: (message) => window.confirm(message),
  newId: () => crypto.randomUUID(),
  onEditModeChange: (on) => document.body.classList.toggle("tag-editing", on),
  onSelectionChange: () => {
    scheduleAutosave();
    clearStatus();
    renderTagsFold();
    if (!tagsErrorEl.hidden) validateTags(); // 無効なタグの選択を外したら、警告もすぐ消す
  },
});

// ---------- タグの欄の折りたたみ(∨)と、サイドパネルかどうか ----------
/** サイドパネル(ページの横)として開かれているか。同じ画面・同じスクリプトを、<body class="panel"> で切り替える */
const PANEL = document.body.classList.contains("panel");
const tagsToggle = el<HTMLButtonElement>("tags-toggle");
const tagsBody = el("tags-body");
const tagsSummary = el("tags-summary");
const FOLD_KEY = PANEL ? "memoLinker.tagsFolded.panel" : "memoLinker.tagsFolded.page";
/** 折りたたみの記憶は、広い画面とパネルで別々にする。初めてのときは、広い画面は開き、パネルは折りたたむ */
let tagsFolded = (() => {
  try {
    const v = localStorage.getItem(FOLD_KEY);
    return v === null ? PANEL : v === "1";
  } catch {
    return PANEL;
  }
})();
function renderTagsFold() {
  tagsBody.hidden = tagsFolded;
  tagsSummary.hidden = !tagsFolded;
  tagsToggle.setAttribute("aria-expanded", String(!tagsFolded));
  if (tagsFolded) {
    const t = picker.getSelected();
    tagsSummary.textContent = t.length ? `選択中: ${t.join("、")}` : "選択中のタグはありません";
  }
}
function setTagsFolded(folded: boolean, remember = true) {
  tagsFolded = folded;
  if (remember) {
    try {
      localStorage.setItem(FOLD_KEY, folded ? "1" : "0");
    } catch {
      /* 保存できなくても、折りたたみ自体は動く */
    }
  }
  renderTagsFold();
}
tagsToggle.onclick = () => setTagsFolded(!tagsFolded);
renderTagsFold();

const validColor = (c: unknown): c is string => typeof c === "string" && HEX_COLOR.test(c);
/** 一覧・カレンダーの点の色。色が保存されていればその色、未設定なら、設定(自動配色なら予定の緊急度)に従う */
const dotColor = (m: Memo) => markerColor(m, scheduleOf(m, new Date()).tier, colorMode, tierColors, palette[0]);
/** その日("YYYY-MM-DD")に当たるメモ(単発の日付はその日、毎年の日付は毎年その月日)。判定は schedule.ts */
const memosOnDate = (ymd: string) => memos.filter((m) => memoOccursOn(m, ymd));

function setMode(m: "memo" | "cal" | "set") {
  mode = m;
  editorPane.hidden = m !== "memo";
  calPane.hidden = m !== "cal";
  setPane.hidden = m !== "set";
  tabMemo.classList.toggle("active", m === "memo");
  tabCal.classList.toggle("active", m === "cal");
  tabSet.classList.toggle("active", m === "set");
  if (m === "cal") renderCalendar();
  if (m === "set") renderSettings();
}

function dotFor(m: Memo) {
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = dotColor(m);
  return dot;
}

function renderList() {
  const sorted = [...memos].sort((a, b) => b.updatedAt - a.updatedAt);
  list.replaceChildren(
    ...sorted.map((m) => {
      const li = document.createElement("li");
      if (m.id === currentId) li.className = "active";
      if (hidden.has(m.id)) li.classList.add("hidden-memo");
      const t = document.createElement("span");
      t.className = "t";
      t.textContent = m.title || "(無題)";
      li.append(dotFor(m), t);
      const badges = document.createElement("span");
      badges.className = "badges";
      for (const [on, text] of [[hidden.has(m.id), "非表示"], [isSuppressed(m.id), "抑制中"], [m.importance === "important", "重要"]] as const) {
        if (!on) continue;
        const b = document.createElement("span");
        b.className = "badge"; // 色ではなく文字で示す
        b.textContent = text;
        badges.append(b);
      }
      if (badges.childElementCount) li.append(badges);
      li.onclick = () => {
        setMode("memo");
        select(m.id);
      };
      return li;
    }),
  );
}

function renderSwatches() {
  colorAutoBtn.setAttribute("aria-pressed", String(currentColor === undefined));
  const colors = currentColor && !palette.includes(currentColor) ? [...palette, currentColor] : palette;
  swatchesEl.replaceChildren(
    ...colors.map((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swatch" + (c === currentColor ? " active" : "");
      b.style.background = c;
      b.title = c;
      b.onclick = () => {
        currentColor = c;
        renderSwatches();
        scheduleAutosave();
      };
      return b;
    }),
  );
}

/** 日付の欄。新しく設定できる日付は1つだけ(複数の日付を持つ古いメモは、そのまま全部表示し、それぞれ完了にできる) */
function renderDates() {
  const now = new Date();
  dateAddBox.hidden = currentDates.length > 0;
  dateChips.replaceChildren(
    ...currentDates.map((k) => {
      const occ = nextOccurrence(k, now);
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.append(entryLabel(k));
      const st = stateText(k, currentDoneDates, now); // 当日・あとN日・期限切れ・完了を、色ではなく文字で示す
      if (st) {
        const s = document.createElement("span");
        s.className = "chip-state";
        s.textContent = `(${st})`;
        chip.append(s);
      }
      if (occ) {
        const done = currentDoneDates.includes(occ);
        const d = document.createElement("button");
        d.type = "button";
        d.className = "chip-done";
        d.textContent = done ? "完了を取り消す" : "完了にする";
        d.onclick = () => {
          currentDoneDates = done ? unmarkDone(currentDoneDates, occ) : markDone(currentDoneDates, occ, new Date());
          renderDates();
          scheduleAutosave();
        };
        chip.append(d);
      }
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.title = "この日付を外す";
      x.onclick = () => {
        currentDates = currentDates.filter((d) => d !== k);
        if (occ) currentDoneDates = unmarkDone(currentDoneDates, occ);
        renderDates();
        scheduleAutosave();
      };
      chip.append(x);
      return chip;
    }),
  );
}

/** 非表示の状態に合わせて、ボタンと案内を整える */
function renderHide() {
  const on = currentId !== null && hidden.has(currentId);
  hideBtn.textContent = on ? "再表示する" : "このメモを表示しない";
  hideBtn.disabled = currentId === null;
  hiddenNote.hidden = !on;
}

function select(id: string | null) {
  void autosaveNow(); // 別のメモへ移る前に、編集中の内容を保存する(下書きは、ここで同期的に取り出される)
  const m = memos.find((x) => x.id === id);
  currentId = m ? m.id : null;
  titleI.value = m?.title ?? "";
  picker.setSelected(m?.tags ?? []);
  tagsI.value = "";
  validateTagsReset();
  bodyI.value = m?.body ?? "";
  currentColor = validColor(m?.color) ? m.color : undefined; // 色が保存されていないメモは「自動」
  currentDates = [...(m?.dates ?? [])];
  currentDoneDates = [...(m?.doneDates ?? [])];
  delBtn.disabled = !m;
  currentImportance = m?.importance;
  renderImportance();
  renderSuppress();
  renderHide();
  if (!PANEL) history.replaceState(null, "", m ? "#" + encodeURIComponent(m.id) : location.pathname);
  document.body.classList.toggle("panel-empty", PANEL && !m);
  if (PANEL) renderPanelList();
  renderTagsFold();
  renderList();
  renderSwatches();
  renderDates();
}

/** その日(単発の日付 "YYYY-MM-DD")のメモを作る */
function startNewWithDate(ymd: string) {
  void createBlankMemo([ymd]);
}

// ---------- カレンダー ----------
function renderCalendar() {
  calLabel.textContent = `${calYear}年${calMonth + 1}月`;
  const cells: HTMLElement[] = [];
  for (const w of "日月火水木金土") {
    const d = document.createElement("div");
    d.className = "dow";
    d.textContent = w;
    cells.push(d);
  }
  const startDow = new Date(calYear, calMonth, 1).getDay(); // 日曜始まり
  for (let i = 0; i < startDow; i++) cells.push(document.createElement("div"));
  const days = new Date(calYear, calMonth + 1, 0).getDate();
  const n = new Date();
  for (let d = 1; d <= days; d++) {
    const key = keyOf(calMonth + 1, d);
    const isToday = n.getFullYear() === calYear && n.getMonth() === calMonth && n.getDate() === d;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "day" + (isToday ? " today" : "") + (key === selectedKey && calYear === selectedYear ? " selected" : "");
    const num = document.createElement("span");
    num.textContent = String(d);
    const dots = document.createElement("span");
    dots.className = "dots";
    memosOnDate(`${calYear}-${key}`).slice(0, 4).forEach((m) => dots.append(dotFor(m)));
    b.append(num, dots);
    b.onclick = () => {
      selectedKey = key;
      selectedYear = calYear;
      renderCalendar();
    };
    cells.push(b);
  }
  calGrid.replaceChildren(...cells);
  renderDayPanel();
}

function renderDayPanel() {
  const [mm, dd] = selectedKey.split("-");
  const h = document.createElement("h3");
  h.textContent = `${Number(mm)}月${Number(dd)}日のメモ`;
  const items = memosOnDate(`${selectedYear}-${selectedKey}`);
  let body: HTMLElement;
  if (items.length) {
    body = document.createElement("ul");
    body.replaceChildren(
      ...items.map((m) => {
        const li = document.createElement("li");
        const t = document.createElement("span");
        t.className = "t";
        t.textContent = m.title || "(無題)";
        li.append(dotFor(m), t);
        li.onclick = () => {
          setMode("memo");
          select(m.id);
        };
        return li;
      }),
    );
  } else {
    body = document.createElement("p");
    body.textContent = "この日付のメモはありません";
  }
  const add = document.createElement("button");
  add.className = "primary";
  add.textContent = "この日付で新規メモ";
  add.onclick = () => startNewWithDate(`${selectedYear}-${selectedKey}`);
  dayPanel.replaceChildren(h, body, add);
}

el("prev").onclick = () => {
  calMonth--;
  if (calMonth < 0) {
    calMonth = 11;
    calYear--;
  }
  renderCalendar();
};
el("next").onclick = () => {
  calMonth++;
  if (calMonth > 11) {
    calMonth = 0;
    calYear++;
  }
  renderCalendar();
};
el("today").onclick = () => {
  const d = new Date();
  calYear = d.getFullYear();
  calMonth = d.getMonth();
  selectedKey = todayKey();
  selectedYear = d.getFullYear();
  renderCalendar();
};
tabMemo.onclick = () => setMode("memo");
tabCal.onclick = () => setMode("cal");

// ---------- 編集 ----------
async function persist(next: Memo[], msg = "保存しました"): Promise<boolean> {
  try {
    await saveMemos(next);
    memos = next;
    say(msg);
    return true;
  } catch (e) {
    say("保存に失敗しました: " + String(e), true);
    return false;
  }
}

// ---------- 保存の順番待ちと、自動保存 ----------
/** 保存は1つずつ順番に行う(重なって、片方の内容が消えないように)。fn は、順番が来たときに実行される */
let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const r = chain.then(fn);
  chain = r.catch(() => undefined);
  return r;
}
/** メモを保存する(同じIDがあれば置き換え、なければ末尾に加える)。順番が来た時点の一覧に対して行う */
const saveMemo = (memo: Memo, msg?: string): Promise<boolean> =>
  enqueue(() => persist(memos.some((m) => m.id === memo.id) ? memos.map((m) => (m.id === memo.id ? memo : m)) : [...memos, memo], msg));

/** 入力が止まってから自動保存するまでの時間(ミリ秒) */
const AUTOSAVE_MS = 1000;
let autosaveTimer: number | undefined;
/** 自動保存で新しく作ったが、まだ保存が終わっていないメモのID */
const pendingNew = new Set<string>();

function scheduleAutosave() {
  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => void autosaveNow(), AUTOSAVE_MS);
}

/** メモの完了・重要度・色を、画面で選んでいる内容に合わせる(未設定なら、フィールドごと持たない。eventId などの旧フィールドは、そのまま残る) */
const withFields = (m: Memo, f: { doneDates?: string[]; importance?: "important"; color?: string }): Memo => {
  const { doneDates: _d, importance: _i, color: _c, ...rest } = m;
  return { ...rest, ...(f.doneDates?.length ? { doneDates: f.doneDates } : {}), ...(f.importance ? { importance: f.importance } : {}), ...(f.color ? { color: f.color } : {}) };
};

/** いまの入力が、保存済みの内容と違えば、保存するメモを返す。違わない・保存してはいけないときは null */
function draftIfDirty(): Memo | null {
  const tags = picker.getSelected();
  if (shortTags(tags).length) return null; // 2文字未満のタグがあるあいだは、自動では保存しない(警告は、保存ボタンやタグ欄を離れたときに出る)
  const title = titleI.value.trim();
  const body = bodyI.value;
  const stored = currentId ? memos.find((m) => m.id === currentId) : undefined;
  if (currentId && !stored && !pendingNew.has(currentId)) return null; // 削除されたメモを、よみがえらせない
  if (stored) {
    const same =
      JSON.stringify(stored.doneDates ?? []) === JSON.stringify(currentDoneDates) && stored.importance === currentImportance && stored.title === title && stored.body === body && JSON.stringify(stored.tags) === JSON.stringify(tags) &&
      (validColor(stored.color) ? stored.color : undefined) === currentColor && JSON.stringify(stored.dates ?? []) === JSON.stringify(currentDates);
    if (same) return null;
  } else if (!currentId && !title && !body && !tags.length && !currentDates.length) {
    return null; // 何も入力していない空の画面では、メモを作らない
  }
  return withFields({ ...stored, id: currentId ?? crypto.randomUUID(), title, body, tags, updatedAt: Date.now(), dates: [...currentDates] }, { doneDates: currentDoneDates, importance: currentImportance, color: currentColor });
}

/** 編集中の内容を、いま自動保存する。メモが選ばれていない画面で入力したときは、新しいメモとして作る */
async function autosaveNow(): Promise<void> {
  window.clearTimeout(autosaveTimer);
  const draft = draftIfDirty(); // 画面が切り替わる前に、同期的に取り出す
  if (!draft) return;
  if (currentId === null) {
    currentId = draft.id;
    pendingNew.add(draft.id);
    delBtn.disabled = false;
    renderHide();
    document.body.classList.remove("panel-empty");
    if (!PANEL) history.replaceState(null, "", "#" + encodeURIComponent(draft.id));
  }
  const ok = await saveMemo(draft, "自動保存しました");
  pendingNew.delete(draft.id);
  if (ok) {
    renderList(); // 画面の入力欄は触らない(入力中のカーソルを動かさないため)
    if (mode === "cal") renderCalendar();
  }
}

/** サイドパネル: 背景スクリプトが書いた「いま出すメモ」を表示する。なければ、空の案内を出す */
async function selectFromPanel() {
  const r = await chrome.storage.session.get(PANEL_KEY);
  const id = (r[PANEL_KEY] as { id?: unknown } | undefined)?.id;
  if (typeof id === "string" && id !== "" && memos.some((m) => m.id === id)) {
    select(id);
    void markDisplayed([id]); // ハイライトのクリックで、メモの詳細が実際に表示された
  } else if (id === "" || !currentId) select(null); // id が空 = ツールバーのアイコンから開いた(一覧を出す)
}

/** パネルから、広い画面(新しいタブ)へ移る。いま出しているメモをそのまま開き、パネルは閉じる */
el("open-wide").onclick = () => {
  const url = chrome.runtime.getURL("memos.html") + (currentId ? "#" + encodeURIComponent(currentId) : "");
  void chrome.tabs.create({ url }).then(() => window.close());
};

function selectFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && memos.some((m) => m.id === id)) {
    setMode("memo");
    select(id);
  } else if (!currentId) select(null);
}

let creating = false;
/** 「無題」の空のメモを保存して一覧に加え、そのメモを選んで編集画面を出す。既存のメモには触れない */
async function createBlankMemo(dates: string[] = []) {
  if (creating) return; // 連打で二重に作らない
  creating = true;
  try {
    await autosaveNow(); // 編集中の内容があれば、先に保存する
    const memo: Memo = { id: crypto.randomUUID(), title: "無題", body: "", tags: [], updatedAt: Date.now(), dates }; // 色は未設定(自動)
    if (await saveMemo(memo)) {
      setMode("memo");
      select(memo.id);
      titleI.focus();
      titleI.select(); // 「無題」をそのまま打ち替えられるように
    }
  } finally {
    creating = false;
  }
}
el("new").onclick = () => void createBlankMemo();

// ---------- 重要度 ----------
function renderImportance() {
  impNormal.setAttribute("aria-pressed", String(currentImportance !== "important"));
  impImportant.setAttribute("aria-pressed", String(currentImportance === "important"));
}
const setImportance = (v: "important" | undefined) => {
  if (currentImportance === v) return;
  currentImportance = v;
  renderImportance();
  clearStatus();
  scheduleAutosave();
};
impNormal.onclick = () => setImportance(undefined);
impImportant.onclick = () => setImportance("important");

// ---------- 自動の再表示抑制(非表示とは別の状態) ----------
const isSuppressed = (id: string) => (suppressions[id] ?? 0) > Date.now();

function renderSuppress() {
  const until = currentId ? suppressions[currentId] ?? 0 : 0;
  const on = until > Date.now();
  suppressNote.hidden = !on;
  if (on) suppressText.textContent = `このメモは、サイドパネルに表示した時点から1時間、ほかのページでは自動で表示を控えています(あと約${Math.max(1, Math.ceil((until - Date.now()) / 60000))}分)。`;
}

async function setSuppressions(next: Record<string, number>): Promise<boolean> {
  try {
    await saveSuppressions(next);
  } catch (e) {
    say("抑制の設定を保存できませんでした: " + String(e), true);
    return false;
  }
  suppressions = next;
  renderSuppress();
  renderList();
  if (mode === "set") renderSettings();
  return true;
}

el("unsuppress").onclick = async () => {
  if (!currentId) return;
  const next = { ...suppressions };
  delete next[currentId];
  if (await setSuppressions(next)) say("抑制を解除しました");
};

/**
 * サイドパネルにメモが実際に表示された時点を起点に、そのメモを1時間、自動で再表示しないようにする。
 * バッジに件数が出ただけでは始めない。すでに抑制中のメモは、延ばさない。パネルが見えていないとき(最小化など)は始めない。
 */
async function markDisplayed(ids: string[]) {
  if (!PANEL || document.visibilityState === "hidden") return;
  const t = Date.now();
  const fresh = ids.filter((id) => (suppressions[id] ?? 0) <= t);
  if (!fresh.length) return;
  const next = Object.fromEntries(Object.entries(suppressions).filter(([, u]) => u > t));
  for (const id of fresh) next[id] = t + RULES.suppressMs;
  await setSuppressions(next);
}

// ---------- サイドパネルの一覧(このページに関連するメモ) ----------
async function loadTabMatched(): Promise<Matched[]> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return [];
    const r = await chrome.storage.session.get(TAB_RESULTS_KEY);
    const list = (r[TAB_RESULTS_KEY] as Record<string, Matched[]> | undefined)?.[String(tab.id)];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function refreshPanelList() {
  if (!PANEL) return;
  tabMatched = await loadTabMatched();
  renderPanelList();
}

function renderPanelList() {
  if (!PANEL) return;
  // 非表示にしたメモ・見つからないメモは出さない(枠を空けたままにはせず、ページ側が結果を送り直す)
  const items = tabMatched.filter((m) => memos.some((x) => x.id === m.memoId) && !hidden.has(m.memoId)).slice(0, RULES.maxCandidates);
  plEmpty.hidden = items.length > 0;
  const span = (cls: string, text: string) => {
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = text;
    return s;
  };
  plItems.replaceChildren(
    ...items.map((m) => {
      const memo = memos.find((x) => x.id === m.memoId)!;
      const li = document.createElement("li");
      li.dataset.memoId = memo.id;
      li.append(span("pl-title", memo.title || "(無題)"));
      const labels = labelsFor(m);
      if (labels.length) {
        const row = document.createElement("div");
        row.className = "pl-labels";
        labels.forEach((l) => row.append(span("pl-lbl", l))); // 色ではなく文字で示す
        li.append(row);
      }
      if (memo.tags.length) {
        const tg = document.createElement("div");
        tg.className = "pl-tags";
        tg.textContent = memo.tags.slice(0, 6).join("、") + (memo.tags.length > 6 ? " …" : "");
        li.append(tg);
      }
      const snip = snippet(memo.body);
      if (snip) {
        const b = document.createElement("div");
        b.className = "pl-body";
        b.textContent = snip;
        li.append(b);
      }
      const actions = document.createElement("div");
      actions.className = "pl-actions";
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = "開く";
      open.onclick = () => select(memo.id);
      const hide = document.createElement("button");
      hide.type = "button";
      hide.textContent = "このメモを表示しない";
      hide.onclick = () => void setHiddenIds([...hidden, memo.id]);
      actions.append(open, hide);
      li.append(actions);
      return li;
    }),
  );
  if (document.body.classList.contains("panel-empty")) void markDisplayed(items.map((m) => m.memoId)); // 一覧に描画された時点が、抑制の起点
}

el("panel-back").onclick = () => select(null);

/** 非表示の一覧を保存して、画面に反映する(メモそのもの・更新時刻・タグには触れない) */
async function setHiddenIds(ids: string[]): Promise<boolean> {
  try {
    await saveHidden(ids);
  } catch (e) {
    say("非表示の設定を保存できませんでした: " + String(e), true);
    return false;
  }
  hidden = new Set(ids);
  renderHide();
  renderList();
  renderPanelList();
  if (mode === "set") renderSettings();
  return true;
}

hideBtn.onclick = async () => {
  if (!currentId) return;
  const on = !hidden.has(currentId);
  const id = currentId;
  if (await setHiddenIds(on ? [...hidden, id] : [...hidden].filter((x) => x !== id))) say(on ? "このメモを非表示にしました" : "再表示しました");
};

addDateI.onchange = () => {
  const v = addDateI.value; // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(v) && currentDates.length === 0) {
    currentDates = [dateYearly.checked ? v.slice(5) : v]; // 毎年くり返す日付は "MM-DD"、単発は "YYYY-MM-DD"
    renderDates();
    scheduleAutosave();
  }
  addDateI.value = "";
};

// 入力中は新しい警告を出さない(早すぎる表示は無視されやすい)。出ている警告は、直ったらすぐ消す
tagsI.addEventListener("input", () => {
  clearStatus();
  if (!tagsErrorEl.hidden) validateTags();
});
titleI.addEventListener("input", () => {
  clearStatus();
  scheduleAutosave();
});
bodyI.addEventListener("input", () => {
  clearStatus();
  scheduleAutosave();
});
// 入力欄を離れたときに確かめる
// (保存ボタンへ移るときは、押した直後の保存処理で確かめるので、ここでは出さない。画面が動いてクリックを外すのを防ぐ)
tagsI.addEventListener("blur", (e) => {
  if (e.relatedTarget === el("save") || e.relatedTarget === el("tag-add")) return;
  validateTags();
});
tagsI.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    commitPending();
  }
});
el("tag-add").onclick = () => {
  if (commitPending()) tagsI.focus();
};

el("save").onclick = async () => {
  // 2文字未満のタグがあるときは保存しない。入力内容(タイトル・本文・タグなど)はそのまま残す。入力欄に書いただけのタグは、ここで選択に加える
  if (!commitPending()) {
    say("保存していません。タグを直してください", true);
    tagsI.focus();
    return;
  }
  const id = currentId ?? crypto.randomUUID();
  const memo: Memo = withFields(
    {
      ...memos.find((m) => m.id === id), // 画面にないフィールドは、そのまま残す
      id,
      title: titleI.value.trim(),
      body: bodyI.value,
      tags: picker.getSelected(),
      updatedAt: Date.now(),
      dates: currentDates,
    },
    { doneDates: currentDoneDates, importance: currentImportance, color: currentColor },
  );
  window.clearTimeout(autosaveTimer);
  if (await saveMemo(memo)) {
    currentId = id; // 新規メモだったときも、保存したメモを「いま開いているメモ」にしてから表示を整える(自動保存が二重に作らないように)
    select(id);
    if (!memo.tags.length && !memo.dates?.length) say("保存しました(タグも日付も空のため、ページ上では反応しません)");
  }
};

delBtn.onclick = async () => {
  if (!currentId || !confirm("このメモを削除しますか?")) return;
  window.clearTimeout(autosaveTimer);
  const id = currentId;
  if (await enqueue(() => persist(memos.filter((m) => m.id !== id)))) {
    if (hidden.has(id)) await setHiddenIds([...hidden].filter((x) => x !== id)); // 消したメモのIDは、非表示の一覧にも残さない
    select(null);
  }
};

// 色: 「自動」を選ぶと、このメモは、設定の配色に従う(色を保存しない)。色を選ぶと、そのメモは、いつもその色
colorAutoBtn.onclick = () => {
  if (currentColor === undefined) return;
  currentColor = undefined;
  renderSwatches();
  scheduleAutosave();
};

// ---------- 設定 ----------
const setNote = (msg: string) => {
  setMsg.textContent = msg;
  setMsg.hidden = !msg;
};

/** 設定を反映する(保存した内容、または別の画面での変更) */
function applySettings(st: Settings) {
  palette = st.palette;
  colorMode = st.colorMode;
  tierColors = st.tierColors;
  markerStyle = st.markerStyle;
  renderSwatches();
  renderList();
  if (mode === "cal") renderCalendar();
  if (mode === "set") renderSettings();
}

/** 変えた項目だけを保存して、画面に反映する(ほかの設定は消さない) */
async function persistSettings(patch: Partial<Settings>): Promise<boolean> {
  try {
    await saveSettings(patch);
  } catch (e) {
    setNote("設定を保存できませんでした: " + String(e));
    return false;
  }
  setNote("");
  applySettings({ palette, colorMode, tierColors, markerStyle, ...patch });
  return true;
}

const press = (id: string, on: boolean) => el(id).setAttribute("aria-pressed", String(on));
const tierInputs: [keyof TierColors, string, string][] = [["normal", "tc-normal", "通常"], ["soon", "tc-soon", "期限が近い"], ["today", "tc-today", "予定当日"]];

function renderSettings() {
  for (const s of ["normal", "subtle", "off"] as const) press("mk-" + s, markerStyle === s);
  press("cm-auto", colorMode === "auto");
  press("cm-manual", colorMode === "manual");
  const low: string[] = [];
  for (const [k, id, label] of tierInputs) {
    el<HTMLInputElement>(id).value = tierColors[k];
    const ratio = contrastRatio(tierColors[k], MARKER_TEXT_COLOR);
    if (ratio < MIN_CONTRAST) low.push(`『${label}』の色は、文字との差が小さく(コントラスト比 ${ratio.toFixed(1)})、読みにくくなります`);
  }
  const warn = el("tc-warn");
  warn.textContent = low.join("。");
  warn.hidden = !low.length;
  // パレット
  el("pal-swatches").replaceChildren(
    ...palette.map((c) => {
      const item = document.createElement("span");
      item.className = "pal-item";
      const sw = document.createElement("span");
      sw.className = "swatch";
      sw.style.background = c;
      sw.title = c;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "mini";
      del.textContent = "×";
      del.setAttribute("aria-label", `色 ${c} をパレットから削除`);
      del.disabled = palette.length <= 1; // 最後の1色は残す
      del.onclick = () => void persistSettings({ palette: palette.filter((x) => x !== c) });
      item.append(sw, del);
      return item;
    }),
  );
  // 非表示のメモ・自動で表示を控えているメモ(確認と、解除)
  const rows = (ul: HTMLElement, empty: HTMLElement, entries: { m: Memo; extra: string; label: string; act: () => void }[]) => {
    empty.hidden = entries.length > 0;
    ul.replaceChildren(
      ...entries.map(({ m, extra, label, act }) => {
        const li = document.createElement("li");
        const t = document.createElement("span");
        t.className = "t";
        t.textContent = (m.title || "(無題)") + extra;
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.onclick = act;
        li.append(dotFor(m), t, b);
        return li;
      }),
    );
  };
  rows(el("set-hidden"), el("set-hidden-empty"), memos.filter((m) => hidden.has(m.id)).map((m) => ({ m, extra: "", label: "再表示する", act: () => void setHiddenIds([...hidden].filter((x) => x !== m.id)) })));
  rows(
    el("set-suppressed"),
    el("set-suppressed-empty"),
    memos
      .filter((m) => isSuppressed(m.id))
      .map((m) => ({
        m,
        extra: `(あと約${Math.max(1, Math.ceil((suppressions[m.id] - Date.now()) / 60000))}分)`,
        label: "抑制を解除",
        act: () => {
          const next = { ...suppressions };
          delete next[m.id];
          void setSuppressions(next);
        },
      })),
  );
}

tabSet.onclick = () => setMode("set");
el("info-dates").textContent = helpText(); // 日付の説明は、設定の数値から作る(仕様を変えても、説明がずれない)
el("tc-soon-label").textContent = soonLabel();
for (const s of ["normal", "subtle", "off"] as const) el("mk-" + s).onclick = () => void persistSettings({ markerStyle: s });
el("cm-auto").onclick = () => void persistSettings({ colorMode: "auto" });
el("cm-manual").onclick = () => void persistSettings({ colorMode: "manual" });
for (const [k, id] of tierInputs) el<HTMLInputElement>(id).onchange = () => void persistSettings({ tierColors: { ...tierColors, [k]: el<HTMLInputElement>(id).value.toLowerCase() } });
el("tc-reset").onclick = () => void persistSettings({ tierColors: { ...DEFAULT_TIER_COLORS } });
el<HTMLInputElement>("pal-add").onchange = () => {
  const c = el<HTMLInputElement>("pal-add").value.toLowerCase();
  if (!palette.includes(c)) void persistSettings({ palette: [...palette, c] });
};
/** すべてのメモの、手動で選んだ色を外す(「自動」に戻す)。ユーザーが明示的に押したときだけ。メモの内容・更新時刻には触れない */
el("colors-reset-all").onclick = async () => {
  const n = memos.filter((m) => m.color !== undefined).length;
  if (!n) return setNote("色を選んであるメモはありません");
  if (!window.confirm(`色を選んである${n}件のメモの色を、すべて「自動」に戻します。メモの内容は変わりません。`)) return;
  const ok = await enqueue(() =>
    persist(
      memos.map((m) => {
        const { color: _c, ...rest } = m;
        return rest;
      }),
      "メモの色を自動に戻しました",
    ),
  );
  if (!ok) return;
  currentColor = undefined;
  renderSwatches();
  renderList();
  if (mode === "set") renderSettings();
  setNote(`${n}件のメモの色を、自動に戻しました`);
};

el("export").onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 4, memos, tagGroups, hiddenMemos: [...hidden] }, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `memos-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
};

el("import-btn").onclick = () => importI.click();
importI.onchange = async () => {
  const f = importI.files?.[0];
  if (!f) return;
  try {
    const raw = JSON.parse(await f.text());
    // 旧形式(メモの配列だけ)と、タグ候補を含む新形式({ memos, tagGroups })の両方を読み込める
    const rawMemos: unknown = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? (raw as { memos?: unknown }).memos : undefined;
    if (!Array.isArray(rawMemos)) throw new Error("形式が不正です");
    const valid: Memo[] = rawMemos
      .filter(
        (r: any) =>
          r && typeof r.id === "string" && typeof r.title === "string" && typeof r.body === "string" &&
          Array.isArray(r.tags) && r.tags.every((t: unknown) => typeof t === "string"),
      )
      .map((r: any) => ({
        id: r.id,
        title: r.title,
        body: r.body,
        tags: r.tags,
        updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
        color: validColor(r.color) ? r.color : undefined,
        dates: normalizeDates(r.dates),
        ...(typeof r.eventId === "string" && r.eventId ? { eventId: r.eventId } : {}),
        ...(r.importance === "important" ? { importance: "important" as const } : {}),
        ...(normalizeDoneDates(r.doneDates).length ? { doneDates: normalizeDoneDates(r.doneDates) } : {}),
      }));
    const byId = new Map(memos.map((m) => [m.id, m]));
    // 旧い書き出し(予定が別になっているもの)は、日付に統合してから取り込む(予定は日付に、紐付けのない予定はメモになる)
    const incomingEvents = sanitizeEvents(!Array.isArray(raw) && raw ? (raw as { events?: unknown }).events : undefined);
    migrateData({ memos: valid, events: incomingEvents }).memos.forEach((m) => byId.set(m.id, m));
    if (await persist([...byId.values()])) {
      // タグ候補は、いまある内容を消さずに統合する(同じ名前のグループには、ない語だけを足す)
      const incoming = sanitizeGroups(!Array.isArray(raw) && raw ? (raw as { tagGroups?: unknown }).tagGroups : undefined);
      if (incoming.length) {
        const merged = mergeGroups(tagGroups, incoming);
        await saveTagGroups(merged);
        tagGroups = merged;
      }
      // 非表示の一覧は、いまの内容に足すだけ(読み込みで、再表示になるメモを作らない)
      const incomingHidden = sanitizeIds(!Array.isArray(raw) && raw ? (raw as { hiddenMemos?: unknown }).hiddenMemos : undefined);
      if (incomingHidden.some((id) => !hidden.has(id))) await setHiddenIds([...new Set([...hidden, ...incomingHidden])]);
      picker.render();
      renderList();
      if (mode === "cal") renderCalendar();
      say(`${valid.length}件を読み込みました`);
    }
  } catch (e) {
    say("読み込みに失敗しました: " + String(e), true);
  }
  importI.value = "";
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (PANEL && area === "session" && changes[PANEL_KEY]) void selectFromPanel();
  if (PANEL && area === "session" && changes[TAB_RESULTS_KEY]) void refreshPanelList();
  if (area !== "local") return;
  if (changes[SUPPRESS_KEY]) {
    void loadSuppressions().then((s) => {
      suppressions = s;
      renderSuppress();
      renderList();
    });
  }
  if (changes[STORAGE_KEY]) {
    void loadMemos().then((m) => {
      memos = m;
      renderList();
      renderPanelList();
      picker.render();
      if (mode === "cal") renderCalendar();
    });
  }
  if (changes[HIDDEN_KEY]) {
    void loadHidden().then((ids) => {
      hidden = new Set(ids);
      renderHide();
      renderList();
    });
  }
  if (changes[TAG_GROUPS_KEY]) {
    void loadTagGroups().then((g) => {
      tagGroups = g;
      picker.render();
    });
  }
  if (changes[SETTINGS_KEY]) void loadSettings().then(applySettings);
});
if (!PANEL) window.addEventListener("hashchange", selectFromHash);

(async () => {
  await ensureMigrated(); // 旧い形式なら、日付の統合を済ませてから読む(何度呼んでも同じ結果)
  applySettings(await loadSettings());
  tagGroups = await loadTagGroups();
  memos = await loadMemos();
  hidden = new Set(await loadHidden());
  suppressions = await loadSuppressions();
  if (PANEL) await selectFromPanel();
  else selectFromHash();
  if (PANEL) await refreshPanelList();
})();
if (PANEL) chrome.tabs.onActivated?.addListener(() => void refreshPanelList()); // 別のタブに移ったら、そのタブの関連メモを出す
