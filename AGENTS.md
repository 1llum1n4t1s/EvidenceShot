# AGENTS.md

EvidenceShot で作業する coding agent 向けの規約です。構造・責務・設計判断は [DESIGN.md](DESIGN.md) を正本とし、本書は変更時の制約と検証手順を扱います。詳細は `docs/agents/` に分け、該当作業の前に読みます。

Bun は `package.json` の `packageManager` (`bun@1.5.0`) を正本とする。`bunfig.toml` の `minimumReleaseAge = 86400` は維持し、例外は `minimumReleaseAgeExcludes`、依存の実行許可は `package.json` の `trustedDependencies` に置く。CI は `scripts/Initialize-BunBuild.ps1 -VersionFile package.json` で同じ環境を準備する。

## 変更時の制約

機能と使い方は [README.md](README.md)、実装の責務とブラウザ差は [実行コンテキストと責務](docs/design/execution-contexts.md) を参照する。

- メッセージは `src/shared/constants.js` の `MESSAGE_TYPES` に一元定義し、使用するコンテキストの分割代入にも追加する。
- offscreen ↔ background のプロトコル変更時は `OFFSCREEN_INTERFACE_VERSION` をインクリメントする。送信元検証と世代管理は [プロトコルと状態管理](docs/design/protocol-state.md) の境界を維持する。
- `src/content/capture.js` の挙動変更時は `CONTROLLER_VERSION` をインクリメントし、注入済みの旧 controller を dispose して置き換える。
- 撮影処理の変更時は [証跡・撮影範囲の不変条件](docs/design/evidence-invariants.md) と [撮影データフロー](docs/design/capture-dataflow.md) を維持し、排他、照合、逐次転送、終了時復元と期限切れ回収を確認する。
- 起動経路はポップアップと `chrome.commands` に限定する。フローティングボタンや常時 `<all_urls>` 権限は追加せず、`activeTab` で都度注入する。
- 計測には `bun scripts/build-perf.js` で生成する `perf-build/` を使い、配信物に含めない。
- 権限変更時は `manifest.json` と `scripts/build-firefox.js` を照合する。問い合わせ専用 host permission と Firefox の収集区分は [権限とビルド成果物](docs/design/execution-contexts.md#権限とビルド成果物) の外部契約に合わせる。登録済みの `GECKO_ID` は維持する。
- UI の文言は `_locales/{en,ja,zh_CN,zh_TW,ko,es,fr,de,pt_BR}/messages.json` の 9 言語すべてへ反映する。タイムスタンプと左下固定テキストのデザイン・文字サイズは共通設定に連動させ、プレビューと保存画像の整合を確認する。
- 注釈・矢印・ハイライト・カーソル・任意オーバーレイ・ブラー・モザイクは追加しない。追加描画はタイムスタンプと左下固定テキストに限る。

## 開発コマンド

```bash
bun run deps                               # bun.lock どおりに依存を復元
bun test tests/capture-regressions.test.js # 撮影処理の回帰テスト
bun --bun run build                        # 問い合わせ UI 同期・アイコン・ストア画像
bun --bun run build:firefox                # firefox-build/ を再生成
bun --bun run web-ext lint --source-dir firefox-build
```

撮影処理を変更したら上のテストを実行し、長いページの分割保存と分割時のコピー省略も確認する。Firefox 成果物を変更したら `build:firefox` 後に `web-ext lint` を実行する。実機の挙動確認は手動で行う。

## 詳細文書

- 開発ループ・ビルド・検証コマンドを扱う前に [docs/agents/build-and-verify.md](docs/agents/build-and-verify.md) を読む。
- 問い合わせ UI（`kagayoi-support-*`）を変更・更新する前に [docs/agents/support-ui-sync.md](docs/agents/support-ui-sync.md) を読む。
- 撮影・合成・PNG 検証を変更する前に [docs/agents/evidence-image-rules.md](docs/agents/evidence-image-rules.md) を読む。
- Chrome を起動するスクリプトを足す前に [docs/agents/chrome-launch-seeding.md](docs/agents/chrome-launch-seeding.md) を読む（シード必須）。
- ストア掲載画像を変更する前に [docs/agents/store-assets.md](docs/agents/store-assets.md) を読む。
- バージョン更新・リリース・手動 smoke test の前に [docs/agents/release-process.md](docs/agents/release-process.md) を読む。
- CWS の公開・申請を変更する前に [docs/agents/cws-publishing.md](docs/agents/cws-publishing.md) を読む。
- AMO の公開・掲載情報を変更する前に [docs/agents/amo-publishing.md](docs/agents/amo-publishing.md) を読む。
- 依存の更新・監査・パッチを扱う前に [docs/agents/dependency-security.md](docs/agents/dependency-security.md) を読む。
- 撮影失敗・クリップボード・注入拒否を調べる前に [docs/agents/debugging-notes.md](docs/agents/debugging-notes.md) を読む。
