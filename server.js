'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { titleFromFilename, WIN_RULES, shuffle, normalizeSize, evaluateCard } = require('./js/logic.js');
const TIME_CHOICES = [0, 10, 15, 20, 30, 45, 60];
const yandex = require('./yandex.js');

const ROOT = __dirname;
const DATA = process.env.LOTTO_DATA
  ? path.resolve(process.env.LOTTO_DATA)
  : path.join(ROOT, 'data');
const AUDIO = path.join(DATA, 'audio');
const CERTS = path.join(DATA, 'certs');
const STATE_PATH = path.join(DATA, 'state.json');
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_TRACK_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_JSON_BYTES = 5 * 1024 * 1024;

const STATIC = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/css/app.css', 'css/app.css'],
  ['/js/app.js', 'js/app.js'],
  ['/js/logic.js', 'js/logic.js'],
  ['/js/qrcode.js', 'js/qrcode.js'],
  ['/js/play.js', 'js/play.js'],
  ['/play', 'play.html'],
  ['/play.html', 'play.html']
]);

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8'
};

const AUDIO_EXT = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.opus': 'audio/ogg'
};

let state = null;
let chain = Promise.resolve();

function defaultState() {
  return {
    settings: {
      size: 3,
      count: 8,
      freeCenter: false,
      win: 'any',
      onlyUsed: true,
      delivery: 'paper',
      clip: 30,
      mark: 30
    },
    party: '',
    warning: '',
    cards: [],
    game: null,
    volume: 1,
    inspect: null,
    tracks: [],
    claims: [],
    dealOrder: []
  };
}

function withState(fn) {
  const run = chain.then(fn);
  chain = run.then(function () {}, function () {});
  return run;
}

function ensureData() {
  fs.mkdirSync(AUDIO, { recursive: true });
  if (!fs.existsSync(STATE_PATH)) {
    fs.writeFileSync(STATE_PATH, JSON.stringify(defaultState()));
  }
}

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    state = defaultState();
    if (parsed && typeof parsed === 'object') {
      state.settings = parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : state.settings;
      state.party = typeof parsed.party === 'string' ? parsed.party : '';
      state.warning = typeof parsed.warning === 'string' ? parsed.warning : '';
      state.cards = Array.isArray(parsed.cards) ? parsed.cards : [];
      state.game = parsed.game && typeof parsed.game === 'object' ? parsed.game : null;
      state.volume = Number.isFinite(parsed.volume) ? parsed.volume : 1;
      state.inspect = Number.isFinite(parsed.inspect) ? parsed.inspect : null;
      state.tracks = Array.isArray(parsed.tracks) ? parsed.tracks.filter(function (track) {
        return track && isSafeId(track.id) && AUDIO_EXT[track.ext];
      }) : [];
      state.claims = Array.isArray(parsed.claims) ? parsed.claims : [];
      state.dealOrder = Array.isArray(parsed.dealOrder) ? parsed.dealOrder : [];
    }
  } catch (err) {
    state = defaultState();
  }
  if (!state.settings || typeof state.settings !== 'object') state.settings = defaultState().settings;
  if (state.settings.delivery !== 'phone') state.settings.delivery = 'paper';
  state.settings.size = normalizeSize(state.settings.size);
  state.settings.clip = normalizeTime(state.settings.clip);
  state.settings.mark = normalizeTime(state.settings.mark);
  ensureDeal(false);
}

function saveState() {
  const tmp = STATE_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE_PATH);
}

function sweepOrphans() {
  const names = new Set(state.tracks.map(function (track) { return track.id + track.ext; }));
  fs.readdirSync(AUDIO).forEach(function (name) {
    if (names.has(name)) return;
    try { fs.unlinkSync(path.join(AUDIO, name)); } catch (err) { /* already gone */ }
  });
}

function isSafeId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(id);
}

function gameWinner(value) {
  var n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 80) return null;
  return n;
}

function normalizeTime(value) {
  var n = Number(value);
  return TIME_CHOICES.indexOf(n) >= 0 ? n : 30;
}

function audioFile(track) {
  return path.join(AUDIO, track.id + track.ext);
}

function removeFile(track) {
  try { fs.unlinkSync(audioFile(track)); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

function publicTrack(track) {
  return {
    id: track.id,
    name: track.name,
    mime: track.mime,
    duration: track.duration,
    sourceKey: track.sourceKey || ''
  };
}

function publicState() {
  return {
    settings: {
      size: normalizeSize(state.settings.size),
      count: state.settings.count,
      freeCenter: state.settings.freeCenter,
      win: state.settings.win,
      onlyUsed: state.settings.onlyUsed,
      delivery: state.settings.delivery === 'phone' ? 'phone' : 'paper',
      clip: normalizeTime(state.settings.clip),
      mark: normalizeTime(state.settings.mark)
    },
    party: state.party,
    warning: state.warning,
    cards: state.cards,
    game: state.game,
    volume: state.volume,
    inspect: state.inspect,
    order: state.tracks.map(function (track) { return track.id; }),
    tracks: state.tracks.map(publicTrack)
  };
}

function headerValue(req, name) {
  const raw = req.headers[name];
  if (!raw || Array.isArray(raw)) return '';
  try { return decodeURIComponent(raw); }
  catch (err) { return raw; }
}

function sendJson(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store'
  });
  res.end(data);
}

function sendText(res, code, text) {
  const data = Buffer.from(String(text), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store'
  });
  res.end(data);
}

function drain(req) {
  return new Promise(function (resolve) {
    req.on('data', function () {});
    req.on('end', resolve);
    req.on('error', resolve);
    req.resume();
  });
}

function readJson(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function (chunk) {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        const err = new Error('too large');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function saveUpload(req, filePath) {
  return new Promise(function (resolve, reject) {
    const out = fs.createWriteStream(filePath);
    let size = 0;
    let failed = null;
    function fail(err) {
      if (failed) return;
      failed = err;
      req.unpipe && req.unpipe(out);
      out.destroy();
      fs.unlink(filePath, function () { reject(err); });
    }
    req.on('data', function (chunk) {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_TRACK_BYTES) {
        const err = new Error('file too large');
        err.status = 413;
        fail(err);
        req.destroy();
        return;
      }
      if (!out.write(chunk)) req.pause();
    });
    out.on('drain', function () { req.resume(); });
    req.on('end', function () {
      if (failed) return;
      out.end(function () { resolve(size); });
    });
    req.on('error', fail);
    out.on('error', fail);
  });
}

function extOf(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return Object.prototype.hasOwnProperty.call(AUDIO_EXT, ext) ? ext : '';
}

function requestedId(req) {
  const raw = headerValue(req, 'x-track-id');
  if (isSafeId(raw) && !state.tracks.some(function (track) { return track.id === raw; })) return raw;
  return crypto.randomUUID();
}

async function addTrack(req) {
  const filename = headerValue(req, 'x-filename').slice(0, 300);
  const sourceKey = headerValue(req, 'x-source-key').slice(0, 500);
  const ext = extOf(filename);
  if (!ext) {
    await drain(req);
    const err = new Error('unsupported type');
    err.status = 415;
    throw err;
  }
  if (sourceKey && state.tracks.some(function (track) { return track.sourceKey === sourceKey; })) {
    await drain(req);
    return { duplicate: true };
  }
  const id = requestedId(req);
  let mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (mime.indexOf('audio/') !== 0) mime = AUDIO_EXT[ext];
  const track = {
    id: id,
    name: titleFromFilename(filename).slice(0, 180) || 'Без названия',
    mime: mime,
    duration: null,
    sourceKey: sourceKey,
    ext: ext
  };
  const size = await saveUpload(req, audioFile(track));
  if (!size) {
    removeFile(track);
    const err = new Error('empty file');
    err.status = 400;
    throw err;
  }
  state.tracks.push(track);
  saveState();
  return { duplicate: false, track: publicTrack(track) };
}

function patchTrack(id, body) {
  const track = state.tracks.find(function (item) { return item.id === id; });
  if (!track || !body || typeof body !== 'object') return null;
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 180);
    track.name = name || 'Без названия';
  }
  if (Object.prototype.hasOwnProperty.call(body, 'duration')) {
    const seconds = Number(body.duration);
    track.duration = Number.isFinite(seconds) && seconds >= 0 && seconds < 86400 ? seconds : null;
  }
  saveState();
  return publicTrack(track);
}

function deleteTrack(id) {
  const index = state.tracks.findIndex(function (track) { return track.id === id; });
  if (index < 0) return false;
  const track = state.tracks[index];
  state.tracks.splice(index, 1);
  removeFile(track);
  saveState();
  return true;
}

function commitYandexTrack(meta, file) {
  const sourceKey = 'yandex:' + meta.yandexId;
  if (state.tracks.some(function (track) { return track.sourceKey === sourceKey; })) return { duplicate: true };
  if (!file || !AUDIO_EXT[file.ext] || !Buffer.isBuffer(file.bytes) || file.bytes.length < 1000) {
    const err = new Error('empty file');
    err.status = 400;
    throw err;
  }
  const track = {
    id: crypto.randomUUID(),
    name: String(meta.name || 'Без названия').replace(/\s+/g, ' ').trim().slice(0, 180) || 'Без названия',
    mime: AUDIO_EXT[file.ext],
    duration: Number.isFinite(meta.duration) && meta.duration > 0 && meta.duration < 86400 ? Math.round(meta.duration) : null,
    sourceKey: sourceKey,
    ext: file.ext
  };
  const dest = audioFile(track);
  const tmp = dest + '.tmp';
  fs.writeFileSync(tmp, file.bytes);
  fs.renameSync(tmp, dest);
  state.tracks.push(track);
  saveState();
  return { duplicate: false, track: publicTrack(track) };
}

function clearTracks() {
  const settings = state.settings;
  const volume = state.volume;
  state.tracks.forEach(removeFile);
  state = defaultState();
  state.settings = settings;
  state.volume = volume;
  saveState();
}

function normalizeClaims(list, cards) {
  const deck = Array.isArray(cards) ? cards : [];
  const byId = new Map();
  deck.forEach(function (card) {
    if (card && isSafeId(card.id) && !byId.has(card.id)) byId.set(card.id, card);
  });
  const seenTokens = new Set();
  const seenCards = new Set();
  const out = [];
  (list || []).forEach(function (claim) {
    if (!claim || !isSafeId(claim.token) || !byId.has(claim.cardId)) return;
    if (seenTokens.has(claim.token) || seenCards.has(claim.cardId)) return;
    const allowed = new Set((byId.get(claim.cardId).cells || []).filter(Boolean));
    const marks = [];
    const seenMarks = new Set();
    (claim.marks || []).forEach(function (id) {
      if (!allowed.has(id) || seenMarks.has(id)) return;
      seenMarks.add(id);
      marks.push(id);
    });
    seenTokens.add(claim.token);
    seenCards.add(claim.cardId);
    out.push({ token: claim.token, cardId: claim.cardId, marks: marks });
  });
  return out;
}

function ensureDeal(reset) {
  const ids = (state.cards || []).map(function (card) { return card && card.id; }).filter(isSafeId);
  if (reset) {
    state.claims = [];
    state.dealOrder = shuffle(ids);
    return;
  }
  state.claims = normalizeClaims(state.claims, state.cards);
  const idSet = new Set(ids);
  const kept = (state.dealOrder || []).filter(function (id) { return idSet.has(id); });
  const keptSet = new Set(kept);
  const missing = ids.filter(function (id) { return !keptSet.has(id); });
  state.dealOrder = kept.concat(missing.length ? shuffle(missing) : []);
}

function sanitizeGame(game, previous) {
  if (!game || typeof game !== 'object') return null;
  var rev = Number(game.rev);
  if (!Number.isInteger(rev) || rev < 0) rev = 0;
  if (previous && Number.isInteger(Number(previous.rev)) && Number(previous.rev) > rev) return previous;
  var order = Array.isArray(game.order) ? game.order.filter(isSafeId) : [];
  var bag = Array.isArray(game.bag) ? game.bag.map(Number).filter(function (n) {
    return Number.isInteger(n) && n >= 0 && n < order.length;
  }) : (previous && previous.order && previous.order.join('|') === order.join('|') && Array.isArray(previous.bag) ? previous.bag.slice() : null);
  if (!bag || (bag.length === 0 && game.auto === true && game.finished !== true && (Array.isArray(game.played) ? game.played.length : 0) < order.length && order.length)) {
    bag = [];
    if (game.auto === true && game.finished !== true) {
      var from = Number.isFinite(Number(game.index)) ? Number(game.index) : -1;
      for (var n = order.length - 1; n > from; n--) bag.push(n);
    }
  }
  var turnCardId = isSafeId(game.turnCardId) ? game.turnCardId : '';
  return {
    order: order,
    index: Number.isFinite(Number(game.index)) ? Number(game.index) : -1,
    played: Array.isArray(game.played) ? game.played.filter(isSafeId) : [],
    auto: game.auto === true,
    pace: game.pace === 'turns' ? 'turns' : (game.auto === true ? 'auto' : ''),
    finished: game.finished === true,
    winner: gameWinner(game.winner),
    bag: bag,
    accepting: game.accepting !== false,
    turnCardId: turnCardId,
    rev: rev
  };
}

function turnClaims() {
  var ids = new Set(state.cards.map(function (card) { return card && card.id; }));
  return state.claims.filter(function (claim) { return claim && ids.has(claim.cardId); });
}

function cardById(id) {
  return state.cards.find(function (card) { return card && card.id === id; }) || null;
}

function ensureTurn(game) {
  if (!game || game.pace !== 'turns' || state.settings.delivery !== 'phone') return false;
  var claims = turnClaims();
  if (!claims.length) {
    if (game.turnCardId) {
      game.turnCardId = '';
      game.rev = (game.rev || 0) + 1;
      return true;
    }
    return false;
  }
  if (!claims.some(function (claim) { return claim.cardId === game.turnCardId; })) {
    game.turnCardId = claims[0].cardId;
    game.rev = (game.rev || 0) + 1;
    return true;
  }
  return false;
}

function advanceTurn(game) {
  var claims = turnClaims();
  if (!claims.length) {
    game.turnCardId = '';
    return;
  }
  var at = claims.findIndex(function (claim) { return claim.cardId === game.turnCardId; });
  game.turnCardId = claims[(at >= 0 ? at + 1 : 0) % claims.length].cardId;
}

function deskGame() {
  var game = state.game;
  if (!game) return null;
  if (!Array.isArray(game.bag)) {
    var order = Array.isArray(game.order) ? game.order : [];
    var from = Number.isFinite(Number(game.index)) ? Number(game.index) : -1;
    game.bag = [];
    if (game.auto && !game.finished) {
      for (var n = order.length - 1; n > from; n--) game.bag.push(n);
    }
  }
  ensureTurn(game);
  var turnCard = cardById(game.turnCardId);
  return {
    rev: game.rev || 0,
    auto: !!game.auto,
    pace: game.pace === 'turns' ? 'turns' : (game.auto ? 'auto' : ''),
    finished: !!game.finished,
    winner: game.winner || null,
    index: Number.isFinite(Number(game.index)) ? Number(game.index) : -1,
    played: (game.played || []).slice(),
    bag: (game.bag || []).slice(),
    accepting: game.accepting !== false,
    turnCardId: game.turnCardId || '',
    turnNumber: turnCard ? turnCard.number : null,
    left: (game.bag || []).length
  };
}

function phoneGame(claim) {
  var game = state.game;
  if (!game || !game.auto) return null;
  if (ensureTurn(game)) saveState();
  var card = claim ? cardById(claim.cardId) : null;
  var turnCard = cardById(game.turnCardId);
  return {
    active: true,
    pace: game.pace === 'turns' ? 'turns' : 'auto',
    finished: !!game.finished,
    winner: game.winner || null,
    barrel: game.index >= 0 ? game.index + 1 : null,
    left: Array.isArray(game.bag) ? game.bag.length : 0,
    accepting: game.pace === 'turns' ? game.accepting !== false : false,
    solo: turnClaims().length <= 1,
    yourTurn: !!(card && game.turnCardId === card.id),
    turnNumber: turnCard ? turnCard.number : null,
    yours: card ? card.number : null
  };
}

function gameError(status, message) {
  var err = new Error(message);
  err.status = status;
  throw err;
}

function drawBarrel(body) {
  var game = state.game;
  if (!game || !game.auto || game.finished) gameError(409, 'Мешок сейчас закрыт.');
  if (body && body.token && game.pace !== 'turns') gameError(409, 'Бочонки выходят сами.');
  if (!Array.isArray(game.bag)) game.bag = [];
  var phoneTurns = game.pace === 'turns' && state.settings.delivery === 'phone';
  var solo = phoneTurns && turnClaims().length <= 1;
  if (game.pace === 'turns' && game.accepting === false && !solo) gameError(409, 'Песня ещё звучит.');
  var claim = null;
  if (phoneTurns) {
    var token = body && body.token;
    if (!isSafeId(token)) gameError(400, 'Нужен телефон с билетом.');
    claim = state.claims.find(function (item) { return item.token === token; });
    if (!claim) gameError(403, 'У этого телефона нет билета.');
    ensureTurn(game);
    if (game.turnCardId && claim.cardId !== game.turnCardId) gameError(409, 'Сейчас ход другого билета.');
    if (!game.turnCardId) game.turnCardId = claim.cardId;
  }
  if (!game.bag.length) {
    game.finished = true;
    game.rev = (game.rev || 0) + 1;
    saveState();
    return { drawn: false, index: game.index, game: phoneTurns && claim ? phoneGame(claim) : deskGame() };
  }
  var index = game.bag.pop();
  var id = game.order[index];
  game.index = index;
  if (id && game.played.indexOf(id) === -1) game.played.push(id);
  game.accepting = game.pace !== 'turns';
  game.rev = (game.rev || 0) + 1;
  if (phoneTurns) advanceTurn(game);
  saveState();
  return { drawn: true, index: index, game: body && body.token ? phoneGame(claim || state.claims.find(function (item) { return item.token === body.token; })) : deskGame() };
}

function readyBarrel() {
  var game = state.game;
  if (!game || !game.auto || game.finished) return { game: deskGame() };
  if (game.pace === 'turns') game.accepting = true;
  game.rev = (game.rev || 0) + 1;
  saveState();
  return { game: deskGame() };
}

function claimBarrel(body) {
  var game = state.game;
  if (!game || !game.auto || game.finished) gameError(409, 'Партия уже закрыта.');
  var card = null;
  if (body && isSafeId(body.token)) {
    var claim = state.claims.find(function (item) { return item.token === body.token; });
    card = claim ? cardById(claim.cardId) : null;
  } else {
    var number = Number(body && body.number);
    if (Number.isInteger(number)) card = state.cards.find(function (item) { return item && item.number === number; }) || null;
  }
  if (!card) return { ok: false, reason: 'missing', game: deskGame() };
  var size = normalizeSize(state.settings.size);
  var mode = Object.prototype.hasOwnProperty.call(WIN_RULES, state.settings.win) ? state.settings.win : 'any';
  var result = evaluateCard(card.cells || [], size, game.played || [], mode);
  if (!result.won) return { ok: true, won: false, game: body && body.token ? phoneGame(state.claims.find(function (item) { return item.token === body.token; })) : deskGame() };
  game.finished = true;
  game.winner = card.number;
  game.accepting = false;
  game.rev = (game.rev || 0) + 1;
  saveState();
  return { ok: true, won: true, number: card.number, game: body && body.token ? phoneGame(state.claims.find(function (item) { return item.token === body.token; })) : deskGame() };
}

function cardPayload(claim) {
  const card = state.cards.find(function (item) { return item && item.id === claim.cardId; });
  if (!card) return null;
  const names = {};
  (card.cells || []).forEach(function (id) {
    if (!id) return;
    const track = state.tracks.find(function (item) { return item.id === id; });
    names[id] = track && track.name ? track.name : 'Без названия';
  });
  return {
    status: 'card',
    party: state.party,
    delivery: 'phone',
    size: normalizeSize(state.settings.size),
    win: Object.prototype.hasOwnProperty.call(WIN_RULES, state.settings.win) ? state.settings.win : 'any',
    freeCenter: !!state.settings.freeCenter,
    rule: WIN_RULES[state.settings.win] || WIN_RULES.any,
    card: { id: card.id, number: card.number, cells: (card.cells || []).slice() },
    names: names,
    marks: (claim.marks || []).slice(),
    taken: state.claims.length,
    total: state.cards.length,
    game: phoneGame(claim)
  };
}

function playStatus(status) {
  return {
    status: status,
    party: state.party,
    delivery: state.settings.delivery === 'phone' ? 'phone' : 'paper',
    taken: state.claims.length,
    total: state.cards.length
  };
}

function playClaim(body) {
  const token = body && body.token;
  if (!isSafeId(token)) {
    const err = new Error('bad token');
    err.status = 400;
    throw err;
  }
  ensureDeal(false);
  if (state.settings.delivery !== 'phone') return playStatus('paper');
  if (!state.cards.length) return playStatus('waiting');
  let claim = state.claims.find(function (item) { return item.token === token; });
  if (!claim) {
    const taken = new Set(state.claims.map(function (item) { return item.cardId; }));
    const nextId = (state.dealOrder || []).find(function (id) { return !taken.has(id); });
    if (!nextId) return playStatus('full');
    claim = { token: token, cardId: nextId, marks: [] };
    state.claims.push(claim);
    saveState();
  }
  return cardPayload(claim) || playStatus('waiting');
}

function playMarks(body) {
  const token = body && body.token;
  if (!isSafeId(token)) {
    const err = new Error('bad token');
    err.status = 400;
    throw err;
  }
  ensureDeal(false);
  const claim = state.claims.find(function (item) { return item.token === token; });
  if (!claim) return null;
  const card = state.cards.find(function (item) { return item && item.id === claim.cardId; });
  const allowed = new Set(card && card.cells ? card.cells.filter(Boolean) : []);
  const marks = [];
  const seen = new Set();
  (Array.isArray(body.marks) ? body.marks : []).forEach(function (id) {
    if (!allowed.has(id) || seen.has(id)) return;
    seen.add(id);
    marks.push(id);
  });
  claim.marks = marks;
  saveState();
  return cardPayload(claim);
}

function claimsSummary() {
  ensureDeal(false);
  if (state.game && ensureTurn(state.game)) saveState();
  const byId = new Map(state.cards.map(function (card) { return [card && card.id, card]; }));
  return {
    delivery: state.settings.delivery === 'phone' ? 'phone' : 'paper',
    party: state.party,
    total: state.cards.length,
    claimed: state.claims.map(function (claim) {
      const card = byId.get(claim.cardId);
      return card ? { number: card.number, marks: (claim.marks || []).length } : null;
    }).filter(Boolean).sort(function (a, b) { return a.number - b.number; }),
    addresses: lanAddresses(),
    game: deskGame()
  };
}

function applySnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  if (snapshot.settings && typeof snapshot.settings === 'object') {
    const incoming = snapshot.settings;
    const size = normalizeSize(incoming.size);
    const count = Number(incoming.count);
    state.settings = {
      size: size,
      count: Number.isFinite(count) ? Math.max(1, Math.min(80, Math.round(count))) : state.settings.count,
      freeCenter: !!(incoming.freeCenter && size % 2 === 1),
      win: Object.prototype.hasOwnProperty.call(WIN_RULES, incoming.win) ? incoming.win : 'any',
      onlyUsed: incoming.onlyUsed !== false,
      delivery: incoming.delivery === 'phone' ? 'phone' : 'paper',
      clip: normalizeTime(incoming.clip),
      mark: normalizeTime(incoming.mark)
    };
  }
  if (typeof snapshot.party === 'string') state.party = snapshot.party.slice(0, 16);
  if (typeof snapshot.warning === 'string') state.warning = snapshot.warning.slice(0, 500);
  var cardsReset = false;
  if (Array.isArray(snapshot.cards)) {
    var prevCards = state.cards.map(function (card) { return card && card.id; }).join('|');
    state.cards = snapshot.cards;
    var nextCards = state.cards.map(function (card) { return card && card.id; }).join('|');
    cardsReset = prevCards !== nextCards;
  }
  ensureDeal(cardsReset);
  if (Object.prototype.hasOwnProperty.call(snapshot, 'game')) {
    const game = snapshot.game;
    state.game = sanitizeGame(game, state.game);
  }
  if (Number.isFinite(Number(snapshot.volume))) {
    state.volume = Math.min(1, Math.max(0, Number(snapshot.volume)));
  }
  if (Object.prototype.hasOwnProperty.call(snapshot, 'inspect')) {
    state.inspect = Number.isFinite(Number(snapshot.inspect)) ? Number(snapshot.inspect) : null;
  }
  if (Array.isArray(snapshot.order)) {
    const byId = new Map(state.tracks.map(function (track) { return [track.id, track]; }));
    const next = [];
    snapshot.order.forEach(function (id) {
      const track = byId.get(id);
      if (!track) return;
      next.push(track);
      byId.delete(id);
    });
    byId.forEach(removeFile);
    state.tracks = next;
  }
  saveState();
}

function serveStatic(res, pathname) {
  const rel = STATIC.get(pathname);
  if (!rel) {
    sendText(res, 404, 'not found');
    return;
  }
  const filePath = path.join(ROOT, rel);
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': STATIC_MIME[path.extname(filePath)] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache'
  });
  res.end(data);
}

function serveMedia(req, res, id) {
  if (!isSafeId(id)) {
    sendText(res, 404, 'not found');
    return;
  }
  const track = state.tracks.find(function (item) { return item.id === id; });
  if (!track) {
    sendText(res, 404, 'not found');
    return;
  }
  const filePath = audioFile(track);
  let stat;
  try { stat = fs.statSync(filePath); }
  catch (err) {
    sendText(res, 404, 'not found');
    return;
  }
  const mime = track.mime || AUDIO_EXT[track.ext] || 'application/octet-stream';
  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (match[1] === '' && match[2] === '')) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size });
    res.end();
    return;
  }
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    start = Math.max(0, stat.size - suffix);
    end = stat.size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? stat.size - 1 : Number(match[2]);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size });
    res.end();
    return;
  }
  end = Math.min(end, stat.size - 1);
  res.writeHead(206, {
    'Content-Type': mime,
    'Content-Length': end - start + 1,
    'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(filePath, { start: start, end: end }).pipe(res);
}

async function onRequest(req, res) {
  try {
    const url = new URL(req.url, 'https://127.0.0.1');
    let pathname = url.pathname;
    try { pathname = decodeURIComponent(pathname); }
    catch (err) { sendText(res, 400, 'bad path'); return; }

    if (req.method === 'GET' && pathname === '/ca.crt') {
      const filePath = path.join(CERTS, 'ca.crt');
      const data = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="lotto-ca.crt"',
        'Content-Length': data.length,
        'Cache-Control': 'no-store'
      });
      res.end(data);
      return;
    }
    if (req.method === 'GET' && pathname.indexOf('/media/') === 0) {
      const id = pathname.slice('/media/'.length);
      serveMedia(req, res, id);
      return;
    }
    if (pathname === '/api/state' && req.method === 'GET') {
      sendJson(res, 200, await withState(function () { return publicState(); }));
      return;
    }
    if (pathname === '/api/state' && req.method === 'PUT') {
      const body = await readJson(req);
      const next = await withState(function () {
        applySnapshot(body);
        return publicState();
      });
      sendJson(res, 200, next);
      return;
    }
    if (pathname === '/api/claims' && req.method === 'GET') {
      sendJson(res, 200, await withState(function () { return claimsSummary(); }));
      return;
    }
    if (pathname === '/api/play' && req.method === 'POST') {
      const body = await readJson(req);
      const result = await withState(function () { return playClaim(body); });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/game/draw' && req.method === 'POST') {
      const body = await readJson(req);
      const result = await withState(function () { return drawBarrel(body); });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/game/ready' && req.method === 'POST') {
      const result = await withState(function () { return readyBarrel(); });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/game/claim' && req.method === 'POST') {
      const body = await readJson(req);
      const result = await withState(function () { return claimBarrel(body); });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/play/marks' && req.method === 'POST') {
      const body = await readJson(req);
      const result = await withState(function () { return playMarks(body); });
      if (!result) { sendJson(res, 404, { status: 'missing' }); return; }
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/tracks' && req.method === 'POST') {
      const result = await withState(function () { return addTrack(req); });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/tracks' && req.method === 'DELETE') {
      const next = await withState(function () {
        clearTracks();
        return publicState();
      });
      sendJson(res, 200, next);
      return;
    }
    const trackMatch = pathname.match(/^\/api\/tracks\/([^/]+)$/);
    if (trackMatch && req.method === 'PATCH') {
      const body = await readJson(req);
      const track = await withState(function () { return patchTrack(trackMatch[1], body); });
      if (!track) { sendText(res, 404, 'not found'); return; }
      sendJson(res, 200, { track: track });
      return;
    }
    if (trackMatch && req.method === 'DELETE') {
      const ok = await withState(function () { return deleteTrack(trackMatch[1]); });
      if (!ok) { sendText(res, 404, 'not found'); return; }
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname === '/api/yandex' && req.method === 'GET') {
      sendJson(res, 200, yandex.loginView());
      return;
    }
    if (pathname === '/api/yandex/login' && req.method === 'POST') {
      sendJson(res, 200, await yandex.beginLogin());
      return;
    }
    if (pathname === '/api/yandex/token' && req.method === 'PUT') {
      const body = await readJson(req);
      const result = await yandex.saveToken(body && body.token);
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/yandex/token' && req.method === 'DELETE') {
      sendJson(res, 200, yandex.forget());
      return;
    }
    if (pathname === '/api/yandex/playlist' && req.method === 'POST') {
      const body = await readJson(req);
      const seen = new Set(state.tracks.map(function (track) { return track.sourceKey; }));
      const result = await yandex.importPlaylist(body && body.url, {
        has: function (key) { return seen.has(key); },
        remember: function (key) { seen.add(key); },
        commit: function (meta, file) {
          return withState(function () { return commitYandexTrack(meta, file); });
        }
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === 'GET') {
      serveStatic(res, pathname);
      return;
    }
    sendText(res, 404, 'not found');
  } catch (err) {
    if (res.headersSent || res.writableEnded) return;
    const status = err.status || 500;
    if (status === 500) console.error(err);
    sendText(res, status, status === 500 ? 'error' : err.message);
  }
}

function lanAddresses() {
  let nets;
  try { nets = os.networkInterfaces(); }
  catch (err) { return []; }
  const out = [];
  Object.keys(nets).forEach(function (name) {
    (nets[name] || []).forEach(function (net) {
      const family = net.family;
      if ((family === 'IPv4' || family === 4) && !net.internal) out.push(net.address);
    });
  });
  return out;
}

function certificateNames() {
  const names = ['DNS:localhost', 'IP:127.0.0.1'];
  const host = os.hostname();
  if (host && host !== 'localhost' && /^[A-Za-z0-9.-]+$/.test(host)) names.push('DNS:' + host);
  lanAddresses().forEach(function (ip) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) names.push('IP:' + ip);
  });
  return Array.from(new Set(names)).sort();
}

function altConfig(names) {
  let dns = 0;
  let ip = 0;
  const lines = ['[alt]'];
  names.forEach(function (name) {
    if (name.indexOf('DNS:') === 0) lines.push('DNS.' + (++dns) + ' = ' + name.slice(4));
    if (name.indexOf('IP:') === 0) lines.push('IP.' + (++ip) + ' = ' + name.slice(3));
  });
  return lines.join('\n') + '\n';
}

function runOpenssl(args) {
  try {
    execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const detail = err.stderr ? err.stderr.toString().trim() : err.message;
    const wrapped = new Error('Не удалось выпустить сертификат HTTPS. ' + detail);
    wrapped.cause = err;
    throw wrapped;
  }
}

function ensureCertificates() {
  fs.mkdirSync(CERTS, { recursive: true });
  const sans = certificateNames();
  const sansKey = sans.join(',');
  const sansPath = path.join(CERTS, 'sans.txt');
  const caKey = path.join(CERTS, 'ca.key');
  const caCrt = path.join(CERTS, 'ca.crt');
  const serverKey = path.join(CERTS, 'server.key');
  const serverCrt = path.join(CERTS, 'server.crt');
  if (!fs.existsSync(caKey) || !fs.existsSync(caCrt)) {
    const config = [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_ca',
      'prompt = no',
      '[dn]',
      'CN = Musical Lotto',
      '[v3_ca]',
      'basicConstraints = critical,CA:TRUE',
      'keyUsage = critical,keyCertSign,cRLSign',
      'subjectKeyIdentifier = hash',
      ''
    ].join('\n');
    const configPath = path.join(CERTS, 'ca.cnf');
    fs.writeFileSync(configPath, config);
    runOpenssl(['genrsa', '-out', caKey, '2048']);
    runOpenssl(['req', '-x509', '-new', '-nodes', '-key', caKey, '-sha256', '-days', '825', '-out', caCrt, '-config', configPath]);
    fs.chmodSync(caKey, 0o600);
  }
  const current = fs.existsSync(serverCrt) && fs.existsSync(serverKey) && fs.existsSync(sansPath) && fs.readFileSync(sansPath, 'utf8') === sansKey;
  if (!current) {
    const config = [
      '[req]',
      'distinguished_name = dn',
      'req_extensions = v3_req',
      'prompt = no',
      '[dn]',
      'CN = localhost',
      '[v3_req]',
      'basicConstraints = CA:FALSE',
      'keyUsage = digitalSignature, keyEncipherment',
      'extendedKeyUsage = serverAuth',
      'subjectAltName = @alt',
      altConfig(sans)
    ].join('\n');
    const configPath = path.join(CERTS, 'server.cnf');
    const csrPath = path.join(CERTS, 'server.csr');
    fs.writeFileSync(configPath, config);
    runOpenssl(['genrsa', '-out', serverKey, '2048']);
    runOpenssl(['req', '-new', '-key', serverKey, '-out', csrPath, '-config', configPath]);
    runOpenssl(['x509', '-req', '-in', csrPath, '-CA', caCrt, '-CAkey', caKey, '-CAcreateserial', '-out', serverCrt, '-days', '825', '-sha256', '-extfile', configPath, '-extensions', 'v3_req']);
    fs.chmodSync(serverKey, 0o600);
    fs.writeFileSync(sansPath, sansKey);
  }
  return {
    key: fs.readFileSync(serverKey),
    cert: fs.readFileSync(serverCrt, 'utf8') + '\n' + fs.readFileSync(caCrt, 'utf8')
  };
}

function start(port, host) {
  ensureData();
  loadState();
  sweepOrphans();
  const tls = ensureCertificates();
  const server = https.createServer(tls, onRequest);
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(port, host || '127.0.0.1', function () {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

if (require.main === module) {
  start(PORT, HOST).then(function (server) {
    const actual = server.address().port;
    console.log('Музыкальное лото');
    console.log('  на этом компьютере: https://localhost:' + actual);
    if (HOST === '0.0.0.0' || HOST === '::') {
      lanAddresses().forEach(function (ip) {
        console.log('  в локальной сети:    https://' + ip + ':' + actual);
      });
    }
    console.log('  сертификат для телефона: https://localhost:' + actual + '/ca.crt');
  }).catch(function (err) {
    if (err.code === 'EADDRINUSE') {
      console.error('Порт ' + PORT + ' уже занят. Закройте другой запуск или укажите другой: PORT=8790 node server.js');
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });
}

module.exports = { start };
