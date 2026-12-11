// メモ管理画面のタグ検証(V1・V2・V3)を jsdom 上の実DOMで確かめる
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { readFile } from "node:fs/promises";

await build({ entryPoints: ["src/memos.ts"], bundle: true, format: "iife", outfile: ".tmp/memos.js", logLevel: "silent" });
const code = await readFile(".tmp/memos.js", "utf8");
const html = (await readFile("src/memos.html", "utf8")).replace(/<script src="memos.js"><\/script>/, "");

async function setup(seed = {}, hash = "", opts = {}) {
  // opts.panel: サイドパネル(<body class="panel">)として開く。opts.session: サイドパネルに出すメモの初期値
  const dom = new JSDOM(opts.panel ? html.replace("<body>", '<body class="panel">') : html, { runScripts: "outside-only", url: "https://example.test/memos.html" + hash });
  const listeners = [];
  const sessionStore = { ...(opts.session ?? {}) };
  const tabsCreated = [];
  const closed = [];
  const saved = [];
  const store = { memos: [], ...seed };
  const messages = [];
  dom.window.chrome = {
    storage: {
      local: {
        get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]])),
        set: async (o) => {
          const plain = JSON.parse(JSON.stringify(o)); // jsdom 側で作られた値を、テスト側の普通のオブジェクトにそろえる
          Object.assign(store, plain);
          saved.push(plain);
        },
      },
      session: {
        get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in sessionStore).map((x) => [x, sessionStore[x]])),
        set: async (o) => Object.assign(sessionStore, JSON.parse(JSON.stringify(o))),
      },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
    tabs: { create: async (o) => (tabsCreated.push(o), {}) },
    runtime: { getURL: (p) => "chrome-extension://test/" + p, sendMessage: async (m) => (messages.push(JSON.parse(JSON.stringify(m))), { ok: true, result: true }) },
  };
  const confirms = [];
  let answer = true;
  dom.window.confirm = (m) => (confirms.push(m), answer);
  const blobs = [];
  dom.window.URL.createObjectURL = (b) => (blobs.push(b), "blob:test");
  dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = () => {};
  dom.window.close = () => closed.push(true);
  dom.window.eval(code);
  await new Promise((r) => setTimeout(r, 50));
  const doc = dom.window.document;
  const $ = (id) => doc.getElementById(id);
  const type = (el, value, ev = "input") => {
    el.value = value;
    el.dispatchEvent(new dom.window.Event(ev, { bubbles: true }));
  };
  const blur = (el) => el.dispatchEvent(new dom.window.FocusEvent("blur"));
  const save = async () => {
    $("save").click();
    await new Promise((r) => setTimeout(r, 30));
  };
  /** 保存領域の変更を、画面に知らせる(別のタブからの変更や、背景スクリプトの書き込みを再現する) */
  const fireChanged = (changes, area) => listeners.forEach((fn) => fn(changes, area));
  return { dom, doc, $, type, blur, save, saved, messages, store, confirms, blobs, setConfirm: (v) => (answer = v), sessionStore, fireChanged, tabsCreated, closed };
}

test("V1: 入力中(inputイベント)には警告を出さない", async () => {
  const { $, type } = await setup();
  type($("tags"), "よ");
  assert.equal($("tags-error").hidden, true);
});

test("V1・V2: 入力欄を離れると、無効なタグ名を示す赤字の警告が出る", async () => {
  const { $, type, blur } = await setup();
  type($("tags"), "よ, haskell");
  blur($("tags"));
  assert.equal($("tags-error").hidden, false);
  assert.match($("tags-error").textContent, /『よ』は2文字未満のため無効です/);
  assert.equal($("tags").classList.contains("invalid"), true);
});

test("V1: 警告は、直したらすぐ消える", async () => {
  const { $, type, blur } = await setup();
  type($("tags"), "よ");
  blur($("tags"));
  assert.equal($("tags-error").hidden, false);
  type($("tags"), "よろ");
  assert.equal($("tags-error").hidden, true);
  assert.equal($("tags").classList.contains("invalid"), false);
});

test("V3: 2文字未満のタグがあると保存せず、入力内容は残り、タグ欄に戻る", async () => {
  const { dom, $, type, save, saved } = await setup();
  type($("title"), "買い物メモ");
  type($("body"), "牛乳を買う");
  type($("tags"), "買, 旅行");
  await save();
  assert.equal(saved.filter((o) => "memos" in o).length, 0, "保存されていない");
  assert.equal($("title").value, "買い物メモ");
  assert.equal($("body").value, "牛乳を買う");
  assert.equal($("tags").value, "買, 旅行");
  assert.equal($("tags-error").hidden, false);
  assert.equal(dom.window.document.activeElement, $("tags"));
  assert.match($("status").textContent, /保存していません/);
});

test("V3: タグを直せば保存できる(入力内容もそのまま保存される)", async () => {
  const { $, type, save, saved } = await setup();
  type($("title"), "買い物メモ");
  type($("body"), "牛乳を買う");
  type($("tags"), "買");
  await save();
  type($("tags"), "買い物");
  await save();
  const writes = saved.filter((o) => "memos" in o);
  assert.equal(writes.length, 1);
  const m = JSON.parse(JSON.stringify(writes[0].memos[0]));
  assert.equal(m.title, "買い物メモ");
  assert.equal(m.body, "牛乳を買う");
  assert.deepEqual(m.tags, ["買い物"]);
  assert.equal($("tags-error").hidden, true);
});

test("V3: 2文字以上のタグだけなら、そのまま保存できる", async () => {
  const { $, type, save, saved } = await setup();
  type($("tags"), "Haskell, 旅行");
  await save();
  assert.equal(saved.filter((o) => "memos" in o).length, 1);
});

test("保存ボタンへ移るときのblurでは警告を出さない(画面が動いてクリックを外さないため)", async () => {
  const { dom, $, type } = await setup();
  type($("tags"), "よ");
  $("tags").dispatchEvent(new dom.window.FocusEvent("blur", { relatedTarget: $("save") }));
  assert.equal($("tags-error").hidden, true);
});

// ---- 「保存しました」がずっと表示される問題 ----
test("状態表示: 保存の通知は、一定時間(4秒)で消える", async () => {
  const { $, type, save } = await setup();
  type($("tags"), "Haskell");
  await save();
  assert.equal($("status").textContent, "保存しました");
  await new Promise((r) => setTimeout(r, 4200));
  assert.equal($("status").textContent, "");
});
test("状態表示: 次の編集を始めたら、前の通知は消える", async () => {
  const { $, type, save } = await setup();
  type($("tags"), "Haskell");
  await save();
  assert.equal($("status").textContent, "保存しました");
  type($("body"), "続きを書く");
  assert.equal($("status").textContent, "");
});
test("状態表示: 「保存していません」は時間では消えず、タグを直し始めると消える", async () => {
  const { $, type, save } = await setup();
  type($("tags"), "よ");
  await save();
  assert.match($("status").textContent, /保存していません/);
  await new Promise((r) => setTimeout(r, 4200));
  assert.match($("status").textContent, /保存していません/);
  type($("tags"), "よろ");
  assert.equal($("status").textContent, "");
});

// ---- R5: 保存容量 ----
test("R5: マニフェストに unlimitedStorage 権限がある", async () => {
  const m = JSON.parse(await readFile("manifest.json", "utf8"));
  assert.ok(m.permissions.includes("unlimitedStorage"));
});

// ---- タグ候補(U1〜U5) ----
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const groupEl = (ctx, name) => [...ctx.doc.querySelectorAll("#tag-picker .tg")].find((s) => s.querySelector("h4")?.textContent === name);
const chipEl = (ctx, text) => [...ctx.doc.querySelectorAll("#tag-picker button.tchip")].find((b) => b.textContent.replace(/^✓ /, "") === text);
const byLabel = (root, label) => [...root.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label);
const textBtn = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent === text);
const names = (ctx) => [...ctx.doc.querySelectorAll("#tag-picker .tg h4")].map((h) => h.textContent);
const chipTexts = (ctx, groupName) => [...groupEl(ctx, groupName).querySelectorAll(".tchip")].map((c) => (c.querySelector(".name") ?? c).textContent.replace(/^✓ /, ""));
const savedMemos = (ctx) => ctx.saved.filter((o) => "memos" in o).at(-1)?.memos ?? [];
const memoWith = (tags, extra = {}) => ({ id: "m1", title: "既存", body: "", tags, updatedAt: 5, dates: [], ...extra });

test("U1: 初期タグが8グループ・41語で、グループ別に並ぶ", async () => {
  const ctx = await setup();
  assert.equal(names(ctx).length, 8);
  assert.equal(ctx.doc.querySelectorAll("#tag-picker button.tchip").length, 41);
  assert.deepEqual(chipTexts(ctx, "食"), ["レシピ", "料理", "カフェ", "グルメ"]);
});

test("U1・U2: タグを押すと付け外しでき、選んだタグは強調され、保存される", async () => {
  const ctx = await setup();
  chipEl(ctx, "旅行").click();
  chipEl(ctx, "ホテル").click();
  assert.equal(chipEl(ctx, "旅行").getAttribute("aria-pressed"), "true");
  assert.ok(chipEl(ctx, "旅行").classList.contains("on"));
  chipEl(ctx, "ホテル").click(); // 外す
  assert.equal(chipEl(ctx, "ホテル").getAttribute("aria-pressed"), "false");
  ctx.type(ctx.$("title"), "京都");
  await ctx.save();
  assert.deepEqual(savedMemos(ctx)[0].tags, ["旅行"]);
});

test("U1: 既存メモを開くと、そのメモのタグが選択状態で表示される", async () => {
  const ctx = await setup({ memos: [memoWith(["料理", "カフェ"])] }, "#m1");
  assert.equal(chipEl(ctx, "料理").getAttribute("aria-pressed"), "true");
  assert.equal(chipEl(ctx, "カフェ").getAttribute("aria-pressed"), "true");
  assert.equal(chipEl(ctx, "旅行").getAttribute("aria-pressed"), "false");
});

test("U2: 候補にない語は入力欄から追加でき、「自分で追加したタグ」に選択済みで出る", async () => {
  const ctx = await setup();
  ctx.type(ctx.$("tags"), "引っ越し先, ねこ");
  ctx.$("tag-add").click();
  assert.equal(ctx.$("tags").value, "");
  assert.deepEqual(chipTexts(ctx, "自分で追加したタグ").sort(), ["ねこ", "引っ越し先"].sort());
  assert.equal(chipEl(ctx, "ねこ").getAttribute("aria-pressed"), "true");
  await ctx.save();
  assert.deepEqual(savedMemos(ctx)[0].tags, ["引っ越し先", "ねこ"]);
});

test("U2: Enterでも追加できる。1文字は追加されず赤字が出る", async () => {
  const ctx = await setup();
  ctx.type(ctx.$("tags"), "あ");
  ctx.$("tags").dispatchEvent(new ctx.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.equal(ctx.$("tags-error").hidden, false);
  assert.equal(ctx.$("tags").value, "あ");
  ctx.type(ctx.$("tags"), "ねこ");
  ctx.$("tags").dispatchEvent(new ctx.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.equal(ctx.$("tags").value, "");
  assert.ok(chipEl(ctx, "ねこ"));
});

test("U2: 他のメモに付いている、候補にないタグも「自分で追加したタグ」から選べる", async () => {
  const ctx = await setup({ memos: [memoWith(["ねこ"])] });
  ctx.$("new").click();
  assert.ok(chipEl(ctx, "ねこ"));
  assert.equal(chipEl(ctx, "ねこ").getAttribute("aria-pressed"), "false");
});

test("U3: 編集モードでタグを追加でき、保存され、通常表示に戻っても残る", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const food = groupEl(ctx, "食");
  const input = food.querySelector(".tg-add input");
  input.value = "ラーメン";
  textBtn(food, "追加").click();
  await tick();
  assert.deepEqual(ctx.store.tagGroups.find((g) => g.id === "food").tags.slice(-1), ["ラーメン"]);
  ctx.$("tag-edit").click();
  assert.ok(chipEl(ctx, "ラーメン"));
});

test("U3: タグの追加で2文字未満や重複は、理由が赤字で出て、保存されない", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const add = async (v) => {
    const food = groupEl(ctx, "食");
    food.querySelector(".tg-add input").value = v;
    textBtn(food, "追加").click();
    await tick();
  };
  await add("あ");
  assert.match(ctx.$("tg-error").textContent, /2文字未満のため無効/);
  await add("旅行");
  assert.match(ctx.$("tg-error").textContent, /すでにあります/);
  assert.equal(ctx.store.tagGroups, undefined, "保存されていない");
});

test("U4: タグの削除は候補から消すだけで、メモに付いたタグは残り「自分で追加したタグ」に移る", async () => {
  const ctx = await setup({ memos: [memoWith(["カフェ"])] });
  ctx.$("tag-edit").click();
  byLabel(groupEl(ctx, "食"), "『カフェ』を候補から削除(メモに付いたタグは残ります)").click();
  await tick();
  assert.ok(!ctx.store.tagGroups.find((g) => g.id === "food").tags.includes("カフェ"));
  assert.deepEqual(ctx.store.memos[0].tags, ["カフェ"], "メモ側は変えない");
  ctx.$("tag-edit").click();
  assert.ok(chipTexts(ctx, "自分で追加したタグ").includes("カフェ"));
});

test("U3: 中身のあるグループの削除は確認を出し、「いいえ」なら残る", async () => {
  const ctx = await setup();
  ctx.setConfirm(false);
  ctx.$("tag-edit").click();
  byLabel(groupEl(ctx, "デジタル"), "グループ『デジタル』を削除").click();
  await tick();
  assert.match(ctx.confirms.at(-1), /グループ『デジタル』と中のタグ3語を候補から削除します。メモに付いたタグは残ります/);
  assert.ok(groupEl(ctx, "デジタル"));
});

test("U5: 「初期タグに戻す」は、欠けた初期タグだけを復元し、自分で追加した分は消さない", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  byLabel(groupEl(ctx, "食"), "『カフェ』を候補から削除(メモに付いたタグは残ります)").click();
  await tick();
  const food = groupEl(ctx, "食");
  food.querySelector(".tg-add input").value = "ラーメン";
  textBtn(food, "追加").click();
  await tick();
  ctx.$("tag-reset").click();
  await tick();
  assert.deepEqual(ctx.store.tagGroups.find((g) => g.id === "food").tags, ["レシピ", "料理", "グルメ", "ラーメン", "カフェ"]);
});

test("U5: 書き出しにタグ候補が含まれる", async () => {
  const ctx = await setup({ memos: [memoWith(["料理"])] });
  ctx.$("export").click();
  const out = JSON.parse(await ctx.blobs.at(-1).text());
  assert.equal(out.version, 2);
  assert.equal(out.memos.length, 1);
  assert.equal(out.tagGroups.length, 8);
});

async function doImport(ctx, data) {
  const file = new ctx.dom.window.File([JSON.stringify(data)], "memos.json", { type: "application/json" });
  Object.defineProperty(ctx.$("import"), "files", { value: [file], configurable: true });
  ctx.$("import").dispatchEvent(new ctx.dom.window.Event("change"));
  await tick(80);
}

test("U5: 取り込み(新形式)で、タグ候補はいまの内容を消さずに統合される", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const food = groupEl(ctx, "食");
  food.querySelector(".tg-add input").value = "ラーメン";
  textBtn(food, "追加").click();
  await tick();
  await doImport(ctx, {
    version: 2,
    memos: [memoWith(["弁当"], { id: "imp" })],
    tagGroups: [{ id: "x", name: "食", tags: ["弁当", "レシピ"] }, { id: "y", name: "家族", tags: ["子ども"] }],
  });
  const g = Object.fromEntries(ctx.store.tagGroups.map((x) => [x.name, x.tags]));
  assert.deepEqual(g["食"], ["レシピ", "料理", "カフェ", "グルメ", "ラーメン", "弁当"]);
  assert.deepEqual(g["家族"], ["子ども"]);
  assert.ok(ctx.store.memos.some((m) => m.id === "imp"));
});

test("U5: 取り込み(旧形式のメモの配列)も読み込め、タグ候補はそのまま", async () => {
  const ctx = await setup();
  await doImport(ctx, [memoWith(["旅行"], { id: "old" })]);
  assert.ok(ctx.store.memos.some((m) => m.id === "old"));
  assert.equal(ctx.store.tagGroups, undefined);
});

test("U2・R3: 選んだタグに2文字未満(古いメモ)があると保存できず、外せば保存できる", async () => {
  const ctx = await setup({ memos: [memoWith(["よ", "旅行"])] }, "#m1");
  await ctx.save();
  assert.equal(savedMemos(ctx).length, 0);
  assert.match(ctx.$("tags-error").textContent, /『よ』は2文字未満のため無効です/);
  chipEl(ctx, "よ").click(); // 選択を外す
  assert.equal(ctx.$("tags-error").hidden, true);
  await ctx.save();
  assert.deepEqual(savedMemos(ctx)[0].tags, ["旅行"]);
});

test("入力欄に書いただけで「追加」を押さずに保存しても、そのタグは保存される", async () => {
  const ctx = await setup();
  chipEl(ctx, "旅行").click();
  ctx.type(ctx.$("tags"), "ねこ");
  await ctx.save();
  assert.deepEqual(savedMemos(ctx)[0].tags, ["旅行", "ねこ"]);
});

// ---- タグ編集: ドラッグ&ドロップ・ダブルクリックで名前変更・非表示(D1〜D4) ----
const editChip = (ctx, text) => ctx.doc.querySelector(`#tag-picker .tchip.edit[data-tag="${text}"]`);
const fire = (ctx, el, type, extra = {}) => {
  const ev = new ctx.dom.window.Event(type, { bubbles: true, cancelable: true });
  for (const [k, v] of Object.entries(extra)) Object.defineProperty(ev, k, { value: v });
  el.dispatchEvent(ev);
  return ev;
};
const mouseDown = (ctx, el) => el.dispatchEvent(new ctx.dom.window.MouseEvent("mousedown", { bubbles: true }));
const dblclick = (ctx, el) => el.dispatchEvent(new ctx.dom.window.MouseEvent("dblclick", { bubbles: true }));
const sectionById = (ctx, id) => ctx.doc.querySelector(`#tag-picker section.tg.editing[data-group-id="${id}"]`);
const storedTags = (ctx, id) => ctx.store.tagGroups.find((g) => g.id === id)?.tags;

/** タグを、別の(または同じ)グループの index 番目にドラッグして落とす。表示中の位置は、他のタグを横一列に並べたものとして扱う */
async function dragTag(ctx, name, groupId, index) {
  const chip = editChip(ctx, name);
  mouseDown(ctx, chip.querySelector(".name"));
  const start = fire(ctx, chip, "dragstart");
  const section = sectionById(ctx, groupId);
  const others = [...section.querySelectorAll(".tchips > .tchip[data-tag]")].filter((c) => c.dataset.tag !== name);
  others.forEach((c, i) => (c.getBoundingClientRect = () => ({ left: i * 100, top: 0, width: 80, height: 30, right: i * 100 + 80, bottom: 30 })));
  const pt = { clientX: index < others.length ? index * 100 + 10 : others.length * 100 + 10, clientY: 15 };
  const over = fire(ctx, section, "dragover", pt);
  fire(ctx, section, "drop", pt);
  fire(ctx, chip, "dragend");
  await tick(40);
  return { start, over };
}

/** グループを、表示中のグループの index 番目へドラッグして落とす */
async function dragGroup(ctx, groupName, index) {
  const sec = groupEl(ctx, groupName);
  mouseDown(ctx, sec.querySelector("h4"));
  fire(ctx, sec, "dragstart");
  const others = [...ctx.doc.querySelectorAll("#tag-picker section.tg.editing[data-group-id]:not([data-hidden])")].filter((x) => x !== sec);
  others.forEach((x, i) => (x.getBoundingClientRect = () => ({ left: 0, top: i * 100, width: 300, height: 80, right: 300, bottom: i * 100 + 80 })));
  const pt = { clientX: 10, clientY: index < others.length ? index * 100 + 10 : others.length * 100 };
  const target = others[Math.min(index, others.length - 1)] ?? sec;
  fire(ctx, target, "dragover", pt);
  fire(ctx, target, "drop", pt);
  fire(ctx, sec, "dragend");
  await tick(40);
}

async function renameTagByDblclick(ctx, from, to) {
  dblclick(ctx, editChip(ctx, from));
  const g = ctx.doc.querySelector("#tag-picker .editing-tag").closest("section.tg");
  g.querySelector(".editing-tag input").value = to;
  textBtn(g, "決定").click();
  await tick();
}

test("D1: タグの名前変更は、タグをダブルクリックして行い、そのタグが付いた既存メモにも反映される(確認つき・更新時刻は変えない)", async () => {
  const memos = [memoWith(["料理", "旅行"], { id: "a", updatedAt: 100 }), memoWith(["旅行"], { id: "b", updatedAt: 200 }), memoWith(["健康"], { id: "c", updatedAt: 300 })];
  const ctx = await setup({ memos });
  ctx.$("tag-edit").click();
  await renameTagByDblclick(ctx, "旅行", "お出かけ");
  assert.match(ctx.confirms.at(-1), /『旅行』を『お出かけ』に変更します。このタグが付いた2件のメモにも反映されます/);
  const m = Object.fromEntries(savedMemos(ctx).map((x) => [x.id, x]));
  assert.deepEqual(m.a.tags, ["料理", "お出かけ"]);
  assert.deepEqual(m.b.tags, ["お出かけ"]);
  assert.deepEqual(m.c.tags, ["健康"]);
  assert.deepEqual([m.a.updatedAt, m.b.updatedAt, m.c.updatedAt], [100, 200, 300], "更新時刻は変えない");
  assert.ok(storedTags(ctx, "travel").includes("お出かけ"));
});

test("D1: 名前変更の確認で「いいえ」なら、何も変わらない", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行"])] });
  ctx.setConfirm(false);
  ctx.$("tag-edit").click();
  await renameTagByDblclick(ctx, "旅行", "お出かけ");
  assert.equal(savedMemos(ctx).length, 0);
  assert.equal(ctx.store.tagGroups, undefined);
  assert.deepEqual(ctx.store.memos[0].tags, ["旅行"]);
});

test("D1: 他のタグと同じ名前への変更はできない。Escで名前変更をやめられる", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await renameTagByDblclick(ctx, "料理", "旅行");
  assert.match(ctx.$("tg-error").textContent, /すでにあります/);
  const input = ctx.doc.querySelector(".editing-tag input");
  input.dispatchEvent(new ctx.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.ok(editChip(ctx, "料理"), "元のタグに戻る");
  assert.equal(ctx.doc.querySelector(".editing-tag"), null);
});

test("D1: 編集画面には、◀▶・✎・▲▼・「名前変更」のボタンがなく、削除ボタンだけが残る", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const labels = [...ctx.doc.querySelectorAll("#tag-picker button")].map((b) => b.textContent + "|" + (b.getAttribute("aria-label") ?? ""));
  for (const bad of ["◀", "▶", "✎", "▲", "▼", "名前変更", "前へ", "後ろへ", "上へ", "下へ"]) assert.ok(!labels.some((l) => l.includes(bad)), `「${bad}」を含むボタンがない`);
  assert.equal(ctx.doc.querySelectorAll("#tag-picker .tchip.edit > button").length, 41, "タグごとに削除ボタンが1つ");
  assert.equal([...ctx.doc.querySelectorAll("#tag-picker .tg-gh > button")].filter((b) => b.textContent === "削除").length, 8, "グループごとに削除ボタンが1つ");
});

test("D2: 削除ボタンに触れても動かない。名前や枠に触れると動く(動かない場合は、ドラッグ自体が始まらない)", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const chip = editChip(ctx, "料理");
  mouseDown(ctx, chip.querySelector("button"));
  assert.equal(chip.draggable, false);
  assert.equal(fire(ctx, chip, "dragstart").defaultPrevented, true, "ドラッグは始まらない");
  mouseDown(ctx, chip.querySelector(".name"));
  assert.equal(chip.draggable, true);
  mouseDown(ctx, chip); // 枠の余白
  assert.equal(chip.draggable, true);
  const sec = groupEl(ctx, "食");
  mouseDown(ctx, sec.querySelector("h4"));
  assert.equal(sec.draggable, true, "グループは見出しに触れると動く");
  mouseDown(ctx, sec); // 枠の余白
  assert.equal(sec.draggable, true);
  mouseDown(ctx, chip.querySelector(".name"));
  assert.equal(sec.draggable, false, "グループの中のタグに触れたときは、タグが動く(グループは動かない)");
  mouseDown(ctx, sec.querySelector(".tg-add input"));
  assert.equal(sec.draggable, false, "入力欄に触れたときは動かさない(文字を選べるように)");
  mouseDown(ctx, sec.querySelector(".tg-gh button"));
  assert.equal(sec.draggable, false, "グループの削除ボタンに触れても動かない");
});

test("D2: グループがタグを包んでいる(タグは、そのグループの枠の中にある)", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  assert.equal(editChip(ctx, "料理").closest("section.tg").dataset.groupId, "food");
  assert.equal(editChip(ctx, "旅行").closest("section.tg").dataset.groupId, "travel");
});

test("D2: タグをドラッグして、同じグループ内で並べ替えられる", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const { start, over } = await dragTag(ctx, "料理", "food", 0);
  assert.equal(start.defaultPrevented, false);
  assert.equal(over.defaultPrevented, true, "落とせる場所");
  assert.deepEqual(storedTags(ctx, "food"), ["料理", "レシピ", "カフェ", "グルメ"]);
  await dragTag(ctx, "料理", "food", 3);
  assert.deepEqual(storedTags(ctx, "food"), ["レシピ", "カフェ", "グルメ", "料理"]);
});

test("D2: 並びが変わらないドロップでは、保存しない", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragTag(ctx, "レシピ", "food", 0);
  assert.equal(ctx.store.tagGroups, undefined);
});

test("D2: タグを別のグループへ移せる(位置も指定できる)", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragTag(ctx, "カフェ", "travel", 1);
  assert.deepEqual(storedTags(ctx, "travel").slice(0, 3), ["旅行", "カフェ", "観光"]);
  assert.ok(!storedTags(ctx, "food").includes("カフェ"));
  assert.equal(editChip(ctx, "カフェ").closest("section.tg").dataset.groupId, "travel", "再描画後も新しいグループの中にある");
});

test("D2: グループをドラッグして並べ替えられる。「非表示のタグ」の上には置けない", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragGroup(ctx, "デジタル", 0);
  assert.deepEqual(ctx.store.tagGroups.map((g) => g.id).slice(0, 3), ["digital", "money", "food"]);
  const hid = sectionById(ctx, "hidden");
  mouseDown(ctx, groupEl(ctx, "食").querySelector("h4"));
  fire(ctx, groupEl(ctx, "食"), "dragstart");
  assert.equal(fire(ctx, hid, "dragover", { clientX: 5, clientY: 5 }).defaultPrevented, false, "グループは「非表示のタグ」には落とせない");
  fire(ctx, groupEl(ctx, "食"), "dragend");
});

test("D2: グループの追加・名前変更(見出しのダブルクリック)・削除", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const addRow = ctx.doc.querySelector("#tag-picker .group-add");
  addRow.querySelector("input").value = "家族";
  textBtn(addRow, "グループを追加").click();
  await tick();
  assert.equal(names(ctx).at(-2), "家族", "最後のグループ(「非表示のタグ」の手前)に追加される");
  dblclick(ctx, groupEl(ctx, "家族").querySelector("h4"));
  const g = ctx.doc.querySelector("#tag-picker .tg.editing .tg-rename").closest(".tg.editing");
  g.querySelector(".tg-rename").value = "ご家族";
  textBtn(g, "決定").click();
  await tick();
  assert.ok(groupEl(ctx, "ご家族"));
  byLabel(groupEl(ctx, "ご家族"), "グループ『ご家族』を削除").click(); // 中身が空なので確認なし
  await tick();
  assert.ok(!groupEl(ctx, "ご家族"));
});

test("D2: 中身のあるグループの削除は確認を出し、「いいえ」なら残る", async () => {
  const ctx = await setup();
  ctx.setConfirm(false);
  ctx.$("tag-edit").click();
  byLabel(groupEl(ctx, "デジタル"), "グループ『デジタル』を削除").click();
  await tick();
  assert.match(ctx.confirms.at(-1), /グループ『デジタル』と中のタグ3語を候補から削除します。メモに付いたタグは残ります/);
  assert.ok(groupEl(ctx, "デジタル"));
});

test("D2: 自分で追加したタグを、グループへドラッグして候補に入れられる(削除ボタンはない)", async () => {
  const ctx = await setup({ memos: [memoWith(["ねこ"])] });
  ctx.$("tag-edit").click();
  assert.equal(editChip(ctx, "ねこ").querySelector("button"), null);
  await dragTag(ctx, "ねこ", "home", 0);
  assert.equal(storedTags(ctx, "home")[0], "ねこ");
  ctx.$("tag-edit").click();
  assert.ok(groupEl(ctx, "暮らし").querySelector(".tchip.on, .tchip"), "通常表示でも暮らしのグループに出る");
  assert.ok(![...groupEl(ctx, "暮らし").querySelectorAll(".tchip")].every((c) => c.textContent !== "ねこ"));
});

test("D3: タグを「非表示のタグ」へドラッグすると、通常表示の候補から消える", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  assert.match(groupEl(ctx, "非表示のタグ").textContent, /ここにタグをドラッグすると/);
  await dragTag(ctx, "セール", "hidden", 0);
  assert.deepEqual(storedTags(ctx, "hidden"), ["セール"]);
  assert.equal(ctx.store.tagGroups.at(-1).id, "hidden");
  assert.ok(!storedTags(ctx, "money").includes("セール"));
  assert.equal(editChip(ctx, "セール").closest("section.tg").dataset.groupId, "hidden");
  ctx.$("tag-edit").click(); // 通常表示へ
  assert.equal(chipEl(ctx, "セール"), undefined, "候補に出ない");
  assert.equal(groupEl(ctx, "非表示のタグ"), undefined);
  assert.equal(ctx.doc.querySelectorAll("#tag-picker button.tchip").length, 40);
});

test("D3: 非表示にしたタグをグループへ戻すと、また候補に出る", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragTag(ctx, "セール", "hidden", 0);
  await dragTag(ctx, "セール", "food", 1);
  assert.deepEqual(storedTags(ctx, "food").slice(0, 3), ["レシピ", "セール", "料理"]);
  assert.ok(!ctx.store.tagGroups.some((g) => g.id === "hidden"), "空になった「非表示のタグ」は残さない");
  ctx.$("tag-edit").click();
  assert.ok(chipEl(ctx, "セール"));
});

test("D3: 非表示にしたタグが付いたメモでは、選択中として出るので外せる。保存してもタグは残る", async () => {
  const ctx = await setup({ memos: [memoWith(["セール", "旅行"])] }, "#m1");
  ctx.$("tag-edit").click();
  await dragTag(ctx, "セール", "hidden", 0);
  ctx.$("tag-edit").click();
  const sec = groupEl(ctx, "非表示のタグ(選択中)");
  assert.ok(sec, "選択中の非表示タグは、外せるように出る");
  assert.deepEqual([...sec.querySelectorAll(".tchip")].map((c) => c.textContent.replace(/^✓ /, "")), ["セール"]);
  await ctx.save();
  assert.deepEqual(savedMemos(ctx)[0].tags, ["セール", "旅行"], "非表示にしても、メモのタグは変わらない");
  chipEl(ctx, "セール").click(); // 選択を外す
  assert.equal(groupEl(ctx, "非表示のタグ(選択中)"), undefined);
  await ctx.save();
  assert.deepEqual(savedMemos(ctx).at(-1).tags, ["旅行"]);
});

test("D3: 非表示にしたタグと同じ名前は、グループに追加できない", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragTag(ctx, "セール", "hidden", 0);
  const food = groupEl(ctx, "食");
  food.querySelector(".tg-add input").value = "セール";
  textBtn(food, "追加").click();
  await tick();
  assert.match(ctx.$("tg-error").textContent, /すでにあります/);
});

test("D3: 「初期タグに戻す」は、非表示にしたタグを復元しない", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragTag(ctx, "セール", "hidden", 0);
  ctx.$("tag-reset").click();
  await tick();
  assert.deepEqual(storedTags(ctx, "hidden"), ["セール"]);
  assert.ok(!storedTags(ctx, "money").includes("セール"));
});

test("D3: 非表示にしたタグは書き出しに含まれ、取り込むと「非表示のタグ」に足される(いま候補にある語は、そのまま候補に残る)", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  await dragTag(ctx, "セール", "hidden", 0);
  ctx.$("export").click();
  const out = JSON.parse(await ctx.blobs.at(-1).text());
  assert.deepEqual(out.tagGroups.at(-1), { id: "hidden", name: "非表示のタグ", tags: ["セール"] });
  // 「セール」を候補から消してあるところへ取り込むと、非表示として足される
  const ctx2 = await setup({ tagGroups: out.tagGroups.filter((g) => g.id !== "hidden") });
  await doImport(ctx2, out);
  assert.deepEqual(ctx2.store.tagGroups.find((g) => g.id === "hidden").tags, ["セール"]);
  assert.equal(ctx2.store.tagGroups.at(-1).id, "hidden");
  // すでに候補に出ているところへ取り込んでも、いまの内容は消えない(候補のまま)
  const ctx3 = await setup();
  await doImport(ctx3, out);
  assert.ok(ctx3.store.tagGroups === undefined || !ctx3.store.tagGroups.some((g) => g.id === "hidden" && g.tags.length));
});

// ---- タグの欄の折りたたみ(∨) ----
test("F1: タグの欄全体を、∨で折りたため、開き直せる。折りたたむと、選択中のタグが1行で見える", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行", "ホテル"])] }, "#m1");
  assert.equal(ctx.$("tags-body").hidden, false, "広い画面では、最初は開いている");
  assert.equal(ctx.$("tags-toggle").getAttribute("aria-expanded"), "true");
  ctx.$("tags-toggle").click();
  assert.equal(ctx.$("tags-body").hidden, true);
  assert.equal(ctx.$("tags-summary").hidden, false);
  assert.equal(ctx.$("tags-summary").textContent, "選択中: 旅行、ホテル");
  assert.equal(ctx.$("tags-toggle").getAttribute("aria-expanded"), "false");
  ctx.$("tags-toggle").click();
  assert.equal(ctx.$("tags-body").hidden, false);
  assert.equal(ctx.$("tags-summary").hidden, true);
});

test("F1: 折りたたんだまま、選択中のタグがない・別のメモを開く、と要約が変わる", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行"]), memoWith([], { id: "m2", title: "空" })] }, "#m1");
  ctx.$("tags-toggle").click();
  assert.equal(ctx.$("tags-summary").textContent, "選択中: 旅行");
  ctx.$("new").click();
  assert.equal(ctx.$("tags-summary").textContent, "選択中のタグはありません");
});

test("F1: 折りたたみの状態は覚えていて、次に開いたときも同じ", async () => {
  const ctx = await setup();
  ctx.$("tags-toggle").click();
  assert.equal(ctx.dom.window.localStorage.getItem("memoLinker.tagsFolded.page"), "1");
  ctx.$("tags-toggle").click();
  assert.equal(ctx.dom.window.localStorage.getItem("memoLinker.tagsFolded.page"), "0");
});

test("F1: 折りたたんでいても、無効なタグがあって保存できないときは、自動で開いて警告を見せる", async () => {
  const ctx = await setup();
  ctx.$("tags-toggle").click();
  ctx.type(ctx.$("tags"), "よ");
  await ctx.save();
  assert.equal(ctx.$("tags-body").hidden, false, "開く");
  assert.equal(ctx.$("tags-error").hidden, false);
  assert.equal(ctx.doc.activeElement, ctx.$("tags"));
  assert.equal(ctx.dom.window.localStorage.getItem("memoLinker.tagsFolded.page"), "1", "自動で開いても、利用者の設定(折りたたみ)は書き換えない");
});

test("F1: 折りたたんでいても、タグ欄に書きかけの語は保存される", async () => {
  const ctx = await setup();
  chipEl(ctx, "旅行").click();
  ctx.type(ctx.$("tags"), "ねこ");
  ctx.$("tags-toggle").click();
  await ctx.save();
  assert.deepEqual(savedMemos(ctx)[0].tags, ["旅行", "ねこ"]);
});

// ---- サイドパネル(ページの横) ----
const panel = (seed = {}, session = {}) => setup(seed, "", { panel: true, session });

test("P1: サイドパネルは、背景スクリプトが指したメモを表示する(編集もできる)", async () => {
  const ctx = await panel({ memos: [memoWith(["料理"], { title: "夕飯" })] }, { panelMemo: { id: "m1", n: 1 } });
  assert.equal(ctx.$("title").value, "夕飯");
  assert.equal(chipEl(ctx, "料理").getAttribute("aria-pressed"), "true");
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), false);
  ctx.type(ctx.$("title"), "夕飯のメモ");
  await ctx.save();
  assert.equal(savedMemos(ctx)[0].title, "夕飯のメモ");
  assert.equal(savedMemos(ctx).length, 1, "新しいメモは作らず、同じメモを更新する");
  assert.equal(ctx.$("title").value, "夕飯のメモ", "保存後も、同じメモを表示している");
});

test("P1: サイドパネルは、最初はタグの欄が折りたたまれている", async () => {
  const ctx = await panel({ memos: [memoWith(["料理"])] }, { panelMemo: { id: "m1", n: 1 } });
  assert.equal(ctx.$("tags-body").hidden, true);
  assert.equal(ctx.$("tags-summary").textContent, "選択中: 料理");
  ctx.$("tags-toggle").click();
  assert.equal(ctx.dom.window.localStorage.getItem("memoLinker.tagsFolded.panel"), "0");
});

test("P2: メモが指されていないとき(または見つからないとき)は、空の案内になる", async () => {
  const a = await panel({ memos: [memoWith([])] });
  assert.equal(a.doc.body.classList.contains("panel-empty"), true);
  const b = await panel({ memos: [memoWith([])] }, { panelMemo: { id: "消えたメモ", n: 1 } });
  assert.equal(b.doc.body.classList.contains("panel-empty"), true);
  assert.ok(a.$("panel-empty").textContent.includes("クリックすると"));
});

test("P3: ページ上で別のメモをクリックする(パネルに出すメモが変わる)と、パネルの表示が切り替わる", async () => {
  const ctx = await panel({ memos: [memoWith([], { title: "一つ目" }), memoWith([], { id: "m2", title: "二つ目" })] }, { panelMemo: { id: "m1", n: 1 } });
  assert.equal(ctx.$("title").value, "一つ目");
  ctx.sessionStore.panelMemo = { id: "m2", n: 2 };
  ctx.fireChanged({ panelMemo: {} }, "session");
  await tick();
  assert.equal(ctx.$("title").value, "二つ目");
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), false);
});

test("P4: 「広い画面で開く」は、いまのメモを新しいタブで開き、サイドパネルを閉じる", async () => {
  const ctx = await panel({ memos: [memoWith([])] }, { panelMemo: { id: "m1", n: 1 } });
  ctx.$("open-wide").click();
  await tick();
  assert.deepEqual(ctx.tabsCreated.map((t) => t.url), ["chrome-extension://test/memos.html#m1"]);
  assert.equal(ctx.closed.length, 1, "パネルを閉じる");
  const empty = await panel();
  empty.$("open-wide").click();
  await tick();
  assert.equal(empty.tabsCreated[0].url, "chrome-extension://test/memos.html", "メモがなければ、管理画面だけを開く");
});

test("P5: サイドパネルは、アドレスの#(履歴)を書き換えない。広い画面の通常動作は変わらない", async () => {
  const p = await panel({ memos: [memoWith([])] }, { panelMemo: { id: "m1", n: 1 } });
  assert.equal(p.dom.window.location.hash, "");
  const w = await setup({ memos: [memoWith([])] }, "#m1");
  assert.equal(w.dom.window.location.hash, "#m1");
});

test("P6: パネルで削除すると、空の案内に戻る", async () => {
  const ctx = await panel({ memos: [memoWith([])] }, { panelMemo: { id: "m1", n: 1 } });
  ctx.$("delete").click();
  await tick();
  assert.equal(ctx.store.memos.length, 0);
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), true);
});

test("P7: マニフェストにサイドパネルの権限と既定のページがあり、ビルドで panel.html ができる", async () => {
  const m = JSON.parse(await readFile("manifest.json", "utf8"));
  assert.ok(m.permissions.includes("sidePanel"));
  assert.equal(m.side_panel.default_path, "panel.html");
  const dist = await readFile("dist/panel.html", "utf8");
  assert.ok(dist.includes('<body class="panel">'));
  assert.equal(dist.replace('<body class="panel">', "<body>"), await readFile("src/memos.html", "utf8"), "<body>の1か所以外は、メモ管理画面と同じ");
});
