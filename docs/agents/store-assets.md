# ストア掲載画像

[AGENTS.md](../../AGENTS.md) から分離した、ストア掲載画像の生成規約です。

`webstore/vitrina/` は Kagayoi.Support の `clients/chrome-extension/store-assets/` を `sync-kit.mjs` で逐語コピーしたもので、直接編集しない。設定は `webstore/store-assets.json`、撮影前の操作は `webstore/store-assets.steps.mjs`、呼び出しは `webstore/vitrina/vitrina.mjs generate`（`--work-dir` 省略時は `%TEMP%\vitrina-EvidenceShot`）。出力は `webstore/images/<locale>/screenshot-01..04.png` と `tile-small.png` / `tile-marquee.png` で、Git には含めない。掲載画像は実ポップアップの撮影と図解だけで作り、拡張が行わない加工（注釈・矢印・ハイライト等）を描かない。スタンプの見本はポップアップ内のプレビューをそのまま撮る。
