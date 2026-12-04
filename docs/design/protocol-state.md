# プロトコルと状態管理

[DESIGN.md](../../DESIGN.md) から分離した、コンテキスト間の契約と状態管理です。

- コンテキスト間のメッセージ種別は `src/shared/constants.js` の `MESSAGE_TYPES` を唯一の文字列正本とする。
- Chrome の background と offscreen の契約は `OFFSCREEN_INTERFACE_VERSION` で世代を照合する。Background 起動ごとの CSPRNG token を offscreen URL とメッセージへ渡し、`sender.id` と `sender.tab` の検証を主な送信元境界とする。
- Composer の begin / addSlice / finalize / abort は session ID と session secret で対応付ける。Content controller と Composer は TTL watchdog を更新し、Background が失われても期限切れセッションのページ状態と Canvas 資源を回収する。
- 撮影排他は `navigator.locks` の `evidenceshot-capture-tab-<tabId>` と `evidenceshot-capture-global` の2段ロックで表現する。寿命と採用理由は [design-decisions.md](design-decisions.md#web-locks-による排他) を参照する。
- 利用者設定は共通の正規化処理を通して保存し、撮影履歴は成功・失敗とも `chrome.storage.local` に最大50件保持する。
