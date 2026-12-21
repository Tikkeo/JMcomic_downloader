/* global JmParser */
(function () {
  'use strict';

  const STORAGE_KEY = 'jmcomic-downloader-prefs-v1';
  const MAX_LOGS = 500;
  const RING_RADIUS = 62;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

  const STATUS_META = {
    pending: { label: '等待' },
    running: { label: '下载中' },
    done: { label: '已完成' },
    error: { label: '失败' },
    cancelled: { label: '已取消' },
  };

  const LOG_LEVEL_META = {
    info: { label: '信息', cls: 'lv-info' },
    success: { label: '完成', cls: 'lv-success' },
    warn: { label: '提醒', cls: 'lv-warn' },
    error: { label: '错误', cls: 'lv-error' },
    stderr: { label: '调试', cls: 'lv-stderr' },
  };

  const FORMAT_LABELS = { original: '原图', jpg: 'JPG', png: 'PNG', webp: 'WebP' };
  const DEFAULT_HINT = '每行一个番号，支持 JM 前缀、p+章节号与链接；重复项会自动跳过。';
  const REDUCE_MOTION = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const state = {
    queue: [],
    invalidLines: [],
    invalidCount: 0,
    duplicates: 0,
    running: false,
    stopping: false,
    activeKey: null,
    scrollToActiveKey: null,
    batch: null,
    lastBatch: null,
    fatalMessage: '',
    logs: [],
    activeTab: 'queue',
    env: { status: 'checking', version: '', jmcomicVersion: '', label: '', error: '' },
    defaults: {},
    toastTimer: null,
    rafId: 0,
  };

  let els = {};

  // -------------------------------------------------------------------------
  // 基础工具
  // -------------------------------------------------------------------------

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function toNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function formatKey(target) {
    const type = target && (target.type || target.itemType);
    return (type === 'photo' ? 'p' : 'JM') + String(target && target.id != null ? target.id : '');
  }

  function formatClock(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = function (value) { return String(value).padStart(2, '0'); };
    return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
  }

  function formatDuration(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 0.1) return '<0.1 秒';
    if (value < 10) return `${value.toFixed(1)} 秒`;
    if (value < 60) return `${Math.round(value)} 秒`;
    const total = Math.round(value);
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    if (minutes < 60) return `${minutes} 分 ${rest} 秒`;
    return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
  }

  function formatLogTime(seconds) {
    const date = new Date((Number(seconds) > 0 ? Number(seconds) : Date.now() / 1000) * 1000);
    const pad = function (value) { return String(value).padStart(2, '0'); };
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function normalizeLevel(level) {
    return Object.prototype.hasOwnProperty.call(LOG_LEVEL_META, level) ? level : 'info';
  }

  function createQueueItem(parsed) {
    return {
      key: parsed.key,
      id: parsed.id,
      type: parsed.type,
      status: 'pending',
      title: '',
      author: '',
      chapterName: '',
      chapterIndex: 0,
      chaptersDone: 0,
      chaptersTotal: 0,
      pagesDone: 0,
      pagesTotal: 0,
      percent: 0,
      error: '',
      outputDir: '',
      duration: 0,
      startedAt: 0,
    };
  }

  function resetItemForRun(item) {
    Object.assign(item, {
      status: 'pending',
      title: '',
      author: '',
      chapterName: '',
      chapterIndex: 0,
      chaptersDone: 0,
      chaptersTotal: 0,
      pagesDone: 0,
      pagesTotal: 0,
      percent: 0,
      error: '',
      outputDir: '',
      duration: 0,
      startedAt: 0,
    });
  }

  function findItem(key) {
    return state.queue.find(function (item) { return item.key === key; }) || null;
  }

  function selectedFormatLabel() {
    return FORMAT_LABELS[els.formatSelect.value] || '原图';
  }

  // -------------------------------------------------------------------------
  // 偏好存储
  // -------------------------------------------------------------------------

  function loadStoredPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function savePrefs() {
    if (!els.idInput) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        outputDir: els.outputDir.value.trim(),
        format: els.formatSelect.value,
        imageThreads: els.imageThreadsSelect.value,
        photoThreads: els.photoThreadsSelect.value,
        retries: els.retriesSelect.value,
        proxy: els.proxyInput.value.trim(),
        inputText: els.idInput.value,
      }));
    } catch (_) {
      /* localStorage 不可用时静默忽略，不影响下载 */
    }
  }

  function setSelectIfOption(select, value, fallback) {
    const has = function (candidate) {
      return Array.from(select.options).some(function (option) { return option.value === String(candidate); });
    };
    if (value != null && has(value)) {
      select.value = String(value);
    } else if (has(fallback)) {
      select.value = String(fallback);
    } else if (select.options.length > 0) {
      select.value = select.options[0].value;
    }
  }

  // -------------------------------------------------------------------------
  // 日志
  // -------------------------------------------------------------------------

  function addLog(level, message, ts) {
    const entry = {
      level: normalizeLevel(level),
      message: String(message == null ? '' : message),
      ts: Number(ts) > 0 ? Number(ts) : Date.now() / 1000,
    };
    state.logs.push(entry);
    if (state.logs.length > MAX_LOGS) {
      state.logs.splice(0, state.logs.length - MAX_LOGS);
    }
    if (els.logCount) els.logCount.textContent = String(state.logs.length);
    if (state.activeTab === 'logs') renderLogs(false);
  }

  function logLineHtml(entry) {
    const meta = LOG_LEVEL_META[normalizeLevel(entry.level)];
    const extra = entry.level === 'error' ? ' is-error' : entry.level === 'warn' ? ' is-warn' : '';
    return `<div class="log-line${extra}">`
      + `<span class="log-time">${escapeHtml(formatLogTime(entry.ts))}</span>`
      + `<span class="log-level ${meta.cls}">${meta.label}</span>`
      + `<span class="log-text">${escapeHtml(entry.message)}</span>`
      + '</div>';
  }

  function renderLogs(forceScroll) {
    if (!els.logsView) return;
    els.logCount.textContent = String(state.logs.length);
    if (state.activeTab !== 'logs') return;

    const nearBottom = els.logsView.scrollHeight - els.logsView.scrollTop - els.logsView.clientHeight < 90;
    if (state.logs.length === 0) {
      els.logsView.innerHTML = '<div class="empty-log"><span>还没有运行日志。</span><span>下载开始后，进度和错误会记在这里。</span></div>';
      return;
    }

    els.logsView.innerHTML = state.logs.map(logLineHtml).join('');
    if (forceScroll || nearBottom) {
      els.logsView.scrollTop = els.logsView.scrollHeight;
    }
  }

  // -------------------------------------------------------------------------
  // 渲染：环境状态、输入、控件
  // -------------------------------------------------------------------------

  function renderEnvPill() {
    const env = state.env;
    els.envPill.classList.remove('is-checking', 'is-ready', 'is-error');
    if (env.status === 'ready') {
      els.envPill.classList.add('is-ready');
      els.envText.textContent = `Python ${env.version} · jmcomic ${env.jmcomicVersion}`;
      els.envPill.title = `下载引擎就绪（${env.label || 'python'}）· 点击可重新检查`;
    } else if (env.status === 'error') {
      els.envPill.classList.add('is-error');
      els.envText.textContent = '运行环境不可用 · 点击重试';
      els.envPill.title = env.error || '运行环境检测失败';
    } else {
      els.envPill.classList.add('is-checking');
      els.envText.textContent = '正在检查运行环境…';
      els.envPill.title = '正在检查 Python 与 jmcomic';
    }
  }

  function renderInputMeta() {
    els.inputStat.textContent = `${state.queue.length} 个番号`;
    const extras = [];
    if (state.invalidCount > 0) extras.push(`已忽略 ${state.invalidCount} 行无法识别的内容`);
    if (state.duplicates > 0) extras.push(`合并了 ${state.duplicates} 个重复项`);
    els.inputHint.textContent = extras.length ? `${DEFAULT_HINT} ${extras.join('，')}。` : DEFAULT_HINT;
    els.inputHint.classList.toggle('is-warn', state.invalidCount > 0);
    els.inputHint.title = state.invalidLines.length
      ? `无法识别：\n${state.invalidLines.slice(0, 8).join('\n')}${state.invalidLines.length > 8 ? '\n…' : ''}`
      : '';
  }

  function renderAdvancedSummary() {
    const photoThreads = els.photoThreadsSelect.value;
    const imageThreads = els.imageThreadsSelect.value;
    const retries = els.retriesSelect.value;
    const chapterPart = photoThreads === '1' ? '章节顺序' : `章节并发 ${photoThreads}`;
    const retryPart = retries === '0' ? '不重试' : `重试 ${retries} 次`;
    els.advancedSummary.textContent = `${chapterPart} · 图片并发 ${imageThreads} · ${retryPart}`;
  }

  function renderControls() {
    const running = state.running;
    const busy = running;

    els.idInput.disabled = busy;
    els.chooseDirBtn.disabled = busy;
    els.formatSelect.disabled = busy;
    els.photoThreadsSelect.disabled = busy;
    els.imageThreadsSelect.disabled = busy;
    els.retriesSelect.disabled = busy;
    els.proxyInput.disabled = busy;
    els.envPill.disabled = busy || state.env.status === 'checking';
    els.clearInputBtn.disabled = busy || (!els.idInput.value.trim() && state.queue.length === 0);
    els.openDirBtn.disabled = !els.outputDir.value.trim();

    const actionable = state.queue.filter(function (item) { return item.status !== 'done'; }).length;
    const hasError = state.queue.some(function (item) { return item.status === 'error'; });
    const hasCancelled = state.queue.some(function (item) { return item.status === 'cancelled'; });
    const hasDone = state.queue.some(function (item) { return item.status === 'done'; });

    let label = '开始按序下载';
    let disabled = false;
    let loading = false;
    let title = '';

    if (running) {
      disabled = true;
      loading = true;
      label = state.stopping ? '正在安全停止…' : '正在下载…';
    } else if (state.env.status === 'checking') {
      disabled = true;
      loading = true;
      label = '检查运行环境中…';
    } else if (state.env.status === 'error') {
      disabled = true;
      label = '运行环境不可用';
      title = state.env.error || '请点击右上角的环境状态重新检测';
    } else if (actionable === 0) {
      disabled = true;
      label = state.queue.length > 0 ? '全部下载完成' : '开始按序下载';
      title = state.queue.length > 0 ? '所有番号都已完成。需要重新下载时，点击队列右侧的 ↻。' : '';
    } else if (hasError) {
      label = `重试未完成 ${actionable} 本`;
    } else if (hasCancelled || hasDone) {
      label = `继续下载剩余 ${actionable} 本`;
    }

    els.startBtn.disabled = disabled;
    els.startBtn.classList.toggle('is-running', running);
    els.startBtn.title = title;
    els.startBtnText.textContent = label;
    els.startIcon.innerHTML = loading ? '<span class="btn-spinner"></span>' : '▶';

    els.stopBtn.disabled = !running || state.stopping;
    els.stopBtnText.textContent = state.stopping ? '停止中…' : '停止';
  }

  function updateDocumentTitle() {
    if (state.running) {
      const total = state.queue.length;
      const index = state.activeKey
        ? state.queue.findIndex(function (item) { return item.key === state.activeKey; }) + 1
        : state.queue.filter(function (item) { return item.status === 'done'; }).length;
      document.title = `下载中 ${Math.max(1, index)}/${Math.max(1, total)} · JMComic 番号下载器`;
    } else {
      document.title = 'JMComic 番号下载器';
    }
  }

  // -------------------------------------------------------------------------
  // 渲染：Hero
  // -------------------------------------------------------------------------

  function heroArtHtml() {
    return '<div class="hero-art" aria-hidden="true">'
      + '<span class="art-card a"></span>'
      + '<span class="art-card b"></span>'
      + '<span class="art-card c"></span>'
      + '<span class="art-arrow">↓</span>'
      + '</div>';
  }

  function ringHtml(percent, label) {
    const value = clamp(toNumber(percent, 0), 0, 100);
    const offset = RING_CIRCUMFERENCE * (1 - value / 100);
    return '<div class="ring-wrap" role="img" aria-label="' + escapeHtml(label + ' ' + Math.floor(value) + '%') + '">'
      + '<svg viewBox="0 0 148 148" aria-hidden="true">'
      + '<defs><linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">'
      + '<stop offset="0%" stop-color="#ffb07c"></stop>'
      + '<stop offset="50%" stop-color="#ff7e92"></stop>'
      + '<stop offset="100%" stop-color="#b38cff"></stop>'
      + '</linearGradient></defs>'
      + '<circle class="ring-track" cx="74" cy="74" r="62"></circle>'
      + `<circle class="ring-value" cx="74" cy="74" r="62" transform="rotate(-90 74 74)" style="stroke-dasharray:${RING_CIRCUMFERENCE.toFixed(2)};stroke-dashoffset:${offset.toFixed(2)}"></circle>`
      + '</svg>'
      + '<div class="ring-center"><span class="ring-num">' + Math.floor(value) + '<small>%</small></span><span class="ring-label">当前本进度</span></div>'
      + '</div>';
  }

  function renderHero() {
    const queue = state.queue;
    const total = queue.length;

    if (state.running) {
      const item = state.activeKey ? findItem(state.activeKey) : null;
      if (!item) {
        els.hero.innerHTML = '<div class="hero-inner hero-preparing">'
          + '<div class="hero-spinner" aria-hidden="true"></div>'
          + '<div class="hero-info"><span class="hero-kicker">正在准备 · STARTING</span>'
          + '<h2 class="hero-title">马上开始下载…</h2>'
          + '<p class="hero-sub">正在唤起下载引擎并读取队列，请稍候。</p></div>'
          + '</div>';
        return;
      }

      const position = queue.indexOf(item) + 1;
      const percent = clamp(toNumber(item.percent, 0), 0, 100);
      const startedAt = item.startedAt || (state.batch && state.batch.startedAt) || Date.now();
      const elapsed = Date.now() - startedAt;
      const pagesTotal = item.pagesTotal > 0 ? item.pagesTotal : '—';
      const chaptersTotal = item.chaptersTotal > 0 ? item.chaptersTotal : '—';
      const safeTitle = escapeHtml(item.title || formatKey(item));
      const chapterText = item.chapterName
        ? `正在处理 ${escapeHtml(item.chapterName)}${item.chaptersTotal ? `（第 ${item.chapterIndex || Math.min(item.chaptersDone + 1, item.chaptersTotal)} / ${item.chaptersTotal} 章）` : ''}`
        : (state.stopping ? '正在安全停止，保存当前进度…' : '正在获取本子信息…');

      els.hero.innerHTML = '<div class="hero-inner">'
        + ringHtml(percent, '当前本进度')
        + '<div class="hero-info">'
        + `<div class="hero-topline"><span class="hero-kicker">正在下载 · DOWNLOADING</span><span class="hero-position">第 ${position} / ${total} 本</span></div>`
        + `<h2 class="hero-title">${safeTitle}</h2>`
        + '<div class="hero-meta">'
        + `<span class="chip chip-id">${escapeHtml(formatKey(item))}</span>`
        + (item.author ? `<span class="chip" title="${escapeHtml(item.author)}">${escapeHtml(item.author)}</span>` : '')
        + `<span class="chip"><b>${item.pagesDone || 0}</b> / ${pagesTotal} 页</span>`
        + `<span class="chip"><b>${item.chaptersDone || 0}</b> / ${chaptersTotal} 章</span>`
        + `<span class="chip">已用 ${formatClock(elapsed)}</span>`
        + '</div>'
        + `<p class="hero-sub">${chapterText}</p>`
        + '</div>'
        + (state.stopping ? '<span class="hero-flag">正在停止</span>' : '')
        + '</div>';
      return;
    }

    if (state.lastBatch) {
      const batch = state.lastBatch;
      const waiting = queue.filter(function (item) { return item.status !== 'done'; }).length;
      const cancelled = Boolean(batch.cancelled);
      const failed = toNumber(batch.failed, 0);
      const completed = toNumber(batch.completed, 0);
      const sealClass = cancelled ? 'is-cancelled' : failed > 0 ? 'is-warn' : 'is-done';
      const sealIcon = cancelled ? 'Ⅱ' : failed > 0 ? '!' : '✓';
      const kicker = cancelled ? '已停止 · PAUSED' : failed > 0 ? '本轮结束 · NEEDS ATTENTION' : '本轮结束 · ALL DONE';
      const title = cancelled
        ? '已停下，剩下的还在队列里'
        : failed > 0
          ? '这一轮结束啦，有几本需要再试一次'
          : '这一轮都下载完成啦';
      const sub = cancelled
        ? '已经下载的页面都保留在本地；下次继续时，已完成的部分会自动跳过。'
        : failed > 0
          ? '点击左侧「重试未完成」只会重新下载失败或还没完成的番号，已经完成的不会重复下载。'
          : '所有番号已按输入顺序保存好，可以打开文件夹查看，也可以继续添加新的番号。';
      const stats = `<span class="stat stat-good"><b>${completed}</b>完成</span>`
        + `<span class="stat${failed > 0 ? ' stat-bad' : ''}"><b>${failed}</b>失败</span>`
        + (cancelled ? `<span class="stat stat-warn"><b>${waiting}</b>待继续</span>` : '')
        + `<span class="stat stat-time"><b>${escapeHtml(formatDuration(batch.duration))}</b>本轮用时</span>`;
      const openButton = completed > 0 || failed > 0
        ? '<div class="hero-side"><button class="soft-btn hero-btn" type="button" data-hero-action="open-folder">打开保存文件夹</button></div>'
        : '';

      els.hero.innerHTML = '<div class="hero-inner">'
        + `<div class="hero-seal ${sealClass}" aria-hidden="true">${sealIcon}</div>`
        + '<div class="hero-info">'
        + `<span class="hero-kicker">${kicker}</span>`
        + `<h2 class="hero-title">${title}</h2>`
        + `<div class="hero-stats">${stats}</div>`
        + `<p class="hero-sub">${sub}</p>`
        + '</div>'
        + openButton
        + '</div>';
      return;
    }

    if (total > 0) {
      const pending = queue.filter(function (item) { return item.status === 'pending'; }).length;
      const chapterPart = els.photoThreadsSelect.value === '1' ? '按序' : `${els.photoThreadsSelect.value} 章`;
      els.hero.innerHTML = '<div class="hero-inner">'
        + heroArtHtml()
        + '<div class="hero-info">'
        + '<span class="hero-kicker">准备就绪 · READY</span>'
        + `<h2 class="hero-title">${pending} 本已在队列里，等你按下开始</h2>`
        + '<p class="hero-sub">会严格按照左侧的输入顺序逐本下载；某一本失败也不会挡住后面的番号。</p>'
        + '<div class="hero-stats">'
        + `<span class="stat"><b>${pending}</b>等待下载</span>`
        + `<span class="stat"><b>${escapeHtml(selectedFormatLabel())}</b>图片格式</span>`
        + `<span class="stat"><b>${escapeHtml(chapterPart)}</b>章节调度</span>`
        + '</div>'
        + '</div>'
        + '</div>';
      return;
    }

    els.hero.innerHTML = '<div class="hero-inner">'
      + heroArtHtml()
      + '<div class="hero-info">'
      + '<span class="hero-kicker">等待番号 · IDLE</span>'
      + '<h2 class="hero-title">把番号交给队列，<br>剩下的按顺序来。</h2>'
      + '<p class="hero-sub">支持本子番号、JM 前缀、p+章节号，以及整段链接；同一个番号只会下载一次。</p>'
      + '</div>'
      + '</div>';
  }

  // -------------------------------------------------------------------------
  // 渲染：队列与标签页
  // -------------------------------------------------------------------------

  function renderTabs() {
    const queueTab = state.activeTab === 'queue';
    els.tabQueue.classList.toggle('is-active', queueTab);
    els.tabLogs.classList.toggle('is-active', !queueTab);
    els.tabQueue.setAttribute('aria-selected', String(queueTab));
    els.tabLogs.setAttribute('aria-selected', String(!queueTab));
    els.queueView.hidden = !queueTab;
    els.logsView.hidden = queueTab;
    els.queueCount.textContent = String(state.queue.length);
    els.logCount.textContent = String(state.logs.length);

    const done = state.queue.filter(function (item) { return item.status === 'done'; }).length;
    const waiting = state.queue.length - done;
    els.queueSummary.hidden = !queueTab || state.queue.length === 0;
    els.queueSummary.textContent = state.queue.length === 0
      ? ''
      : waiting > 0
        ? `已完成 ${done} · 待继续 ${waiting}`
        : `全部 ${done} 本已完成`;
    els.clearDoneBtn.hidden = !queueTab || done === 0;
    els.clearDoneBtn.disabled = state.running || done === 0;
  }

  function queueItemHtml(item, index) {
    const status = Object.prototype.hasOwnProperty.call(STATUS_META, item.status) ? item.status : 'pending';
    const meta = STATUS_META[status];
    const idText = formatKey(item);
    const percent = status === 'done' ? 100 : clamp(toNumber(item.percent, 0), 0, 100);
    let titleText = '';

    if (status === 'running') titleText = item.title || '正在获取本子信息…';
    else if (status === 'done') titleText = item.title || '下载完成';
    else if (status === 'error') titleText = item.error || '下载失败';
    else if (status === 'cancelled') titleText = '已取消，保留已下载的内容';
    else titleText = item.title || (item.type === 'photo' ? '等待下载这一章' : '等待开始');

    let footLeft = '—';
    let footRight = '—';
    if (item.pagesTotal > 0 || item.chaptersTotal > 0) {
      footLeft = `章节 ${item.chaptersDone || 0}/${item.chaptersTotal || '—'} · 页 ${item.pagesDone || 0}/${item.pagesTotal || '—'}`;
      footRight = `${Math.floor(percent)}%`;
    } else if (status === 'running') {
      footLeft = '正在读取页面信息…';
    } else if (status === 'pending') {
      footLeft = `${item.type === 'photo' ? '单章下载' : '整本下载'} · 等待开始`;
    } else if (status === 'error') {
      footLeft = '未获取到页面信息';
    }

    let actionHtml = '';
    if (!state.running) {
      if (status === 'pending') {
        actionHtml = `<button class="q-action" type="button" data-action="remove" data-key="${escapeHtml(item.key)}" title="从队列移除" aria-label="从队列移除 ${escapeHtml(idText)}">×</button>`;
      } else {
        const actionTitle = status === 'done' ? '重新下载' : '重新排队';
        actionHtml = `<button class="q-action" type="button" data-action="requeue" data-key="${escapeHtml(item.key)}" title="${actionTitle}" aria-label="${actionTitle} ${escapeHtml(idText)}">↻</button>`;
      }
    }

    return `<li class="queue-item is-${status}" data-key="${escapeHtml(item.key)}">`
      + `<span class="q-index">${String(index + 1).padStart(2, '0')}</span>`
      + '<div class="q-body">'
      + `<div class="q-head"><span class="q-id">${escapeHtml(idText)}</span><span class="status-badge is-${status}">${meta.label}</span>${item.type === 'photo' ? '<span class="q-type">单章</span>' : ''}</div>`
      + `<p class="q-title" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</p>`
      + `<div class="q-progress" aria-hidden="true"><span style="width:${percent.toFixed(1)}%"></span></div>`
      + `<div class="q-foot"><span>${escapeHtml(footLeft)}</span><span>${escapeHtml(footRight)}</span></div>`
      + '</div>'
      + actionHtml
      + '</li>';
  }

  function renderQueue() {
    renderTabs();

    if (state.queue.length === 0) {
      els.queueView.innerHTML = '<div class="empty-queue">'
        + '<span class="empty-glyph" aria-hidden="true">00</span>'
        + '<b>队列还是空的</b>'
        + '<p>在左侧输入番号，每行一个，列表会实时出现在这里。</p>'
        + '</div>';
      return;
    }

    els.queueView.innerHTML = `<ul class="queue-list">${state.queue.map(queueItemHtml).join('')}</ul>`;

    if (state.scrollToActiveKey) {
      const targetKey = state.scrollToActiveKey;
      state.scrollToActiveKey = null;
      const target = Array.from(els.queueView.querySelectorAll('.queue-item')).find(function (node) {
        return node.dataset.key === targetKey;
      });
      if (target) target.scrollIntoView({ block: 'nearest', behavior: REDUCE_MOTION ? 'auto' : 'smooth' });
    }
  }

  function renderAll() {
    renderEnvPill();
    renderInputMeta();
    renderAdvancedSummary();
    renderControls();
    renderHero();
    renderQueue();
    updateDocumentTitle();
    if (state.activeTab === 'logs') renderLogs(false);
  }

  function scheduleRender() {
    if (state.rafId) return;
    state.rafId = window.requestAnimationFrame(function () {
      state.rafId = 0;
      renderEnvPill();
      renderInputMeta();
      renderAdvancedSummary();
      renderControls();
      renderHero();
      renderQueue();
      updateDocumentTitle();
    });
  }

  // -------------------------------------------------------------------------
  // Toast 与目录操作
  // -------------------------------------------------------------------------

  function showToast(message, variant) {
    const extra = variant ? ` ${variant}` : '';
    els.toast.textContent = message;
    els.toast.className = `toast is-show${extra}`;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      els.toast.className = `toast${extra}`;
    }, 3800);
  }

  async function chooseDirectory() {
    if (state.running) return;
    try {
      const selected = await window.jmApp.chooseFolder(els.outputDir.value.trim());
      if (selected) {
        els.outputDir.value = selected;
        savePrefs();
        renderControls();
        showToast('保存目录已更新', 'is-success');
      }
    } catch (error) {
      showToast(`选择目录失败：${error.message || error}`, 'is-error');
    }
  }

  async function openOutputFolder(folderOverride) {
    const folder = typeof folderOverride === 'string' && folderOverride.trim()
      ? folderOverride.trim()
      : els.outputDir.value.trim();
    if (!folder) {
      showToast('请先选择保存目录', 'is-error');
      return;
    }
    try {
      const result = await window.jmApp.openFolder(folder);
      if (!result || !result.ok) {
        showToast(`打开文件夹失败：${(result && result.error) || '未知错误'}`, 'is-error');
      }
    } catch (error) {
      showToast(`打开文件夹失败：${error.message || error}`, 'is-error');
    }
  }

  // -------------------------------------------------------------------------
  // 输入同步与队列操作
  // -------------------------------------------------------------------------

  function syncQueueFromText() {
    if (state.running) return;
    const parsed = JmParser.parseIdInput(els.idInput.value);
    const previous = new Map(state.queue.map(function (item) { return [item.key, item]; }));

    state.queue = parsed.items.map(function (parsedItem) {
      const old = previous.get(parsedItem.key);
      if (old) {
        if (old.status === 'running') old.status = 'pending';
        return old;
      }
      return createQueueItem(parsedItem);
    });

    state.invalidLines = parsed.invalid;
    state.invalidCount = parsed.invalid.length;
    state.duplicates = parsed.duplicates;

    savePrefs();
    renderAll();
  }

  function clearInput() {
    if (state.running) return;
    els.idInput.value = '';
    state.lastBatch = null;
    syncQueueFromText();
    showToast('输入已清空');
  }

  function clearDone() {
    if (state.running) return;
    const remaining = state.queue.filter(function (item) { return item.status !== 'done'; });
    if (remaining.length === state.queue.length) return;
    els.idInput.value = JmParser.serializeItems(remaining);
    if (remaining.length === 0) state.lastBatch = null;
    syncQueueFromText();
    showToast('已清除完成的番号');
  }

  function handleQueueAction(event) {
    const button = event.target.closest('button[data-action]');
    if (!button || state.running) return;
    const key = button.dataset.key;
    const item = findItem(key);
    if (!item) return;

    if (button.dataset.action === 'remove') {
      const remaining = state.queue.filter(function (entry) { return entry.key !== key; });
      els.idInput.value = JmParser.serializeItems(remaining);
      if (remaining.length === 0) state.lastBatch = null;
      syncQueueFromText();
      showToast(`已移除 ${formatKey(item)}`);
      return;
    }

    if (button.dataset.action === 'requeue') {
      resetItemForRun(item);
      state.lastBatch = null;
      state.fatalMessage = '';
      addLog('info', `${formatKey(item)} 已重新排队`);
      scheduleRender();
    }
  }

  async function handleHeroAction(event) {
    const button = event.target.closest('[data-hero-action]');
    if (!button) return;
    if (button.dataset.heroAction === 'open-folder') {
      const batchFolder = state.lastBatch && state.lastBatch.outputDir;
      await openOutputFolder(batchFolder || undefined);
    }
  }

  function switchTab(tab) {
    if (tab !== 'queue' && tab !== 'logs') return;
    if (state.activeTab === tab) return;
    state.activeTab = tab;
    renderTabs();
    if (tab === 'logs') {
      renderLogs(true);
    } else {
      renderQueue();
    }
  }

  // -------------------------------------------------------------------------
  // 环境检测
  // -------------------------------------------------------------------------

  async function checkEnvironment(force) {
    state.env = { status: 'checking', version: '', jmcomicVersion: '', label: '', error: '' };
    renderEnvPill();
    renderControls();
    updateDocumentTitle();

    let info;
    try {
      info = await window.jmApp.checkEnv({ force: Boolean(force) });
    } catch (error) {
      info = { ok: false, error: error.message || String(error) };
    }

    if (info && info.ok) {
      state.env = {
        status: 'ready',
        version: info.version || '未知',
        jmcomicVersion: info.jmcomicVersion || '未知',
        label: info.label || 'python',
        error: '',
      };
      addLog('info', `运行环境就绪：Python ${state.env.version} · jmcomic ${state.env.jmcomicVersion}`);
    } else {
      state.env = {
        status: 'error',
        version: '',
        jmcomicVersion: '',
        label: '',
        error: (info && info.error) || '运行环境检测失败',
      };
      addLog('error', `运行环境不可用：${state.env.error}`);
    }

    renderEnvPill();
    renderControls();
    renderHero();
    updateDocumentTitle();
  }

  // -------------------------------------------------------------------------
  // 开始 / 停止下载
  // -------------------------------------------------------------------------

  async function startDownload() {
    if (state.running) return;

    const actionable = state.queue.filter(function (item) { return item.status !== 'done'; });
    if (actionable.length === 0) {
      showToast(state.queue.length > 0 ? '所有番号都已完成；需要重下时点击队列右侧的 ↻' : '请先输入至少一个番号', state.queue.length > 0 ? '' : 'is-error');
      return;
    }
    if (!els.outputDir.value.trim()) {
      showToast('请先选择保存目录', 'is-error');
      return;
    }

    const proxy = els.proxyInput.value.trim();
    if (proxy && !/^https?:\/\/[^\s/]+/i.test(proxy)) {
      els.advancedBox.open = true;
      els.proxyInput.focus();
      showToast('代理地址需要以 http:// 或 https:// 开头，例如 http://127.0.0.1:7890', 'is-error');
      return;
    }

    if (state.env.status === 'checking') {
      showToast('运行环境还在检查中，稍等一下再开始呀', '');
      return;
    }
    if (state.env.status !== 'ready') {
      await checkEnvironment(true);
      if (state.env.status !== 'ready') {
        showToast(state.env.error || '运行环境不可用，暂时无法开始下载', 'is-error');
        return;
      }
    }

    actionable.forEach(resetItemForRun);
    state.running = true;
    state.stopping = false;
    state.activeKey = null;
    state.scrollToActiveKey = null;
    state.lastBatch = null;
    state.fatalMessage = '';
    state.batch = {
      total: actionable.length,
      startedAt: Date.now(),
      completed: 0,
      failed: 0,
      cancelled: false,
      currentIndex: 0,
      currentKey: null,
      outputDir: els.outputDir.value.trim(),
    };

    addLog('info', `开始批量下载：共 ${actionable.length} 本，逐本按序处理（章节并发 ${els.photoThreadsSelect.value}）`);
    renderAll();

    let result;
    try {
      result = await window.jmApp.startDownload({
        items: actionable.map(function (item) { return { id: item.id, type: item.type }; }),
        outputDir: els.outputDir.value.trim(),
        options: {
          format: els.formatSelect.value,
          imageThreads: Number(els.imageThreadsSelect.value),
          photoThreads: Number(els.photoThreadsSelect.value),
          retries: Number(els.retriesSelect.value),
          proxy: proxy,
        },
      });
    } catch (error) {
      result = { ok: false, error: error.message || String(error) };
    }

    if (!result || !result.ok) {
      state.running = false;
      state.stopping = false;
      state.activeKey = null;
      state.batch = null;
      actionable.forEach(function (item) {
        if (item.status === 'running') resetItemForRun(item);
      });
      addLog('error', `无法开始下载：${(result && result.error) || '未知错误'}`);
      showToast((result && result.error) || '无法开始下载', 'is-error');
      renderAll();
      return;
    }

    savePrefs();
  }

  async function stopDownload() {
    if (!state.running || state.stopping) return;
    state.stopping = true;
    renderControls();
    renderHero();
    addLog('warn', '正在请求停止下载：会等当前页处理完再安全退出…');
    let result;
    try {
      result = await window.jmApp.stopDownload();
    } catch (error) {
      result = { ok: false, error: error.message || String(error) };
    }
    if (!result || !result.ok) {
      state.stopping = false;
      addLog('error', `停止失败：${(result && result.error) || '未知错误'}`);
      showToast((result && result.error) || '停止失败', 'is-error');
      renderAll();
    }
  }

  // -------------------------------------------------------------------------
  // 处理主进程转发的下载事件
  // -------------------------------------------------------------------------

  function handleBatchDone(event) {
    const batch = state.batch;
    let cancelled = Boolean(event.cancelled);

    // 正常情况下 worker 已逐项发送终态事件；这里兜底处理仍处于 running 的项。
    state.queue.forEach(function (item) {
      if (item.status === 'running') {
        item.status = cancelled ? 'cancelled' : 'error';
        if (!cancelled) item.error = '下载进程没有返回这一本的结果';
      }
    });

    state.activeKey = null;
    state.running = false;
    state.stopping = false;

    const completed = toNumber(event.completed, 0);
    const failed = toNumber(event.failed, 0) + state.queue.filter(function (item) { return item.error === '下载进程没有返回这一本的结果'; }).length;
    const duration = toNumber(event.duration, batch ? (Date.now() - batch.startedAt) / 1000 : 0);
    state.lastBatch = {
      total: toNumber(event.total, batch ? batch.total : 0),
      completed: completed,
      failed: failed,
      cancelled: cancelled,
      pending: toNumber(event.pending, 0),
      duration: duration,
      finishedAt: Date.now(),
      outputDir: (batch && batch.outputDir) || '',
    };
    state.batch = null;
    state.fatalMessage = '';

    const waiting = state.queue.filter(function (item) { return item.status !== 'done'; }).length;
    let summary;
    if (cancelled) {
      summary = `已停止：本轮完成 ${completed} 本，失败 ${failed} 本，还有 ${waiting} 本待继续`;
    } else if (failed > 0) {
      summary = `本轮结束：完成 ${completed} 本，失败 ${failed} 本；可以点击“重试未完成”再试一次`;
    } else {
      summary = `全部完成：${completed} 本已下载完成${duration > 0 ? `，用时 ${formatDuration(duration)}` : ''}`;
    }
    addLog(cancelled || failed > 0 ? 'warn' : 'success', summary);

    if (cancelled) {
      showToast('已安全停止，剩余番号保留在队列中');
    } else if (failed > 0) {
      showToast(`下载结束：完成 ${completed} 本，${failed} 本需要重试`, 'is-error');
    } else {
      showToast(`全部完成，${completed} 本已收进本地`, 'is-success');
    }

    renderAll();
  }

  function handleDownloadExit(info) {
    if (!state.running) return;

    const batch = state.batch;
    const exitCode = info && info.code;
    const cancelled = Boolean(info && info.cancelled);
    const fallbackError = state.fatalMessage || (exitCode === 0
      ? '下载进程已结束，但没有返回完整的批次结果'
      : `下载进程异常退出（代码 ${exitCode == null ? '未知' : exitCode}）`);

    // 还没真正开始就失败（例如 jmcomic 无法导入）：把队列恢复为待下载状态。
    if (state.fatalMessage && batch && !batch.currentIndex) {
      state.queue.forEach(function (item) {
        if (item.status === 'running') resetItemForRun(item);
      });
      state.running = false;
      state.stopping = false;
      state.activeKey = null;
      state.batch = null;
      state.lastBatch = null;
      addLog('error', `下载没有开始：${fallbackError}`);
      showToast(fallbackError, 'is-error');
      renderAll();
      return;
    }

    let extraFailed = 0;
    state.queue.forEach(function (item) {
      if (item.status !== 'running') return;
      if (cancelled) {
        item.status = 'cancelled';
        item.percent = item.pagesTotal > 0 ? clamp(item.pagesDone * 100 / item.pagesTotal, 0, 100) : 0;
      } else {
        item.status = 'error';
        item.error = fallbackError;
        extraFailed++;
        item.percent = item.pagesTotal > 0 ? clamp(item.pagesDone * 100 / item.pagesTotal, 0, 100) : 0;
      }
    });

    state.activeKey = null;
    state.running = false;
    state.stopping = false;
    state.fatalMessage = '';

    if (batch) {
      state.lastBatch = {
        total: batch.total || 0,
        completed: batch.completed || 0,
        failed: (batch.failed || 0) + extraFailed,
        cancelled: cancelled,
        pending: state.queue.filter(function (item) { return item.status !== 'done' && item.status !== 'error'; }).length,
        duration: Math.max(0, (Date.now() - batch.startedAt) / 1000),
        finishedAt: Date.now(),
        outputDir: batch.outputDir || '',
      };
    }
    state.batch = null;

    if (cancelled) {
      addLog('warn', '已停止下载，剩余番号保留在队列中');
      showToast('已停止，剩余番号保留在队列中');
    } else {
      addLog('error', `下载进程提前结束（代码 ${exitCode == null ? '未知' : exitCode}）：${fallbackError}`);
      showToast(fallbackError, 'is-error');
    }
    renderAll();
  }

  function handleDownloadEvent(event) {
    if (!event || typeof event.type !== 'string') return;

    switch (event.type) {
      case 'batch_start': {
        if (state.batch) {
          state.batch.outputDir = event.outputDir || state.batch.outputDir || '';
        }
        if (event.jmcomicVersion) {
          state.env = {
            status: 'ready',
            version: event.pythonVersion || state.env.version || '未知',
            jmcomicVersion: event.jmcomicVersion,
            label: state.env.label || 'python',
            error: '',
          };
          renderEnvPill();
        }
        if (event.outputDir) addLog('info', `保存目录：${event.outputDir}`);
        break;
      }

      case 'item_start': {
        const item = findItem(event.key);
        state.activeKey = event.key;
        state.scrollToActiveKey = event.key;
        if (state.batch) {
          state.batch.currentIndex = toNumber(event.index, 0);
          state.batch.currentKey = event.key;
        }
        if (item) {
          resetItemForRun(item);
          item.status = 'running';
          item.startedAt = Date.now();
          const position = state.queue.indexOf(item) + 1;
          addLog('info', `开始第 ${toNumber(event.index, position)} 个任务：${formatKey(event)}（队列第 ${position} / ${state.queue.length} 本）`);
        } else {
          addLog('info', `开始下载：${formatKey(event)}`);
        }
        break;
      }

      case 'item_meta': {
        const item = findItem(event.key);
        if (!item) break;
        item.title = event.title || item.title;
        item.author = event.author || item.author;
        item.chaptersTotal = toNumber(event.chapters, item.chaptersTotal);
        item.pagesTotal = toNumber(event.pages, item.pagesTotal);
        item.outputDir = event.outputDir || item.outputDir;
        break;
      }

      case 'progress': {
        const item = findItem(event.key);
        if (!item) break;
        item.pagesDone = toNumber(event.pagesDone, item.pagesDone);
        item.pagesTotal = toNumber(event.pagesTotal, item.pagesTotal);
        item.chaptersDone = toNumber(event.chaptersDone, item.chaptersDone);
        item.chaptersTotal = toNumber(event.chaptersTotal, item.chaptersTotal);
        item.chapterIndex = toNumber(event.chapterIndex, item.chapterIndex);
        item.chapterName = event.chapterName || item.chapterName;
        item.percent = clamp(toNumber(event.percent, item.percent), 0, 100);
        break;
      }

      case 'chapter_start': {
        const item = findItem(event.key);
        if (!item) break;
        item.chapterName = event.name || item.chapterName;
        item.chapterIndex = toNumber(event.chapterIndex, item.chapterIndex);
        item.chaptersTotal = toNumber(event.chapters, item.chaptersTotal);
        break;
      }

      case 'item_done': {
        const item = findItem(event.key);
        if (!item) break;
        item.status = 'done';
        item.percent = 100;
        item.pagesDone = toNumber(event.pagesDone, item.pagesDone);
        item.pagesTotal = toNumber(event.pagesTotal, item.pagesTotal || item.pagesDone);
        item.chaptersDone = toNumber(event.chaptersDone, item.chaptersDone);
        item.chaptersTotal = toNumber(event.chaptersTotal, item.chaptersTotal || item.chaptersDone);
        item.title = event.title || item.title;
        item.author = event.author || item.author;
        item.outputDir = event.outputDir || item.outputDir;
        item.duration = toNumber(event.duration, item.duration);
        item.error = '';
        if (state.activeKey === event.key) state.activeKey = null;
        if (state.batch) state.batch.completed = (state.batch.completed || 0) + 1;
        addLog(
          'success',
          `完成：${formatKey(event)}${item.title ? `《${item.title}》` : ''} · ${item.pagesDone} 页${item.duration ? ` · 用时 ${formatDuration(item.duration)}` : ''}`
        );
        break;
      }

      case 'item_error': {
        const item = findItem(event.key);
        if (!item) break;
        item.status = 'error';
        item.error = event.error || '下载失败';
        item.title = event.title || item.title;
        item.pagesDone = toNumber(event.pagesDone, item.pagesDone);
        item.pagesTotal = toNumber(event.pagesTotal, item.pagesTotal);
        item.chaptersDone = toNumber(event.chaptersDone, item.chaptersDone);
        item.chaptersTotal = toNumber(event.chaptersTotal, item.chaptersTotal);
        item.outputDir = event.outputDir || item.outputDir;
        item.duration = toNumber(event.duration, item.duration);
        item.percent = item.pagesTotal > 0 ? clamp(item.pagesDone * 100 / item.pagesTotal, 0, 100) : 0;
        if (state.activeKey === event.key) state.activeKey = null;
        if (state.batch) state.batch.failed = (state.batch.failed || 0) + 1;
        // worker 会紧接着发送一条 level=error 的 log 事件，这里不重复记日志。
        break;
      }

      case 'item_cancelled': {
        const item = findItem(event.key);
        if (!item) break;
        item.status = 'cancelled';
        item.error = '';
        item.title = event.title || item.title;
        item.pagesDone = toNumber(event.pagesDone, item.pagesDone);
        item.pagesTotal = toNumber(event.pagesTotal, item.pagesTotal);
        item.outputDir = event.outputDir || item.outputDir;
        item.duration = toNumber(event.duration, item.duration);
        item.percent = item.pagesTotal > 0 ? clamp(item.pagesDone * 100 / item.pagesTotal, 0, 100) : 0;
        if (state.activeKey === event.key) state.activeKey = null;
        addLog('warn', `已取消：${formatKey(event)}（已下载的页面会保留，下次可续传）`);
        break;
      }

      case 'batch_done': {
        handleBatchDone(event);
        return;
      }

      case 'log': {
        addLog(normalizeLevel(event.level), event.message || '', event.ts);
        break;
      }

      case 'fatal': {
        state.fatalMessage = event.message || '下载进程发生错误';
        addLog('error', `运行失败：${state.fatalMessage}`);
        break;
      }

      default:
        break;
    }

    scheduleRender();
  }

  // -------------------------------------------------------------------------
  // 事件绑定与初始化
  // -------------------------------------------------------------------------

  function bindUi() {
    els.idInput.addEventListener('input', syncQueueFromText);
    els.idInput.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        startDownload();
      }
    });

    els.chooseDirBtn.addEventListener('click', chooseDirectory);
    els.openDirBtn.addEventListener('click', function () { openOutputFolder(); });
    els.startBtn.addEventListener('click', startDownload);
    els.stopBtn.addEventListener('click', stopDownload);
    els.clearInputBtn.addEventListener('click', clearInput);
    els.clearDoneBtn.addEventListener('click', clearDone);

    els.tabQueue.addEventListener('click', function () { switchTab('queue'); });
    els.tabLogs.addEventListener('click', function () { switchTab('logs'); });

    els.queueView.addEventListener('click', handleQueueAction);
    els.hero.addEventListener('click', handleHeroAction);

    els.envPill.addEventListener('click', function () {
      if (state.running || state.env.status === 'checking') return;
      checkEnvironment(true);
    });

    els.repoLink.addEventListener('click', function () {
      window.jmApp.openRepo().catch(function () {});
    });

    [els.formatSelect, els.photoThreadsSelect, els.imageThreadsSelect, els.retriesSelect].forEach(function (select) {
      select.addEventListener('change', function () {
        renderAdvancedSummary();
        savePrefs();
        scheduleRender();
      });
    });
    els.proxyInput.addEventListener('input', savePrefs);
    window.addEventListener('beforeunload', savePrefs);
  }

  function cacheElements() {
    const ids = [
      'envPill', 'envText', 'idInput', 'inputStat', 'inputHint', 'outputDir', 'chooseDirBtn', 'openDirBtn',
      'formatSelect', 'photoThreadsSelect', 'imageThreadsSelect', 'retriesSelect', 'proxyInput', 'advancedBox',
      'advancedSummary', 'startBtn', 'startIcon', 'startBtnText', 'stopBtn', 'stopBtnText', 'clearInputBtn',
      'hero', 'tabQueue', 'tabLogs', 'queueCount', 'logCount', 'queueSummary', 'clearDoneBtn', 'queueView',
      'logsView', 'toast', 'repoLink',
    ];
    els = {};
    ids.forEach(function (id) { els[id] = document.getElementById(id); });
  }

  async function init() {
    cacheElements();
    bindUi();

    window.jmApp.onDownloadEvent(handleDownloadEvent);
    window.jmApp.onDownloadExit(handleDownloadExit);

    const stored = loadStoredPrefs() || {};
    let defaults = {};
    try {
      defaults = (await window.jmApp.getDefaults()) || {};
    } catch (_) {
      defaults = {};
    }
    state.defaults = defaults;

    els.outputDir.value = stored.outputDir || defaults.defaultOutputDir || '';
    els.formatSelect.value = ['original', 'jpg', 'png', 'webp'].indexOf(stored.format) >= 0 ? stored.format : 'original';
    setSelectIfOption(els.imageThreadsSelect, stored.imageThreads, '12');
    setSelectIfOption(els.photoThreadsSelect, stored.photoThreads, '1');
    setSelectIfOption(els.retriesSelect, stored.retries, '5');
    els.proxyInput.value = typeof stored.proxy === 'string' ? stored.proxy : '';
    els.idInput.value = typeof stored.inputText === 'string' ? stored.inputText : '';

    renderAdvancedSummary();
    syncQueueFromText();
    await checkEnvironment(false);

    window.setInterval(function () {
      if (state.running) renderHero();
    }, 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
