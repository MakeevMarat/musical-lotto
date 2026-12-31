'use strict';

var audio = document.getElementById('player');
var fileInput = document.getElementById('file-input');
var dropzone = document.getElementById('dropzone');

var state = {
  ready: false,
  tracks: [],
  cards: [],
  party: '',
  warning: '',
  settings: {
    size: 3,
    count: 8,
    freeCenter: false,
    win: 'any',
    onlyUsed: true,
    delivery: 'paper',
    clip: 30,
    mark: 30,
    autoNext: false
  },
  phone: { claimed: [], total: 0, addresses: [] },
  view: 'tracks',
  game: null,
  inspect: null,
  hall: false,
  volume: 1
};

var reading = false;
var serverOk = false;
var uploading = false;
var shelfLocked = false;
var persistAfterLock = false;
var persistQueue = Promise.resolve();
var persistFailed = false;
var trackSaveFailed = false;
var saveTimers = new Map();
var toastTimer = 0;
var roundTimer = 0;
var drawTimer = 0;
var saluteTimer = 0;
var claimTimer = 0;
var yandexLoginTimer = 0;
var yandexUserCode = '';
var yandexCodeCopied = false;
var TIME_CHOICES = [0, 10, 15, 20, 30, 45, 60];

function $(id) { return document.getElementById(id); }

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function cssId(id) {
  if (window.CSS && CSS.escape) return CSS.escape(id);
  return String(id).replace(/"/g, '\\"');
}

function plural(n, one, few, many) {
  var n10 = n % 10;
  var n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function lackNoun(n) {
  var n10 = n % 10;
  var n100 = n % 100;
  return n10 === 1 && n100 !== 11 ? 'трека' : 'треков';
}

function formatClock(sec) {
  if (!Number.isFinite(sec)) return '—';
  var s = Math.max(0, Math.round(sec));
  if (sec > 0 && s === 0) s = 1;
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function formatTotal(sec) {
  if (!sec) return '0 мин';
  var s = Math.round(sec);
  if (s < 60) return s + ' ' + plural(s, 'секунда', 'секунды', 'секунд');
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  if (h) return h + ' ч ' + m + ' мин';
  return m + ' мин';
}

function toast(message) {
  var el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.hidden = true; }, 4600);
}

function trackById(id) {
  for (var i = 0; i < state.tracks.length; i++) {
    if (state.tracks[i].id === id) return state.tracks[i];
  }
  return null;
}

function trackName(id) {
  var track = trackById(id);
  return track && track.name.trim() ? track.name.trim() : 'Без названия';
}

function playedSet() {
  return new Set(state.game ? state.game.played : []);
}

function api(path, options) {
  return fetch(path, options).then(function (res) {
    if (!res.ok) {
      var err = new Error('Сервер ответил ' + res.status);
      err.status = res.status;
      throw err;
    }
    var type = res.headers.get('content-type') || '';
    if (type.indexOf('application/json') === -1) return null;
    return res.json();
  });
}

function trackFromRecord(record) {
  return {
    id: record.id,
    name: record.name || 'Без названия',
    mime: record.mime || 'audio/*',
    duration: Number.isFinite(record.duration) ? record.duration : null,
    durationPending: false,
    sourceKey: record.sourceKey || '',
    url: '/media/' + encodeURIComponent(record.id)
  };
}

function uploadTrack(file, extra) {
  var source = extra && Object.prototype.hasOwnProperty.call(extra, 'sourceKey')
    ? extra.sourceKey
    : sourceKey(file);
  var headers = {
    'Content-Type': file.type || 'application/octet-stream',
    'X-Filename': encodeURIComponent(file.name || 'track.mp3'),
    'X-Source-Key': encodeURIComponent(source || '')
  };
  if (extra && extra.id) headers['X-Track-Id'] = extra.id;
  return api('/api/tracks', { method: 'POST', headers: headers, body: file });
}

async function putTrack(track) {
  try {
    await api('/api/tracks/' + encodeURIComponent(track.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: track.name, duration: track.duration })
    });
  } catch (err) {
    if (err.status === 404) return;
    console.error(err);
    if (!trackSaveFailed) {
      trackSaveFailed = true;
      toast('Сервер не записал правку трека. На этом экране название уже новое.');
    }
  }
}

async function deleteTrack(id) {
  try {
    await api('/api/tracks/' + encodeURIComponent(id), { method: 'DELETE' });
  } catch (err) {
    if (err.status === 404) return;
    console.error(err);
    toast('Не получилось удалить трек на сервере.');
  }
}

function takeSnapshot() {
  return {
    settings: {
      size: state.settings.size,
      count: state.settings.count,
      freeCenter: state.settings.freeCenter,
      win: state.settings.win,
      onlyUsed: state.settings.onlyUsed,
      delivery: state.settings.delivery === 'phone' ? 'phone' : 'paper',
      clip: clipSeconds(),
      mark: markSeconds()
    },
    party: state.party,
    warning: state.warning || '',
    cards: state.cards.map(function (card) {
      return { id: card.id, number: card.number, cells: card.cells.slice() };
    }),
    game: state.game ? {
      order: state.game.order.slice(),
      index: state.game.index,
      played: state.game.played.slice(),
      bag: (state.game.bag || []).slice(),
      auto: !!state.game.auto,
      pace: state.game.pace === 'turns' ? 'turns' : (state.game.auto ? 'auto' : ''),
      finished: !!state.game.finished,
      winner: state.game.winner || null,
      accepting: state.game.accepting !== false,
      turnCardId: state.game.turnCardId || '',
      rev: state.game.rev || 0
    } : null,
    order: state.tracks.map(function (track) { return track.id; }),
    volume: state.volume,
    inspect: state.inspect
  };
}

function persist() {
  if (shelfLocked) {
    persistAfterLock = true;
    return Promise.resolve(false);
  }
  if (!serverOk) return Promise.resolve(false);
  var snapshot = takeSnapshot();
  var job = persistQueue.then(function () {
    return api('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot)
    }).then(function () { return true; });
  }).catch(function (err) {
    console.error(err);
    if (!persistFailed) {
      persistFailed = true;
      toast('Не удалось сохранить партию на сервере. В этой вкладке всё на месте.');
    }
    return false;
  });
  persistQueue = job.then(function () {}, function () {});
  return job;
}

function scheduleTrackSave(track) {
  clearTimeout(saveTimers.get(track.id));
  saveTimers.set(track.id, setTimeout(function () { putTrack(track); }, 280));
}

function rememberView(view) {
  try { sessionStorage.setItem('lotto-view', view); } catch (err) { /* private mode */ }
}

function storedView() {
  try {
    var view = sessionStorage.getItem('lotto-view');
    if (view === 'tracks' || view === 'cards' || view === 'game') return view;
  } catch (err) { /* private mode */ }
  return 'tracks';
}

function setView(view) {
  state.view = view;
  rememberView(view);
  document.querySelectorAll('.view').forEach(function (section) {
    var on = section.id === 'view-' + view;
    section.hidden = !on;
    section.inert = !on;
  });
  document.querySelectorAll('.step').forEach(function (btn) {
    var on = btn.dataset.target === view;
    btn.classList.toggle('is-on', on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}

function syncTitle() {
  document.title = state.party ? 'Лото · ' + state.party : 'Музыкальное лото';
}

function clearRoundTimer() {
  if (roundTimer) {
    clearInterval(roundTimer);
    roundTimer = 0;
  }
}

function clearDrawTimer() {
  if (drawTimer) {
    clearTimeout(drawTimer);
    drawTimer = 0;
  }
}

function stopAudio() {
  clearRoundTimer();
  clearDrawTimer();
  if (state.game) state.game.phase = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  $('vinyl').classList.remove('is-on');
  $('seek-bar').style.width = '0%';
  $('time-now').textContent = '0:00';
  $('time-dur').textContent = '0:00';
  $('seek').setAttribute('aria-valuenow', '0');
  $('seek').classList.remove('is-mark');
  $('game-status').classList.remove('is-mark');
}

function hallScreen() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function requestHallScreen() {
  if (hallScreen()) return;
  var el = document.documentElement;
  var req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req) return;
  var pending = req.call(el);
  if (pending && pending.catch) pending.catch(function () {});
}

function exitHallScreen() {
  if (!hallScreen()) return;
  var exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (!exit) return;
  var pending = exit.call(document);
  if (pending && pending.catch) pending.catch(function () {});
}

function syncHallChrome() {
  document.body.classList.toggle('is-hall', state.hall);
  $('hall-btn').textContent = state.hall ? 'К пульту' : 'Режим зала';
  renderHallTitle();
  syncHallRevealButton();
  if (state.game) renderBoard();
}

function setHall(on) {
  state.hall = !!on;
  syncHallChrome();
  if (state.hall) requestHallScreen();
  else exitHallScreen();
}

function leaveHallFromScreen() {
  if (hallScreen() || !state.hall) return;
  state.hall = false;
  syncHallChrome();
}

function setStatus(text) {
  var el = $('game-status');
  var next = text || '';
  if (el.textContent === next) return;
  el.textContent = next;
}

function isAudioFile(file) {
  if (file.type && file.type.indexOf('audio/') === 0) return true;
  return /\.(mp3|wav|wave|ogg|oga|m4a|aac|flac|webm|opus)$/i.test(file.name || '');
}

function sourceKey(file) {
  return [file.name, file.size, file.lastModified].join('|');
}

function readDuration(src) {
  return new Promise(function (resolve) {
    var el = document.createElement('audio');
    var owned = typeof src !== 'string';
    var url = owned ? URL.createObjectURL(src) : src;
    var settled = false;
    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (owned) URL.revokeObjectURL(url);
      el.removeAttribute('src');
      el.load();
      resolve(value);
    }
    var timer = setTimeout(function () { finish(null); }, 5000);
    el.preload = 'metadata';
    el.onloadedmetadata = function () {
      finish(Number.isFinite(el.duration) ? el.duration : null);
    };
    el.onerror = function () { finish(null); };
    el.src = url;
  });
}

function durationLabel(track) {
  if (track.durationPending) return '…';
  return formatClock(track.duration);
}

function updateStats() {
  var n = state.tracks.length;
  $('badge-tracks').textContent = String(n);
  $('badge-cards').textContent = String(state.cards.length);
  var seconds = state.tracks.reduce(function (sum, track) { return sum + (track.duration || 0); }, 0);
  $('track-stats').textContent = n
    ? n + ' ' + plural(n, 'трек', 'трека', 'треков') + ' · ' + formatTotal(seconds)
    : '';
  $('library-tools').hidden = n === 0;
}

function renderTrackList() {
  var root = $('track-list');
  if (!state.tracks.length) {
    root.innerHTML = '<li class="empty">Пока пусто. Для сетки 3×3 хватит девяти песен, но партия интереснее, когда треков больше, чем клеток.</li>';
    return;
  }
  var query = ($('track-search').value || '').trim().toLocaleLowerCase('ru');
  var rows = state.tracks.filter(function (track) {
    return !query || track.name.toLocaleLowerCase('ru').indexOf(query) !== -1;
  });
  if (!rows.length) {
    root.innerHTML = '<li class="empty">Нет треков с таким названием.</li>';
    return;
  }
  root.innerHTML = rows.map(function (track) {
    var index = state.tracks.indexOf(track) + 1;
    return '<li class="track" data-id="' + esc(track.id) + '">' +
      '<span class="track-no">' + String(index).padStart(2, '0') + '</span>' +
      '<input type="text" data-field="name" value="' + esc(track.name) + '" aria-label="Название трека" autocomplete="off">' +
      '<span class="dur" data-dur="' + esc(track.id) + '">' + esc(durationLabel(track)) + '</span>' +
      '<button type="button" class="icon-btn" data-action="remove-track" data-id="' + esc(track.id) + '" aria-label="Удалить ' + esc(track.name) + '">×</button>' +
      '</li>';
  }).join('');
}

function updateHint() {
  var need = LottoLogic.cellsNeeded(state.settings.size, state.settings.freeCenter);
  var have = state.tracks.length;
  var hint = $('card-hint');
  var button = $('btn-generate');
  var text = 'На карточке ' + need + ' ' + plural(need, 'клетка', 'клетки', 'клеток') +
    '. Треков: ' + have + '.';
  if (have < need) {
    text += ' Добавьте ещё ' + (need - have) + ', и можно собирать.';
    hint.classList.add('is-bad');
    button.disabled = true;
  } else {
    hint.classList.remove('is-bad');
    button.disabled = false;
    if (have === need) text += ' Песни на карточках совпадут, различаться будет порядок.';
    else text += ' Лишние треки делают карточки непохожими.';
    if (state.cards.length && state.cards.length !== state.settings.count) {
      text += ' Сейчас собрано ' + state.cards.length + '.';
    }
  }
  hint.textContent = text;
  button.textContent = state.cards.length ? 'Собрать заново' : 'Собрать карточки';
}

function gridHtml(cells, marks) {
  return cells.map(function (id, index) {
    var classes = ['cell'];
    if (!id) classes.push('is-free');
    if (marks && (id == null || marks.hit.has(id))) classes.push('is-hit');
    if (marks && marks.win.has(index)) classes.push('is-win');
    var inner = id
      ? '<span class="mark" aria-hidden="true"></span><span class="cell-title" data-track="' + esc(id) + '">' + esc(trackName(id)) + '</span>'
      : '<span class="cell-title">Джокер</span>';
    return '<div class="' + classes.join(' ') + '">' + inner + '</div>';
  }).join('');
}

function cardArticle(card, extraClass) {
  var size = state.settings.size;
  var num = String(card.number).padStart(2, '0');
  return '<article class="lotto ' + extraClass + ' size-' + size + '" lang="ru">' +
    '<header class="lotto-head"><div><p class="lotto-brand">Музыкальное лото</p><p class="fine">Партия ' + esc(state.party) + '</p></div>' +
    '<p class="lotto-no">№ ' + num + '</p></header>' +
    '<div class="grid size-' + size + '">' + gridHtml(card.cells, null) + '</div>' +
    '<p class="lotto-rule">' + esc(LottoLogic.WIN_RULES[state.settings.win]) + '. Отмечайте песню, когда услышите её.</p>' +
    '</article>';
}

function renderCardPreview() {
  var meta = $('card-meta');
  var preview = $('card-preview');
  var warning = $('card-warning');
  if (!state.cards.length) {
    meta.textContent = '';
    preview.innerHTML = '';
    warning.hidden = true;
    warning.textContent = '';
    return;
  }
  var n = state.cards.length;
  meta.textContent = 'Партия ' + state.party + ' · ' + n + ' ' + plural(n, 'карточка', 'карточки', 'карточек') +
    ' · ' + LottoLogic.WIN_RULES[state.settings.win];
  warning.hidden = !state.warning;
  warning.textContent = state.warning || '';
  preview.innerHTML = state.cards.map(function (card) { return cardArticle(card, 'screen-card'); }).join('');
}

function renderPrint() {
  var root = $('print-root');
  if (!state.cards.length) {
    root.innerHTML = '';
    return;
  }
  root.innerHTML = state.cards.map(function (card) {
    return '<section class="print-page">' + cardArticle(card, 'print-card') + '</section>';
  }).join('');
}

function renderCards() {
  updateHint();
  renderCardPreview();
  renderPrint();
}

function syncTransport() {
  var game = state.game;
  var has = !!(game && game.index >= 0);
  var atEnd = !!(game && game.index >= game.order.length - 1 && game.index >= 0);
  var marking = !!(game && game.phase === 'mark');
  var over = !!(game && game.finished);
  $('play-btn').disabled = !has || over;
  $('play-btn').textContent = marking ? 'Ещё раз' : (has && !audio.paused && !over ? 'Пауза' : 'Играть');
  $('undo-btn').disabled = !has || !!(game && game.auto) || over;
  $('next-btn').disabled = over || !!(game && atEnd && !marking);
  if (game && game.auto) {
    $('next-btn').textContent = over || (atEnd && !marking) ? 'Мешок пуст' : (game.index < 0 ? 'Первый бочонок' : 'Следующий бочонок');
  } else {
    $('next-btn').textContent = !game || game.index < 0 ? 'Первый трек' : (atEnd && !marking ? 'Колода пуста' : 'Следующий');
  }
  $('vinyl').classList.toggle('is-on', has && !audio.paused && !marking && !over);
}

function renderHallTitle() {
  var el = $('hall-title');
  var show = state.hall && state.game && state.game.hallReveal && state.game.index >= 0;
  el.classList.toggle('is-on', !!show);
  el.textContent = show ? trackName(state.game.order[state.game.index]) : '';
}

function syncHallRevealButton() {
  var btn = $('hall-reveal');
  var visible = state.hall && state.game && state.game.index >= 0;
  btn.hidden = !visible;
  if (!visible) return;
  btn.textContent = state.game.hallReveal ? 'Скрыть название' : 'Показать название';
}

function renderGameMeta() {
  if (!state.game) return;
  var game = state.game;
  var has = game.index >= 0;
  var track = has ? trackById(game.order[game.index]) : null;
  if (game.auto && game.phase === 'draw' && game.pending != null) {
    $('host-kicker').textContent = 'Бочонок ' + (game.pending + 1) + ' из ' + game.order.length;
    $('host-title').textContent = 'Достаём из мешка';
  } else if (game.auto && game.finished) {
    $('host-kicker').textContent = 'Мешок закрыт';
    $('host-title').textContent = game.winner ? 'Билет № ' + ticketNo(game.winner) : 'Бочонки закончились';
  } else if (game.auto) {
    $('host-kicker').textContent = has ? 'Бочонок ' + (game.index + 1) + ' из ' + game.order.length : 'Мешок завязан';
    $('host-title').textContent = track ? track.name : 'Сейчас вынется первый бочонок';
  } else {
    $('host-kicker').textContent = has ? 'Трек ' + (game.index + 1) + ' из ' + game.order.length : 'Колода перемешана';
    $('host-title').textContent = track ? track.name : 'Нажмите номер на поле';
  }
  $('counter').textContent = has ? (game.index + 1) + ' / ' + game.order.length : (game.auto ? 'В мешке ' + game.order.length : 'В колоде ' + game.order.length);
  $('deck-left').textContent = (game.auto ? 'Достали ' : 'Включено ') + game.played.length + ' из ' + game.order.length;
  $('rule-line').textContent = LottoLogic.WIN_RULES[state.settings.win];
  $('switch-auto').hidden = !!game.auto;
  $('switch-turns').hidden = !!game.auto;
  var drawBtn = $('draw-barrel');
  var phoneTurns = game.pace === 'turns' && state.settings.delivery === 'phone';
  var claimed = (state.phone && state.phone.claimed) || [];
  drawBtn.hidden = game.pace !== 'turns' || phoneTurns;
  drawBtn.disabled = !!game.finished || game.accepting === false;
  drawBtn.textContent = 'Достать бочонок';
  var turn = $('turn-line');
  if (phoneTurns) {
    if (!game.turnNumber) turn.textContent = claimed.length ? 'Бочонок достаёт телефон с открытым билетом.' : 'Бочонок достанет тот, кто откроет билет на телефоне.';
    else if (claimed.length === 1) turn.textContent = 'В партии один билет № ' + ticketNo(game.turnNumber) + '. Бочонки достаёт этот телефон.';
    else if (game.accepting === false) turn.textContent = 'Сейчас ход билета № ' + ticketNo(game.turnNumber) + '. Следующий бочонок — когда песня отзвучит.';
    else turn.textContent = 'Сейчас ход билета № ' + ticketNo(game.turnNumber) + '. Бочонок достаёт этот телефон.';
  } else if (game.pace === 'turns') {
    turn.textContent = game.accepting === false ? 'Дослушайте песню, потом достаньте следующий бочонок.' : 'Достаньте бочонок из мешка.';
  } else turn.textContent = '';
  $('deck-hint').textContent = game.pace === 'turns'
    ? 'Бочонки достают по очереди. Кто закрыл линию — жмёт «Лото!» и называет номер билета.'
    : (game.auto
      ? 'Бочонок сам выходит из мешка, и звучит эта клетка. Кто закрыл линию — жмёт «Лото!» и называет номер билета.'
      : 'На поле только номера, названия остаются у ведущего. ' + listenPhrase() + ', затем ' + markPhrase() + '. Пробел — пауза, стрелка вправо — следующий номер.');
  if (track && game.phase !== 'listen' && game.phase !== 'mark') $('time-dur').textContent = formatClock(track.duration);
  syncTransport();
  renderHallTitle();
  syncHallRevealButton();
  renderBoard();
  paintBag();
}

function renderBoard() {
  var root = $('board');
  var game = state.game;
  if (!game) {
    root.innerHTML = '';
    return;
  }
  var n = game.order.length;
  var cols = n <= 9 ? 3 : n <= 16 ? 4 : n <= 25 ? 5 : (state.hall ? Math.min(12, Math.max(8, Math.round(Math.sqrt(n * 1.7)))) : 6);
  root.classList.toggle('is-dense', n > 16);
  root.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
  root.style.gridTemplateRows = state.hall && n ? 'repeat(' + Math.ceil(n / cols) + ', minmax(0, 1fr))' : '';
  var locked = !!(game.auto && !game.finished);
  root.innerHTML = game.order.map(function (id, index) {
    var current = index === game.index;
    var played = game.played.indexOf(id) !== -1;
    var cls = current ? ' is-current' : (played ? ' is-played' : '');
    return '<button type="button" class="cell' + cls + '" data-action="play-cell" data-index="' + index +
      '"' + (locked ? ' disabled' : '') +
      ' aria-label="Номер ' + (index + 1) + '">' + (index + 1) + '</button>';
  }).join('');
}

function renderPlayed() {
  var root = $('played-list');
  if (!state.game || !state.game.played.length) {
    root.innerHTML = '<li class="empty">Пока тишина.</li>';
    return;
  }
  var current = state.game.index >= 0 ? state.game.order[state.game.index] : null;
  var list = state.game.played.slice().reverse();
  root.innerHTML = list.map(function (id, index) {
    var number = list.length - index;
    var cls = id === current ? ' class="is-current"' : '';
    return '<li' + cls + '>' + number + '. ' + esc(trackName(id)) + '</li>';
  }).join('');
}

function rankedCards() {
  var played = playedSet();
  return state.cards.map(function (card) {
    return {
      card: card,
      result: LottoLogic.evaluateCard(card.cells, state.settings.size, played, state.settings.win)
    };
  }).sort(function (a, b) {
    return a.result.missing - b.result.missing || a.card.number - b.card.number;
  });
}

function renderLeaders() {
  var root = $('leaders');
  if (!state.game) {
    root.innerHTML = '';
    return;
  }
  root.innerHTML = rankedCards().slice(0, 8).map(function (row) {
    var label = row.result.won ? 'Лото' : 'ещё ' + row.result.missing;
    return '<li><button type="button" data-action="inspect" data-number="' + row.card.number + '">№' +
      String(row.card.number).padStart(2, '0') + ' · ' + label + ' · ' +
      row.result.hitCount + '/' + row.result.total + '</button></li>';
  }).join('');
}

function verdictText(result) {
  if (!result.won) {
    return 'Рано. До победы не хватает ' + result.missing + ' ' + lackNoun(result.missing) +
      '. На карточке уже звучало ' + result.hitCount + ' из ' + result.total + '.';
  }
  if (state.settings.win === 'full') return 'Вся карточка закрыта.';
  return 'Есть закрытая линия. На карточке звучало ' + result.hitCount + ' из ' + result.total + '.';
}

function renderInspect() {
  var root = $('inspect');
  if (!state.inspect || !state.game) {
    root.innerHTML = '';
    return;
  }
  var card = null;
  for (var i = 0; i < state.cards.length; i++) {
    if (state.cards[i].number === state.inspect) card = state.cards[i];
  }
  if (!card) {
    root.innerHTML = '<p>Карточки с номером ' + esc(state.inspect) + ' нет.</p>';
    return;
  }
  var result = LottoLogic.evaluateCard(card.cells, state.settings.size, playedSet(), state.settings.win);
  var win = new Set();
  result.lines.forEach(function (line) {
    line.indexes.forEach(function (index) { win.add(index); });
  });
  root.innerHTML = '<div class="verdict">' +
    (result.won ? '<p class="stamp">Лото</p>' : '') +
    '<p>' + esc(verdictText(result)) + '</p></div>' +
    '<div class="grid size-' + state.settings.size + '">' +
    gridHtml(card.cells, { hit: playedSet(), win: win }) + '</div>';
}

function renderGameScreen() {
  var hasCards = state.cards.length > 0;
  $('game-empty').hidden = hasCards;
  $('game-gate').hidden = !hasCards || !!state.game;
  $('game-live').hidden = !state.game;
  if (hasCards) {
    var n = state.cards.length;
    $('gate-party').textContent = state.party;
    $('gate-count').textContent = n + ' ' + plural(n, 'карточка готова', 'карточки готовы', 'карточек готовы');
  }
  renderPhoneDesk();
  $('game-live').classList.toggle('is-auto', !!(state.game && state.game.auto));
  if (state.game) {
    renderGameMeta();
    renderPlayed();
    renderLeaders();
    renderInspect();
  }
}

function addressRank(ip) {
  if (ip.indexOf('192.168.') === 0) return 0;
  if (ip.indexOf('10.') === 0) return 1;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return 2;
  if (ip.indexOf('169.254.') === 0) return 4;
  return 3;
}

function rankedAddresses(list) {
  return (list || []).filter(Boolean).slice().sort(function (a, b) {
    return addressRank(a) - addressRank(b) || String(a).localeCompare(b);
  });
}

function rememberedHost() {
  try { return sessionStorage.getItem('lotto-join-host') || ''; }
  catch (err) { return ''; }
}

function joinHost() {
  if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return location.hostname;
  var select = $('join-host');
  if (select && select.value) return select.value;
  var saved = rememberedHost();
  var list = rankedAddresses(state.phone && state.phone.addresses);
  if (saved && list.indexOf(saved) !== -1) return saved;
  return list[0] || '';
}

function joinUrl() {
  var host = joinHost();
  if (!host) return '';
  var port = location.port ? (':' + location.port) : '';
  return 'https://' + host + port + '/play';
}

function drawQr(el, url) {
  if (!el) return;
  if (!url) {
    el.dataset.url = '';
    el.innerHTML = '';
    return;
  }
  if (el.dataset.url === url) return;
  el.dataset.url = url;
  if (typeof qrcode !== 'function') {
    el.textContent = url;
    return;
  }
  var qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2 });
}

function renderPhoneDesk() {
  var phone = state.settings.delivery === 'phone';
  var hasCards = state.cards.length > 0;
  var info = state.phone || { claimed: [], addresses: [] };
  var claimed = info.claimed || [];
  var total = hasCards ? state.cards.length : 0;
  var line = !phone ? '' : (hasCards
    ? ('На телефонах ' + claimed.length + ' из ' + total)
    : 'Сначала соберите карточки — потом здесь появится код.');
  $('phone-desk').hidden = !phone;
  $('paper-note').hidden = phone;
  $('delivery-paper').classList.toggle('is-on', !phone);
  $('delivery-paper').setAttribute('aria-pressed', phone ? 'false' : 'true');
  $('delivery-phone').classList.toggle('is-on', phone);
  $('delivery-phone').setAttribute('aria-pressed', phone ? 'true' : 'false');
  $('claim-line').textContent = line;
  $('gate-claim').textContent = line;
  $('hall-claim').textContent = !hasCards || claimed.length >= total
    ? 'Все карточки разобраны'
    : ('Наведите камеру — осталось ' + (total - claimed.length));
  var list = $('claim-list');
  if (!phone || !hasCards) list.innerHTML = '';
  else if (!claimed.length) list.innerHTML = '<li class="empty">Пока никто не сканировал.</li>';
  else list.innerHTML = claimed.map(function (item) {
    return '<li>№' + String(item.number).padStart(2, '0') + ' · на телефоне</li>';
  }).join('');
  var addresses = rankedAddresses(info.addresses);
  var select = $('join-host');
  var remoteHost = location.hostname !== 'localhost' && location.hostname !== '127.0.0.1';
  $('join-host-label').hidden = !phone || remoteHost || addresses.length < 2;
  var signature = addresses.join('|');
  if (select.dataset.signature !== signature) {
    var current = select.value || rememberedHost();
    select.innerHTML = addresses.map(function (ip) {
      return '<option value="' + esc(ip) + '">' + esc(ip) + '</option>';
    }).join('');
    if (current && addresses.indexOf(current) !== -1) select.value = current;
    select.dataset.signature = signature;
  }
  var url = phone && hasCards ? joinUrl() : '';
  drawQr($('qr-cards'), url);
  drawQr($('qr-gate'), url);
  drawQr($('qr-hall'), url);
  $('join-url').textContent = url;
  var warn = $('join-warn');
  var showWarn = phone && hasCards && !url;
  warn.hidden = !showWarn;
  warn.textContent = showWarn ? 'Телефоны не откроют localhost. Подключите компьютер к той же сети Wi-Fi, что и гости.' : '';
  $('gate-phone').hidden = !(phone && hasCards);
  $('hall-join').hidden = !(phone && hasCards && claimed.length < total);
  $('gate-lead').textContent = phone
    ? 'Покажите код гостям: каждый сканирует по очереди и получает свою карточку. Потом выберите, кто ведёт партию.'
    : 'Распечатайте карточки. Самому — номера на поле. Автоматически — бочонки сами прыгают из мешка. По очереди — каждый достаёт свой.';
}

function setDelivery(mode) {
  if (!state.ready || !serverOk) return;
  var next = mode === 'phone' ? 'phone' : 'paper';
  if (state.settings.delivery === next) return;
  state.settings.delivery = next;
  renderPhoneDesk();
  persist();
  refreshClaims();
}

function roundIsRunning() {
  var game = state.game;
  if (!game) return false;
  if (game.holdUntil && game.holdUntil > Date.now()) return true;
  if (game.phase === 'draw') return true;
  if (game.phase === 'mark' && game.markUntil != null && game.markUntil > Date.now()) return true;
  return !!(game.phase === 'listen' && audio && !audio.paused && !audio.ended);
}

function holdTurn(ms) {
  if (!state.game) return;
  var until = Date.now() + ms;
  if (!state.game.holdUntil || state.game.holdUntil < until) state.game.holdUntil = until;
}

function reopenTurnIfIdle() {
  var game = state.game;
  if (!serverOk || !game || game.pace !== 'turns' || game.finished || game.accepting !== false || game.reopening) return;
  if (roundIsRunning()) return;
  game.reopening = true;
  api('/api/game/ready', { method: 'POST' }).then(function (data) {
    if (state.game) state.game.reopening = false;
    if (data && data.game) adoptDesk(data.game, true);
  }).catch(function () {
    if (state.game) state.game.reopening = false;
  });
}

function refreshClaims() {
  if (!serverOk) return;
  if (state.settings.delivery !== 'phone' && !(state.game && state.game.auto)) return;
  api('/api/claims').then(function (data) {
    if (!data) return;
    state.phone = data;
    if (data.game) adoptDesk(data.game, false);
    renderPhoneDesk();
    reopenTurnIfIdle();
  }).catch(function () {});
}

function watchClaims() {
  if (claimTimer) return;
  claimTimer = setInterval(refreshClaims, 2000);
  refreshClaims();
}

function renderAll() {
  renderTrackList();
  updateStats();
  renderCards();
  renderGameScreen();
  setView(state.view);
  syncTitle();
}

function fillSettingsForm(settings) {
  var s = settings || state.settings;
  var prevFlag = reading;
  reading = true;
  $('set-size').value = String(s.size);
  $('set-count').value = String(s.count);
  $('set-win').value = s.win;
  $('set-free').checked = !!s.freeCenter;
  $('set-free').disabled = s.size % 2 === 0;
  $('set-only').checked = !!s.onlyUsed;
  $('set-clip').value = String(clipSeconds(s.clip));
  $('set-mark').value = String(markSeconds(s.mark));
  reading = prevFlag;
  renderPhoneDesk();
}

function readForm(prev) {
  var size = Number($('set-size').value);
  var safeSize = LottoLogic.normalizeSize(size);
  var freeEl = $('set-free');
  if (safeSize % 2 === 0) {
    freeEl.checked = false;
    freeEl.disabled = true;
  } else freeEl.disabled = false;
  var countRaw = Number($('set-count').value);
  var count = Number.isFinite(countRaw) && countRaw >= 1 ? Math.min(80, Math.round(countRaw)) : prev.count;
  var winValue = $('set-win').value;
  var win = Object.prototype.hasOwnProperty.call(LottoLogic.WIN_RULES, winValue) ? winValue : 'any';
  return {
    size: safeSize,
    count: count,
    freeCenter: !!freeEl.checked,
    win: win,
    onlyUsed: $('set-only').checked,
    delivery: state.settings.delivery === 'phone' ? 'phone' : 'paper',
    clip: clipSeconds($('set-clip').value),
    mark: markSeconds($('set-mark').value)
  };
}

function chosenTime(value, fallback) {
  var n = Number(value == null ? fallback : value);
  return TIME_CHOICES.indexOf(n) >= 0 ? n : 30;
}

function clipSeconds(value) {
  return chosenTime(value, state.settings.clip);
}

function markSeconds(value) {
  return chosenTime(value, state.settings.mark);
}

function listenPhrase() {
  var clip = clipSeconds();
  return clip === 0 ? 'вся песня' : (clip + ' секунд из середины');
}

function markPhrase() {
  var mark = markSeconds();
  return mark === 0 ? 'отметка без таймера' : (mark + ' секунд на отметку');
}

function dropParty() {
  stopAudio();
  setHall(false);
  state.cards = [];
  state.party = '';
  state.warning = '';
  state.game = null;
  state.inspect = null;
}

function onSettingsChange(event) {
  if (reading || !state.ready) return;
  reading = true;
  try {
    var prev = {
      size: state.settings.size,
      count: state.settings.count,
      freeCenter: state.settings.freeCenter,
      win: state.settings.win,
      onlyUsed: state.settings.onlyUsed,
      delivery: state.settings.delivery,
      clip: state.settings.clip,
      mark: state.settings.mark
    };
    var next = readForm(prev);
    var structureChanged = next.size !== prev.size || next.freeCenter !== prev.freeCenter;
    if (structureChanged && (state.cards.length || state.game)) {
      var agreed = window.confirm('Смена сетки или джокера сбросит карточки и текущую партию. Продолжить?');
      if (!agreed) {
        fillSettingsForm(prev);
        return;
      }
      dropParty();
    }
    state.settings = next;
    if (event && event.type === 'change' && event.target && event.target.id === 'set-count') {
      $('set-count').value = String(next.count);
    }
    updateHint();
    if (state.cards.length) {
      renderCardPreview();
      renderPrint();
      renderGameScreen();
    } else {
      renderCards();
      renderGameScreen();
    }
    updateStats();
    syncTitle();
    persist();
  } finally {
    reading = false;
  }
}

function applyTrackName(id) {
  var name = trackName(id);
  document.querySelectorAll('[data-track="' + cssId(id) + '"]').forEach(function (el) {
    el.textContent = name;
  });
  if (state.game && state.game.index >= 0 && state.game.order[state.game.index] === id) renderGameMeta();
  renderPlayed();
  renderInspect();
}

function onTrackInput(event) {
  var input = event.target.closest('[data-field="name"]');
  if (!input) return;
  var row = input.closest('[data-id]');
  var track = trackById(row.dataset.id);
  if (!track) return;
  track.name = input.value;
  scheduleTrackSave(track);
  applyTrackName(track.id);
}

function onTrackBlur(event) {
  var input = event.target.closest('[data-field="name"]');
  if (!input) return;
  var row = input.closest('[data-id]');
  var track = trackById(row.dataset.id);
  if (!track) return;
  if (!track.name.trim()) {
    track.name = 'Без названия';
    input.value = track.name;
    applyTrackName(track.id);
  }
  scheduleTrackSave(track);
}

async function addFiles(fileList) {
  if (!state.ready) return;
  if (!serverOk) {
    toast('Сервер не отвечает. Обновите страницу.');
    return;
  }
  if (uploading) {
    toast('Дождитесь окончания загрузки.');
    return;
  }
  var files = Array.prototype.slice.call(fileList || []);
  if (!files.length) return;
  uploading = true;
  var added = 0;
  var dupes = 0;
  var skipped = 0;
  var created = [];
  toast('Загружаем на сервер…');
  try {
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      if (!file || !file.size || !isAudioFile(file)) {
        skipped += 1;
        continue;
      }
      var key = sourceKey(file);
      if (state.tracks.some(function (track) { return track.sourceKey === key; })) {
        dupes += 1;
        continue;
      }
      try {
        var result = await uploadTrack(file);
        if (!result || result.duplicate || !result.track) {
          dupes += 1;
          continue;
        }
        var track = trackFromRecord(result.track);
        track.durationPending = true;
        state.tracks.push(track);
        created.push(track);
        added += 1;
      } catch (err) {
        console.error(err);
        skipped += 1;
      }
    }
  } finally {
    uploading = false;
  }
  renderTrackList();
  updateStats();
  updateHint();
  if (!added && !dupes && skipped) toast('Эти файлы не похожи на музыку.');
  else if (added) {
    var message = 'Добавили ' + added + ' ' + plural(added, 'трек', 'трека', 'треков');
    if (dupes) message += ', пропустили ' + dupes + ' ' + plural(dupes, 'повтор', 'повтора', 'повторов');
    toast(message);
  } else if (dupes) toast('Такие файлы уже есть в списке.');
  else if (skipped) toast('Сервер не принял файлы.');
  persist();
  created.forEach(function (track) {
    readDuration(track.url).then(function (seconds) {
      if (!trackById(track.id)) return;
      track.duration = seconds;
      track.durationPending = false;
      var el = document.querySelector('[data-dur="' + cssId(track.id) + '"]');
      if (el) el.textContent = durationLabel(track);
      updateStats();
      if (state.game && state.game.index >= 0 && state.game.order[state.game.index] === track.id) {
        $('time-dur').textContent = formatClock(seconds);
      }
      putTrack(track);
    });
  });
}

function removeTrack(id) {
  if (uploading) {
    toast('Дождитесь окончания загрузки.');
    return;
  }
  var track = trackById(id);
  if (!track) return;
  var onCard = state.cards.some(function (card) { return card.cells.indexOf(id) !== -1; });
  var wasCurrent = !!(state.game && state.game.index >= 0 && state.game.order[state.game.index] === id);
  if (wasCurrent) stopAudio();
  state.tracks = state.tracks.filter(function (item) { return item.id !== id; });
  if (onCard) {
    dropParty();
    toast('Карточки сброшены: с них ушёл удалённый трек.');
  } else if (state.game && (state.game.order.indexOf(id) !== -1 || state.game.played.indexOf(id) !== -1)) {
    state.game.order = state.game.order.filter(function (item) { return item !== id; });
    state.game.played = state.game.played.filter(function (item) { return item !== id; });
    if (!state.game.order.length) {
      state.game = null;
    } else if (state.game.index >= state.game.order.length) {
      state.game.index = state.game.order.length - 1;
    }
    if (wasCurrent && state.game && state.game.index >= 0) {
      var current = trackById(state.game.order[state.game.index]);
      if (current) audio.src = current.url;
    }
  }
  deleteTrack(id).catch(function (err) { console.error(err); });
  renderAll();
  persist();
}

function sortTracks() {
  state.tracks.sort(function (a, b) {
    return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
  });
  renderTrackList();
  persist();
}

function clearLibrary() {
  if (uploading) {
    toast('Дождитесь окончания загрузки.');
    return;
  }
  if (!state.tracks.length) return;
  if (!window.confirm('Удалить все треки, карточки и партию с сервера?')) return;
  dropParty();
  state.tracks = [];
  $('track-search').value = '';
  renderAll();
  if (!serverOk) return;
  persistQueue = persistQueue.then(function () {
    return api('/api/tracks', { method: 'DELETE' });
  }).catch(function (err) {
    console.error(err);
    toast('Не получилось очистить полку на сервере.');
  });
  toast('Полка пустая.');
}

function generate() {
  if (!state.ready) return;
  if (!serverOk) {
    toast('Сервер не отвечает. Обновите страницу.');
    return;
  }
  $('set-count').value = String(state.settings.count);
  var need = LottoLogic.cellsNeeded(state.settings.size, state.settings.freeCenter);
  if (state.tracks.length < need) {
    toast('Нужно минимум ' + need + ' ' + plural(need, 'трек', 'трека', 'треков') + '.');
    return;
  }
  if ((state.cards.length || state.game) && !window.confirm('Собрать карточки заново? Старые распечатки и текущая партия перестанут подходить.')) return;
  var result = LottoLogic.generateCards(state.tracks.map(function (track) { return track.id; }), state.settings);
  if (!result.ok) {
    toast(result.error);
    return;
  }
  dropParty();
  state.cards = result.cards;
  state.party = result.party;
  state.warning = result.warning || '';
  renderAll();
  persist();
  if (result.warning) toast(result.warning);
  else toast('Партия ' + result.party + ' собрана.');
}

function printCards() {
  if (!state.cards.length) {
    toast('Сначала соберите карточки.');
    return;
  }
  renderPrint();
  window.print();
}

function ticketNo(number) {
  return String(number).padStart(2, '0');
}

function songsLeft(n) {
  if (n === 1) return 'осталась 1 песня';
  return 'осталось ' + n + ' ' + plural(n, 'песня', 'песни', 'песен');
}

function paintBag() {
  var game = state.game;
  var show = !!(game && game.auto);
  $('bag-show').hidden = !show;
  $('lotto-call-wrap').hidden = !show || !!game.finished;
  $('vinyl').hidden = show;
  if (!show) {
    $('lotto-results').hidden = true;
    return;
  }
  var index = game.phase === 'draw' && game.pending != null ? game.pending : game.index;
  var barrel = $('barrel');
  var visible = index != null && index >= 0;
  barrel.hidden = !visible;
  if (visible) {
    $('barrel-no').textContent = String(index + 1);
    if (game.phase === 'draw') {
      barrel.classList.remove('is-out');
      void barrel.offsetWidth;
      barrel.classList.add('is-out');
    }
  }
  var left = Array.isArray(game.bag) ? game.bag.length : Math.max(0, game.order.length - game.played.length);
  $('bag-line').textContent = game.finished
    ? (game.winner ? 'Мешок закрыт' : 'Мешок пуст')
    : 'В мешке ' + left + ' ' + plural(left, 'бочонок', 'бочонка', 'бочонков');
  if (game.finished) renderLottoResults();
  else $('lotto-results').hidden = true;
}

function renderLottoResults() {
  var game = state.game;
  if (!game) return;
  var report = LottoLogic.lottoReport(
    state.cards,
    state.settings.size,
    game.played,
    state.settings.win,
    game.winner
  );
  var html = '';
  if (report.winner) {
    html += '<p class="lotto-winner">Билет № ' + ticketNo(report.winner.number) + '</p>';
  } else {
    html += '<p class="lotto-winner">Мешок пуст</p>';
  }
  html += '<h3>Собрали и не заметили</h3>';
  if (!report.unnoticed.length) html += '<p>Таких билетов нет.</p>';
  else {
    html += '<ol>' + report.unnoticed.map(function (row) {
      return '<li>№ ' + ticketNo(row.number) + ' · на ' + row.at + '-м бочонке</li>';
    }).join('') + '</ol>';
  }
  html += '<h3>Ещё не собрали</h3>';
  if (!report.open.length) html += '<p>Все билеты уже закрыты.</p>';
  else {
    html += '<ol>' + report.open.map(function (row) {
      return '<li>№ ' + ticketNo(row.number) + ' · ' + songsLeft(row.missing) + '</li>';
    }).join('') + '</ol>';
  }
  $('lotto-results').innerHTML = html;
  $('lotto-results').hidden = false;
}

function hideSalute() {
  if (saluteTimer) {
    clearTimeout(saluteTimer);
    saluteTimer = 0;
  }
  var root = $('salute');
  root.hidden = true;
  var canvas = $('salute-canvas');
  var ctx = canvas.getContext('2d');
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function playSalute(number) {
  hideSalute();
  var root = $('salute');
  $('salute-no').textContent = 'Билет № ' + ticketNo(number);
  root.hidden = false;
  var canvas = $('salute-canvas');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  saluteTimer = setTimeout(hideSalute, reduce ? 2200 : 4600);
  if (reduce) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var w = canvas.width = window.innerWidth;
  var h = canvas.height = window.innerHeight;
  var sparks = [];
  var frame = 0;
  function burst(x, y) {
    var colors = ['#d63a2f', '#f3d2a4', '#fffaf1', '#ffd36a', '#a67c3d'];
    for (var i = 0; i < 42; i++) {
      var angle = Math.random() * Math.PI * 2;
      var speed = 1.4 + Math.random() * 3.6;
      sparks.push({
        x: x,
        y: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        g: 0.035 + Math.random() * 0.03,
        life: 46 + Math.random() * 28,
        color: colors[i % colors.length],
        r: 2 + Math.random() * 2.2
      });
    }
  }
  burst(w * 0.28, h * 0.38);
  burst(w * 0.72, h * 0.34);
  function tick() {
    if (root.hidden) return;
    frame += 1;
    if (frame === 14) burst(w * 0.5, h * 0.26);
    if (frame === 32) burst(w * 0.18, h * 0.48);
    if (frame === 46) burst(w * 0.82, h * 0.44);
    ctx.clearRect(0, 0, w, h);
    sparks.forEach(function (spark) {
      spark.x += spark.vx;
      spark.y += spark.vy;
      spark.vy += spark.g;
      spark.life -= 1;
      ctx.globalAlpha = Math.max(0, spark.life / 64);
      ctx.fillStyle = spark.color;
      ctx.beginPath();
      ctx.arc(spark.x, spark.y, spark.r, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    sparks = sparks.filter(function (spark) { return spark.life > 0; });
    if (frame < 200) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function finishGame(winner) {
  if (!state.game || state.game.finished) return;
  clearRoundTimer();
  clearDrawTimer();
  state.game.finished = true;
  state.game.winner = winner || null;
  state.game.phase = 'over';
  state.game.pending = null;
  audio.pause();
  $('game-status').classList.remove('is-mark');
  $('seek').classList.remove('is-mark');
  $('lotto-form').hidden = true;
  $('lotto-miss').hidden = true;
  setStatus(winner ? 'Лото! Билет № ' + ticketNo(winner) + '.' : 'Мешок пуст. Смотрим, кто уже собрал линию.');
  renderGameScreen();
  persist();
  if (winner) playSalute(winner);
}

function adoptDesk(desk, silent) {
  var game = state.game;
  if (!game || !desk || !game.auto) return;
  var rev = Number(desk.rev) || 0;
  if (rev < (game.rev || 0)) return;
  var prev = game.index;
  game.rev = rev;
  if (Array.isArray(desk.bag)) game.bag = desk.bag.slice();
  if (Array.isArray(desk.played)) game.played = desk.played.slice();
  if (Number.isFinite(Number(desk.index))) game.index = Number(desk.index);
  game.finished = !!desk.finished;
  game.winner = desk.winner || null;
  game.accepting = desk.accepting !== false;
  game.turnCardId = desk.turnCardId || '';
  game.turnNumber = desk.turnNumber || null;
  if (desk.pace === 'turns' || desk.pace === 'auto') game.pace = desk.pace;
  if (game.finished && game.phase !== 'over') {
    game.phase = 'over';
    audio.pause();
    clearRoundTimer();
    clearDrawTimer();
    renderGameScreen();
    if (game.winner && !game.saluted) {
      game.saluted = true;
      playSalute(game.winner);
    }
    return;
  }
  var sameReveal = game.pending === game.index && (game.phase === 'draw' || game.phase === 'listen');
  if (!silent && !game.drawing && game.index !== prev && game.index >= 0 && !sameReveal) revealBarrel(game.index);
  else renderGameMeta();
}

function revealBarrel(index) {
  var game = state.game;
  if (!game || game.finished || index < 0) return;
  clearDrawTimer();
  clearRoundTimer();
  audio.pause();
  game.phase = 'draw';
  game.pending = index;
  holdTurn(5000);
  $('game-status').classList.remove('is-mark');
  $('seek').classList.remove('is-mark');
  setStatus('Из мешка бочонок ' + (index + 1) + '.');
  renderGameMeta();
  drawTimer = setTimeout(function () {
    drawTimer = 0;
    if (!state.game || state.game.finished || state.game.pending !== index) return;
    loadTrack(index, true);
  }, 1600);
}

function requestDraw() {
  var game = state.game;
  if (!game || !game.auto || game.finished) return Promise.resolve(null);
  if (serverOk) {
    game.drawing = true;
    return api('/api/game/draw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    }).then(function (data) {
      if (state.game) state.game.drawing = false;
      if (data && data.game) adoptDesk(data.game, true);
      return data;
    }).catch(function (err) {
      if (state.game) state.game.drawing = false;
      throw err;
    });
  }
  if (!game.bag || !game.bag.length) return Promise.resolve({ drawn: false, index: game.index });
  var index = game.bag.pop();
  game.index = index;
  var id = game.order[index];
  if (id && game.played.indexOf(id) === -1) game.played.push(id);
  return Promise.resolve({ drawn: true, index: index });
}

function queueBarrel() {
  var game = state.game;
  if (!game || !game.auto || game.finished || game.pace === 'turns' || game.drawing) return;
  requestDraw().then(function (data) {
    if (!state.game || state.game.finished) return;
    if (!data || !data.drawn) {
      finishGame(state.game.winner);
      return;
    }
    revealBarrel(data.index);
  }).catch(function () {
    toast('Не удалось достать бочонок. Попробуйте ещё раз.');
  });
}

function pullBarrel() {
  var game = state.game;
  if (!game || game.pace !== 'turns' || game.finished) return;
  if (state.settings.delivery === 'phone') {
    toast(game.turnNumber ? ('Сейчас ход билета № ' + ticketNo(game.turnNumber) + '.') : 'Бочонок достаёт телефон с билетом.');
    return;
  }
  if (game.accepting === false) {
    toast('Дослушайте песню, потом достаньте следующий бочонок.');
    return;
  }
  requestDraw().then(function (data) {
    if (!state.game) return;
    if (!data || !data.drawn) finishGame(state.game.winner);
    else revealBarrel(data.index);
  }).catch(function () {
    toast('Не удалось достать бочонок. Попробуйте ещё раз.');
  });
}

function showLottoMiss(text) {
  var el = $('lotto-miss');
  el.hidden = false;
  el.textContent = text;
}

function claimLotto(raw) {
  if (!state.game || !state.game.auto || state.game.finished) return;
  var n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    showLottoMiss('Напишите номер билета.');
    return;
  }
  api('/api/game/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: n })
  }).then(function (data) {
    if (!data || data.reason === 'missing') {
      showLottoMiss('Билета с таким номером нет.');
      return;
    }
    if (!data.won) {
      showLottoMiss('Пока не лото. Сверьте отметки сами — партия идёт дальше.');
      return;
    }
    $('lotto-miss').hidden = true;
    if (data.game) adoptDesk(data.game, true);
    if (state.game && !state.game.saluted) {
      state.game.saluted = true;
      playSalute(data.number || n);
    }
    if (state.game) {
      state.game.finished = true;
      state.game.winner = data.number || n;
      state.game.phase = 'over';
    }
    renderGameScreen();
  }).catch(function () {
    showLottoMiss('Не удалось сверить билет. Попробуйте ещё раз.');
  });
}

function startGame(mode, pace) {
  var used = new Set();
  state.cards.forEach(function (card) {
    card.cells.forEach(function (id) { if (id) used.add(id); });
  });
  var pool = state.tracks.filter(function (track) {
    return track.url && (!state.settings.onlyUsed || used.has(track.id));
  }).map(function (track) { return track.id; });
  if (!pool.length) {
    toast('В колоде нет треков.');
    return;
  }
  stopAudio();
  hideSalute();
  state.inspect = null;
  var auto = mode === 'auto';
  var prevRev = state.game && state.game.rev || 0;
  var order = LottoLogic.shuffle(pool);
  var bag = [];
  if (auto) {
    for (var i = 0; i < order.length; i++) bag.push(i);
    bag = LottoLogic.shuffle(bag);
  }
  state.game = {
    order: order,
    index: -1,
    played: [],
    bag: bag,
    hallReveal: false,
    auto: auto,
    pace: auto ? (pace === 'turns' ? 'turns' : 'auto') : '',
    finished: false,
    winner: null,
    accepting: true,
    turnCardId: '',
    turnNumber: null,
    rev: prevRev + 1,
    phase: null,
    pending: null,
    saluted: false
  };
  $('lotto-form').hidden = true;
  $('lotto-miss').hidden = true;
  $('lotto-num').value = '';
  if (state.game.pace === 'turns') setStatus('Мешок завязан. Доставайте бочонки по очереди.');
  else if (auto) setStatus('Мешок завязан. Сейчас достанем первый бочонок.');
  else setStatus('Поле готово. Нажмите номер: ' + listenPhrase() + ', затем ' + markPhrase() + '.');
  renderGameScreen();
  persist().then(function () {
    if (state.game && state.game.auto && state.game.pace !== 'turns') queueBarrel();
  });
}

function restartDeck() {
  if (!state.cards.length) return;
  var auto = !!(state.game && state.game.auto);
  var pace = state.game && state.game.pace === 'turns' ? 'turns' : 'auto';
  if (state.game && !window.confirm(auto
    ? 'Завязать мешок заново? Карточки те же, бочонки и крики «Лото!» сбросятся.'
    : 'Перемешать колоду заново? Карточки те же, прозвучавшие треки сбросятся.')) return;
  startGame(auto ? 'auto' : 'manual', auto ? pace : '');
}

function paintRound() {
  var game = state.game;
  var status = $('game-status');
  var seek = $('seek');
  if (!game || game.index < 0) return;
  if (game.phase === 'listen') {
    status.classList.remove('is-mark');
    seek.classList.remove('is-mark');
    if (!Number.isFinite(game.clipEnd)) {
      var whole = Number.isFinite(audio.duration) ? audio.duration : 0;
      var heard = Math.max(0, audio.currentTime || 0);
      setStatus(audio.paused ? 'Пауза · вся песня' : 'Играет вся песня');
      $('time-now').textContent = formatClock(heard);
      $('time-dur').textContent = whole ? formatClock(whole) : '∞';
      var wholeRatio = whole ? Math.min(1, heard / whole) : 0;
      $('seek-bar').style.width = (wholeRatio * 100) + '%';
      seek.setAttribute('aria-valuenow', String(Math.round(wholeRatio * 100)));
      return;
    }
    var span = Math.max(0, (game.clipEnd || 0) - (game.clipStart || 0));
    var played = Math.min(span, Math.max(0, audio.currentTime - (game.clipStart || 0)));
    var left = Math.max(0, span - played);
    setStatus((audio.paused ? 'Пауза · середина · ещё ' : 'Середина трека · ещё ') + formatClock(left));
    $('time-now').textContent = formatClock(played);
    $('time-dur').textContent = formatClock(span || clipSeconds());
    var ratio = span ? played / span : 0;
    $('seek-bar').style.width = (ratio * 100) + '%';
    seek.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    return;
  }
  if (game.phase === 'mark') {
    status.classList.add('is-mark');
    seek.classList.add('is-mark');
    if (game.markUntil == null) {
      setStatus('Отмечайте без таймера. Следующий номер — когда будете готовы.');
      $('time-now').textContent = '—';
      $('time-dur').textContent = '∞';
      $('seek-bar').style.width = '100%';
      seek.setAttribute('aria-valuenow', '100');
      return;
    }
    var limit = Math.max(1, markSeconds());
    var ms = Math.max(0, game.markUntil - Date.now());
    setStatus('Отмечайте · ' + formatClock(Math.ceil(ms / 1000)));
    $('time-now').textContent = formatClock(Math.ceil(ms / 1000));
    $('time-dur').textContent = formatClock(limit);
    $('seek-bar').style.width = (ms / (limit * 1000) * 100) + '%';
    seek.setAttribute('aria-valuenow', String(Math.round(ms / (limit * 10))));
  }
}

function beginMark() {
  if (!state.game || state.game.phase !== 'listen') return;
  state.game.phase = 'mark';
  audio.pause();
  clearRoundTimer();
  var mark = markSeconds();
  if (mark === 0) {
    state.game.markUntil = null;
    state.game.phase = 'done';
    $('game-status').classList.remove('is-mark');
    $('seek').classList.remove('is-mark');
    syncTransport();
    if (state.game.auto && state.game.pace === 'turns') releaseTurn();
    else setStatus('Отмечайте без таймера. Следующий номер — когда будете готовы.');
    return;
  }
  state.game.markUntil = Date.now() + mark * 1000;
  roundTimer = setInterval(tickMark, 200);
  tickMark();
  syncTransport();
}

function releaseTurn() {
  var empty = !(state.game && state.game.bag && state.game.bag.length);
  api('/api/game/ready', { method: 'POST' }).then(function (data) {
    if (data && data.game && state.game) adoptDesk(data.game, true);
    if (empty && state.game && !state.game.finished) finishGame(state.game.winner);
    else if (state.game && !empty) {
      setStatus(markSeconds() === 0
        ? 'Отмечайте без таймера. Следующий бочонок — когда будете готовы.'
        : 'Можно доставать следующий бочонок.');
      renderGameMeta();
    }
  }).catch(function () {
    if (state.game) state.game.accepting = true;
    renderGameMeta();
  });
}

function tickMark() {
  if (!state.game || state.game.phase !== 'mark') {
    clearRoundTimer();
    return;
  }
  if (state.game.markUntil == null) return;
  var left = state.game.markUntil - Date.now();
  paintRound();
  if (left > 0) return;
  clearRoundTimer();
  state.game.phase = 'done';
  $('game-status').classList.remove('is-mark');
  $('seek').classList.remove('is-mark');
  if (state.game.auto) {
    if (state.game.pace === 'turns') {
      releaseTurn();
      return;
    }
    if (!(state.game.bag && state.game.bag.length)) finishGame(state.game.winner);
    else queueBarrel();
    return;
  }
  if (state.game.index >= state.game.order.length - 1) {
    setStatus('Колода закончилась. Самое время проверить карточки.');
    syncTransport();
    return;
  }
  nextTrack();
}

function armClip(trackId, autoplay) {
  var token = {};
  state.game.clipToken = token;
  state.game.clipLive = false;
  state.game.clipHeard = false;
  var started = false;
  function detach() {
    audio.removeEventListener('loadedmetadata', onReady);
    audio.removeEventListener('durationchange', onReady);
  }
  function onReady() {
    if (!state.game || state.game.clipToken !== token || started) {
      detach();
      return;
    }
    if (state.game.order[state.game.index] !== trackId) return;
    var src = audio.currentSrc || audio.src || '';
    if (src.indexOf(trackId) === -1 && src.indexOf(encodeURIComponent(trackId)) === -1) return;
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
    started = true;
    detach();
    playFromMiddle();
  }
  function playFromMiddle() {
    if (!state.game || state.game.clipToken !== token) return;
    if (state.game.order[state.game.index] !== trackId) return;
    var window = LottoLogic.clipWindow(audio.duration, clipSeconds());
    state.game.phase = 'listen';
    state.game.clipStart = window.start;
    state.game.clipEnd = window.end;
    state.game.clipLive = false;
    state.game.clipHeard = false;
    paintRound();
    var startPlayback = function () {
      if (!state.game || state.game.clipToken !== token) return;
      var outside = Number.isFinite(window.end) && (audio.currentTime + 0.2 < window.start || audio.currentTime >= window.end - 0.08);
      if (outside && !startPlayback.nudged) {
        startPlayback.nudged = true;
        var onNudged = function () {
          clearTimeout(nudgeGiveUp);
          audio.removeEventListener('seeked', onNudged);
          startPlayback();
        };
        var nudgeGiveUp = setTimeout(function () {
          audio.removeEventListener('seeked', onNudged);
          startPlayback();
        }, 700);
        audio.addEventListener('seeked', onNudged);
        try { audio.currentTime = window.start; } catch (err) {
          clearTimeout(nudgeGiveUp);
          audio.removeEventListener('seeked', onNudged);
          startPlayback();
        }
        return;
      }
      state.game.clipLive = true;
      paintRound();
      if (!autoplay) return;
      var pending = audio.play();
      if (pending && pending.catch) pending.catch(function () {
        setStatus('Браузер не дал включить звук. Нажмите «Играть» ещё раз.');
      });
    };
    if (window.start > 0.05 && Math.abs(audio.currentTime - window.start) > 0.25) {
      var onSeeked = function () {
        clearTimeout(giveUp);
        audio.removeEventListener('seeked', onSeeked);
        startPlayback();
      };
      var giveUp = setTimeout(function () {
        audio.removeEventListener('seeked', onSeeked);
        startPlayback();
      }, 1200);
      audio.addEventListener('seeked', onSeeked);
      try { audio.currentTime = window.start; } catch (err) {
        clearTimeout(giveUp);
        audio.removeEventListener('seeked', onSeeked);
        startPlayback();
      }
      return;
    }
    startPlayback();
  }
  audio.addEventListener('loadedmetadata', onReady);
  audio.addEventListener('durationchange', onReady);
  var readySrc = audio.currentSrc || audio.src || '';
  if ((readySrc.indexOf(trackId) !== -1 || readySrc.indexOf(encodeURIComponent(trackId)) !== -1) && Number.isFinite(audio.duration) && audio.duration > 0) onReady();
}

function loadTrack(index, autoplay) {
  var game = state.game;
  if (!game || game.finished || index < 0 || index >= game.order.length) return;
  clearRoundTimer();
  var id = game.order[index];
  var track = trackById(id);
  if (!track) return;
  game.index = index;
  game.hallReveal = false;
  game.phase = 'listen';
  game.clipStart = null;
  game.clipEnd = null;
  game.clipLive = false;
  game.clipHeard = false;
  holdTurn(5000);
  if (game.played.indexOf(id) === -1) game.played.push(id);
  $('seek-bar').style.width = '0%';
  $('time-now').textContent = '0:00';
  $('time-dur').textContent = clipSeconds() === 0 ? '∞' : formatClock(clipSeconds());
  $('seek').setAttribute('aria-valuenow', '0');
  $('seek').classList.remove('is-mark');
  $('game-status').classList.remove('is-mark');
  armClip(id, autoplay);
  audio.src = track.url;
  audio.load();
  renderGameMeta();
  renderPlayed();
  renderLeaders();
  renderInspect();
  setStatus(clipSeconds() === 0 ? 'Открываем песню…' : 'Открываем середину трека…');
  persist();
}

function nextTrack() {
  if (!state.game || state.game.finished) return;
  clearDrawTimer();
  if (state.game.index + 1 >= state.game.order.length) {
    clearRoundTimer();
    audio.pause();
    if (state.game.auto) {
      finishGame(state.game.winner);
      return;
    }
    state.game.phase = 'done';
    $('game-status').classList.remove('is-mark');
    $('seek').classList.remove('is-mark');
    setStatus('Колода закончилась. Самое время проверить карточки.');
    syncTransport();
    return;
  }
  loadTrack(state.game.index + 1, true);
}

function togglePlay() {
  if (!state.game || state.game.finished) return;
  if (state.game.phase === 'draw' && state.game.pending != null) {
    clearDrawTimer();
    loadTrack(state.game.pending, true);
    return;
  }
  if (state.game.index < 0) return;
  if (state.game.phase === 'mark') {
    loadTrack(state.game.index, true);
    return;
  }
  if (state.game.phase !== 'listen') {
    armClip(state.game.order[state.game.index], true);
    return;
  }
  if (audio.paused) {
    var pending = audio.play();
    if (pending && pending.catch) pending.catch(function () {
      setStatus('Не получилось включить звук.');
    });
  } else audio.pause();
}

function undoTrack() {
  var game = state.game;
  if (!game || game.auto || game.finished || game.index < 0) return;
  var id = game.order[game.index];
  game.played = game.played.filter(function (item) { return item !== id; });
  var prev = game.index - 1;
  if (prev < 0) {
    game.index = -1;
    game.hallReveal = false;
    stopAudio();
    setStatus('Последний трек снят. Колода снова в начале.');
    renderGameMeta();
    renderPlayed();
    renderLeaders();
    renderInspect();
    persist();
    return;
  }
  loadTrack(prev, false);
  audio.pause();
}

function inspectNumber(number) {
  var n = Number(number);
  if (!Number.isInteger(n) || n < 1) {
    toast('Введите номер карточки.');
    return;
  }
  state.inspect = n;
  $('check-num').value = String(n);
  renderInspect();
  persist();
}

function seekTo(event) {
  if (state.game && (state.game.phase === 'listen' || state.game.phase === 'mark')) return;
  if (!audio.duration) return;
  var rect = $('seek').getBoundingClientRect();
  var ratio = (event.clientX - rect.left) / rect.width;
  ratio = Math.min(1, Math.max(0, ratio));
  audio.currentTime = ratio * audio.duration;
}

function restoreSnapshot(snapshot, tracks) {
  var settings = snapshot && snapshot.settings ? snapshot.settings : {};
  var size = LottoLogic.normalizeSize(settings.size);
  var win = Object.prototype.hasOwnProperty.call(LottoLogic.WIN_RULES, settings.win) ? settings.win : 'any';
  var count = Number(settings.count);
  state.settings = {
    size: size,
    count: Number.isFinite(count) ? Math.max(1, Math.min(80, Math.round(count))) : 8,
    freeCenter: !!(settings.freeCenter && size % 2 === 1),
    win: win,
    onlyUsed: settings.onlyUsed !== false,
    delivery: settings.delivery === 'phone' ? 'phone' : 'paper',
    clip: clipSeconds(settings.clip),
    mark: markSeconds(settings.mark)
  };
  state.volume = Number.isFinite(snapshot && snapshot.volume) ? Math.min(1, Math.max(0, snapshot.volume)) : 1;
  var ids = new Set(tracks.map(function (track) { return track.id; }));
  var cards = snapshot && Array.isArray(snapshot.cards) ? snapshot.cards : [];
  var cardSize = 0;
  if (cards.length && cards[0] && Array.isArray(cards[0].cells)) {
    var width = Math.round(Math.sqrt(cards[0].cells.length));
    if (width * width === cards[0].cells.length && (width === 3 || width === 4 || width === 5 || width === 6) &&
      cards.every(function (card) { return card && Array.isArray(card.cells) && card.cells.length === width * width; })) {
      cardSize = width;
    }
  }
  if (cardSize && cardSize !== size) {
    size = cardSize;
    state.settings.size = size;
    state.settings.freeCenter = !!(settings.freeCenter && size % 2 === 1);
  }
  var valid = cards.length > 0 && cards.every(function (card) {
    return card && Array.isArray(card.cells) && card.cells.length === size * size &&
      card.cells.every(function (id) { return id == null || ids.has(id); });
  });
  if (valid) {
    state.cards = cards;
    state.party = snapshot.party || '';
    state.warning = snapshot.warning || '';
  } else if (cards.length) {
    toast('Сохранённые карточки не совпали с треками и были сброшены.');
  }
  var game = snapshot && snapshot.game;
  if (valid && game && Array.isArray(game.order) && game.order.length && game.order.every(function (id) { return ids.has(id); })) {
    var index = Number(game.index);
    if (!Number.isFinite(index) || index < -1) index = -1;
    if (index >= game.order.length) index = game.order.length - 1;
    var winner = Number(game.winner);
    var bag = Array.isArray(game.bag) ? game.bag.map(Number).filter(function (n) {
      return Number.isInteger(n) && n >= 0 && n < game.order.length;
    }) : [];
    if (!Array.isArray(game.bag) && game.auto === true) {
      bag = [];
      for (var n = game.order.length - 1; n > index; n--) bag.push(n);
    }
    state.game = {
      order: game.order,
      index: index,
      played: (game.played || []).filter(function (id) { return ids.has(id); }),
      bag: bag,
      hallReveal: false,
      auto: game.auto === true,
      pace: game.pace === 'turns' ? 'turns' : (game.auto === true ? 'auto' : ''),
      finished: game.finished === true,
      winner: Number.isInteger(winner) && winner > 0 ? winner : null,
      accepting: game.accepting !== false,
      turnCardId: game.turnCardId || '',
      turnNumber: game.turnNumber || null,
      rev: Number.isInteger(Number(game.rev)) ? Number(game.rev) : 0,
      phase: game.finished === true ? 'over' : null,
      saluted: game.finished === true
    };
    state.inspect = Number.isFinite(snapshot.inspect) ? snapshot.inspect : null;
  }
}

async function loadSaved() {
  var snapshot = await api('/api/state');
  var byId = new Map();
  (snapshot.tracks || []).forEach(function (record) {
    var track = trackFromRecord(record);
    byId.set(track.id, track);
  });
  var order = Array.isArray(snapshot.order) ? snapshot.order : [];
  order.forEach(function (id) {
    if (!byId.has(id)) return;
    state.tracks.push(byId.get(id));
    byId.delete(id);
  });
  byId.forEach(function (track) { state.tracks.push(track); });
  restoreSnapshot(snapshot || {}, state.tracks);
  serverOk = true;
}

function fillMissingDurations() {
  state.tracks.forEach(function (track) {
    if (track.duration != null) return;
    track.durationPending = true;
    readDuration(track.url).then(function (seconds) {
      if (!trackById(track.id)) return;
      track.duration = seconds;
      track.durationPending = false;
      var el = document.querySelector('[data-dur="' + cssId(track.id) + '"]');
      if (el) el.textContent = durationLabel(track);
      updateStats();
      if (seconds != null) putTrack(track);
    });
  });
}

function restoreAudio() {
  if (!state.game || state.game.index < 0) return;
  if (state.game.finished) {
    setStatus(state.game.winner ? 'Партия уже закрыта.' : 'Мешок уже пуст.');
    return;
  }
  var track = trackById(state.game.order[state.game.index]);
  if (!track) return;
  audio.src = track.url;
  audio.pause();
  setStatus(state.game.auto
    ? 'Мешок на паузе. Нажмите «Играть», и бочонки пойдут дальше.'
    : 'Продолжаем сохранённую партию. Нажмите «Играть».');
}

function idbDone(tx) {
  return new Promise(function (resolve, reject) {
    tx.oncomplete = function () { resolve(); };
    tx.onerror = function () { reject(tx.error); };
    tx.onabort = function () { reject(tx.error || new Error('abort')); };
  });
}

function idbRequest(req) {
  return new Promise(function (resolve, reject) {
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}

async function readLegacy() {
  if (!globalThis.indexedDB || typeof indexedDB.databases !== 'function') return null;
  var dbs;
  try { dbs = await indexedDB.databases(); }
  catch (err) { return null; }
  if (!dbs.some(function (item) { return item.name === 'musical-lotto'; })) return null;
  var db = await new Promise(function (resolve, reject) {
    var req = indexedDB.open('musical-lotto');
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
  try {
    if (!db.objectStoreNames.contains('tracks')) return null;
    var trackTx = db.transaction('tracks', 'readonly');
    var records = await idbRequest(trackTx.objectStore('tracks').getAll());
    await idbDone(trackTx);
    var snapshot = null;
    if (db.objectStoreNames.contains('kv')) {
      var kvTx = db.transaction('kv', 'readonly');
      snapshot = await idbRequest(kvTx.objectStore('kv').get('state'));
      await idbDone(kvTx);
    }
    return { records: records || [], snapshot: snapshot };
  } finally {
    db.close();
  }
}

function forgetLegacy() {
  try { indexedDB.deleteDatabase('musical-lotto'); }
  catch (err) { /* полка браузера останется до следующей попытки */ }
}

function mimeExt(mime) {
  var map = {
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/wav': '.wav',
    'audio/wave': '.wav',
    'audio/x-wav': '.wav',
    'audio/ogg': '.ogg',
    'audio/mp4': '.m4a',
    'audio/aac': '.aac',
    'audio/flac': '.flac',
    'audio/x-flac': '.flac',
    'audio/webm': '.webm',
    'audio/opus': '.opus'
  };
  return map[String(mime || '').toLowerCase()] || '.mp3';
}

async function migrateLegacy() {
  if (!serverOk) return;
  var legacy = null;
  try { legacy = await readLegacy(); }
  catch (err) {
    console.error(err);
    return;
  }
  if (!legacy || !legacy.records.length) return;
  var known = new Set(state.tracks.map(function (track) { return track.id; }));
  var overlap = !known.size || legacy.records.some(function (record) { return record && known.has(record.id); });
  if (!overlap) return;
  var pending = legacy.records.filter(function (record) {
    return record && record.id && record.blob && !known.has(record.id);
  });
  if (!pending.length) {
    forgetLegacy();
    return;
  }
  $('boot-line').hidden = false;
  $('boot-line').textContent = 'Переносим треки из браузера на сервер…';
  var byId = new Map(state.tracks.map(function (track) { return [track.id, track]; }));
  for (var i = 0; i < pending.length; i++) {
    var record = pending[i];
    var filename = (record.name || 'track') + mimeExt(record.mime);
    var file = new File([record.blob], filename, { type: record.mime || 'audio/mpeg' });
    try {
      var result = await uploadTrack(file, { sourceKey: record.sourceKey || '', id: record.id });
      if (!result || result.duplicate || !result.track) continue;
      var track = trackFromRecord(result.track);
      track.name = record.name || track.name;
      track.duration = Number.isFinite(record.duration) ? record.duration : null;
      byId.set(track.id, track);
      await putTrack(track);
    } catch (err) {
      console.error(err);
    }
  }
  var order = legacy.snapshot && Array.isArray(legacy.snapshot.order) ? legacy.snapshot.order : [];
  state.tracks = [];
  order.forEach(function (id) {
    if (!byId.has(id)) return;
    state.tracks.push(byId.get(id));
    byId.delete(id);
  });
  byId.forEach(function (track) { state.tracks.push(track); });
  if (!state.cards.length && legacy.snapshot) restoreSnapshot(legacy.snapshot, state.tracks);
  var saved = await persist();
  var movedAll = pending.every(function (record) {
    return state.tracks.some(function (track) { return track.id === record.id; });
  });
  if (saved && movedAll) forgetLegacy();
  toast('Треки теперь на сервере.');
}

function apiJson(path, options) {
  return fetch(path, options).then(function (res) {
    return res.text().then(function (text) {
      var body = null;
      if (text) {
        try { body = JSON.parse(text); }
        catch (err) { body = null; }
      }
      if (!res.ok) {
        var message = body && body.error ? body.error : text;
        var error = new Error(message || ('Сервер ответил ' + res.status));
        error.status = res.status;
        throw error;
      }
      return body;
    });
  });
}

function formatYandexCode(code) {
  var raw = String(code || '');
  if (raw.length !== 8) return raw;
  return raw.slice(0, 4) + ' ' + raw.slice(4);
}

function paintYandex(info) {
  var line = $('yandex-status');
  var forget = $('yandex-forget');
  var loginBox = $('yandex-login');
  var loginBtn = $('yandex-login-btn');
  var code = $('yandex-code');
  var open = $('yandex-open');
  if (!line) return;
  var pending = !!(info && info.status === 'pending');
  var connected = !!(info && (info.connected || info.status === 'connected'));
  var playlist = $('yandex-playlist');
  var manual = $('yandex-manual');
  if (playlist) playlist.hidden = !connected;
  if (manual) {
    manual.hidden = !(info && info.status === 'error');
    if (!manual.hidden) manual.open = true;
  }
  line.hidden = false;
  if (loginBox) loginBox.hidden = !pending;
  if (loginBtn) {
    loginBtn.hidden = connected;
    loginBtn.disabled = pending;
    loginBtn.textContent = pending ? 'Ждём подтверждения…' : 'Войти в Яндекс Музыку';
  }
  if (pending && info.userCode) yandexUserCode = info.userCode;
  if (pending && code) code.textContent = formatYandexCode(info.userCode);
  if (pending && open && info.verificationUrl) open.dataset.url = info.verificationUrl;
  if (forget) forget.hidden = !connected;
  if (connected) {
    line.textContent = info.login
      ? 'Доступ сохранён: ' + info.login + '.'
      : 'Доступ сохранён.';
    return;
  }
  if (pending) {
    var hint = $('yandex-hint');
    if (hint) {
      hint.textContent = yandexCodeCopied
        ? 'Код уже в буфере. Нажмите кнопку ниже: откроется Яндекс, там вставьте код и подтвердите вход.'
        : 'Не удалось положить код в буфер. Нажмите на код, затем откройте Яндекс и вставьте его.';
    }
    line.textContent = 'Код готов. Откройте Яндекс, когда будете готовы его вставить.';
    return;
  }
  if (info && info.status === 'error' && info.error) {
    line.textContent = info.error;
    return;
  }
  line.hidden = true;
  line.textContent = '';
}

function watchYandexLogin() {
  clearInterval(yandexLoginTimer);
  yandexLoginTimer = setInterval(function () {
    var waiting = $('yandex-login') && !$('yandex-login').hidden;
    api('/api/yandex').then(function (info) {
      paintYandex(info);
      if (info && info.status === 'connected' && waiting) {
        toast(info.login ? 'Доступ сохранён: ' + info.login + '.' : 'Доступ сохранён.');
      }
      if (!info || info.status !== 'pending') clearInterval(yandexLoginTimer);
    }).catch(function () {});
  }, 3000);
}

function copyYandexCodeFallback(text) {
  var area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  var ok = false;
  try { ok = document.execCommand('copy'); }
  catch (err) { ok = false; }
  area.remove();
  return ok;
}

function copyYandexCodeNow(code) {
  var text = code || yandexUserCode;
  if (!text) return Promise.resolve(false);
  yandexUserCode = text;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(function () {
      yandexCodeCopied = true;
      return true;
    }, function () {
      yandexCodeCopied = copyYandexCodeFallback(text);
      return yandexCodeCopied;
    });
  }
  yandexCodeCopied = copyYandexCodeFallback(text);
  return Promise.resolve(yandexCodeCopied);
}

function copyYandexCodeFromClick(loginPromise) {
  if (!(navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined')) {
    return loginPromise.then(function (info) { return copyYandexCodeNow(info && info.userCode); });
  }
  var blobPromise = loginPromise.then(function (info) {
    var code = info && info.userCode ? info.userCode : '';
    if (code) yandexUserCode = code;
    return new Blob([code], { type: 'text/plain' });
  });
  return navigator.clipboard.write([
    new ClipboardItem({ 'text/plain': blobPromise })
  ]).then(function () {
    yandexCodeCopied = true;
    return true;
  }, function () { return false; });
}

function refreshYandex() {
  return api('/api/yandex').then(function (info) {
    paintYandex(info);
    if (info && info.status === 'pending') watchYandexLogin();
  }).catch(function () {
    paintYandex({ connected: false, status: 'idle', login: '' });
  });
}

async function startYandexLogin() {
  if (!serverOk) {
    toast('Сервер не отвечает. Обновите страницу.');
    return;
  }
  var button = $('yandex-login-btn');
  if (button) button.disabled = true;
  var loginPromise = apiJson('/api/yandex/login', { method: 'POST' });
  var copiedPromise = copyYandexCodeFromClick(loginPromise);
  try {
    var info = await loginPromise;
    var copied = await copiedPromise;
    if (!copied && info && info.userCode) copied = await copyYandexCodeNow(info.userCode);
    yandexCodeCopied = !!copied;
    paintYandex(info);
    watchYandexLogin();
  } catch (err) {
    if (button) button.disabled = false;
    toast(err.message || 'Не удалось начать вход.');
  }
}

async function saveYandexToken() {
  if (!serverOk) {
    toast('Сервер не отвечает. Обновите страницу.');
    return;
  }
  var value = $('yandex-token').value.trim();
  if (!value) {
    toast('Вставьте токен.');
    return;
  }
  toast('Проверяем доступ…');
  try {
    var info = await apiJson('/api/yandex/token', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: value })
    });
    $('yandex-token').value = '';
    paintYandex(info);
    toast(info && info.login ? 'Доступ сохранён: ' + info.login + '.' : 'Доступ сохранён.');
  } catch (err) {
    toast(err.message || 'Не удалось сохранить доступ.');
  }
}

async function forgetYandex() {
  if (!window.confirm('Забыть токен Яндекс Музыки на этом сервере?')) return;
  try {
    var info = await apiJson('/api/yandex/token', { method: 'DELETE' });
    $('yandex-token').value = '';
    paintYandex(info);
    toast('Доступ забыт. Треки на полке остались.');
  } catch (err) {
    toast(err.message || 'Не удалось забыть доступ.');
  }
}

async function importYandex() {
  if (!state.ready) return;
  if (!serverOk) {
    toast('Сервер не отвечает. Обновите страницу.');
    return;
  }
  if (uploading) {
    toast('Дождитесь окончания загрузки.');
    return;
  }
  var url = $('yandex-url').value.trim();
  if (!url) {
    toast('Вставьте ссылку на плейлист.');
    return;
  }
  uploading = true;
  shelfLocked = true;
  persistAfterLock = false;
  $('yandex-import').disabled = true;
  toast('Берём плейлист с Яндекс Музыки. Это может занять пару минут.');
  var added = [];
  try {
    await persistQueue;
    var result = await apiJson('/api/yandex/playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url })
    });
    added = (result && result.added ? result.added : []).map(trackFromRecord);
    added.forEach(function (track) {
      if (!trackById(track.id)) state.tracks.push(track);
    });
    renderTrackList();
    updateStats();
    updateHint();
    var parts = [];
    if (added.length) parts.push('добавили ' + added.length + ' ' + plural(added.length, 'трек', 'трека', 'треков'));
    if (result && result.duplicate) parts.push(result.duplicate + ' уже ' + plural(result.duplicate, 'был', 'были', 'были'));
    if (result && result.skipped) parts.push(result.skipped + ' ' + plural(result.skipped, 'недоступен', 'недоступны', 'недоступны'));
    if (result && result.failed) parts.push(result.failed + ' не ' + plural(result.failed, 'открылся', 'открылись', 'открылись'));
    var message = parts.length ? parts.join(', ') : 'В плейлисте не нашлось новых песен.';
    if (result && result.title && added.length) message = result.title + ': ' + message;
    if (result && result.truncated) message += '. Взяли первые 120.';
    if (result && result.error) message += ' ' + result.error;
    message = message.charAt(0).toUpperCase() + message.slice(1);
    toast(message);
  } catch (err) {
    console.error(err);
    toast(err.message || 'Не удалось взять плейлист.');
  } finally {
    uploading = false;
    shelfLocked = false;
    $('yandex-import').disabled = false;
  }
  if (added.length || persistAfterLock) persist();
}

async function boot() {
  fileInput.disabled = true;
  state.view = storedView();
  if (location.protocol === 'file:') {
    $('boot-line').textContent = 'Откройте лото через сервер: в папке проекта выполните node server.js и перейдите по адресу из терминала.';
    return;
  }
  try {
    await loadSaved();
    await migrateLegacy();
  } catch (err) {
    console.error(err);
    toast('Не удалось открыть полку на сервере. Проверьте, что он запущен, и обновите страницу.');
  }
  audio.volume = state.volume;
  $('volume').value = String(state.volume);
  fillSettingsForm();
  state.ready = true;
  fileInput.disabled = false;
  $('boot-line').hidden = true;
  renderAll();
  refreshYandex();
  fillMissingDurations();
  restoreAudio();
  syncTransport();
  watchClaims();
}

document.body.addEventListener('click', function (event) {
  var btn = event.target.closest('[data-action]');
  if (!btn) return;
  var action = btn.dataset.action;
  if (action === 'goto') setView(btn.dataset.target);
  else if (action === 'add') fileInput.click();
  else if (action === 'sort') sortTracks();
  else if (action === 'clear') clearLibrary();
  else if (action === 'generate') generate();
  else if (action === 'print') printCards();
  else if (action === 'start') startGame();
  else if (action === 'start') {
    var mode = btn.dataset.mode === 'auto' ? 'auto' : 'manual';
    var pace = btn.dataset.pace === 'turns' ? 'turns' : (mode === 'auto' ? 'auto' : '');
    if (state.game && !window.confirm(pace === 'turns'
      ? 'Играть по очереди? Карточки те же, бочонки вынутся заново.'
      : (mode === 'auto'
        ? 'Играть автоматически? Карточки те же, бочонки вынутся заново.'
        : 'Начать вести самому? Карточки те же, поле начнётся заново.'))) return;
    startGame(mode, pace);
  }
  else if (action === 'draw-barrel') pullBarrel();
  else if (action === 'lotto-open') {
    $('lotto-form').hidden = false;
    $('lotto-miss').hidden = true;
    $('lotto-num').focus();
  } else if (action === 'play-cell' && state.game && state.game.auto && !state.game.finished) return;
  else if (action === 'toggle-play') togglePlay();
  else if (action === 'play-cell') loadTrack(Number(btn.dataset.index), true);
  else if (action === 'next') nextTrack();
  else if (action === 'next') {
    if (state.game && state.game.auto) {
      if (state.game.pace === 'turns') pullBarrel();
      else queueBarrel();
    } else nextTrack();
  }
  else if (action === 'hall') setHall(!state.hall);
  else if (action === 'hall-reveal' && state.game) {
    state.game.hallReveal = !state.game.hallReveal;
    renderHallTitle();
    syncHallRevealButton();
  } else if (action === 'inspect') inspectNumber(btn.dataset.number);
  else if (action === 'remove-track') removeTrack(btn.dataset.id);
  else if (action === 'delivery') setDelivery(btn.dataset.mode);
  else if (action === 'yandex-login') startYandexLogin();
  else if (action === 'yandex-copy' || action === 'yandex-open') {
    event.preventDefault();
    copyYandexCodeNow(yandexUserCode).then(function (ok) {
      yandexCodeCopied = !!ok;
      paintYandex({
        status: 'pending',
        userCode: yandexUserCode,
        verificationUrl: $('yandex-open') && $('yandex-open').dataset.url
      });
      if (action === 'yandex-copy') {
        toast(ok ? 'Код скопирован.' : 'Не удалось скопировать код.');
        return;
      }
      var url = ($('yandex-open') && $('yandex-open').dataset.url) || 'https://ya.ru/device';
      window.open(url, 'yandex-login');
      toast(ok ? 'Яндекс открыт. Вставьте код из буфера.' : 'Яндекс открыт. Нажмите на код, скопируйте его и вставьте там.');
    });
  }
  else if (action === 'yandex-token') saveYandexToken();
  else if (action === 'yandex-forget') forgetYandex();
  else if (action === 'yandex-import') importYandex();
});

$('track-list').addEventListener('input', onTrackInput);
$('track-list').addEventListener('focusout', onTrackBlur);
$('track-search').addEventListener('input', renderTrackList);
$('settings-form').addEventListener('submit', function (event) { event.preventDefault(); });
$('settings-form').addEventListener('change', onSettingsChange);
$('settings-form').addEventListener('input', function (event) {
  if (event.target.id === 'set-count') onSettingsChange(event);
});
$('check-form').addEventListener('submit', function (event) {
  event.preventDefault();
  inspectNumber($('check-num').value);
});
$('join-host').addEventListener('change', function () {
  try { sessionStorage.setItem('lotto-join-host', $('join-host').value); }
  catch (err) { /* private mode */ }
  $('qr-cards').dataset.url = '';
  $('qr-gate').dataset.url = '';
  $('qr-hall').dataset.url = '';
  renderPhoneDesk();
});
$('lotto-form').addEventListener('submit', function (event) {
  event.preventDefault();
  claimLotto($('lotto-num').value);
});
fileInput.addEventListener('change', function () {
  addFiles(fileInput.files);
  fileInput.value = '';
});

dropzone.addEventListener('click', function (event) {
  if (event.target.closest('button')) return;
  if (state.ready) fileInput.click();
});
['dragenter', 'dragover'].forEach(function (name) {
  dropzone.addEventListener(name, function (event) {
    event.preventDefault();
    dropzone.classList.add('is-over');
  });
});
dropzone.addEventListener('dragleave', function () { dropzone.classList.remove('is-over'); });
dropzone.addEventListener('drop', function (event) {
  event.preventDefault();
  event.stopPropagation();
  dropzone.classList.remove('is-over');
  addFiles(event.dataTransfer.files);
});
window.addEventListener('dragover', function (event) { event.preventDefault(); });
window.addEventListener('drop', function (event) {
  event.preventDefault();
  if (event.target.closest('#dropzone')) return;
  if (state.view === 'tracks') addFiles(event.dataTransfer.files);
});

audio.addEventListener('play', function () {
  syncTransport();
  if (state.game && state.game.phase === 'listen') paintRound();
});
audio.addEventListener('pause', function () {
  syncTransport();
  if (state.game && state.game.phase === 'listen') paintRound();
});
audio.addEventListener('timeupdate', function () {
  if (!state.game || state.game.phase !== 'listen') return;
  if (!state.game || state.game.phase !== 'listen' || !state.game.clipLive) return;
  if (!Number.isFinite(state.game.clipStart) || !Number.isFinite(state.game.clipEnd)) return;
  if (audio.currentTime + 0.2 < state.game.clipStart) {
    if (!state.game.clipHeard) {
      try { audio.currentTime = state.game.clipStart; } catch (err) { /* дождёмся seek */ }
    }
    return;
  }
  var reachedEnd = Number.isFinite(state.game.clipEnd) && audio.currentTime >= state.game.clipEnd - 0.08;
  if (reachedEnd && !state.game.clipHeard) {
    try { audio.currentTime = state.game.clipStart; } catch (err) { /* дождёмся seek */ }
    return;
  }
  if (reachedEnd) {
    beginMark();
    return;
  }
  state.game.clipHeard = true;
  paintRound();
});
audio.addEventListener('ended', function () {
  syncTransport();
  if (state.game && state.game.phase === 'listen' && state.game.clipLive) beginMark();
});
audio.addEventListener('error', function () {
  if (!audio.getAttribute('src')) return;
  clearRoundTimer();
  if (state.game) state.game.phase = null;
  setStatus('Файл не открылся. Можно пропустить трек.');
});

$('seek').addEventListener('click', seekTo);
$('seek').addEventListener('keydown', function (event) {
  if (state.game && (state.game.phase === 'listen' || state.game.phase === 'mark')) return;
  if (!audio.duration) return;
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  event.preventDefault();
  event.stopPropagation();
  var delta = event.key === 'ArrowRight' ? 5 : -5;
  audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + delta));
});
$('volume').addEventListener('input', function () {
  state.volume = Number($('volume').value);
  audio.volume = state.volume;
  persist();
});

document.addEventListener('fullscreenchange', leaveHallFromScreen);
document.addEventListener('webkitfullscreenchange', leaveHallFromScreen);

document.addEventListener('keydown', function (event) {
  if (event.target.closest('input, textarea, select')) return;
  if (event.key === 'Escape' && state.hall) {
    setHall(false);
    return;
  }
  if (state.view !== 'game' || !state.game) return;
  if (event.target.closest('#seek')) return;
  if (event.code === 'Space') {
    if (event.target.closest('button, a')) return;
    event.preventDefault();
    if (state.game.index < 0) nextTrack();
    else togglePlay();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    nextTrack();
  }
});

window.addEventListener('beforeprint', function () {
  if (state.cards.length) renderPrint();
});

boot();
