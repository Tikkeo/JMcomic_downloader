#!/usr/bin/env node
'use strict';

/*
 * 智能启动器：
 * 1. 清掉可能存在的 ELECTRON_RUN_AS_NODE（某些 Electron IDE / 沙箱宿主的残留变量）。
 * 2. 如果 Electron 运行时缺失，自动运行 electron/install.js 补齐。
 * 3. 先按默认安全模式启动；如果 Chromium 沙箱在当前环境初始化失败（启动瞬间崩溃），
 *    自动用 --no-sandbox 兼容模式重试一次。
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const electronDir = path.join(ROOT, 'node_modules', 'electron');

function fail(message) {
  console.error(`\n[启动器] ${message}\n`);
  process.exit(1);
}

function resolveElectronExe() {
  try {
    const relative = fs.readFileSync(path.join(electronDir, 'path.txt'), 'utf8').trim();
    const exe = path.join(electronDir, 'dist', relative);
    return fs.existsSync(exe) ? exe : null;
  } catch (_) {
    return null;
  }
}

if (!fs.existsSync(path.join(electronDir, 'package.json'))) {
  fail('还没有安装 Node 依赖。请先双击“安装依赖.cmd”，或在本目录运行：npm install');
}

let electronExe = resolveElectronExe();
if (!electronExe) {
  console.log('[启动器] 正在补齐 Electron 运行时，首次下载可能需要一两分钟…');
  const installResult = spawnSync(process.execPath, [path.join(electronDir, 'install.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    },
    stdio: 'inherit',
  });
  electronExe = resolveElectronExe();
  if (installResult.status !== 0 || !electronExe) {
    fail('Electron 运行时下载失败。请检查网络后重试，也可以设置环境变量 ELECTRON_MIRROR 指向可用镜像。');
  }
}

function launch(extraArgs) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(electronExe, [ROOT, ...extraArgs], {
      cwd: ROOT,
      env,
      stdio: 'inherit',
    });

    let settled = false;
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      resolve({ code: -1, error });
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({ code: code == null ? -1 : code, signal });
    });
  });
}

(async () => {
  if (process.env.JMC_NO_SANDBOX === '1') {
    const result = await launch(['--no-sandbox']);
    process.exit(result.code || 0);
  }

  const startedAt = Date.now();
  const first = await launch([]);
  if (first.code === 0) process.exit(0);
  if (first.error) fail(`无法启动 Electron：${first.error.message}`);

  // Chromium 沙箱初始化失败时，进程会在启动瞬间以 0x80000003 等异常码退出。
  const quickCrash = Date.now() - startedAt < 8000;
  if (!quickCrash) process.exit(first.code || 0);

  console.warn('\n[启动器] 当前环境无法初始化 Chromium 默认沙箱，正在切换兼容模式重新启动…');
  console.warn('[启动器] 如果窗口能正常打开，这条提示只影响本次启动。\n');
  const second = await launch(['--no-sandbox']);
  process.exit(second.code || 0);
})();
