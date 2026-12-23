import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/extract.ts"], bundle: true, format: "esm", outfile: ".tmp/extract.mjs", logLevel: "silent" });
const { extractCandidates } = await import("../.tmp/extract.mjs");
const words = (t) => extractCandidates(t).candidates;

test("要件の例文", () => {
  assert.deepEqual(words("ハミルトニアンを導出するためにルジャンドル変換を使う。Haskellで解析力学の計算を試した。"),
    ["ハミルトニアン", "導出", "ルジャンドル変換", "Haskell", "解析力学", "計算"]);
});
test("結合語と記号", () => {
  assert.deepEqual(words("量子コンピュータと情報理論、Web開発、C++とC#、C言語、2次元と3D"),
    ["量子コンピュータ", "情報理論", "Web開発", "C++", "C#", "C言語", "2次元", "3D"]);
});
test("重複・URL・数量・1文字を除く", () => {
  assert.deepEqual(words("TypeScript typescript https://example.com/a/b 12月25日 100 A 本"), ["TypeScript"]);
});
test("上限を超えたら全体を停止", () => {
  const t = (n) => Array.from({ length: n }, (_, i) => "word" + i).join(" ");
  assert.equal(words(t(10)).length, 10);
  assert.deepEqual(extractCandidates(t(11)), { tooLong: true, candidates: [] });
});
