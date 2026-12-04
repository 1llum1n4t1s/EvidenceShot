# ビルドと検証の詳細

[AGENTS.md](../../AGENTS.md) から分離した、ビルド・検証・開発ループの詳細です。

CI と同じ Bun 1.4.5 を使用する。Chrome はルートの `manifest.json`、Firefox は生成した `firefox-build/manifest.json` を使用する。

```bash
bun --bun run generate-icons          # icons/ を生成
bun --bun run generate-screenshots    # webstore/images/ のストア掲載画像 (vitrina。Windows は実拡張で9言語、CI は smoke)
bun --bun run build                   # 問い合わせ UI 同期後、上記 2 つを連続実行
bun --bun run build:firefox           # Firefox AMO 用に firefox-build/ ディレクトリを生成
bun --bun run web-ext lint --source-dir firefox-build # Firefox 成果物を検証
```

開発ループ:

1. `chrome://extensions` を開く
2. 「デベロッパーモード」ON → 「パッケージ化されていない拡張機能を読み込む」でリポジトリルートを選択
3. ソース変更後は同画面の更新ボタンで再読込
4. 手動確認用フィクスチャは `docs/manual-fixture.html`

`build:firefox` は既存の `firefox-build/` を削除して再生成する。問い合わせ UI の同期やアイコン生成は行わないため、必要な更新は生成前に済ませる。

撮影処理を変更したら Bun の node:test 互換テストを実行し、長いページの分割保存と分割時のコピー省略も確認する。Firefox 成果物を変更したら `build:firefox` 後に `web-ext lint` を実行する。ブラウザ実機の挙動確認は手動で行う。
