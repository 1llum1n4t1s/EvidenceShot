# Bun 依存の脆弱性検出

[AGENTS.md](../../AGENTS.md) から分離した、依存の復元と監査の規約です。

依存の固定復元は `bun run deps` を使う。lock欠落・破損を拒否し、`[run] bun=true` 経由で依存のpostinstallまでBunで実行する。Node.jsがあるPCでも通常の `bun install` を直接使う経路へ戻さない。

ローカルでは `bun audit` でlock全体を監査できる。通常のDependabot更新PRは維持し、Dependency validationで検証する。

依存の安全性は `bun --bun run test:dependencies` で実際の web-ext → addons-linter が使う deepmerge を検証する。CVE-2026-93753（GHSA-gcqx-w48m-w2h4）は公式修正版が未公開のため、`patches/deepmerge@4.3.1.patch` で own データ属性として書き込み、戻り値の prototype 汚染を防ぐ暫定対応を行う。公式修正版が出たらパッチを置換する。版に基づく `bun audit` の deepmerge 警告は残るため、監査成功とは扱わない。minimatch は 11.0.4 以降、関連する multimatch は 8 系へ固定し、ESLint の eslintrc / config-array へ ESM named import 互換パッチを適用する。Windows の秘密ファイル・依存・成果物の除外には FileFilter の windowsPathsNoEscape 指定が必要で、web-ext 10.9.0 以降は本体が指定するため web-ext へのパッチは当てない。node-forge は公式修正版 1.4.5 を使用する。

推移的依存の脆弱性は `overrides` で解消する。`cross-spawn` 7.1.2 以降、`semver` 7.8.6 以降、minimatch 11.0.8 以降を固定する。`css-what` 8.x と `parse5` 8.x は addons-linter の cheerio 1.2.0 が宣言する範囲を超える major で、親が追従したら override を外す。
