import { loadMemos, saveMemos, loadPalette, savePalette, loadTagGroups, saveTagGroups, STORAGE_KEY, SETTINGS_KEY, PANEL_KEY, HEX_COLOR } from "./storage";
import { TAG_GROUPS_KEY, TagGroup, mergeGroups, sanitizeGroups, sameTag } from "./tagGroups";
import { createTagPicker } from "./tagPicker";
import { todayKey } from "./dates";
import { MIN_TAG_LEN, tagLength } from "./match";
import type { Memo } from "./types";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const list = el("list");
const titleI = el<HTMLInputElement>("title");
const tagsI = el<HTMLInputElement>("tags");
const tagsErrorEl = el("tags-error");
const bodyI = el<HTMLTextAreaElement>("body");
const statusEl = el("status");
const delBtn = el<HTMLButtonElement>("delete");
const importI = el<HTMLInputElement>("import");
const swatchesEl = el("swatches");
const addColorI = el<HTMLInputElement>("add-color");
const delColorBtn = el<HTMLButtonElement>("del-color");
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
let tagGroups: TagGroup[] = [];
let currentId: string | null = null;
let currentColor = "";
let currentDates: string[] = [];
let mode: "memo" | "cal" = "memo";
const now = new Date();
let calYear = now.getFullYear();
let calMonth = now.getMonth();
let selectedKey = todayKey();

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
    persist(memos.map((m) => (m.tags.some((t) => sameTag(t, oldName)) ? { ...m, tags: [...new Set(m.tags.map((t) => (sameTag(t, oldName) ? newName : t)))] } : m))),
  confirm: (message) => window.confirm(message),
  newId: () => crypto.randomUUID(),
  onSelectionChange: () => {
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
const colorOfMemo = (m: Memo) => (validColor(m.color) ? m.color : palette[0]);
const memosOn = (key: string) => memos.filter((m) => m.dates?.includes(key));

function setMode(m: "memo" | "cal") {
  mode = m;
  editorPane.hidden = m !== "memo";
  calPane.hidden = m !== "cal";
  tabMemo.classList.toggle("active", m === "memo");
  tabCal.classList.toggle("active", m === "cal");
  if (m === "cal") renderCalendar();
}

function dotFor(m: Memo) {
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = colorOfMemo(m);
  return dot;
}

function renderList() {
  const sorted = [...memos].sort((a, b) => b.updatedAt - a.updatedAt);
  list.replaceChildren(
    ...sorted.map((m) => {
      const li = document.createElement("li");
      if (m.id === currentId) li.className = "active";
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
}

function renderSwatches() {
  const colors = palette.includes(currentColor) ? palette : [...palette, currentColor];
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
      };
      return b;
    }),
  );
}

function renderDates() {
  dateChips.replaceChildren(
    ...currentDates.map((k) => {
      const [mm, dd] = k.split("-");
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.append(`${Number(mm)}/${Number(dd)}`);
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.title = "この日付を外す";
      x.onclick = () => {
        currentDates = currentDates.filter((d) => d !== k);
        renderDates();
      };
      chip.append(x);
      return chip;
    }),
  );
}

function select(id: string | null) {
  const m = memos.find((x) => x.id === id);
  currentId = m ? m.id : null;
  titleI.value = m?.title ?? "";
  picker.setSelected(m?.tags ?? []);
  tagsI.value = "";
  validateTagsReset();
  bodyI.value = m?.body ?? "";
  currentColor = validColor(m?.color) ? m.color : palette[0];
  currentDates = [...(m?.dates ?? [])];
  delBtn.disabled = !m;
  if (!PANEL) history.replaceState(null, "", m ? "#" + encodeURIComponent(m.id) : location.pathname);
  document.body.classList.toggle("panel-empty", PANEL && !m);
  renderTagsFold();
  renderList();
  renderSwatches();
  renderDates();
}

function startNewWithDate(key: string) {
  select(null);
  currentDates = [key];
  renderDates();
  setMode("memo");
  titleI.focus();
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
    b.className = "day" + (isToday ? " today" : "") + (key === selectedKey ? " selected" : "");
    const num = document.createElement("span");
    num.textContent = String(d);
    const dots = document.createElement("span");
    dots.className = "dots";
    memosOn(key).slice(0, 4).forEach((m) => dots.append(dotFor(m)));
    b.append(num, dots);
    b.onclick = () => {
      selectedKey = key;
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
  const items = memosOn(selectedKey);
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
  add.onclick = () => startNewWithDate(selectedKey);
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
  renderCalendar();
};
tabMemo.onclick = () => setMode("memo");
tabCal.onclick = () => setMode("cal");

// ---------- 編集 ----------
async function persist(next: Memo[]): Promise<boolean> {
  try {
    await saveMemos(next);
    memos = next;
    say("保存しました");
    return true;
  } catch (e) {
    say("保存に失敗しました: " + String(e), true);
    return false;
  }
}

/** サイドパネル: 背景スクリプトが書いた「いま出すメモ」を表示する。なければ、空の案内を出す */
async function selectFromPanel() {
  const r = await chrome.storage.session.get(PANEL_KEY);
  const id = (r[PANEL_KEY] as { id?: unknown } | undefined)?.id;
  if (typeof id === "string" && memos.some((m) => m.id === id)) select(id);
  else if (!currentId) select(null);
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

el("new").onclick = () => {
  select(null);
  setMode("memo");
};

addDateI.onchange = () => {
  const v = addDateI.value; // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const k = v.slice(5);
    if (!currentDates.includes(k)) currentDates = [...currentDates, k].sort();
    renderDates();
  }
  addDateI.value = "";
};

// 入力中は新しい警告を出さない(早すぎる表示は無視されやすい)。出ている警告は、直ったらすぐ消す
tagsI.addEventListener("input", () => {
  clearStatus();
  if (!tagsErrorEl.hidden) validateTags();
});
titleI.addEventListener("input", clearStatus);
bodyI.addEventListener("input", clearStatus);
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
  const memo: Memo = {
    id,
    title: titleI.value.trim(),
    body: bodyI.value,
    tags: picker.getSelected(),
    updatedAt: Date.now(),
    color: currentColor,
    dates: currentDates,
  };
  const next = memos.some((m) => m.id === id) ? memos.map((m) => (m.id === id ? memo : m)) : [...memos, memo];
  if (await persist(next)) {
    select(id);
    if (!memo.tags.length && !memo.dates?.length) say("保存しました(タグも日付も空のため、ページ上では反応しません)");
  }
};

delBtn.onclick = async () => {
  if (!currentId || !confirm("このメモを削除しますか?")) return;
  if (await persist(memos.filter((m) => m.id !== currentId))) select(null);
};

addColorI.onchange = async () => {
  const c = addColorI.value.toLowerCase();
  if (!palette.includes(c)) {
    palette = [...palette, c];
    await savePalette(palette);
  }
  currentColor = c;
  renderSwatches();
};

delColorBtn.onclick = async () => {
  if (palette.length <= 1 || !palette.includes(currentColor)) return;
  palette = palette.filter((c) => c !== currentColor);
  await savePalette(palette);
  currentColor = palette[0];
  renderSwatches();
};

el("export").onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 2, memos, tagGroups }, null, 2)], { type: "application/json" }));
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
        dates: Array.isArray(r.dates) ? r.dates.filter((d: unknown) => typeof d === "string" && /^\d{2}-\d{2}$/.test(d)) : [],
      }));
    const byId = new Map(memos.map((m) => [m.id, m]));
    valid.forEach((m) => byId.set(m.id, m));
    if (await persist([...byId.values()])) {
      // タグ候補は、いまある内容を消さずに統合する(同じ名前のグループには、ない語だけを足す)
      const incoming = sanitizeGroups(!Array.isArray(raw) && raw ? (raw as { tagGroups?: unknown }).tagGroups : undefined);
      if (incoming.length) {
        const merged = mergeGroups(tagGroups, incoming);
        await saveTagGroups(merged);
        tagGroups = merged;
      }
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
  if (area !== "local") return;
  if (changes[STORAGE_KEY]) {
    void loadMemos().then((m) => {
      memos = m;
      renderList();
      picker.render();
      if (mode === "cal") renderCalendar();
    });
  }
  if (changes[TAG_GROUPS_KEY]) {
    void loadTagGroups().then((g) => {
      tagGroups = g;
      picker.render();
    });
  }
  if (changes[SETTINGS_KEY]) {
    void loadPalette().then((p) => {
      palette = p;
      renderSwatches();
    });
  }
});
if (!PANEL) window.addEventListener("hashchange", selectFromHash);

(async () => {
  palette = await loadPalette();
  tagGroups = await loadTagGroups();
  memos = await loadMemos();
  if (PANEL) await selectFromPanel();
  else selectFromHash();
})();
