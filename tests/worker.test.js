'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WORKER = path.join(ROOT, 'worker', 'downloader.py');
const FAKE_VENDOR = path.join(__dirname, 'fake_vendor');
const BUNDLED_PYTHON = path.join(
  ROOT,
  'vendor',
  'python',
  process.platform === 'win32' ? 'python.exe' : path.join('bin', 'python3')
);
const PYTHON = process.env.JMC_PYTHON || (fs.existsSync(BUNDLED_PYTHON) ? BUNDLED_PYTHON : (process.platform === 'win32' ? 'python' : 'python3'));

function makeTempDir() {
  const base = path.join(ROOT, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, 'worker-test-'));
}

/**
 * 启动 worker，收集 JSON 事件。onEvent 可在运行中向 stdin 写命令。
 */
function runWorker({ items, outputDir, options = {}, env = {}, onEvent }) {
  return new Promise((resolve, reject) => {
    const tempDir = makeTempDir();
    const requestPath = path.join(tempDir, 'request.json');
    fs.writeFileSync(requestPath, JSON.stringify({ items, outputDir, options }), 'utf8');

    const child = spawn(PYTHON, [WORKER, '--request', requestPath], {
      cwd: ROOT,
      env: {
        ...process.env,
        JMC_VENDOR_DIR: FAKE_VENDOR,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        JMC_FAKE_DELAY: '0.002',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const events = [];
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`worker 超时。已收到事件：${JSON.stringify(events.map((e) => e.type))}`));
    }, 15000);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch (error) {
          reject(new Error(`stdout 出现非 JSON 行：${line}`));
          return;
        }
        events.push(event);
        if (onEvent) onEvent(event, child);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (_) {
        /* 清理失败不影响断言 */
      }
      resolve({ code, events, stdout, stderr });
    });
  });
}

test('按输入顺序逐本下载，失败后继续处理后面的番号', async () => {
  const tempDir = makeTempDir();
  try {
    const outputDir = path.join(tempDir, 'out');
    const result = await runWorker({
      items: [
        { type: 'album', id: '101' },
        { type: 'photo', id: '202' },
        { type: 'album', id: '404' },
        { type: 'album', id: '303' },
      ],
      outputDir,
      options: { format: 'png', imageThreads: 4, photoThreads: 1, retries: 2 },
    });

    assert.equal(result.code, 0, result.stderr);
    const starts = result.events.filter((e) => e.type === 'item_start').map((e) => e.key);
    assert.deepEqual(starts, ['album:101', 'photo:202', 'album:404', 'album:303']);

    const types = result.events.map((e) => e.type);
    for (const type of ['batch_start', 'item_start', 'item_meta', 'chapter_start', 'progress', 'item_done', 'item_error', 'batch_done']) {
      assert.ok(types.includes(type), `缺少事件 ${type}`);
    }

    const done = result.events.filter((e) => e.type === 'item_done');
    assert.deepEqual(done.map((e) => e.key), ['album:101', 'photo:202', 'album:303']);
    assert.deepEqual(done.map((e) => e.pagesDone), [6, 3, 6]);
    assert.deepEqual(done.map((e) => e.chaptersDone), [2, 1, 2]);
    assert.equal(done[0].title, '测试本子 101');
    assert.equal(done[0].author, '测试作者A, 测试作者B');

    const failed = result.events.filter((e) => e.type === 'item_error');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].key, 'album:404');
    assert.match(failed[0].error, /番号不存在或已失效/);
    assert.equal(failed[0].errorType, 'MissingAlbumPhotoException');

    // 按顺序逐个开始，且上一本结束后才开始下一本
    const ordered = result.events.filter((e) => ['item_start', 'item_done', 'item_error'].includes(e.type));
    assert.deepEqual(
      ordered.map((e) => `${e.type}:${e.key}`),
      [
        'item_start:album:101',
        'item_done:album:101',
        'item_start:photo:202',
        'item_done:photo:202',
        'item_start:album:404',
        'item_error:album:404',
        'item_start:album:303',
        'item_done:album:303',
      ]
    );

    const batchDone = result.events.find((e) => e.type === 'batch_done');
    assert.equal(batchDone.total, 4);
    assert.equal(batchDone.completed, 3);
    assert.equal(batchDone.failed, 1);
    assert.equal(batchDone.cancelled, false);
    assert.equal(batchDone.pending, 0);

    // 进度单调递增，且每本最终都能到 100%
    for (const key of ['album:101', 'photo:202', 'album:303']) {
      const percents = result.events.filter((e) => e.type === 'progress' && e.key === key).map((e) => e.percent);
      assert.ok(percents.length >= 2, `${key} 的进度事件太少`);
      for (let i = 1; i < percents.length; i++) {
        assert.ok(percents[i] >= percents[i - 1], `${key} 进度回退`);
      }
      assert.equal(percents[percents.length - 1], 100);
    }

    // 每行 stdout 都是 JSON
    for (const line of result.stdout.trim().split('\n')) {
      assert.doesNotThrow(() => JSON.parse(line));
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('部分图片失败时汇报为 item_error，并保留已完成的页数', async () => {
  const tempDir = makeTempDir();
  try {
    const result = await runWorker({
      items: [{ type: 'album', id: '999' }, { type: 'album', id: '111' }],
      outputDir: path.join(tempDir, 'out'),
    });
    assert.equal(result.code, 0, result.stderr);
    const errors = result.events.filter((e) => e.type === 'item_error');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].key, 'album:999');
    assert.equal(errors[0].pagesDone, 2);
    assert.equal(errors[0].pagesTotal, 3);
    assert.equal(errors[0].errorType, 'PartialDownloadFailedException');
    assert.match(errors[0].error, /部分章节或图片下载失败/);
    const warnings = result.events.filter((e) => e.type === 'log' && e.level === 'warn');
    assert.ok(warnings.some((e) => e.message.includes('第 2 页下载失败')));
    const done = result.events.filter((e) => e.type === 'item_done');
    assert.deepEqual(done.map((e) => e.key), ['album:111']);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('收到 cancel 后优雅停止：当前项标记取消，后续番号不再开始', async () => {
  const tempDir = makeTempDir();
  try {
    const result = await runWorker({
      items: [{ type: 'album', id: '101' }, { type: 'album', id: '303' }],
      outputDir: path.join(tempDir, 'out'),
      env: { JMC_FAKE_DELAY: '0.25' },
      onEvent(event, child) {
        if (event.type === 'chapter_start' && event.key === 'album:101') {
          child.stdin.write('cancel\n');
        }
      },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.events.filter((e) => e.type === 'item_start').length, 1);
    assert.equal(result.events.filter((e) => e.type === 'item_done').length, 0);
    const cancelled = result.events.filter((e) => e.type === 'item_cancelled');
    assert.equal(cancelled.length, 1);
    assert.equal(cancelled[0].key, 'album:101');
    const batchDone = result.events.find((e) => e.type === 'batch_done');
    assert.equal(batchDone.cancelled, true);
    assert.equal(batchDone.completed, 0);
    assert.equal(batchDone.failed, 0);
    assert.equal(batchDone.pending, 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('请求不合法时输出 fatal 并返回非零退出码', async () => {
  const tempDir = makeTempDir();
  try {
    const result = await runWorker({
      items: [{ type: 'album', id: 'abc' }],
      outputDir: path.join(tempDir, 'out'),
    });
    assert.notEqual(result.code, 0);
    assert.ok(result.events.some((e) => e.type === 'fatal'));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
