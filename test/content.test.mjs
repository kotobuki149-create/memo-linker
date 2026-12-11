// R1・R2・R3 を jsdom 上の実DOMで確かめる(content.ts をそのまま読み込む)
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

await build({ entryPoints: ["src/content.ts"], bundle: true, format: "iife", outfile: ".tmp/content.js", logLevel: "silent" });
const { readFile } = await import("node:fs/promises");
const code = await readFile(".tmp/content.js", "utf8");

const memos = [
  { id: "m1", title: "メモ1", body: "", tags: ["Haskell"], updatedAt: 1 },
  { id: "m2", title: "メモ2", body: "", tags: ["ab"], updatedAt: 2 },
  { id: "m3", title: "短い", body: "", tags: ["a"], updatedAt: 3 },
];

async function setup(html, memoList = memos, now = null) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: "outside-only", pretendToBeVisual: true });
  const sent = [];
  dom.window.chrome = {
    storage: { local: { get: async () => ({ memos: memoList }) }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async (m) => void sent.push(m) },
  };
  // 日付をまたぐ動作を確かめるため、ページ内の Date を差し替えられるようにする
  dom.window.__now = now;
  dom.window.eval(`(() => {
    const Real = Date;
    globalThis.Date = class extends Real {
      constructor(...a) { a.length ? super(...a) : super(window.__now ?? Real.now()); }
      static now() { return window.__now ?? Real.now(); }
    };
  })()`);
  dom.window.eval(code);
  await new Promise((r) => setTimeout(r, 50)); // refresh() の完了待ち
  return { dom, sent, doc: dom.window.document };
}
const click = (dom, el, init = {}) => {
  const ev = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  el.dispatchEvent(ev);
  return ev;
};

test("R1: リンクの外のハイライトは通常クリックでメモを開く", async () => {
  const { dom, sent, doc } = await setup("<p>I like Haskell.</p>");
  const ev = click(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: "open-memo", id: "m1" }]); // jsdom側で作られた値なので JSON 経由で比較
});
test("R1: リンクの中は通常クリックでメモを開かず、リンクの動作を妨げない", async () => {
  const { dom, sent, doc } = await setup('<a href="#x">Haskell入門</a>');
  const ev = click(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, false);
  assert.equal(sent.length, 0);
});
test("R1: リンクの中でもCtrlクリックならメモを開く", async () => {
  const { dom, sent, doc } = await setup('<a href="#x">Haskell入門</a>');
  const ev = click(dom, doc.querySelector(".memo-linker-hl"), { ctrlKey: true });
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: "open-memo", id: "m1" }]); // jsdom側で作られた値なので JSON 経由で比較
});
test("R1: ボタンの中も通常クリックでは動作を妨げない", async () => {
  const { dom, sent, doc } = await setup("<button>Haskellを見る</button>");
  const ev = click(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, false);
  assert.equal(sent.length, 0);
});
test("R1: リンクの中の中クリックはブラウザ標準に任せる", async () => {
  const { dom, sent, doc } = await setup('<a href="#x">Haskell入門</a>');
  const ev = new dom.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
  doc.querySelector(".memo-linker-hl").dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(sent.length, 0);
});

const rightClick = (dom, el) => {
  const ev = new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  el.dispatchEvent(ev);
  return ev;
};
test("R2: 文字を選択していなければ独自メニューを出す", async () => {
  const { dom, doc } = await setup("<p>I like Haskell.</p>");
  const ev = rightClick(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, true);
  assert.ok(doc.getElementById("memo-linker-chooser"));
});
test("R2: 文字を選択しているときはブラウザ標準のメニューを優先する", async () => {
  const { dom, doc } = await setup("<p>I like Haskell.</p>");
  const hl = doc.querySelector(".memo-linker-hl");
  const range = doc.createRange();
  range.selectNodeContents(hl);
  dom.window.getSelection().removeAllRanges();
  dom.window.getSelection().addRange(range);
  const ev = rightClick(dom, hl);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(doc.getElementById("memo-linker-chooser"), null);
});

test("R3: 1文字のタグ(a)はハイライトされず、2文字のタグ(ab)だけが反応する", async () => {
  const { doc } = await setup("<p>a banana ab</p>");
  const hl = [...doc.querySelectorAll(".memo-linker-hl")];
  assert.deepEqual(hl.map((e) => e.textContent), ["ab"]);
});
test("R3: 同じタグは1ページ20箇所で打ち切る(複数の段落をまたいでも)", async () => {
  const html = Array.from({ length: 30 }, () => "<p>ab</p>").join("");
  const { doc } = await setup(html);
  assert.equal(doc.querySelectorAll(".memo-linker-hl").length, 20);
});

// ---- R4: 重なったときの色は、最後に更新したメモの色 ----
test("R4: 複数メモが重なる箇所は、最後に更新したメモの色になる", async () => {
  const list = [
    { id: "old", title: "古い", body: "", tags: ["abc"], updatedAt: 1, color: "#ff0000" },
    { id: "new", title: "新しい", body: "", tags: ["bcd"], updatedAt: 9, color: "#00ff00" },
    { id: "mid", title: "中間", body: "", tags: ["xyz"], updatedAt: 5, color: "#0000ff" },
  ];
  const { doc } = await setup("<p>abcd</p>", list);
  const hl = doc.querySelectorAll(".memo-linker-hl");
  assert.equal(hl.length, 1);
  assert.equal(hl[0].style.getPropertyValue("--ml-c"), "#00ff00");
});
test("R4: 更新時刻が同じなら、先に並んだメモの色になる", async () => {
  const list = [
    { id: "a", title: "A", body: "", tags: ["abc"], updatedAt: 3, color: "#ff0000" },
    { id: "b", title: "B", body: "", tags: ["bcd"], updatedAt: 3, color: "#00ff00" },
  ];
  const { doc } = await setup("<p>abcd</p>", list);
  assert.equal(doc.querySelector(".memo-linker-hl").style.getPropertyValue("--ml-c"), "#ff0000");
});

// ---- C2: タブが表示状態に戻ったとき、日付が変わっていれば「今日」の強調を付け直す ----
const dateMemos = [
  { id: "d1", title: "7日", body: "", tags: [], updatedAt: 1, dates: ["12-07"] },
  { id: "d2", title: "8日", body: "", tags: [], updatedAt: 2, dates: ["12-08"] },
];
const todayTexts = (doc) => [...doc.querySelectorAll(".memo-linker-today")].map((e) => e.textContent);
const tick = () => new Promise((r) => setTimeout(r, 60));

test("C2: 日付をまたいだあとタブに戻ると、強調する日付が切り替わる", async () => {
  const { dom, doc } = await setup("<p>12月7日と12月8日</p>", dateMemos, new Date(2026, 11, 7, 23, 50).getTime());
  assert.deepEqual(todayTexts(doc), ["12月7日"]);
  dom.window.__now = new Date(2026, 11, 8, 8, 0).getTime();
  doc.dispatchEvent(new dom.window.Event("visibilitychange"));
  await tick();
  assert.deepEqual(todayTexts(doc), ["12月8日"]);
});
test("C2: 日付が変わっていなければ、作り直さない(ハイライトのspanがそのまま残る)", async () => {
  const { dom, doc } = await setup("<p>12月7日</p>", dateMemos, new Date(2026, 11, 7, 10, 0).getTime());
  const before = doc.querySelector(".memo-linker-hl");
  doc.dispatchEvent(new dom.window.Event("visibilitychange"));
  await tick();
  assert.equal(doc.querySelector(".memo-linker-hl"), before);
});
