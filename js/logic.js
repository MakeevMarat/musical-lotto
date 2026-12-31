(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LottoLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var WIN_RULES = {
    row: 'Победа: закрыть один ряд',
    rowcol: 'Победа: закрыть ряд или столбец',
    any: 'Победа: ряд, столбец или диагональ',
    full: 'Победа: закрыть всю карточку'
  };

  function shuffle(list) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
    return a;
  }

  function makeId() {
    if (globalThis.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2);
  }

  function partyCode() {
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var bytes = new Uint8Array(4);
    if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (var i = 0; i < 4; i++) bytes[i] = Math.floor(Math.random() * 256);
    var out = '';
    for (var n = 0; n < 4; n++) out += alphabet[bytes[n] % alphabet.length];
    return out;
  }

  function cellsNeeded(size, freeCenter) {
    var free = !!(freeCenter && size % 2 === 1);
    return size * size - (free ? 1 : 0);
  }

  function normalizeMode(mode) {
    return Object.prototype.hasOwnProperty.call(WIN_RULES, mode) ? mode : 'any';
  }

  function winPatterns(size, mode) {
    var safe = normalizeMode(mode);
    if (safe === 'full') {
      var all = [];
      for (var i = 0; i < size * size; i++) all.push(i);
      return [all];
    }
    var rows = [];
    var cols = [];
    for (var r = 0; r < size; r++) {
      var row = [];
      for (var c = 0; c < size; c++) row.push(r * size + c);
      rows.push(row);
    }
    for (var col = 0; col < size; col++) {
      var column = [];
      for (var rowIndex = 0; rowIndex < size; rowIndex++) column.push(rowIndex * size + col);
      cols.push(column);
    }
    if (safe === 'row') return rows;
    var diag = [];
    var diag2 = [];
    for (var d = 0; d < size; d++) {
      diag.push(d * size + d);
      diag2.push(d * size + (size - 1 - d));
    }
    if (safe === 'rowcol') return rows.concat(cols);
    return rows.concat(cols, [diag, diag2]);
  }

  function uniqueIds(trackIds) {
    var ids = [];
    var seen = new Set();
    (trackIds || []).forEach(function (id) {
      if (id == null || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    });
    return ids;
  }

  function buildCard(trackIds, size, freeCenter) {
    var need = cellsNeeded(size, freeCenter);
    var picked = shuffle(trackIds).slice(0, need);
    var center = Math.floor((size * size) / 2);
    var useFree = !!(freeCenter && size % 2 === 1);
    var slots = [];
    for (var i = 0; i < size * size; i++) {
      if (!(useFree && i === center)) slots.push(i);
    }
    var order = shuffle(slots);
    var cells = new Array(size * size).fill(null);
    order.forEach(function (pos, index) {
      cells[pos] = picked[index];
    });
    return cells;
  }

  function normalizeSize(size) {
    var n = Number(size);
    if (n === 4 || n === 5 || n === 6) return n;
    return 3;
  }

  function generateCards(trackIds, options) {
    var opts = options || {};
    var size = normalizeSize(opts.size);
    var freeCenter = !!(opts.freeCenter && size % 2 === 1);
    var count = Math.round(Number(opts.count));
    if (!Number.isFinite(count)) count = 8;
    count = Math.max(1, Math.min(80, count));
    var ids = uniqueIds(trackIds);
    var need = cellsNeeded(size, freeCenter);
    if (ids.length < need) {
      return {
        ok: false,
        error: 'Для сетки ' + size + '×' + size + ' нужно минимум ' + need + ' треков. Сейчас ' + ids.length + '.'
      };
    }
    var seen = new Set();
    var cards = [];
    var maxAttempts = Math.max(200, count * 40);
    var attempts = 0;
    while (cards.length < count && attempts < maxAttempts) {
      attempts += 1;
      var cells = buildCard(ids, size, freeCenter);
      var sig = cells.map(function (id) { return id || '*'; }).join('|');
      if (seen.has(sig)) continue;
      seen.add(sig);
      cards.push({ id: makeId(), number: cards.length + 1, cells: cells });
    }
    var warning = '';
    if (ids.length === need) {
      warning = 'Треков ровно на одну карточку: песни везде одни и те же, отличается только раскладка.';
    }
    if (cards.length < count) {
      warning = 'Разных карточек получилось ' + cards.length + ' из ' + count + '.';
    }
    return {
      ok: cards.length > 0,
      cards: cards,
      party: partyCode(),
      warning: warning,
      error: cards.length ? '' : 'Не получилось собрать карточки.',
      size: size,
      freeCenter: freeCenter,
      count: cards.length
    };
  }

  function evaluateCard(cells, size, played, mode) {
    var playedSet = played instanceof Set ? played : new Set(played || []);
    var patterns = winPatterns(size, mode);
    function missingOf(indexes) {
      var missing = 0;
      indexes.forEach(function (index) {
        var id = cells[index];
        if (id != null && !playedSet.has(id)) missing += 1;
      });
      return missing;
    }
    var lines = patterns.map(function (indexes) {
      return { indexes: indexes, missing: missingOf(indexes) };
    });
    var wonLines = lines.filter(function (line) { return line.missing === 0; });
    var missing = lines.reduce(function (min, line) {
      return Math.min(min, line.missing);
    }, size * size);
    var trackIds = cells.filter(function (id) { return id != null; });
    var hitCount = trackIds.filter(function (id) { return playedSet.has(id); }).length;
    return {
      won: wonLines.length > 0,
      lines: wonLines,
      missing: missing,
      hitCount: hitCount,
      total: trackIds.length
    };
  }

  function firstWinAt(cells, size, playedOrder, mode) {
    var prefix = [];
    var order = Array.isArray(playedOrder) ? playedOrder : [];
    for (var i = 0; i < order.length; i++) {
      prefix.push(order[i]);
      if (evaluateCard(cells, size, prefix, mode).won) return i + 1;
    }
    return 0;
  }

  function lottoReport(cards, size, playedOrder, mode, winnerNumber) {
    var safeSize = normalizeSize(size);
    var played = Array.isArray(playedOrder) ? playedOrder : [];
    var winnerNum = Number(winnerNumber);
    var rows = (cards || []).map(function (card) {
      var cells = card && Array.isArray(card.cells) ? card.cells : [];
      var at = firstWinAt(cells, safeSize, played, mode);
      var missing = evaluateCard(cells, safeSize, played, mode).missing;
      return { number: card && card.number, at: at, missing: missing };
    }).filter(function (row) { return Number.isInteger(row.number); });
    var winner = null;
    if (Number.isInteger(winnerNum)) {
      rows.forEach(function (row) {
        if (row.number === winnerNum && row.at > 0) winner = { number: row.number, at: row.at };
      });
    }
    var unnoticed = rows.filter(function (row) {
      return row.at > 0 && (!winner || row.number !== winner.number);
    }).sort(function (a, b) {
      return a.at - b.at || a.number - b.number;
    }).map(function (row) {
      return { number: row.number, at: row.at };
    });
    var open = rows.filter(function (row) { return row.at === 0; }).sort(function (a, b) {
      return a.missing - b.missing || a.number - b.number;
    }).map(function (row) {
      return { number: row.number, missing: row.missing };
    });
    return { winner: winner, unnoticed: unnoticed, open: open };
  }

  function clipWindow(duration, clipSeconds) {
    var open = clipSeconds === 0;
    var clip = clipSeconds > 0 ? clipSeconds : 30;
    if (open) {
      if (!Number.isFinite(duration) || duration <= 0) return { start: 0, end: Infinity };
      return { start: 0, end: duration };
    }
    if (!Number.isFinite(duration) || duration <= 0) return { start: 0, end: clip };
    if (duration <= clip) return { start: 0, end: duration };
    var start = duration / 2;
    if (start + clip > duration) start = duration - clip;
    return { start: start, end: start + clip };
  }

  function titleFromFilename(filename) {
    var base = String(filename == null ? '' : filename).replace(/^.*[\\/]/, '');
    var noExt = base.replace(/\.[^.\\/]+$/, '');
    var name = noExt.replace(/^\d{1,3}(?!\d)[\s._\u2013\u2014-]+/, '');
    name = name.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    return name || noExt.trim() || base || 'Без названия';
  }

  return {
    WIN_RULES: WIN_RULES,
    shuffle: shuffle,
    cellsNeeded: cellsNeeded,
    winPatterns: winPatterns,
    generateCards: generateCards,
    evaluateCard: evaluateCard,
    lottoReport: lottoReport,
    titleFromFilename: titleFromFilename,
    clipWindow: clipWindow,
    normalizeSize: normalizeSize
  };
});
