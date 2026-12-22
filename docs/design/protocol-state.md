# プロトコルと状態管理

[DESIGN.md](../../DESIGN.md) から分離した、コンテキスト間の契約と状態管理です。

- コンテキスト間のメッセージ種別は `src/shared/constants.js` の `MESSAGE_TYPES` を唯一の文字列正本とする。
- Chrome の background と offscreen の契約は `OFFSCREEN_INTERFACE_VERSION` で世代を照合する。Background 起動ごとの CSPRNG token を offscreen URL とメッセージへ渡し、`sender.id` と `sender.tab` の検証を主な送信元境界とする。
- Composer の begin / addSlice / finalize / abort は session ID と session secret で対応付ける。Content controller と Composer は TTL watchdog を更新し、Background が失われても期限切れセッションのページ状態と Canvas 資源を回収する。
- 撮影排他は `navigator.locks` の `evidenceshot-capture-tab-<tabId>` と `evidenceshot-capture-global` の2段ロックで表現する。寿命と採用理由は [design-decisions.md](design-decisions.md#web-locks-による排他) を参照する。
- 利用者設定は共通の正規化処理を通して保存し、撮影履歴は成功・失敗とも `chrome.storage.local` に最大50件保持する。
- popup からの撮影要求は画面の設定を任意で添えられる。Background は共通の正規化を通して使い、省略時（ショートカットなど）は保存済み設定を読む。読み込みに失敗した撮影は失敗とする。
- 進行中の撮影状態 (`captureId` = 履歴の `historyId`、段階、画面数、ファイル数、中止可否) は background のメモリだけに置く。撮影ロックを取得した撮影が設定し、履歴の追記後に `captureId` が一致する場合だけ消す。ロック競合で断られた要求は触れない。
- popup は `GET_CAPTURE_STATE_FROM_POPUP` で進行状態と最新の履歴を取得し、`CANCEL_CAPTURE_FROM_POPUP` に `captureId` を添えて中止を要求する。どちらも popup の送信元検証の内側で受け付ける。
- 中止は即時には打ち切らず、撮影ループが await の区切りで確認して通常の復元経路（Composer の abort、ページ復元、ロック解放）へ進む。最後のファイルの保存中は受け付けない。
- 結果と履歴は `outcome` (`saved` / `partial` / `cancelled` / `failed`)、`plannedPartCount`、`finishedAt`、`footerFit` を持つ。`partCount` は保存済みの枚数で、`outcome` がない旧履歴は `ok` から導く。
