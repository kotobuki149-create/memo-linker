// タグ候補(初期タグ・編集・統合)のデータ操作
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/tagGroups.ts"], bundle: true, format: "esm", outfile: ".tmp/tg/tagGroups.js", logLevel: "silent" });
const T = await import("../.tmp/tg/tagGroups.js");

const names = (g) => g.map((x) => x.name);
const tagsOf = (g, id) => g.find((x) => x.id === id).tags;
let n = 0;
const nid = () => "new" + ++n;

test("初期タグは8グループ41語で、すべて2文字以上、重複がない", () => {
  const g = T.defaultGroups();
  assert.equal(g.length, 8);
  const all = g.flatMap((x) => x.tags);
  assert.equal(all.length, 41);
  assert.ok(all.every((t) => [...t].length >= 2));
  assert.equal(new Set(all.map((t) => t.toLowerCase())).size, all.length);
  assert.deepEqual(names(g), ["お金・買い物", "食", "旅行・おでかけ", "健康", "仕事・学び", "暮らし", "趣味・娯楽", "デジタル"]);
});

test("初期タグを複製して変更しても、元の初期タグは変わらない", () => {
  const g = T.defaultGroups();
  g[0].tags.push("追加語");
  assert.ok(!T.DEFAULT_TAG_GROUPS[0].tags.includes("追加語"));
});

test("タグ名の検査: 空・カンマ・1文字・長すぎ・重複", () => {
  const g = T.defaultGroups();
  assert.match(T.tagNameError("", g), /入力してください/);
  assert.match(T.tagNameError("a,b", g), /カンマ/);
  assert.match(T.tagNameError("あ", g), /2文字未満/);
  assert.match(T.tagNameError("あ".repeat(51), g), /50文字/);
  assert.match(T.tagNameError("旅行", g), /すでにあります/);
  assert.equal(T.tagNameError("引越し先", g), null);
  assert.equal(T.tagNameError("旅行", g, "旅行"), null, "自分自身への変更は重複扱いにしない");
});

test("英字の重複は大文字小文字を区別しない(ページ内の照合と同じ)", () => {
  const g = [{ id: "a", name: "G", tags: ["Haskell"] }];
  assert.match(T.tagNameError("haskell", g), /すでにあります/);
});

test("名前変更で、他のタグと同じ名前にはできない", () => {
  const r = T.renameTag(T.defaultGroups(), "料理", "旅行");
  assert.equal(r.ok, false);
});

test("「初期タグに戻す」: 欠けた初期タグだけを足し、自分で追加した分や並びは変えない", () => {
  let g = T.defaultGroups();
  g = T.removeTag(g, "food", "カフェ").groups;
  g = T.removeGroup(g, "digital").groups;
  g = T.addTag(g, "food", "ラーメン").groups;
  const { groups, added } = T.restoreDefaults(g);
  assert.equal(added, 4); // カフェ + デジタルの3語
  assert.ok(tagsOf(groups, "food").includes("カフェ") && tagsOf(groups, "food").includes("ラーメン"));
  assert.deepEqual(tagsOf(groups, "digital"), ["パソコン", "スマホ", "アプリ"]);
  assert.equal(T.restoreDefaults(groups).added, 0, "もう欠けていなければ何も足さない");
});

test("「初期タグに戻す」: 別のグループに移した初期タグは、重複させない", () => {
  let g = T.defaultGroups();
  g = T.removeTag(g, "food", "カフェ").groups;
  g = T.addTag(g, "travel", "カフェ").groups; // 旅行のグループへ移した
  const { groups, added } = T.restoreDefaults(g);
  assert.equal(added, 0);
  assert.ok(!tagsOf(groups, "food").includes("カフェ"));
});

test("統合: 同じ名前のグループにはない語だけを足し、新しいグループは末尾に足す。いまの内容は消えない", () => {
  const cur = [{ id: "a", name: "食", tags: ["レシピ"] }];
  const inc = [
    { id: "b", name: "食", tags: ["レシピ", "弁当"] },
    { id: "a", name: "家族", tags: ["子ども"] }, // id が衝突 → 振り直される
  ];
  const m = T.mergeGroups(cur, inc, () => "fresh");
  assert.deepEqual(m.map((g) => [g.id, g.name, g.tags]), [["a", "食", ["レシピ", "弁当"]], ["fresh", "家族", ["子ども"]]]);
});

test("保存データの整理: 不正な項目・重複・長すぎる名前を捨てる", () => {
  const raw = [
    { id: "a", name: "食", tags: ["レシピ", "レシピ", "あ", 5, "a,b", "x".repeat(60)] },
    { id: "a", name: "旅", tags: ["旅行"] }, // id 重複 → 振り直し
    { name: "食", tags: ["別"] }, // 同名グループは捨てる
    { name: "", tags: [] },
    null,
    { name: T.UNGROUPED_NAME, tags: [] },
    { name: "あ".repeat(21), tags: [] },
  ];
  const g = T.sanitizeGroups(raw, nid);
  assert.deepEqual(g.map((x) => x.name), ["食", "旅"]);
  assert.deepEqual(g[0].tags, ["レシピ"]);
  assert.notEqual(g[1].id, "a");
  assert.deepEqual(T.sanitizeGroups("bad"), []);
});

test("自分で追加したタグ: どのグループにもないタグだけを、重複なく名前順に返す", () => {
  const g = T.defaultGroups();
  assert.deepEqual(T.ungroupedTags(g, ["旅行", "引っ越し先", "ねこ", "ねこ", "RUST", "rust"]), ["RUST", "ねこ", "引っ越し先"].sort((a, b) => a.localeCompare(b, "ja")));
});

test("タグの追加・削除・名前変更", () => {
  let g = T.defaultGroups();
  let r = T.addTag(g, "food", "ラーメン");
  assert.ok(r.ok);
  g = r.groups;
  assert.equal(tagsOf(g, "food").at(-1), "ラーメン");
  r = T.renameTag(g, "ラーメン", "ラーメン屋");
  assert.ok(r.ok);
  g = r.groups;
  assert.ok(tagsOf(g, "food").includes("ラーメン屋") && !tagsOf(g, "food").includes("ラーメン"));
  g = T.removeTag(g, "food", "ラーメン屋").groups;
  assert.ok(!tagsOf(g, "food").includes("ラーメン屋"));
  assert.equal(T.addTag(g, "nope", "ああ").ok, false);
  assert.equal(T.addTag(g, "food", "旅行").ok, false, "別のグループにある語は重複");
});

test("グループの追加・名前変更・削除と、名前の検査", () => {
  let g = T.defaultGroups();
  let r = T.addGroup(g, "家族", "fam");
  assert.ok(r.ok);
  g = r.groups;
  assert.equal(g.at(-1).id, "fam");
  assert.equal(T.addGroup(g, "家族", "x").ok, false, "同名は不可");
  assert.equal(T.addGroup(g, "", "x").ok, false);
  assert.equal(T.addGroup(g, "あ".repeat(21), "x").ok, false);
  assert.equal(T.addGroup(g, T.UNGROUPED_NAME, "x").ok, false, "自動グループの名前は使えない");
  assert.equal(T.addGroup(g, T.HIDDEN_NAME, "x").ok, false, "「非表示のタグ」の名前は使えない");
  g = T.renameGroup(g, "fam", "ご家族").groups;
  assert.equal(g.at(-1).name, "ご家族");
  g = T.removeGroup(g, "fam").groups;
  assert.ok(!g.some((x) => x.id === "fam"));
});

// ---- ドラッグ&ドロップによる移動 ----
test("moveTagTo: 同じグループ内で並べ替える(index は、動かすタグを抜いたあとの位置)", () => {
  let g = T.defaultGroups(); // 食: レシピ 料理 カフェ グルメ
  g = T.moveTagTo(T.defaultGroups(), "グルメ", "food", 0).groups;
  assert.deepEqual(tagsOf(g, "food"), ["グルメ", "レシピ", "料理", "カフェ"]);
  g = T.moveTagTo(T.defaultGroups(), "レシピ", "food", 3).groups;
  assert.deepEqual(tagsOf(g, "food"), ["料理", "カフェ", "グルメ", "レシピ"]);
  g = T.moveTagTo(T.defaultGroups(), "料理", "food", 1).groups; // 抜いた「レシピ カフェ グルメ」の1番目 = 元の位置
  assert.deepEqual(tagsOf(g, "food"), ["レシピ", "料理", "カフェ", "グルメ"]);
  assert.deepEqual(T.moveTagTo(T.defaultGroups(), "料理", "food", 99).groups.find((x) => x.id === "food").tags.at(-1), "料理", "大きすぎる位置は末尾");
});

test("moveTagTo: 別のグループへ移せる(元のグループからは消える)", () => {
  const g = T.moveTagTo(T.defaultGroups(), "カフェ", "travel", 1).groups;
  assert.deepEqual(tagsOf(g, "travel").slice(0, 3), ["旅行", "カフェ", "観光"]);
  assert.ok(!tagsOf(g, "food").includes("カフェ"));
  assert.equal(g.flatMap((x) => x.tags).length, 41, "増えも減りもしない");
});

test("moveTagTo: 「非表示のタグ」へ移すと、グループが末尾にでき、出せば空のグループは消える", () => {
  let g = T.moveTagTo(T.defaultGroups(), "セール", T.HIDDEN_ID, 0).groups;
  assert.equal(g.at(-1).id, T.HIDDEN_ID);
  assert.equal(g.at(-1).name, T.HIDDEN_NAME);
  assert.deepEqual(g.at(-1).tags, ["セール"]);
  assert.ok(!tagsOf(g, "money").includes("セール"));
  assert.deepEqual(T.hiddenTags(g), ["セール"]);
  assert.ok(T.visibleGroups(g).every((x) => x.id !== T.HIDDEN_ID));
  g = T.moveTagTo(g, "セール", "money", 0).groups; // 出して戻す
  assert.equal(tagsOf(g, "money")[0], "セール");
  assert.ok(!g.some((x) => x.id === T.HIDDEN_ID), "空になった「非表示のタグ」は残さない");
});

test("moveTagTo: 自分で追加したタグ(どのグループにもない語)をグループに入れられる。無効な語は入れない", () => {
  const g = T.defaultGroups();
  const r = T.moveTagTo(g, "ねこ", "home", 0);
  assert.ok(r.ok);
  assert.equal(tagsOf(r.groups, "home")[0], "ねこ");
  assert.equal(T.moveTagTo(g, "あ", "home", 0).ok, false, "2文字未満");
  assert.equal(T.moveTagTo(g, "ねこ", "nope", 0).ok, false, "存在しないグループ");
});

test("addGroup・restoreDefaults・mergeGroups のあとも、「非表示のタグ」は末尾にある", () => {
  let g = T.moveTagTo(T.defaultGroups(), "セール", T.HIDDEN_ID, 0).groups;
  g = T.addGroup(g, "家族", "fam").groups;
  assert.deepEqual([g.at(-2).id, g.at(-1).id], ["fam", T.HIDDEN_ID]);
  g = T.removeGroup(g, "digital").groups;
  const r = T.restoreDefaults(g);
  assert.equal(r.groups.at(-1).id, T.HIDDEN_ID);
  assert.ok(!tagsOf(r.groups, "money").includes("セール"), "非表示にしたタグを、初期タグとして復元しない");
  assert.equal(r.added, 3, "消したグループの3語だけ");
  const m = T.mergeGroups(r.groups, [{ id: "z", name: "新", tags: ["新語"] }], () => "fresh");
  assert.equal(m.at(-1).id, T.HIDDEN_ID);
});

test("moveGroupTo: グループを並べ替える。「非表示のタグ」は動かせず、いつも末尾", () => {
  let g = T.moveTagTo(T.defaultGroups(), "セール", T.HIDDEN_ID, 0).groups;
  g = T.moveGroupTo(g, "digital", 0).groups;
  assert.deepEqual(g.slice(0, 2).map((x) => x.id), ["digital", "money"]);
  g = T.moveGroupTo(g, "digital", 99).groups;
  assert.deepEqual(g.slice(-2).map((x) => x.id), ["digital", T.HIDDEN_ID], "末尾に置いても、非表示は最後");
  assert.equal(T.moveGroupTo(g, T.HIDDEN_ID, 0).ok, false);
  assert.equal(T.moveGroupTo(g, "nope", 0).ok, false);
});

test("「非表示のタグ」の削除・名前変更はできない", () => {
  const g = T.moveTagTo(T.defaultGroups(), "セール", T.HIDDEN_ID, 0).groups;
  assert.equal(T.removeGroup(g, T.HIDDEN_ID).ok, false);
  assert.equal(T.renameGroup(g, T.HIDDEN_ID, "別名").ok, false);
});

test("非表示にしたタグと同じ名前は、追加できない。自分で追加したタグにも出ない", () => {
  const g = T.moveTagTo(T.defaultGroups(), "セール", T.HIDDEN_ID, 0).groups;
  assert.match(T.tagNameError("セール", g), /すでにあります/);
  assert.deepEqual(T.ungroupedTags(g, ["セール", "ねこ"]), ["ねこ"]);
});

test("保存データの整理: 「非表示のタグ」は1つにまとまり、名前とIDが固定され、末尾に来る", () => {
  const raw = [
    { id: "h1", name: T.HIDDEN_NAME, tags: ["セール"] },
    { id: "a", name: "食", tags: ["レシピ", "セール"] }, // 非表示側にあるので重複として捨てる
    { id: T.HIDDEN_ID, name: "別の名前", tags: ["クーポン", "クーポン"] },
  ];
  const g = T.sanitizeGroups(raw, nid);
  assert.deepEqual(g.map((x) => x.id), ["a", T.HIDDEN_ID]);
  assert.deepEqual(g[0].tags, ["レシピ"]);
  assert.deepEqual(g[1].tags, ["セール", "クーポン"]);
  assert.equal(g[1].name, T.HIDDEN_NAME);
  assert.deepEqual(T.sanitizeGroups([{ id: T.HIDDEN_ID, name: T.HIDDEN_NAME, tags: [] }]), [], "空なら残さない");
});

test("統合: 取り込んだ「非表示のタグ」は、いまの「非表示のタグ」に足される", () => {
  const cur = T.moveTagTo([{ id: "a", name: "食", tags: ["レシピ", "料理"] }], "料理", T.HIDDEN_ID, 0).groups;
  const inc = [{ id: "q", name: "食", tags: ["レシピ"] }, { id: T.HIDDEN_ID, name: T.HIDDEN_NAME, tags: ["弁当", "料理"] }];
  const m = T.mergeGroups(cur, inc, () => "fresh");
  assert.deepEqual(m.map((x) => [x.id, x.tags]), [["a", ["レシピ"]], [T.HIDDEN_ID, ["料理", "弁当"]]]);
});
