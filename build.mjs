import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

mkdirSync("dist", { recursive: true });
await build({
  entryPoints: ["src/content.ts", "src/background.ts", "src/memos.ts"],
  bundle: true,
  format: "iife",
  target: "es2020",
  outdir: "dist",
});
cpSync("manifest.json", "dist/manifest.json");
cpSync("src/memos.html", "dist/memos.html");
// サイドパネル用の画面は、メモ管理画面と同じHTML・同じスクリプトで、<body class="panel"> だけが違う
const page = readFileSync("src/memos.html", "utf8");
if (!page.includes("<body>")) throw new Error("src/memos.html に <body> がありません");
writeFileSync("dist/panel.html", page.replace("<body>", '<body class="panel">'));
cpSync("src/content.css", "dist/content.css");
console.log("built -> dist/");
