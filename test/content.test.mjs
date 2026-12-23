// R1〜R4・メモ単位のタグ判定(M系)・吹き出しを、jsdom 上の実DOMで確かめる(content.ts をそのまま読み込む)
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

await build({ entryPoints: ["src/content.ts"], bundle: true, format: "iife", outfile: ".tmp/content.js", logLevel: "silent" });
const { readFile } = await import("node:fs/promises");
const code = await readFile(".tmp/content.js", "utf8");

const memos = [
  { id: "m1", title: "メモ1", body: "", tags: ["Haskell", "Monad", "Functor"], updatedAt: 1 },
  { id: "m2", title: "メモ2", body: "", tags: ["ab", "cd", "ef"], updatedAt: 2 },
  { id: "m3", title: "短い", body: "", tags: ["a", "b", "c"], updatedAt: 3 }, // 1文字のタグは無効なので、有効なタグが0個
];

async function setup(html, memoList = memos, now = null, extra = {}) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: "outside-only", pretendToBeVisual: true });
  const sent = [];
  const results = [];
  const store = { memos: memoList, dataVersion: 2, ...extra }; // dataVersion: 移行ずみ(移行のテストは、別に行う)。extra: events・hiddenMemos など、ほかの保存キー(再起動の確認では、同じ内容を渡す)
  const listeners = [];
  dom.window.chrome = {
    storage: {
      local: {
        get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]])),
        set: async (o) => void Object.assign(store, JSON.parse(JSON.stringify(o))),
      },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
    runtime: { sendMessage: async (m) => void (m.type === "page-result" ? results : sent).push(m) }, // sent: クリックの通知(open-memo)、results: ページ上の関連メモの通知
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
  return { dom, sent, results, doc: dom.window.document, store, fireChanged: (changes) => listeners.forEach((fn) => fn(changes, "local")) };
}
const click = (dom, el, init = {}) => {
  const ev = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  el.dispatchEvent(ev);
  return ev;
};

test("R1: リンクの外のハイライトは通常クリックでメモを開く", async () => {
  const { dom, sent, doc } = await setup("<p>I like Haskell, Monad and Functor.</p>");
  const ev = click(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: "open-memo", id: "m1" }]); // jsdom側で作られた値なので JSON 経由で比較
});
test("R1: リンクの中は通常クリックでメモを開かず、リンクの動作を妨げない", async () => {
  const { dom, sent, doc } = await setup('<a href="#x">Haskell入門</a> Monad Functor');
  const ev = click(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, false);
  assert.equal(sent.length, 0);
});
test("R1: リンクの中でもCtrlクリックならメモを開く", async () => {
  const { dom, sent, doc } = await setup('<a href="#x">Haskell入門</a> Monad Functor');
  const ev = click(dom, doc.querySelector(".memo-linker-hl"), { ctrlKey: true });
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: "open-memo", id: "m1" }]); // jsdom側で作られた値なので JSON 経由で比較
});
test("R1: ボタンの中も通常クリックでは動作を妨げない", async () => {
  const { dom, sent, doc } = await setup("<button>Haskellを見る</button> Monad Functor");
  const ev = click(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, false);
  assert.equal(sent.length, 0);
});
test("R1: リンクの中の中クリックはブラウザ標準に任せる", async () => {
  const { dom, sent, doc } = await setup('<a href="#x">Haskell入門</a> Monad Functor');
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
  const { dom, doc } = await setup("<p>I like Haskell, Monad and Functor.</p>");
  const ev = rightClick(dom, doc.querySelector(".memo-linker-hl"));
  assert.equal(ev.defaultPrevented, true);
  assert.ok(doc.getElementById("memo-linker-chooser"));
});
test("R2: 文字を選択しているときはブラウザ標準のメニューを優先する", async () => {
  const { dom, doc } = await setup("<p>I like Haskell, Monad and Functor.</p>");
  const hl = doc.querySelector(".memo-linker-hl");
  const range = doc.createRange();
  range.selectNodeContents(hl);
  dom.window.getSelection().removeAllRanges();
  dom.window.getSelection().addRange(range);
  const ev = rightClick(dom, hl);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(doc.getElementById("memo-linker-chooser"), null);
});

test("R3: 1文字のタグ(a)はハイライトされず、2文字のタグ(ab・cd・ef)だけが反応する", async () => {
  const { doc } = await setup("<p>a banana ab cd ef</p>");
  const hl = [...doc.querySelectorAll(".memo-linker-hl")];
  assert.deepEqual(hl.map((e) => e.textContent), ["ab", "cd", "ef"]);
});
test("R3: 同じタグは1ページ2箇所で打ち切る(複数の段落をまたいでも)。別のタグ(cd)の分には影響しない", async () => {
  const html = Array.from({ length: 30 }, () => "<p>ab</p>").join("") + "<p>cd</p><p>ef</p>";
  const { doc } = await setup(html);
  const hl = [...doc.querySelectorAll(".memo-linker-hl")].map((e) => e.textContent);
  assert.deepEqual(hl, ["ab", "ab", "cd", "ef"]);
});

// ---- R4: 重なったときの色は、最後に更新したメモの色 ----
test("R4: 複数メモが重なる箇所は、最後に更新したメモの色になる", async () => {
  const list = [
    { id: "old", title: "古い", body: "", tags: ["abc", "zzz", "yyy"], updatedAt: 1, color: "#ff0000" },
    { id: "new", title: "新しい", body: "", tags: ["bcd", "www", "vvv"], updatedAt: 9, color: "#00ff00" },
    { id: "mid", title: "中間", body: "", tags: ["xyz", "uuu", "ttt"], updatedAt: 5, color: "#0000ff" },
  ];
  const { doc } = await setup("<p>abcd zzz yyy www vvv</p>", list);
  const hl = [...doc.querySelectorAll(".memo-linker-hl")];
  assert.deepEqual(hl.map((e) => e.textContent), ["abcd", "zzz", "yyy", "www", "vvv"], "abc と bcd は重なるので1つにまとまる");
  assert.equal(hl[0].style.getPropertyValue("--ml-c"), "#00ff00");
});
test("R4: 更新時刻が同じなら、先に並んだメモの色になる", async () => {
  const list = [
    { id: "a", title: "A", body: "", tags: ["abc", "zzz", "yyy"], updatedAt: 3, color: "#ff0000" },
    { id: "b", title: "B", body: "", tags: ["bcd", "www", "vvv"], updatedAt: 3, color: "#00ff00" },
  ];
  const { doc } = await setup("<p>abcd zzz yyy www vvv</p>", list);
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

// ---- ホバーの吹き出しに、メモの内容(2行・50文字ぐらい)も出す ----
const hover = async (dom, el) => {
  el.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 200));
};
const tipOf = (doc) => doc.getElementById("memo-linker-tip")?.shadowRoot;

test("T1: ホバーすると、タイトルとメモの内容(冒頭)が出る。メモを開くメニューには内容を出さない", async () => {
  const list = [{ id: "m1", title: "献立", body: "牛乳を買う\n\n  卵も買う", tags: ["Haskell", "Monad", "Functor"], updatedAt: 1 }];
  const { dom, doc } = await setup("<p>I like Haskell, Monad and Functor.</p>", list);
  await hover(dom, doc.querySelector(".memo-linker-hl"));
  const root = tipOf(doc);
  assert.equal(root.querySelector(".t").textContent, "献立");
  assert.equal(root.querySelector(".b").textContent, "牛乳を買う 卵も買う", "改行や続く空白は1つの空白にする");
});

test("T1: 内容が50文字を超えたら「…」で省略する。内容が空なら、タイトルだけ", async () => {
  const long = "あ".repeat(80);
  const list = [
    { id: "m1", title: "長い", body: long, tags: ["Haskell", "Monad", "Functor"], updatedAt: 1 },
    { id: "m2", title: "空", body: "", tags: ["Haskell", "Monad", "Applicative"], updatedAt: 2 },
  ];
  const { dom, doc } = await setup("<p>I like Haskell, Monad, Functor and Applicative.</p>", list);
  await hover(dom, doc.querySelector(".memo-linker-hl"));
  const rows = [...tipOf(doc).querySelectorAll(".row")];
  assert.equal(rows.length, 2);
  const withBody = rows.find((r) => r.querySelector(".t").textContent === "長い");
  assert.equal(withBody.querySelector(".b").textContent, "あ".repeat(50) + "…");
  const empty = rows.find((r) => r.querySelector(".t").textContent === "空");
  assert.equal(empty.querySelector(".b"), null);
});

// ---- メモ単位のタグ判定(M1〜M7) ----
const A = { id: "A", title: "A", body: "", tags: ["Haskell", "Monad", "Functor", "Applicative"], updatedAt: 1 };
const B = { id: "B", title: "B", body: "", tags: ["Python", "機械学習", "ニューラルネットワーク"], updatedAt: 2 };
const marks = (doc) => [...doc.querySelectorAll(".memo-linker-hl")].map((e) => e.textContent);
const idsOf = (doc, text) => [...doc.querySelectorAll(".memo-linker-hl")].filter((e) => e.textContent === text).map((e) => e.dataset.memoIds);

test("M1: メモAの4タグ中3種類が一致すれば、Aのタグが表示される。2種類では、通常時は対象外", async () => {
  const { doc } = await setup("<p>Haskell と Monad と Functor の話</p>", [A, B]);
  assert.deepEqual(marks(doc), ["Haskell", "Monad", "Functor"]);
  const two = await setup("<p>Haskell と Monad の話</p>", [A, B]);
  assert.deepEqual(marks(two.doc), []);
});
test("M2: メモAの4タグ中1種類だけなら、対象外(同じタグが何回出ても1種類)", async () => {
  const { doc } = await setup("<p>Haskell Haskell Haskell Haskell</p>", [A, B]);
  assert.deepEqual(marks(doc), []);
});
test("M3: メモAのタグ1種類とメモBのタグ1種類は、合算せず、どちらも対象外", async () => {
  const { doc } = await setup("<p>Haskell と Python の比較</p>", [A, B]);
  assert.deepEqual(marks(doc), []);
});
test("M4: メモごとに独立に判定する(Bだけが条件を満たせば、Bのタグだけが表示される)", async () => {
  const { doc } = await setup("<p>Haskell, Python, 機械学習, ニューラルネットワーク</p>", [A, B]);
  assert.deepEqual(marks(doc), ["Python", "機械学習", "ニューラルネットワーク"]);
  assert.deepEqual(idsOf(doc, "Python"), ["B"]);
});
test("M5: 異なるタグが3種類未満のメモは、保存されていても、ページ上の対象外。日付は従来どおり表示される", async () => {
  const two = { id: "two", title: "2タグ", body: "", tags: ["Haskell", "Monad"], updatedAt: 1, dates: ["12-07"] };
  const { doc } = await setup("<p>Haskell と Monad は 12月7日 に</p>", [two]);
  assert.deepEqual(marks(doc), ["12月7日"]);
  const dup = { id: "dup", title: "重複", body: "", tags: ["Haskell", "haskell", "Monad"], updatedAt: 1 };
  const r = await setup("<p>Haskell と Monad</p>", [dup]);
  assert.deepEqual(marks(r.doc), [], "大文字小文字違いは1種類。2種類しかないので対象外");
});
test("M6: 日付が1種類一致するだけでも表示する。通常のタグの種類数には数えない", async () => {
  const d = { id: "d", title: "日付", body: "", tags: ["Haskell", "Monad", "Functor"], updatedAt: 1, dates: ["12-07"] };
  const { doc } = await setup("<p>12月7日に Haskell を読む</p>", [d]);
  assert.deepEqual(marks(doc), ["12月7日"], "Haskell は1種類だけなので、タグとしては表示されない");
});
test("M7: 密度が高い箇所を優先し、同じタグは最大2箇所。同点なら先頭側", async () => {
  const gap = "あ".repeat(500);
  const html = `<p>Haskell</p><p>${gap}</p><p>Haskell</p><p>${gap}</p><p>Haskell Monad Functor</p>`;
  const { doc } = await setup(html, [A]);
  const ps = [...doc.querySelectorAll("p")];
  const where = [...doc.querySelectorAll(".memo-linker-hl")].filter((e) => e.textContent === "Haskell").map((e) => ps.indexOf(e.closest("p")));
  assert.deepEqual(where, [0, 4], "孤立した先頭の Haskell と、密集部の Haskell。中ほどの孤立した1つは選ばれない");
  assert.deepEqual(marks(doc).filter((t) => t !== "Haskell").sort(), ["Functor", "Monad"]);
});
test("M8: 複数のメモが同じタグを持つとき、それぞれ独立に評価し、同じ箇所を選べば1つのマーカーにまとまる", async () => {
  const A2 = { ...A, id: "A2", tags: ["Haskell", "Monad", "Parsec"] };
  const { doc } = await setup("<p>Haskell, Monad, Functor, Parsec</p>", [A, A2]);
  assert.deepEqual(marks(doc), ["Haskell", "Monad", "Functor", "Parsec"]);
  assert.deepEqual(idsOf(doc, "Haskell"), ["A,A2"]);
});

// ---- 動的に追加された文章(MutationObserver) ----
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
test("M9: 動的に文章が追加されて表示条件を満たしたら、あとからマーカーが付く", async () => {
  const { dom, doc } = await setup("<p>Haskell だけ</p>", [A]);
  assert.deepEqual(marks(doc), []);
  const p = doc.createElement("p");
  p.textContent = "あとから Monad と Functor が追加された";
  doc.body.append(p);
  await settle(1500);
  assert.deepEqual(marks(doc), ["Haskell", "Monad", "Functor"]);
});
test("M10: 追加された文章に候補がなければ、全体の評価をやり直さない(マーカーはそのまま)", async () => {
  const { doc } = await setup("<p>Haskell と Monad と Functor</p>", [A]);
  const before = doc.querySelector(".memo-linker-hl");
  assert.ok(before, "マーカーが付いている");
  const p = doc.createElement("p");
  p.textContent = "関係のない文章";
  doc.body.append(p);
  await settle(1500);
  assert.equal(doc.querySelector(".memo-linker-hl"), before);
});

// ---- 予定の段階(当日1・3日以内2・通常3)と、メモ単位の非表示 ----
const NOW_FIXED = new Date(2026, 11, 16, 10, 0).getTime(); // 2026-12-16
const mk = (id, tags, extra = {}) => ({ id, title: id, body: "", tags, updatedAt: 1, ...extra });
const E = (date, extra = {}) => ({ id: "e1", title: "予定", date, ...extra });
const run = async (html, memoList, extra = {}) => setup(html, memoList, NOW_FIXED, extra);

test("S1: 日付が当日のメモは、1種類の一致で表示される(登録が2種類でも)。日付のないメモは通常の3種類", async () => {
  const dated = mk("L", ["alpha", "beta"], { dates: ["2026-12-16"] });
  const other = mk("U", ["alpha", "gamma", "delta"]);
  const { doc } = await run("<p>alpha だけが出る</p>", [dated, other]);
  assert.deepEqual(marks(doc), ["alpha"]);
  assert.deepEqual(idsOf(doc, "alpha"), ["L"], "日付のない U には適用しない");
});
test("S2: 3日以内は2種類、4日後は通常(3種類)。登録が2種類のメモは、通常では対象外", async () => {
  const at = (date) => mk("L", ["alpha", "beta"], { dates: [date] });
  const soon = await run("<p>alpha だけ</p>", [at("2026-12-19")]);
  assert.deepEqual(marks(soon.doc), [], "1種類では足りない");
  const soon2 = await run("<p>alpha と beta</p>", [at("2026-12-19")]);
  assert.deepEqual(marks(soon2.doc), ["alpha", "beta"]);
  const far = await run("<p>alpha と beta</p>", [at("2026-12-20")]);
  assert.deepEqual(marks(far.doc), [], "4日後は通常の3種類");
});
test("S3: 日付を過ぎた(翌日以降)・完了した場合は、通常の条件に戻る。3種類以上の一致なら、そのまま表示される", async () => {
  for (const v of [{ dates: ["2026-12-15"] }, { dates: ["2026-12-16"], doneDates: ["2026-12-16"] }]) {
    const linked = mk("L", ["alpha", "beta", "gamma"], v);
    const one = await run("<p>alpha だけ</p>", [linked]);
    assert.deepEqual(marks(one.doc), [], "緩和は失効している");
    const three = await run("<p>alpha beta gamma</p>", [linked]);
    assert.deepEqual(marks(three.doc), ["alpha", "beta", "gamma"], "メモは削除されず、通常条件で表示される");
  }
});
test("S4: 毎年の日付も、次に来る日で段階が決まる。完了は、その年の分だけ", async () => {
  const yearly = (dates, extra = {}) => mk("Y", ["alpha", "beta"], { dates, ...extra });
  assert.deepEqual(marks((await run("<p>alpha</p>", [yearly(["12-16"])])).doc), ["alpha"], "今日が毎年の日付 → 当日");
  assert.deepEqual(marks((await run("<p>alpha</p>", [yearly(["12-16"], { doneDates: ["2026-12-16"] })])).doc), [], "今年の分は完了 → 通常");
  assert.deepEqual(marks((await run("<p>alpha</p>", [yearly(["12-15"])])).doc), [], "今年は過ぎた → 次は来年 → 通常");
  assert.deepEqual(marks((await run("<p>alpha beta</p>", [yearly(["12-18"])])).doc), ["alpha", "beta"], "2日後 → 3日以内");
});
test("S5: ページ上の日付の文字への反応: 毎年の日付はいつも。単発の日付は、期限が近いあいだだけ(完了すると止まる)", async () => {
  const d = (dates, extra = {}) => mk("D", [], { dates, ...extra });
  assert.deepEqual(marks((await run("<p>12月20日</p>", [d(["2026-12-20"])])).doc), [], "4日後の単発は、まだ反応しない");
  assert.deepEqual(marks((await run("<p>12月18日</p>", [d(["2026-12-18"])])).doc), ["12月18日"], "3日以内の単発");
  assert.deepEqual(marks((await run("<p>12月7日</p>", [d(["12-07"])])).doc), ["12月7日"], "毎年の日付は、いつも");
  assert.deepEqual(marks((await run("<p>12月18日</p>", [d(["2026-12-18"], { doneDates: ["2026-12-18"] })])).doc), [], "完了した単発は、反応しない");
});

const TRI = ["Haskell", "Monad", "Functor"];
test("H1: メモAを非表示にしても、同じタグを持つメモBは表示される", async () => {
  const { doc } = await run("<p>Haskell, Monad, Functor</p>", [mk("A", TRI), mk("B", TRI)], { hiddenMemos: ["A"] });
  assert.deepEqual(marks(doc), ["Haskell", "Monad", "Functor"]);
  assert.deepEqual(idsOf(doc, "Haskell"), ["B"]);
});
test("H2: メモAの複数タグが同じページで検知されても、Aは非表示のまま", async () => {
  const { doc } = await run("<p>Haskell, Monad, Functor, Haskell</p>", [mk("A", TRI)], { hiddenMemos: ["A"] });
  assert.deepEqual(marks(doc), []);
});
test("H3: 非表示のメモは、予定当日になっても復活しない", async () => {
  const a = mk("A", ["Haskell"], { dates: ["2026-12-16"] });
  const shown = await run("<p>Haskell</p>", [a]);
  assert.deepEqual(marks(shown.doc), ["Haskell"], "非表示でなければ、当日は表示される");
  const hid = await run("<p>Haskell</p>", [a], { hiddenMemos: ["A"] });
  assert.deepEqual(marks(hid.doc), []);
});
test("H4: 再表示すると(保存が変わると)、通常の検知条件に従って再び表示される", async () => {
  const { doc, store, fireChanged } = await run("<p>Haskell, Monad, Functor</p>", [mk("A", TRI)], { hiddenMemos: ["A"] });
  assert.deepEqual(marks(doc), []);
  store.hiddenMemos = [];
  fireChanged({ hiddenMemos: {} });
  await settle(200);
  assert.deepEqual(marks(doc), ["Haskell", "Monad", "Functor"]);
  store.hiddenMemos = ["A"];
  fireChanged({ hiddenMemos: {} });
  await settle(200);
  assert.deepEqual(marks(doc), [], "非表示にすると、マーカーはすぐ消える");
});
test("H5: 非表示にしたメモは、日付のマーカー(今日の赤枠を含む)も出さない", async () => {
  const d = mk("D", ["Haskell"], { dates: ["12-07"] });
  const shown = await run("<p>12月7日の予定</p>", [d]);
  assert.deepEqual(marks(shown.doc), ["12月7日"]);
  const hid = await run("<p>12月7日の予定</p>", [d], { hiddenMemos: ["D"] });
  assert.deepEqual(marks(hid.doc), []);
});
test("H6: ブラウザを再起動しても(同じ保存内容で開き直しても)、非表示は維持される。非表示でないメモには影響しない", async () => {
  const persisted = { hiddenMemos: ["A"] };
  const memosNow = [mk("A", TRI), mk("B", TRI)];
  const first = await run("<p>Haskell, Monad, Functor</p>", memosNow, persisted);
  const second = await run("<p>Haskell, Monad, Functor</p>", memosNow, persisted); // 再起動後に開いた別のページ
  for (const c of [first, second]) assert.deepEqual(idsOf(c.doc, "Monad"), ["B"]);
});

// ---- 優先順位と上位3件(マーカーも、上位3メモだけ) ----
const trio = (k) => [`${k}1`, `${k}2`, `${k}3`];
const pageOf = (keys) => `<p>${keys.flatMap(trio).join(" ")}</p>`;
const markerMemoIds = (doc) => [...new Set([...doc.querySelectorAll(".memo-linker-hl")].flatMap((e) => e.dataset.memoIds.split(",")))].sort();

test("P1: 条件を満たしたメモが4件以上あっても、マーカーは優先順位の上位3メモだけ(同順なら更新が新しい順)", async () => {
  const list = ["aa", "bb", "cc", "dd", "ee"].map((k, i) => mk(k, trio(k), { updatedAt: i + 1 }));
  const { doc } = await run(pageOf(["aa", "bb", "cc", "dd", "ee"]), list);
  assert.deepEqual(markerMemoIds(doc), ["cc", "dd", "ee"]);
});
test("P2: 緊急度(予定)と重要度で、上位3件が決まる。重要度は、一致条件を緩和しない", async () => {
  const list = [
    mk("xx", ["xx1", "xx2"], { dates: ["2026-12-16"], updatedAt: 1 }), // 予定当日。1種類の一致で足りる
    mk("yy", trio("yy"), { importance: "important", updatedAt: 2 }),
    mk("z1", trio("z1"), { updatedAt: 10 }),
    mk("z2", trio("z2"), { updatedAt: 11 }),
    mk("z3", trio("z3"), { updatedAt: 12 }),
    mk("ii", ["ii1", "ii2", "ii3"], { importance: "important", updatedAt: 99 }), // 重要でも、3種類そろわなければ出ない
  ];
  const html = `<p>xx1 ${["yy", "z1", "z2", "z3"].flatMap(trio).join(" ")} ii1 ii2</p>`;
  const { doc } = await run(html, list);
  assert.deepEqual(markerMemoIds(doc), ["xx", "yy", "z3"], "当日 → 重要 → 更新が新しい通常");
});
test("P3: 非表示のメモは、順位にも3件の枠にも入らない(次のメモが繰り上がる)", async () => {
  const list = [
    mk("xx", ["xx1", "xx2"], { dates: ["2026-12-16"], updatedAt: 1 }),
    mk("yy", trio("yy"), { importance: "important", updatedAt: 2 }),
    mk("z1", trio("z1"), { updatedAt: 10 }),
    mk("z2", trio("z2"), { updatedAt: 11 }),
    mk("z3", trio("z3"), { updatedAt: 12 }),
  ];
  const html = `<p>xx1 ${["yy", "z1", "z2", "z3"].flatMap(trio).join(" ")}</p>`;
  const { doc } = await run(html, list, { hiddenMemos: ["xx"] });
  assert.deepEqual(markerMemoIds(doc), ["yy", "z2", "z3"]);
});
test("P4: 日付のマーカーは、上位3件に絞らない(これまでどおり、日付が一致すれば表示)", async () => {
  const list = ["a", "b", "c", "d", "e"].map((id) => mk(id, [], { dates: ["12-07"] }));
  const { doc } = await run("<p>12月7日の予定</p>", list);
  assert.deepEqual(idsOf(doc, "12月7日"), ["a,b,c,d,e"]);
});
test("P5: 吹き出しに、緊急度と重要度を文字のラベルで出す(色だけで伝えない)", async () => {
  const list = [mk("xx", ["xx1", "xx2"], { dates: ["2026-12-16"], importance: "important" }), mk("yy", trio("yy"))];
  const { dom, doc } = await run("<p>xx1 yy1 yy2 yy3</p>", list);
  const hlOf = (text) => [...doc.querySelectorAll(".memo-linker-hl")].find((e) => e.textContent === text);
  await hover(dom, hlOf("xx1"));
  const labels = [...tipOf(doc).querySelectorAll(".lbl")].map((e) => e.textContent);
  assert.deepEqual(labels, ["予定当日", "重要"]);
  doc.getElementById("memo-linker-tip")?.remove();
  const soon = await run("<p>xx1 xx2</p>", [mk("xx", ["xx1", "xx2"], { dates: ["2026-12-18"] })]);
  await hover(soon.dom, soon.doc.querySelector(".memo-linker-hl"));
  assert.deepEqual([...tipOf(soon.doc).querySelectorAll(".lbl")].map((e) => e.textContent), ["予定まであと2日"]);
});

// ---- 自動の再表示抑制と、ページ上の関連メモの通知 ----
const HOUR = 60 * 60 * 1000;
const plain = (x) => JSON.parse(JSON.stringify(x)); // jsdom の中で作られた値を、テスト側の普通のオブジェクトにそろえる
test("A1: 抑制中のメモは、ページを開いてもマーカーが出ない。同じタグの別のメモには影響しない。抑制が終わっていれば出る", async () => {
  const a = mk("A", TRI);
  const b = mk("B", TRI);
  const s1 = await run("<p>Haskell, Monad, Functor</p>", [a, b], { suppressions: { A: NOW_FIXED + HOUR } });
  assert.deepEqual(idsOf(s1.doc, "Haskell"), ["B"]);
  const s2 = await run("<p>Haskell, Monad, Functor</p>", [a, b], { suppressions: { A: NOW_FIXED - 1 } });
  assert.deepEqual(idsOf(s2.doc, "Haskell"), ["A,B"], "終了時刻を過ぎていれば、再び候補になる");
});
test("A2: 非表示と抑制は別々に働く(抑制が終わっても、非表示のメモは戻らない)", async () => {
  const { doc } = await run("<p>Haskell, Monad, Functor</p>", [mk("A", TRI)], { hiddenMemos: ["A"], suppressions: { A: NOW_FIXED - 1 } });
  assert.deepEqual(marks(doc), []);
});
test("A3: いまのページで表示しているメモは、パネルの表示で抑制が始まっても、読んでいる最中のマーカーを消さない。新しく開いたページでは出ない", async () => {
  const persisted = { events: [] };
  const first = await run("<p>Haskell, Monad, Functor</p>", [mk("A", TRI)], persisted);
  assert.deepEqual(marks(first.doc), ["Haskell", "Monad", "Functor"]);
  persisted.suppressions = { A: NOW_FIXED + HOUR }; // サイドパネルが表示して、抑制が始まった
  first.store.suppressions = persisted.suppressions;
  first.fireChanged({ suppressions: {} });
  await settle(200);
  assert.deepEqual(marks(first.doc), ["Haskell", "Monad", "Functor"], "表示済みのページでは維持する");
  const second = await run("<p>Haskell, Monad, Functor</p>", [mk("A", TRI)], persisted); // 別のページ・再読み込み
  assert.deepEqual(marks(second.doc), []);
});
test("A4: 抑制中のメモは、3件の枠を占有しない(次のメモが繰り上がる)", async () => {
  const list = ["aa", "bb", "cc", "dd"].map((k, i) => mk(k, trio(k), { updatedAt: i + 1 }));
  const { doc } = await run(pageOf(["aa", "bb", "cc", "dd"]), list, { suppressions: { dd: NOW_FIXED + HOUR } });
  assert.deepEqual(markerMemoIds(doc), ["aa", "bb", "cc"]);
});
test("N1: ページ上の関連メモ(優先順位の上位3件)を、バックグラウンドに知らせる。同じ結果は、何度も送らない", async () => {
  const list = ["aa", "bb", "cc", "dd"].map((k, i) => mk(k, trio(k), { updatedAt: i + 1 }));
  const { results, store, fireChanged, doc } = await run(pageOf(["aa", "bb", "cc", "dd"]), list);
  assert.equal(results.length, 1);
  assert.equal(results[0].type, "page-result");
  assert.deepEqual(plain(results[0].matched).map((m) => m.memoId), ["dd", "cc", "bb"], "優先順位の順");
  assert.deepEqual(Object.keys(results[0].matched[0]).sort(), ["days", "important", "kinds", "memoId", "tier", "updatedAt"]);
  fireChanged({ hiddenMemos: {} }); // 内容が変わらない再評価
  await settle(200);
  assert.equal(results.length, 1, "同じ結果は、送り直さない");
  store.hiddenMemos = ["dd"];
  fireChanged({ hiddenMemos: {} });
  await settle(200);
  assert.equal(results.length, 2);
  assert.deepEqual(plain(results[1].matched).map((m) => m.memoId), ["cc", "bb", "aa"]);
  assert.ok(doc);
});
test("N2: 関連メモがないページでも、空の結果を送る(バッジを消すため)。非表示のメモは、結果に入らない", async () => {
  const none = await run("<p>関係のない文章</p>", [mk("A", TRI)]);
  assert.deepEqual(plain(none.results.map((r) => r.matched)), [[]]);
  const hid = await run("<p>Haskell, Monad, Functor</p>", [mk("A", TRI)], { hiddenMemos: ["A"] });
  assert.deepEqual(plain(hid.results.map((r) => r.matched)), [[]]);
});

// ---- 色(自動配色・手動配色)とマーカーの表示(通常 / 控えめ / 非表示) ----
const colorOfMark = (doc, text) => [...doc.querySelectorAll(".memo-linker-hl")].find((e) => e.textContent === text).style.getPropertyValue("--ml-c");
const hlHtml = "<p>Haskell, Monad, Functor</p>";

test("C1: 自動配色: 色が未設定のメモは、日付の緊急度の色(当日・3日以内・通常)になる", async () => {
  const at = (id, date) => mk(id, ["aa1", "aa2"], { dates: [date] });
  const today = await run("<p>aa1</p>", [at("t", "2026-12-16")]);
  assert.equal(colorOfMark(today.doc, "aa1"), "#ff8a80");
  const soon = await run("<p>aa1 aa2</p>", [at("s", "2026-12-18")]);
  assert.equal(colorOfMark(soon.doc, "aa1"), "#ffb74d");
  const normal = await run(hlHtml, [mk("n", TRI)]);
  assert.equal(colorOfMark(normal.doc, "Haskell"), "#fff176", "日付なしは、従来の黄");
});
test("C2: 手動で選んだ色(既存メモの色を含む)は、自動配色でも、予定が当日でも、変わらない", async () => {
  const kept = mk("k", ["aa1", "aa2"], { dates: ["2026-12-16"], color: "#00ff00" });
  const { doc } = await run("<p>aa1</p>", [kept]);
  assert.equal(colorOfMark(doc, "aa1"), "#00ff00");
});
test("C3: 手動配色: 色が未設定のメモは、緊急度に関係なく、既定の色(パレットの先頭)になる", async () => {
  const linked = mk("t", ["aa1", "aa2"], { dates: ["2026-12-16"] });
  const { doc } = await run("<p>aa1</p>", [linked], { settings: { colorMode: "manual", palette: ["#aabbcc", "#ddeeff"] } });
  assert.equal(colorOfMark(doc, "aa1"), "#aabbcc");
});
test("C4: 自動配色の色は、設定で変えられる。設定を変えると、すぐ反映される", async () => {
  const linked = mk("t", ["aa1", "aa2"], { dates: ["2026-12-16"] });
  const c = await run("<p>aa1</p>", [linked], { settings: { tierColors: { today: "#123456" } } });
  assert.equal(colorOfMark(c.doc, "aa1"), "#123456");
  c.store.settings = { colorMode: "manual" };
  c.fireChanged({ settings: {} });
  await settle(200);
  assert.equal(colorOfMark(c.doc, "aa1"), "#fff176");
});
test("C5: 完了した日付・過ぎた日付のメモは、緊急度の色にならない(通常の色)", async () => {
  const withDates = (v) => mk("t", ["aa1", "aa2", "aa3"], v);
  const done = await run("<p>aa1 aa2 aa3</p>", [withDates({ dates: ["2026-12-16"], doneDates: ["2026-12-16"] })]);
  assert.equal(colorOfMark(done.doc, "aa1"), "#fff176");
  const past = await run("<p>aa1 aa2 aa3</p>", [withDates({ dates: ["2026-12-15"] })]);
  assert.equal(colorOfMark(past.doc, "aa1"), "#fff176");
});

test("MK1: 控えめ: マーカーは同じ位置に付くが、ページに「控えめ」の印が付く(見た目は content.css)。日付のマーカーには、タグの印を付けない", async () => {
  const d = mk("d", ["Haskell", "Monad", "Functor"], { dates: ["12-07"] });
  const { doc } = await run("<p>Haskell, Monad, Functor と 12月7日</p>", [d], { settings: { markerStyle: "subtle" } });
  assert.equal(doc.documentElement.dataset.memoLinkerMarker, "subtle");
  const spans = [...doc.querySelectorAll(".memo-linker-hl")];
  assert.deepEqual(spans.map((e) => e.textContent), ["Haskell", "Monad", "Functor", "12月7日"]);
  assert.deepEqual(spans.map((e) => e.dataset.mlTag === "1"), [true, true, true, false]);
});
test("MK2: 非表示: タグのマーカーは出ないが、関連メモの判定(バッジ・パネルへの通知)は変わらない。日付のマーカーは出る", async () => {
  const d = mk("d", TRI, { dates: ["12-07"] });
  const { doc, results } = await run("<p>Haskell, Monad, Functor と 12月7日</p>", [d], { settings: { markerStyle: "off" } });
  assert.deepEqual(marks(doc), ["12月7日"]);
  assert.deepEqual(plain(results.at(-1).matched).map((m) => m.memoId), ["d"]);
});
test("MK3: マーカーの表示は、設定を変えると、すぐ切り替わる", async () => {
  const c = await run(hlHtml, [mk("a", TRI)]);
  assert.equal(c.doc.documentElement.dataset.memoLinkerMarker, "normal");
  assert.equal(marks(c.doc).length, 3);
  c.store.settings = { markerStyle: "off" };
  c.fireChanged({ settings: {} });
  await settle(200);
  assert.deepEqual(marks(c.doc), []);
  c.store.settings = { markerStyle: "normal" };
  c.fireChanged({ settings: {} });
  await settle(200);
  assert.equal(marks(c.doc).length, 3);
});
