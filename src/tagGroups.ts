import { MIN_TAG_LEN, tagLength } from "./match";

/** タグ候補のグループ。メモにタグを付けるとき、ここから選べる */
export interface TagGroup {
  id: string;
  name: string;
  tags: string[];
}

export const TAG_GROUPS_KEY = "tagGroups";
export const MAX_GROUP_NAME = 20;
export const MAX_TAG_NAME = 50;
/** メモに付いているが、どのグループにもないタグを集めて表示するときの見出し */
export const UNGROUPED_NAME = "自分で追加したタグ";
/** 非表示にしたタグを入れておく、特別なグループ。候補としては出ないが、メモに付いたタグはそのまま残る */
export const HIDDEN_ID = "hidden";
export const HIDDEN_NAME = "非表示のタグ";

/** 初期タグ(8グループ41語)。一般の方が日常で使う言葉。編集・削除・追加ができる */
export const DEFAULT_TAG_GROUPS: TagGroup[] = [
  { id: "money", name: "お金・買い物", tags: ["買い物", "セール", "クーポン", "お金", "節約", "税金"] },
  { id: "food", name: "食", tags: ["レシピ", "料理", "カフェ", "グルメ"] },
  { id: "travel", name: "旅行・おでかけ", tags: ["旅行", "観光", "ホテル", "温泉", "イベント"] },
  { id: "health", name: "健康", tags: ["健康", "運動", "睡眠", "ダイエット", "病院"] },
  { id: "work", name: "仕事・学び", tags: ["仕事", "転職", "資格", "勉強", "受験"] },
  { id: "home", name: "暮らし", tags: ["引っ越し", "家電", "掃除", "防災", "育児", "ペット"] },
  { id: "hobby", name: "趣味・娯楽", tags: ["映画", "音楽", "小説", "漫画", "ゲーム", "写真", "スポーツ"] },
  { id: "digital", name: "デジタル", tags: ["パソコン", "スマホ", "アプリ"] },
];

export const cloneGroups = (g: TagGroup[]): TagGroup[] => g.map((x) => ({ ...x, tags: [...x.tags] }));
export const defaultGroups = (): TagGroup[] => cloneGroups(DEFAULT_TAG_GROUPS);

/** タグの同一判定。ページ内の照合は英字の大文字小文字を区別しないので、ここでもそろえる */
export const sameTag = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export const isHiddenGroup = (g: TagGroup): boolean => g.id === HIDDEN_ID;
export const visibleGroups = (groups: TagGroup[]): TagGroup[] => groups.filter((g) => !isHiddenGroup(g));
export const hiddenTags = (groups: TagGroup[]): string[] => groups.find(isHiddenGroup)?.tags ?? [];

/** 「非表示のタグ」グループは、中身があるときだけ、いつも末尾に置く */
export function normalizeGroups(groups: TagGroup[]): TagGroup[] {
  const c = cloneGroups(groups);
  const hid = c.filter(isHiddenGroup).flatMap((g) => g.tags);
  const vis = c.filter((g) => !isHiddenGroup(g));
  return hid.length ? [...vis, { id: HIDDEN_ID, name: HIDDEN_NAME, tags: [...new Set(hid)] }] : vis;
}

export type Result = { ok: true; groups: TagGroup[] } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });
const done = (groups: TagGroup[]): Result => ({ ok: true, groups: normalizeGroups(groups) });

const allTags = (groups: TagGroup[]) => groups.flatMap((g) => g.tags);

/** タグ名の検査。問題がなければ null、あればその理由。名前変更のときは変更前の名前を ignore に渡す */
export function tagNameError(name: string, groups: TagGroup[], ignore?: string): string | null {
  const t = name.trim();
  if (!t) return "タグの名前を入力してください";
  if (/[,、\n]/.test(t)) return "タグの名前にカンマや改行は使えません";
  if (tagLength(t) < MIN_TAG_LEN) return `『${t}』は${MIN_TAG_LEN}文字未満のため無効です。${MIN_TAG_LEN}文字以上にしてください`;
  if (tagLength(t) > MAX_TAG_NAME) return `タグの名前は${MAX_TAG_NAME}文字までです`;
  if (allTags(groups).some((x) => sameTag(x, t) && !(ignore !== undefined && sameTag(x, ignore)))) return `『${t}』はすでにあります`;
  return null;
}

export function groupNameError(name: string, groups: TagGroup[], ignoreId?: string): string | null {
  const n = name.trim();
  if (!n) return "グループの名前を入力してください";
  if ([...n].length > MAX_GROUP_NAME) return `グループの名前は${MAX_GROUP_NAME}文字までです`;
  if (n === UNGROUPED_NAME || n === HIDDEN_NAME) return `『${n}』は自動で作られるグループの名前です`;
  if (groups.some((g) => g.id !== ignoreId && g.name.toLowerCase() === n.toLowerCase())) return `グループ『${n}』はすでにあります`;
  return null;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function addTag(groups: TagGroup[], groupId: string, name: string): Result {
  const err0 = groups.some((g) => g.id === groupId);
  if (!err0) return fail("グループが見つかりません");
  const err = tagNameError(name, groups);
  if (err) return fail(err);
  const c = cloneGroups(groups);
  c.find((g) => g.id === groupId)!.tags.push(name.trim());
  return done(c);
}

export function removeTag(groups: TagGroup[], groupId: string, name: string): Result {
  const c = cloneGroups(groups);
  const g = c.find((x) => x.id === groupId);
  if (!g) return fail("グループが見つかりません");
  g.tags = g.tags.filter((t) => t !== name);
  return done(c);
}

export function renameTag(groups: TagGroup[], oldName: string, newName: string): Result {
  const err = tagNameError(newName, groups, oldName);
  if (err) return fail(err);
  const c = cloneGroups(groups);
  const g = c.find((x) => x.tags.includes(oldName));
  if (!g) return fail("タグが見つかりません");
  g.tags[g.tags.indexOf(oldName)] = newName.trim();
  return done(c);
}

/**
 * ドラッグ&ドロップでタグを動かす。index は「動かすタグを抜いたあとの並び」での差し込み位置。
 * 別のグループへの移動、「非表示のタグ」への移動、グループにない語(自分で追加したタグ)の取り込みもここで行う。
 */
export function moveTagTo(groups: TagGroup[], name: string, toGroupId: string, index: number): Result {
  const c = cloneGroups(groups);
  let to = c.find((g) => g.id === toGroupId);
  if (!to) {
    if (toGroupId !== HIDDEN_ID) return fail("グループが見つかりません");
    to = { id: HIDDEN_ID, name: HIDDEN_NAME, tags: [] };
    c.push(to);
  }
  const from = c.find((g) => g.tags.includes(name));
  if (from) {
    from.tags = from.tags.filter((t) => t !== name);
  } else {
    const err = tagNameError(name, groups);
    if (err) return fail(err);
  }
  to.tags.splice(clamp(index, 0, to.tags.length), 0, name.trim());
  return done(c);
}

export function addGroup(groups: TagGroup[], name: string, id: string): Result {
  const err = groupNameError(name, groups);
  if (err) return fail(err);
  return done([...cloneGroups(groups), { id, name: name.trim(), tags: [] }]);
}

export function renameGroup(groups: TagGroup[], id: string, name: string): Result {
  if (id === HIDDEN_ID) return fail(`『${HIDDEN_NAME}』の名前は変えられません`);
  const err = groupNameError(name, groups, id);
  if (err) return fail(err);
  const c = cloneGroups(groups);
  const g = c.find((x) => x.id === id);
  if (!g) return fail("グループが見つかりません");
  g.name = name.trim();
  return done(c);
}

export const removeGroup = (groups: TagGroup[], id: string): Result =>
  id === HIDDEN_ID ? fail(`『${HIDDEN_NAME}』は削除できません(中のタグは、ひとつずつ削除できます)`) : done(cloneGroups(groups).filter((g) => g.id !== id));

/** ドラッグ&ドロップでグループを動かす。index は、動かすグループを抜いたあとの、表示中のグループの並びでの位置 */
export function moveGroupTo(groups: TagGroup[], id: string, index: number): Result {
  if (id === HIDDEN_ID) return fail(`『${HIDDEN_NAME}』は移動できません`);
  const c = cloneGroups(groups);
  const g = c.find((x) => x.id === id);
  if (!g) return fail("グループが見つかりません");
  const rest = c.filter((x) => !isHiddenGroup(x) && x.id !== id);
  rest.splice(clamp(index, 0, rest.length), 0, g);
  return done([...rest, ...c.filter(isHiddenGroup)]);
}

/** 「初期タグに戻す」: 欠けている初期のグループとタグだけを足す。自分で追加した分や並び順は変えない */
export function restoreDefaults(groups: TagGroup[], defaults: TagGroup[] = DEFAULT_TAG_GROUPS): { groups: TagGroup[]; added: number } {
  const c = cloneGroups(groups);
  let added = 0;
  for (const d of defaults) {
    let g = c.find((x) => x.id === d.id) ?? c.find((x) => x.name === d.name);
    if (!g) {
      g = { id: d.id, name: d.name, tags: [] };
      c.push(g);
    }
    for (const t of d.tags) {
      if (!allTags(c).some((x) => sameTag(x, t))) {
        g.tags.push(t);
        added++;
      }
    }
  }
  return { groups: normalizeGroups(c), added };
}

/** 取り込み用の統合: 同じ名前のグループにはない語だけを足し、新しいグループは末尾に足す。いまある内容は消さない */
export function mergeGroups(current: TagGroup[], incoming: TagGroup[], newId: () => string = () => crypto.randomUUID()): TagGroup[] {
  const c = cloneGroups(current);
  for (const inc of incoming) {
    const hid = inc.id === HIDDEN_ID || inc.name === HIDDEN_NAME;
    let g = hid ? c.find(isHiddenGroup) : c.find((x) => x.name.toLowerCase() === inc.name.toLowerCase());
    if (!g) {
      g = hid ? { id: HIDDEN_ID, name: HIDDEN_NAME, tags: [] } : { id: c.some((x) => x.id === inc.id) ? newId() : inc.id, name: inc.name, tags: [] };
      c.push(g);
    }
    for (const t of inc.tags) if (!allTags(c).some((x) => sameTag(x, t))) g.tags.push(t);
  }
  return normalizeGroups(c);
}

/** 保存データや取り込んだデータを、安全な形に整える(不正な項目は捨て、重複や長すぎる名前も直す) */
export function sanitizeGroups(raw: unknown, newId: () => string = () => crypto.randomUUID()): TagGroup[] {
  if (!Array.isArray(raw)) return [];
  const out: TagGroup[] = [];
  const seenIds = new Set<string>([HIDDEN_ID]);
  for (const r of raw as Partial<TagGroup>[]) {
    if (!r || typeof r.name !== "string") continue;
    const name = r.name.trim();
    if (!name || [...name].length > MAX_GROUP_NAME || name === UNGROUPED_NAME) continue;
    const tagsIn = Array.isArray(r.tags) ? r.tags : [];
    if (r.id === HIDDEN_ID || name === HIDDEN_NAME) {
      // 「非表示のタグ」は1つにまとめる
      let h = out.find(isHiddenGroup);
      if (!h) out.push((h = { id: HIDDEN_ID, name: HIDDEN_NAME, tags: [] }));
      for (const t of tagsIn) if (typeof t === "string" && tagNameError(t.trim(), out) === null) h.tags.push(t.trim());
      continue;
    }
    if (out.some((g) => g.name.toLowerCase() === name.toLowerCase())) continue;
    const id = typeof r.id === "string" && r.id && !seenIds.has(r.id) ? r.id : newId();
    seenIds.add(id);
    const g: TagGroup = { id, name, tags: [] };
    for (const t of tagsIn) {
      if (typeof t !== "string") continue;
      const tt = t.trim();
      if (tagNameError(tt, [...out, g]) === null) g.tags.push(tt);
    }
    out.push(g);
  }
  return normalizeGroups(out);
}

/** どのグループにもないタグ(自分で追加したタグ)。重複は除き、名前順 */
export function ungroupedTags(groups: TagGroup[], used: string[]): string[] {
  const inGroups = allTags(groups);
  const seen: string[] = [];
  for (const t of used) if (!inGroups.some((x) => sameTag(x, t)) && !seen.some((x) => sameTag(x, t))) seen.push(t);
  return seen.sort((a, b) => a.localeCompare(b, "ja"));
}
