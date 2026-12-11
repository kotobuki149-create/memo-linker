// 背景スクリプト: ハイライトのクリック → サイドパネル(失敗したら新しいタブ)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

await build({ entryPoints: ["src/background.ts"], bundle: true, format: "iife", outfile: ".tmp/bg/background.js", logLevel: "silent" });
const code = await readFile(".tmp/bg/background.js", "utf8");

function load({ openResult = "ok" } = {}) {
  const calls = [];
  const listeners = {};
  const ev = (name) => ({ addListener: (fn) => (listeners[name] = fn) });
  const chrome = {
    alarms: { create() {}, onAlarm: ev("alarm") },
    runtime: { getURL: (p) => "chrome-extension://test/" + p, onInstalled: ev("installed"), onStartup: ev("startup"), onMessage: ev("message") },
    storage: {
      local: { get: async () => ({}) },
      session: { set: async (o) => calls.push(["session.set", JSON.parse(JSON.stringify(o))]) },
      onChanged: ev("changed"),
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {}, onClicked: ev("clicked") },
    tabs: { create: async (o) => calls.push(["tabs.create", o.url]) },
    sidePanel: {
      open: (o) => {
        calls.push(["sidePanel.open", JSON.parse(JSON.stringify(o))]);
        if (openResult === "throw") throw new Error("sync");
        return openResult === "reject" ? Promise.reject(new Error("user gesture")) : Promise.resolve();
      },
    },
  };
  vm.runInNewContext(code, { chrome, console });
  return { calls, send: (msg, sender) => listeners.message(msg, sender) };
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
