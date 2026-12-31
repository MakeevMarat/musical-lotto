'use strict';

var TOKEN_KEY = 'lotto-phone-token';
var CACHE_KEY = 'lotto-phone-card';

var view = null;
var pullTimer = 0;
var pushTimer = 0;
var pulling = false;

function $(id) { return document.getElementById(id); }

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function readJson(key) {
  try {
    var raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

var memoryToken = '';

function deviceToken() {
  if (memoryToken) return memoryToken;
  var existing = '';
  try { existing = localStorage.getItem(TOKEN_KEY) || ''; }
  catch (err) { existing = ''; }
  if (!/^[A-Za-z0-9-]{8,80}$/.test(existing)) {
    existing = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('phone-' + Date.now().toString(36) + Math.random().toString(16).slice(2));
    try { localStorage.setItem(TOKEN_KEY, existing); }
    catch (err) { /* приватный режим: карточка доживёт, пока открыта вкладка */ }
  }
  memoryToken = existing;
  return memoryToken;
}

function loadCache() {
  var cache = readJson(CACHE_KEY);
  if (!cache || !cache.card || !Array.isArray(cache.card.cells)) return null;
  if (!Array.isArray(cache.marks)) cache.marks = [];
  return cache;
}

function saveCache(card) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(card)); }
  catch (err) { /* карточка всё равно есть на сервере, пока телефон помнит ключ */ }
}

function setStatus(text, offline) {
  var el = $('play-status');
  el.textContent = text || '';
  el.classList.toggle('is-offline', !!offline);
  el.hidden = !text;
}

function sameMarks(a, b) {
  var left = (a || []).slice().sort();
  var right = (b || []).slice().sort();
  if (left.length !== right.length) return false;
  for (var i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

function marksKey() {
  return (view && view.marks ? view.marks : []).slice().sort().join('|');
}

function keepScroll(card) {
  var saved = {
    x: window.scrollX,
    y: window.scrollY,
    left: card ? card.scrollLeft : 0,
    top: card ? card.scrollTop : 0
  };
  return function () {
    var next = document.querySelector('#play .play-card');
    if (next) {
      next.scrollLeft = saved.left;
      next.scrollTop = saved.top;
    }
    window.scrollTo({ left: saved.x, top: saved.y, behavior: 'instant' });
  };
}

function paintActions(number, card) {
  var actions = gameActions(number);
  var box = document.querySelector('#play .play-actions');
  if (!actions) {
    if (box) box.remove();
    return;
  }
  if (!box) card.insertAdjacentHTML('beforebegin', actions);
  else if (box.outerHTML !== actions) box.outerHTML = actions;
}

function render() {
  var root = $('play');
  var status = $('play-status');
  if (!view || !view.card) {
    root.innerHTML = '';
    root.appendChild(status);
    return;
  }
  var card = view.card;
  var size = LottoLogic.normalizeSize(view.size);
  var marks = new Set(view.marks || []);
  var result = LottoLogic.evaluateCard(card.cells, size, marks, view.win || 'any');
  var number = String(card.number).padStart(2, '0');
  var stamp = result.won ? '1' : '0';
  var key = marksKey();
  var existing = root.querySelector('.play-card');
  if (existing && existing.dataset.card === card.id && existing.dataset.marks === key && existing.dataset.won === stamp && existing.dataset.size === String(size)) {
    paintActions(number, existing);
    return;
  }
  var restore = keepScroll(existing);
  var winCells = new Set();
  result.lines.forEach(function (line) {
    line.indexes.forEach(function (index) { winCells.add(index); });
  });
  var cells = card.cells.map(function (id, index) {
    var title = id ? (view.names && view.names[id] ? view.names[id] : 'Без названия') : 'Джокер';
    var classes = ['cell'];
    if (!id) classes.push('is-free');
    if (id && marks.has(id)) classes.push('is-marked');
    if (winCells.has(index)) classes.push('is-win');
    if (!id) return '<div class="' + classes.join(' ') + '"><span class="cell-title">' + esc(title) + '</span></div>';
    return '<button type="button" class="' + classes.join(' ') + '" data-track="' + esc(id) + '" aria-pressed="' + (marks.has(id) ? 'true' : 'false') + '">' +
      '<span class="mark" aria-hidden="true"></span><span class="cell-title">' + esc(title) + '</span></button>';
  }).join('');
  var banner = result.won ? '<p class="stamp">Лото</p><p>Линия закрыта. Проверьте билет — салют будет у ведущего.</p>' : '';
  root.innerHTML =
    '<p class="eyebrow">Музыкальное лото</p>' +
    '<p class="play-party">Партия ' + esc(view.party || '') + '</p>' +
    '<p class="play-no">№ ' + number + '</p>' +
    gameActions(number) +
    (banner ? '<div class="verdict play-banner">' + banner + '</div>' : '') +
    '<article class="lotto play-card size-' + size + '" data-card="' + esc(card.id) + '" data-marks="' + esc(key) + '" data-won="' + stamp + '" data-size="' + size + '">' +
      '<div class="grid size-' + size + '">' + cells + '</div>' +
      '<p class="lotto-rule">' + esc(view.rule || 'Отмечайте песню, когда услышите её.') + '</p>' +
    '</article>' +
    '<p class="fine play-foot">Эта карточка закреплена за телефоном. Закройте страницу и откройте ту же ссылку — номер останется прежним, отметки тоже.</p>';
  root.insertBefore(status, root.firstChild);
  restore();
}

function ticketNo(value) {
  var n = Number(value);
  if (!Number.isInteger(n) || n < 0) return '00';
  return String(n).padStart(2, '0');
}

function gameActions(number) {
  var game = view && view.game;
  if (!game || !game.active) return '';
  var draw = '';
  if (game.pace === 'turns' && !game.finished) {
    var waiting = game.yourTurn && game.accepting === false && !game.solo;
    if (game.yourTurn) {
      draw = '<button type="button" class="btn btn-primary" data-draw="1"' + (waiting ? ' disabled' : '') + '>Достать бочонок</button>';
      if (waiting) draw += '<p class="fine">Песня ещё звучит у ведущего. Следующий бочонок можно достать, когда она закончится.</p>';
    } else if (game.turnNumber) {
      draw = '<p class="fine">Сейчас ход билета № ' + esc(ticketNo(game.turnNumber)) + '. Бочонок достаёт этот телефон.</p>';
    } else {
      draw = '<p class="fine">Ход начнётся, когда откроется чей-нибудь билет.</p>';
    }
  }
  var check = game.finished ? '' : '<button type="button" class="btn btn-lotto" data-check="1">Проверить билет № ' + esc(number) + '</button>';
  var note = view.notice ? '<p class="fine">' + esc(view.notice) + '</p>' : '';
  if (!note && game.finished && game.winner) {
    note = '<p class="fine">' + (Number(game.winner) === Number(view.card && view.card.number)
      ? 'Лото! Салют на экране ведущего.'
      : ('Лото закрыл билет № ' + ticketNo(game.winner) + '.')) + '</p>';
  } else if (!note && game.pace === 'auto' && !game.finished) {
    note = '<p class="fine">Бочонки выходят сами. Когда линия закрыта — проверьте билет.</p>';
  } else if (!note && game.barrel && !game.finished) {
    note = '<p class="fine">Последний бочонок: ' + esc(game.barrel) + '.</p>';
  }
  return '<div class="play-actions">' + check + draw + note + '</div>';
}

function postGame(path) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: deviceToken() })
  }).then(function (res) {
    if (res.status === 409) return { denied: true };
    if (!res.ok) throw new Error('status ' + res.status);
    return res.json();
  });
}

function remember(next) {
  view = next;
  saveCache(next);
  render();
}

function schedulePush() {
  if (!view || !view.card) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(function () {
    var marks = (view.marks || []).slice();
    fetch('/api/play/marks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: deviceToken(), marks: marks })
    }).catch(function () { /* отметки уже лежат в телефоне */ });
  }, 280);
}

function armWait() {
  clearTimeout(pullTimer);
  pullTimer = setTimeout(pull, 2000);
}

function applyRemote(remote) {
  if (!remote || remote.status === 'paper') {
    view = null;
    setStatus('Сегодня карточки бумажные. Эту страницу можно закрыть.');
    render();
    armWait();
    return;
  }
  if (remote.status === 'waiting') {
    view = null;
    setStatus('Ведущий ещё собирает карточки. Страница заберёт вашу, как только они появятся.');
    render();
    armWait();
    return;
  }
  if (remote.status === 'full') {
    var cached = loadCache();
    if (cached && cached.party && cached.party === remote.party) {
      view = cached;
      setStatus('Все новые карточки разобраны. На экране та, что уже была у этого телефона.', true);
      render();
      return;
    }
    view = null;
    setStatus('Все карточки уже разобраны. Попросите ведущего собрать ещё.');
    render();
    return;
  }
  if (remote.status !== 'card' || !remote.card) {
    setStatus('Не получилось получить карточку.');
    armWait();
    return;
  }
  var cache = loadCache();
  var marks = remote.marks || [];
  var replaced = cache && cache.card && cache.card.id !== remote.card.id;
  if (cache && cache.card && cache.card.id === remote.card.id && Array.isArray(cache.marks)) {
    marks = cache.marks.slice();
  }
  var next = {
    party: remote.party,
    card: remote.card,
    names: remote.names || {},
    marks: marks,
    size: remote.size,
    win: remote.win,
    freeCenter: remote.freeCenter,
    rule: remote.rule,
    game: remote.game || null,
    notice: view && view.card && remote.card && view.card.id === remote.card.id ? (view.notice || '') : ''
  };
  remember(next);
  setStatus(replaced ? 'Ведущий собрал новую партию. Это новая карточка этого телефона.' : '');
  if (cache && cache.card && cache.card.id === remote.card.id && !sameMarks(cache.marks, remote.marks)) schedulePush();
  armWait();
}

function pull() {
  if (pulling) return;
  pulling = true;
  clearTimeout(pullTimer);
  fetch('/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: deviceToken() })
  }).then(function (res) {
    if (!res.ok) throw new Error('status ' + res.status);
    return res.json();
  }).then(function (remote) {
    pulling = false;
    applyRemote(remote);
  }).catch(function () {
    pulling = false;
    var cache = loadCache();
    if (cache) {
      view = cache;
      setStatus('Нет связи с сервером. Это ваша карточка, она сохранена на телефоне.', true);
      render();
    } else setStatus('Не достучались до ведущего. Откройте ссылку ещё раз, когда сеть появится.', true);
    armWait();
  });
}

$('play').addEventListener('click', function (event) {
  var draw = event.target.closest('[data-draw]');
  var check = event.target.closest('[data-check]');
  if ((draw || check) && view && view.card) {
    if (draw && draw.disabled) return;
    postGame(draw ? '/api/game/draw' : '/api/game/claim').then(function (data) {
      if (!data) return;
      if (data.denied) {
        view.notice = 'Сейчас ход другого билета или песня ещё звучит.';
        render();
        return;
      }
      if (data.game) view.game = data.game;
      if (draw) view.notice = data.drawn ? ('Бочонок ' + (Number(data.index) + 1) + ' на экране ведущего.') : 'Мешок пуст.';
      else view.notice = data.won ? 'Лото! Салют на экране ведущего.' : 'Пока не лото. Сверьте отметки сами — партия идёт дальше.';
      saveCache(view);
      render();
      armWait();
    }).catch(function () {
      view.notice = 'Нет связи с ведущим. Попробуйте ещё раз.';
      render();
      armWait();
    });
    return;
  }
  var button = event.target.closest('[data-track]');
  if (!button || !view) return;
  var id = button.getAttribute('data-track');
  var marks = view.marks || [];
  var index = marks.indexOf(id);
  if (index >= 0) marks.splice(index, 1);
  else marks.push(id);
  view.marks = marks;
  saveCache(view);
  render();
  schedulePush();
});

document.addEventListener('visibilitychange', function () {
  if (!document.hidden) pull();
});
window.addEventListener('online', pull);
window.addEventListener('pageshow', function (event) {
  if (event.persisted) pull();
});

var cached = loadCache();
if (cached) {
  view = cached;
  setStatus('');
  render();
}
pull();
