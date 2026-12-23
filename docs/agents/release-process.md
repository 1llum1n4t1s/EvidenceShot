# リリース手順

[AGENTS.md](../../AGENTS.md) から分離したリリースフローと手動 smoke test です。

`/vava` スキルでバージョンアップ〜リリースまで一括処理する。手動でやる場合の必須手順:

1. **バージョン同期 (3 ファイル)**: `manifest.json` / `package.json` / `README.md` を必ず揃える。揃え忘れると CI の検証ステップで `package.json` と `manifest.json` の不一致で弾かれる。依存の lockfile は Bun の正本 (`bun.lock`)。CI は `bun run deps --ignore-scripts` でインストールするため、`package.json` を変更したら `bun install` で `bun.lock` を更新してコミットする (lockfile 不整合だと frozen install が落ちる)
2. **タグ `vx.y.z` = manifest バージョン**: CI (`.github/workflows/publish.yml`) の検証ステップで、タグの形・軽量タグ・`main` の祖先と manifest の版の一致を確認する
3. main にコミット → push → 同じ commit に軽量タグ `vx.y.z` を付けて、そのタグだけを push（`git push origin vx.y.z`。`git push --tags` は使わない）
4. **版タグ `v<x.y.z>` の push が CI トリガー**: ZIP ビルド → Chrome Web Store への下書きアップロード (審査への申請は `cws-submit.yml` を手動実行) と Firefox AMO listed submission。AMO は `scripts/Publish-Amo.ps1` が提出の受付応答までを確認し、審査は待たないため、CI 成功とストア承認・公開を区別して確認する
5. **新権限を追加した版は CWS Developer Dashboard の「Privacy practices」タブを再記入する**: 記入し忘れると `400 Publish condition not met` で公開拒否される

CI で必要な GitHub Secrets:

- Chrome Web Store: `CWS_CLIENT_ID` / `CWS_CLIENT_SECRET` / `CWS_REFRESH_TOKEN` / `CWS_EXTENSION_ID` / `CWS_PUBLISHER_ID`
- Firefox AMO: `AMO_JWT_ISSUER` / `AMO_JWT_SECRET` (AMO の `addons.mozilla.org/developers/addon/api/key/` から発行した JWT credentials)

ストアへの送信の詳細は [cws-publishing.md](cws-publishing.md) と [amo-publishing.md](amo-publishing.md) を参照する。

## 手動 smoke test

`/vava` も CI 自動公開もコードを実機で動かす検証は含まれない。以下 2 経路はユーザーが Chrome 上で手動確認する。coding agent は、この確認のためにブラウザ連携、ブラウザ自動操作、Computer Use を起動・使用しない。確認結果が依頼内に示されていない場合もリリース作業を停止せず、最終報告で「手動 smoke test 未確認」と明記し、成功扱いにはしない。

1. **ポップアップ経由**: アクションアイコン → ポップアップ → 「このタブを撮影する」→ ダウンロード保存を目視
2. **ショートカット経由**: `Ctrl+Shift+Y` (mac: `Cmd+Shift+Y`) → ダウンロード保存を目視

両方確認する理由: `popup.js` の `startCapture` は例外を利用者向けの fallback 文言へ正規化する。ショートカット経路の成功だけでは popup 固有の処理を検証できない。
