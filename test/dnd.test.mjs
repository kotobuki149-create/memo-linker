// ドラッグ&ドロップの「どこに差し込むか」の計算
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/dnd.ts"], bundle: true, format: "esm", outfile: ".tmp/dnd/dnd.js", logLevel: "silent" });
const { insertIndexFlow, insertIndexColumn } = await import("../.tmp/dnd/dnd.js");

// 1行目: 0〜2番目(幅80・間隔100)、2行目: 3〜4番目
const flow = [0, 1, 2].map((i) => ({ left: i * 100, top: 0, width: 80, height: 30 })).concat([0, 1].map((i) => ({ left: i * 100, top: 40, width: 80, height: 30 })));

test("折り返す並び: 要素の左半分なら、その要素の前に入る", () => {
  assert.equal(insertIndexFlow(flow, 10, 15), 0);
  assert.equal(insertIndexFlow(flow, 110, 15), 1);
  assert.equal(insertIndexFlow(flow, 110, 55), 4);
});
test("折り返す並び: 要素の右半分なら、その次に入る", () => {
  assert.equal(insertIndexFlow(flow, 70, 15), 1);
  assert.equal(insertIndexFlow(flow, 270, 15), 3, "1行目の最後の右半分は、2行目の先頭の前(=1行目の末尾)");
});
test("折り返す並び: 行の間・最後の要素の右・何もない並び", () => {
  assert.equal(insertIndexFlow(flow, 500, 15), 3, "1行目の右の余白は、1行目の末尾");
  assert.equal(insertIndexFlow(flow, 5, 35), 3, "行の間(2行目の上)は、2行目の先頭の前");
  assert.equal(insertIndexFlow(flow, 500, 55), 5, "最後の要素より後ろは末尾");
  assert.equal(insertIndexFlow([], 10, 10), 0);
});
test("縦の並び: 要素の上半分なら前、下半分なら後ろ", () => {
  const col = [0, 1, 2].map((i) => ({ left: 0, top: i * 100, width: 300, height: 80 }));
  assert.equal(insertIndexColumn(col, 10), 0);
  assert.equal(insertIndexColumn(col, 60), 1);
  assert.equal(insertIndexColumn(col, 150), 2);
  assert.equal(insertIndexColumn(col, 999), 3);
  assert.equal(insertIndexColumn([], 5), 0);
});
