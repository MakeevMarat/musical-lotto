process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musical-lotto-'));
process.env.LOTTO_DATA = dataDir;

const { start } = require('../server.js');

function wavBytes(seconds) {
  const rate = 8000;
  const samples = rate * seconds;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples * 2, 40);
  return Buffer.concat([header, Buffer.alloc(samples * 2)]);
}

let base;
let server;

test.before(async () => {
  server = await start(0, '127.0.0.1');
  base = 'https://127.0.0.1:' + server.address().port;
});

describe('shelf', { concurrency: 1 }, () => {
test('state starts empty and the shelf is not exposed as a file', async () => {
  const state = await fetch(base + '/api/state').then((res) => res.json());
  assert.deepEqual(state.tracks, []);
  assert.equal(state.settings.size, 3);
  const hidden = await fetch(base + '/data/state.json');
  assert.equal(hidden.status, 404);
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Музыкальное лото/);
  const ca = await fetch(base + '/ca.crt');
  assert.equal(ca.status, 200);
  assert.match(await ca.text(), /BEGIN CERTIFICATE/);
});

test('upload keeps the id, serves a byte range, and rejects a duplicate', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const created = await fetch(base + '/api/tracks', {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/wav',
      'X-Filename': encodeURIComponent('01 - Проверка.wav'),
      'X-Source-Key': encodeURIComponent('check|1|1'),
      'X-Track-Id': id
    },
    body: wavBytes(1)
  }).then((res) => res.json());
  assert.equal(created.duplicate, false);
  assert.equal(created.track.id, id);
  assert.equal(created.track.name, 'Проверка');

  const ranged = await fetch(base + '/media/' + id, { headers: { Range: 'bytes=0-15' } });
  assert.equal(ranged.status, 206);
  assert.equal((await ranged.arrayBuffer()).byteLength, 16);
  assert.match(ranged.headers.get('content-range'), /^bytes 0-15\//);

  const again = await fetch(base + '/api/tracks', {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/wav',
      'X-Filename': encodeURIComponent('01 - Проверка.wav'),
      'X-Source-Key': encodeURIComponent('check|1|1')
    },
    body: wavBytes(1)
  }).then((res) => res.json());
  assert.equal(again.duplicate, true);

  const renamed = await fetch(base + '/api/tracks/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Новое имя', duration: 1 })
  }).then((res) => res.json());
  assert.equal(renamed.track.name, 'Новое имя');
  assert.equal(renamed.track.duration, 1);
});

test('a snapshot drops tracks that left the shelf', async () => {
  const before = await fetch(base + '/api/state').then((res) => res.json());
  assert.equal(before.tracks.length, 1);
  const saved = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      settings: { size: 4, count: 2, freeCenter: false, win: 'row', onlyUsed: true },
      party: 'ABCD',
      warning: '',
      cards: [],
      game: null,
      order: [],
      volume: 0.5,
      inspect: null
    })
  }).then((res) => res.json());
  assert.equal(saved.tracks.length, 0);
  assert.equal(saved.party, 'ABCD');
  assert.equal(saved.settings.size, 4);
  assert.equal(saved.settings.win, 'row');
  const gone = await fetch(base + '/media/11111111-1111-4111-8111-111111111111');
  assert.equal(gone.status, 404);
});

test('phones keep their card across a saved party and a second phone gets the next one', async () => {
  const cards = [
    { id: 'card-aaaa-1111', number: 4, cells: ['track-aaaaaa', 'track-bbbbbb', null] },
    { id: 'card-bbbb-2222', number: 2, cells: ['track-cccccc', 'track-dddddd', null] }
  ];
  const snapshot = {
    settings: { size: 3, count: 2, freeCenter: true, win: 'any', onlyUsed: true, delivery: 'phone' },
    party: 'PLAY',
    warning: '',
    cards,
    game: null,
    order: [],
    volume: 1,
    inspect: null
  };
  const saved = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot)
  }).then((res) => res.json());
  assert.equal(saved.settings.delivery, 'phone');

  const tokenA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const tokenB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const first = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA })
  }).then((res) => res.json());
  assert.equal(first.status, 'card');
  const again = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA })
  }).then((res) => res.json());
  assert.equal(again.card.id, first.card.id);

  const second = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenB })
  }).then((res) => res.json());
  assert.equal(second.status, 'card');
  assert.notEqual(second.card.id, first.card.id);
  const full = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })
  }).then((res) => res.json());
  assert.equal(full.status, 'full');

  const marked = await fetch(base + '/api/play/marks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA, marks: [first.card.cells[0], 'not-on-the-card'] })
  }).then((res) => res.json());
  assert.deepEqual(marked.marks, [first.card.cells[0]]);

  await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, snapshot, { volume: 0.4 }))
  });
  const still = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA })
  }).then((res) => res.json());
  assert.equal(still.card.id, first.card.id);
  assert.deepEqual(still.marks, [first.card.cells[0]]);

  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  assert.equal(onDisk.claims.length, 2);
  assert.equal(onDisk.dealOrder.length, 2);

  const summary = await fetch(base + '/api/claims').then((res) => res.json());
  assert.equal(summary.claimed.length, 2);
  assert.deepEqual(summary.claimed.map((item) => item.number), [2, 4]);
  assert.ok(Array.isArray(summary.addresses));

  const page = await fetch(base + '/play');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Ищем вашу карточку/);
});

test('an automatic game keeps the bag, the finish, and the winning ticket', async () => {
  const saved = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      game: {
        order: [],
        index: -1,
        played: [],
        auto: true,
        finished: true,
        winner: 7
      }
    })
  }).then((res) => res.json());
  assert.equal(saved.game.auto, true);
  assert.equal(saved.game.finished, true);
  assert.equal(saved.game.winner, 7);
});

test('barrels leave the bag from the end and a stale save cannot put them back', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const saved = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      settings: { size: 3, delivery: 'paper', clip: 15 },
      game: {
        order: [id, id, id],
        bag: [2, 0, 1],
        index: -1,
        played: [],
        auto: true,
        pace: 'turns',
        accepting: true,
        finished: false,
        rev: 4
      }
    })
  }).then((res) => res.json());
  assert.equal(saved.settings.clip, 15);
  assert.deepEqual(saved.game.bag, [2, 0, 1]);

  const first = await fetch(base + '/api/game/draw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  }).then((res) => res.json());
  assert.equal(first.drawn, true);
  assert.equal(first.index, 1);
  assert.deepEqual(first.game.bag, [2, 0]);

  const stale = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      game: {
        order: [id, id, id],
        bag: [2, 0, 1],
        index: -1,
        played: [],
        auto: true,
        pace: 'turns',
        rev: 4
      }
    })
  }).then((res) => res.json());
  assert.deepEqual(stale.game.bag, [2, 0]);
  assert.equal(stale.game.index, 1);

  const odd = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { clip: 0, mark: 0, delivery: 'paper', size: 3 } })
  }).then((res) => res.json());
  assert.equal(odd.settings.clip, 0);
  assert.equal(odd.settings.mark, 0);
  const fallback = await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { clip: 7, mark: 7, delivery: 'paper', size: 3 } })
  }).then((res) => res.json());
  assert.equal(fallback.settings.clip, 30);
  assert.equal(fallback.settings.mark, 30);
});

test('phone turns pass the bag, a miss stays quiet, and a real line wins', async () => {
  const a = 'track-turn-aaa';
  const b = 'track-turn-bbb';
  const c = 'track-turn-ccc';
  const cells = [a, b, c, a, b, c, a, b, c];
  await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      settings: { size: 3, delivery: 'phone', win: 'row', clip: 20 },
      cards: [
        { id: 'card-turn-0001', number: 1, cells: cells },
        { id: 'card-turn-0002', number: 2, cells: cells }
      ],
      game: {
        order: [a, b, c],
        bag: [2, 0, 1],
        index: -1,
        played: [],
        auto: true,
        pace: 'turns',
        accepting: true,
        finished: false,
        rev: 10
      }
    })
  });
  const tokenA = 'phone-turn-token-1';
  const tokenB = 'phone-turn-token-2';
  const cardA = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA })
  }).then((res) => res.json());
  const cardB = await fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenB })
  }).then((res) => res.json());
  assert.equal(cardA.game.pace, 'turns');
  assert.equal(cardA.game.bag, undefined);
  const summary = await fetch(base + '/api/claims').then((res) => res.json());
  const right = cardA.card.id === summary.game.turnCardId ? tokenA : tokenB;
  const wrong = right === tokenA ? tokenB : tokenA;
  const denied = await fetch(base + '/api/game/draw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: wrong })
  });
  assert.equal(denied.status, 409);

  const drawn = await fetch(base + '/api/game/draw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: right })
  }).then((res) => res.json());
  assert.equal(drawn.drawn, true);
  assert.equal(drawn.game.yourTurn, false);
  assert.equal(drawn.game.bag, undefined);

  const early = await fetch(base + '/api/game/draw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: wrong })
  });
  assert.equal(early.status, 409);

  const ready = await fetch(base + '/api/game/ready', { method: 'POST' }).then((res) => res.json());
  assert.equal(ready.game.accepting, true);
  const second = await fetch(base + '/api/game/draw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: wrong })
  }).then((res) => res.json());
  assert.equal(second.drawn, true);

  const miss = await fetch(base + '/api/game/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: right })
  }).then((res) => res.json());
  assert.equal(miss.won, false);
  assert.equal(miss.game.finished, false);
  assert.equal(Object.hasOwn(miss, 'missing'), false);

  await fetch(base + '/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      game: {
        order: [a, b, c],
        bag: [2],
        index: 0,
        played: [a, b, c],
        auto: true,
        pace: 'turns',
        accepting: true,
        finished: false,
        rev: 40
      }
    })
  });
  const hit = await fetch(base + '/api/game/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA })
  }).then((res) => res.json());
  assert.equal(hit.won, true);
  assert.equal(hit.game.finished, true);
  assert.equal(hit.game.winner, cardA.card.number);
  const open = await fetch(base + '/api/state').then((res) => res.json());
  assert.equal(open.settings.clip, 20);
  assert.equal(open.game.finished, true);
});

test('yandex access stays on the server and a playlist needs a saved token', async () => {
  const status = await fetch(base + '/api/yandex').then((res) => res.json());
  assert.equal(status.connected, false);
  assert.equal(status.status, 'idle');
  assert.equal(status.login, '');
  assert.equal(status.userCode, '');
  assert.equal(Object.hasOwn(status, 'token'), false);
  assert.equal(Object.hasOwn(status, 'deviceCode'), false);
  const hidden = await fetch(base + '/data/yandex.json');
  assert.equal(hidden.status, 404);
  const home = await fetch(base + '/');
  assert.match(await home.text(), /Войти в Яндекс Музыку/);
  const badToken = await fetch(base + '/api/yandex/token', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'short' })
  });
  assert.equal(badToken.status, 400);
  const foreign = await fetch(base + '/api/yandex/playlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/playlist' })
  });
  assert.equal(foreign.status, 400);
  const needsToken = await fetch(base + '/api/yandex/playlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://music.yandex.ru/users/demo.user/playlists/3' })
  });
  assert.equal(needsToken.status, 400);
  assert.match(await needsToken.text(), /токен/);
});
});

test.after(async () => {
  if (server) await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataDir, { recursive: true, force: true });
});
