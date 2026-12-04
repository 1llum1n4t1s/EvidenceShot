# 問い合わせ UI の同期

[AGENTS.md](../../AGENTS.md) から分離した、同梱の問い合わせ UI の扱いです。

`src/shared/kagayoi-support-{popup,footer}.{js,css}` と `src/shared/kagayoi-support-form.css` は、exact 固定した `@kagayoi/support-extension` の同梱コピーとして扱う。直接編集せず、正本側を更新して同期する。依存更新時は5ファイルを同期し、一致検証を実行する。

```bash
bun --bun run sync:support                 # 5ファイルを正本から同期
bun --bun run kagayoi-support-sync --check # 同梱コピーと正本の一致だけを検証
```

公開 CI も同梱 UI をそのまま梱包するため、同期済みファイルをコミット対象に含める。
