# クリップボード経路

[DESIGN.md](../../DESIGN.md) から分離した、クリップボード書き込みの設計です。Offscreen document は focus を持たないため、画像生成とクリップボード書き込みを分離します。

- ポップアップ起動では、Composer が返した PNG Blob URL を `popup.js` の `writeClipboardFromUrl` が fetch し、popup の Clipboard API で書き込む。popup が開いている間は対象ページから focus が移るため、この経路を popup に置く。
- ショートカット起動では、background が Blob URL を active tab の content script へ渡す。`delegateClipboardCopyToContent` が `CLIPBOARD_COPY_FROM_URL` を送り、`copyClipboardFromUrl` が fetch する。Clipboard API が利用できない、または書き込みに失敗した場合は `document.execCommand('copy')` による HTML image のコピーへフォールバックする。
- 書き込み後、popup は `REVOKE_OBJECT_URL_FROM_POPUP` を送り、ショートカット経路の background は `composer.revokeDownloadUrl` を直接呼ぶ。Composer の `scheduleDownloadUrlRevoke` による60秒タイマーも保険として残す。

クリップボード用画像は常に PNG です。ダウンロード形式が JPEG / WEBP でも、コピー経路は別の PNG Blob を使用します。
