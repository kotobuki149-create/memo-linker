// 旧い形式(日付タグと予定が別)から、日付を統合した形式への移行: 非破壊・冪等・失わない
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/migrate.ts", "src/storage.ts"], bundle: true, format: "esm", outdir: ".tmp/migrate", logLevel: "silent" });
const { migrateData, memoIdForEvent, DATA_VERSION } = await import("../.tmp/migrate/migrate.js");
const S = await import("../.tmp/migrate/storage.js");

const memo = (id, extra = {}) => ({ id, title: id, body: "", tags: ["a1", "b2", "c3"], updatedAt: 5, ...extra });
const ev = (id, date, extra = {}) => ({ id, title: "予定" + id, date, ...extra });
const NOW = 1_800_000_000_000;
const run = (memos, events) => migrateData({ memos, events }, NOW);

test("DATA_VERSION は2(日付を統合した形式)", () => assert.equal(DATA_VERSION, 2));

test("予定に紐付いたメモ: 予定の年月日が、単発の日付として加わる。毎年の日付・色・重要度・eventId・タグは、そのまま", () => {
  const m = memo("m", { eventId: "e1", dates: ["12-07"], color: "#c6ef6b", importance: "important" });
  const r = run([m], [ev("e1", "2026-12-20")]);
  assert.equal(r.changed, true);
  assert.deepEqual(r.memos[0].dates, ["12-07", "2026-12-20"]);
  assert.deepEqual([r.memos[0].color, r.memos[0].importance, r.memos[0].eventId, r.memos[0].tags], ["#c6ef6b", "important", "e1", ["a1", "b2", "c3"]]);
  assert.equal(r.memos[0].updatedAt, 5, "更新時刻は変えない");
});
test("完了した予定: その日付が、完了の記録(発生日)になる。未完了なら、記録は作らない", () => {
  const done = run([memo("m", { eventId: "e1" })], [ev("e1", "2026-12-20", { done: true })]);
  assert.deepEqual(done.memos[0].doneDates, ["2026-12-20"]);
  const open = run([memo("m", { eventId: "e1" })], [ev("e1", "2026-12-20")]);
  assert.equal("doneDates" in open.memos[0], false);
});
test("1つの予定に複数のメモ: それぞれに日付が入る", () => {
  const r = run([memo("a", { eventId: "e1" }), memo("b", { eventId: "e1" })], [ev("e1", "2026-12-20")]);
  assert.deepEqual(r.memos.map((m) => m.dates), [["2026-12-20"], ["2026-12-20"]]);
  assert.equal(r.memos.length, 2, "メモは増えない");
});
test("どのメモにも紐付いていない予定は、メモになる(タイトル・日付・完了を引き継ぐ。ID は予定から決まる)", () => {
  const r = run([memo("m")], [ev("e9", "2026-12-25", { done: true })]);
  const added = r.memos.find((m) => m.id === memoIdForEvent("e9"));
  assert.ok(added);
  assert.deepEqual([added.title, added.dates, added.doneDates, added.tags, added.body], ["予定e9", ["2026-12-25"], ["2026-12-25"], [], ""]);
  assert.equal(added.updatedAt, NOW);
  assert.equal(r.memos.length, 2);
});
test("見つからない予定を指すメモは、そのまま(eventId も消さない)。予定のないデータは、変更なし", () => {
  const m = memo("m", { eventId: "gone" });
  const r = run([m], []);
  assert.equal(r.changed, false);
  assert.deepEqual(r.memos, [m]);
});
test("冪等: 2回実行しても、結果は同じ(日付も、メモも、重複しない)", () => {
  const input = { memos: [memo("a", { eventId: "e1" }), memo("b")], events: [ev("e1", "2026-12-20", { done: true }), ev("e2", "2026-12-25")] };
  const once = migrateData(input, NOW);
  const twice = migrateData({ memos: once.memos, events: input.events }, NOW + 999);
  assert.equal(twice.changed, false);
  assert.deepEqual(twice.memos, once.memos);
});
test("入力のメモ・予定は書き換えない", () => {
  const input = { memos: [memo("a", { eventId: "e1" })], events: [ev("e1", "2026-12-20")] };
  const copy = JSON.stringify(input);
  migrateData(input, NOW);
  assert.equal(JSON.stringify(input), copy);
});

// ---- 保存領域での実行(ensureMigrated) ----
function stub(initial) {
  const store = JSON.parse(JSON.stringify(initial));
  const writes = [];
  globalThis.chrome = {
    storage: { local: { get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]])), set: async (o) => (writes.push(Object.keys(o)), Object.assign(store, JSON.parse(JSON.stringify(o)))) } },
  };
  return { store, writes };
}
test("ensureMigrated: 控え(backup_v1)を残してから移行し、バージョンを記録する。元の予定(events)は消さない", async () => {
  const { store, writes } = stub({ memos: [memo("a", { eventId: "e1", dates: ["12-07"] })], events: [ev("e1", "2026-12-20"), ev("e2", "2026-12-25")] });
  assert.equal(await S.ensureMigrated(NOW), true);
  assert.equal(writes.length, 1, "1回の保存で、すべて書く");
  assert.equal(store.dataVersion, 2);
  assert.deepEqual(store.backup_v1.memos, [memo("a", { eventId: "e1", dates: ["12-07"] })], "移行前のメモの写し");
  assert.equal(store.backup_v1.events.length, 2);
  assert.deepEqual(store.memos[0].dates, ["12-07", "2026-12-20"]);
  assert.ok(store.memos.some((m) => m.id === memoIdForEvent("e2")), "紐付けのない予定がメモになる");
  assert.equal(store.events.length, 2, "元の予定のデータは、残す");
});
test("ensureMigrated: 移行ずみなら何もしない。2回目は書き込まない", async () => {
  const { writes } = stub({ memos: [memo("a")], events: [] });
  assert.equal(await S.ensureMigrated(NOW), true);
  assert.equal(await S.ensureMigrated(NOW), false);
  assert.equal(writes.length, 1);
  const done = stub({ memos: [memo("a")], dataVersion: 2 });
  assert.equal(await S.ensureMigrated(NOW), false);
  assert.equal(done.writes.length, 0);
});
test("ensureMigrated: データが空でも、エラーなくバージョンだけ記録する(控えは作らない)", async () => {
  const { store } = stub({});
  assert.equal(await S.ensureMigrated(NOW), true);
  assert.equal(store.dataVersion, 2);
  assert.equal("backup_v1" in store, false);
  assert.equal("memos" in store, false);
  delete globalThis.chrome;
});
