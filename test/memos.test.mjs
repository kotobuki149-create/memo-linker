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
  const tabListeners = [];
  const sessionStore = { ...(opts.session ?? {}) };
  const tabsCreated = [];
  const closed = [];
  const saved = [];
  const store = { memos: [], dataVersion: 2, ...seed }; // dataVersion: 移行ずみ(移行のテストは、別に行う)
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
    tabs: {
      create: async (o) => (tabsCreated.push(o), {}),
      query: async () => [{ id: opts.tabId ?? 7 }], // サイドパネルが見ている、いまのタブ
      onActivated: { addListener: (fn) => tabListeners.push(fn) },
    },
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
  if (opts.hiddenPanel) Object.defineProperty(dom.window.document, "visibilityState", { get: () => "hidden" }); // パネルが見えていない(最小化など)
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
  return { dom, doc, $, type, blur, save, saved, messages, store, confirms, blobs, setConfirm: (v) => (answer = v), sessionStore, fireChanged, tabsCreated, closed, tabListeners };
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
  await tick();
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
  assert.equal(out.version, 4);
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
  await tick();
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

// ---- 新規メモ(N1・N2) ----
test("N1: 「新規メモ」で、「無題」のメモが一覧に加わり、選択されて編集画面が出る。既存のメモは変わらない", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行"], { title: "既存" })] });
  const before = JSON.stringify(ctx.store.memos[0]);
  ctx.$("new").click();
  await tick();
  assert.equal(ctx.store.memos.length, 2);
  assert.equal(JSON.stringify(ctx.store.memos[0]), before);
  const created = ctx.store.memos[1];
  assert.equal(created.title, "無題");
  assert.deepEqual(created.tags, []);
  assert.equal(ctx.doc.querySelectorAll("#list li").length, 2);
  assert.equal(ctx.doc.querySelector("#list li.active .t").textContent, "無題");
  assert.equal(ctx.$("title").value, "無題");
  assert.equal(ctx.dom.window.location.hash, "#" + created.id);
  assert.equal(ctx.doc.activeElement, ctx.$("title"));
});

test("N2: カレンダーの「この日付で新規メモ」も、「無題」のメモを日付つきで作って選択する", async () => {
  const ctx = await setup();
  ctx.$("tab-cal").click();
  [...ctx.$("day-panel").querySelectorAll("button")].find((b) => b.textContent === "この日付で新規メモ").click();
  await tick();
  const d = new Date();
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  assert.equal(ctx.store.memos.length, 1);
  assert.equal(ctx.store.memos[0].title, "無題");
  assert.deepEqual(ctx.store.memos[0].dates, [ymd], "カレンダーで選んだ日の、単発の日付");
  assert.equal(ctx.$("editor").hidden, false);
  assert.equal(ctx.$("calendar").hidden, true);
  assert.equal(ctx.$("title").value, "無題");
});

// ---- ドラッグのつまみ(H1〜H3) ----
const keyOn = (ctx, el, key) => el.dispatchEvent(new ctx.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

test("H1: タグとグループに6点のつまみがあり、button ではない。自分で追加したタグには出ない", async () => {
  const ctx = await setup({ memos: [memoWith(["ねこ"])] });
  ctx.$("tag-edit").click();
  assert.equal(ctx.doc.querySelectorAll("#tag-picker .tchip.edit .grip").length, 41);
  assert.equal(ctx.doc.querySelectorAll("#tag-picker .tg-gh .grip").length, 8);
  assert.equal(editChip(ctx, "ねこ").querySelector(".grip"), null);
  const g = editChip(ctx, "料理").querySelector(".grip");
  assert.equal(g.tagName, "SPAN");
  assert.equal(g.tabIndex, 0);
});

test("H2: つまみは、ドラッグの開始条件を変えない(名前に触れても、つまみに触れても動く。削除ボタンでは動かない)", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  const chip = editChip(ctx, "料理");
  mouseDown(ctx, chip.querySelector(".grip"));
  assert.equal(chip.draggable, true);
  mouseDown(ctx, chip.querySelector(".name"));
  assert.equal(chip.draggable, true);
  mouseDown(ctx, chip.querySelector("button"));
  assert.equal(chip.draggable, false);
});

test("H3: キーボードで、タグを←→でグループ内、↑↓でグループ間(最後は「非表示のタグ」)へ動かせる。つまみにフォーカスが残る", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  keyOn(ctx, editChip(ctx, "料理").querySelector(".grip"), "ArrowLeft");
  await tick();
  assert.deepEqual(storedTags(ctx, "food"), ["料理", "レシピ", "カフェ", "グルメ"]);
  assert.equal(ctx.doc.activeElement, editChip(ctx, "料理").querySelector(".grip"));
  keyOn(ctx, editChip(ctx, "料理").querySelector(".grip"), "ArrowDown");
  await tick();
  assert.equal(storedTags(ctx, "travel")[0], "料理");
  keyOn(ctx, editChip(ctx, "パソコン").querySelector(".grip"), "ArrowDown");
  await tick();
  assert.deepEqual(storedTags(ctx, "hidden"), ["パソコン"]);
});

test("H3: キーボードで、並びが変わらないときは保存しない。グループは↑↓で動く", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  keyOn(ctx, editChip(ctx, "レシピ").querySelector(".grip"), "ArrowLeft");
  await tick();
  assert.equal(ctx.store.tagGroups, undefined, "保存されていない");
  keyOn(ctx, groupEl(ctx, "食").querySelector(".tg-gh .grip"), "ArrowDown");
  await tick();
  assert.deepEqual(ctx.store.tagGroups.map((g) => g.id).slice(0, 3), ["money", "travel", "food"]);
});

// ---- 自動保存(A1〜A6) ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTOSAVE_WAIT = 1250; // AUTOSAVE_MS(1秒)より少し長く待つ
const memoWrites = (ctx) => ctx.saved.filter((o) => "memos" in o);

test("A1: 入力が止まって1秒たつと、自動で保存される(「自動保存しました」と出る)", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存" })] }, "#m1");
  ctx.type(ctx.$("title"), "書き換え");
  await wait(300);
  assert.equal(memoWrites(ctx).length, 0, "入力の直後には保存しない");
  await wait(AUTOSAVE_WAIT - 300);
  assert.equal(ctx.store.memos[0].title, "書き換え");
  assert.equal(ctx.$("status").textContent, "自動保存しました");
  assert.equal(ctx.$("title").value, "書き換え", "入力欄は触らない");
});

test("A2: 続けて入力している間は保存を延ばし、最後の内容を1回だけ保存する", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存" })] }, "#m1");
  ctx.type(ctx.$("body"), "あ");
  await wait(600);
  ctx.type(ctx.$("body"), "あい");
  await wait(600);
  assert.equal(memoWrites(ctx).length, 0);
  await wait(AUTOSAVE_WAIT - 600);
  assert.equal(memoWrites(ctx).length, 1);
  assert.equal(ctx.store.memos[0].body, "あい");
});

test("A3: タグの付け外し・日付・色の変更も、自動で保存される", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存" })] }, "#m1");
  chipEl(ctx, "旅行").click();
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].tags, ["旅行"]);
  ctx.doc.querySelector("#swatches .swatch:nth-child(2)").click();
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos[0].color, "#ffb3d1");
});

test("A4: 2文字未満のタグが選ばれているあいだは、自動では保存しない", async () => {
  const ctx = await setup({ memos: [memoWith(["よ"], { title: "既存" })] }, "#m1");
  ctx.type(ctx.$("title"), "書き換え");
  await wait(AUTOSAVE_WAIT);
  assert.equal(memoWrites(ctx).length, 0);
  assert.equal(ctx.$("title").value, "書き換え", "入力は残る");
});

test("A5: 別のメモへ移る前に、編集中の内容を保存する", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "一つ目" }), memoWith([], { id: "m2", title: "二つ目" })] }, "#m1");
  ctx.type(ctx.$("title"), "一つ目を直した");
  [...ctx.doc.querySelectorAll("#list li")].find((li) => li.textContent === "二つ目").click();
  await tick();
  assert.equal(ctx.store.memos.find((m) => m.id === "m1").title, "一つ目を直した");
  assert.equal(ctx.$("title").value, "二つ目");
});

test("A6: 保存ボタンで保存したあとに、自動保存が重ねて保存しない。削除したメモは、よみがえらない", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存" })] }, "#m1");
  ctx.type(ctx.$("title"), "直した");
  await ctx.save();
  assert.equal(memoWrites(ctx).length, 1);
  await wait(AUTOSAVE_WAIT);
  assert.equal(memoWrites(ctx).length, 1, "同じ内容なので、保存しない");
  ctx.type(ctx.$("title"), "さらに直した");
  ctx.$("delete").click();
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos.length, 0);
});

test("A7: 新規メモに入力すると、同じメモが自動保存される(メモが増えない)。メモがない画面で入力すると、新しいメモになる", async () => {
  const ctx = await setup({ memos: [memoWith([])] });
  ctx.$("new").click();
  await tick();
  ctx.type(ctx.$("title"), "買い物");
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos.length, 2);
  assert.equal(ctx.store.memos[1].title, "買い物");
  const empty = await setup();
  empty.type(empty.$("body"), "思いついたこと");
  await wait(AUTOSAVE_WAIT);
  assert.equal(empty.store.memos.length, 1);
  assert.equal(empty.dom.window.location.hash, "#" + empty.store.memos[0].id);
  assert.equal(empty.$("body").value, "思いついたこと");
});

// ---- 「!」ボタン(I1・I2)とタグ専用の画面(E1) ----
test("I1: 説明文は「!」ボタンに移り、タイトルだけが残る。押すと開き、もう一度・Esc・外側のクリックで閉じる", async () => {
  const ctx = await setup();
  assert.equal(ctx.doc.querySelector(".fold-head label").textContent, "タグ");
  assert.equal(ctx.doc.querySelector("#info-dates").previousElementSibling.querySelector("label").textContent, "日付");
  const btn = ctx.doc.querySelector('button.info[aria-controls="info-dates"]');
  const pop = ctx.$("info-dates");
  assert.equal(pop.hidden, true);
  assert.match(pop.textContent, /毎年くり返す/, "説明文は、schedule.ts の設定から作られる");
  assert.match(pop.textContent, /当日は1種類、3日以内は2種類/);
  btn.click();
  assert.equal(pop.hidden, false);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  btn.click();
  assert.equal(pop.hidden, true);
  btn.click();
  ctx.doc.dispatchEvent(new ctx.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(pop.hidden, true);
  btn.click();
  ctx.$("title").click();
  assert.equal(pop.hidden, true, "外側のクリックで閉じる");
});

test("I2: タグの編集画面の説明と「非表示のタグ」の説明も「!」ボタンに入り、描き直しても動く", async () => {
  const ctx = await setup();
  ctx.$("tag-edit").click();
  assert.equal(ctx.doc.querySelector("#tag-picker .tg-hint"), null, "説明の文は、画面に出していない");
  const top = ctx.doc.querySelector("#tag-picker .title-row");
  assert.equal(top.querySelector(".tg-title").textContent, "タグの編集");
  const btn = top.querySelector("button.info");
  const pop = ctx.doc.getElementById(btn.getAttribute("aria-controls"));
  assert.equal(pop.hidden, true);
  btn.click();
  assert.equal(pop.hidden, false);
  assert.match(pop.textContent, /ダブルクリック/);
  const hbtn = groupEl(ctx, "非表示のタグ").querySelector("button.info");
  hbtn.click();
  assert.equal(ctx.doc.getElementById(hbtn.getAttribute("aria-controls")).hidden, false);
  assert.equal(pop.hidden, true, "別の「!」を押すと、前のは閉じる");
});

test("E1: 「タグを編集」中は、画面がタグ専用に切り替わり(ページは移らない)、終えると戻る", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行"])] }, "#m1");
  assert.equal(ctx.doc.body.classList.contains("tag-editing"), false);
  ctx.$("tag-edit").click();
  assert.equal(ctx.doc.body.classList.contains("tag-editing"), true);
  assert.equal(ctx.dom.window.location.hash, "#m1", "アドレスは変わらない");
  ctx.$("tag-edit").click();
  assert.equal(ctx.doc.body.classList.contains("tag-editing"), false);
  assert.ok(chipEl(ctx, "旅行"), "通常の表示に戻る");
});

// ---- メモ単位の非表示(HIDE1〜) と、画面にないフィールドの保全 ----
const hiddenList = (ctx) => ctx.store.hiddenMemos ?? [];

test("HIDE1: 「このメモを表示しない」で、そのメモが非表示になる。メモ本体(更新時刻・タグ)は変わらない", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行", "ホテル", "温泉"], { title: "京都" })] }, "#m1");
  const before = JSON.stringify(ctx.store.memos);
  assert.equal(ctx.$("hide").textContent, "このメモを表示しない");
  assert.equal(ctx.$("hidden-note").hidden, true);
  ctx.$("hide").click();
  await tick();
  assert.deepEqual(hiddenList(ctx), ["m1"]);
  assert.equal(JSON.stringify(ctx.store.memos), before, "メモは書き換えない(更新時刻も、色の優先順位に影響しない)");
  assert.equal(ctx.$("hide").textContent, "再表示する");
  assert.equal(ctx.$("hidden-note").hidden, false);
  assert.equal(ctx.doc.querySelector("#list li.hidden-memo .badge").textContent, "非表示", "一覧で確認できる");
});

test("HIDE2: 「再表示する」で、非表示の一覧から外れる(ほかのメモの非表示は変わらない)", async () => {
  const ctx = await setup({ memos: [memoWith([]), memoWith([], { id: "m2", title: "別" })], hiddenMemos: ["m1", "m2"] }, "#m1");
  assert.equal(ctx.$("hide").textContent, "再表示する");
  ctx.$("hide").click();
  await tick();
  assert.deepEqual(hiddenList(ctx), ["m2"]);
  assert.equal(ctx.$("hide").textContent, "このメモを表示しない");
});

test("HIDE3: メモを編集・保存・自動保存しても、非表示は外れない(自動では復活しない)", async () => {
  const ctx = await setup({ memos: [memoWith(["旅行"])], hiddenMemos: ["m1"] }, "#m1");
  ctx.type(ctx.$("title"), "直した");
  await ctx.save();
  assert.deepEqual(hiddenList(ctx), ["m1"]);
  chipEl(ctx, "ホテル").click();
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(hiddenList(ctx), ["m1"]);
  assert.deepEqual(ctx.store.memos[0].tags, ["旅行", "ホテル"], "編集は保存されている");
});

test("HIDE4: メモが選ばれていないときは、ボタンを押せない", async () => {
  const ctx = await setup();
  assert.equal(ctx.$("hide").disabled, true);
});

test("HIDE5: 別のメモの非表示は、選んだメモの表示に影響しない", async () => {
  const ctx = await setup({ memos: [memoWith([]), memoWith([], { id: "m2", title: "別" })], hiddenMemos: ["m2"] }, "#m1");
  assert.equal(ctx.$("hidden-note").hidden, true);
  assert.equal(ctx.doc.querySelectorAll("#list li.hidden-memo").length, 1);
});

test("HIDE6: メモを削除すると、非表示の一覧からもそのIDを外す", async () => {
  const ctx = await setup({ memos: [memoWith([]), memoWith([], { id: "m2" })], hiddenMemos: ["m1", "m2"] }, "#m1");
  ctx.$("delete").click();
  await tick(60);
  assert.deepEqual(ctx.store.memos.map((m) => m.id), ["m2"]);
  assert.deepEqual(hiddenList(ctx), ["m2"]);
});

test("HIDE7: 書き出しに非表示の一覧が入る。読み込みは、いまの非表示に足すだけで、再表示にはしない", async () => {
  const ctx = await setup({ memos: [memoWith([])], hiddenMemos: ["m1"] });
  ctx.$("export").click();
  const out = JSON.parse(await ctx.blobs.at(-1).text());
  assert.equal(out.version, 4);
  assert.deepEqual(out.hiddenMemos, ["m1"]);
  assert.equal("events" in out, false, "予定は日付に統合した(書き出しに含めない)");
  await doImport(ctx, { version: 3, memos: [memoWith([], { id: "imp" })], hiddenMemos: ["imp", 5, ""] });
  assert.deepEqual(hiddenList(ctx).sort(), ["imp", "m1"], "不正な項目は捨て、足すだけ");
  await doImport(ctx, { version: 2, memos: [memoWith([], { id: "m1" })] }); // 旧形式(非表示の情報なし)
  assert.deepEqual(hiddenList(ctx).sort(), ["imp", "m1"], "読み込みで再表示にならない");
});

test("HIDE8: 画面にないフィールド(予定・重要度)は、保存・自動保存・読み込みで消えない", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存", eventId: "e1", importance: "important" })] }, "#m1");
  ctx.type(ctx.$("title"), "直した");
  await ctx.save();
  assert.equal(ctx.store.memos[0].eventId, "e1");
  assert.equal(ctx.store.memos[0].importance, "important");
  ctx.type(ctx.$("body"), "本文");
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos[0].body, "本文");
  assert.equal(ctx.store.memos[0].eventId, "e1");
  await doImport(ctx, { version: 3, memos: [memoWith([], { id: "imp", eventId: "e2", importance: "important" })] });
  const imp = ctx.store.memos.find((m) => m.id === "imp");
  assert.deepEqual([imp.eventId, imp.importance], ["e2", "important"]);
});

// ---- 日付(予定を統合した、メモの日付)と完了 ----
const todayFull = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dayFull = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const chips = (ctx) => [...ctx.doc.querySelectorAll("#date-chips .chip")];
const chipBtn = (chip, text) => [...chip.querySelectorAll("button")].find((b) => b.textContent === text);

test("DT1: メモに日付を1つ設定できる(単発)。設定すると自動保存され、新しい日付の入力欄は隠れる(1メモ1日付)", async () => {
  const ctx = await setup({ memos: [memoWith([])] }, "#m1");
  assert.equal(ctx.$("date-add").hidden, false);
  ctx.type(ctx.$("add-date"), "2026-12-20", "change");
  assert.match(chips(ctx)[0].textContent, /2026年12月20日/);
  assert.equal(ctx.$("date-add").hidden, true, "新しく設定できる日付は1つだけ");
  assert.equal(ctx.$("add-date").value, "");
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].dates, ["2026-12-20"]);
  assert.equal("doneDates" in ctx.store.memos[0], false);
});

test("DT2: 「毎年くり返す」を選ぶと、毎年の日付(MM-DD)として設定される", async () => {
  const ctx = await setup({ memos: [memoWith([])] }, "#m1");
  ctx.$("date-yearly").checked = true;
  ctx.type(ctx.$("add-date"), "2026-12-20", "change");
  assert.match(chips(ctx)[0].textContent, /毎年 12月20日/);
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].dates, ["12-20"]);
});

test("DT3: 日付を外すと、完了の記録も外れ、入力欄がまた出る。日付を設定しなくても、メモは使える", async () => {
  const ctx = await setup({ memos: [memoWith([], { dates: ["2026-12-20"], doneDates: ["2026-12-20"] })] }, "#m1");
  chipBtn(chips(ctx)[0], "×").click();
  assert.equal(chips(ctx).length, 0);
  assert.equal(ctx.$("date-add").hidden, false);
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].dates, []);
  assert.equal("doneDates" in ctx.store.memos[0], false);
});

test("DT4: 完了にする・取り消す。完了は、その日付の発生日ごとに記録される(日付の状態は文字で出る)", async () => {
  const day = dayFull(2);
  const ctx = await setup({ memos: [memoWith([], { dates: [day] })] }, "#m1");
  assert.match(chips(ctx)[0].textContent, /あと2日/);
  chipBtn(chips(ctx)[0], "完了にする").click();
  assert.match(chips(ctx)[0].textContent, /完了/);
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].doneDates, [day]);
  assert.deepEqual(ctx.store.memos[0].dates, [day], "日付は残る");
  chipBtn(chips(ctx)[0], "完了を取り消す").click();
  await wait(AUTOSAVE_WAIT);
  assert.equal("doneDates" in ctx.store.memos[0], false);
});

test("DT5: 毎年の日付の完了は、次に来る日(その年)の分だけを記録する", async () => {
  const day = dayFull(1);
  const ctx = await setup({ memos: [memoWith([], { dates: [day.slice(5)] })] }, "#m1");
  chipBtn(chips(ctx)[0], "完了にする").click();
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].doneDates, [day], "その年の発生日");
  assert.deepEqual(ctx.store.memos[0].dates, [day.slice(5)], "毎年の日付そのものは、残る(来年は、また有効)");
});

test("DT6: 複数の日付を持つ古いメモは、そのまま全部表示し、日付ごとに完了を操作できる(1つ完了しても、ほかは変わらない)", async () => {
  const a = dayFull(1);
  const b = dayFull(2);
  const ctx = await setup({ memos: [memoWith([], { dates: ["12-07", a, b] })] }, "#m1");
  assert.equal(chips(ctx).length, 3);
  assert.equal(ctx.$("date-add").hidden, true);
  chipBtn(chips(ctx)[1], "完了にする").click();
  await wait(AUTOSAVE_WAIT);
  assert.deepEqual(ctx.store.memos[0].doneDates, [a]);
  assert.match(chips(ctx)[1].textContent, /完了/);
  assert.match(chips(ctx)[2].textContent, /あと2日/, "別の日付の状態は、変わらない");
});

test("DT7: 日付の説明文と、設定の見出しは、schedule.ts の設定から作られる(数字が画面に固定されていない)", async () => {
  const ctx = await setup();
  assert.match(ctx.$("info-dates").textContent, /当日は1種類、3日以内は2種類、それ以外は通常の3種類/);
  assert.equal(ctx.$("tc-soon-label").textContent, "期限が近い(3日以内)");
});

test("DT8: カレンダーに、日付のあるメモが出る(単発はその日、毎年は毎年その月日)。日付を選ぶと、その日のメモを開ける", async () => {
  const ctx = await setup({ memos: [memoWith([], { id: "m1", title: "単発", dates: [todayFull()] }), memoWith([], { id: "m2", title: "毎年", dates: [todayFull().slice(5)] }), memoWith([], { id: "m3", title: "別の日", dates: ["2000-01-01"] })] });
  ctx.$("tab-cal").click();
  const panelText = ctx.$("day-panel").textContent;
  assert.ok(panelText.includes("単発") && panelText.includes("毎年"));
  assert.ok(!panelText.includes("別の日"));
  const row = [...ctx.$("day-panel").querySelectorAll("li")].find((li) => li.textContent.includes("単発"));
  row.click();
  assert.equal(ctx.$("title").value, "単発");
});

test("DT9: 旧い形式のデータ(予定が別)で開くと、日付に統合される。控えが残り、予定のないメモも消えない", async () => {
  const ctx = await setup({
    dataVersion: 1,
    memos: [memoWith(["旅行", "ホテル", "温泉"], { id: "m1", title: "京都旅行", eventId: "e1", dates: ["12-07"] })],
    events: [{ id: "e1", title: "京都", date: "2026-12-20", done: true }, { id: "e2", title: "歯医者", date: "2026-12-25" }],
  });
  assert.equal(ctx.store.dataVersion, 2);
  const m1 = ctx.store.memos.find((m) => m.id === "m1");
  assert.deepEqual(m1.dates, ["12-07", "2026-12-20"]);
  assert.deepEqual(m1.doneDates, ["2026-12-20"]);
  const orphan = ctx.store.memos.find((m) => m.id === "event-e2");
  assert.deepEqual([orphan.title, orphan.dates], ["歯医者", ["2026-12-25"]]);
  assert.equal(ctx.store.backup_v1.memos.length, 1, "移行前の控え");
  assert.equal(ctx.store.events.length, 2, "元の予定のデータは残す");
  assert.ok([...ctx.doc.querySelectorAll("#list li .t")].some((e) => e.textContent === "歯医者"), "予定だったものが、メモとして一覧に出る");
});

test("DT10: 旧い書き出し(予定が別・version 3)を読み込むと、日付に統合して取り込む。不正な日付は捨てる", async () => {
  const ctx = await setup();
  await doImport(ctx, {
    version: 3,
    memos: [memoWith([], { id: "x", eventId: "e1", dates: ["12-07", "2026-02-30", "bad"], doneDates: ["2026-12-20", "nope"] })],
    events: [{ id: "e1", title: "予定", date: "2026-12-20", done: true }, { id: "e9", title: "紐付けなし", date: "2026-12-30" }],
  });
  const x = ctx.store.memos.find((m) => m.id === "x");
  assert.deepEqual(x.dates, ["12-07", "2026-12-20"], "不正な日付は捨て、予定の日付が加わる");
  assert.deepEqual(x.doneDates, ["2026-12-20"]);
  assert.ok(ctx.store.memos.some((m) => m.id === "event-e9" && m.title === "紐付けなし"));
});

test("DT11: 書き出し→読み込みで、日付と完了が、そのまま戻る", async () => {
  const a = await setup({ memos: [memoWith([], { dates: ["2026-12-20", "12-07"], doneDates: ["2026-12-20"] })] });
  a.$("export").click();
  const out = JSON.parse(await a.blobs.at(-1).text());
  const b = await setup();
  await doImport(b, out);
  assert.deepEqual(b.store.memos[0].dates, ["2026-12-20", "12-07"]);
  assert.deepEqual(b.store.memos[0].doneDates, ["2026-12-20"]);
});

// ---- 重要度(IMP1〜) ----
test("IMP1: 重要度は初期値が「通常」で、入力は任意。「重要」にすると自動保存され、一覧に文字で示す。通常に戻すと、フィールドごと持たない", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存" })] }, "#m1");
  assert.equal(ctx.$("imp-normal").getAttribute("aria-pressed"), "true");
  assert.equal(ctx.$("imp-important").getAttribute("aria-pressed"), "false");
  assert.equal("importance" in ctx.store.memos[0], false, "旧データは、そのまま");
  ctx.$("imp-important").click();
  assert.equal(ctx.$("imp-important").getAttribute("aria-pressed"), "true");
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos[0].importance, "important");
  assert.deepEqual(ctx.store.memos[0].tags, [], "ほかの内容は変わらない");
  assert.equal(ctx.doc.querySelector("#list li .badge").textContent, "重要");
  ctx.$("imp-normal").click();
  await wait(AUTOSAVE_WAIT);
  assert.equal("importance" in ctx.store.memos[0], false);
});

test("IMP2: 重要度を入力しなくても保存できる(タイトルだけ変えても、重要度のフィールドは増えない)", async () => {
  const ctx = await setup({ memos: [memoWith([], { title: "既存" })] }, "#m1");
  ctx.type(ctx.$("title"), "直した");
  await ctx.save();
  assert.equal("importance" in ctx.store.memos[0], false);
});

test("IMP3: メモを切り替えると、そのメモの重要度が出る。重要度の変更は、非表示を解除しない", async () => {
  const ctx = await setup({ memos: [memoWith([], { importance: "important" }), memoWith([], { id: "m2", title: "別" })], hiddenMemos: ["m2"] }, "#m1");
  assert.equal(ctx.$("imp-important").getAttribute("aria-pressed"), "true");
  [...ctx.doc.querySelectorAll("#list li")].find((li) => li.textContent.includes("別")).click();
  await tick();
  assert.equal(ctx.$("imp-normal").getAttribute("aria-pressed"), "true");
  ctx.$("imp-important").click();
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos.find((m) => m.id === "m2").importance, "important");
  assert.deepEqual(ctx.store.hiddenMemos, ["m2"], "重要にしても、非表示のまま");
});

// ---- サイドパネルの一覧(このページに関連するメモ)と、自動の再表示抑制 ----
const MM = (memoId, extra = {}) => ({ memoId, tier: "normal", days: null, important: false, kinds: 3, updatedAt: 1, ...extra });
const withTab = (matched, tabId = 7) => ({ tabResults: { [String(tabId)]: matched } });
const items = (ctx) => [...ctx.doc.querySelectorAll("#pl-items li")];
const suppressionOf = (ctx, id) => ctx.store.suppressions?.[id];
const HOUR_MS = 60 * 60 * 1000;
const near = (value, expected, tol = 5000) => Math.abs(value - expected) <= tol;

test("L1: アイコンから開くと(id が空)、いまのタブの関連メモを、優先順位の順に一覧する(タイトル・タグ・本文の一部・文字のラベル)", async () => {
  const memosSeed = [
    memoWith(["旅行", "ホテル", "温泉"], { id: "a", title: "京都旅行", body: "清水寺と金閣寺を回る予定。".repeat(8) }),
    memoWith(["仕事"], { id: "b", title: "報告" }),
  ];
  const ctx = await panel({ memos: memosSeed }, { panelMemo: { id: "", n: 1 }, ...withTab([MM("a", { tier: "today", days: 0, important: true }), MM("b")]) });
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), true, "一覧の画面(メモは選ばれていない)");
  assert.deepEqual(items(ctx).map((li) => li.querySelector(".pl-title").textContent), ["京都旅行", "報告"]);
  const first = items(ctx)[0];
  assert.deepEqual([...first.querySelectorAll(".pl-lbl")].map((e) => e.textContent), ["予定当日", "重要"]);
  assert.equal(first.querySelector(".pl-tags").textContent, "旅行、ホテル、温泉");
  assert.ok(first.querySelector(".pl-body").textContent.endsWith("…"), "本文の冒頭だけ(50文字まで)");
  assert.equal([...first.querySelector(".pl-body").textContent].length, 51);
  assert.equal(ctx.$("pl-empty").hidden, true);
});

test("L2: 一覧は最大3件。非表示のメモ・見つからないメモは出さない。関連メモがなければ、その旨を出す", async () => {
  const seed = ["a", "b", "c", "d", "e"].map((id) => memoWith([], { id, title: id }));
  const ctx = await panel({ memos: seed, hiddenMemos: ["b"] }, { panelMemo: { id: "", n: 1 }, ...withTab(["a", "b", "c", "d", "e", "ghost"].map((id) => MM(id))) });
  assert.deepEqual(items(ctx).map((li) => li.dataset.memoId), ["a", "c", "d"], "非表示を除いて、最大3件");
  const none = await panel({ memos: seed }, { panelMemo: { id: "", n: 1 } });
  assert.equal(items(none).length, 0);
  assert.equal(none.$("pl-empty").hidden, false);
});

test("L3: パネルに表示した時点から、そのメモを1時間、自動で再表示しない(メモ単位。保存はブラウザを再起動しても残る)", async () => {
  const seed = [memoWith([], { id: "a", title: "A" }), memoWith([], { id: "b", title: "B" }), memoWith([], { id: "c", title: "C" })];
  const ctx = await panel({ memos: seed }, { panelMemo: { id: "", n: 1 }, ...withTab([MM("a"), MM("b")]) });
  const t = Date.now();
  assert.ok(near(suppressionOf(ctx, "a"), t + HOUR_MS));
  assert.ok(near(suppressionOf(ctx, "b"), t + HOUR_MS));
  assert.equal(suppressionOf(ctx, "c"), undefined, "表示していないメモには、触れない");
  assert.equal(ctx.store.hiddenMemos, undefined, "非表示とは別のキーで管理する");
});

test("L4: すでに抑制中のメモは、再描画しても抑制を延ばさない", async () => {
  const until = Date.now() + 10 * 60 * 1000;
  const ctx = await panel({ memos: [memoWith([], { id: "a", title: "A" })], suppressions: { a: until } }, { panelMemo: { id: "", n: 1 }, ...withTab([MM("a")]) });
  ctx.sessionStore.tabResults = withTab([MM("a")]).tabResults;
  ctx.fireChanged({ tabResults: {} }, "session");
  await tick();
  assert.equal(suppressionOf(ctx, "a"), until);
});

test("L5: バッジ(タブの結果)が届いただけでは、抑制は始まらない。パネルが見えていないときも始まらない", async () => {
  const seed = [memoWith([], { id: "a", title: "A" })];
  const wide = await setup({ memos: seed }, "", { session: withTab([MM("a")]) }); // サイドパネルではない広い画面
  assert.equal(wide.store.suppressions, undefined);
  const hid = await setup({ memos: seed }, "", { panel: true, hiddenPanel: true, session: { panelMemo: { id: "", n: 1 }, ...withTab([MM("a")]) } });
  assert.equal(items(hid).length, 1, "一覧は出る");
  assert.equal(hid.store.suppressions, undefined, "見えていないので、表示したことにしない");
});

test("L6: ハイライトのクリックで詳細が表示されたときも、そのメモの抑制が始まる。一覧へ戻れる", async () => {
  const seed = [memoWith([], { id: "a", title: "A" }), memoWith([], { id: "b", title: "B" })];
  const ctx = await panel({ memos: seed }, { panelMemo: { id: "a", n: 1 }, ...withTab([MM("a"), MM("b")]) });
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), false);
  assert.ok(near(suppressionOf(ctx, "a"), Date.now() + HOUR_MS));
  assert.equal(suppressionOf(ctx, "b"), undefined, "詳細を見たメモだけ");
  ctx.$("panel-back").click();
  await tick();
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), true);
  assert.equal(items(ctx).length, 2);
});

test("L7: 一覧から「開く」で詳細に移る。アイコンを押し直す(id が空)と、一覧に戻る", async () => {
  const seed = [memoWith([], { id: "a", title: "A" })];
  const ctx = await panel({ memos: seed }, { panelMemo: { id: "", n: 1 }, ...withTab([MM("a")]) });
  [...items(ctx)[0].querySelectorAll("button")].find((b) => b.textContent === "開く").click();
  assert.equal(ctx.$("title").value, "A");
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), false);
  ctx.sessionStore.panelMemo = { id: "", n: 2 };
  ctx.fireChanged({ panelMemo: {} }, "session");
  await tick();
  assert.equal(ctx.doc.body.classList.contains("panel-empty"), true);
});

test("L8: 一覧の「このメモを表示しない」で、そのメモが非表示になり、一覧から消える(ほかのメモは残る)", async () => {
  const seed = [memoWith([], { id: "a", title: "A" }), memoWith([], { id: "b", title: "B" })];
  const ctx = await panel({ memos: seed }, { panelMemo: { id: "", n: 1 }, ...withTab([MM("a"), MM("b")]) });
  [...items(ctx)[0].querySelectorAll("button")].find((b) => b.textContent === "このメモを表示しない").click();
  await tick();
  assert.deepEqual(ctx.store.hiddenMemos, ["a"]);
  assert.deepEqual(items(ctx).map((li) => li.dataset.memoId), ["b"]);
});

test("L9: タブを切り替えると、そのタブの関連メモを出す", async () => {
  const seed = [memoWith([], { id: "a", title: "A" }), memoWith([], { id: "b", title: "B" })];
  const ctx = await panel({ memos: seed }, { panelMemo: { id: "", n: 1 }, tabResults: { 7: [MM("a")], 8: [MM("b")] } });
  assert.deepEqual(items(ctx).map((li) => li.dataset.memoId), ["a"]);
  ctx.sessionStore.tabResults = { 7: [MM("a")], 8: [MM("b")] };
  assert.equal(ctx.tabListeners.length, 1, "タブの切り替えを見ている");
});

test("S1: 管理画面で、抑制中のメモに案内と「抑制を解除」が出る。解除すると、すぐ候補に戻る(非表示は変わらない)", async () => {
  const until = Date.now() + 30 * 60 * 1000;
  const ctx = await setup({ memos: [memoWith([], { id: "m1" })], suppressions: { m1: until }, hiddenMemos: ["m1"] }, "#m1");
  assert.equal(ctx.$("suppress-note").hidden, false);
  assert.match(ctx.$("suppress-text").textContent, /1時間/);
  assert.ok([...ctx.doc.querySelectorAll("#list li .badge")].some((b) => b.textContent === "抑制中"), "一覧にも文字で示す");
  ctx.$("unsuppress").click();
  await tick();
  assert.deepEqual(ctx.store.suppressions, {});
  assert.equal(ctx.$("suppress-note").hidden, true);
  assert.deepEqual(ctx.store.hiddenMemos, ["m1"], "抑制の解除は、非表示を解かない");
});

test("S2: 抑制中でないメモには、抑制の案内は出ない。非表示の解除は、抑制の状態を触らない", async () => {
  const until = Date.now() + 30 * 60 * 1000;
  const ctx = await setup({ memos: [memoWith([], { id: "m1" })], suppressions: { m1: until }, hiddenMemos: ["m1"] }, "#m1");
  ctx.$("hide").click(); // 再表示する
  await tick();
  assert.deepEqual(ctx.store.hiddenMemos, []);
  assert.equal(ctx.store.suppressions.m1, until, "抑制は、そのまま");
  const none = await setup({ memos: [memoWith([], { id: "m1" })] }, "#m1");
  assert.equal(none.$("suppress-note").hidden, true);
});

// ---- 色(自動)と設定タブ(SET1〜) ----
const swatchEls = (ctx) => [...ctx.doc.querySelectorAll("#swatches .swatch")];
const gotoSettings = (ctx) => ctx.$("tab-set").click();
const dotRgb = (li) => li.querySelector(".dot").style.backgroundColor;

test("COL1: 新規メモは色を保存しない(自動)。色を選ぶと保存され、「自動」で外れる。色を選ばなくても使える", async () => {
  const ctx = await setup({ memos: [memoWith([])] });
  ctx.$("new").click();
  await tick();
  const created = ctx.store.memos.at(-1);
  assert.equal("color" in created, false, "色を要求しない");
  assert.equal(ctx.$("color-auto").getAttribute("aria-pressed"), "true");
  swatchEls(ctx)[1].click();
  await wait(AUTOSAVE_WAIT);
  assert.equal(ctx.store.memos.at(-1).color, "#ffb3d1");
  assert.equal(ctx.$("color-auto").getAttribute("aria-pressed"), "false");
  ctx.$("color-auto").click();
  await wait(AUTOSAVE_WAIT);
  assert.equal("color" in ctx.store.memos.at(-1), false);
});

test("COL2: 既存メモの色は、勝手に変わらない(開いて保存しても、そのまま)。色のないメモを保存しても、色は付かない", async () => {
  const ctx = await setup({ memos: [memoWith([], { color: "#c6ef6b" }), memoWith([], { id: "m2", title: "色なし" })] }, "#m1");
  assert.equal(ctx.$("color-auto").getAttribute("aria-pressed"), "false");
  assert.ok(swatchEls(ctx)[2].classList.contains("active"));
  ctx.type(ctx.$("title"), "直した");
  await ctx.save();
  assert.equal(ctx.store.memos.find((m) => m.id === "m1").color, "#c6ef6b");
  [...ctx.doc.querySelectorAll("#list li")].find((li) => li.textContent.includes("色なし")).click();
  await tick();
  ctx.type(ctx.$("title"), "色なしを直した");
  await ctx.save();
  assert.equal("color" in ctx.store.memos.find((m) => m.id === "m2"), false);
});

test("COL3: 一覧の点の色は、色が保存されていればその色、未設定なら、自動配色では日付の緊急度の色", async () => {
  const day = (n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const ctx = await setup({
    memos: [memoWith([], { id: "a", title: "A" }), memoWith([], { id: "b", title: "B", dates: [day(0)] }), memoWith([], { id: "c", title: "C", dates: [day(0)], color: "#00ff00" })],
  });
  const dot = (t) => dotRgb([...ctx.doc.querySelectorAll("#list li")].find((li) => li.textContent.includes(t)));
  assert.equal(dot("A"), "rgb(255, 241, 118)", "日付なし: 通常の黄");
  assert.equal(dot("B"), "rgb(255, 138, 128)", "日付が当日: 当日の色");
  assert.equal(dot("C"), "rgb(0, 255, 0)", "保存された色が優先");
});

test("SET1: 設定タブが開く。マーカーの表示(通常 / 控えめ / 非表示)を切り替えると保存され、ほかの設定は消えない(初期は通常)", async () => {
  const ctx = await setup({ settings: { palette: ["#aabbcc", "#ddeeff"], colorMode: "manual" } });
  gotoSettings(ctx);
  assert.equal(ctx.$("settings").hidden, false);
  assert.equal(ctx.$("editor").hidden, true);
  assert.equal(ctx.$("mk-normal").getAttribute("aria-pressed"), "true");
  ctx.$("mk-subtle").click();
  await tick();
  assert.equal(ctx.store.settings.markerStyle, "subtle");
  assert.deepEqual(ctx.store.settings.palette, ["#aabbcc", "#ddeeff"], "パレットは残る");
  assert.equal(ctx.store.settings.colorMode, "manual");
  assert.equal(ctx.$("mk-subtle").getAttribute("aria-pressed"), "true");
  ctx.$("mk-off").click();
  await tick();
  assert.equal(ctx.store.settings.markerStyle, "off");
});

test("SET2: 配色(自動 / 手動)の切り替えと、自動配色の色の変更・初期色に戻す", async () => {
  const ctx = await setup();
  gotoSettings(ctx);
  assert.equal(ctx.$("cm-auto").getAttribute("aria-pressed"), "true");
  assert.equal(ctx.$("tc-today").value, "#ff8a80");
  ctx.$("cm-manual").click();
  await tick();
  assert.equal(ctx.store.settings.colorMode, "manual");
  ctx.type(ctx.$("tc-today"), "#123456", "change");
  await tick();
  assert.equal(ctx.store.settings.tierColors.today, "#123456");
  assert.equal(ctx.store.settings.tierColors.soon, "#ffb74d", "ほかの段階の色は、そのまま");
  ctx.$("tc-reset").click();
  await tick();
  assert.equal(ctx.store.settings.tierColors.today, "#ff8a80");
  assert.equal(ctx.store.settings.colorMode, "manual", "配色の方式は、変わらない");
});

test("SET3: 読みにくい色(文字とのコントラスト比が4.5未満)を選ぶと、警告を出す。直せば消える", async () => {
  const ctx = await setup();
  gotoSettings(ctx);
  assert.equal(ctx.$("tc-warn").hidden, true);
  ctx.type(ctx.$("tc-soon"), "#222222", "change");
  await tick();
  assert.equal(ctx.$("tc-warn").hidden, false);
  assert.match(ctx.$("tc-warn").textContent, /期限が近い.*読みにくく/);
  ctx.type(ctx.$("tc-soon"), "#ffb74d", "change");
  await tick();
  assert.equal(ctx.$("tc-warn").hidden, true);
});

test("SET4: パレットの色を、設定で追加・削除できる(最後の1色は消せない)。編集画面には、追加・削除の操作がない", async () => {
  const ctx = await setup();
  assert.equal(ctx.doc.querySelector("#editor #add-color, #editor #del-color"), null);
  gotoSettings(ctx);
  ctx.type(ctx.$("pal-add"), "#123456", "change");
  await tick();
  assert.deepEqual(ctx.store.settings.palette.at(-1), "#123456");
  const dels = () => [...ctx.doc.querySelectorAll("#pal-swatches .pal-item button")];
  assert.equal(dels().length, 4);
  dels()[0].click();
  await tick();
  assert.deepEqual(ctx.store.settings.palette, ["#ffb3d1", "#c6ef6b", "#123456"]);
  for (let i = 0; i < 2; i++) {
    dels()[0].click();
    await tick();
  }
  assert.equal(ctx.store.settings.palette.length, 1);
  assert.equal(dels()[0].disabled, true, "最後の1色は削除できない");
});

test("SET5: 「すべてのメモの色を自動に戻す」は、確認のうえで、色だけを外す(内容・更新時刻は変えない)。「いいえ」なら何も変えない", async () => {
  const seed = [memoWith(["旅行"], { id: "a", title: "A", color: "#c6ef6b", updatedAt: 111 }), memoWith([], { id: "b", title: "B", updatedAt: 222 })];
  const ctx = await setup({ memos: seed });
  gotoSettings(ctx);
  ctx.setConfirm(false);
  ctx.$("colors-reset-all").click();
  await tick();
  assert.equal(ctx.store.memos[0].color, "#c6ef6b");
  ctx.setConfirm(true);
  ctx.$("colors-reset-all").click();
  await tick(60);
  assert.equal("color" in ctx.store.memos[0], false);
  assert.deepEqual([ctx.store.memos[0].title, ctx.store.memos[0].tags, ctx.store.memos[0].updatedAt], ["A", ["旅行"], 111]);
  assert.equal(ctx.store.memos[1].updatedAt, 222);
  assert.match(ctx.$("set-msg").textContent, /1件/);
});

test("SET6: 設定タブで、非表示のメモと、自動で表示を控えているメモを確認し、それぞれ再表示・解除できる(別々の操作)", async () => {
  const until = Date.now() + 20 * 60 * 1000;
  const ctx = await setup({ memos: [memoWith([], { id: "a", title: "隠した" }), memoWith([], { id: "b", title: "控え中" })], hiddenMemos: ["a"], suppressions: { b: until } });
  gotoSettings(ctx);
  const names = (id) => [...ctx.doc.querySelectorAll(`#${id} li .t`)].map((e) => e.textContent);
  assert.deepEqual(names("set-hidden"), ["隠した"]);
  assert.match(names("set-suppressed")[0], /^控え中\(あと約\d+分\)$/);
  assert.equal(ctx.$("set-hidden-empty").hidden, true);
  ctx.doc.querySelector("#set-suppressed li button").click();
  await tick();
  assert.deepEqual(ctx.store.suppressions, {});
  assert.deepEqual(ctx.store.hiddenMemos, ["a"], "抑制の解除は、非表示を解かない");
  ctx.doc.querySelector("#set-hidden li button").click();
  await tick();
  assert.deepEqual(ctx.store.hiddenMemos, []);
  assert.equal(ctx.$("set-hidden-empty").hidden, false);
});

test("SET7: 旧い形式の設定({ palette } だけ)でも、そのまま使える。別の画面での設定の変更も反映される", async () => {
  const ctx = await setup({ settings: { palette: ["#aabbcc"] } });
  assert.equal(swatchEls(ctx).length, 1);
  gotoSettings(ctx);
  assert.equal(ctx.$("cm-auto").getAttribute("aria-pressed"), "true");
  ctx.store.settings = { markerStyle: "off", palette: ["#aabbcc"] };
  ctx.fireChanged({ settings: {} }, "local");
  await tick();
  assert.equal(ctx.$("mk-off").getAttribute("aria-pressed"), "true");
});
