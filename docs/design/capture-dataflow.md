# 撮影データフロー

[DESIGN.md](../../DESIGN.md) から分離した、撮影開始から保存・復元までの流れです。

1. ポップアップまたは `chrome.commands` が background に撮影を要求する。
2. Background はタブ単位と拡張機能全体の Web Locks を取得し、対象タブへ対応版の capture controller を注入する。撮影開始時のページ identity（origin + pathname）を固定し、タブの切り替え・切り離し・削除を記録する activity guard を開始する。
3. Content script は開始時点のページ寸法、viewport、DPR、撮影範囲を測定し、スクロール位置と一時変更する表示状態を保持して撮影計画を返す。
4. Background は Composer セッションを開始し、各計画位置へ content script を移動させる。Content script は viewport と DPR が計画時から変わらず、実スクロール位置が計画値に到達したことを確認する。Background は対象タブが継続して active かつ同じページであることを撮影前後に照合し、`chrome.tabs.captureVisibleTab` で実際に表示されたピクセルを取得する。
5. 各スライスは background に蓄積せず Composer へ順次渡し、計画上の crop と配置で Canvas に合成する。
6. Composer は使用領域へ切り抜き、許可されたスタンプを描画し、指定形式の Blob とファイル名を生成する。PNG の場合だけ証跡メタデータを追加する。
7. Background は `chrome.downloads.download` へ Blob URL を渡し、完了を確認してから保存成功とする。成功・失敗とクリップボードの最終結果は、競合しないよう直列化して `chrome.storage.local` の直近50件の履歴へ記録する。
8. `finally` 相当の復元経路で content script がスクロール位置と一時退避した固定要素を戻し、Composer セッションと不要な Blob URL を解放する。

複数スライスでは、Composer の `addSlice` と次の `captureVisibleTab` を重ねられる構成にしつつ、各スライスの完了と順序はセッション内で保証します。対象タブが非アクティブになった場合、ページ identity・viewport・DPR が変化した場合、または実スクロール位置が計画値と一致しない場合は、異なるページや誤った座標を連結せず撮影を中止します。

分割の途中で失敗または中止した場合、保存済みのファイルは削除せず、ファイル名・ダウンロード ID・保存枚数を部分保存の結果と履歴に残します。

popup は応答を待つ間と起動時に進行状態を取得して、閉じて開き直した場合も進行表示に戻ります。画面数は、撮影後の対象タブ照合を通ったスライスだけを数えます。「フォルダーで表示」は popup が `chrome.downloads` を直接呼び、履歴から開く場合はダウンロードの開始時刻がその撮影の時間内にある項目だけを対象にします。

タイムスタンプと左下固定テキストは Composer と popup のプレビューが同じ描画関数を使います。左下は日時と重ならない幅に収め、0.7 倍までの縮小、書記素単位の末尾省略、描画なしの順に退避し、結果を `footerFit` として返します。

スクロール連結の計画は Canvas の辺長・面積上限に合わせてタイルへ分割します。Background はタイルごとに Composer セッションを開始し、合成・スタンプ描画・ダウンロード完了まで順に処理してから次のタイルへ進みます。分割時はファイル名に部番号を付け、PNG メタデータも各画像に埋め込みます。クリップボードコピーは単一画像の場合だけ有効にし、複数ファイルの場合は `SKIPPED_MULTIPART` として省略します。
