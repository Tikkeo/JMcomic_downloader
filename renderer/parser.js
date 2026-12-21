/*
 * 番号解析器：浏览器与 Node 测试共用。
 *
 * 支持：
 *   422866                      -> 本子 422866
 *   JM422866 / jm-422866        -> 本子 422866
 *   p456 / P456                 -> 单章 456
 *   https://.../album/422866/   -> 本子 422866
 *   https://.../photo/456/      -> 单章 456
 *   任意包含数字的文本           -> 取最长的数字串
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.JmParser = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function makeItem(type, id) {
    id = String(id).replace(/^0+(?=\d)/, '');
    return { key: type + ':' + id, type: type, id: id };
  }

  /**
   * @param {string} text 用户输入的多行文本
   * @returns {{items: Array<{key:string,type:'album'|'photo',id:string}>, invalid: string[], duplicates: number}}
   */
  function parseIdInput(text) {
    var items = [];
    var invalid = [];
    var seen = Object.create(null);
    var duplicates = 0;
    var lines = String(text == null ? '' : text).split(/\r?\n/);

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;

      var type = null;
      var id = null;
      var match;

      // 1. 链接优先：/photo/123 或 /album/123
      if ((match = line.match(/\/photo\/(\d+)/i))) {
        type = 'photo';
        id = match[1];
      } else if ((match = line.match(/\/album\/(\d+)/i))) {
        type = 'album';
        id = match[1];
      } else if (/\/photo(?:\.html)?(?:[?#]|$)/i.test(line) && (match = line.match(/[?&#]id=(\d+)/i))) {
        type = 'photo';
        id = match[1];
      } else if (/\/album(?:\.html)?(?:[?#]|$)/i.test(line) && (match = line.match(/[?&#]id=(\d+)/i))) {
        type = 'album';
        id = match[1];
      } else if ((match = line.match(/^p[\s:#_-]*(\d+)$/i))) {
        // 2. p456 表示只下载第 456 章
        type = 'photo';
        id = match[1];
      } else if ((match = line.match(/^(?:jm)?[\s:#_-]*(\d+)$/i))) {
        // 3. 纯番号或 JM 前缀
        type = 'album';
        id = match[1];
      } else {
        // 4. 混合文本：取最长数字串（相同长度取靠前的）
        var runs = line.match(/\d+/g) || [];
        var best = '';
        for (var n = 0; n < runs.length; n++) {
          if (runs[n].length > best.length) best = runs[n];
        }
        if (best) {
          type = 'album';
          id = best;
        }
      }

      if (!type || !id) {
        invalid.push(line);
        continue;
      }

      var item = makeItem(type, id);
      if (seen[item.key]) {
        duplicates++;
        continue;
      }
      seen[item.key] = true;
      items.push(item);
    }

    return { items: items, invalid: invalid, duplicates: duplicates };
  }

  function formatItem(item) {
    return item.type === 'photo' ? 'p' + item.id : 'JM' + item.id;
  }

  function serializeItems(items) {
    return items.map(formatItem).join('\n');
  }

  return {
    parseIdInput: parseIdInput,
    formatItem: formatItem,
    serializeItems: serializeItems
  };
});
