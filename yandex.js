'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const API = 'https://api.music.yandex.net/';
const OAUTH_CLIENT_ID = '23cabbbdc6cd418abb4b39c32c41195d';
const OAUTH_CLIENT_SECRET = '53bc75238f0c4d08a118e51fe9203300';
const FILE_INFO_KEY = 'kzqU4XhfCaY6B6JTHODeq5';
const FILE_INFO_CLIENT = 'YandexMusicDesktopAppWindows/5.95.0';
const MP3_SALT = 'XGRlBW9FXlekgbPrRHuSiA';
const MAX_TRACKS = 120;
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;

function dataDir() {
  return process.env.LOTTO_DATA
    ? path.resolve(process.env.LOTTO_DATA)
    : path.join(__dirname, 'data');
}

function secretPath() {
  return path.join(dataDir(), 'yandex.json');
}

function readSecret() {
  try {
    const parsed = JSON.parse(fs.readFileSync(secretPath(), 'utf8'));
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;
    return { token: parsed.token, login: typeof parsed.login === 'string' ? parsed.login : '' };
  } catch (err) {
    return null;
  }
}

function writeSecret(secret) {
  const file = secretPath();
  const tmp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ token: secret.token, login: secret.login || '' }), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

function status() {
  const secret = readSecret();
  return { connected: !!secret, login: secret ? secret.login : '' };
}

let loginSession = null;
let loginTimer = null;

function presentLogin(session, saved) {
  if (session && session.status === 'pending') {
    return {
      connected: false,
      status: 'pending',
      login: '',
      userCode: session.userCode,
      verificationUrl: session.verificationUrl,
      error: ''
    };
  }
  if (session && session.status === 'error') {
    return {
      connected: false,
      status: 'error',
      login: '',
      userCode: '',
      verificationUrl: '',
      error: session.error || 'Не удалось войти.'
    };
  }
  return {
    connected: !!(saved && saved.connected),
    status: saved && saved.connected ? 'connected' : 'idle',
    login: saved && saved.login ? saved.login : '',
    userCode: '',
    verificationUrl: '',
    error: ''
  };
}

function loginView() {
  return presentLogin(loginSession, status());
}

function stopLogin() {
  if (loginTimer) clearTimeout(loginTimer);
  loginTimer = null;
  loginSession = null;
}

function forget() {
  stopLogin();
  try { fs.unlinkSync(secretPath()); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  return loginView();
}

function deviceId() {
  const file = path.join(dataDir(), 'yandex-device');
  try {
    const current = fs.readFileSync(file, 'utf8').trim();
    if (/^[\x21-\x7e]{6,50}$/.test(current)) return current;
  } catch (err) { /* first login */ }
  const created = crypto.randomBytes(8).toString('hex');
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(file, created, { mode: 0o600 });
  return created;
}

function requestForm(url, fields, timeout) {
  const body = new URLSearchParams(fields).toString();
  return new Promise(function (resolve, reject) {
    const req = https.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        Accept: 'application/json'
      }
    }, function (res) {
      const chunks = [];
      let size = 0;
      res.on('data', function (chunk) {
        size += chunk.length;
        if (size > 1024 * 1024) req.destroy(fail('Яндекс прислал слишком большой ответ.', 502));
        else chunks.push(chunk);
      });
      res.on('end', function () {
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) });
      });
    });
    req.setTimeout(timeout, function () {
      req.destroy(fail('Яндекс отвечает слишком долго.', 504));
    });
    req.on('error', function (err) {
      if (err.status) reject(err);
      else reject(fail('Не удалось связаться с Яндексом.', 502));
    });
    req.write(body);
    req.end();
  });
}

function oauthError(code) {
  if (code === 'access_denied') return 'Вход отменён.';
  if (code === 'expired_token' || code === 'invalid_grant') return 'Время входа вышло. Нажмите ещё раз.';
  return 'Яндекс не подтвердил вход.';
}

async function requestDeviceCode() {
  const response = await requestForm('https://oauth.yandex.ru/device/code', {
    client_id: OAUTH_CLIENT_ID,
    device_id: deviceId(),
    device_name: 'Музыкальное лото'
  }, 20000);
  let json = null;
  try { json = JSON.parse(response.body.toString('utf8')); }
  catch (err) { throw fail('Яндекс не начал вход.', 502); }
  if (response.status !== 200 || !json || !json.device_code || !json.user_code) {
    throw fail('Яндекс не начал вход.', 502);
  }
  return json;
}

async function pollDeviceToken(deviceCode) {
  const response = await requestForm('https://oauth.yandex.ru/token', {
    grant_type: 'device_code',
    code: deviceCode,
    client_id: OAUTH_CLIENT_ID,
    client_secret: OAUTH_CLIENT_SECRET
  }, 20000);
  let json = null;
  try { json = JSON.parse(response.body.toString('utf8')); }
  catch (err) { return { pending: true }; }
  if (!json || json.error === 'authorization_pending') return { pending: true };
  if (json.error === 'slow_down') return { pending: true, slow: true };
  if (json.error) throw fail(oauthError(json.error), 401);
  if (!json.access_token) throw fail('Яндекс не прислал токен.', 502);
  return { token: json.access_token };
}

function schedulePoll(delay) {
  if (loginTimer) clearTimeout(loginTimer);
  loginTimer = setTimeout(tickLogin, delay);
}

async function tickLogin() {
  const session = loginSession;
  if (!session || session.status !== 'pending') return;
  if (Date.now() >= session.expiresAt) {
    session.status = 'error';
    session.error = 'Время входа вышло. Нажмите ещё раз.';
    return;
  }
  try {
    const result = await pollDeviceToken(session.deviceCode);
    if (loginSession !== session) return;
    if (result.pending) {
      if (result.slow) session.interval = Math.min(session.interval + 5, 30);
      schedulePoll(session.interval * 1000);
      return;
    }
    await saveToken(result.token);
  } catch (err) {
    if (loginSession !== session) return;
    session.status = 'error';
    session.error = err.message || 'Не удалось завершить вход.';
  }
}

async function beginLogin() {
  if (loginSession && loginSession.status === 'pending') return loginView();
  const code = await requestDeviceCode();
  stopLogin();
  loginSession = {
    status: 'pending',
    deviceCode: code.device_code,
    userCode: String(code.user_code),
    verificationUrl: code.verification_url || 'https://ya.ru/device',
    interval: Math.max(5, Number(code.interval) || 5),
    expiresAt: Date.now() + Math.max(30, Number(code.expires_in) || 300) * 1000,
    error: ''
  };
  schedulePoll(loginSession.interval * 1000);
  return loginView();
}

function normalizeToken(input) {
  const text = String(input == null ? '' : input).trim();
  const match = text.match(/access_token=([^&\s#]+)/);
  if (!match) return text;
  try { return decodeURIComponent(match[1]); }
  catch (err) { return match[1]; }
}

function isToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9._~+/-]{20,4000}$/.test(token);
}

function parsePlaylistUrl(input) {
  let url;
  try { url = new URL(String(input == null ? '' : input).trim()); }
  catch (err) { return null; }
  if (!/^music\.yandex\.(ru|com|by|kz|ua)$/.test(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean).map(function (part) {
    try { return decodeURIComponent(part); }
    catch (err) { return part; }
  });
  if (parts.length >= 4 && parts[0] === 'users' && parts[2] === 'playlists' && /^\d{1,12}$/.test(parts[3]) && /^[\w.-]{1,80}$/.test(parts[1])) {
    return { type: 'user', user: parts[1], kind: parts[3] };
  }
  if (parts.length >= 2 && (parts[0] === 'playlists' || parts[0] === 'playlist') && /^[\w.-]{4,80}$/.test(parts[1])) {
    return { type: 'uuid', id: parts[1] };
  }
  return null;
}

function fileInfoSign(ts, trackId, quality, codecs, transports) {
  const codecPart = String(codecs).split(',').join('');
  const payload = String(ts) + String(trackId) + quality + codecPart + transports;
  return crypto.createHmac('sha256', FILE_INFO_KEY).update(payload).digest('base64').slice(0, -1);
}

function directMp3(info) {
  if (!info || typeof info.path !== 'string' || info.path.charAt(0) !== '/') return '';
  if (!/^[\w.-]+$/.test(info.host || '')) return '';
  const sign = crypto.createHash('md5').update(MP3_SALT + info.path.slice(1) + info.s).digest('hex');
  return 'https://' + info.host + '/get-mp3/' + sign + '/' + info.ts + info.path;
}

function decryptEncraw(data, keyHex) {
  const key = Buffer.from(String(keyHex || ''), 'hex');
  if (key.length !== 16 && key.length !== 32) {
    const err = new Error('bad key');
    err.status = 502;
    throw err;
  }
  const algo = key.length === 32 ? 'aes-256-ctr' : 'aes-128-ctr';
  const decipher = crypto.createDecipheriv(algo, key, Buffer.alloc(16));
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function extForCodec(codec) {
  if (codec === 'mp3') return '.mp3';
  if (codec === 'aac') return '.aac';
  if (codec === 'flac' || codec === 'flac-mp4') return '.flac';
  if (codec === 'aac-mp4' || codec === 'he-aac-mp4' || codec === 'he-aac') return '.m4a';
  return '';
}

function viewTrack(track) {
  if (!track || track.id == null) return null;
  const yandexId = String(track.realId || track.id).split(':')[0];
  if (!/^\d{1,18}$/.test(yandexId)) return null;
  const artists = Array.isArray(track.artists)
    ? track.artists.map(function (artist) { return artist && artist.name; }).filter(Boolean)
    : [];
  const title = typeof track.title === 'string' ? track.title.trim() : '';
  const ms = Number(track.durationMs);
  return {
    yandexId: yandexId,
    name: (artists.length && title ? artists.join(', ') + ' — ' + title : (title || 'Без названия')).slice(0, 180),
    bare: !title,
    duration: Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : null,
    available: track.available !== false && !track.error
  };
}

function describePlaylist(result) {
  const items = result && Array.isArray(result.tracks) ? result.tracks : [];
  const tracks = [];
  items.forEach(function (item) {
    if (!item) return;
    const source = item.track && item.track.id != null ? item.track : item;
    const view = viewTrack(source.title || source.artists ? source : { id: item.id });
    const full = viewTrack(source);
    const chosen = full && !full.bare ? full : view;
    if (chosen) tracks.push(chosen);
  });
  return {
    title: result && typeof result.title === 'string' && result.title.trim() ? result.title.trim().slice(0, 180) : 'Плейлист',
    tracks: tracks
  };
}

function fail(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function yandexMessage(status, error) {
  const name = error && (error.name || error.message) || '';
  if (status === 401 || status === 403 || /session|unauthorized|token/i.test(String(name))) {
    return 'Токен не подошёл. Получите новый и вставьте его ещё раз.';
  }
  return 'Яндекс Музыка не открыла этот запрос.';
}

function requestBuffer(url, headers, timeout, hops) {
  return new Promise(function (resolve, reject) {
    let settled = false;
    function finish(err, value) {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    }
    let req;
    try {
      req = https.get(url, { headers: headers }, function (res) {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && (hops || 0) < 4) {
          res.resume();
          let next;
          try { next = new URL(res.headers.location, url); }
          catch (err) { finish(fail('Яндекс Музыка прислала битую ссылку на файл.', 502)); return; }
          if (next.protocol !== 'https:') { finish(fail('Яндекс Музыка прислала битую ссылку на файл.', 502)); return; }
          requestBuffer(next.href, headers, timeout, (hops || 0) + 1).then(function (value) { finish(null, value); }, finish);
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', function (chunk) {
          size += chunk.length;
          if (size > MAX_AUDIO_BYTES) {
            req.destroy(fail('Файл трека слишком большой.', 413));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', function () {
          finish(null, { status: status, body: Buffer.concat(chunks) });
        });
        res.on('error', function (err) { finish(err); });
      });
    } catch (err) {
      finish(fail('Не удалось связаться с Яндекс Музыкой.', 502));
      return;
    }
    req.setTimeout(timeout, function () {
      req.destroy(fail('Яндекс Музыка отвечает слишком долго.', 504));
    });
    req.on('error', function (err) {
      if (err.status) finish(err);
      else finish(fail('Не удалось связаться с Яндекс Музыкой.', 502));
    });
  });
}

function apiHeaders(token) {
  return {
    Authorization: 'OAuth ' + token,
    'X-Yandex-Music-Client': FILE_INFO_CLIENT,
    Accept: 'application/json'
  };
}

async function apiGet(pathAndQuery, token) {
  const response = await requestBuffer(API + String(pathAndQuery).replace(/^\//, ''), apiHeaders(token), 20000);
  let json = null;
  try { json = JSON.parse(response.body.toString('utf8')); }
  catch (err) { throw fail('Яндекс Музыка ответила не так, как мы ждали.', 502); }
  if (!json || json.error || response.status !== 200) {
    const status = response.status === 401 || response.status === 403 ? 401 : 502;
    throw fail(yandexMessage(response.status, json && json.error), status);
  }
  return json.result;
}

async function accountOf(token) {
  const result = await apiGet('account/status', token);
  const account = result && result.account ? result.account : {};
  const login = String(account.login || account.displayName || '').trim().slice(0, 80);
  return { login: login };
}

async function saveToken(raw) {
  const token = normalizeToken(raw);
  if (!isToken(token)) throw fail('Вставьте токен из адресной строки: целиком после access_token=.', 400);
  const account = await accountOf(token);
  writeSecret({ token: token, login: account.login });
  stopLogin();
  return loginView();
}

function xmlField(xml, name) {
  const match = String(xml).match(new RegExp('<' + name + '>([^<]*)</' + name + '>'));
  return match ? match[1] : '';
}

async function downloadViaFileInfo(token, yandexId) {
  const ts = Math.floor(Date.now() / 1000);
  const quality = 'nq';
  const codecs = 'mp3';
  const transports = 'raw';
  const sign = fileInfoSign(ts, yandexId, quality, codecs, transports);
  const query = new URLSearchParams({
    ts: String(ts),
    trackId: String(yandexId),
    quality: quality,
    codecs: codecs,
    transports: transports,
    sign: sign
  });
  const result = await apiGet('get-file-info?' + query.toString(), token);
  const info = result && (result.downloadInfo || result);
  const ext = extForCodec(info && info.codec);
  const link = info && ((Array.isArray(info.urls) && info.urls.find(function (item) { return typeof item === 'string' && item.indexOf('https://') === 0; })) || info.url);
  if (!ext || typeof link !== 'string' || link.indexOf('https://') !== 0) throw fail('Нет файла трека.', 502);
  const file = await requestBuffer(link, { Accept: '*/*' }, 60000);
  if (file.status !== 200) throw fail('Файл трека не скачался.', 502);
  let bytes = file.body;
  if (info.transport === 'encraw') bytes = decryptEncraw(bytes, info.key);
  if (bytes.length < 1000) throw fail('Файл трека пустой.', 502);
  return { ext: ext, bytes: bytes };
}

async function downloadViaDownloadInfo(token, yandexId) {
  const list = await apiGet('tracks/' + yandexId + '/download-info', token);
  const options = (Array.isArray(list) ? list : []).filter(function (item) {
    return item && item.codec === 'mp3' && !item.preview && item.downloadInfoUrl;
  }).sort(function (a, b) { return (b.bitrateInKbps || 0) - (a.bitrateInKbps || 0); });
  if (!options.length) throw fail('Нет файла трека.', 502);
  const infoUrl = options[0].downloadInfoUrl + (options[0].downloadInfoUrl.indexOf('?') === -1 ? '?' : '&') + 'format=json';
  const response = await requestBuffer(infoUrl, apiHeaders(token), 20000);
  if (response.status !== 200) throw fail('Файл трека не скачался.', 502);
  let info = null;
  const text = response.body.toString('utf8');
  try { info = JSON.parse(text); }
  catch (err) {
    info = { host: xmlField(text, 'host'), path: xmlField(text, 'path'), ts: xmlField(text, 'ts'), s: xmlField(text, 's') };
  }
  const link = directMp3(info);
  if (!link) throw fail('Нет файла трека.', 502);
  const file = await requestBuffer(link, { Accept: '*/*' }, 60000);
  if (file.status !== 200 || file.body.length < 1000) throw fail('Файл трека не скачался.', 502);
  return { ext: '.mp3', bytes: file.body };
}

async function downloadTrack(token, yandexId) {
  try {
    return await downloadViaFileInfo(token, yandexId);
  } catch (err) {
    if (err.status === 401) throw err;
    return downloadViaDownloadInfo(token, yandexId);
  }
}

async function loadPlaylist(token, parsed) {
  const pathAndQuery = parsed.type === 'user'
    ? 'users/' + encodeURIComponent(parsed.user) + '/playlists/' + parsed.kind
    : 'playlist/' + encodeURIComponent(parsed.id);
  const result = await apiGet(pathAndQuery, token);
  const described = describePlaylist(result);
  const missing = described.tracks.filter(function (track) { return track.bare; }).map(function (track) { return track.yandexId; });
  if (!missing.length) return described;
  const full = await apiGet('tracks?track-ids=' + missing.join(','), token);
  const byId = new Map();
  (Array.isArray(full) ? full : []).forEach(function (track) {
    const view = viewTrack(track);
    if (view) byId.set(view.yandexId, view);
  });
  described.tracks = described.tracks.map(function (track) { return byId.get(track.yandexId) || track; });
  return described;
}

let busy = false;

async function importPlaylist(rawUrl, shelf) {
  const parsed = parsePlaylistUrl(rawUrl);
  if (!parsed) throw fail('Нужна ссылка на плейлист Яндекс Музыки.', 400);
  const secret = readSecret();
  if (!secret) throw fail('Сначала сохраните токен Яндекс Музыки.', 400);
  if (busy) throw fail('Уже загружаем другой плейлист. Дождитесь окончания.', 409);
  busy = true;
  try {
    const playlist = await loadPlaylist(secret.token, parsed);
    const truncated = playlist.tracks.length > MAX_TRACKS;
    const tracks = playlist.tracks.slice(0, MAX_TRACKS);
    const added = [];
    let duplicate = 0;
    let skipped = 0;
    let failed = 0;
    let stopped = '';
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      const sourceKey = 'yandex:' + track.yandexId;
      if (!track.available || track.bare) { skipped += 1; continue; }
      if (shelf.has(sourceKey)) { duplicate += 1; continue; }
      try {
        const file = await downloadTrack(secret.token, track.yandexId);
        const saved = await shelf.commit(track, file);
        if (!saved || saved.duplicate) duplicate += 1;
        else {
          added.push(saved.track);
          shelf.remember(sourceKey);
        }
      } catch (err) {
        if (err.status === 401) { stopped = err.message; break; }
        failed += 1;
      }
    }
    return {
      title: playlist.title,
      added: added,
      duplicate: duplicate,
      skipped: skipped,
      failed: failed,
      truncated: truncated,
      error: stopped
    };
  } finally {
    busy = false;
  }
}

module.exports = {
  status: status,
  loginView: loginView,
  beginLogin: beginLogin,
  presentLogin: presentLogin,
  forget: forget,
  saveToken: saveToken,
  importPlaylist: importPlaylist,
  parsePlaylistUrl: parsePlaylistUrl,
  normalizeToken: normalizeToken,
  fileInfoSign: fileInfoSign,
  directMp3: directMp3,
  decryptEncraw: decryptEncraw,
  describePlaylist: describePlaylist,
  extForCodec: extForCodec
};
