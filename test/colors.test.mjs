// マーカーの色の決め方(純粋関数)と、設定の保存(統合して保存。旧い形式も読める)
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/colors.ts", "src/storage.ts"], bundle: true, format: "esm", outdir: ".tmp/colors", logLevel: "silent" });
const C = await import("../.tmp/colors/colors.js");
const S = await import("../.tmp/colors/storage.js");

test("コントラスト比: 黒と白は約21、同じ色は1、不正な色は0", () => {
  assert.ok(Math.abs(C.contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.equal(C.contrastRatio("#abcdef", "#abcdef"), 1);
  assert.equal(C.contrastRatio("red", "#ffffff"), 0);
});

test("自動配色の初期色は、マーカーの文字色に対して、どれも読みやすい(コントラスト比7以上)。通常は従来の黄", () => {
  assert.equal(C.DEFAULT_TIER_COLORS.normal, "#fff176");
  for (const [tier, color] of Object.entries(C.DEFAULT_TIER_COLORS)) {
    assert.ok(C.contrastRatio(color, C.MARKER_TEXT_COLOR) >= 7, `${tier} ${color}`);
  }
  assert.equal(C.MIN_CONTRAST, 4.5);
  assert.ok(C.contrastRatio("#222222", C.MARKER_TEXT_COLOR) < C.MIN_CONTRAST, "暗い色は、警告の対象");
});

const TC = { normal: "#111111", soon: "#222222", today: "#333333" };

test("markerColor: 保存された色(手動・既存メモの色)は、どの配色でも、どの段階でも、そのまま", () => {
  for (const mode of ["auto", "manual"]) for (const tier of ["normal", "soon", "today", undefined]) {
    assert.equal(C.markerColor({ color: "#ABCDEF" }, tier, mode, TC, "#000000"), "#ABCDEF", `${mode}/${tier}`);
  }
});
test("markerColor: 色が未設定のメモは、自動配色なら緊急度の色、手動配色なら既定の色", () => {
  assert.equal(C.markerColor({}, "today", "auto", TC, "#fallb0"), "#333333");
  assert.equal(C.markerColor({}, "soon", "auto", TC, "#fallb0"), "#222222");
  assert.equal(C.markerColor({}, "normal", "auto", TC, "#fallb0"), "#111111");
  assert.equal(C.markerColor({}, undefined, "auto", TC, "#fallb0"), "#111111", "予定がなければ通常");
  assert.equal(C.markerColor({}, "today", "manual", TC, "#abcdef"), "#abcdef");
  assert.equal(C.markerColor(undefined, "today", "manual", TC, "#abcdef"), "#abcdef");
});
test("markerColor: 不正な色が保存されていても、未設定として扱う", () => {
  assert.equal(C.markerColor({ color: "red" }, "today", "auto", TC, "#abcdef"), "#333333");
  assert.equal(C.markerColor({ color: "#12345" }, "today", "manual", TC, "#abcdef"), "#abcdef");
});
test("markerColor: 同じ入力には、いつも同じ色(ページを開くたびに変わらない)", () => {
  const a = Array.from({ length: 5 }, () => C.markerColor({}, "soon", "auto", TC, "#abcdef"));
  assert.equal(new Set(a).size, 1);
});

test("sanitizeTierColors: 不正な項目は初期色になる", () => {
  assert.deepEqual(C.sanitizeTierColors({ normal: "#aabbcc", soon: "x", today: 5 }), { normal: "#aabbcc", soon: C.DEFAULT_TIER_COLORS.soon, today: C.DEFAULT_TIER_COLORS.today });
  assert.deepEqual(C.sanitizeTierColors(null), C.DEFAULT_TIER_COLORS);
});

// ---- 設定の保存 ----
test("sanitizeSettings: 保存がなければ初期値(自動配色・通常のマーカー・初期パレット)", () => {
  const s = S.sanitizeSettings(undefined);
  assert.deepEqual([s.colorMode, s.markerStyle], ["auto", "normal"]);
  assert.deepEqual(s.palette, S.DEFAULT_PALETTE);
  assert.deepEqual(s.tierColors, C.DEFAULT_TIER_COLORS);
});
test("sanitizeSettings: 旧い形式({ palette } だけ)も、そのまま読める。不正な値は初期値に戻す", () => {
  const old = S.sanitizeSettings({ palette: ["#aabbcc", "#ddeeff"] });
  assert.deepEqual(old.palette, ["#aabbcc", "#ddeeff"]);
  assert.equal(old.colorMode, "auto");
  const bad = S.sanitizeSettings({ palette: ["x"], colorMode: "zzz", markerStyle: 3, tierColors: "q" });
  assert.deepEqual([bad.colorMode, bad.markerStyle], ["auto", "normal"]);
  assert.deepEqual(bad.palette, S.DEFAULT_PALETTE);
  assert.equal(S.sanitizeSettings({ markerStyle: "off", colorMode: "manual" }).markerStyle, "off");
  assert.equal(S.sanitizeSettings({ markerStyle: "subtle" }).markerStyle, "subtle");
});
test("saveSettings: 変えた項目だけを統合して保存する(パレットを保存しても、ほかの設定を消さない)", async () => {
  const store = {};
  globalThis.chrome = { storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, JSON.parse(JSON.stringify(o))) } } };
  await S.saveSettings({ markerStyle: "off", colorMode: "manual" });
  await S.savePalette(["#aabbcc"]); // 以前は、設定ぜんぶを上書きしていた
  assert.deepEqual(store.settings, { markerStyle: "off", colorMode: "manual", palette: ["#aabbcc"] });
  const loaded = await S.loadSettings();
  assert.deepEqual([loaded.markerStyle, loaded.colorMode, loaded.palette], ["off", "manual", ["#aabbcc"]]);
  assert.deepEqual(await S.loadPalette(), ["#aabbcc"]);
  delete globalThis.chrome;
});
