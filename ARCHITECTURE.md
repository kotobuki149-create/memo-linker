# ARCHITECTURE

Memo Linker の「どこに何があり、どうつながっているか」をまとめた設計文書です(v0.10.0 時点)。

- 何を作るか・何を満たすか → [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md)
- 使い方 → [`README.md`](README.md)
- 作業のしかた・守るルール → `AGENTS.md`
- この文書: 構造、データの流れ、守るべき前提(不変条件)、変更するときの入口

## 1. 概要

Edge(Chromium 系)用の拡張機能(Manifest V3、TypeScript)。メモに付けた**タグ**と**日付**(月日)に一致する語を、Web ページ上でマーカー風にハイライトし、クリックすると、そのメモをページの横の**サイドパネル**に出す。メモの作成・一覧・カレンダー・タグ候補の編集は、広い画面(新しいタブ)で行う。

データはすべてブラウザ内(`chrome.storage`)にあり、外部への通信はない。

## 2. 実行環境と全体像

拡張機能は、4つの別々の環境で動く。環境どうしは変数を共有できず、**保存領域**と**メッセージ**でつながる。

```mermaid
flowchart LR
  subgraph PAGE["Webページ(タブごと)"]
    CS["content.js<br/>ハイライト・吹き出し・メニュー"]
  end
  subgraph EXT["拡張機能の中"]
    BG["background.js<br/>サービスワーカー"]
    WIDE["memos.html<br/>メモ管理(新しいタブ)"]
    SIDE["panel.html<br/>サイドパネル"]
  end
  LOCAL[("storage.local<br/>memos / tagGroups / settings")]
  SESSION[("storage.session<br/>panelMemo")]

  CS -- "open-memo メッセージ" --> BG
  BG -- "sidePanel.open / tabs.create" --> SIDE
  BG -- "panelMemo を書く" --> SESSION
  SIDE -- "読む・変更を監視" --> SESSION
  WIDE <--> LOCAL
  SIDE <--> LOCAL
  CS -- "読む・変更を監視" --> LOCAL
  BG -- "読む(バッジ用)" --> LOCAL
```

| 環境 | 入口 | 役割 |
|---|---|---|
| ページ(コンテンツスクリプト) | `src/content.ts` | メモを読み、ページ内の語をハイライトする。クリック・右クリック・ホバーの処理 |
| 背景(サービスワーカー) | `src/background.ts` | ハイライトのクリックを受けてサイドパネルを開く。ツールバーのバッジ(今日のメモ件数)の更新。ツールバーのアイコンのクリックで、メモ管理画面を新しいタブで開く |
| メモ管理画面(タブ) | `src/memos.html` + `src/memos.ts` | メモの作成・編集・一覧、カレンダー、タグ候補の編集、書き出し・読み込み |
| サイドパネル | `dist/panel.html`(`memos.html` から生成)+ `src/memos.ts` | 選ばれた1件のメモの表示・編集 |

## 3. ディレクトリとモジュール

```
manifest.json        拡張機能の宣言(権限、コンテンツスクリプト、サイドパネル)
build.mjs            ビルド(esbuild)。dist/ を作る
src/
  types.ts           Memo の型
  storage.ts         保存キーと、読み書きの関数(memos / settings / tagGroups)
  match.ts           [純粋] タグ・日付と文字列の照合。重なりの統合、1ページあたりの上限
  dates.ts           [純粋] 文章中の月日の検出(年は無視して "MM-DD" にする)
  highlight.ts       [DOM] テキストノードを走査して、一致した語を <span> で包む/外す
  content.ts         ページ上の動作の本体(監視、吹き出し、メニュー、クリック)
  background.ts      メッセージの受信、サイドパネルの起動、バッジ
  tagGroups.ts       [純粋] タグ候補(グループ)の操作と検査。非表示グループの規則
  dnd.ts             [純粋] ドラッグ&ドロップの「差し込み位置」の計算
  tagPicker.ts       [DOM] メモ編集画面のタグ選択・タグ候補の編集(ドラッグ操作を含む)
  memos.html         メモ管理画面とサイドパネルで共通の画面(HTML + CSS)
  memos.ts           メモ管理画面・サイドパネルの本体
  content.css        ハイライトの見た目(ページに差し込まれる)
test/                node:test によるテスト(第8章)
docs/REQUIREMENTS.md 要件と、実装で決めた細部
```

`[純粋]` は、ブラウザの API にも DOM にも依存しない(Node だけでテストできる)。依存の向きは次のとおりで、**純粋なモジュールが DOM や `chrome.*` を参照することはない**。

```
types ← match ← highlight ← content
dates ← match
tagGroups ← storage ← (content / background / memos)
tagGroups, dnd ← tagPicker ← memos
```

## 4. データモデルと保存

保存先は `chrome.storage.local`(容量は `unlimitedStorage` で拡張)。

| キー | 中身 | 読み書き |
|---|---|---|
| `memos` | `Memo[]` | `loadMemos` / `saveMemos`(`storage.ts`) |
| `tagGroups` | `TagGroup[]`(タグ候補) | `loadTagGroups` / `saveTagGroups` |
| `settings` | `{ palette: string[] }`(マーカー色のパレット) | `loadPalette` / `savePalette` |

`chrome.storage.session`(ブラウザを閉じると消える)には、サイドパネルに出すメモ `panelMemo: { id, n }` だけを置く。

```ts
interface Memo {
  id: string;            // crypto.randomUUID()
  title: string;
  body: string;
  tags: string[];        // 通常のタグ。2文字以上(MIN_TAG_LEN)
  updatedAt: number;     // ミリ秒。色の優先順位に使う
  color?: string;        // #rrggbb
  dates?: string[];      // 日付タグ。"MM-DD"(年を持たず、毎年一致する)
}
interface TagGroup { id: string; name: string; tags: string[] }
```

- **「非表示のタグ」**は、ID `"hidden"`・名前「非表示のタグ」の特別な `TagGroup` として、`tagGroups` の中に保存する(別のキーは持たない)。規則は 6.3 を参照。
- 書き出し(JSON)は `{ version: 2, memos, tagGroups }`。取り込みは、旧形式(メモの配列だけ)も読める。パレットは書き出さない。
- **保存データは信用せず、読むときに `sanitizeGroups` などで整える**。タグ候補が未保存(`undefined`)なら初期タグ、保存済みなら(空でも)その内容を使う。

## 5. 主な処理の流れ

### 5.1 ハイライトの生成(ページ)

1. `content.ts` の `refresh()` が `loadMemos()` でメモを読み、`buildTagEntries`(タグ → メモID)と `buildDateIndex`(`MM-DD` → メモID)を作る。
2. `highlight.ts` の `applyHighlights` が、`TreeWalker` でテキストノードを集め、除外対象(5.4)を飛ばし、`match.ts` の `findRanges` で一致範囲を求めて、`<span class="memo-linker-hl" data-memo-ids="…" style="--ml-c:#…">` で包む。
3. 色(`--ml-c`)は `content.ts` の `colorOf`。**重なった複数メモのうち、最後に更新したメモの色**(同時刻なら先に並んだ方)。
4. `MutationObserver` が追加・変更されたノードを集め、**300ms まとめて**から、そのノードだけに適用する。**適用中は observer を止める**(自分の変更に反応して無限ループしないため)。
5. 再読み込みが起きるのは、`memos` の変更(`storage.onChanged`)と、日付をまたいでタブが表示状態に戻ったとき(`visibilitychange`。「今日」の強調の付け直し)。

### 5.2 クリックからサイドパネルまで

```mermaid
sequenceDiagram
  participant U as 利用者
  participant C as content.js
  participant B as background.js
  participant S as storage.session
  participant P as panel.html
  U->>C: ハイライトをクリック
  C->>B: open-memo と id
  B->>B: sidePanel.open を最初に呼ぶ
  B->>S: panelMemo を書く
  S-->>P: 変更を通知(開いていれば表示を切り替え)
  P->>S: 読み込み時にも panelMemo を読む
  Note over B: 開けなかったときは tabs.create で memos.html を開く
```

- `sidePanel.open()` は**ユーザー操作の直後でないと許可されない**。`background.ts` は、メッセージを受けたら、`await` などをはさまずに最初に呼ぶ。
- 失敗(非同期の拒否・同期の例外・タブ情報なし)したら、新しいタブの `memos.html#<id>` にフォールバックする。
- パネルは、読み込み時と `panelMemo` の変更時に `selectFromPanel()` で表示を決める。指されたメモがなければ、空の案内を出す。
- パネルの「広い画面で開く ↗」は、`memos.html#<id>` を新しいタブで開き、パネルを閉じる。

### 5.3 クリック・右クリック・ホバー(`content.ts`)

- 通常: クリック・中クリックでメモを開く。複数のメモが重なるときは、選択メニュー(`showMenu`)を出す。
- **リンク・ボタンの中**(`a[href]`、`button`、`summary`、`role=button|link`)のハイライトは、通常クリックでは元の動作(遷移など)に任せ、Ctrl(Mac は ⌘)+クリックでメモを開く。リンク内の中クリックはブラウザ標準。
- 右クリック: 文字を選択しているときはブラウザ標準のメニュー、していないときは独自メニュー。
- ホバー: 120ms 後に、該当するメモのタイトルを吹き出しで列挙する。
- 吹き出し・メニューは、**Shadow DOM のホスト要素**(`id` が `memo-linker-` で始まる)に作り、ページの CSS の影響を受けないようにする。

### 5.4 ハイライトの除外と上限

- 除外(`highlight.ts` の `SKIP_SELECTOR`): `script` / `style` / `noscript` / `textarea` / `input` / `select` / `option` / `iframe`、編集可能な領域、検索欄まわりの ARIA(`role=search|searchbox|combobox|textbox|listbox`、`aria-autocomplete`)、自分自身のハイライトと UI(`id^="memo-linker-"`)。
- 上限: 同じタグのハイライトは**1ページあたり20箇所**(`MAX_PER_TAG`)。ページ内にすでにあるハイライトを数えてから適用する(`countExisting`)。
- 下限: 2文字未満のタグは無効(`MIN_TAG_LEN`)。

## 6. 設計上の要点

### 6.1 照合(`match.ts` / `dates.ts`)

- タグは大文字小文字を区別しない(`CASE_SENSITIVE = false`。小文字化で長さが変わる文字があるときは元の文字列で照合)。**語の一部にも一致する**(部分一致)。
- 一致範囲が重なったら1つにまとめ、メモIDとタグ、「今日」のフラグを合算する。
- 日付は `dates.ts` が検出し、**年を捨てて `MM-DD` にする**。対応する表記: 年付きの数字(`2026/12/27`・`2026-12-27`・`2026.12.27`)、日本語(`12月27日`、`2026年12月27日`。全角数字可)、英語(`Dec 27`、`27th December`。月名は大文字始まり)。存在しない日付(2月30日など)は捨てる。
- **年なしの `12/27` は、分数・スコアと区別できないため対象外**(`ALLOW_BARE_SLASH = false`)。
- 今日の日付と一致した範囲には `memo-linker-today` クラスを付け、赤い枠で強調する。

### 6.2 メモ管理画面とサイドパネルは同じ画面

`memos.html` と `panel.html` は、`<body>` が `<body class="panel">` かどうかだけが違い、**同じ `memos.js` を読む**。`panel.html` は `build.mjs` が `memos.html` から生成するので、手で編集しない。

`memos.ts` の `PANEL`(`document.body.classList.contains("panel")`)で、動作を切り替える。

| 項目 | メモ管理画面 | サイドパネル |
|---|---|---|
| 表示するメモの決め方 | URL の `#id`(`selectFromHash`) | `storage.session` の `panelMemo`(`selectFromPanel`) |
| 一覧・新規・カレンダー・書き出し/読み込み | あり | CSS で隠す |
| タグ候補の編集 | あり | CSS で隠す |
| タグ欄の折りたたみ(初期値) | 開く | 折りたたむ(状態は画面ごとに別に記憶) |
| URL(履歴)の書き換え | する | しない |
| メモが未選択のとき | 空の入力欄(新規) | 空の案内(`body.panel-empty`) |

### 6.3 タグ候補(`tagGroups.ts` / `tagPicker.ts`)

- `tagGroups.ts` の操作は**純粋関数**で、`Result`(`{ ok: true, groups } | { ok: false, error }`)を返す。入力の配列は書き換えず、複製して返す。成功時は必ず `normalizeGroups` を通る。
- 検査: タグは2文字以上・50文字以内、グループ名は20文字以内。同じ名前のタグ・グループは、大文字小文字を区別せず重複不可(**非表示のタグとの重複も不可**)。
- **「非表示のタグ」グループの不変条件**:
  - ID は `"hidden"`、名前は「非表示のタグ」で固定。
  - 常に**配列の末尾**にあり、**中身が空なら保存しない**(`normalizeGroups`)。
  - 削除・名前変更・移動はできない(関数が失敗を返す)。
  - 候補としては出さない(`visibleGroups` で除く)。ただし、**メモに付いたタグ・ハイライトには影響しない**。そのタグが付いたメモを開いたときは、「非表示のタグ(選択中)」として出し、選択を外せるようにする。
  - 「初期タグに戻す」は、非表示のタグを復元しない(重複とみなすため)。
- 取り込みの統合(`mergeGroups`)は、**いまの内容を消さない**。同じ名前のグループには、ない語だけを足す。
- `tagPicker.ts` は、DOM を作るだけで、保存や確認は `PickerDeps`(`getGroups` / `saveGroups` / `allMemoTags` / `countMemosWithTag` / `renameInMemos` / `confirm` / `newId` / `onSelectionChange`)として**外から渡される**。`memos.ts` が実装を渡す。
- 編集画面の操作: タグもグループも、**削除ボタン・入力欄以外のどこでも、ドラッグ&ドロップで動かせる**。名前の変更は、名前のダブルクリック。差し込み位置は `dnd.ts`(`insertIndexFlow` / `insertIndexColumn`)が計算し、並びが変わらないドロップでは保存しない。ドラッグの開始は、触れた瞬間に `draggable` を切り替えて制御する(削除ボタンや入力欄から始めたときは動かさない)。

### 6.4 折りたたみ(タグ欄)

`memos.ts` の `tagsFolded`。状態は `localStorage`(キー `memoLinker.tagsFolded.page` / `.panel`)に記憶する。無効なタグで保存できないときは、警告が見えるよう自動で開く(記憶している状態は書き換えない)。

## 7. ビルドと配布物

```
npm install
npm run build   # tsc --noEmit(型検査)→ node build.mjs
npm test
```

- `build.mjs`: `src/content.ts`・`src/background.ts`・`src/memos.ts` を、esbuild で**それぞれ単独の IIFE**にまとめて `dist/` に出す。`manifest.json`・`memos.html`・`content.css` をコピーし、`panel.html` を生成する。
- **配布物は `dist/`**。Edge で「展開して読み込み」するのは、`dist` フォルダ。
- 権限とその理由: `storage`(メモ・設定)、`unlimitedStorage`(容量)、`alarms`(日付が変わったときのバッジ更新)、`sidePanel`(サイドパネル)、コンテンツスクリプトは `<all_urls>`(全サイトでハイライト)。
- 型は `tsc` で検査するだけで、出力には使わない(出力は esbuild)。

## 8. テスト

`node:test`。ブラウザは使わない。

| ファイル | 対象 | 方法 |
|---|---|---|
| `match.test.mjs` / `dates.test.mjs` / `taggroups.test.mjs` / `dnd.test.mjs` | 純粋モジュール | esbuild でまとめて import し、関数を直接検証 |
| `content.test.mjs` | ページ上の動作(リンク内のクリックと Ctrl クリック、右クリックの切り分け、1文字タグの無効、1ページ20箇所の上限、重なったときの色、日付またぎの再適用) | jsdom に `content.js` を読み込む |
| `memos.test.mjs` | メモ管理画面・サイドパネル(保存、タグ候補の編集、ドラッグ、折りたたみ、書き出し/読み込み) | jsdom に `memos.html` と `memos.js` を読み込み、`chrome.*` をスタブにする |
| `background.test.mjs` | 背景スクリプト | `vm` で実行し、`chrome.*` をスタブにする |

- ドラッグ操作は、`dragstart` / `dragover` / `drop` のイベントを直接発火して検証する(jsdom は位置を持たないため、要素の `getBoundingClientRect` をテスト側で差し替える)。
- **jsdom では確認できないもの**: 実際のドラッグ操作の感触、CSS による表示(サイドパネルの見た目など)、Edge のサイドバーの挙動、`sidePanel.open` のユーザー操作の判定。これらは、実機(または Playwright などで実ブラウザ)で確認する。

## 9. 制約と、拡張するときの入口

既知の制約:

- **サイドパネルが開くかは実機次第**。`sidePanel.open()` はユーザー操作の判定が厳しく、環境によって失敗しうる(失敗時は新しいタブにフォールバック)。
- 日付の検出は、**1つのテキストノードの中**だけ。「12月」と「27日」が別の要素に分かれていると反応しない。
- コンテンツスクリプトは `all_frames` を指定していないため、**`iframe` の中はハイライトされない**。
- ドラッグ操作のみで、キーボードによる並べ替えはない。
- コンテンツスクリプトは、全タブで全メモを読み込む(メモが非常に多いと重くなりうる)。
- Windows のカレンダー等との連携は未実装(検討中。拡張機能の範囲に収まる ICS の取り込みが有力案)。

変更の入口:

| やりたいこと | 触る場所 |
|---|---|
| 新しい日付の表記に対応する | `dates.ts`(正規表現を追加)+ `dates.test.mjs` |
| ハイライトの除外条件を変える | `highlight.ts` の `SKIP_SELECTOR` |
| 上限・下限を変える | `match.ts` の `MAX_PER_TAG` / `MIN_TAG_LEN` |
| タグ候補の操作を足す | `tagGroups.ts`(純粋関数 + テスト)→ `tagPicker.ts`(画面)→ 必要なら `PickerDeps` |
| 保存データの形を変える | `types.ts` と、読み込み側の整形(`sanitize*`・取り込みの検査)。**古いデータを読めることを維持する** |
| サイドパネルの見た目・動作を変える | `memos.html` の `body.panel` の CSS、`memos.ts` の `PANEL` 分岐 |
| クリック・右クリックの規則を変える | `content.ts` のイベント処理 + `content.test.mjs` |
