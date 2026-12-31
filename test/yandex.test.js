const crypto = require('node:crypto');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const yandex = require('../yandex.js');

test('playlist links keep the owner and the kind', () => {
  assert.deepEqual(
    yandex.parsePlaylistUrl('https://music.yandex.ru/users/demo.user/playlists/42?utm=share'),
    { type: 'user', user: 'demo.user', kind: '42' }
  );
  assert.deepEqual(
    yandex.parsePlaylistUrl('https://music.yandex.com/playlists/lk.abcd-1234'),
    { type: 'uuid', id: 'lk.abcd-1234' }
  );
  assert.equal(yandex.parsePlaylistUrl('https://music.yandex.ru/album/1'), null);
  assert.equal(yandex.parsePlaylistUrl('https://example.com/users/a/playlists/1'), null);
});

test('a pasted redirect keeps only the access token', () => {
  const token = 'y0_AgAAAABBccddeeff0011223344';
  assert.equal(yandex.normalizeToken('https://music.yandex.ru/#access_token=' + token + '&token_type=bearer'), token);
  assert.equal(yandex.normalizeToken('  ' + token + '  '), token);
});

test('file info sign matches the published example', () => {
  assert.equal(
    yandex.fileInfoSign(1760000000, '155647609', 'lq', 'he-aac-mp4,mp3', 'raw'),
    'keefcyb+nfzl1cRn8glR+ZyzpQf/h2gSrMF0fHIOHpQ'
  );
});

test('direct mp3 link is signed with the track path', () => {
  const sign = crypto.createHash('md5').update('XGRlBW9FXlekgbPrRHuSiAfoo/barabc').digest('hex');
  assert.equal(
    yandex.directMp3({ host: 'storage.mds.yandex.net', path: '/foo/bar', ts: '123', s: 'abc' }),
    'https://storage.mds.yandex.net/get-mp3/' + sign + '/123/foo/bar'
  );
  assert.equal(yandex.directMp3({ host: 'evil', path: 'relative', ts: '1', s: '2' }), '');
});

test('encrypted audio round-trips to the original bytes', () => {
  const key = crypto.randomBytes(16);
  const plain = Buffer.from('ID3' + 'musical-lotto-preview-bytes');
  const cipher = crypto.createCipheriv('aes-128-ctr', key, Buffer.alloc(16));
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  assert.deepEqual(yandex.decryptEncraw(encrypted, key.toString('hex')), plain);
});

test('a pending login shows the short code and hides the device secret', () => {
  const view = yandex.presentLogin({
    status: 'pending',
    userCode: 'abcdwxyz',
    verificationUrl: 'https://ya.ru/device',
    deviceCode: 'secret-device-code'
  }, null);
  assert.equal(view.status, 'pending');
  assert.equal(view.userCode, 'abcdwxyz');
  assert.equal(view.verificationUrl, 'https://ya.ru/device');
  assert.equal(Object.hasOwn(view, 'deviceCode'), false);
  assert.equal(Object.hasOwn(view, 'token'), false);
  assert.equal(yandex.presentLogin(null, null).status, 'idle');
  assert.equal(yandex.presentLogin(null, { connected: true, login: 'host' }).login, 'host');
});

test('playlist payload becomes titled tracks', () => {
  const described = yandex.describePlaylist({
    title: 'Вечер',
    tracks: [
      {
        id: 10,
        track: {
          id: '10:99',
          realId: '10',
          title: 'Кукушка',
          artists: [{ name: 'Кино' }],
          durationMs: 180000,
          available: true
        }
      },
      { id: 11 }
    ]
  });
  assert.equal(described.title, 'Вечер');
  assert.equal(described.tracks[0].yandexId, '10');
  assert.equal(described.tracks[0].name, 'Кино — Кукушка');
  assert.equal(described.tracks[0].duration, 180);
  assert.equal(described.tracks[1].bare, true);
  assert.equal(yandex.extForCodec('mp3'), '.mp3');
  assert.equal(yandex.extForCodec('he-aac-mp4'), '.m4a');
});
