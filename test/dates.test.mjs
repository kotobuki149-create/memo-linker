import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/dates.ts", "src/match.ts"], bundle: true, format: "esm", outdir: ".tmp/dates", logLevel: "silent" });
const { findDates } = await import("../.tmp/dates/dates.js");
const { findRanges, buildDateIndex } = await import("../.tmp/dates/match.js");
const keys = (t) => findDates(t).map((h) => h.key);

test("年付きの数字表記", () => {
  assert.deepEqual(keys("開催は2026/12/27です"), ["12-27"]);
  assert.deepEqual(keys("2026-12-27"), ["12-27"]);
  assert.deepEqual(keys("2026.1.5"), ["01-05"]);
});
test("年なしスラッシュ表記は対象外(分数・スコアとの混同回避)", () => {
  assert.deepEqual(keys("12/27"), []);
  assert.deepEqual(keys("1/2と3/4、スコアは2/3"), []);
});
test("URLのパス中の日付は対象外", () => {
  assert.deepEqual(keys("https://example.com/news/2026/12/27/article"), []);
});
test("日本語表記(全角数字も)", () => {
  assert.deepEqual(keys("12月27日"), ["12-27"]);
  assert.deepEqual(keys("2026年12月27日"), ["12-27"]);
  assert.deepEqual(keys("１２月２７日"), ["12-27"]);
  const h = findDates("2026年12月27日")[0];
  assert.equal(h.start, 0);
  assert.equal(h.end, 11);
});
test("英語表記", () => {
  for (const t of ["Dec 27", "Dec. 27", "December 27th", "27 Dec", "27th December", "27th of December"]) {
    assert.deepEqual(keys(t), ["12-27"], t);
  }
  assert.deepEqual(keys("Dec 2026"), []);
  assert.deepEqual(keys("27 Marketing"), []);
});
test("存在しない日付は無視、うるう日は有効", () => {
  assert.deepEqual(keys("2026-02-30"), []);
  assert.deepEqual(keys("13月5日"), []);
  assert.deepEqual(keys("2024/2/29"), ["02-29"]);
  assert.deepEqual(keys("version 1.2.3"), []);
});
test("日付とタグが重なると1つにまとまり、今日フラグが立つ", () => {
  const memos = [
    { id: "a", title: "", body: "", tags: [], dates: ["12-27"], updatedAt: 0 },
    { id: "b", title: "", body: "", tags: ["27日"], updatedAt: 0 },
  ];
  const entries = [{ tag: "27日", memoIds: ["b"] }];
  const r = findRanges("12月27日", entries, buildDateIndex(memos), "12-27");
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].memoIds.sort(), ["a", "b"]);
  assert.equal(r[0].today, true);
  assert.equal(findRanges("12月27日", entries, buildDateIndex(memos), "01-01")[0].today, false);
});
