(function initializePopup() {
  // <html lang> を同期で合わせる（Kagayoi サポートフッターが module の遅延実行で lang を読むため、
  // この classic script の読み込み時点で確定させる）。
  Localizer.applyDocumentLang();

  const {
    TIMESTAMP_STYLES,
    TIMESTAMP_SIZE_OPTIONS,
    CAPTURE_MODE_OPTIONS,
    FORMAT_OPTIONS,
    MESSAGE_TYPES,
    CLIPBOARD_STATUS,
  } = globalThis.EvidenceShotConstants;
  const Shared = globalThis.EvidenceShotShared;
  const StampRenderer = globalThis.EvidenceShotStampRenderer;
  const t = Shared.t;
  const normalizeUserMessage = Shared.normalizeUserMessage;

  const POLL_INTERVAL_MS = 500;
  // 開始直後のダブルクリックが中止にならないようにする。
  const CANCEL_GUARD_MS = 700;
  const SAVE_DELAY_MS = 300;

  const byId = (id) => document.getElementById(id);
  const elements = {
    format: byId('format'),
    fileNamePrefix: byId('file-name-prefix'),
    copyToClipboard: byId('copy-to-clipboard'),
    timestampEnabled: byId('timestamp-enabled'),
    timestampStyle: byId('timestamp-style'),
    timestampSize: byId('timestamp-size'),
    footerText: byId('footer-text'),
    captureMode: byId('capture-mode'),
    captureNow: byId('capture-now'),
    captureSummary: byId('capture-summary'),
    captureBlocked: byId('capture-blocked'),
    statusText: byId('status-text'),
    statusAlert: byId('status-alert'),
    progressDetail: byId('progress-detail'),
    saveError: byId('save-error'),
    showFolder: byId('show-folder'),
    captureViewport: byId('capture-viewport'),
    reloadSettings: byId('reload-settings'),
    lastCapture: byId('last-capture'),
    lastCaptureText: byId('last-capture-text'),
    lastCaptureReason: byId('last-capture-reason'),
    lastShowFolder: byId('last-show-folder'),
    shortcutNote: byId('shortcut-note'),
    shortcutSetup: byId('shortcut-setup'),
    timestampIncludeTimezone: byId('timestamp-include-timezone'),
    timestampSampleCanvas: byId('timestamp-sample-canvas'),
    footerSampleCanvas: byId('footer-sample-canvas'),
    evidenceNote: byId('evidence-note'),
    fileNameExample: byId('file-name-example'),
    fileNameAdjusted: byId('file-name-adjusted'),
    decorationsHint: byId('decorations-hint'),
    samplesToggle: byId('samples-toggle'),
    styleSamples: byId('style-samples'),
    footerWarning: byId('footer-warning'),
    uiLanguage: byId('uiLanguage'),
  };

  let settings = Shared.cloneDefaultSettings();
  // 読み込めていない間は、画面の既定値で利用者の設定を上書き保存しない。
  let settingsReady = false;
  let settingsLoading = true;
  let activeTab = null;
  let blockedReason = '';
  // 進行中の撮影。own はこの popup が開始したもの。
  let capture = null;
  // 撮影が終わる直前の「中止」が次の撮影を始めないよう、終了後しばらくは開始を受け付けない。
  let startBlockedUntil = 0;
  let typingTimer = null;

  bootstrap().catch((error) => {
    showError(normalizeUserMessage(error?.message, 'popupStatusInitFailed', 'Initialization failed.'));
  });

  async function bootstrap() {
    // 保存済みの表示言語の読み込みと getMessage の差し替えを待ってから、静的文言と動的な選択肢を作る。
    await Localizer.ready;
    await Localizer.ensureFresh();
    // 初回の同期呼び出し時点では localStorage の控えが storage とずれていることがある
    // （別ページでの言語変更、初回起動など）。storage との同期後にもう一度 <html lang> を合わせ、
    // 言語別の書体（popup.css の :lang()）が確実に効くようにする。
    Localizer.applyDocumentLang();
    Localizer.localizeDocument();
    Localizer.mountLanguageSelect(elements.uiLanguage);
    populateSelectOptions(elements.format, FORMAT_OPTIONS);
    populateStyleOptions(elements.timestampStyle);
    populateSelectOptions(elements.timestampSize, TIMESTAMP_SIZE_OPTIONS);
    populateSelectOptions(elements.captureMode, CAPTURE_MODE_OPTIONS);
    bindEvents();
    render();
    updateCaptureButton();

    // 初回 renderPreview() がフォントロード前に走るとサンプル canvas が OS フォントで
    // 描画されてしまうので、fonts.ready 後に 1 回だけ再描画して実撮影と見た目を揃える。
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        renderPreview();
        renderStyleSamples();
      }).catch(() => {});
    }

    await Promise.all([
      loadSettingsIntoForm(),
      inspectActiveTab(),
      restoreCaptureState(),
      renderShortcutInfo(),
    ]);
  }

  function bindEvents() {
    [
      elements.format,
      elements.copyToClipboard,
      elements.timestampEnabled,
      elements.timestampIncludeTimezone,
      elements.timestampStyle,
      elements.timestampSize,
      elements.captureMode,
    ].forEach((control) => {
      control.addEventListener('change', () => {
        updateDerivedUi();
        persistPopupSettings();
      });
    });

    // 入力直後に popup が閉じても失われないように、入力中も少し遅らせて保存する。
    // ファイル名は完成例にしか影響しないので、画像のプレビューは描き直さない。
    [
      [elements.fileNamePrefix, renderFileNameExample],
      [elements.footerText, updateDerivedUi],
    ].forEach(([input, renderTyped]) => {
      input.addEventListener('input', () => {
        renderTyped();
        clearTimeout(typingTimer);
        typingTimer = setTimeout(flushTypedSettings, SAVE_DELAY_MS);
      });
      input.addEventListener('change', () => {
        clearTimeout(typingTimer);
        typingTimer = null;
        persistPopupSettings();
      });
    });
    window.addEventListener('pagehide', () => {
      if (typingTimer !== null) {
        flushTypedSettings();
      }
    });

    elements.captureNow.addEventListener('click', () => {
      if (capture) {
        requestCancel();
        return;
      }
      startCapture();
    });
    elements.captureViewport.addEventListener('click', () => {
      startCapture({ captureMode: 'viewport' });
    });
    elements.reloadSettings.addEventListener('click', loadSettingsIntoForm);
    elements.samplesToggle.addEventListener('click', () => {
      const open = elements.styleSamples.hidden;
      elements.styleSamples.hidden = !open;
      elements.samplesToggle.setAttribute('aria-expanded', String(open));
      renderStyleSamples();
    });
    elements.shortcutSetup.addEventListener('click', onOpenShortcutSettings);
  }

  // 入力中の保存では再 render しない (末尾の空白とカーソル位置を保つ)。
  function flushTypedSettings() {
    clearTimeout(typingTimer);
    typingTimer = null;
    persistPopupSettings({ renderAfterSave: false });
  }

  // 押したボタンを隠すとフォーカスが失われるので、先に主ボタンへ移す。
  function hideButton(button) {
    if (document.activeElement === button) {
      elements.captureNow.focus();
    }
    button.hidden = true;
  }

  async function loadSettingsIntoForm() {
    settingsLoading = true;
    hideButton(elements.reloadSettings);
    updateCaptureButton();
    try {
      settings = await Shared.loadSettings();
      settingsReady = true;
      elements.saveError.textContent = '';
      clearError();
      render();
    } catch (error) {
      console.warn('EvidenceShot: failed to load settings', error?.message);
      showError(t('popupSettingsLoadFailed', 'Could not load your settings. Default values are shown.'));
      elements.reloadSettings.hidden = false;
    }
    settingsLoading = false;
    updateCaptureButton();
  }

  // 撮影できないページは、押す前に理由を示す。
  async function inspectActiveTab() {
    [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    renderFileNameExample();
    renderPreview();
    // popup をタブで開いた場合 (ストア画像の生成など) は、撮影対象が別にあるので判定しない。
    if (await chrome.tabs.getCurrent?.()) {
      return;
    }

    let denied = !Shared.isCapturableUrl(activeTab?.url);
    if (!denied) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          func: () => true,
          injectImmediately: true,
        });
      } catch (error) {
        denied = Shared.isInjectionDeniedError(error);
      }
    }
    if (!denied) {
      return;
    }
    blockedReason = t('errPageNotCapturable', 'This page cannot be captured. Please try on an http/https page.');
    elements.captureBlocked.textContent = blockedReason;
    elements.captureBlocked.hidden = false;
    updateCaptureButton();
  }

  // Firefox 137+ は commands API で対象拡張機能の設定を直接開ける。
  // Chromium は同 API を持たないため、公式のショートカット設定 URL を新規タブで開く。
  async function onOpenShortcutSettings() {
    try {
      if (typeof chrome.commands?.openShortcutSettings === 'function') {
        await chrome.commands.openShortcutSettings();
      } else {
        await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
      }
      window.close();
    } catch (error) {
      showError(
        normalizeUserMessage(error?.message, 'errOpenShortcutSettingsFailed', 'Could not open the shortcut settings page.')
      );
    }
  }

  function render() {
    elements.format.value = settings.format;
    elements.fileNamePrefix.value = settings.fileNamePrefix;
    elements.copyToClipboard.checked = settings.copyToClipboard;
    elements.timestampEnabled.checked = settings.timestampEnabled;
    elements.timestampIncludeTimezone.checked = settings.timestampIncludeTimezone;
    elements.timestampStyle.value = settings.timestampStyle;
    elements.timestampSize.value = settings.timestampSize;
    elements.footerText.value = settings.footerText;
    elements.captureMode.value = settings.captureMode;
    updateDerivedUi();
  }

  function updateDerivedUi() {
    updateLinkedControlAvailability();
    renderSummary();
    renderEvidenceNote();
    renderFileNameExample();
    renderPreview();
    updateStyleSampleState();
  }

  function renderSummary() {
    elements.captureSummary.textContent = [
      elements.format.value.toUpperCase(),
      elements.timestampEnabled.checked
        ? t('popupSummaryDateOn', 'Timestamp on')
        : t('popupSummaryDateOff', 'No timestamp'),
      elements.copyToClipboard.checked
        ? t('popupSummaryCopyOn', 'Copy on')
        : t('popupSummaryCopyOff', 'No copy'),
    ].join(' · ');
  }

  function renderEvidenceNote() {
    elements.evidenceNote.textContent = elements.format.value === 'png'
      ? t('popupEvidenceNotePng', 'PNG embeds the page URL (without query or hash), title, time, extension version and an image hash to detect tampering. This is not a digital signature.')
      : t('popupEvidenceNoteOther', 'JPG and WEBP carry no tamper-detection data. Choose PNG if you need it.');
  }

  function renderFileNameExample() {
    const raw = elements.fileNamePrefix.value;
    const name = Shared.buildFileName({
      url: activeTab?.url || 'https://example.com/',
      format: elements.format.value || settings.format,
      prefix: raw,
    });
    elements.fileNameExample.textContent = t('popupFileNameExample', `Example: ${name}`, [name]);
    elements.fileNameAdjusted.hidden =
      Shared.normalizeSettings({ fileNamePrefix: raw }).fileNamePrefix === raw.trim();
  }

  // 仮想実画像の幅。撮影画像の幅 (表示幅 × 倍率) に合わせて、左下の縮小・省略を再現する。
  function getPreviewWidth() {
    const width = Math.round((activeTab?.width || 0) * (window.devicePixelRatio || 1));
    return width > 0 ? width : 1600;
  }

  // 撮影オプションが画像にどう焼き込まれるかの「表示イメージ」をプレビュー描画する。
  // 実際の撮影と同じ stamp-renderer を再利用するため、見た目の差異が最小化される。
  // 入力中の値も反映するため、settings ではなくフォーム要素の現在値を使う点に注意。
  function renderPreview() {
    if (!StampRenderer) {
      return;
    }
    // 保存・撮影と同じ正規化 (制御文字の除去と 80 文字の上限) を通して描く。
    const form = Shared.normalizeSettings(collectSettingsFromForm());
    const footerText = form.footerText;
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = getPreviewWidth();
    // 4:1 の切り出しが最も広いとき (画像の全幅) でも、上端がはみ出さない高さにする。
    fullCanvas.height = Math.max(900, Math.ceil(fullCanvas.width / 4));
    const fullContext = fullCanvas.getContext('2d');
    if (!fullContext) {
      return;
    }

    // 日時と左下は別々の canvas に切り出すため、背景から描き直して 1 つずつ描く。
    drawDummyBackground(fullContext, fullCanvas.width, fullCanvas.height);
    const dateResult = StampRenderer.drawStamps(fullContext, fullCanvas, form, { parts: ['timestamp'] });
    const dateBox = dateResult?.timestampBox;
    const dateMargin = dateBox ? fullCanvas.width - dateBox.left - dateBox.width : 0;
    const dateCrop = Math.min(fullCanvas.width, Math.max(720, Math.ceil((dateBox?.width || 0) + dateMargin * 2)));
    drawCropFrom(elements.timestampSampleCanvas, fullCanvas, fullCanvas.width - dateCrop, dateCrop);
    if (!form.timestampEnabled) {
      drawPlaceholderLabel(elements.timestampSampleCanvas, t('popupPreviewTimestampOff', '(Timestamp OFF)'));
    }
    setCanvasName(
      elements.timestampSampleCanvas,
      t('popupAriaTimestampSample', 'Timestamp design sample'),
      form.timestampEnabled
        ? elements.timestampStyle.selectedOptions[0]?.textContent
        : t('popupPreviewTimestampOff', '(Timestamp OFF)')
    );

    let footerFit = null;
    elements.footerSampleCanvas.hidden = !footerText;
    if (footerText) {
      drawDummyBackground(fullContext, fullCanvas.width, fullCanvas.height);
      const footerResult = StampRenderer.drawStamps(fullContext, fullCanvas, form, { parts: ['footer'] });
      footerFit = footerResult?.footerFit ?? null;
      const box = footerResult?.footerBox;
      const footerCrop = Math.min(
        fullCanvas.width,
        Math.max(720, box ? Math.ceil(box.left * 2 + box.width) : 0)
      );
      drawCropFrom(elements.footerSampleCanvas, fullCanvas, 0, footerCrop);
      setCanvasName(
        elements.footerSampleCanvas,
        t('popupAriaFooterSample', 'Bottom-left fixed text sample'),
        footerResult?.footerText
      );
    }
    renderFooterWarning(footerText, footerFit, form.captureMode);
  }

  function setCanvasName(canvas, label, detail) {
    canvas.setAttribute('aria-label', detail ? `${label}: ${detail}` : label);
  }

  function renderFooterWarning(footerText, footerFit, captureMode) {
    const warnings = {
      shrunk: ['popupFooterShrunk', 'The bottom-left text is long, so it is drawn smaller.'],
      truncated: ['popupFooterTruncated', 'The bottom-left text is too long and its end is replaced with "…".'],
      omitted: ['popupFooterOmitted', 'There is no room beside the timestamp, so the bottom-left text is not drawn.'],
    };
    const messages = [];
    if (warnings[footerFit]) {
      messages.push(t(...warnings[footerFit]));
    }
    if (footerText && captureMode === 'mainColumn') {
      messages.push(t('popupFooterMainColumnNote', '"Main content only" makes a narrower image, so the text may be cut further.'));
    }
    const text = messages.join(' ');
    // 同じ文言を入れ直すと読み上げが繰り返される。
    if (elements.footerWarning.textContent !== text) {
      elements.footerWarning.textContent = text;
    }
  }

  // 仮想実画像の背景を描く。クロップに切り出された後に「実際の本文の上にスタンプが乗っている」
  // 雰囲気が伝わる程度の薄いグラデ + 横線パターンに留め、合成画像と誤認させない。
  function drawDummyBackground(context, width, height) {
    const gradient = context.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, '#fafbfd');
    gradient.addColorStop(1, '#dde3eb');
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);

    // 本文を模した横線。スタンプが置かれる下端付近にも線が乗る前提で全面に描く。
    context.fillStyle = '#cdd5df';
    const lineHeight = 14;
    const lineGap = 30;
    const startY = 60;
    for (let y = startY; y < height - 30; y += lineHeight + lineGap) {
      const widthRatio = ((y / (lineHeight + lineGap)) | 0) % 4 === 3 ? 0.6 : 0.9;
      context.fillRect(80, y, Math.round(width * widthRatio) - 80, lineHeight);
    }
  }

  // 仮想実画像の下端を、横 4 : 縦 1 で表示用 canvas へ等倍で転送する。
  // 表示 canvas の内部解像度を切り出しサイズと一致させ、CSS 側の width:100% で popup 幅に合わせる。
  function drawCropFrom(targetCanvas, sourceCanvas, sx, width) {
    const height = Math.round(width / 4);
    targetCanvas.width = width;
    targetCanvas.height = height;
    targetCanvas.getContext('2d')?.drawImage(
      sourceCanvas,
      sx, sourceCanvas.height - height, width, height,
      0, 0, width, height
    );
  }

  // タイムスタンプ OFF のときに、canvas の中央に薄く案内文を載せる。
  function drawPlaceholderLabel(canvas, text) {
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    context.save();
    context.fillStyle = 'rgba(15, 23, 42, 0.7)';
    context.font = '700 32px "UDEVGothicJPDOC", "Yu Gothic UI", sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, canvas.width / 2, canvas.height / 2);
    context.restore();
  }

  // 15 種の見本を並べて選べるようにする。絵はフォームの値に依存しないので、
  // 開いた時とフォントの読み込み後だけ描く。
  function renderStyleSamples() {
    if (elements.styleSamples.hidden || !StampRenderer) {
      return;
    }
    if (!elements.styleSamples.childElementCount) {
      TIMESTAMP_STYLES.forEach(({ value, label, labelKey }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'style-sample';
        button.dataset.style = value;
        const canvas = document.createElement('canvas');
        canvas.width = 440;
        canvas.height = 100;
        canvas.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.textContent = t(labelKey, label);
        button.append(canvas, name);
        button.addEventListener('click', () => {
          if (elements.timestampStyle.disabled) {
            return;
          }
          elements.timestampStyle.value = value;
          updateDerivedUi();
          persistPopupSettings();
        });
        elements.styleSamples.append(button);
      });
    }

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = 1600;
    fullCanvas.height = 900;
    const context = fullCanvas.getContext('2d');
    if (!context) {
      return;
    }
    for (const button of elements.styleSamples.children) {
      drawDummyBackground(context, fullCanvas.width, fullCanvas.height);
      StampRenderer.drawStamps(context, fullCanvas, {
        timestampEnabled: true,
        timestampStyle: button.dataset.style,
        timestampSize: 'md',
        timestampIncludeTimezone: false,
      }, { parts: ['timestamp'] });
      button.firstElementChild.getContext('2d')?.drawImage(fullCanvas, 1160, 800, 440, 100, 0, 0, 440, 100);
    }
    updateStyleSampleState();
  }

  function updateStyleSampleState() {
    for (const button of elements.styleSamples.children) {
      button.setAttribute('aria-pressed', String(button.dataset.style === elements.timestampStyle.value));
      button.setAttribute('aria-disabled', String(elements.timestampStyle.disabled));
    }
  }

  function canRequestCancel() {
    return Boolean(
      capture?.captureId &&
      capture.cancellable &&
      !capture.cancelRequested &&
      Date.now() - capture.startedAt >= CANCEL_GUARD_MS
    );
  }

  // フォーカスを保つため、disabled ではなく aria-disabled で押せない状態を示す。
  function updateCaptureButton() {
    const button = elements.captureNow;
    let label = t('popupCaptureNowButton', 'Capture This Tab');
    let disabled = Boolean(blockedReason) || settingsLoading || Date.now() < startBlockedUntil;
    if (capture) {
      label = capture.cancelRequested
        ? t('popupStageCancelling', 'Cancelling…')
        : t('popupCancelButton', 'Cancel');
      disabled = !canRequestCancel();
    }
    button.textContent = label;
    button.dataset.mode = capture ? 'cancel' : 'capture';
    button.setAttribute('aria-disabled', String(disabled));
    // 言語の変更は popup を再読み込みし、撮影後のコピーが失われるため、撮影中は選べないようにする。
    elements.uiLanguage.disabled = Boolean(capture);
  }

  function createCaptureSession(own, captureId = null) {
    const session = {
      own,
      captureId,
      tabId: null,
      startedAt: Date.now(),
      cancellable: true,
      cancelRequested: false,
      copyWarning: false,
      settled: false,
    };
    setTimeout(updateCaptureButton, CANCEL_GUARD_MS);
    return session;
  }

  function endCapture() {
    capture = null;
    startBlockedUntil = Date.now() + CANCEL_GUARD_MS;
    setTimeout(updateCaptureButton, CANCEL_GUARD_MS);
    elements.progressDetail.hidden = true;
    updateCaptureButton();
  }

  async function startCapture(overrides = {}) {
    if (capture || blockedReason || settingsLoading || Date.now() < startBlockedUntil) {
      return;
    }
    const session = createCaptureSession(true);
    capture = session;
    clearError();
    elements.lastCapture.hidden = true;
    elements.showFolder.hidden = true;
    hideButton(elements.captureViewport);
    setStatus(t('popupStatusCapturing', 'Starting capture...'));
    updateCaptureButton();

    try {
      clearTimeout(typingTimer);
      typingTimer = null;
      // 保存できなくても、撮影には画面の設定をそのまま使う。
      await persistPopupSettings();
      const captureSettings = { ...collectSettingsFromForm(), ...overrides };

      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });

      if (!tab?.id) {
        // DevTools ウィンドウや新規ウィンドウで active タブが取れないケース。
        // background に undefined を丸投げすると診断情報が乏しくなるので、
        // popup の文脈でエラーを出す。
        showError(t('errTargetTabNotFound', 'Could not find the target tab.'));
        return;
      }

      session.tabId = tab.id;
      session.copyWarning = captureSettings.copyToClipboard;
      const request = chrome.runtime.sendMessage({
        type: MESSAGE_TYPES.CAPTURE_FROM_POPUP,
        tabId: tab.id,
        settings: captureSettings,
      });
      pollCaptureState(session);
      let result;
      try {
        result = await request;
      } finally {
        session.settled = true;
        session.cancellable = false;
        elements.progressDetail.hidden = true;
        updateCaptureButton();
      }

      // クリップボード書込は popup 自身で行う。offscreen / content script では
      // document.hasFocus() が常に false で navigator.clipboard.write が
      // 「Document is not focused.」で必ず失敗するため、user activation を保持する
      // popup context へ書込を一本化している。
      if (result?.clipboardObjectUrl) {
        const clipboardObjectUrl = result.clipboardObjectUrl;
        try {
          const writeResult = await writeClipboardFromUrl(clipboardObjectUrl);
          result.clipboardStatus = writeResult.ok ? CLIPBOARD_STATUS.COPIED : CLIPBOARD_STATUS.FAILED;
          result.clipboardError = writeResult.error || null;
        } catch (error) {
          result.clipboardStatus = CLIPBOARD_STATUS.FAILED;
          result.clipboardError = normalizeUserMessage(
            error?.message,
            'errClipboardWriteFailed',
            'Failed to copy to clipboard.'
          );
        } finally {
          // 成否に関わらず blob URL は不要。offscreen 側の 60 秒タイマーは保険にする。
          result.clipboardObjectUrl = null;
          await revokeOffscreenObjectUrl(clipboardObjectUrl);
        }
        await updateCaptureHistoryClipboardResult(result);
      }

      showResult(result);
    } catch (error) {
      showError(normalizeUserMessage(error?.message, 'popupStatusCaptureFailed', 'Capture failed.'));
    } finally {
      session.settled = true;
      endCapture();
    }
  }

  async function fetchCaptureState() {
    const response = await chrome.runtime
      .sendMessage({ type: MESSAGE_TYPES.GET_CAPTURE_STATE_FROM_POPUP })
      .catch(() => undefined);
    return response?.ok ? response : null;
  }

  // 開き直した場合は、撮影中なら進行表示に戻り、そうでなければ前回の結果を示す。
  async function restoreCaptureState() {
    const state = await fetchCaptureState();
    if (!state || capture) {
      return;
    }
    if (!state.active) {
      // 残っている失敗バッジは、ここで内容を示すので消す。
      chrome.action?.setBadgeText?.({ text: '' })?.catch?.(() => undefined);
      renderLastCapture(state.latest);
      return;
    }
    const session = createCaptureSession(false, state.active.captureId);
    capture = session;
    renderProgress(session, state.active);
    pollCaptureState(session);
  }

  async function pollCaptureState(session) {
    while (capture === session && !session.settled) {
      await Shared.sleep(POLL_INTERVAL_MS);
      const state = await fetchCaptureState();
      // 撮影の応答後に届いた状態は捨てる。
      if (capture !== session || session.settled) {
        return;
      }
      if (!state) {
        continue;
      }
      const { active, latest } = state;
      // 開き直した画面は、見ていた撮影が別の撮影へ替わったら終了とみなす。
      const watched = active && (session.own || active.captureId === session.captureId);
      if (watched && (session.tabId === null || active.tabId === session.tabId)) {
        session.captureId = active.captureId;
        renderProgress(session, active);
      } else if (!session.own) {
        session.settled = true;
        endCapture();
        if (latest?.historyId === session.captureId) {
          showResult(latest);
        } else {
          showError(t('popupResultUnknown', 'Could not confirm the result of the capture.'));
        }
      }
    }
  }

  function renderProgress(session, active) {
    session.cancellable = active.cancellable;
    session.cancelRequested ||= active.cancelRequested;
    const stages = {
      preparing: ['popupStagePreparing', 'Preparing the capture'],
      capturing: ['popupStageCapturing', 'Capturing'],
      saving: ['popupStageSaving', 'Saving'],
      restoring: ['popupStageRestoring', 'Restoring the page'],
    };
    let stage = t(...(stages[active.phase] || stages.preparing));
    if (session.cancelRequested) {
      stage = t('popupStageCancelling', 'Cancelling…');
    }
    if (active.partCount > 1) {
      const values = [String(active.partIndex + 1), String(active.partCount)];
      stage = `${stage} · ${t('popupProgressFiles', `File ${values[0]} of ${values[1]}`, values)}`;
    }
    // live region は段階とファイルが変わったときだけ更新する。画面数は読み上げない。
    setStatus(stage);

    const detail = [];
    if (active.totalSlices > 0) {
      const values = [String(active.completedSlices), String(active.totalSlices)];
      detail.push(t('popupProgressScreens', `Screens ${values[0]} of ${values[1]}`, values));
    }
    detail.push(t('popupProgressKeepTab', 'Keep this tab in view and do not close it.'));
    // 分割撮影はコピーしないので、閉じても失うコピーがない。
    if (session.copyWarning && !(active.partCount > 1)) {
      detail.push(t('popupProgressKeepOpenForCopy', 'Closing this popup cancels the clipboard copy.'));
    }
    elements.progressDetail.textContent = detail.join(' ');
    elements.progressDetail.hidden = false;
    updateCaptureButton();
  }

  async function requestCancel() {
    if (!canRequestCancel()) {
      return;
    }
    const session = capture;
    session.cancelRequested = true;
    setStatus(t('popupStageCancelling', 'Cancelling…'));
    updateCaptureButton();
    const response = await chrome.runtime
      .sendMessage({ type: MESSAGE_TYPES.CANCEL_CAPTURE_FROM_POPUP, captureId: session.captureId })
      .catch(() => undefined);
    if (!response?.accepted) {
      session.cancelRequested = false;
      updateCaptureButton();
    }
  }

  function showResult(result) {
    const outcome = result?.outcome || (result?.ok ? 'saved' : 'failed');
    const reason = normalizeUserMessage(result?.error, 'popupStatusCaptureFailed', 'Capture failed.');
    if (outcome === 'saved') {
      const status = buildSuccessStatus(result);
      setStatus(status.message, status.tone);
    } else if (outcome === 'partial') {
      const values = [String(result.plannedPartCount), String(result.partCount), reason];
      showError(t('popupStatusPartial', `Stopped after saving ${values[1]} of ${values[0]} files: ${reason}`, values));
    } else if (outcome === 'cancelled') {
      setStatus(t('popupStatusCancelled', 'Capture was cancelled.'));
    } else {
      showError(reason);
    }

    const downloadId = result?.downloadIds?.[0] ?? result?.downloadId;
    if (Number.isInteger(downloadId)) {
      elements.showFolder.hidden = false;
      elements.showFolder.onclick = () => showInFolder(downloadId);
    }
    elements.captureViewport.hidden = result?.ok || result?.error !== t(
      'errCaptureScrollStalled',
      'Capture stopped because the page could not scroll to the planned capture position.'
    );
  }

  async function renderLastCapture(latest) {
    if (!latest) {
      return;
    }
    const outcome = latest.outcome || (latest.ok ? 'saved' : 'failed');
    let label = t('popupLastFailed', 'Failed');
    let reason = latest.error;
    if (outcome === 'saved') {
      reason = '';
      label = t('popupLastSaved', 'Saved');
      const status = latest.clipboardStatus;
      if (status === CLIPBOARD_STATUS.COPIED || status === CLIPBOARD_STATUS.COPIED_HTML_FALLBACK) {
        label = t('popupLastSavedCopied', 'Saved and copied');
      } else if (status === CLIPBOARD_STATUS.FAILED) {
        label = t('popupLastCopyFailed', 'Saved, but not copied');
        reason = latest.clipboardError;
      } else if (status === CLIPBOARD_STATUS.PENDING || status === CLIPBOARD_STATUS.PENDING_IN_CONTENT) {
        label = t('popupLastCopyPending', 'Saved; the copy did not finish');
      }
    } else if (outcome === 'partial') {
      const values = [String(latest.plannedPartCount), String(latest.partCount)];
      label = t('popupLastPartial', `Saved ${values[1]} of ${values[0]} files`, values);
    } else if (outcome === 'cancelled') {
      reason = '';
      label = t('popupLastCancelled', 'Cancelled');
    }

    const at = new Date(latest.at).toLocaleString(document.documentElement.lang || undefined);
    elements.lastCaptureText.textContent = `${at} · ${label}`;
    elements.lastCaptureReason.hidden = !reason;
    if (reason) {
      elements.lastCaptureReason.textContent =
        normalizeUserMessage(reason, 'popupStatusCaptureFailed', 'Capture failed.');
    }
    elements.lastCapture.hidden = false;

    const downloadId = latest.downloadIds?.[0] ?? latest.downloadId;
    if (!Number.isInteger(downloadId) || !latest.finishedAt) {
      return;
    }
    const [item] = await chrome.downloads.search({ id: downloadId }).catch(() => []);
    if (Shared.isDownloadFromCapture(item, latest.at, latest.finishedAt)) {
      elements.lastShowFolder.hidden = false;
      elements.lastShowFolder.onclick = () => showInFolder(downloadId);
    }
  }

  async function showInFolder(downloadId) {
    try {
      const [item] = await chrome.downloads.search({ id: downloadId });
      // Chrome の show は値を返さず、Firefox は失敗を false で返す。
      if (item && item.exists !== false && (await chrome.downloads.show(downloadId)) !== false) {
        return;
      }
    } catch (error) {
      console.warn('EvidenceShot: failed to show the download', error?.message);
    }
    showError(t('popupFileNotFound', 'The file could not be found.'));
  }

  function collectSettingsFromForm() {
    return {
      format: elements.format.value,
      fileNamePrefix: elements.fileNamePrefix.value,
      copyToClipboard: elements.copyToClipboard.checked,
      timestampEnabled: elements.timestampEnabled.checked,
      timestampIncludeTimezone: elements.timestampIncludeTimezone.checked,
      timestampStyle: elements.timestampStyle.value,
      timestampSize: elements.timestampSize.value,
      footerText: elements.footerText.value,
      captureMode: elements.captureMode.value,
    };
  }

  async function persistPopupSettings({ renderAfterSave = true } = {}) {
    if (!settingsReady) {
      // 読み込みに失敗した間の変更は保存されないことを示す。
      if (!settingsLoading) {
        elements.saveError.textContent = t(
          'popupSettingsSaveFailed',
          'Could not save your settings. This capture uses what is shown on screen.'
        );
      }
      return;
    }
    const submittedSettings = collectSettingsFromForm();
    try {
      settings = await Shared.saveSettings(submittedSettings);
    } catch (error) {
      console.warn('EvidenceShot: failed to save settings', error?.message);
      elements.saveError.textContent = t(
        'popupSettingsSaveFailed',
        'Could not save your settings. This capture uses what is shown on screen.'
      );
      return;
    }
    elements.saveError.textContent = '';
    if (renderAfterSave) {
      const currentFormSettings = collectSettingsFromForm();
      // 保存待ち中の入力は、先に保存した設定で上書きしない。
      const formUnchanged = Object.keys(submittedSettings).every(
        (key) => currentFormSettings[key] === submittedSettings[key]
      );
      // 正規化で値が変わった場合だけ、フォームへ書き戻して描き直す。
      const normalized = Object.keys(submittedSettings).some(
        (key) => settings[key] !== submittedSettings[key]
      );
      if (formUnchanged && normalized) {
        render();
      }
    }
  }

  function updateLinkedControlAvailability() {
    const hasFooterText = Shared.normalizeSettings({ footerText: elements.footerText.value }).footerText.length > 0;
    const enableDecorations = elements.timestampEnabled.checked || hasFooterText;
    elements.timestampStyle.disabled = !enableDecorations;
    elements.timestampSize.disabled = !enableDecorations;
    elements.decorationsHint.hidden = enableDecorations;
    // 「タイムゾーンを含める」は日付描画自体が ON のときだけ意味がある (フッター単独使用には無関係)。
    elements.timestampIncludeTimezone.disabled = !elements.timestampEnabled.checked;
  }

  async function writeClipboardFromUrl(url) {
    if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') {
      return { ok: false, error: t('errClipboardUnsupported', 'Clipboard copy is not supported in this environment.') };
    }
    if (!Shared.isExtensionObjectUrl(url)) {
      return { ok: false, error: t('errClipboardWriteFailed', 'Failed to copy to clipboard.') };
    }
    try {
      const response = await fetch(url);
      if (!response.ok) {
        return { ok: false, error: t('errClipboardWriteFailed', 'Failed to copy to clipboard.') };
      }
      const blob = await response.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return { ok: true };
    } catch (error) {
      // DOMException 等の英語メッセージは normalizeUserMessage で fallback に丸められるため原文を console に残す。
      console.error('EvidenceShot: clipboard write failed in popup', error?.name, error?.message);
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

  async function revokeOffscreenObjectUrl(url) {
    if (typeof url !== 'string' || !url) {
      return;
    }
    await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.REVOKE_OBJECT_URL_FROM_POPUP,
      downloadUrl: url,
    }).catch(() => undefined);
  }

  async function updateCaptureHistoryClipboardResult(result) {
    if (typeof result?.historyId !== 'string' || !result?.clipboardStatus) {
      return;
    }
    await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.UPDATE_CAPTURE_HISTORY_FROM_POPUP,
      payload: {
        historyId: result.historyId,
        clipboardStatus: result.clipboardStatus,
        clipboardError: result.clipboardError || null,
      },
    }).catch((error) => {
      console.warn('EvidenceShot: capture history clipboard update failed', error?.message);
    });
  }

  function buildSuccessStatus(result) {
    const fileName = result.fileName;
    const status = result.clipboardStatus;
    let message = t('popupStatusSaved', `Saved: ${fileName}`, [fileName]);
    let tone = 'success';

    if (result.partCount > 1) {
      const values = [String(result.partCount), fileName];
      message = t('popupStatusSavedParts', `Saved as ${values[0]} files: ${fileName}`, values);
      if (status === CLIPBOARD_STATUS.SKIPPED_MULTIPART) {
        message = `${message} ${t('popupStatusCopySkippedParts', 'Clipboard copy was skipped for split images.')}`;
        tone = 'warning';
      }
    } else if (status === CLIPBOARD_STATUS.COPIED || status === CLIPBOARD_STATUS.COPIED_HTML_FALLBACK) {
      message = t('popupStatusSavedAndCopied', `Saved and copied to clipboard: ${fileName}`, [fileName]);
    } else if (status === CLIPBOARD_STATUS.FAILED) {
      message = t('popupStatusSavedCopyFailed', `Saved, but clipboard copy failed: ${fileName}`, [fileName]);
      tone = 'warning';
    }

    if (result.footerFit === 'truncated') {
      message = `${message} ${t('popupResultFooterTruncated', 'The bottom-left text was cut short.')}`;
      tone = 'warning';
    } else if (result.footerFit === 'omitted') {
      message = `${message} ${t('popupResultFooterOmitted', 'The bottom-left text was not drawn because there was no room.')}`;
      tone = 'warning';
    }

    return { message, tone };
  }

  async function renderShortcutInfo() {
    if (!chrome.commands?.getAll) {
      return;
    }

    try {
      const commands = await chrome.commands.getAll();
      const captureCommand = commands.find(({ name }) => name === 'capture-active-tab');
      const shortcut = captureCommand?.shortcut;
      elements.shortcutNote.textContent = shortcut
        ? t('popupNoteShortcutCurrent', `Shortcut: ${shortcut}`, [shortcut])
        : t(
            'popupNoteShortcutUnassigned',
            'No shortcut is assigned. Click the button below to open the setup page.'
          );
      // Chromium の挙動で unpacked 拡張機能のリロード時に suggested_key が
      // reset されるケースがあり、一般ユーザーは復旧経路を知らないため、常に設定画面への入口を出す。
      elements.shortcutSetup.textContent = shortcut
        ? t('popupShortcutChangeButton', 'Change shortcut')
        : t('popupShortcutSetupButton', 'Set up shortcut');
      elements.shortcutSetup.hidden = false;
    } catch {
      elements.shortcutNote.textContent = t(
        'popupNoteShortcutDefault',
        'Suggested shortcut: Ctrl+Shift+Y'
      );
      // 取得失敗時はボタン状態を変えない (hidden のまま)。
    }
  }

  function createOption({ value, label, labelKey }) {
    const optionElement = document.createElement('option');
    optionElement.value = value;
    optionElement.textContent = labelKey ? t(labelKey, label || value) : (label || value);
    return optionElement;
  }

  function populateSelectOptions(selectElement, options) {
    selectElement.textContent = '';
    options.forEach((option) => selectElement.appendChild(createOption(option)));
  }

  function populateStyleOptions(selectElement) {
    selectElement.textContent = '';
    [
      ['evidence', 'optionGroupEvidence', 'Evidence'],
      ['personal', 'optionGroupPersonal', 'Personal'],
    ].forEach(([group, key, fallback]) => {
      const groupElement = document.createElement('optgroup');
      groupElement.label = t(key, fallback);
      TIMESTAMP_STYLES
        .filter((style) => style.group === group)
        .forEach((style) => groupElement.appendChild(createOption(style)));
      selectElement.appendChild(groupElement);
    });
  }

  // Keep textContent here: message may embed user-supplied fileNamePrefix.
  // 失敗は role="alert"、それ以外は role="status" の常設領域へ出す。
  function setStatus(message, tone = 'neutral') {
    elements.statusAlert.textContent = '';
    if (elements.statusText.textContent !== message) {
      elements.statusText.textContent = message;
    }
    elements.statusText.dataset.tone = tone;
  }

  function showError(message) {
    elements.statusText.textContent = '';
    elements.statusAlert.textContent = message;
  }

  function clearError() {
    elements.statusAlert.textContent = '';
  }
})();
