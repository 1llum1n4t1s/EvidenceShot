# 実行コンテキストと責務

[DESIGN.md](../../DESIGN.md) から分離した、実行コンテキストごとの責務と権限構成です。

| コンテキスト | 主な実装 | 責務と境界 |
| --- | --- | --- |
| ポップアップ | `src/popup/` | 設定の表示・保存、撮影開始と中止要求、進行・結果の表示、保存先フォルダーの表示、プレビュー、ポップアップ起動時のクリップボード書き込みを担当する。撮影そのものは background へ依頼する。 |
| Background | `src/background/background.js` | Chrome の Service Worker / Firefox の event page で共通の撮影オーケストレーションを行う。対象タブ確認、排他制御、content script 注入、各スライスの撮影、Composer 呼び出し、ダウンロード、履歴を担当する。 |
| Content script | `src/content/capture.js` | 対象ページの寸法計測、撮影計画、スクロール、固定要素の一時退避、終了時のページ復元を担当する。ショートカット起動時のクリップボード書き込みもここで行う。 |
| Composer | `src/shared/composer.js` | Canvas セッション、スライスの逐次合成、切り抜き、タイムスタンプと左下固定テキスト、画像形式変換、PNG iTXt、Blob URL の生成・解放をブラウザ共通で担当する。 |
| Chrome offscreen | `src/offscreen/offscreen.html`, `src/offscreen/offscreen.js` | DOM を持たない Service Worker に代わって Composer を実行する。`offscreen.js` は background メッセージと共通 Composer API の薄いアダプタに留める。 |
| Firefox event page | `src/background/background.html` | `composer.js` と `background.js` を同じ DOM 文脈へ読み込み、offscreen API なしで共通 Composer を直接実行する。 |
| 共通基盤 | `src/shared/constants.js`, `src/shared/utils.js`, `src/shared/perf.js`, `src/offscreen/stamp-renderer.js` | メッセージ契約、既定設定、設定正規化、i18n、計測、スタンプ描画を各コンテキストへ提供する。 |
| 問い合わせ UI | `src/shared/kagayoi-support-popup.js`, `src/shared/kagayoi-support-footer.js` と3つの同梱CSS | ポップアップ内の問い合わせ導線、メール確認コードによる認証、チケット送信を担当する。exact 固定した `@kagayoi/support-extension` の正本から5ファイルを同期し、製品固有の組み込みは `popup.html` の属性と読み込み順へ限定する。撮影・画像保存のデータフローからは独立する。 |

## 権限とビルド成果物

Chrome の `manifest.json` は `background.service_worker` と `offscreen` permission を使います。`scripts/build-firefox.js` はこれを正本として Firefox 用成果物を生成し、background を非永続 event page へ切り替え、`offscreen` permission と `minimum_chrome_version` を除去して Gecko 固有設定を加えます。

計測専用の `scripts/build-perf.js` は `perf-build/` へ別成果物を生成し、自動計測でのタブ情報取得とスクリプト注入のため `tabs` permission と `<all_urls>` host permission を追加します。計測 (`src/shared/perf.js`) は配信物では無効で何も記録せず、`build-perf.js` が `perf-build/` の複製でだけ有効化の印を書き換えます。有効な成果物では各コンテキストが `chrome.storage.local` の `_es_perf_<context>` キーへ直近 10 セッションを保存します。配信用 manifest の最小権限は維持し、計測時だけ権限を広げる構成です。

問い合わせ UI だけが `https://support.kagayoi.com/*` の host permission を使い、利用者が入力したメールアドレス、確認コード、問い合わせ内容を API へ送ります。チケットには不具合調査用にブラウザと OS の種類・版、CPU アーキテクチャも添付し、送信前にフォームへ表示します。撮影画像、撮影履歴、証跡メタデータはこの問い合わせ経路へ渡しません。入力途中の内容（氏名、メール、種別、件名、本文、認証済みまたはコード依頼先のメール、依頼時刻、冪等キー）は `storage.session` にだけ一時保存し、送信成功、入力欄の全消去、別アカウントでの認証後の復元時、ブラウザ終了や拡張機能の再読み込みで消えます。確認コードと認証トークンは下書きに含めません。Firefox 用 manifest は、この問い合わせ機能に対応する個人識別情報、認証情報、個人間通信の収集区分を Gecko 設定の必須項目に、環境情報の `technicalAndInteraction` を任意項目に明示します。任意にしているため、利用者が拒否した場合は環境情報を付けずに問い合わせを送ります。
