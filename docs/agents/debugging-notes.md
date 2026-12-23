# デバッグの足場

[AGENTS.md](../../AGENTS.md) から分離した、不具合調査の手掛かりです。

- **`Shared.normalizeUserMessage` の言語フィルタ**: 表示言語と文字種が食い違うエラーを、表示言語の fallback 文言に置換する。日本語 UI では英字だけのもの (`Could not establish connection.` 等の Chrome ネイティブメッセージ)、それ以外ではかな (中国語以外では漢字も) を含むものが対象。原文の真因を残すため、`runCaptureWorkflow` の catch では必ず `console.error` で原文も Service Worker コンソールへ出す (これを消すと SW コンソールに証拠が残らない)。
- **`isTrustedPopupSender` の URL 完全一致ゲート**: popup → background のメッセージは `sender.url === POPUP_PAGE_URL` (= `chrome.runtime.getURL('src/popup/popup.html')`) を要求。弾かれると `sendResponse` されず popup 側は `undefined` を受け取り fallback 「撮影に失敗しました」になる。リスナー側で sender を吐くと一発で見える。
- **撮影履歴ストレージ**: `chrome.storage.local` の `captureHistory` に直近 50 件、成功・失敗とも永続化される。SW Console から `chrome.storage.local.get('captureHistory', console.log)` で全件読める。失敗エントリの `error` は正規化後の文言なので、例外原文は失敗した処理のコンソールで確認する（撮影全体の失敗は Service Worker、content の撮影準備は対象ページ、合成・保存・コピー準備は offscreen document（Firefox は background）、popup の操作は popup）。
- **offscreen document の API 制約**:
  - `document.hasFocus()` が常に **false** → `navigator.clipboard.write` は永久に失敗する。書込みは popup または content script に委譲する ([クリップボード経路](../design/clipboard-path.md)参照)。
  - `chrome.runtime.getManifest()` は **`TypeError: chrome.runtime.getManifest is not a function`** で失敗する。拡張機能バージョンが必要なら SW 側で取得して `meta.extensionVersion` 経由で渡す。
- **`ensureContentScriptOnTab` の inject 拒否**: Chrome Web Store (`chromewebstore.google.com`) / `chrome://` / `view-source:` 等は `chrome.scripting.executeScript` が拒否し `cannot be scripted` 等の英語例外を投げる。`isCapturableUrl` は protocol しか見ないので `https` の Chrome Web Store は弾けない。popup は `inspectActiveTab` で注入を試して撮影前に無効化するが、ショートカット経路は撮影時に初めて判明する。どちらも `Shared.isInjectionDeniedError` で例外メッセージを判定し、表示言語の `errPageNotCapturable` に正規化することで、原因の分からない汎用の失敗文言を避けている。
- **ショートカット未割り当て**: `popup.js` の `onOpenShortcutSettings` とブラウザから取得した割り当てを確認する。利用者の再設定手順は [README.md](../../README.md#困ったとき) を参照する。
