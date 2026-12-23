# AMO 公開

[AGENTS.md](../../AGENTS.md) から分離した、Firefox AMO への公開境界です。

公開workflowはネイティブarchive builderが生成した最終XPIとそのsnapshotのSHA-256 receiptを使い、GUID・versionとともに `scripts/Publish-Amo.ps1`（PowerShell 7.2 以上）へ渡す。旧web-ext sign/承認タイムアウトを成功化する手順に代えて、JWT認証・全ページの非公開listed版検査・upload検証・GUIDに対するPUT提出の受付応答まで確認する。XPIの同一snapshotをhash検証と送信に使い、保存UUIDの再利用・重複・不明な受付結果は停止する。CI成功は審査完了・ストア公開を意味しない。

`publish.yml` の AMO 提出は、Chrome 側の step が失敗しても実行し、テストと Firefox 成果物の lint (step id `verify`) が成功した場合に限る。検証に失敗した成果物を提出しないため、workflow を変えるときもこの条件を保つ。

掲載文とプライバシーポリシーは Edictora で更新する（`edictora amo diff --item evidenceshot` で差分を確かめ、`edictora amo push --item evidenceshot --yes` で反映する。審査を待たずに公開されうる）。正本は `webstore/store-listing.firefox.{ja,en}.txt` と `docs/privacy-policy-ja.md`・`docs/privacy-policy.md`。`webstore/store-listing.txt` の内容を変えたら Firefox 用にも反映する。

画像の追加は `pwsh -NoProfile -File scripts/Update-AmoListing.ps1 -PreviewsOnly` で行う。`-MetadataOnly` と引数なしの実行は Chrome 用の掲載文で上書きするため、掲載文の更新には使わない。認証は既存の `AMO_JWT_ISSUER` / `AMO_JWT_SECRET` を使用する。`-MetadataOnly` / `-PreviewsOnly` で対象を選び、`-DryRun` は外部接続せずmetadataを表示する。画像は既存分を消さず追加する。HTTP境界は `scripts/Test-AmoListing.ps1 -WorkDirectory <絶対作業パス>` で確認する。
