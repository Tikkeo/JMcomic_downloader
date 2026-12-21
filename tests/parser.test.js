'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseIdInput, formatItem, serializeItems } = require('../renderer/parser.js');

test('纯数字、JM 前缀与空行', () => {
  const result = parseIdInput('422866\n\n  JM350234  \njm-1486392\n');
  assert.deepEqual(result.items.map((item) => item.key), ['album:422866', 'album:350234', 'album:1486392']);
  assert.deepEqual(result.invalid, []);
});

test('p123 与链接区分本子和单章', () => {
  const text = [
    'p456',
    'P789',
    'https://18comic.vip/album/422866/',
    'https://18comic.vip/photo/350234/?foo=1',
    'https://example.com/album.html?id=777',
    'https://example.com/photo?foo=1&id=321',
    'https://example.com/album?foo=1&id=888'
  ].join('\n');
  const result = parseIdInput(text);
  assert.deepEqual(result.items, [
    { key: 'photo:456', type: 'photo', id: '456' },
    { key: 'photo:789', type: 'photo', id: '789' },
    { key: 'album:422866', type: 'album', id: '422866' },
    { key: 'photo:350234', type: 'photo', id: '350234' },
    { key: 'album:777', type: 'album', id: '777' },
    { key: 'photo:321', type: 'photo', id: '321' },
    { key: 'album:888', type: 'album', id: '888' }
  ]);
});

test('按输入顺序去重，本子与单章互不冲突', () => {
  const result = parseIdInput('350234\nJM350234\np350234\n350234\np350234');
  assert.deepEqual(result.items.map((item) => item.key), ['album:350234', 'photo:350234']);
  assert.equal(result.duplicates, 3);
});

test('混合文本取最长数字串，无法识别的行单独列出', () => {
  const result = parseIdInput('第2话 350234 推荐\nabc\nJM123 第45话\n只有数字 7');
  assert.deepEqual(result.items.map((item) => item.key), ['album:350234', 'album:123', 'album:7']);
  assert.deepEqual(result.invalid, ['abc']);
});

test('序列化后可以再次解析，顺序不变', () => {
  const result = parseIdInput('p456\nJM123\nhttps://x/album/999/');
  const text = serializeItems(result.items);
  assert.equal(text, 'p456\nJM123\nJM999');
  assert.deepEqual(parseIdInput(text).items, result.items);
  assert.equal(formatItem(result.items[0]), 'p456');
});

test('空输入与 null', () => {
  assert.deepEqual(parseIdInput(''), { items: [], invalid: [], duplicates: 0 });
  assert.deepEqual(parseIdInput(null), { items: [], invalid: [], duplicates: 0 });
});
