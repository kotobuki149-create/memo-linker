// 判定対象のメモの選び方(日付の段階・非表示・自動抑制)と、優先順位・上位3件。純粋関数(日付そのものの判定は schedule.test.mjs)
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/rules.ts", "src/candidates.ts", "src/storage.ts"], bundle: true, format: "esm", outdir: ".tmp/rules", logLevel: "silent" });
const { sanitizeSuppressions } = await import("../.tmp/rules/storage.js");
const R = await import("../.tmp/rules/rules.js");
const { selectTargets, rankMatched, labelsFor } = await import("../.tmp/rules/candidates.js");

const NOW = new Date(2026, 11, 16, 10, 30); // 2026-12-16(ローカル)
const memo = (id, tags, extra = {}) => ({ id, title: id, body: "", tags, updatedAt: 0, ...extra });
const ev = (date, extra = {}) => ({ id: "e", title: "予定", date, ...extra });
const ids = (r) => r.map((x) => x.memoId);

test("表示まわりの既定値: 抑制1時間・候補3件(日付に関する数値は schedule.ts)", () => {
  assert.equal(R.RULES.suppressMs, 3_600_000);
  assert.equal(R.RULES.maxCandidates, 3);
  assert.deepEqual(Object.keys(R.RULES).sort(), ["maxCandidates", "suppressMs"], "日付の数値を、ここに置かない");
});

// ---- selectTargets ----
const ctx = (hidden = []) => ({ hidden: new Set(hidden), now: NOW });

test("日付のないメモは、通常の条件(登録3種類以上)", () => {
  const r = selectTargets([memo("a", ["Haskell", "Monad"]), memo("b", ["Haskell", "Monad", "Functor"])], ctx());
  assert.deepEqual(ids(r), ["b"]);
  assert.deepEqual([r[0].need, r[0].tier], [3, "normal"]);
});
test("日付が当日のメモは、登録が1〜2種類でも、1種類の判定ができる", () => {
  const r = selectTargets([memo("a", ["Haskell"], { dates: ["2026-12-16"] })], ctx());
  assert.deepEqual(r.map((x) => [x.memoId, x.need, x.tier]), [["a", 1, "today"]]);
});
test("3日以内は2種類。登録が1種類のメモは、満たせないので対象外", () => {
  const r = selectTargets([memo("two", ["Haskell", "Monad"], { dates: ["2026-12-19"] }), memo("one", ["Haskell"], { dates: ["2026-12-19"] })], ctx());
  assert.deepEqual(r.map((x) => [x.memoId, x.need, x.days]), [["two", 2, 3]]);
});
test("4日以上先・過ぎた日付・完了した日付は、通常の条件に戻る(3種類未満のメモは対象外、3種類以上なら対象のまま)", () => {
  for (const v of [{ dates: ["2026-12-20"] }, { dates: ["2026-12-15"] }, { dates: ["2026-12-16"], doneDates: ["2026-12-16"] }]) {
    const r = selectTargets([memo("two", ["Haskell", "Monad"], v), memo("three", ["a1", "b2", "c3"], v)], ctx());
    assert.deepEqual(r.map((x) => [x.memoId, x.need]), [["three", 3]], JSON.stringify(v));
  }
});
test("毎年の日付も、段階で条件が緩む。緩和は、そのメモの日付だけ。ほかのメモは通常の条件のまま", () => {
  const r = selectTargets([memo("yearly", ["Haskell"], { dates: ["12-16"] }), memo("other", ["Haskell", "Monad"]), memo("legacyEvent", ["Haskell"], { eventId: "e" })], ctx());
  assert.deepEqual(ids(r), ["yearly"], "旧い eventId は、判定に使わない(移行で、日付になっている)");
});

// ---- 非表示(ユーザーによる非表示。再表示するまで有効) ----
test("非表示のメモだけが除かれ、同じタグを持つ別のメモは残る", () => {
  const a = memo("A", ["Haskell", "Monad", "Functor"]);
  const b = memo("B", ["Haskell", "Monad", "Functor"]);
  assert.deepEqual(ids(selectTargets([a, b], ctx(["A"]))), ["B"]);
});
test("非表示のメモは、予定当日でも、タグが増えても、重要度が上がっても、除かれたまま", () => {
  const a = memo("A", ["Haskell"], { dates: ["2026-12-16"] });
  assert.deepEqual(ids(selectTargets([a], ctx())), ["A"], "非表示でなければ、当日は対象");
  assert.deepEqual(ids(selectTargets([a], ctx(["A"]))), []);
  const richer = { ...a, tags: ["Haskell", "Monad", "Functor", "Parsec"], importance: "important" };
  assert.deepEqual(ids(selectTargets([richer], ctx(["A"]))), []);
});
test("再表示すると(非表示の一覧から外すと)、通常の条件に従って、再び対象になる", () => {
  const three = memo("A", ["Haskell", "Monad", "Functor"]);
  const two = memo("T", ["Haskell", "Monad"]);
  assert.deepEqual(ids(selectTargets([three, two], ctx(["A", "T"]))), []);
  assert.deepEqual(ids(selectTargets([three, two], ctx())), ["A"], "3種類のAは戻り、2種類のTは通常の条件に満たないので戻らない");
});
test("入力のメモを書き換えない", () => {
  const ms = [memo("A", ["Haskell", "Monad", "Functor"])];
  const copy = JSON.stringify(ms);
  selectTargets(ms, ctx(["A"]));
  assert.equal(JSON.stringify(ms), copy);
});

// ---- 優先順位と上位N件 ----
const M = (memoId, extra = {}) => ({ memoId, tier: "normal", days: null, important: false, kinds: 3, updatedAt: 0, ...extra });
const order = (list, max) => rankMatched(list, max).map((m) => m.memoId);

test("上位は既定で3件。3件未満なら、あるものだけを返す", () => {
  const five = ["a", "b", "c", "d", "e"].map((id, i) => M(id, { updatedAt: i }));
  assert.equal(rankMatched(five).length, 3);
  assert.deepEqual(order(five.slice(0, 2)), ["b", "a"]);
  assert.deepEqual(order([]), []);
  assert.deepEqual(order(five, 1), ["e"]);
});
test("並び順: 緊急度(当日→3日以内→通常)が最優先", () => {
  const r = order([M("n", { updatedAt: 9 }), M("s", { tier: "soon", days: 2 }), M("t", { tier: "today", days: 0 })]);
  assert.deepEqual(r, ["t", "s", "n"]);
});
test("並び順: 同じ3日以内なら、予定までの日数が近い順", () => {
  assert.deepEqual(order([M("far", { tier: "soon", days: 3 }), M("near", { tier: "soon", days: 1 })]), ["near", "far"]);
});
test("並び順: 重要度は、同じ緊急度の中でだけ効く(重要でも、緊急度が低ければ後ろ)", () => {
  assert.deepEqual(order([M("imp", { important: true }), M("plain")]), ["imp", "plain"]);
  assert.deepEqual(order([M("impNormal", { important: true }), M("todayPlain", { tier: "today", days: 0 })]), ["todayPlain", "impNormal"]);
});
test("並び順: 重要度が同じなら、一致した種類数が多い順、次に更新が新しい順、最後にIDで決まる(毎回同じ並び)", () => {
  assert.deepEqual(order([M("k3", { kinds: 3 }), M("k5", { kinds: 5 })]), ["k5", "k3"]);
  assert.deepEqual(order([M("old", { updatedAt: 1 }), M("new", { updatedAt: 2 })]), ["new", "old"]);
  assert.deepEqual(order([M("b"), M("a")]), ["a", "b"]);
});
test("入力の配列は書き換えない", () => {
  const list = [M("b"), M("a", { important: true })];
  const copy = JSON.stringify(list);
  rankMatched(list);
  assert.equal(JSON.stringify(list), copy);
});
test("非表示のメモは、順位の計算にも3件の枠にも入らない(最優先のメモを非表示にしても、次の3件が出る)", () => {
  const memos = [
    memo("top", ["x1", "x2", "x3"], { dates: ["2026-12-16"], updatedAt: 99 }), // 当日。最優先のはずのメモ
    memo("p", ["p1", "p2", "p3"], { updatedAt: 3 }),
    memo("q", ["q1", "q2", "q3"], { updatedAt: 2 }),
    memo("r", ["r1", "r2", "r3"], { updatedAt: 1 }),
  ];
  const asMatched = (t) => M(t.memoId, { tier: t.tier, days: t.days, updatedAt: t.updatedAt });
  const shownIds = (hidden) => rankMatched(selectTargets(memos, ctx(hidden)).map(asMatched)).map((m) => m.memoId);
  assert.deepEqual(shownIds([]), ["top", "p", "q"]);
  assert.deepEqual(shownIds(["top"]), ["p", "q", "r"], "非表示のメモが枠を占有せず、4番目のメモが繰り上がる");
});

// ---- 自動の再表示抑制(非表示とは別の状態) ----
const T3 = (id, extra = {}) => memo(id, ["Haskell", "Monad", "Functor"], extra);
const sctx = (suppressed, extra = {}) => ({ hidden: new Set(), now: NOW, suppressed: new Map(Object.entries(suppressed)), ...extra });

test("抑制中のメモ(終了時刻が未来)は除かれる。同じタグを持つ別のメモには影響しない(メモ単位)", () => {
  const until = NOW.getTime() + 60_000;
  assert.deepEqual(ids(selectTargets([T3("A"), T3("B")], sctx({ A: until }))), ["B"]);
});
test("抑制は、終了時刻ちょうど(1時間後)から、再び候補になる", () => {
  const t = NOW.getTime();
  assert.deepEqual(ids(selectTargets([T3("A")], sctx({ A: t + 1 }))), []);
  assert.deepEqual(ids(selectTargets([T3("A")], sctx({ A: t }))), ["A"], "終了時刻に達したら候補に戻る");
  assert.deepEqual(ids(selectTargets([T3("A")], sctx({ A: t - 1 }))), ["A"]);
  assert.equal(R.RULES.suppressMs, 60 * 60 * 1000, "1時間");
});
test("keep に入れたメモ(いまのページで表示済み)は、抑制中でも残る。ほかのメモは、除かれたまま", () => {
  const until = NOW.getTime() + 60_000;
  const r = selectTargets([T3("A"), T3("B")], sctx({ A: until, B: until }, { keep: new Set(["A"]) }));
  assert.deepEqual(ids(r), ["A"]);
});
test("非表示と抑制は別の状態: 抑制が終わっても、非表示のメモは戻らない。非表示を解いても、抑制中なら戻らない", () => {
  const t = NOW.getTime();
  assert.deepEqual(ids(selectTargets([T3("A")], sctx({ A: t - 1 }, { hidden: new Set(["A"]) }))), [], "抑制は終了したが、非表示のまま");
  assert.deepEqual(ids(selectTargets([T3("A")], sctx({ A: t + 1 }, { hidden: new Set() }))), [], "非表示を解いても、抑制中は出ない");
  assert.deepEqual(ids(selectTargets([T3("A")], sctx({}, { hidden: new Set() }))), ["A"]);
});
test("抑制は、予定当日でも除かれる(自動の抑制であり、解除は、時間が来るか、ユーザーが解除したとき)", () => {
  const a = memo("A", ["Haskell"], { dates: ["2026-12-16"] });
  const r = selectTargets([a], sctx({ A: NOW.getTime() + 1 }));
  assert.deepEqual(ids(r), []);
});

test("sanitizeSuppressions: 不正な項目と、終了時刻を過ぎたものを捨てる", () => {
  const now = 1000;
  const r = sanitizeSuppressions({ a: 2000, b: 1000, c: 999, d: "x", "": 5000, e: Infinity, f: NaN }, now);
  assert.deepEqual(r, { a: 2000 });
  assert.deepEqual(sanitizeSuppressions([1, 2], now), {});
  assert.deepEqual(sanitizeSuppressions(null, now), {});
});

test("labelsFor: 緊急度と重要度を文字で返す(色に頼らない)", () => {
  assert.deepEqual(labelsFor({ tier: "today", days: 0, important: false }), ["予定当日"]);
  assert.deepEqual(labelsFor({ tier: "soon", days: 2, important: true }), ["予定まであと2日", "重要"]);
  assert.deepEqual(labelsFor({ tier: "normal", days: null, important: false }), []);
});
