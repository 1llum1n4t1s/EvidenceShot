---
name: run-evidenceshot
description: EvidenceShot（タイムスタンプ付きの証跡スクリーンショットを撮る Chrome 拡張機能）の起動・実行・ビルド・テスト・スクリーンショット・動作確認を行う。拡張機能を読み込んで撮影を通したい、保存される画像やポップアップを確かめたいときに使う。
---

# EvidenceShot の起動と動作確認

拡張機能はリポジトリのルート。`.claude/skills/run-evidenceshot/driver.mjs` が headless の Chrome for Testing へ読み込み、ポップアップの撮影ボタンを押す。コマンドはリポジトリ直下で実行する。

## 準備

`package.json` の `packageManager` と同じ版の Bun と、puppeteer 用の Chrome for Testing のキャッシュが必要。アイコンは Git 管理外なので生成してから起動する。

```bash
bun run deps
bun --bun run generate-icons
```

## 実行（エージェント用）

```bash
bun --no-env-file .claude/skills/run-evidenceshot/driver.mjs
```

- 127.0.0.1 の固定ページを開いてアイコンを押し（`Extensions.triggerAction`。`activeTab` が付く）、コピーを切って撮影し、PNG が保存されることを確かめる。
- 成功すると `保存: <名前>.png 900x700` と `OK（コンソールエラーなし）`、終了コード 0。
- `%TEMP%\run-evidenceshot\` の `popup.png`（ポップアップ）と `evidenceshot.png`（保存された証跡画像。右下にタイムスタンプ）を開いて確かめる。
- 別の操作は driver の `operate()` を書き換える（要素の ID は `src/popup/popup.html`）。

## テスト

```bash
bun test tests/capture-regressions.test.js
```

## 落とし穴

- 既定で撮影後に画像をクリップボードへコピーする。本人のクリップボードを書き換えないよう、driver は撮影前にコピーを切る。
- 保存先は専用プロファイル内に向けている。driver から開くと保存ファイル名は GUID になるので、ファイル名の確認には使えない。
