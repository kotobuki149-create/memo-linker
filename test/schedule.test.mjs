// 日付・期限の判定(schedule.ts): 日付の形式、次の発生日、段階、完了、ページ上の日付文字への反応、文言の生成、設定の差し替え
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readdir, readFile } from "node:fs/promises";

await build({ entryPoints: ["src/schedule.ts"], bundle: true, format: "esm", outdir: ".tmp/schedule", logLevel: "silent" });
const S = await import("../.tmp/schedule/schedule.js");

const NOW = new Date(2026, 11, 16, 10, 30); // 2026-12-16(ローカル)
const memo = (dates, doneDates) => ({ dates, ...(doneDates ? { doneDates } : {}) });
const tier = (dates, doneDates, now = NOW, cfg) => S.scheduleOf(memo(dates, doneDates), now, cfg);

test("既定値(いまの仕様): 当日1・3日以内2・通常3、3日以内", () => {
  assert.deepEqual({ ...S.DEFAULT_SCHEDULE.kinds }, { today: 1, soon: 2, normal: 3 });
  assert.equal(S.DEFAULT_SCHEDULE.soonDays, 3);
  assert.deepEqual([S.requiredKinds("today"), S.requiredKinds("soon"), S.requiredKinds("normal")], [1, 2, 3]);
});

// ---- 日付の形式 ----
test("日付の形式: 毎年(MM-DD)と単発(YYYY-MM-DD)。存在しない日付は無効、02-29 は毎年として有効", () => {
  for (const ok of ["12-07", "02-29", "2026-12-20", "2024-02-29"]) assert.equal(S.isValidDateEntry(ok), true, ok);
  for (const bad of ["13-01", "02-30", "2026-02-30", "2025-02-29", "2026/12/20", "12-7", "", "abc", 5, null]) assert.equal(S.isValidDateEntry(bad), false, String(bad));
  assert.equal(S.isYearly("12-07"), true);
  assert.equal(S.isYearly("2026-12-07"), false);
});
test("normalizeDates / normalizeDoneDates: 不正な項目と重複を捨てる。順番は保つ", () => {
  assert.deepEqual(S.normalizeDates(["12-07", "x", "2026-12-20", "12-07", "2026-02-30", 3]), ["12-07", "2026-12-20"]);
  assert.deepEqual(S.normalizeDates("bad"), []);
  assert.deepEqual(S.normalizeDoneDates(["2026-12-16", "12-07", "2026-12-16", "x"]), ["2026-12-16"], "完了の記録は、年月日だけ");
});

// ---- 日数 ----
test("daysUntil: ローカルの日付で数える(時刻に関わらず同じ日は0)。不正は null", () => {
  assert.equal(S.daysUntil("2026-12-16", NOW), 0);
  assert.equal(S.daysUntil("2026-12-16", new Date(2026, 11, 16, 0, 0)), 0);
  assert.equal(S.daysUntil("2026-12-16", new Date(2026, 11, 16, 23, 59)), 0);
  assert.equal(S.daysUntil("2026-12-19", NOW), 3);
  assert.equal(S.daysUntil("2026-12-15", NOW), -1);
  assert.equal(S.daysUntil("2027-01-01", new Date(2026, 11, 31, 12, 0)), 1, "年をまたぐ");
  assert.equal(S.daysUntil("2026-02-30", NOW), null);
});

// ---- 次の発生日 ----
test("nextOccurrence: 単発はその日付自身(過ぎていても)。毎年は、今日以降で最も近い日", () => {
  assert.equal(S.nextOccurrence("2026-12-01", NOW), "2026-12-01");
  assert.equal(S.nextOccurrence("12-16", NOW), "2026-12-16", "今日は今年");
  assert.equal(S.nextOccurrence("12-20", NOW), "2026-12-20");
  assert.equal(S.nextOccurrence("12-15", NOW), "2027-12-15", "今年は過ぎた → 来年");
  assert.equal(S.nextOccurrence("13-01", NOW), null);
});
test("閏日(02-29)の毎年の日付: 閏年でない年は、設定の日(既定は02-28)として扱う", () => {
  const n = new Date(2026, 1, 20); // 2026年は閏年でない
  assert.equal(S.nextOccurrence("02-29", n), "2026-02-28");
  assert.equal(S.nextOccurrence("02-29", new Date(2027, 2, 1)), "2028-02-29", "次の閏年は、そのまま");
  assert.equal(S.nextOccurrence("02-29", n, { ...S.DEFAULT_SCHEDULE, leapDayFallback: "03-01" }), "2026-03-01", "設定で変えられる");
});
test("occursOn: カレンダーに出す日(単発はその日、毎年はその月日)", () => {
  assert.equal(S.occursOn("2026-12-20", "2026-12-20"), true);
  assert.equal(S.occursOn("2026-12-20", "2027-12-20"), false);
  assert.equal(S.occursOn("12-20", "2027-12-20"), true);
  assert.equal(S.occursOn("12-20", "2027-12-21"), false);
  assert.equal(S.occursOn("02-29", "2026-02-28"), true, "閏年でない年は、02-28");
  assert.equal(S.occursOn("02-29", "2028-02-29"), true);
  assert.equal(S.memoOccursOn({ dates: ["12-20", "2026-01-05"] }, "2026-01-05"), true);
  assert.equal(S.memoOccursOn({}, "2026-01-05"), false);
});

// ---- 段階 ----
test("scheduleOf(単発): 当日=today、翌日〜3日後=soon、4日後=normal、昨日以前=normal(失効)", () => {
  assert.deepEqual(tier(["2026-12-16"]), { tier: "today", days: 0, date: "2026-12-16" });
  assert.deepEqual(tier(["2026-12-17"]), { tier: "soon", days: 1, date: "2026-12-17" });
  assert.equal(tier(["2026-12-19"]).tier, "soon");
  assert.equal(tier(["2026-12-20"]).tier, "normal");
  assert.equal(tier(["2026-12-15"]).tier, "normal");
});
test("scheduleOf(毎年): 次の発生日で決まる。今日は当日。今年が過ぎていれば、来年(通常)", () => {
  assert.equal(tier(["12-16"]).tier, "today");
  assert.equal(tier(["12-18"]).tier, "soon");
  assert.equal(tier(["12-15"]).tier, "normal");
  assert.equal(tier(["01-01"], undefined, new Date(2026, 11, 30)).tier, "soon", "年をまたぐ: 来年の1月1日は、あと2日");
});
test("scheduleOf(完了): 完了した発生日は、通常に戻る。毎年の日付は、その年の分だけ。翌年の発生日は、また有効", () => {
  assert.equal(tier(["2026-12-16"], ["2026-12-16"]).tier, "normal");
  assert.equal(tier(["12-16"], ["2026-12-16"]).tier, "normal", "今年の分は完了");
  assert.equal(tier(["12-16"], ["2025-12-16"]).tier, "today", "去年の完了は、今年に影響しない");
  assert.equal(tier(["12-16"], ["2026-12-16"], new Date(2027, 11, 15, 9, 0)).tier, "soon", "翌年は、完了していない発生日として、また有効");
});
test("scheduleOf(複数の日付): 完了していない、過ぎていない発生日のうち、最も近いもので決める。1つだけ完了しても、残りで決まる", () => {
  assert.equal(tier(["2026-12-16", "2026-12-18"]).tier, "today");
  const r = tier(["2026-12-16", "2026-12-18"], ["2026-12-16"]);
  assert.deepEqual([r.tier, r.date], ["soon", "2026-12-18"], "当日の分だけを完了 → 残りの3日以内で決まる");
  assert.equal(tier(["2026-12-15", "2026-12-30"]).tier, "normal", "過ぎたものは無視。残りは遠い");
  assert.equal(tier([]).tier, "normal");
  assert.equal(tier(undefined).tier, "normal");
});

// ---- ページ上の日付の文字への反応 ----
test("pageDateKeys: 毎年の日付はいつも。単発の日付は、当日と3日以内のときだけ(完了・過ぎたものは対象外)", () => {
  const keys = (dates, done) => S.pageDateKeys(memo(dates, done), NOW).sort();
  assert.deepEqual(keys(["12-07"]), ["12-07"]);
  assert.deepEqual(keys(["2026-12-16", "2026-12-19", "2026-12-20", "2026-12-15"]), ["12-16", "12-19"]);
  assert.deepEqual(keys(["2026-12-18"], ["2026-12-18"]), [], "完了した単発は反応しない");
  assert.deepEqual(keys(["12-07"], ["2026-12-07"]), ["12-07"], "毎年の日付は、完了していても反応する(これまでの日付タグの動作)");
});

// ---- 完了の記録 ----
test("markDone / unmarkDone: 発生日を足す・外す。古い記録(保持日数より前)は整理する", () => {
  assert.deepEqual(S.markDone([], "2026-12-16", NOW), ["2026-12-16"]);
  assert.deepEqual(S.markDone(["2026-12-16"], "2026-12-16", NOW), ["2026-12-16"], "重複しない");
  const old = S.markDone(["2024-01-01", "2026-12-01"], "2026-12-16", NOW);
  assert.deepEqual(old, ["2026-12-01", "2026-12-16"], "保持日数より古い記録は、整理される");
  assert.deepEqual(S.unmarkDone(["2026-12-01", "2026-12-16"], "2026-12-16"), ["2026-12-01"]);
});

// ---- 文言 ----
test("文言: 段階のラベル・状態・見出し", () => {
  assert.equal(S.tierLabel("today", 0), "予定当日");
  assert.equal(S.tierLabel("soon", 2), "予定まであと2日");
  assert.equal(S.tierLabel("normal", null), "");
  assert.equal(S.stateText("2026-12-16", [], NOW), "当日");
  assert.equal(S.stateText("2026-12-18", [], NOW), "あと2日");
  assert.equal(S.stateText("2026-12-15", [], NOW), "期限切れ");
  assert.equal(S.stateText("2026-12-18", ["2026-12-18"], NOW), "完了");
  assert.equal(S.stateText("12-07", [], NOW), "あと356日", "毎年の日付は、次の発生日(来年)で見る");
  assert.equal(S.entryLabel("12-07"), "毎年 12月7日");
  assert.equal(S.entryLabel("2026-12-20"), "2026年12月20日");
});

// ---- 設定の差し替え(将来、仕様を変えるときは、設定だけを変える) ----
test("設定を差し替えると、判定も説明文も、設定に従って変わる(数値が各所に固定されていない)", () => {
  const cfg = { ...S.DEFAULT_SCHEDULE, soonDays: 5, kinds: { today: 2, soon: 3, normal: 4 } };
  assert.equal(tier(["2026-12-21"], undefined, NOW, cfg).tier, "soon", "5日後は、設定の5日以内");
  assert.equal(tier(["2026-12-21"]).tier, "normal", "既定では4日以上先");
  assert.equal(S.requiredKinds("today", cfg), 2);
  assert.equal(S.tierForDays(5, cfg), "soon");
  assert.equal(S.tierForDays(6, cfg), "normal");
  const text = S.helpText(cfg);
  assert.match(text, /当日は2種類、5日以内は3種類、それ以外は通常の4種類/);
  assert.match(S.helpText(), /当日は1種類、3日以内は2種類、それ以外は通常の3種類/);
  assert.equal(S.soonLabel(cfg), "期限が近い(5日以内)");
  const only = { ...S.DEFAULT_SCHEDULE, pageDates: { yearly: false, onceTiers: ["today", "soon", "normal"] } };
  assert.deepEqual(S.pageDateKeys(memo(["12-07", "2026-12-30"]), NOW, only), ["12-30"], "ページの日付への反応の条件も、設定で変えられる");
});

// ---- 日付・期限のロジックが、schedule.ts に閉じていること ----
test("日付・期限の計算と、段階ごとの数値が、schedule.ts 以外に書かれていない", async () => {
  const dir = new URL("../src/", import.meta.url);
  const forbidden = [
    [/Date\.UTC/, "日付の計算"],
    [/86_?400_?000/, "1日のミリ秒"],
    [/soonDays/, "3日以内の日数"],
    [/kinds\s*:\s*\{/, "段階ごとの一致数"],
    [/\.kinds\.(today|soon|normal)/, "段階ごとの一致数の参照"],
    [/[0-9]+日以内/, "『N日以内』の固定の文言"],
  ];
  const found = [];
  for (const f of await readdir(dir)) {
    if (f === "schedule.ts" || !/\.(ts|html|css)$/.test(f)) continue;
    const text = await readFile(new URL(f, dir), "utf8");
    for (const [re, label] of forbidden) if (re.test(text)) found.push(`${f}: ${label}`);
  }
  assert.deepEqual(found, []);
});
