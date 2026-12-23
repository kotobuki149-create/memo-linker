import { MIN_TAG_LEN, tagLength } from "./match";
import {
  TagGroup, Result, UNGROUPED_NAME, HIDDEN_ID, HIDDEN_NAME, sameTag, ungroupedTags, visibleGroups, hiddenTags,
  addTag, removeTag, renameTag, moveTagTo, addGroup, renameGroup, removeGroup, moveGroupTo, restoreDefaults,
} from "./tagGroups";
import { insertIndexColumn, insertIndexFlow } from "./dnd";
import { makeInfo } from "./info";

export interface PickerDeps {
  /** いまのタグ候補 */
  getGroups(): TagGroup[];
  /** タグ候補を保存する。成功したら true(呼び出し側が持つ「いまのタグ候補」も更新する) */
  saveGroups(next: TagGroup[]): Promise<boolean>;
  /** すべてのメモに付いているタグ(候補にないタグを「自分で追加したタグ」に出すために使う) */
  allMemoTags(): string[];
  countMemosWithTag(tag: string): number;
  /** 既存メモのタグ名を一括で変える(更新時刻は変えない)。成功したら true */
  renameInMemos(oldName: string, newName: string): Promise<boolean>;
  confirm(message: string): boolean;
  newId(): string;
  /** 選択が変わったとき(前の通知を消すのに使う) */
  onSelectionChange(): void;
  /** 「タグを編集」の画面に入った・出たとき(画面を、タグ専用に切り替えるのに使う) */
  onEditModeChange?(on: boolean): void;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** 選択中のタグのうち、非表示にしたものを、選択を外せるように出すときの見出し */
export const HIDDEN_SELECTED_LABEL = `${HIDDEN_NAME}(選択中)`;

const esc = (s: string) => s.replace(/["\\]/g, "\\$&");

type Drag = { kind: "tag"; name: string } | { kind: "group"; id: string };

/** メモのタグ選択。グループ別に並んだタグを押して付け外しし、「タグを編集」で候補そのものを編集できる */
export function createTagPicker(host: HTMLElement, deps: PickerDeps) {
  let selected: string[] = [];
  let editMode = false;
  let editing: { kind: "tag"; name: string } | { kind: "group"; id: string } | null = null;
  let error = "";
  let focusSel = "";
  let pendingFocus = ""; // 次の描画のあとにカーソルを置く場所(追加したあとも同じ入力欄で続けて追加できるように)
  let drag: Drag | null = null; // いまドラッグしているもの

  const isSelected = (t: string) => selected.some((s) => sameTag(s, t));
  const toggle = (t: string) => {
    selected = isSelected(t) ? selected.filter((s) => !sameTag(s, t)) : [...selected, t];
    deps.onSelectionChange();
    render();
  };

  const btn = (label: string, cls: string, onClick: () => void, aria?: string) => {
    const b = h("button", cls, label);
    b.type = "button";
    if (aria) {
      b.setAttribute("aria-label", aria);
      b.title = aria;
    }
    b.onclick = onClick;
    return b;
  };

  /** 候補の変更を確定する。検査に通らなければ理由を赤字で出し、通れば保存する */
  async function commit(r: Result) {
    if (!r.ok) {
      error = r.error;
      render();
      return false;
    }
    if (!(await deps.saveGroups(r.groups))) {
      error = "タグ候補を保存できませんでした";
      render();
      return false;
    }
    error = "";
    render();
    return true;
  }

  /** 1行の入力欄(Enter または「追加」で確定) */
  function inputRow(placeholder: string, cls: string, onSubmit: (v: string) => void, buttonLabel = "追加") {
    const row = h("div", "tg-add " + cls);
    const input = h("input");
    input.type = "text";
    input.placeholder = placeholder;
    const submit = () => onSubmit(input.value);
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    };
    row.append(input, btn(buttonLabel, "", submit));
    return row;
  }

  function normalView() {
    const all = deps.getGroups();
    const groups = visibleGroups(all); // 「非表示のタグ」は候補として出さない
    const used = [...deps.allMemoTags().filter((t) => tagLength(t) >= MIN_TAG_LEN), ...selected];
    const free = ungroupedTags(all, used);
    const sections: HTMLElement[] = [];
    const section = (name: string, tags: string[], id?: string) => {
      const s = h("section", "tg");
      if (id) s.dataset.groupId = id;
      s.append(h("h4", "", name));
      const chips = h("div", "tchips");
      for (const t of tags) {
        const c = h("button", "tchip" + (isSelected(t) ? " on" : ""), t);
        c.type = "button";
        c.setAttribute("aria-pressed", String(isSelected(t)));
        c.onclick = () => toggle(t);
        chips.append(c);
      }
      s.append(chips);
      sections.push(s);
    };
    for (const g of groups) if (g.tags.length) section(g.name, g.tags, g.id);
    if (free.length) section(UNGROUPED_NAME, free);
    // 非表示にしたタグでも、このメモで選択中なら、外せるように出す
    const hiddenSelected = hiddenTags(all).filter(isSelected);
    if (hiddenSelected.length) section(HIDDEN_SELECTED_LABEL, hiddenSelected);
    if (!sections.length) sections.push(h("p", "tg-empty", "タグの候補がありません。「タグを編集」から追加できます。"));
    return sections;
  }

  // ---------- ドラッグ&ドロップ ----------
  const MARKS = "ins-before ins-after drop-target drop-empty";
  const clearMarks = () => host.querySelectorAll(".ins-before, .ins-after, .drop-target, .drop-empty").forEach((e) => e.classList.remove(...MARKS.split(" ")));
  const endDrag = () => {
    drag = null;
    clearMarks();
    host.querySelectorAll(".dragging").forEach((e) => e.classList.remove("dragging"));
  };
  const boxOf = (e: Element) => e.getBoundingClientRect();

  /**
   * 触れたところから動かせるようにする。block に当てはまる場所(削除ボタン・入力欄など)に触れたときは動かさない。
   * draggable は、触れた瞬間に切り替える(入力欄の文字選択や、ボタンのクリックを邪魔しないため)
   */
  function makeDraggable(el: HTMLElement, payload: () => Drag, block: string) {
    el.onmousedown = (e) => {
      el.draggable = !(e.target as Element).closest(block);
    };
    el.ondragstart = (e) => {
      e.stopPropagation();
      if (!el.draggable) {
        e.preventDefault();
        return;
      }
      drag = payload();
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "memo-linker");
      }
      el.classList.add("dragging");
    };
    el.ondragend = endDrag;
  }

  /** 6点のつまみ。ドラッグの開始条件は変えず(どこに触れても動く)、見た目の手がかりとキーボード操作の入口にする */
  function grip(label: string, onKey: (key: string) => void) {
    const g = h("span", "grip");
    g.tabIndex = 0;
    g.setAttribute("role", "button");
    g.setAttribute("aria-label", label);
    g.title = "ドラッグ、または矢印キーで移動";
    g.onkeydown = (e) => {
      if (!e.key.startsWith("Arrow") || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      onKey(e.key);
    };
    return g;
  }

  /** キーボードでの移動。並びが変わらないときは保存しない。移動後は、同じつまみにフォーカスを戻す */
  async function keyboardMove(r: Result, focus: string) {
    const groups = deps.getGroups();
    if (r.ok && JSON.stringify(r.groups) === JSON.stringify(groups)) return;
    pendingFocus = focus;
    await commit(r);
  }

  /** ←→: グループ内で前後へ。↑↓: 上下のグループ(いちばん下は「非表示のタグ」)へ */
  function moveTagByKey(groupId: string, name: string, key: string) {
    const groups = deps.getGroups();
    const i = groups.find((x) => x.id === groupId)?.tags.indexOf(name) ?? -1;
    if (i < 0) return;
    let r: Result | null = null;
    if (key === "ArrowLeft") r = moveTagTo(groups, name, groupId, i - 1);
    else if (key === "ArrowRight") r = moveTagTo(groups, name, groupId, i + 1);
    else if (key === "ArrowUp" || key === "ArrowDown") {
      const order = [...visibleGroups(groups).map((g) => g.id), HIDDEN_ID];
      const next = order[order.indexOf(groupId) + (key === "ArrowUp" ? -1 : 1)];
      if (next !== undefined) r = moveTagTo(groups, name, next, i);
    }
    if (r) void keyboardMove(r, `.tchip.edit[data-tag="${esc(name)}"] .grip`);
  }

  /** ↑↓: グループを1つ上・下へ */
  function moveGroupByKey(id: string, key: string) {
    if (key !== "ArrowUp" && key !== "ArrowDown") return;
    const groups = deps.getGroups();
    const i = visibleGroups(groups).findIndex((g) => g.id === id);
    if (i < 0) return;
    void keyboardMove(moveGroupTo(groups, id, key === "ArrowUp" ? i - 1 : i + 1), `section.tg.editing[data-group-id="${esc(id)}"] .tg-gh .grip`);
  }

  type Plan = { kind: "tag"; name: string; to: string; index: number } | { kind: "group"; id: string; index: number };
  const draggedTag = () => (drag?.kind === "tag" ? drag.name : "");
  const tagChipsIn = (s: HTMLElement) => [...s.querySelectorAll<HTMLElement>(".tchips > .tchip[data-tag]")].filter((c) => c.dataset.tag !== draggedTag());
  const groupSections = () => [...host.querySelectorAll<HTMLElement>("section.tg.editing[data-group-id]:not([data-hidden])")].filter((x) => !(drag?.kind === "group" && x.dataset.groupId === drag.id));

  /** ポインタの位置から、どこに落とすかを決める。落とせない場所なら null */
  function planFor(e: DragEvent, groupId: string): Plan | null {
    if (!drag) return null;
    if (drag.kind === "tag") {
      const s = host.querySelector<HTMLElement>(`section.tg.editing[data-group-id="${groupId}"]`);
      if (!s) return null;
      return { kind: "tag", name: drag.name, to: groupId, index: insertIndexFlow(tagChipsIn(s).map(boxOf), e.clientX, e.clientY) };
    }
    if (groupId === HIDDEN_ID) return null; // 「非表示のタグ」の上には、グループは置けない
    return { kind: "group", id: drag.id, index: insertIndexColumn(groupSections().map(boxOf), e.clientY) };
  }

  function showPlan(plan: Plan) {
    clearMarks();
    if (plan.kind === "tag") {
      const s = host.querySelector<HTMLElement>(`section.tg.editing[data-group-id="${plan.to}"]`)!;
      const chips = tagChipsIn(s);
      s.classList.add("drop-target");
      if (!chips.length) s.classList.add("drop-empty");
      else if (plan.index < chips.length) chips[plan.index].classList.add("ins-before");
      else chips[chips.length - 1].classList.add("ins-after");
    } else {
      const secs = groupSections();
      if (!secs.length) return;
      if (plan.index < secs.length) secs[plan.index].classList.add("ins-before");
      else secs[secs.length - 1].classList.add("ins-after");
    }
  }

  /** 並びが変わらないドロップでは、保存も再描画もしない */
  async function applyPlan(plan: Plan) {
    const groups = deps.getGroups();
    const r = plan.kind === "tag" ? moveTagTo(groups, plan.name, plan.to, plan.index) : moveGroupTo(groups, plan.id, plan.index);
    if (r.ok && JSON.stringify(r.groups) === JSON.stringify(groups)) return;
    await commit(r);
  }

  /** グループ(や「非表示のタグ」)の枠を、ドロップ先にする */
  function makeDropZone(s: HTMLElement, groupId: string) {
    s.ondragover = (e) => {
      const plan = planFor(e, groupId);
      if (!plan) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      showPlan(plan);
    };
    s.ondragleave = (e) => {
      if (!s.contains(e.relatedTarget as Node | null)) clearMarks();
    };
    s.ondrop = (e) => {
      const plan = planFor(e, groupId);
      if (!plan) return;
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      void applyPlan(plan);
    };
  }

  // ---------- 編集画面 ----------
  const startRename = (target: NonNullable<typeof editing>) => {
    editing = target;
    error = "";
    render();
  };

  /** 名前変更の入力欄(ダブルクリックで開く)。Enterか「決定」で確定、Escか「取消」でやめる */
  function renameForm(kind: "tag" | "group", value: string, onOk: (v: string) => void, cls: string) {
    const input = h("input", "tg-rename");
    input.type = "text";
    input.value = value;
    const ok = () => onOk(input.value);
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) ok();
      if (e.key === "Escape") cancel();
    };
    const row = h(kind === "tag" ? "span" : "div", cls);
    row.append(input, btn("決定", kind === "tag" ? "mini" : "primary", ok), btn("取消", kind === "tag" ? "mini" : "", cancel));
    return row;
  }

  /** 編集画面のタグ。削除ボタン以外のどこに触れても動かせる。名前はダブルクリックで変える */
  function editChip(groupId: string | null, t: string): HTMLElement {
    if (groupId !== null && editing?.kind === "tag" && editing.name === t) {
      focusSel = `[data-group-id="${groupId}"] .tchip.editing-tag input`;
      return renameForm("tag", t, (v) => void doRenameTag(t, v), "tchip editing-tag");
    }
    const c = h("span", "tchip edit");
    c.dataset.tag = t;
    c.title = groupId === null ? "ドラッグして、グループに入れられます" : "ドラッグで移動・ダブルクリックで名前を変更";
    if (groupId !== null) c.append(grip(`『${t}』を移動`, (k) => moveTagByKey(groupId, t, k)));
    c.append(h("span", "name", t));
    if (groupId !== null) {
      c.append(btn("×", "mini danger", () => void commit(removeTag(deps.getGroups(), groupId, t)), `『${t}』を候補から削除(メモに付いたタグは残ります)`));
      c.ondblclick = (e) => {
        if (!(e.target as Element).closest("button")) startRename({ kind: "tag", name: t });
      };
    }
    makeDraggable(c, () => ({ kind: "tag", name: t }), "button, input");
    return c;
  }

  function editView() {
    const all = deps.getGroups();
    const out: HTMLElement[] = [];

    for (const g of visibleGroups(all)) {
      const s = h("section", "tg editing");
      s.dataset.groupId = g.id;
      const head = h("div", "tg-gh");
      if (editing?.kind === "group" && editing.id === g.id) {
        s.append(renameForm("group", g.name, (v) => void doRenameGroup(g.id, v), "tg-gh tg-renaming"));
        focusSel = `[data-group-id="${g.id}"] .tg-rename`;
      } else {
        const title = h("h4", "", g.name);
        title.title = "ドラッグで移動・ダブルクリックで名前を変更";
        title.ondblclick = () => startRename({ kind: "group", id: g.id });
        head.append(grip(`グループ『${g.name}』を移動`, (k) => moveGroupByKey(g.id, k)), title, btn("削除", "mini danger", () => void doRemoveGroup(g.id), `グループ『${g.name}』を削除`));
        s.append(head);
        s.ondblclick = (e) => {
          if (e.target === s || e.target === head) startRename({ kind: "group", id: g.id });
        };
      }
      const chips = h("div", "tchips");
      g.tags.forEach((t) => chips.append(editChip(g.id, t)));
      s.append(chips, inputRow("+ このグループにタグを追加", "tag-add", (v) => void doAddTag(g.id, v)));
      makeDraggable(s, () => ({ kind: "group", id: g.id }), "button, input, .tchip");
      makeDropZone(s, g.id);
      out.push(s);
    }
    out.push(inputRow("+ グループを追加(例: 家族)", "group-add", (v) => void doAddGroup(v), "グループを追加"));

    // 自分で追加したタグ: 動かす元になるだけ(ここへは落とせない)。グループに入れると候補になる
    const free = ungroupedTags(all, [...deps.allMemoTags().filter((t) => tagLength(t) >= MIN_TAG_LEN), ...selected]);
    if (free.length) {
      const s = h("section", "tg editing free");
      s.append(h("h4", "", UNGROUPED_NAME));
      const chips = h("div", "tchips");
      free.forEach((t) => chips.append(editChip(null, t)));
      s.append(chips);
      out.push(s);
    }

    // 非表示のタグ: ここへ落とすと、候補から隠れる(メモに付いたタグは残る)。ここから出せば、また候補に出る
    const hid = h("section", "tg editing hidden-zone");
    hid.dataset.groupId = HIDDEN_ID;
    hid.dataset.hidden = "1";
    const hinfo = makeInfo(`『${HIDDEN_NAME}』の説明`, "ここにタグをドラッグすると、候補から隠れます(メモに付いたタグは残ります)。ここから出せば、また候補に出ます。");
    const hhead = h("div", "tg-gh");
    hhead.append(h("h4", "", HIDDEN_NAME), hinfo.btn);
    const hchips = h("div", "tchips");
    hiddenTags(all).forEach((t) => hchips.append(editChip(HIDDEN_ID, t)));
    hid.append(hhead, hchips, hinfo.pop);
    makeDropZone(hid, HIDDEN_ID);
    out.push(hid);
    return out;
  }

  const cancel = () => {
    editing = null;
    error = "";
    render();
  };

  async function doAddTag(groupId: string, name: string) {
    const r = addTag(deps.getGroups(), groupId, name);
    if (r.ok) pendingFocus = `[data-group-id="${groupId}"] .tg-add input`;
    await commit(r);
  }
  async function doAddGroup(name: string) {
    await commit(addGroup(deps.getGroups(), name, deps.newId()));
  }
  async function doRenameGroup(id: string, name: string) {
    const r = renameGroup(deps.getGroups(), id, name);
    if (r.ok) editing = null;
    await commit(r);
  }
  async function doRemoveGroup(id: string) {
    const g = deps.getGroups().find((x) => x.id === id);
    if (!g) return;
    if (g.tags.length && !deps.confirm(`グループ『${g.name}』と中のタグ${g.tags.length}語を候補から削除します。メモに付いたタグは残ります。`)) return;
    await commit(removeGroup(deps.getGroups(), id));
  }
  async function doRenameTag(oldName: string, newName: string) {
    const name = newName.trim();
    if (name === oldName) return cancel();
    const r = renameTag(deps.getGroups(), oldName, name);
    if (!r.ok) {
      error = r.error;
      render();
      return;
    }
    const n = deps.countMemosWithTag(oldName);
    if (n > 0) {
      if (!deps.confirm(`『${oldName}』を『${name}』に変更します。このタグが付いた${n}件のメモにも反映されます。`)) return;
      if (!(await deps.renameInMemos(oldName, name))) {
        error = "メモへの反映に失敗しました";
        render();
        return;
      }
    }
    selected = selected.map((t) => (sameTag(t, oldName) ? name : t));
    editing = null;
    await commit(r);
  }
  async function doRestore() {
    const { groups, added } = restoreDefaults(deps.getGroups());
    if (await commit({ ok: true, groups })) error = added ? "" : "欠けている初期タグはありません";
    render();
  }

  function render() {
    focusSel = "";
    const head = h("div", "tg-head");
    const toggleBtn = btn(editMode ? "編集を終える" : "タグを編集", editMode ? "primary" : "", () => {
      editMode = !editMode;
      editing = null;
      error = "";
      deps.onEditModeChange?.(editMode);
      render();
    });
    toggleBtn.id = "tag-edit";
    head.append(toggleBtn);
    if (editMode) {
      const reset = btn("初期タグに戻す", "", () => void doRestore(), "欠けている初期タグだけを復元します(自分で追加した分は消えません)");
      reset.id = "tag-reset";
      head.append(reset);
    }
    const body = editMode ? editView() : normalView();
    const err = h("div", "field-error tg-error", error);
    err.id = "tg-error";
    err.setAttribute("role", "alert");
    err.hidden = !error;
    // 編集の画面には、タイトルと、操作の説明(「!」ボタンで開く)を添える
    const top: HTMLElement[] = [];
    if (editMode) {
      const info = makeInfo("タグの編集の説明", "タグもグループも、ドラッグして並べ替えられます。タグは別のグループにも移せます。名前を変えるには、名前をダブルクリックします。「⋮⋮」のつまみにフォーカスすると、矢印キーでも動かせます(タグは←→で並べ替え、↑↓でグループ間。グループは↑↓)。");
      const row = h("div", "title-row");
      row.append(h("strong", "tg-title", "タグの編集"), info.btn);
      top.push(row, info.pop);
    }
    host.replaceChildren(...top, head, ...(editMode ? [err] : []), ...body);
    const target = focusSel || pendingFocus;
    pendingFocus = "";
    if (target) (host.querySelector(target) as HTMLElement | null)?.focus();
  }

  render();

  return {
    setSelected(tags: string[]) {
      selected = [...tags];
      render();
    },
    getSelected: () => [...selected],
    /** 入力欄から追加したタグを選択に加える */
    addSelected(tags: string[]) {
      for (const t of tags) if (!isSelected(t)) selected.push(t);
      deps.onSelectionChange();
      render();
    },
    render,
  };
}
