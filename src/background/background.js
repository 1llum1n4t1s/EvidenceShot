// EvidenceShot Background
// Chrome (MV3 service worker) と Firefox (MV3 event page = background.html 経由) の
// 両方で動く。両者の主な差分は「Canvas 合成・PNG 出力をどこで実行するか」:
//   - Chrome: chrome.offscreen で offscreen document を起動し、そこで合成
//   - Firefox: offscreen API 非対応のため、event page 自身に DOM があるので
//             同一コンテキストで globalThis.EvidenceShotComposer を直接呼ぶ
// この差分は createComposer() の中に閉じ込めてあり、以降の撮影ワークフローは
// 共通の composer インターフェースだけを使う。

// Chrome service worker パスでは importScripts で共通モジュールを読み込む。
// Firefox event page は importScripts 自体が存在しないので、background.html 内の
// <script> タグで ui-localizer.js / constants.js / utils.js / stamp-renderer.js / composer.js が先に
// 読み込まれている前提。
if (typeof importScripts === 'function') {
  importScripts(
    // 表示言語の共通モジュール（t() より先に読む）。
    '../shared/ui-localizer.js',
    '../shared/constants.js',
    '../shared/utils.js',
    '../shared/perf.js'
  );
}

const {
  CONTENT_SCRIPT_FILES,
  OFFSCREEN_DOCUMENT_PATH,
  OFFSCREEN_INTERFACE_VERSION,
  CAPTURE_INTERVAL_MS,
  CAPTURE_HISTORY_KEY,
  CAPTURE_HISTORY_MAX,
  MAX_CAPTURE_DATA_URL_LENGTH,
  MESSAGE_TYPES,
  CLIPBOARD_STATUS,
} = globalThis.EvidenceShotConstants;
const Shared = globalThis.EvidenceShotShared;
const t = Shared.t;
const normalizeUserMessage = Shared.normalizeUserMessage;
// respondAsync は Shared に移管 (capture.js と重複定義していたため統合)
const respondAsync = Shared.respondAsync;

const pendingDownloadUrls = new Map();

// ツールバーボタンの title は manifest の default_title がブラウザ言語固定のため、選択中の表示言語で
// 上書きする。起動時（Localizer.ready 後）と言語変更時（onChange）に更新する。
function updateActionTitle() {
  try {
    const result = chrome.action?.setTitle?.({ title: t('extActionTitle', 'EvidenceShot') });
    result?.catch?.(() => undefined);
  } catch {
    // action API が使えない環境では何もしない。
  }
}
Localizer.ready.then(updateActionTitle);
Localizer.onChange(updateActionTitle);

chrome.runtime.onInstalled.addListener(async () => {
  // 拡張の更新後に、保存済みの言語辞書が古ければ作り直す。
  await Localizer.ready;
  await Localizer.ensureFresh();
  updateActionTitle();
});
let captureHistoryMutationQueue = Promise.resolve();
const FINAL_CLIPBOARD_HISTORY_STATUSES = new Set([
  CLIPBOARD_STATUS.COPIED,
  CLIPBOARD_STATUS.COPIED_HTML_FALLBACK,
  CLIPBOARD_STATUS.FAILED,
]);

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta?.state) {
    return;
  }
  if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
    settlePendingDownload(delta);
  }
});

// ===== Composer 選択 (Chrome offscreen / Firefox event page) =====
// chrome.offscreen が存在する環境 (= Chrome) では offscreen document 経由で
// Canvas 合成・PNG 出力を行う。Firefox には offscreen API が無く、代わりに
// background.html (event page) 自身に DOM があるので、同一文脈で
// globalThis.EvidenceShotComposer を直接呼ぶ。
const composer = createComposer();

function createComposer() {
  if (typeof chrome !== 'undefined' && chrome.offscreen) {
    return createOffscreenComposerAdapter();
  }
  if (globalThis.EvidenceShotComposer) {
    return globalThis.EvidenceShotComposer;
  }
  throw new Error('EvidenceShot composer is not available in this context');
}

// Chrome 用 Composer adapter: offscreen document を起動して sendMessage 経由で操作する。
// 旧 background.js 内の ensureOffscreenDocument / sendOffscreenMessageWithTimeout 系を
// このクロージャに閉じ込め、外部からは Composer インターフェース (begin/addSlice/...) で見える。
function createOffscreenComposerAdapter() {
  let creatingOffscreenDocumentPromise = null;
  // ready-check polling: 25ms 間隔で最大 40 回 (待機の合計は約 1 秒)。起動完了を早く検出しつつ
  // 打ち切りまでの時間は保つため、間隔を 50ms から半分にした分、回数を 20 回から倍にしている。
  const OFFSCREEN_READY_RETRY_COUNT = 40;
  const OFFSCREEN_READY_RETRY_DELAY_MS = 25;
  const OFFSCREEN_CHANNEL_TOKEN = generateSecureToken();
  const OFFSCREEN_MESSAGE_TIMEOUT_MS = 30_000;

  // offscreen のドキュメント URL に channelToken をクエリで埋め込み、
  // offscreen 側は URL から直接 expectedChannelToken を読む（TOFU 廃止）。
  function buildOffscreenDocumentUrl() {
    return `${OFFSCREEN_DOCUMENT_PATH}?token=${OFFSCREEN_CHANNEL_TOKEN}`;
  }

  function buildFullOffscreenDocumentUrl() {
    return chrome.runtime.getURL(buildOffscreenDocumentUrl());
  }

  function buildOffscreenMessage(payload) {
    return {
      ...payload,
      target: 'offscreen',
      channelToken: OFFSCREEN_CHANNEL_TOKEN,
    };
  }

  // offscreen が応答しないケース（ハング）での無限 await を防ぐためのタイムアウトラッパ。
  // 呼び出し元は従来通り `.catch(() => undefined)` を付ければ同じ挙動になる。
  function sendOffscreenMessageWithTimeout(payload, timeoutMs = OFFSCREEN_MESSAGE_TIMEOUT_MS) {
    let timeoutHandle;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(t('errOffscreenNotReady', 'Failed to prepare save processing. Offscreen startup did not complete.')));
      }, timeoutMs);
    });
    return Promise.race([
      chrome.runtime.sendMessage(payload),
      timeoutPromise,
    ]).finally(() => {
      clearTimeout(timeoutHandle);
    });
  }

  async function isCurrentOffscreenCompatible() {
    try {
      // PING は応答が早い想定なので短めのタイムアウトで判定（ハング検出）。
      const response = await sendOffscreenMessageWithTimeout(buildOffscreenMessage({
        type: MESSAGE_TYPES.OFFSCREEN_PING,
      }), 3_000);
      return response?.ok && response.interfaceVersion === OFFSCREEN_INTERFACE_VERSION;
    } catch {
      return false;
    }
  }

  async function isOffscreenDocumentCompatible() {
    // documentUrls フィルタは完全一致なので、違うトークンで立ち上がった古い
    // offscreen は match しない → false → 作り直しに進む。
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [buildFullOffscreenDocumentUrl()],
    });
    if (contexts.length === 0) {
      return false;
    }
    return isCurrentOffscreenCompatible();
  }

  async function createOffscreenDocument() {
    await chrome.offscreen.createDocument({
      url: buildOffscreenDocumentUrl(),
      reasons: ['BLOBS'],
      justification: 'Compose screenshot images and prepare them as blobs.',
    });
    await waitForOffscreenDocumentReady();
  }

  async function waitForOffscreenDocumentReady() {
    for (let attempt = 0; attempt < OFFSCREEN_READY_RETRY_COUNT; attempt += 1) {
      if (await isOffscreenDocumentCompatible()) {
        return;
      }
      await Shared.sleep(OFFSCREEN_READY_RETRY_DELAY_MS);
    }
    throw new Error(
      t('errOffscreenNotReady', 'Failed to prepare save processing. Offscreen startup did not complete.')
    );
  }

  // force = true は、互換に見える既存 document も閉じて作り直す。
  async function ensureOffscreenDocument({ force = false } = {}) {
    // 同時呼び出しの二重生成を防ぐため、最初に creatingOffscreenDocumentPromise を
    // **同期的に** チェック→セットする。await を挟むと両 awaiter が null チェックを
    // 通過して chrome.offscreen.createDocument が 2 回呼ばれるレースになる。
    if (!creatingOffscreenDocumentPromise) {
      creatingOffscreenDocumentPromise = (async () => {
        try {
          if (!force && await isOffscreenDocumentCompatible()) {
            return;
          }
          try {
            await chrome.offscreen.closeDocument();
          } catch (error) {
            // 閉じる対象がないのは正常。Chrome の文言は "No current offscreen document."。
            if (!/No (current offscreen )?document/.test(String(error?.message || ''))) {
              console.warn(`EvidenceShot: failed to ${force ? 'recreate' : 'close'} offscreen document:`, error.message);
            }
          }
          await createOffscreenDocument();
        } finally {
          // 完了後に null に戻すことで次回呼び出しが新規作成できるようにする。
          // await している awaiter は Promise の参照を持っているため、null 化しても解決は受け取れる。
          creatingOffscreenDocumentPromise = null;
        }
      })();
    }
    await creatingOffscreenDocumentPromise;
  }

  return {
    async begin(sessionId, sessionSecret, meta) {
      await ensureOffscreenDocument();
      const request = buildOffscreenMessage({
        type: MESSAGE_TYPES.BEGIN_CAPTURE_SESSION,
        sessionId,
        sessionSecret,
        meta,
      });
      let result = await sendOffscreenMessageWithTimeout(request).catch(() => undefined);
      if (!result?.ok) {
        // offscreen 側が version mismatch / 死んでいる等で失敗していたら作り直してリトライ
        await ensureOffscreenDocument({ force: true });
        result = await sendOffscreenMessageWithTimeout(request).catch(() => undefined);
      }
      return result || { ok: false };
    },
    // 撮影 trigger 直後に offscreen document を起動だけしておく。begin() で plan を渡す前に
    // offscreen の立ち上げ (ensureOffscreenDocument) を済ませておけるので、content prepare と
    // 並列で進めて runCaptureWorkflow 全体の wall time を短縮できる。
    warmup() {
      return ensureOffscreenDocument().catch(() => undefined);
    },
    addSlice(sessionId, sessionSecret, capture) {
      return sendOffscreenMessageWithTimeout(buildOffscreenMessage({
        type: MESSAGE_TYPES.ADD_CAPTURE_SLICE,
        sessionId,
        sessionSecret,
        capture,
      }));
    },
    async finalize(sessionId, sessionSecret) {
      const result = await sendOffscreenMessageWithTimeout(buildOffscreenMessage({
        type: MESSAGE_TYPES.FINALIZE_CAPTURE_SESSION,
        sessionId,
        sessionSecret,
      }));
      // offscreen が response に載せた perf marks を SW context にバケツリレー。
      // offscreen の chrome.storage.local.set は silent fail することがあるため、SW 経由で書く。
      try {
        if (Array.isArray(result?._perfMarks) && result._perfMarks.length > 0) {
          globalThis.EvidenceShotPerf?.ingestMarks?.(
            result._perfMarks,
            result._perfCtx || 'offscreen'
          );
        }
      } catch { /* no-op */ }
      if (result && typeof result === 'object') {
        delete result._perfMarks;
        delete result._perfCtx;
      }
      return result;
    },
    abort(sessionId, sessionSecret) {
      return sendOffscreenMessageWithTimeout(buildOffscreenMessage({
        type: MESSAGE_TYPES.ABORT_CAPTURE_SESSION,
        sessionId,
        sessionSecret,
      })).catch(() => undefined);
    },
    async revokeDownloadUrl(downloadUrl) {
      if (typeof downloadUrl !== 'string' || !downloadUrl) {
        return;
      }
      await sendOffscreenMessageWithTimeout(buildOffscreenMessage({
        type: MESSAGE_TYPES.REVOKE_DOWNLOAD_URL,
        downloadUrl,
      }), 3_000).catch(() => undefined);
    },
  };
}

// ===== 撮影排他制御 (Web Locks API) =====
// 旧実装は chrome.storage.session に「ロック中タブ ID 配列」を書いて TTL で
// 幽霊検知していたが、SW 再起動跨ぎで競合検知が複雑化していた。
// Web Locks API は SW 死亡で自動解放されるため、storage 経由の幽霊掃除が不要。
// ロック粒度は (a) タブ単位 (b) 拡張機能全体 の 2 段階。
const TAB_LOCK_PREFIX = 'evidenceshot-capture-tab-';
const GLOBAL_LOCK_NAME = 'evidenceshot-capture-global';

// navigator.locks.request の callback は「ロック保持中ずっと走る Promise」を返す形なので、
// 取得時点で外側に release 関数を渡し、release 呼び出しで内部 Promise を解決して callback を抜ける。
function acquireExclusiveLock(name) {
  return new Promise((resolveOuter) => {
    let releaseInternal = null;
    const heldPromise = new Promise((resolve) => {
      releaseInternal = resolve;
    });
    navigator.locks
      .request(name, { ifAvailable: true, mode: 'exclusive' }, async (lock) => {
        if (!lock) {
          // ifAvailable で他者が保持中なら lock=null。即座に null を返す。
          resolveOuter(null);
          return;
        }
        // 取得成功 → release function を外に渡し、release 呼び出しまで保持。
        resolveOuter(() => {
          if (releaseInternal) {
            const r = releaseInternal;
            releaseInternal = null;
            r();
          }
        });
        await heldPromise;
      })
      .catch((error) => {
        console.warn('EvidenceShot: navigator.locks.request failed', error);
        resolveOuter(null);
      });
  });
}

// 撮影スロット取得: タブロック → 拡張機能全体ロック の 2 段。
// 競合時は { ok: false, conflict: 'tab' | 'window' } を返す。
// 取得成功時の release() は両方を解放する idempotent な関数。
async function tryAcquireCaptureSlot(tabId, windowId) {
  void windowId; // 設計上は windowId 単位ではなく拡張機能全体で 1 件 (旧実装と同等)
  const tabRelease = await acquireExclusiveLock(`${TAB_LOCK_PREFIX}${tabId}`);
  if (!tabRelease) {
    return { ok: false, conflict: 'tab' };
  }
  const globalRelease = await acquireExclusiveLock(GLOBAL_LOCK_NAME);
  if (!globalRelease) {
    tabRelease();
    return { ok: false, conflict: 'window' };
  }
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      try { globalRelease(); } catch { /* no-op */ }
      try { tabRelease(); } catch { /* no-op */ }
    },
  };
}

const POPUP_PAGE_URL = chrome.runtime.getURL('src/popup/popup.html');

function isTrustedPopupSender(sender) {
  // popup (chrome-extension://{id}/src/popup/popup.html) のみ許可。
  // 外部拡張機能 (sender.id 不一致) と、popup 以外の拡張機能ページ・content script (sender.url 不一致) は拒否。
  if (!sender || sender.id !== chrome.runtime.id) {
    return false;
  }
  if (typeof sender.url !== 'string' || sender.url !== POPUP_PAGE_URL) {
    return false;
  }
  return true;
  // 注: 以前は `sender.tab` の有無で「実 popup」と「タブで開かれた popup HTML」を区別していたが、
  //     タブで popup HTML を開けるのは同 extension origin からのみで攻撃面はない (sender.id で防げる)。
  //     パフォーマンス計測ハーネス (cxcx 等) が popup HTML をタブで開いて sendMessage を発火するため、
  //     `sender.tab` チェックは緩めて popup HTML URL 一致だけを信頼条件にしている。
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) {
    return undefined;
  }

  if (!isTrustedPopupSender(sender)) {
    return undefined;
  }

  switch (message.type) {
    case MESSAGE_TYPES.CAPTURE_FROM_POPUP:
      respondAsync(
        runCaptureWorkflowWithHistory(message.tabId, { settings: message.settings }),
        sendResponse
      );
      return true;
    case MESSAGE_TYPES.GET_CAPTURE_STATE_FROM_POPUP:
      respondAsync(getCaptureState(), sendResponse);
      return true;
    case MESSAGE_TYPES.CANCEL_CAPTURE_FROM_POPUP:
      sendResponse({ ok: true, accepted: requestCaptureCancel(message.captureId) });
      return undefined;
    case MESSAGE_TYPES.REVOKE_OBJECT_URL_FROM_POPUP:
      // Firefox 側 composer.revokeDownloadUrl は void 返り値 (sync) / Chrome adapter は Promise を返す。
      // Promise.resolve でラップして両モードに対応する。
      respondAsync(
        Promise.resolve(composer.revokeDownloadUrl(message.downloadUrl)).then(() => ({ ok: true })),
        sendResponse
      );
      return true;
    case MESSAGE_TYPES.UPDATE_CAPTURE_HISTORY_FROM_POPUP:
      respondAsync(
        updateCaptureHistoryClipboardResult(
          message.payload?.historyId,
          message.payload?.clipboardStatus,
          message.payload?.clipboardError
        ).then((updated) => ({ ok: true, updated })),
        sendResponse
      );
      return true;
    default:
      return undefined;
  }
});

if (chrome.commands?.onCommand) {
  // Chrome 117+ では onCommand コールバックの第二引数に「ショートカット押下時点の
  // アクティブタブ」が渡る。chrome.tabs.query で取り直す経路は数ミリ秒の async ギャップで
  // 別タブが返る競合があるため、tab 引数を最優先で使う。レガシー Chrome / Firefox の
  // フォールバックとして captureActiveTabFromCommand 内で query も残す。
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'capture-active-tab') {
      return;
    }

    return captureActiveTabFromCommand(tab).catch((error) => {
      console.warn('EvidenceShot: shortcut capture failed', error);
    });
  });
}

async function captureActiveTabFromCommand(tabFromCommand) {
  let tab = tabFromCommand && tabFromCommand.id ? tabFromCommand : null;
  if (!tab) {
    [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
  }

  // 撮影開始の即時フィードバック。ユーザーは Ctrl+Shift+Y を押した直後に "..." バッジを
  // 見て「撮影中」を認識できる。撮影完了で黄 OK、clipboard 完了で緑 OK へ進む。
  // 体感のレイテンシを大きく下げる効果 (実時間は短縮しないが知覚速度が改善)。
  showCaptureBadge('busy').catch(() => undefined);

  const result = tab?.id
    ? await runCaptureWorkflowWithHistory(tab.id)
    : { ok: false, error: t('errTargetTabNotFound', 'Could not find the target tab.') };

  const isCopyPending = Boolean(
    result?.ok && result?.clipboardObjectUrl && tab?.id
    && (result.clipboardStatus === CLIPBOARD_STATUS.PENDING
      || result.clipboardStatus === CLIPBOARD_STATUS.PENDING_IN_CONTENT)
  );

  // 撮影 + ダウンロード保存が終わった時点で初期バッジを出す。clipboard 待ちなら黄色 OK、
  // clipboard 不要 or 失敗で緑/赤に確定。ユーザーは黄色が出た時点で「保存できた」
  // ことを把握でき、緑に切替わったら「クリップボードへの貼り付け準備完了」と分かる。
  // 旧設計では clipboard 完了まで一切のバッジを出さなかったため、
  // 「OK 表示前に Excel に切替えて HTML fallback に落ちる」UX 不具合があった (cxcx 計測で
  // 撮影完了→OK バッジまでに ~80ms 〜 ~580ms かかっていた)。
  await showCaptureBadge(getResultBadgeState(result, isCopyPending));

  if (isCopyPending) {
    // Firefox event page の寿命を clipboard URL の利用完了まで保持するため、ショートカット
    // listener へ返す Promise の内側で待つ。完了後は Blob URL を即時 revoke し、履歴も更新する。
    try {
      await completePendingClipboardCopy(tab, result);
    } catch (error) {
      console.warn('EvidenceShot: clipboard delegate failed', error?.message);
    }
  }

  // 保存できた・中止した結果だけは自動で消す。失敗は次の撮影か popup を開くまで残す。
  if (['ok', 'cancelled'].includes(getResultBadgeState(result, false))) {
    scheduleBadgeClear();
  }

  if (!result?.ok) {
    console.warn('EvidenceShot: shortcut capture failed', result?.error);
  }
  // 計測完了。SW context (= background) の perf marks を chrome.storage.local に flush。
  // cxcx ranner が拡張機能 storage を読み出して .perf.json として保存する。
  try { await globalThis.EvidenceShotPerf?.flush('shortcut-capture'); } catch { /* no-op */ }
}

async function completePendingClipboardCopy(tab, result) {
  const urlToRevoke = result.clipboardObjectUrl;
  let clipResult;
  try {
    clipResult = await runClipboardDelegateWithRecovery(tab, urlToRevoke);
  } catch (error) {
    clipResult = {
      ok: false,
      error: normalizeUserMessage(
        error?.message,
        'errClipboardWriteFailed',
        'Failed to copy to clipboard.'
      ),
    };
  }

  result.clipboardStatus = clipResult.ok
    ? (clipResult.clipboardStatus || CLIPBOARD_STATUS.COPIED)
    : CLIPBOARD_STATUS.FAILED;
  result.clipboardError = clipResult.ok ? null : (clipResult.error || null);
  result.clipboardObjectUrl = null;

  if (urlToRevoke) {
    try { await Promise.resolve(composer.revokeDownloadUrl(urlToRevoke)); } catch { /* no-op */ }
  }
  try {
    await updateCaptureHistoryClipboardResult(
      result.historyId,
      result.clipboardStatus,
      result.clipboardError
    );
  } catch (error) {
    console.warn('EvidenceShot: capture history clipboard update failed', error?.message);
  }
  await showCaptureBadge(clipResult.ok ? 'ok' : 'copy-failed');
}

// content script の clipboard 書込みは navigator.clipboard.write も document.execCommand('copy')
// もどちらも document.hasFocus() が true でないと動かない。OK バッジ表示前にユーザーが別タブや
// Excel に切替えたり、DevTools が focus を奪っているケースで両経路とも失敗してクリップボードに
// PNG が入らない問題が発生していた。
//
// 1 回目の delegate が失敗したら、`chrome.windows.update({focused:true}) + chrome.tabs.update(
// {active:true})` で対象タブを active 化 → 80ms 待って再試行する。ユーザーが Excel に切替えていた
// 場合は元のタブにフォーカスが戻る UX 副作用があるが、「クリップボードに必ず PNG が入る」確実性を
// 優先する (ダウンロード保存だけでなくクリップボードも揃ってこそ「証跡 + 即貼付」が完結する)。
async function runClipboardDelegateWithRecovery(tab, clipboardObjectUrl) {
  let clipResult = await delegateClipboardCopyToContent(tab.id, clipboardObjectUrl);
  if (clipResult.ok) {
    return clipResult;
  }
  // 1 回目が失敗 = content が focus を持っていなかった可能性が高い。対象タブを active に
  // 戻してから再試行する。
  try {
    if (typeof tab.windowId === 'number') {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    // focus 伝搬待ち。Chrome の Tab Activation イベント → renderer の focus 通知に約 1〜2 frame。
    await new Promise((resolve) => setTimeout(resolve, 80));
  } catch { /* no-op */ }
  clipResult = await delegateClipboardCopyToContent(tab.id, clipboardObjectUrl);
  return clipResult;
}

const BADGE_STYLE_BY_STATE = {
  // ショートカット押下直後に即時表示。撮影中であることをユーザーに即座にフィードバック。
  // 実時間の短縮ではないが、Ctrl+Shift+Y → 何も反応がない 1 秒 を埋めて知覚レイテンシを下げる。
  busy: { text: '...', color: '#2563eb' },
  // 撮影 + 保存は完了したがクリップボードコピー処理中 (黄色 OK)。ユーザーには「保存済み、
  // コピー処理中」のシグナル。Excel への切替えは緑になってから推奨。
  pending: { text: 'OK', color: '#eab308' },
  // 撮影 + 保存 + コピー完了 (or コピー不要設定)。Excel への貼り付けで確実に PNG パス。
  ok: { text: 'OK', color: '#166534' },
  // 撮影 + 保存は OK だがクリップボード書込失敗 (橙 OK!)。ファイルは保存済み。
  'copy-failed': { text: 'OK!', color: '#c2410c' },
  // 分割保存が途中で止まった (一部のファイルは保存済み)。
  partial: { text: 'PART', color: '#c2410c' },
  cancelled: { text: 'STOP', color: '#4b5563' },
  // 撮影自体が失敗 (赤 ERR)。
  err: { text: 'ERR', color: '#b91c1c' },
};

function getResultBadgeState(result, isCopyPending) {
  if (result?.ok) {
    if (isCopyPending) return 'pending';
    return result.clipboardStatus === CLIPBOARD_STATUS.FAILED ? 'copy-failed' : 'ok';
  }
  if (result?.outcome === 'partial') return 'partial';
  return result?.outcome === 'cancelled' ? 'cancelled' : 'err';
}

let badgeClearTimer = null;

async function showCaptureBadge(state) {
  // 前の撮影の消去予約が、今回の表示を消さないようにする。
  clearTimeout(badgeClearTimer);
  const style = BADGE_STYLE_BY_STATE[state] || BADGE_STYLE_BY_STATE.err;
  await chrome.action.setBadgeBackgroundColor({ color: style.color });
  await chrome.action.setBadgeText({ text: style.text });
}

function scheduleBadgeClear() {
  clearTimeout(badgeClearTimer);
  badgeClearTimer = setTimeout(() => {
    chrome.action.setBadgeText({ text: '' }).catch(() => undefined);
  }, 2500);
}

// ===== 進行中の撮影の状態 =====
// Web Lock を取得した撮影だけが設定し、履歴の追記後に消す。メモリだけに置くため、
// Service Worker が停止すれば撮影ごと失われる。
let activeCapture = null;
const FOOTER_FIT_ORDER = ['full', 'shrunk', 'truncated', 'omitted'];

async function getCaptureState() {
  // 先に控える。null なら履歴の追記は終わっているので、続く読み取りに必ず含まれる。
  const active = activeCapture ? { ...activeCapture } : null;
  const latest = await runCaptureHistoryMutation(async () => (await readCaptureHistory()).at(-1) || null);
  return { ok: true, active, latest };
}

// 即時には打ち切らず、撮影ループが await の区切りで確認して通常の復元経路へ進む。
function requestCaptureCancel(captureId) {
  if (!activeCapture || activeCapture.captureId !== captureId || !activeCapture.cancellable) {
    return false;
  }
  activeCapture.cancelRequested = true;
  return true;
}

function createCaptureCancelledError() {
  const error = new Error(t('popupStatusCancelled', 'Capture was cancelled.'));
  error.captureCancelled = true;
  return error;
}

function getWorstFooterFit(current, next) {
  return FOOTER_FIT_ORDER.indexOf(next) > FOOTER_FIT_ORDER.indexOf(current) ? next : current;
}

// 証跡ツールなので「撮影が失敗した事実」も永続ログに残す。
// popup を閉じるとエラーメッセージが失われる問題を補完し、後から監査できるようにする。
async function runCaptureWorkflowWithHistory(tabId, { settings } = {}) {
  // 選択中の表示言語の読み込み前にエラー文言を作ると、ブラウザ標準の言語で出てしまう。
  await Localizer.ready;
  const startedAt = Date.now();
  const historyId = generateSecureToken(12);
  let result;
  try {
    result = await runCaptureWorkflow(tabId, { captureId: historyId, settings });
  } catch (error) {
    result = {
      ok: false,
      error: normalizeUserMessage(error?.message, 'errCaptureFailed', 'Capture failed.'),
    };
  }
  result.historyId = historyId;
  result.outcome ||= result.ok ? 'saved' : 'failed';
  result.finishedAt = Date.now();
  try {
    await appendCaptureHistory({
      historyId,
      at: startedAt,
      finishedAt: result.finishedAt,
      ok: Boolean(result?.ok),
      outcome: result.outcome,
      fileName: result?.fileName || null,
      savedAsFormat: result?.savedAsFormat || null,
      partCount: result?.partCount || null,
      plannedPartCount: result?.plannedPartCount || null,
      footerFit: result?.footerFit || null,
      downloadStatus: result?.downloadStatus || null,
      clipboardStatus: result?.clipboardStatus || null,
      clipboardError: result?.clipboardError || null,
      downloadId: result?.downloadId || null,
      downloadIds: Array.isArray(result?.downloadIds) ? result.downloadIds : [],
      error: result?.ok ? null : String(result?.error || ''),
    });
  } catch (error) {
    // ログの書き込み失敗は撮影結果に影響させない
    console.warn('EvidenceShot: capture history append failed', error?.message);
  }
  // 次の撮影がロックを取っていれば、その状態は消さない。
  if (activeCapture?.captureId === historyId) {
    activeCapture = null;
  }
  // SW context の perf marks を storage.local に flush。popup 経由・shortcut 経由両方の終端で
  // 呼ばれる。content / offscreen 側は各自の flush で書き出すので、ここでは SW 分のみ。
  try { await globalThis.EvidenceShotPerf?.flush('capture-workflow'); } catch { /* no-op */ }
  return result;
}

async function readCaptureHistory() {
  const stored = await chrome.storage.local.get(CAPTURE_HISTORY_KEY);
  return Array.isArray(stored[CAPTURE_HISTORY_KEY]) ? stored[CAPTURE_HISTORY_KEY] : [];
}

async function appendCaptureHistory(entry) {
  return runCaptureHistoryMutation(async () => {
    const existing = await readCaptureHistory();
    // slice(-N) で末尾 N 件を取り出す。push + splice(0, N) より中間配列が 1 つ少ない。
    const history = [...existing, entry].slice(-CAPTURE_HISTORY_MAX);
    await chrome.storage.local.set({ [CAPTURE_HISTORY_KEY]: history });
  });
}

async function updateCaptureHistoryClipboardResult(historyId, clipboardStatus, clipboardError) {
  if (
    typeof historyId !== 'string' ||
    !/^[0-9a-f]{24}$/.test(historyId) ||
    !FINAL_CLIPBOARD_HISTORY_STATUSES.has(clipboardStatus)
  ) {
    return false;
  }

  return runCaptureHistoryMutation(async () => {
    const existing = await readCaptureHistory();
    const targetIndex = existing.findIndex((entry) => entry?.historyId === historyId);
    if (targetIndex < 0) {
      return false;
    }

    const history = existing.slice();
    history[targetIndex] = {
      ...history[targetIndex],
      clipboardStatus,
      clipboardError: clipboardStatus === CLIPBOARD_STATUS.FAILED
        ? String(clipboardError || '') || null
        : null,
    };
    await chrome.storage.local.set({ [CAPTURE_HISTORY_KEY]: history });
    return true;
  });
}

function runCaptureHistoryMutation(operation) {
  const queued = captureHistoryMutationQueue.then(operation);
  captureHistoryMutationQueue = queued.catch(() => undefined);
  return queued;
}

// content script / composer の応答が失敗なら、表示言語に合わせた文言の例外にする。
function assertStepOk(result, fallbackKey, fallbackText) {
  if (!result?.ok) {
    throw new Error(normalizeUserMessage(result?.error, fallbackKey, fallbackText));
  }
}

async function runCaptureWorkflow(
  tabId,
  { captureId = generateSecureToken(12), settings: requestedSettings } = {}
) {
  // 計測ラベル (perf-build/ でだけ記録される)。
  globalThis.EvidenceShotPerf?.mark('runCaptureWorkflow:start');
  if (!Number.isInteger(tabId) || tabId < 0) {
    globalThis.EvidenceShotPerf?.mark('runCaptureWorkflow:end');
    return { ok: false, error: t('errTargetTabNotFound', 'Could not find the target tab.') };
  }

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: t('errTargetTabNotFound', 'Could not find the target tab.') };
  }

  if (!Shared.isCapturableUrl(tab.url)) {
    return {
      ok: false,
      error: t(
        'errPageNotCapturable',
        'This page cannot be captured. Please try on an http/https page.'
      ),
    };
  }
  const capturePageIdentity = getCapturePageIdentity(tab.url);

  const acquireResult = await tryAcquireCaptureSlot(tabId, tab.windowId);
  if (!acquireResult.ok) {
    if (acquireResult.conflict === 'tab') {
      return {
        ok: false,
        error: t('errTabAlreadyCapturing', 'Capture is already in progress on this page. Please try again after it finishes.'),
      };
    }
    return {
      ok: false,
      error: t(
        'errWindowAlreadyCapturing',
        'Another capture is already running. Please try again after it finishes.'
      ),
    };
  }

  const capture = {
    captureId,
    tabId,
    phase: 'preparing',
    completedSlices: 0,
    totalSlices: 0,
    partIndex: 0,
    partCount: 1,
    cancellable: true,
    cancelRequested: false,
  };
  activeCapture = capture;
  const throwIfCancelled = () => {
    if (capture.cancelRequested) {
      throw createCaptureCancelledError();
    }
  };

  let sessionId = null;
  let sessionSecret = null;
  let composerSessionStarted = false;
  let targetTabActivityGuard = null;
  // 途中で止まっても保存済みのファイルを結果へ残せるよう、try の外で持つ。
  const downloadedFiles = [];
  const downloadIds = [];
  let tiles = [];
  let savedAsFormat = null;
  let footerFit = null;

  const buildCaptureFailure = (error) => {
    const savedCount = downloadedFiles.length;
    let outcome = error?.captureCancelled ? 'cancelled' : 'failed';
    if (savedCount > 0) {
      outcome = 'partial';
    }
    return {
      ok: false,
      outcome,
      error: normalizeUserMessage(error?.message, 'errCaptureFailed', 'Capture failed.'),
      plannedPartCount: tiles.length || null,
      footerFit,
      ...(savedCount > 0 && {
        fileName: downloadedFiles[0],
        savedAsFormat,
        partCount: savedCount,
        downloadStatus: 'complete',
        downloadId: downloadIds[0] ?? null,
        downloadIds,
      }),
    };
  };

  try {
    targetTabActivityGuard = createTargetTabActivityGuard(tabId, tab.windowId);
    await ensureTargetTabStillActive(tabId, tab.windowId, targetTabActivityGuard, capturePageIdentity);

    let settings;
    if (requestedSettings) {
      settings = Shared.normalizeSettings(requestedSettings);
    } else {
      try {
        settings = await Shared.loadSettings();
      } catch (error) {
        console.warn('EvidenceShot: failed to load settings', error?.message);
        throw new Error(t('errSettingsLoadFailed', 'Could not load your settings.'));
      }
    }
    // sessionId の予測可能性を避けるため Math.random ではなく CSPRNG を用いる。
    sessionId = `capture-${Date.now()}-${generateSecureToken(8)}`;
    sessionSecret = generateSecureToken();

    // content script 注入と offscreen document の起動を並列で進める。両者は独立した処理で、
    // どちらも撮影ループ前に完了している必要があるが、直列にする理由はない。
    // 短ページ撮影で ~250ms の wall time 短縮効果 (cxcx 計測ベース)。
    await Promise.all([
      ensureContentScriptOnTab(tabId),
      composer.warmup?.(),
    ]);
    throwIfCancelled();

    const prepareResult = await chrome.tabs.sendMessage(tabId, {
      type: MESSAGE_TYPES.CAPTURE_PREPARE_V2,
      payload: {
        sessionId,
        settings,
      },
    });

    throwIfCancelled();
    assertStepOk(prepareResult, 'errCapturePrepareFailed', 'Failed to prepare capture.');

    const plan = prepareResult.plan;
    if (getCapturePageIdentity(plan?.url) !== capturePageIdentity) {
      throw createCapturePageChangedError();
    }
    tiles = Array.isArray(plan.tiles) && plan.tiles.length > 0
      ? plan.tiles
      : [{ index: 0, startIndex: 0, endIndex: plan.positions.length - 1, startY: 0, cssHeight: plan.canvasHeight }];
    capture.totalSlices = plan.positions.length;
    capture.partCount = tiles.length;

    let clipboardStatus = settings.copyToClipboard
      ? (tiles.length === 1 ? CLIPBOARD_STATUS.PENDING : CLIPBOARD_STATUS.SKIPPED_MULTIPART)
      : CLIPBOARD_STATUS.DISABLED;
    let clipboardError = null;
    // popup へ伝搬する PNG blob URL。popup 側で fetch + clipboard.write する。
    // offscreen / event page / content script では document.hasFocus() が常に false で
    // 書込失敗するため、user activation を保持する popup context に書込を一本化している。
    let clipboardObjectUrl = null;
    let lastCapturedAt = 0;
    let lastCapture = null;

    for (const [tileIndex, tile] of tiles.entries()) {
      throwIfCancelled();
      capture.phase = 'capturing';
      capture.partIndex = tileIndex;
      const tilePlan = {
        ...plan,
        canvasHeight: tile.cssHeight,
        pageHeight: tile.cssHeight,
        tileStartY: tile.startY,
      };
      const tileSettings = {
        ...settings,
        copyToClipboard: Boolean(settings.copyToClipboard && tiles.length === 1),
      };
      globalThis.EvidenceShotPerf?.mark('composer.begin:start');
      const beginResult = await composer.begin(sessionId, sessionSecret, {
        plan: tilePlan,
        settings: tileSettings,
        url: tab.url,
        title: tab.title || '',
        part: { index: tile.index, count: tiles.length },
        // chrome.runtime.getManifest() は offscreen / event page では提供形態が安定しないため、
        // background 側で解決して meta に積む。
        extensionVersion: chrome.runtime.getManifest().version,
      });
      globalThis.EvidenceShotPerf?.mark('composer.begin:end');
      assertStepOk(beginResult, 'errSavePrepareFailed', 'Failed to prepare save processing.');
      composerSessionStarted = true;

      let slicesAdded = 0;
      // 撮影ループの pipeline 化: 前 slice の composer.addSlice (sendMessage RTT + offscreen の
      // drawImage / iTXt 蓄積 ~100-200ms/slice) を **次の chrome.tabs.captureVisibleTab と並列**
      // に進める。drawImage の順序保証のため、次の addSlice 発火直前で前の Promise を await して
      // 順序を維持する。中ページ (~11 slices) で合計 1-2 秒の wall time 削減効果。
      let pendingAddSlice = null;
      const settlePendingAddSlice = async () => {
        if (!pendingAddSlice) {
          return;
        }
        const addResult = await pendingAddSlice;
        pendingAddSlice = null;
        assertStepOk(addResult, 'errCaptureSliceTransferFailed', 'Failed to transfer captured slice data.');
      };

      for (let idx = tile.startIndex; idx <= tile.endIndex; idx += 1) {
        let slice;

        if (lastCapture && lastCapture.index === idx) {
          slice = lastCapture;
        } else {
          // captureVisibleTab の呼出間隔待ちは、content 側が scroll / layout settle と
          // 環境照合を終える前に消化する。settle 後に長く待つと、その間の遅延描画や
          // ユーザー操作で stepResult.scrollY と実際の撮影ピクセルがずれ得る。
          const waitForRateLimit = lastCapturedAt
            ? Math.max(0, CAPTURE_INTERVAL_MS - (Date.now() - lastCapturedAt))
            : 0;
          if (waitForRateLimit > 0) {
            await Shared.sleep(waitForRateLimit);
          }
          throwIfCancelled();

          await ensureTargetTabStillActive(tabId, tab.windowId, targetTabActivityGuard, capturePageIdentity);

          const stepResult = await chrome.tabs.sendMessage(tabId, {
            type: MESSAGE_TYPES.CAPTURE_STEP_V2,
            payload: { sessionId, index: idx },
          });
          throwIfCancelled();

          assertStepOk(stepResult, 'errCaptureStepAdjustFailed', 'Failed to adjust scroll position.');

          // captureVisibleTab は window 内の「現在の active tab」しか指定できない。
          // 前後の状態照合に加え、往復切替も activity guard が失効として保持する。
          await ensureTargetTabStillActive(tabId, tab.windowId, targetTabActivityGuard, capturePageIdentity);
          const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
            format: 'png',
          });
          if (typeof dataUrl === 'string' && dataUrl.length > MAX_CAPTURE_DATA_URL_LENGTH) {
            throw new Error(t(
              'errCaptureSliceTooLarge',
              'Capture data is too large. Please shrink the window and try again.'
            ));
          }
          lastCapturedAt = Date.now();
          await ensureTargetTabStillActive(tabId, tab.windowId, targetTabActivityGuard, capturePageIdentity);
          throwIfCancelled();
          capture.completedSlices = Math.max(capture.completedSlices, idx + 1);

          slice = {
            index: idx,
            scrollY: stepResult.scrollY,
            dataUrl,
          };
          lastCapture = slice;
        }

        // 前 slice の add (offscreen 側 drawImage) 完了を待ってから今 slice を投げる。
        // 順序保証必須 (offscreen の Canvas drawImage は順序依存)。
        await settlePendingAddSlice();

        // 今 slice の addSlice を fire-and-forget で発火 → 次の captureVisibleTab と並列に進む。
        // catch で reject を握って Promise.resolve に正規化することで、await 側で例外でなく
        // { ok: false } として受けられるようにする (= 既存のエラー処理経路と整合)。
        pendingAddSlice = composer.addSlice(sessionId, sessionSecret, {
          index: idx,
          scrollY: slice.scrollY - tile.startY,
          dataUrl: slice.dataUrl,
        }).catch((error) => ({ ok: false, error: error?.message }));
        slicesAdded += 1;
      }

      // ループ終了後、最後の addSlice 完了を待つ (finalize 前に必須)。
      await settlePendingAddSlice();

      if (slicesAdded === 0) {
        await composer.abort(sessionId, sessionSecret);
        composerSessionStarted = false;
        continue;
      }

      // 遅延して届いた onActivated も finalize 前に拾い、不正なスライスを保存しない。
      await ensureTargetTabStillActive(tabId, tab.windowId, targetTabActivityGuard, capturePageIdentity);
      // 確認と phase の切替は同じ同期区間で行う。最後のファイルの保存は中止できない。
      throwIfCancelled();
      capture.phase = 'saving';
      capture.cancellable = tileIndex < tiles.length - 1;
      globalThis.EvidenceShotPerf?.mark('finalizeComposerCaptureSession:start');
      const finalizeResult = await finalizeComposerCaptureSession(sessionId, sessionSecret);
      globalThis.EvidenceShotPerf?.mark('finalizeComposerCaptureSession:end');
      if (!finalizeResult.ok) {
        throw new Error(finalizeResult.error);
      }
      composerSessionStarted = false;
      downloadedFiles.push(finalizeResult.fileName);
      savedAsFormat = finalizeResult.savedAsFormat || settings.format;
      footerFit = getWorstFooterFit(footerFit, finalizeResult.footerFit ?? null);
      // 分割時は全体のコピー省略理由を、各タイルの無効状態で上書きしない。
      if (tiles.length === 1 && finalizeResult.clipboardStatus) {
        clipboardStatus = finalizeResult.clipboardStatus;
        clipboardError = finalizeResult.clipboardError || null;
      }
      // pending_in_content の場合は popup で書込みする。clipboardObjectUrl は popup へそのまま伝搬。
      if (finalizeResult.clipboardObjectUrl) {
        clipboardObjectUrl = finalizeResult.clipboardObjectUrl;
      }
      if (Number.isInteger(finalizeResult.downloadId)) {
        downloadIds.push(finalizeResult.downloadId);
      }
    }

    if (downloadedFiles.length === 0) {
      throw new Error(t('errCaptureFailed', 'Capture failed.'));
    }

    return {
      ok: true,
      outcome: 'saved',
      fileName: downloadedFiles[0],
      savedAsFormat: settings.format,
      partCount: downloadedFiles.length,
      plannedPartCount: tiles.length,
      footerFit,
      downloadStatus: 'complete',
      clipboardStatus,
      clipboardError,
      // pending_in_content のときに popup が fetch + clipboard.write する。null のときは書込なし。
      clipboardObjectUrl,
      downloadId: downloadIds[0] || null,
      downloadIds,
    };
  } catch (error) {
    // 失敗の真因を コンソールに必ず残す。normalizeUserMessage が英語エラーを
    // 「撮影に失敗しました。」へ畳み込むため、ここで握りつぶすと UI から原因追跡できなくなる。
    if (!error?.captureCancelled) {
      console.error('EvidenceShot: capture workflow failed', error);
    }
    return buildCaptureFailure(error);
  } finally {
    capture.phase = 'restoring';
    capture.cancellable = false;
    targetTabActivityGuard?.dispose();

    if (composerSessionStarted && sessionId && sessionSecret) {
      await composer.abort(sessionId, sessionSecret);
    }

    if (sessionId) {
      await chrome.tabs
        .sendMessage(tabId, {
          type: MESSAGE_TYPES.CAPTURE_RESTORE_V2,
          payload: { sessionId },
        })
        .catch(() => undefined);
    }

    // Web Locks ベースのロック解放。release は idempotent。
    try { acquireResult?.release?.(); } catch { /* no-op */ }
    globalThis.EvidenceShotPerf?.mark('runCaptureWorkflow:end');
  }
}

async function finalizeComposerCaptureSession(sessionId, sessionSecret) {
  const result = await composer.finalize(sessionId, sessionSecret).catch(() => undefined);

  if (!result?.ok) {
    return {
      ok: false,
      error: normalizeUserMessage(
        result?.error,
        'errSaveProcessFailed',
        'Save processing failed.'
      ),
    };
  }

  const downloadUrl = result.downloadUrl;
  if (typeof downloadUrl !== 'string' || downloadUrl.length === 0 || !result.fileName) {
    return {
      ok: false,
      error: t('errSaveDataMissing', 'Failed to receive save data.'),
    };
  }

  if (result.clipboardStatus === CLIPBOARD_STATUS.FAILED) {
    // composer 側で blob 生成段階のみで失敗したケース (clipboard.write は試行していない)。
    console.warn('EvidenceShot: clipboard prepare failed in composer', result.clipboardError);
  }

  // Blob URL は作成元 context が失われると無効になるため、downloadId の受付だけでなく
  // complete / interrupted まで待つ。Firefox event page は呼出元 listener の Promise が
  // pending の間維持され、Chrome offscreen も完了前に次のセッションへ進まない。
  let downloadId;
  try {
    downloadId = await downloadCapture(downloadUrl, result.fileName);
  } catch (error) {
    console.warn('EvidenceShot: download start failed', error?.message);
    const urlsToRevoke = [error?.downloadUrlRevoked ? null : downloadUrl, result.clipboardObjectUrl]
      .filter((url, index, urls) => typeof url === 'string' && url.length > 0 && urls.indexOf(url) === index);
    await Promise.allSettled(
      urlsToRevoke.map((url) => Promise.resolve(composer.revokeDownloadUrl(url)))
    );
    return {
      ok: false,
      error: normalizeUserMessage(
        error?.message,
        'errDownloadStartFailed',
        'Failed to start download.'
      ),
    };
  }

  return {
    ok: true,
    fileName: result.fileName,
    savedAsFormat: result.savedAsFormat,
    downloadStatus: 'complete',
    footerFit: result.footerFit ?? null,
    clipboardStatus: result.clipboardStatus || CLIPBOARD_STATUS.DISABLED,
    clipboardError: result.clipboardError || null,
    clipboardObjectUrl: result.clipboardObjectUrl || null,
    downloadId,
  };
  // Blob URL の revoke は downloads.onChanged で早期通知し、composer 側の 60 秒 timer を保険にする。
}

function generateSecureToken(byteLength = 16) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  // hex 化は中間配列なしで連結 (Array.from + join より allocation が 1 つ少ない)。
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function ensureContentScriptOnTab(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: CONTENT_SCRIPT_FILES,
      // injectImmediately: load 完了を待たず即座に inject。デフォルトの asyncload より
      // 50〜100ms 速い。content script 自身は inject 後に DOM ready を待つ実装なので、
      // ここで load を待つ理由は無い。
      injectImmediately: true,
    });
  } catch (error) {
    // Chrome Web Store / chrome:// / view-source: などの特殊ページは scripting API で
    // inject 不可。代表的な英語メッセージ:
    //   "The extensions gallery cannot be scripted."
    //   "Cannot access contents of url ..."
    //   "Cannot access a chrome-extension:// URL"
    //   "Cannot access a chrome:// URL"
    //   "Missing host permission for the tab"
    // これらを normalizeUserMessage に通すと「撮影に失敗しました。」に丸められて
    // 真因が伝わらないため、ここで http/https 制限文言に統一して投げ直す。
    if (Shared.isInjectionDeniedError(error)) {
      throw new Error(t(
        'errPageNotCapturable',
        'This page cannot be captured. Please try on an http/https page.'
      ));
    }
    throw error;
  }
}

// ショートカット経由限定。active タブの content script (focus 保有) に PNG blob URL を
// 渡してクリップボード書込を委譲する。popup 経由ではこの関数は呼ばれず、popup 自身が
// clipboard.write を実行する (popup が focus を奪うため content script では失敗するため)。
async function delegateClipboardCopyToContent(tabId, clipboardObjectUrl) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      type: MESSAGE_TYPES.CLIPBOARD_COPY_FROM_URL,
      payload: { url: clipboardObjectUrl },
    });
    if (response?.ok) {
      return { ok: true, clipboardStatus: response.clipboardStatus || CLIPBOARD_STATUS.COPIED };
    }
    return {
      ok: false,
      error: normalizeUserMessage(
        response?.error,
        'errClipboardWriteFailed',
        'Failed to copy to clipboard.'
      ),
    };
  } catch (error) {
    // sendMessage 失敗 (タブ閉鎖、content script 不在 等) は コンソールへ原文を残す。
    console.warn('EvidenceShot: clipboard delegation failed', error?.message);
    return {
      ok: false,
      error: normalizeUserMessage(
        error?.message,
        'errClipboardWriteFailed',
        'Failed to copy to clipboard.'
      ),
    };
  }
}

function createTargetTabActivityGuard(tabId, windowId) {
  let invalidated = false;
  let disposed = false;

  const onActivated = (activeInfo) => {
    if (activeInfo?.windowId === windowId && activeInfo.tabId !== tabId) {
      invalidated = true;
    }
  };
  const onDetached = (detachedTabId, detachInfo) => {
    if (detachedTabId === tabId && detachInfo?.oldWindowId === windowId) {
      invalidated = true;
    }
  };
  const onRemoved = (removedTabId) => {
    if (removedTabId === tabId) {
      invalidated = true;
    }
  };

  chrome.tabs.onActivated.addListener(onActivated);
  chrome.tabs.onDetached.addListener(onDetached);
  chrome.tabs.onRemoved.addListener(onRemoved);

  return {
    get invalidated() {
      return invalidated;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onDetached.removeListener(onDetached);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    },
  };
}

async function ensureTargetTabStillActive(tabId, windowId, activityGuard, capturePageIdentity) {
  let targetTab;
  try {
    targetTab = await chrome.tabs.get(tabId);
  } catch {
    throw createCaptureTabSwitchedError();
  }

  const [activeTab] = await chrome.tabs.query({ active: true, windowId });
  if (
    activityGuard?.invalidated ||
    targetTab?.windowId !== windowId ||
    targetTab?.active !== true ||
    activeTab?.id !== tabId
  ) {
    throw createCaptureTabSwitchedError();
  }
  if (getCapturePageIdentity(targetTab.url) !== capturePageIdentity) {
    throw createCapturePageChangedError();
  }
}

function getCapturePageIdentity(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

function createCapturePageChangedError() {
  return new Error(t(
    'errCapturePageChanged',
    'Capture stopped because the page navigated. Keep the same page open and try again.'
  ));
}

function createCaptureTabSwitchedError() {
  return new Error(
    t(
      'errCaptureTabSwitched',
      'Capture stopped because you switched tabs. Keep the target tab active and try again.'
    )
  );
}

function downloadCapture(downloadUrl, fileName) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url: downloadUrl,
        filename: fileName,
        saveAs: false,
        conflictAction: 'uniquify',
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          reject(
            new Error(
              normalizeUserMessage(
                chrome.runtime.lastError.message,
                'errDownloadStartFailed',
                'Failed to start download.'
              )
            )
          );
          return;
        }

        if (typeof downloadId !== 'number' || Number.isNaN(downloadId)) {
          reject(new Error(t('errDownloadIdMissing', 'Could not obtain a download ID.')));
          return;
        }

        trackDownloadUrl(downloadId, downloadUrl).then(
          () => resolve(downloadId),
          reject
        );
      }
    );
  });
}

function trackDownloadUrl(downloadId, downloadUrl) {
  const completion = new Promise((resolve, reject) => {
    pendingDownloadUrls.set(downloadId, {
      downloadUrl,
      reject,
      resolve,
    });
  });
  refreshPendingDownloadState(downloadId);
  return completion;
}

function refreshPendingDownloadState(downloadId) {
  chrome.downloads.search({ id: downloadId }, (items) => {
    if (chrome.runtime.lastError) {
      return;
    }
    const current = items?.[0]?.state;
    if (current === 'complete' || current === 'interrupted') {
      settlePendingDownload({ id: downloadId, state: { current } });
    }
  });
}

function settlePendingDownload(delta) {
  const pending = pendingDownloadUrls.get(delta.id);
  if (!pending) {
    return;
  }
  pendingDownloadUrls.delete(delta.id);

  let revokePromise;
  try {
    revokePromise = Promise.resolve(composer.revokeDownloadUrl(pending.downloadUrl));
  } catch {
    revokePromise = Promise.resolve();
  }
  revokePromise.catch(() => undefined).finally(() => {
    if (delta.state.current === 'complete') {
      pending.resolve(delta.id);
      return;
    }
    const error = new Error(t(
      'errDownloadInterrupted',
      'The download was interrupted before it completed.'
    ));
    error.downloadUrlRevoked = true;
    pending.reject(error);
  });
}
