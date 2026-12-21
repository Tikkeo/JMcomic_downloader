'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  shell,
} = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const APP_NAME = 'JMComic 番号下载器';
const REPO_URL = 'https://github.com/hect0x7/JMComic-Crawler-Python';

app.setName(APP_NAME);

// APP_ROOT 是页面与 preload 所在位置（打包后在 app.asar 内）；
// RESOURCE_ROOT 是 worker、vendor、图标等额外资源所在位置（打包后在 resources 目录）。
const APP_ROOT = app.isPackaged ? app.getAppPath() : path.join(__dirname, '..');
const RESOURCE_ROOT = app.isPackaged ? process.resourcesPath : APP_ROOT;
const WORKER_SCRIPT = path.join(RESOURCE_ROOT, 'worker', 'downloader.py');

let mainWindow = null;
let activeJob = null;
let pythonCache = null;

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function getVendorDir() {
  return path.resolve(process.env.JMC_VENDOR_DIR || path.join(RESOURCE_ROOT, 'vendor'));
}

function isAllowedExternal(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith('/hect0x7/JMComic-Crawler-Python')
    );
  } catch (_) {
    return false;
  }
}

function clampInt(value, fallback, min, max) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function childEnv(extra = {}) {
  return {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
    JMC_VENDOR_DIR: getVendorDir(),
    ...extra,
  };
}

function sendToWindow(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, payload);
  }
}

function logWindow(level, message) {
  sendToWindow('download:event', {
    type: 'log',
    level,
    message: String(message),
    ts: Date.now() / 1000,
  });
}

// 让配置/缓存等用户数据落在可写的位置：
// 优先 JMC_USER_DATA_DIR → 便携版 exe 同级目录 → 打包后 exe 同级 data → 开发时项目内 .userdata，
// 都不可写时退回 Electron 默认目录。
function configureUserDataDir() {
  const candidates = [];
  if (process.env.JMC_USER_DATA_DIR) {
    candidates.push(path.resolve(process.env.JMC_USER_DATA_DIR));
  }
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    candidates.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'JMComic-data'));
  } else if (app.isPackaged) {
    candidates.push(path.join(path.dirname(app.getPath('exe')), 'data'));
  } else {
    candidates.push(path.join(RESOURCE_ROOT, '.userdata'));
  }

  for (const candidate of new Set(candidates)) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      const probe = path.join(candidate, `.write-test-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      app.setPath('userData', candidate);
      // sessionData 不一定会跟随 userData 变化，显式设置以把 Chromium 缓存也放进同一目录。
      try { app.setPath('sessionData', candidate); } catch (_) { /* ignore */ }
      return candidate;
    } catch (_) {
      /* 尝试下一个位置 */
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Python 环境探测
// ---------------------------------------------------------------------------

function pythonCandidates() {
  const candidates = [];
  const add = (cmd, args, label) => {
    if (!cmd) return;
    const key = `${cmd}|${args.join(' ')}`;
    if (candidates.some((item) => item.key === key)) return;
    candidates.push({ key, cmd, args, label });
  };

  if (process.env.JMC_PYTHON) {
    add(process.env.JMC_PYTHON, [], 'JMC_PYTHON');
  }

  const venvPython =
    process.platform === 'win32'
      ? path.join(RESOURCE_ROOT, '.venv', 'Scripts', 'python.exe')
      : path.join(RESOURCE_ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(venvPython)) add(venvPython, [], '.venv');

  const bundledPython =
    process.platform === 'win32'
      ? path.join(RESOURCE_ROOT, 'vendor', 'python', 'python.exe')
      : path.join(RESOURCE_ROOT, 'vendor', 'python', 'bin', 'python3');
  if (fs.existsSync(bundledPython)) add(bundledPython, [], 'vendor/python');

  if (process.platform === 'win32') {
    add('python', [], 'python');
    add('py', ['-3.14'], 'py -3.14');
    add('py', ['-3'], 'py -3');
  } else {
    add('python3', [], 'python3');
    add('python', [], 'python');
  }
  return candidates;
}

function probePython(candidate) {
  const vendor = getVendorDir();
  const code = [
    'import sys, json, platform',
    `sys.path.insert(0, ${JSON.stringify(vendor)})`,
    // jmcomic 自身会导入 curl_cffi / PIL / Crypto / yaml，能成功导入它即说明运行依赖齐全。
    'import jmcomic',
    'print("JMC_OK:" + json.dumps({"python": platform.python_version(), "jmcomic": str(getattr(jmcomic, "__version__", ""))}))',
  ].join('\n');

  const result = spawnSync(candidate.cmd, [...candidate.args, '-c', code], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
    env: childEnv(),
  });

  if (result.error || result.status !== 0) {
    const rawError = result.error
      ? result.error.message
      : String(result.stderr || result.stdout || `exit ${result.status}`).trim().split(/\r?\n/).pop();
    return { ok: false, error: rawError || 'Python 无法启动' };
  }

  const line = String(result.stdout || '')
    .split(/\r?\n/)
    .find((item) => item.startsWith('JMC_OK:'));
  if (!line) return { ok: false, error: 'Python 启动成功，但没有返回预期的检测结果' };

  try {
    const info = JSON.parse(line.slice('JMC_OK:'.length));
    return {
      ok: true,
      version: info.python,
      jmcomicVersion: info.jmcomic,
    };
  } catch (_) {
    return { ok: false, error: '无法解析 Python 环境检测结果' };
  }
}

function resolvePython(force = false) {
  if (pythonCache && !force) return pythonCache;

  const failures = [];
  for (const candidate of pythonCandidates()) {
    // 绝对路径候选（.venv / vendor / JMC_PYTHON）不存在时直接跳过，避免无谓等待。
    if (path.isAbsolute(candidate.cmd) && !fs.existsSync(candidate.cmd)) {
      failures.push({ label: candidate.label, error: '文件不存在' });
      continue;
    }
    const probe = probePython(candidate);
    if (probe.ok) {
      pythonCache = {
        ok: true,
        python: { cmd: candidate.cmd, args: candidate.args, label: candidate.label },
        version: probe.version,
        jmcomicVersion: probe.jmcomicVersion,
      };
      return pythonCache;
    }
    failures.push({ label: candidate.label, error: probe.error });
  }

  pythonCache = {
    ok: false,
    error:
      '没有找到可用的 Python 3.14 环境（需要 jmcomic 及其依赖）。请先运行“安装依赖.cmd”，或确认已安装 Python 3.14 并执行过 pip install -r requirements.txt。',
    failures,
  };
  return pythonCache;
}

function publicEnvInfo(info) {
  if (!info.ok) return info;
  return {
    ok: true,
    version: info.version,
    jmcomicVersion: info.jmcomicVersion,
    label: info.python.label,
  };
}

// ---------------------------------------------------------------------------
// 下载任务
// ---------------------------------------------------------------------------

function normalizeStartPayload(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('请求格式不正确');

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) throw new Error('番号列表为空');
  if (rawItems.length > 1000) throw new Error('单次最多下载 1000 个番号，请分批进行');

  const items = [];
  const seen = new Set();
  for (const raw of rawItems) {
    const id = String(raw && raw.id != null ? raw.id : '').trim();
    const type = String(raw && raw.type ? raw.type : 'album').trim().toLowerCase();
    if (!/^\d{1,20}$/.test(id)) throw new Error(`无效番号：${id || '(空)'}`);
    if (type !== 'album' && type !== 'photo') throw new Error(`无效类型：${type}`);
    const normalizedId = id.replace(/^0+(?=\d)/, '');
    const key = `${type}:${normalizedId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ id: normalizedId, type });
  }
  if (items.length === 0) throw new Error('番号列表为空');

  const outputDirRaw = String(payload.outputDir || '').trim();
  if (!outputDirRaw) throw new Error('还没有选择保存目录');
  if (outputDirRaw.includes('\0')) throw new Error('保存目录不合法');
  const outputDir = path.resolve(outputDirRaw);

  const options = payload.options && typeof payload.options === 'object' ? payload.options : {};
  const formats = ['original', 'jpg', 'png', 'webp'];
  const format = formats.includes(String(options.format)) ? String(options.format) : 'original';
  const proxy = typeof options.proxy === 'string' ? options.proxy.trim().slice(0, 500) : '';

  return {
    items,
    outputDir,
    options: {
      format,
      imageThreads: clampInt(options.imageThreads, 12, 1, 32),
      photoThreads: clampInt(options.photoThreads, 1, 1, 8),
      retries: clampInt(options.retries, 5, 0, 20),
      proxy,
    },
  };
}

function finalizeJob(job, exitInfo) {
  if (job.finalized) return;
  job.finalized = true;
  clearTimeout(job.killTimer);
  clearTimeout(job.forceKillTimer);
  if (activeJob === job) activeJob = null;

  Promise.resolve()
    .then(() => fsp.unlink(job.requestPath))
    .catch(() => {});

  sendToWindow('download:exit', exitInfo);
}

function attachJobStreams(job) {
  const { child } = job;

  child.stdin.on('error', () => {
    // 子进程已退出时写入 cancel 可能触发 EPIPE，这里忽略即可。
  });

  const stdout = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  stdout.on('line', (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let event;
    try {
      event = JSON.parse(line);
    } catch (_) {
      logWindow('stderr', line);
      return;
    }
    if (!event || typeof event.type !== 'string') {
      logWindow('stderr', line);
      return;
    }
    sendToWindow('download:event', event);
  });

  const stderr = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
  stderr.on('line', (rawLine) => {
    const line = rawLine.trimEnd();
    if (!line.trim()) return;
    logWindow('stderr', line.length > 3000 ? `${line.slice(0, 3000)}…` : line);
  });

  child.on('error', (error) => {
    logWindow('error', `无法启动下载进程：${error.message}`);
    finalizeJob(job, { code: -1, signal: null, error: error.message, cancelled: job.cancelling });
  });

  child.on('close', (code, signal) => {
    job.exited = true;
    finalizeJob(job, { code, signal, cancelled: job.cancelling });
  });
}

async function startDownload(event, payload) {
  if (activeJob) {
    return { ok: false, error: '已有下载任务正在进行，请先等待它结束或停止它' };
  }

  let request;
  try {
    request = normalizeStartPayload(payload);
  } catch (error) {
    return { ok: false, error: error.message };
  }

  const python = resolvePython(false);
  if (!python.ok) return { ok: false, error: python.error };

  try {
    await fsp.mkdir(request.outputDir, { recursive: true });
  } catch (error) {
    return { ok: false, error: `无法创建保存目录：${error.message}` };
  }

  // 任务文件放在应用自己的数据目录（而不是系统临时目录），避免某些环境下临时目录不可写。
  const runtimeDir = process.env.JMC_RUNTIME_DIR
    ? path.resolve(process.env.JMC_RUNTIME_DIR)
    : path.join(app.getPath('userData'), 'requests');
  const requestDir = runtimeDir;
  const requestPath = path.join(requestDir, `request-${Date.now()}-${crypto.randomUUID()}.json`);
  try {
    await fsp.mkdir(requestDir, { recursive: true });
    await fsp.writeFile(requestPath, JSON.stringify(request), 'utf8');
  } catch (error) {
    return { ok: false, error: `无法写入临时任务文件：${error.message}` };
  }

  let child;
  try {
    child = spawn(python.python.cmd, [...python.python.args, WORKER_SCRIPT, '--request', requestPath], {
      cwd: RESOURCE_ROOT,
      env: childEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    fsp.unlink(requestPath).catch(() => {});
    return { ok: false, error: `无法启动下载进程：${error.message}` };
  }

  const job = {
    child,
    sender: event.sender,
    requestPath,
    cancelling: false,
    exited: false,
    finalized: false,
    killTimer: null,
    forceKillTimer: null,
  };
  activeJob = job;
  attachJobStreams(job);

  return { ok: true, pid: child.pid };
}

function stopDownload() {
  const job = activeJob;
  if (!job) return { ok: false, error: '当前没有正在运行的下载任务' };
  if (job.cancelling) return { ok: true, alreadyStopping: true };

  job.cancelling = true;
  try {
    job.child.stdin.write('cancel\n');
  } catch (_) {
    /* 进程已退出时由 close 事件收尾 */
  }

  // 正常情况下 worker 会优雅地停止当前页并退出；超时后才强制结束进程。
  job.killTimer = setTimeout(() => {
    if (activeJob !== job || job.exited) return;
    logWindow('warn', '下载进程没有及时响应停止请求，正在强制结束…');
    try {
      job.child.kill();
    } catch (_) {
      /* ignore */
    }
    job.forceKillTimer = setTimeout(() => {
      if (activeJob !== job || job.exited) return;
      try {
        job.child.kill('SIGKILL');
      } catch (_) {
        /* ignore */
      }
    }, 3000);
  }, 10000);

  return { ok: true };
}

// ---------------------------------------------------------------------------
// 窗口、菜单与 IPC
// ---------------------------------------------------------------------------

function createMenu() {
  const template = [
    {
      label: '应用',
      submenu: [{ label: '退出', role: 'quit' }],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '重置缩放', role: 'resetZoom' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const iconPath = path.join(RESOURCE_ROOT, 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 850,
    minWidth: 1020,
    minHeight: 720,
    show: false,
    backgroundColor: '#0d0f16',
    title: APP_NAME,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.loadFile(path.join(APP_ROOT, 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (isAllowedExternal(url)) shell.openExternal(url);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (activeJob && !activeJob.exited) {
      try {
        activeJob.child.kill();
      } catch (_) {
        /* ignore */
      }
    }
  });
}

function registerIpc() {
  ipcMain.handle('app:defaults', () => ({
    defaultOutputDir: process.env.JMC_DEFAULT_OUTPUT_DIR
      ? path.resolve(process.env.JMC_DEFAULT_OUTPUT_DIR)
      : path.join(app.getPath('downloads'), 'JMComic'),
    platform: process.platform,
    version: app.getVersion(),
  }));

  ipcMain.handle('env:check', (_event, options) => {
    const force = Boolean(options && options.force);
    return publicEnvInfo(resolvePython(force));
  });

  ipcMain.handle('dialog:chooseFolder', async (_event, current) => {
    const defaultPath =
      typeof current === 'string' && current.trim()
        ? current.trim()
        : path.join(app.getPath('downloads'), 'JMComic');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择保存目录',
      defaultPath,
      buttonLabel: '选择这个文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('shell:openFolder', async (_event, folder) => {
    if (typeof folder !== 'string' || !folder.trim()) {
      return { ok: false, error: '目录为空' };
    }
    try {
      const target = path.resolve(folder.trim());
      await fsp.mkdir(target, { recursive: true });
      const error = await shell.openPath(target);
      return error ? { ok: false, error } : { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('shell:openRepo', async () => {
    try {
      await shell.openExternal(REPO_URL);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('download:start', startDownload);
  ipcMain.handle('download:stop', () => stopDownload());
}

// ---------------------------------------------------------------------------
// 应用生命周期
// ---------------------------------------------------------------------------

configureUserDataDir();

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    createMenu();
    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    if (activeJob && !activeJob.exited) {
      try {
        activeJob.child.stdin.write('cancel\n');
        activeJob.child.kill();
      } catch (_) {
        /* ignore */
      }
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
