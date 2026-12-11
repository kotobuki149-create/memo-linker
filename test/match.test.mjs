import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/match.ts"], bundle: true, format: "esm", outfile: ".tmp/match.mjs", logLevel: "silent" });
const { buildTagEntries, findRanges, MIN_TAG_LEN, MAX_PER_TAG } = await import("../.tmp/match.mjs");

const memo = (id, tags) => ({ id, title: id, body: "", tags, updatedAt: 0 });

test("タグを含む語の一部にも反応する", () => {
  const r = findRanges("これは機械学習入門です", buildTagEntries([memo("a", ["機械学習"])]));
  assert.deepEqual(r, [{ start: 3, end: 7, memoIds: ["a"], tags: ["機械学習"] }]);
});
test("同じタグを持つ複数メモは選択肢になる", () => {
  const r = findRanges("Haskell", buildTagEntries([memo("a", ["Haskell"]), memo("b", ["Haskell"])]));
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].memoIds.sort(), ["a", "b"]);
});
test("重なるタグは1つにまとめ、両方のメモを選択肢にする", () => {
  const r = findRanges("機械学習", buildTagEntries([memo("a", ["機械学習"]), memo("b", ["学習"])]));
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].memoIds.sort(), ["a", "b"]);
  assert.equal(r[0].start, 0);
  assert.equal(r[0].end, 4);
});
test("英字は大文字小文字を区別しない", () => {
  const r = findRanges("I like HASKELL", buildTagEntries([memo("a", ["haskell"])]));
  assert.deepEqual(r, [{ start: 7, end: 14, memoIds: ["a"], tags: ["haskell"] }]);
});
test("一致しなければ空", () => {
  assert.deepEqual(findRanges("関係ない文章", buildTagEntries([memo("a", ["機械学習"])])), []);
});
test("空タグは無視される", () => {
  assert.deepEqual(buildTagEntries([memo("a", ["", "  "])]), []);
});

// ---- R3: 短いタグの無効化と1ページあたりの上限 ----
test("R3: 2文字未満のタグは無効", () => {
  assert.equal(MIN_TAG_LEN, 2);
  assert.deepEqual(buildTagEntries([memo("a", ["あ", "a"])]), []);
  assert.equal(buildTagEntries([memo("a", ["ab"])]).length, 1);
  assert.deepEqual(findRanges("あいうあ aaa", buildTagEntries([memo("a", ["あ"])])), []);
});
test("R3: 絵文字などサロゲートペア1文字のタグも無効", () => {
  assert.deepEqual(buildTagEntries([memo("a", ["😀"])]), []);
});
test("R3: 同じタグは上限を超えた分に反応しない", () => {
  const text = "ab ".repeat(MAX_PER_TAG + 5);
  const r = findRanges(text, buildTagEntries([memo("a", ["ab"])]), undefined, undefined, new Map());
  assert.equal(r.length, MAX_PER_TAG);
});
test("R3: 上限はテキストをまたいで数える", () => {
  const entries = buildTagEntries([memo("a", ["ab"])]);
  const counts = new Map();
  let total = 0;
  for (let i = 0; i < 30; i++) total += findRanges("ab ab", entries, undefined, undefined, counts).length;
  assert.equal(total, MAX_PER_TAG);
});
test("R3: 上限はタグごと(別のタグには影響しない)", () => {
  const entries = buildTagEntries([memo("a", ["ab"]), memo("b", ["cd"])]);
  const counts = new Map([["ab", MAX_PER_TAG]]);
  const r = findRanges("ab cd", entries, undefined, undefined, counts);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].tags, ["cd"]);
});
