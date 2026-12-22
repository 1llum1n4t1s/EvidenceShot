(function initializeEvidenceShotShared() {
  if (globalThis.EvidenceShotShared) {
    return;
  }

  const {
    DEFAULT_SETTINGS,
    SETTINGS_KEY,
    FORMAT_OPTIONS,
    TIMESTAMP_STYLES,
    TIMESTAMP_SIZE_OPTIONS,
    CAPTURE_MODE_OPTIONS,
  } = globalThis.EvidenceShotConstants;

  // saveSettingsChain は popup コンテキスト専用の直列化キュー。
  // service worker (background.js) は importScripts で utils.js を読むが、
  // SW のモジュールスコープは MV3 の Idle 停止で揮発するため、SW からは
  // saveSettings を呼んではいけない (直列化保証が破れて並列 read-modify-write になる)。
  // 設定の永続化は常に popup 側でのみ実施すること。
  let saveSettingsChain = Promise.resolve();

  // 定数由来なので呼び出しごとに再構築する必要なし。初期化時に 1 回だけ生成。
  const VALID_TIMESTAMP_STYLES = new Set(TIMESTAMP_STYLES.map(({ value }) => value));
  const VALID_TIMESTAMP_SIZES = new Set(TIMESTAMP_SIZE_OPTIONS.map(({ value }) => value));
  const VALID_CAPTURE_MODES = new Set(CAPTURE_MODE_OPTIONS.map(({ value }) => value));
  const VALID_FORMATS = new Set(FORMAT_OPTIONS.map(({ value }) => value));

  // 旧スタイル名 → 新スタイル名のマイグレーションマップ。
  // v1.0.14 以前は japanese / audit / document / monochrome / compact / minimal /
  // film / polaroid / pastel / night / diary の 11 + ledger / blueprint だった。
  // ストレージに残った旧名を新スタイルに寄せて、UI で「無効値 → デフォルト」に
  // 落ちる体験を避ける (ユーザーの選択意図を可能な限り保持)。
  const LEGACY_TIMESTAMP_STYLE_MAP = Object.freeze({
    japanese:   'manuscript',
    audit:      'manuscript',
    document:   'manuscript',
    monochrome: 'manuscript',
    compact:    'manuscript',
    minimal:    'manuscript',
    film:       'microfiche',
    polaroid:   'postit',
    pastel:     'kraft',
    night:      'terminal',
    diary:      'typewriter',
    // ledger / blueprint は新リストでも維持
  });

  function resolveTimestampStyle(value, fallback) {
    if (VALID_TIMESTAMP_STYLES.has(value)) return value;
    const migrated = LEGACY_TIMESTAMP_STYLE_MAP[value];
    if (migrated && VALID_TIMESTAMP_STYLES.has(migrated)) return migrated;
    return fallback;
  }

  function cloneDefaultSettings() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  function normalizeSettings(candidate = {}) {
    const base = cloneDefaultSettings();
    const legacyCaptureMode =
      typeof candidate.fullPage === 'boolean'
        ? (candidate.fullPage ? 'fullPage' : 'viewport')
        : null;

    return {
      format: VALID_FORMATS.has(candidate.format) ? candidate.format : base.format,
      timestampEnabled:
        typeof candidate.timestampEnabled === 'boolean'
          ? candidate.timestampEnabled
          : base.timestampEnabled,
      timestampStyle: resolveTimestampStyle(candidate.timestampStyle, base.timestampStyle),
      timestampSize: VALID_TIMESTAMP_SIZES.has(candidate.timestampSize)
        ? candidate.timestampSize
        : base.timestampSize,
      timestampIncludeTimezone:
        typeof candidate.timestampIncludeTimezone === 'boolean'
          ? candidate.timestampIncludeTimezone
          : base.timestampIncludeTimezone,
      footerText:
        typeof candidate.footerText === 'string'
          // 制御文字 (C0/DEL) と zero-width / RTL/LTR 制御 (U+200B-U+200F, U+202A-U+202E)
          // を除去。Canvas fillText は単一行描画だが、双方向制御文字は描画順を乱して
          // 視覚的偽装を許すため落とす。
          ? sanitizeFooterText(candidate.footerText)
          : base.footerText,
      captureMode: VALID_CAPTURE_MODES.has(candidate.captureMode)
        ? candidate.captureMode
        : legacyCaptureMode || base.captureMode,
      fileNamePrefix: sanitizeFileNamePrefix(candidate.fileNamePrefix),
      copyToClipboard:
        typeof candidate.copyToClipboard === 'boolean'
          ? candidate.copyToClipboard
          : base.copyToClipboard,
    };
  }

  function sanitizeFooterText(raw) {
    if (typeof raw !== 'string') {
      return '';
    }
    // C0/DEL + 双方向 / zero-width 制御文字を除去 (U+200B-U+200F, U+202A-U+202E)。
    // Canvas fillText は単一行描画なので改行は元から無視されるが、RLO 等は
    // 描画順序を逆転させ視覚的偽装を許すため落とす。
    return raw
      .replace(/[\x00-\x1f\x7f]/g, '')
      .replace(/[\u200B-\u200F\u202A-\u202E]/g, '')
      .trim()
      .slice(0, 80);
  }

  function sanitizeFileNamePrefix(raw) {
    if (typeof raw !== 'string') {
      return '';
    }
    const stripped = raw
      .replace(/[\x00-\x1f\\\/:*?"<>|]/g, '')
      .trim()
      .slice(0, 60)
      .replace(/[.\s]+$/, '');
    if (/^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\..+)?$/i.test(stripped)) {
      return `_${stripped}`;
    }
    return stripped;
  }

  async function loadSettings() {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    return normalizeSettings(result[SETTINGS_KEY] || {});
  }

  // 引数は全項目を持つ設定 (popup のフォーム全体)。保存済みの値とは混ぜない。
  function saveSettings(settings) {
    saveSettingsChain = saveSettingsChain
      .catch(() => undefined)
      .then(async () => {
        const next = normalizeSettings(settings);
        await chrome.storage.local.set({ [SETTINGS_KEY]: next });
        return next;
      });

    return saveSettingsChain;
  }

  // ⚠ DOM 依存ユーティリティ: requestAnimationFrame は Service Worker コンテキストには
  // 存在しないため、SW から waitAnimationFrame / waitFrames を呼ぶと ReferenceError になる。
  // content script / popup からのみ使用すること。SW では Shared.sleep を使う。
  function waitAnimationFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  async function waitFrames(count) {
    for (let index = 0; index < count; index += 1) {
      await waitAnimationFrame();
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function clampNumber(value, min, max, fallback) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, numeric));
  }

  function sanitizeHost(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return parsed.hostname.replace(/[^a-zA-Z0-9.-]/g, '-').replace(/\.+/g, '.');
    } catch {
      return 'page';
    }
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatTimezoneOffset(date) {
    const offsetMin = -date.getTimezoneOffset();
    const tzSign = offsetMin >= 0 ? '+' : '-';
    const tzAbs = Math.abs(offsetMin);
    return `${tzSign}${pad2(Math.floor(tzAbs / 60))}:${pad2(tzAbs % 60)}`;
  }

  function buildTimestamp(date = new Date()) {
    const timezone = formatTimezoneOffset(date);
    return {
      year: date.getFullYear(),
      month: pad2(date.getMonth() + 1),
      day: pad2(date.getDate()),
      hours: pad2(date.getHours()),
      minutes: pad2(date.getMinutes()),
      seconds: pad2(date.getSeconds()),
      timezone,
    };
  }

  function buildFileName({ url, format, date = new Date(), part = null, prefix = '' } = {}) {
    const stamp = buildTimestamp(date);
    const extension = format;
    const customPrefix = sanitizeFileNamePrefix(prefix);
    const baseName = customPrefix || `screenshot-${sanitizeHost(url)}`;
    const partSuffix =
      part &&
      Number.isInteger(part.count) &&
      part.count > 1 &&
      Number.isInteger(part.index) &&
      part.index >= 0
        ? `-part${part.index + 1}-of${part.count}`
        : '';
    return `${baseName}-${stamp.year}${stamp.month}${stamp.day}-${stamp.hours}${stamp.minutes}${stamp.seconds}${partSuffix}.${extension}`;
  }

  function isCapturableUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return false;
    }

    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  // scripting API が特殊ページ (ストア・chrome:// など) への注入を拒否したときの文言判定。
  function isInjectionDeniedError(error) {
    const message = String(error?.message || '');
    return (
      message.includes('cannot be scripted') ||
      message.includes('Cannot access') ||
      message.includes('Missing host permission')
    );
  }

  // ダウンロード ID は使い回され得るので、開始時刻が撮影の時間内のものだけを同じ保存とみなす。
  function isDownloadFromCapture(item, startedAt, finishedAt) {
    const downloadedAt = Date.parse(item?.startTime);
    return downloadedAt >= startedAt && downloadedAt <= finishedAt;
  }

  function isExtensionObjectUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) {
      return false;
    }

    try {
      return rawUrl.startsWith(`blob:${chrome.runtime.getURL('')}`);
    } catch {
      return false;
    }
  }

  // 文言取得の入口。実体は共通モジュール Localizer.t（利用者が選んだ表示言語 → ブラウザ標準 → fallback）。
  // 既存の呼び出し形 t(key, fallback, substitutions) を保つ薄いラッパで、fallback は英語で渡す。
  // Localizer を読み込んでいない文脈でも壊れないよう、標準の chrome.i18n へ戻す。
  function t(key, fallback = '', substitutions = undefined) {
    try {
      const localizer = globalThis.Localizer;
      const message = localizer
        ? localizer.t(key, substitutions, fallback)
        : chrome.i18n.getMessage(key, substitutions);
      if (message) {
        return message;
      }
    } catch {
      // Ignore i18n API failures and fallback.
    }

    return fallback || key;
  }

  function normalizeUserMessage(rawMessage, fallbackKey, fallbackText) {
    const fallback = t(fallbackKey, fallbackText);
    if (typeof rawMessage !== 'string') {
      return fallback;
    }

    const trimmed = rawMessage.trim();
    if (!trimmed) {
      return fallback;
    }

    // 表示言語（Localizer が差し替えた getUILanguage）と文字種の食い違いを検出し、
    // 食い違うときは現在の言語の既定文言へ置き換える。9 言語で誤作動しないよう、判定は文字種の
    // 「他言語の痕跡」に限る（自前の翻訳文は表示言語の文字で書かれているため通る）。
    //   - ja: 日本語を含まず英字だけのメッセージ（ブラウザ内部の英語エラー等）は置換する。
    //   - ja 以外: かな（日本語固有）を含むメッセージは置換する。漢字は zh では正当な表示文字なので、
    //     zh 以外の言語（en / es / fr / de / pt / ko）でのみ「他言語の痕跡」として扱う。
    const uiLanguage = getUiLanguage();
    const hasKana = /[ぁ-んァ-ヶ]/.test(trimmed);
    const hasHan = /[一-龯]/.test(trimmed);
    const hasLatin = /[A-Za-z]/.test(trimmed);

    if (uiLanguage.startsWith('ja')) {
      if (!hasKana && !hasHan && hasLatin) {
        return fallback;
      }
      return trimmed;
    }

    if (hasKana || (hasHan && !uiLanguage.startsWith('zh'))) {
      return fallback;
    }

    return trimmed;
  }

  function getUiLanguage() {
    try {
      const lang = chrome.i18n.getUILanguage();
      return typeof lang === 'string' ? lang.toLowerCase() : '';
    } catch {
      return '';
    }
  }

  // chrome.runtime.onMessage の async ハンドラで使う共通レスポンサ。
  // background / content の両方で同じロジックが必要だったため shared に集約。
  function respondAsync(promise, sendResponse, fallbackKey = 'errCaptureFailed', fallbackText = 'Capture failed.') {
    Promise.resolve(promise)
      .then((response) => {
        sendResponse(response);
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: normalizeUserMessage(error?.message, fallbackKey, fallbackText),
        });
      });
  }

  globalThis.EvidenceShotShared = {
    cloneDefaultSettings,
    normalizeSettings,
    loadSettings,
    saveSettings,
    waitFrames,
    sleep,
    clampNumber,
    formatTimezoneOffset,
    buildTimestamp,
    buildFileName,
    isCapturableUrl,
    isDownloadFromCapture,
    isExtensionObjectUrl,
    isInjectionDeniedError,
    t,
    normalizeUserMessage,
    respondAsync,
  };
})();
