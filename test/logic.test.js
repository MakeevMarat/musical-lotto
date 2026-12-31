const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateCards,
  evaluateCard,
  lottoReport,
  titleFromFilename,
  cellsNeeded,
  winPatterns,
  clipWindow,
  normalizeSize
} = require('../js/logic.js');

function ids(count) {
  return Array.from({ length: count }, (_, i) => 't' + (i + 1));
}

test('titleFromFilename cleans track numbers and keeps years', () => {
  assert.equal(titleFromFilename('01 - Кино - Кукушка.mp3'), 'Кино - Кукушка');
  assert.equal(titleFromFilename('7. Песня.ogg'), 'Песня');
  assert.equal(titleFromFilename('Artist_Song_Name.flac'), 'Artist Song Name');
  assert.equal(titleFromFilename('2024 - Концерт.mp3'), '2024 - Концерт');
  assert.equal(titleFromFilename('C:\\Music\\03 - Звезда.wav'), 'Звезда');
  assert.equal(titleFromFilename('1000 - Live.mp3'), '1000 - Live');
});

test('cellsNeeded accounts for the free center on odd grids only', () => {
  assert.equal(cellsNeeded(3, false), 9);
  assert.equal(cellsNeeded(3, true), 8);
  assert.equal(cellsNeeded(4, true), 16);
  assert.equal(cellsNeeded(5, true), 24);
});

test('winPatterns follow the selected rule', () => {
  assert.equal(winPatterns(3, 'row').length, 3);
  assert.equal(winPatterns(3, 'rowcol').length, 6);
  assert.equal(winPatterns(3, 'any').length, 8);
  assert.equal(winPatterns(3, 'full').length, 1);
  assert.equal(winPatterns(3, 'nope').length, 8);
});

test('generateCards builds unique cards from the pool', () => {
  const pool = ids(12);
  const result = generateCards(pool, { size: 3, count: 10, freeCenter: false });
  assert.equal(result.ok, true);
  assert.equal(result.cards.length, 10);
  assert.match(result.party, /^[A-Z2-9]{4}$/);
  const sigs = new Set();
  result.cards.forEach((card, index) => {
    assert.equal(card.number, index + 1);
    assert.equal(card.cells.length, 9);
    assert.equal(card.cells.every(Boolean), true);
    assert.equal(new Set(card.cells).size, 9);
    card.cells.forEach((id) => assert.ok(pool.includes(id)));
    sigs.add(card.cells.join('|'));
  });
  assert.equal(sigs.size, 10);
});

test('six by six is the largest card and anything bigger falls back', () => {
  assert.equal(normalizeSize(6), 6);
  assert.equal(normalizeSize(7), 3);
  assert.equal(cellsNeeded(6, false), 36);
  const card = generateCards(ids(40), { size: 6, count: 1, freeCenter: true });
  assert.equal(card.ok, true);
  assert.equal(card.cards[0].cells.length, 36);
  assert.equal(card.cards[0].cells.every(Boolean), true);
});

test('free center is the middle cell and even grids ignore it', () => {
  const withFree = generateCards(ids(12), { size: 3, count: 6, freeCenter: true });
  withFree.cards.forEach((card) => {
    assert.equal(card.cells[4], null);
    const filled = card.cells.filter(Boolean);
    assert.equal(filled.length, 8);
    assert.equal(new Set(filled).size, 8);
  });
  const even = generateCards(ids(16), { size: 4, count: 2, freeCenter: true });
  assert.equal(even.ok, true);
  even.cards.forEach((card) => {
    assert.equal(card.cells.length, 16);
    assert.equal(card.cells.filter((id) => id == null).length, 0);
  });
});

test('generateCards refuses a short library', () => {
  const result = generateCards(['a', 'b'], { size: 3, count: 4, freeCenter: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /9/);
});

test('clipWindow plays 30 seconds from the middle', () => {
  assert.deepEqual(clipWindow(180, 30), { start: 90, end: 120 });
  assert.deepEqual(clipWindow(40, 30), { start: 10, end: 40 });
  assert.deepEqual(clipWindow(20, 30), { start: 0, end: 20 });
  assert.deepEqual(clipWindow(Number.NaN, 30), { start: 0, end: 30 });
  assert.deepEqual(clipWindow(180, 0), { start: 0, end: 180 });
  assert.deepEqual(clipWindow(Number.NaN, 0), { start: 0, end: Infinity });
});

test('evaluateCard detects a row, ignores a column in row mode, and counts the joker', () => {
  const cells = ['a', 'b', 'c', 'd', null, 'f', 'g', 'h', 'i'];
  const row = evaluateCard(cells, 3, ['a', 'b', 'c'], 'row');
  assert.equal(row.won, true);
  assert.equal(row.missing, 0);

  const columnOnly = evaluateCard(cells, 3, ['b', 'h'], 'row');
  assert.equal(columnOnly.won, false);

  const column = evaluateCard(cells, 3, ['b', 'h'], 'rowcol');
  assert.equal(column.won, true);
  assert.equal(column.hitCount, 2);

  const throughCenter = evaluateCard(cells, 3, ['d', 'f'], 'any');
  assert.equal(throughCenter.won, true);

  const untouched = evaluateCard(cells, 3, [], 'any');
  assert.equal(untouched.won, false);
  assert.equal(untouched.missing, 2);

  const full = evaluateCard(cells, 3, ['a', 'b', 'c', 'd', 'f', 'g', 'h', 'i'], 'full');
  assert.equal(full.won, true);
  const almost = evaluateCard(cells, 3, ['a', 'b', 'c', 'd', 'f', 'g', 'h'], 'full');
  assert.equal(almost.won, false);
  assert.equal(almost.missing, 1);
});

test('lottoReport orders unnoticed wins and counts songs still needed', () => {
  const cards = [
    { number: 4, cells: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] },
    { number: 1, cells: ['a', 'b', 'z', 'd', 'e', 'f', 'g', 'h', 'i'] },
    { number: 9, cells: ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o'] }
  ];
  const played = ['a', 'b', 'z', 'c'];
  const quiet = lottoReport(cards, 3, played, 'row', null);
  assert.equal(quiet.winner, null);
  assert.deepEqual(quiet.unnoticed, [
    { number: 1, at: 3 },
    { number: 4, at: 4 }
  ]);
  assert.equal(quiet.open.length, 1);
  assert.equal(quiet.open[0].number, 9);
  assert.equal(quiet.open[0].missing, 3);

  const called = lottoReport(cards, 3, played, 'row', 4);
  assert.deepEqual(called.winner, { number: 4, at: 4 });
  assert.deepEqual(called.unnoticed, [{ number: 1, at: 3 }]);
  assert.equal(lottoReport(cards, 3, played, 'row', 9).winner, null);
});
