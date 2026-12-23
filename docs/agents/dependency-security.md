# Bun 依存の脆弱性検出

[AGENTS.md](../../AGENTS.md) から分離した、依存の復元と監査の規約です。

依存の固定復元は `bun run deps` を使う。lock欠落・破損を拒否し、`[run] bun=true` 経由で依存のpostinstallまでBunで実行する。Node.jsがあるPCでも通常の `bun install` を直接使う経路へ戻さない。

ローカルでは `bun audit` でlock全体を監査できる。通常のDependabot更新PRは維持し、Dependency validationで検証する。

`bun --bun run test:dependencies` は、override とパッチを当てた依存が web-ext から解決される組合せで動くことを検証する。minimatch は 11.0.8 以降へ固定し、ESLint の eslintrc / config-array へ ESM named import 互換パッチを適用する。multimatch は web-ext が 8.0.0 を固定するため override しない。Windows の秘密ファイル・依存・成果物の除外には FileFilter の windowsPathsNoEscape 指定が必要で、web-ext 10.9.0 以降は本体が指定するため web-ext へのパッチは当てない。node-forge は公式修正版 1.4.5 を使用する。

`bun audit` には domutils 3.2.2 の警告が残る。addons-linter の cheerio 1.2.0 経由で入る開発用の依存で、修正版の domutils 4 系へ override すると `web-ext lint` が動かないため、親の追従を待つ。

推移的依存の脆弱性は `overrides` で解消する。`cross-spawn` 7.1.2 以降、`semver` 7.8.6 以降を固定する。`css-what` 8.x と `parse5` 8.x は addons-linter の cheerio 1.2.0 が宣言する範囲を超える major で、親が追従したら override を外す。
