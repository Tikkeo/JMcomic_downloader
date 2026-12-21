/*
 * 真实 Electron 窗口里的端到端冒烟测试（使用假 jmcomic，不访问网络）。
 * 运行：npm run test:e2e
 *
 * 覆盖：环境检测 → 输入番号 → 按序下载（含失败续跑）→ 重试失败项 → 停止与继续 → 日志。
 */
import { chromium } from 'playwright-core';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_VENDOR = path.join(ROOT, 'tests', 'fake_vendor');
const stamp = Date.now();
const outputDir = path.join(ROOT, '.tmp', `e2e-out-${stamp}`);
const shotDir = path.join(ROOT, '.tmp', 'e2e-shots');
fs.mkdirSync(shotDir, { recursive: true });

let handle = null;
let activePage = null;
let failed = false;

function log(step) {
  console.log(`[e2e] ${step}`);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function launchApp() {
  const port = 9400 + Math.floor(Math.random() * 400);
  const profileDir = path.join(ROOT, '.tmp', `e2e-profile-${stamp}`);
  fs.rmSync(profileDir, { recursive: true, force: true });

  const childEnv = {
    ...process.env,
    JMC_VENDOR_DIR: FAKE_VENDOR,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    JMC_FAKE_DELAY: '0.12',
    JMC_DEFAULT_OUTPUT_DIR: outputDir,
    JMC_RUNTIME_DIR: path.join(ROOT, '.tmp', `e2e-runtime-${stamp}`),
    JMC_USER_DATA_DIR: path.join(ROOT, '.tmp', `e2e-profile-${stamp}`),
  };
  // 某些宿主环境（例如基于 Electron 的 IDE / DSH）会设置它，导致 Electron 以 Node 模式运行。
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(electronPath, [
    ROOT,
    // 某些宿主环境（例如当前 DSH 沙箱）无法初始化 Chromium 沙箱，Electron 会在启动瞬间以
    // 0x80000003 退出；测试里显式使用兼容参数。普通桌面环境由 scripts/start.cjs 自动选择。
    '--no-sandbox',
    `--remote-debugging-port=${port}`,
  ], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  // 等待远程调试端口就绪
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Electron 进程提前退出（code ${child.exitCode}）。\nstderr:\n${stderr.slice(-2000)}\nstdout:\n${stdout.slice(-1000)}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch (_) {
      /* 端口还没就绪 */
    }
    await delay(200);
  }
  if (!ready) {
    try { child.kill(); } catch (_) {}
    throw new Error(`Electron 远程调试端口在 30 秒内没有就绪。\nstderr:\n${stderr.slice(-2000)}\nstdout:\n${stdout.slice(-1000)}`);
  }

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 20000 });
  let page = null;
  const pageDeadline = Date.now() + 15000;
  while (Date.now() < pageDeadline && !page) {
    for (const context of browser.contexts()) {
      for (const candidate of context.pages()) {
        if (candidate.url().includes('index.html')) {
          page = candidate;
          break;
        }
      }
      if (page) break;
    }
    if (!page) await delay(200);
  }
  if (!page) {
    throw new Error(`没有找到应用页面。\nstderr:\n${stderr.slice(-2000)}\nstdout:\n${stdout.slice(-1000)}`);
  }

  handle = { child, browser, page, profileDir, getStderr: () => stderr };
  return handle;
}

async function closeApp() {
  if (!handle) return;
  const { browser, child, profileDir } = handle;
  handle = null;
  try {
    await browser.close();
  } catch (_) {
    /* ignore */
  }
  const exited = await Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    delay(3000).then(() => false),
  ]);
  if (!exited && child.exitCode === null) {
    try { child.kill(); } catch (_) {}
    await delay(800);
    if (process.platform === 'win32' && child.exitCode === null && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    }
  }
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
}

async function waitForEnvReady(page) {
  await page.waitForFunction(() => {
    const pill = document.getElementById('envPill');
    return pill && pill.classList.contains('is-ready');
  }, null, { timeout: 30000 });
}

async function queueSnapshot(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.queue-item')).map((node) => ({
    key: node.dataset.key,
    status: Array.from(node.classList).find((name) => name.startsWith('is-')) || '',
    id: node.querySelector('.q-id')?.textContent || '',
    badge: node.querySelector('.status-badge')?.textContent || '',
    title: node.querySelector('.q-title')?.textContent || '',
  })));
}

async function waitForSummary(page, titleIncludes, timeout = 20000) {
  await page.waitForFunction((text) => {
    const seal = document.querySelector('.hero-seal');
    const title = document.querySelector('.hero-title');
    return Boolean(seal && title && title.textContent.includes(text));
  }, titleIncludes, { timeout });
}

try {
  log('启动 Electron 应用');
  const launched = await launchApp();
  const page = launched.page;
  activePage = page;
  const consoleErrors = [];
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`console: ${message.text()}`);
  });

  await page.waitForLoadState('domcontentloaded');
  await waitForEnvReady(page);
  assert.equal(await page.title(), 'JMComic 番号下载器');
  assert.equal(await page.evaluate(() => typeof window.jmApp), 'object');
  log('环境检测通过：' + (await page.textContent('#envText')));
  assert.equal(await page.inputValue('#outputDir'), outputDir);

  // ---------- 第一轮：按序下载，失败后继续 ----------
  log('输入番号并核对实时解析');
  await page.fill('#idInput', '101\np202\n404\nJM303\n101\n无法识别的一行');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 4);
  let queue = await queueSnapshot(page);
  assert.deepEqual(queue.map((item) => item.key), ['album:101', 'photo:202', 'album:404', 'album:303']);
  assert.equal(await page.textContent('#inputStat'), '4 个番号');
  assert.match(await page.textContent('#inputHint'), /已忽略 1 行/);
  assert.match(await page.textContent('#inputHint'), /合并了 1 个重复项/);
  assert.equal(await page.textContent('#queueCount'), '4');
  assert.match(await page.textContent('.hero-title'), /4 本已在队列里/);
  await page.screenshot({ path: path.join(shotDir, '01-idle.png') });

  log('开始下载（预计 3 完成 / 1 失败）');
  await page.click('#startBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item.is-running').length === 1);
  await page.screenshot({ path: path.join(shotDir, '02-running.png') });
  await waitForSummary(page, '这一轮结束啦');

  queue = await queueSnapshot(page);
  assert.deepEqual(queue.map((item) => item.status), ['is-done', 'is-done', 'is-error', 'is-done']);
  assert.match(queue[2].title, /番号不存在或已失效/);
  assert.match(await page.textContent('.hero-title'), /需要再试一次/);
  assert.equal(await page.textContent('#startBtnText'), '重试未完成 1 本');
  assert.equal(await page.isDisabled('#startBtn'), false);
  assert.equal(await page.isEnabled('#clearDoneBtn'), true);
  const summaryText = await page.textContent('.hero-stats');
  assert.match(summaryText, /3完成/);
  assert.match(summaryText, /1失败/);
  await page.screenshot({ path: path.join(shotDir, '03-finished-with-failure.png') });

  log('重新排队失败的番号并重试');
  await page.click('.queue-item[data-key="album:404"] .q-action');
  queue = await queueSnapshot(page);
  assert.deepEqual(queue.map((item) => item.status), ['is-done', 'is-done', 'is-pending', 'is-done']);
  assert.match(await page.textContent('.hero-title'), /1 本已在队列里/);
  assert.equal(await page.textContent('#startBtnText'), '继续下载剩余 1 本');
  await page.click('#startBtn');
  // 404 在假下载器里会立刻失败，来不及观察到 running 状态，直接等这一轮结束。
  await waitForSummary(page, '这一轮结束啦');
  queue = await queueSnapshot(page);
  assert.equal(queue.filter((item) => item.status === 'is-done').length, 3);
  assert.equal(queue.filter((item) => item.status === 'is-error').length, 1);

  // ---------- 第二轮：停止与继续 ----------
  log('清空输入，测试停止与续传');
  await page.click('#clearInputBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 0);
  assert.equal(await page.textContent('#startBtnText'), '开始按序下载');
  assert.equal(await page.isDisabled('#startBtn'), true);
  assert.match(await page.textContent('.hero-title'), /把番号交给队列/);

  await page.fill('#idInput', '101\n303');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 2);
  await page.click('#startBtn');
  await page.waitForSelector('.queue-item.is-running');
  await page.waitForFunction(() => {
    const item = document.querySelector('.queue-item.is-running');
    const percent = item ? item.querySelector('.q-foot span:last-child')?.textContent || '' : '';
    return percent !== '—' && percent !== '0%';
  }, null, { timeout: 5000 });
  await page.screenshot({ path: path.join(shotDir, '04-running-progress.png') });
  await page.click('#stopBtn');
  await page.waitForFunction(() => document.querySelector('.hero-seal.is-cancelled'), null, { timeout: 15000 });
  await waitForSummary(page, '已停下');
  queue = await queueSnapshot(page);
  assert.equal(queue[0].status, 'is-cancelled');
  assert.equal(queue[1].status, 'is-pending');
  assert.match(await page.textContent('.hero-title'), /已停下/);
  assert.equal(await page.textContent('#startBtnText'), '继续下载剩余 2 本');
  await page.screenshot({ path: path.join(shotDir, '05-cancelled.png') });

  log('继续下载剩余番号并等待全部完成');
  await page.click('#startBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item.is-running').length === 1);
  await waitForSummary(page, '这一轮都下载完成啦');
  queue = await queueSnapshot(page);
  assert.deepEqual(queue.map((item) => item.status), ['is-done', 'is-done']);
  assert.equal(await page.textContent('#startBtnText'), '全部下载完成');
  assert.equal(await page.isDisabled('#startBtn'), true);
  assert.match(await page.textContent('.hero-stats'), /2完成/);
  await page.screenshot({ path: path.join(shotDir, '06-all-done.png') });

  // ---------- 日志标签页 ----------
  log('检查运行日志标签页');
  await page.click('#tabLogs');
  await page.waitForSelector('#logsView:not([hidden]) .log-line');
  const logCount = await page.locator('#logsView .log-line').count();
  assert.ok(logCount >= 10, `日志条数偏少：${logCount}`);
  const logText = await page.textContent('#logsView');
  assert.match(logText, /运行环境就绪/);
  assert.match(logText, /开始批量下载/);
  assert.match(logText, /番号不存在或已失效/);
  assert.match(logText, /已停止/);
  assert.match(logText, /全部完成/);
  await page.screenshot({ path: path.join(shotDir, '07-logs.png') });

  await page.click('#tabQueue');
  await page.waitForSelector('#queueView:not([hidden]) .queue-item');

  // ---------- 清除已完成 ----------
  log('清除已完成项');
  await page.click('#clearDoneBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 0);
  assert.equal(await page.inputValue('#idInput'), '');
  assert.match(await page.textContent('.hero-title'), /把番号交给队列/);

  assert.deepEqual(consoleErrors, [], `页面出现错误：\n${consoleErrors.join('\n')}`);

  // 持久化：重新加载后设置仍然存在
  await page.fill('#idInput', '777');
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 1);
  await page.waitForTimeout(120);
  await page.reload();
  await waitForEnvReady(page);
  assert.equal(await page.inputValue('#outputDir'), outputDir);
  assert.equal(await page.inputValue('#idInput'), '777');
  assert.equal(await page.locator('.queue-item').count(), 1);

  log(`全部通过。截图目录：${shotDir}`);
} catch (error) {
  failed = true;
  console.error('[e2e] 失败：', error);
  if (activePage) {
    try {
      await activePage.screenshot({ path: path.join(shotDir, 'failure.png') });
      const debug = await activePage.evaluate(() => ({
        env: document.getElementById('envPill')?.className + ' | ' + document.getElementById('envText')?.textContent,
        start: document.getElementById('startBtnText')?.textContent + ' | disabled=' + document.getElementById('startBtn')?.disabled,
        hero: document.getElementById('hero')?.innerText,
        heroHtml: document.getElementById('hero')?.innerHTML.slice(0, 500),
        queue: Array.from(document.querySelectorAll('.queue-item')).map((n) => n.className + ' :: ' + n.innerText.replace(/\s+/g, ' ')),
        toast: document.getElementById('toast')?.textContent,
      }));
      console.error('[e2e] 页面状态：\n' + JSON.stringify(debug, null, 2));
    } catch (debugError) {
      console.error('[e2e] 无法读取页面状态：', debugError.message);
    }
  }
  if (handle && handle.getStderr()) {
    console.error('[e2e] Electron stderr 末尾：\n' + handle.getStderr().slice(-2000));
  }
  process.exitCode = 1;
} finally {
  try {
    await closeApp();
  } catch (error) {
    console.error('[e2e] 关闭应用失败：', error.message);
  }
}

if (!failed) {
  // 保持进程干净退出（Electron 子进程可能需要一点时间回收）
  setTimeout(() => process.exit(0), 200);
}
