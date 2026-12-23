// 背景スクリプト: ハイライトのクリック → サイドパネル(失敗したら新しいタブ)、アイコンのクリック、タブごとの関連メモとバッジ
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

await build({ entryPoints: ["src/background.ts"], bundle: true, format: "iife", outfile: ".tmp/bg/background.js", logLevel: "silent" });
const code = await readFile(".tmp/bg/background.js", "utf8");

function load({ openResult = "ok", session = {}, local = { dataVersion: 2 } } = {}) {
  const calls = [];
  const badges = [];
  const listeners = {};
  const ev = (name) => ({ addListener: (fn) => (listeners[name] = fn) });
  const chrome = {
    runtime: { getURL: (p) => "chrome-extension://test/" + p, onMessage: ev("message"), onInstalled: ev("installed"), onStartup: ev("startup") },
    storage: {
      local: {
        get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in local).map((x) => [x, local[x]])),
        set: async (o) => void Object.assign(local, JSON.parse(JSON.stringify(o))),
      },
      session: {
        get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in session).map((x) => [x, session[x]])),
        set: async (o) => {
          const plain = JSON.parse(JSON.stringify(o));
          Object.assign(session, plain);
          calls.push(["session.set", plain]);
        },
      },
    },
    action: { setBadgeText: async (o) => void badges.push({ tabId: o.tabId, text: o.text }), setBadgeBackgroundColor: async () => {}, onClicked: ev("clicked") },
    tabs: { create: async (o) => calls.push(["tabs.create", o.url]), onUpdated: ev("tabUpdated"), onRemoved: ev("tabRemoved") },
    sidePanel: {
      open: (o) => {
        calls.push(["sidePanel.open", JSON.parse(JSON.stringify(o))]);
        if (openResult === "throw") throw new Error("sync");
        return openResult === "reject" ? Promise.reject(new Error("user gesture")) : Promise.resolve();
      },
    },
  };
  vm.runInNewContext(code, { chrome, console });
  return { calls, badges, session, local, send: (msg, sender) => listeners.message(msg, sender), click: (tab) => listeners.clicked(tab), updated: (id, info) => listeners.tabUpdated(id, info), removed: (id) => listeners.tabRemoved(id) };
}
const names = (calls) => calls.map((c) => c[0]);
const tick = () => new Promise((r) => setTimeout(r, 10));

test("ハイライトのクリック: サイドパネルを開き、出すメモを書き込む(パネルを開くのが最初)", async () => {
  const { calls, send } = load();
  send({ type: "open-memo", id: "m1" }, { tab: { id: 7, windowId: 3 } });
  await tick();
  assert.deepEqual(calls[0], ["sidePanel.open", { windowId: 3 }], "ユーザー操作の直後に呼ぶため、他の処理より先");
  assert.equal(calls[1][0], "session.set");
  assert.equal(calls[1][1].panelMemo.id, "m1");
  assert.ok(!names(calls).includes("tabs.create"), "開けたので、タブは作らない");
});

test("サイドパネルを開けなかったとき(非同期の失敗・同期の例外)は、これまでどおり新しいタブで開く", async () => {
  for (const openResult of ["reject", "throw"]) {
    const { calls, send } = load({ openResult });
    send({ type: "open-memo", id: "m1" }, { tab: { id: 7, windowId: 3 } });
    await tick();
    assert.deepEqual(calls.find((c) => c[0] === "tabs.create"), ["tabs.create", "chrome-extension://test/memos.html#m1"], openResult);
  }
});

test("タブの情報がないメッセージは、新しいタブで開く。関係のないメッセージは無視する", async () => {
  const a = load();
  a.send({ type: "open-memo", id: "m1" }, {});
  await tick();
  assert.deepEqual(names(a.calls), ["tabs.create"]);
  const b = load();
  b.send({ type: "other" }, { tab: { id: 1, windowId: 1 } });
  b.send({ type: "open-memo", id: 5 }, { tab: { id: 1, windowId: 1 } });
  b.send(undefined, { tab: { id: 1, windowId: 1 } });
  await tick();
  assert.deepEqual(b.calls, []);
});

const M = (memoId, extra = {}) => ({ memoId, tier: "normal", days: null, important: false, kinds: 3, updatedAt: 1, ...extra });
const sender = { tab: { id: 7, windowId: 3 } };

test("ページの関連メモ: タブごとに保存し、そのタブのバッジに件数を出す(バッジの件数だけでは、抑制を始めない)", async () => {
  const b = load();
  b.send({ type: "page-result", matched: [M("a"), M("b", { tier: "today", days: 0 })] }, sender);
  b.send({ type: "page-result", matched: [M("c")] }, { tab: { id: 9, windowId: 3 } });
  await tick();
  assert.deepEqual(b.badges.filter((x) => x.tabId === 7).at(-1), { tabId: 7, text: "2" });
  assert.deepEqual(b.badges.filter((x) => x.tabId === 9).at(-1), { tabId: 9, text: "1" });
  assert.deepEqual(Object.keys(b.session.tabResults).sort(), ["7", "9"]);
  assert.deepEqual(b.session.tabResults["7"].map((m) => m.memoId), ["a", "b"]);
  assert.equal("suppressions" in b.session, false, "バッジに出しただけでは、抑制の状態を作らない");
});

test("ページの関連メモ: 結果が空ならバッジを消し、そのタブの結果を捨てる。3件を超える分と不正な項目は捨てる", async () => {
  const b = load();
  b.send({ type: "page-result", matched: [M("a"), M("b"), M("c"), M("d"), { memoId: "bad", tier: "?" }, null] }, sender);
  await tick();
  assert.deepEqual(b.session.tabResults["7"].map((m) => m.memoId), ["a", "b", "c"]);
  assert.equal(b.badges.at(-1).text, "3");
  b.send({ type: "page-result", matched: [] }, sender);
  await tick();
  assert.equal(b.badges.at(-1).text, "");
  assert.equal("7" in b.session.tabResults, false);
});

test("タブのページを読み込み直す・閉じると、そのタブの結果とバッジを消す。タブの情報がない通知は無視する", async () => {
  const b = load();
  b.send({ type: "page-result", matched: [M("a")] }, sender);
  await tick();
  b.updated(7, { status: "complete" });
  await tick();
  assert.equal(b.badges.at(-1).text, "1", "読み込み中でなければ、そのまま");
  b.updated(7, { status: "loading" });
  await tick();
  assert.equal(b.badges.at(-1).text, "");
  b.send({ type: "page-result", matched: [M("a")] }, sender);
  await tick();
  b.removed(7);
  await tick();
  assert.equal("7" in b.session.tabResults, false);
  const n = b.badges.length;
  b.send({ type: "page-result", matched: [M("a")] }, {});
  await tick();
  assert.equal(b.badges.length, n);
});

test("ツールバーのアイコン: サイドパネルを開き(自動では開かない)、一覧を出す指示(id が空)を書き込む。開けなければ管理画面を新しいタブで開く", async () => {
  const ok = load();
  ok.click({ id: 7, windowId: 3 });
  await tick();
  assert.deepEqual(ok.calls[0], ["sidePanel.open", { windowId: 3 }]);
  assert.equal(ok.calls[1][1].panelMemo.id, "");
  assert.ok(!names(ok.calls).includes("tabs.create"));
  for (const openResult of ["reject", "throw"]) {
    const ng = load({ openResult });
    ng.click({ id: 7, windowId: 3 });
    await tick();
    assert.deepEqual(ng.calls.find((c) => c[0] === "tabs.create"), ["tabs.create", "chrome-extension://test/memos.html"], openResult);
  }
  const noWin = load();
  noWin.click({ id: 7 });
  await tick();
  assert.deepEqual(names(noWin.calls), ["tabs.create"]);
});
