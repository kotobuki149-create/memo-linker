# ARCHITECTURE

Edge 拡張(Manifest V3、TypeScript、esbuild)。データは `chrome.storage` のみで、外部通信はない。仕様は `docs/REQUIREMENTS.md`。

## 実行環境
- `content.ts`: 判定とマーカー。結果(`page-result`)を背景に送る。
- `background.ts`: バッジ、サイドパネル。ページ遷移の完了時に `resend` を送る。
- `memos.ts` + `memos.html`: 管理画面とサイドパネル(`panel.html` はビルドで生成)。

## モジュール
`match` 照合と単語境界 / `dates` 日付の文字の検出 / `schedule` 期限の判定(日付の数値はここだけ) / `candidates` 対象と順位 / `density` メモ単位の判定 / `highlight` DOM(元のテキストノードを戻して解除) / `extract` タグ候補 / `migrate` 移行 / `restore` 控えからの復元 / `storage` 保存 / `tagGroups`・`tagPicker`・`dnd` タグの候補編集。

## 保存キー
`memos` `tagGroups` `settings{markerStyle}` `hiddenMemos` `suppressions` `dataVersion` `backup_v1` `events`(旧)。session: `tabResults` `panelMemo`。

## 不変条件
- 画面で変えていない項目は書き戻さない。同じ項目が競合したら写しを作る(検証と保存は一体ではない)。
- 非表示と抑制は別の状態。旧いデータは読めるまま保ち、消さない。
