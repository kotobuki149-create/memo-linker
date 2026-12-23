// メモ単位のタグ判定(純粋関数): 3タグ以上のメモだけが対象、表示条件(異なるタグ2種類以上)、密度、最大2箇所
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/density.ts"], bundle: true, format: "esm", outfile: ".tmp/density/density.js", logLevel: "silent" });
const { buildMemoTags, selectForMemo, analyzeMemo, MIN_MEMO_TAGS, MIN_MEMO_KINDS, DENSITY_RADIUS } = await import("../.tmp/density/density.js");

const memo = (id, tags, extra = {}) => ({ id, title: id, body: "", tags, updatedAt: 0, ...extra });
const hit = (tag, pos) => ({ tag, pos, end: pos + tag.length });
const pick = (hits, need = 2) => selectForMemo(hits, need).map((i) => hits[i]).sort((a, b) => a.pos - b.pos).map((h) => `${h.tag}@${h.pos}`);

test("既定値(通常時): 3タグ以上・3種類以上・前後200文字", () => {
  assert.equal(MIN_MEMO_TAGS, 3);
  assert.equal(MIN_MEMO_KINDS, 3);
  assert.equal(DENSITY_RADIUS, 200);
});

// ---- 判定対象のメモ ----
test("異なる有効なタグが3種類以上のメモだけが、判定対象になる", () => {
  const r = buildMemoTags([memo("a", ["Haskell", "Monad", "Functor"]), memo("b", ["Python", "機械学習"]), memo("c", [])]);
  assert.deepEqual(r.map((x) => x.memoId), ["a"]);
});
test("同じタグ(大文字小文字違い・前後の空白違い)は1種類と数える", () => {
  assert.deepEqual(buildMemoTags([memo("a", ["Haskell", "haskell", " HASKELL ", "Monad"])]), []);
  const r = buildMemoTags([memo("a", ["Haskell", "haskell", "Monad", "Functor"])]);
  assert.deepEqual(r[0].tags, ["haskell", "monad", "functor"]);
});
test("2文字未満のタグは数えない。日付タグも数えない", () => {
  assert.deepEqual(buildMemoTags([memo("a", ["あ", "い", "うえ", "おか"])]), []);
  assert.deepEqual(buildMemoTags([memo("a", ["ab", "cd"], { dates: ["12-07", "12-08"] })]), []);
});
test("メモごとに別々の集合になる(他のメモのタグは合算しない)", () => {
  const r = buildMemoTags([memo("a", ["Haskell", "Monad", "Functor"]), memo("b", ["Python", "機械学習", "ニューラルネットワーク"])]);
  assert.deepEqual(r.map((x) => [x.memoId, x.tags.length]), [["a", 3], ["b", 3]]);
  assert.ok(!r[0].tags.includes("python"));
});

// ---- 表示条件 ----
test("必要な種類数(need)以上の異なるタグがあれば表示対象、足りなければ対象外", () => {
  const two = [hit("a", 0), hit("b", 5000)];
  assert.deepEqual(pick(two, 2), ["a@0", "b@5000"], "離れていても、ページ全体で need 種類あれば条件を満たす");
  assert.deepEqual(pick(two, 3), [], "通常時の3種類には足りない");
  assert.deepEqual(pick([...two, hit("c", 9000)], 3), ["a@0", "b@5000", "c@9000"]);
  assert.deepEqual(pick([hit("a", 0)], 1), ["a@0"], "当日(need=1)は、1種類で足りる");
  assert.deepEqual(pick([hit("a", 0)], 2), []);
});
test("同じタグは何回出ても1種類(大量に出ても条件は満たさない)", () => {
  const many = Array.from({ length: 50 }, (_, i) => hit("a", i * 10));
  assert.deepEqual(selectForMemo(many), []);
});

// ---- 密度(種類数) ----
test("密度は出現回数ではなく種類数: 同じタグが密集しても、異なるタグが近い方が優先される", () => {
  // a が 0・10・20 に密集(種類は a だけ)。b と近い a は 5000 の1つだけ。上位2つは、b に近い 5000 と、同点なら先頭
  const hits = [hit("a", 0), hit("a", 10), hit("a", 20), hit("a", 5000), hit("b", 5100)];
  assert.deepEqual(pick(hits), ["a@0", "a@5000", "b@5100"].sort((x, y) => Number(x.split("@")[1]) - Number(y.split("@")[1])));
});
test("同点なら、ページの先頭側を優先する。同じタグは最大2箇所", () => {
  const hits = [hit("a", 0), hit("a", 1000), hit("a", 2000), hit("a", 3000), hit("b", 9000)];
  assert.deepEqual(pick(hits), ["a@0", "a@1000", "b@9000"]);
});
test("密度が高い箇所が、先頭側の孤立した箇所より優先される", () => {
  const hits = [hit("a", 0), hit("a", 5000), hit("a", 10000), hit("b", 10100), hit("c", 10150)];
  assert.deepEqual(pick(hits), ["a@0", "a@10000", "b@10100", "c@10150"], "a は、c・b と近い 10000 を優先し、残りの1つは先頭の 0");
});
test("窓の境界: 前後200文字を含む。201文字は含まない", () => {
  const near = [hit("a", 0), hit("a", 5000), hit("a", 10000), hit("b", 10200)];
  assert.deepEqual(pick(near), ["a@0", "a@10000", "b@10200"], "ちょうど200文字離れた b は、窓に入る");
  const far = [hit("a", 0), hit("a", 5000), hit("a", 10000), hit("b", 10201)];
  assert.deepEqual(pick(far), ["a@0", "a@5000", "b@10201"], "201文字離れると窓に入らず、同点なので先頭側の2つ");
});

// ---- 入れ子 ----
test("より長いタグに完全に含まれる出現は、種類数に数えない(1語で2種類としない)", () => {
  const nested = [hit("機械学習", 0), { tag: "学習", pos: 2, end: 4 }];
  assert.deepEqual(selectForMemo(nested), [], "1語しかないので、1種類");
  const withOther = [...nested, hit("x1", 3000)];
  assert.deepEqual(pick(withOther), ["機械学習@0", "x1@3000"], "含まれる側(学習)は選ばない");
});

test("入力の hits は書き換えない。戻り値は hits の添字", () => {
  const hits = [hit("b", 50), hit("a", 0)];
  const copy = JSON.stringify(hits);
  const r = selectForMemo(hits, 2);
  assert.equal(JSON.stringify(hits), copy);
  assert.deepEqual([...r].sort(), [0, 1]);
});

// ---- 予定に応じた必要な一致数(need)と、一致した種類数 ----
test("buildMemoTags: 必要な一致数(needOf)に登録タグが足りないメモは除く。省略すると通常時の3種類", () => {
  const one = memo("one", ["Haskell"]);
  const three = memo("three", ["Haskell", "Monad", "Functor"]);
  assert.deepEqual(buildMemoTags([one, three]).map((x) => x.memoId), ["three"]);
  const needOf = (m) => (m.id === "one" ? { need: 1, tier: "today", days: 0 } : { need: 3, tier: "normal", days: null });
  const r = buildMemoTags([one, three], needOf);
  assert.deepEqual(r.map((x) => [x.memoId, x.need, x.tier]), [["one", 1, "today"], ["three", 3, "normal"]]);
});
test("analyzeMemo: 条件を満たさなくても、一致した種類数(入れ子を除く)を返す", () => {
  const r = analyzeMemo([hit("a", 0), hit("a", 50)], 3);
  assert.deepEqual(r, { chosen: [], kinds: 1 });
  const ok = analyzeMemo([hit("a", 0), hit("b", 10), hit("c", 20), hit("c", 30)], 3);
  assert.equal(ok.kinds, 3);
  assert.equal(ok.chosen.length, 4, "a・b は1つずつ、c は最大2箇所");
});
