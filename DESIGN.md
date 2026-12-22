# EvidenceShot 設計

この文書は現在の実装に基づくシステム設計の入口です。利用方法は [README.md](README.md)、変更時の規約と検証手順は [AGENTS.md](AGENTS.md) を参照してください。詳細は `docs/design/` の各文書に分けています。

## 目的と範囲

EvidenceShot は、利用者が明示的に開始したときだけ現在のタブを撮影し、証跡画像としてブラウザの既定ダウンロード先へ保存する Chrome / Firefox 向け Manifest V3 拡張機能です。表示領域、撮影開始時点のページ末尾までのスクロール連結、中央本文優先の3種類の撮影範囲を扱います。

出力形式は PNG / JPEG / WEBP です。PNG には撮影情報と IDAT の SHA-256 を iTXt として埋め込み、再エンコードを伴う改変を検出できるようにします。これは電子署名やタイムスタンプ局による完全な改ざん耐性ではありません。

## 詳細設計

- 実行コンテキストと責務: ポップアップ、Background、Content script、Composer、offscreen、Firefox event page、問い合わせ UI の分担と、権限・ビルド成果物の差。[execution-contexts.md](docs/design/execution-contexts.md)
- 撮影データフロー: 撮影要求から排他、計画、スライス合成、保存、復元までと、長いページのタイル分割、部分保存、進行表示。[capture-dataflow.md](docs/design/capture-dataflow.md)
- クリップボード経路: offscreen が focus を持たないため、popup と content script に書き込みを委譲する構成。[clipboard-path.md](docs/design/clipboard-path.md)
- 証跡・撮影範囲の不変条件: 実ピクセルだけを保存する規則と、スクロール範囲・固定要素・ページ状態の扱い。[evidence-invariants.md](docs/design/evidence-invariants.md)
- プロトコルと状態管理: メッセージ契約、interface version、セッション、Web Locks、設定と履歴、進行状態と中止。[protocol-state.md](docs/design/protocol-state.md)
- 採用済み設計判断: 最小権限、共通 Composer、逐次転送、Web Locks、改変検知のトレードオフ。[design-decisions.md](docs/design/design-decisions.md)
