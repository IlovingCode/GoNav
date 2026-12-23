import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fold, parseQuery, placesNamed, prepare, search, leavesNear } from '../shared/search.js'

const KINDS = [['', 0], ['Thành phố', 6], ['Khách sạn', 1], ['Thác', 3], ['Phường, xã', 3]]
const e5 = (v) => Math.round(v * 1e5)

const top = prepare({
  a: ['Lâm Đồng', 'Bà Rịa - Vũng Tàu'],
  p: [
    ['Đà Lạt', 1, e5(11.9404), e5(108.4583), 0],
    ['Vũng Tàu', 1, e5(10.346), e5(107.084), 1],
    ['Thác Datanla', 3, e5(11.902), e5(108.449), 0],
    ['Hưng Đạo', 4, e5(22.83), e5(105.67), -1],
  ],
}, KINDS)
const leaf = prepare({
  a: ['Phường 1, Đà Lạt', 'Phường 2, Vũng Tàu'],
  p: [
    ['Khách sạn Đồi Thông', 2, e5(11.945), e5(108.44), 0],
    ['Homestay Mây Đà Lạt', 2, e5(11.95), e5(108.45), 0],
    ['Khách sạn Biển Xanh', 2, e5(10.35), e5(107.08), 1],
  ],
  s: [
    ['Trần Hưng Đạo', e5(11.94), e5(108.44), 0],
    ['Trần Phú', e5(11.942), e5(108.43), 0],
    ['Trần Hưng Đạo', e5(22.14), e5(105.83), -1],
  ],
  h: [
    ['Trần Hưng Đạo', '11', e5(11.9401), e5(108.4401)],
    ['Trần Hưng Đạo', '21', e5(11.9411), e5(108.4421)],
    ['Trần Hưng Đạo', '14', e5(11.9402), e5(108.4398)],
  ],
}, KINDS)
const ALL = [top, leaf]
const DALAT = [11.94, 108.44]

test('fold drops tones and punctuation', () => {
  assert.equal(fold('Đà Lạt, Lâm Đồng'), 'da lat lam dong')
  assert.equal(fold('  Thác   Đatanla! '), 'thac datanla')
})

test('a leading house number is split off', () => {
  assert.deepEqual(parseQuery('123/4B Trần Hưng Đạo, P.10'), { number: '123/4b', words: ['tran', 'hung', 'dao', 'p', '10'] })
  assert.deepEqual(parseQuery('Số 5 Trần Phú'), { number: '5', words: ['tran', 'phu'] })
  // a lone number is a name, not a house number
  assert.equal(parseQuery('1975').number, null)
})

test('with or without tones, spaces, or the city spelled out', () => {
  for (const q of ['đà lạt', 'da lat', 'dalat', 'Thành phố Đà Lạt', 'tp da lat']) {
    assert.equal(search(q, ALL, KINDS, null)[0].name, 'Đà Lạt', q)
  }
  assert.equal(search('datanla', ALL, KINDS, DALAT)[0].name, 'Thác Datanla')
})

test('places near the rider or the town named come first', () => {
  const r = search('khách sạn', ALL, KINDS, DALAT)
  assert.equal(r[0].name, 'Khách sạn Đồi Thông')
  const named = placesNamed('khách sạn vũng tàu', top, KINDS)
  assert.equal(named[0].name, 'Vũng Tàu')
  assert.equal(search('khách sạn vũng tàu', ALL, KINDS, [named[0].lat, named[0].lon])[0].name, 'Khách sạn Biển Xanh')
  assert.equal(search('homestay', ALL, KINDS, DALAT)[0].detail, 'Khách sạn · Phường 1, Đà Lạt')
  // the kind counts as a word: a hotel without "khách sạn" in its name
  assert.equal(search('khách sạn mây', ALL, KINDS, DALAT)[0].name, 'Homestay Mây Đà Lạt')
})

test('a query of generic words only still has to match', () => {
  // "phở" folds to "pho" (as in "thành phố"), which alone is optional elsewhere
  const pho = prepare({ a: [], p: [['Phở Hùng', 0, e5(11.94), e5(108.44), -1], ['Phong Điền', 1, e5(10), e5(105.7), -1]] }, KINDS)
  assert.deepEqual(search('phở', [pho], KINDS, DALAT).map((r) => r.name), ['Phở Hùng'])
})

test('trailing words that match nothing are dropped', () => {
  assert.equal(search('Trần Phú, Thủ Đức', ALL, KINDS, DALAT)[0].name, 'Trần Phú')
})

test('only cities and provinces named in a row count as the area', () => {
  // "Hưng Đạo" is a commune inside a street name, "Cây" alone is not "Cây Dương"
  assert.deepEqual(placesNamed('123 Trần Hưng Đạo', top, KINDS), [])
  assert.deepEqual(placesNamed('cafe tp đà lạt', top, KINDS).map((x) => x.name), ['Đà Lạt'])
  assert.equal(search('123 Trần Hưng Đạo', ALL, KINDS, DALAT)[0].lat, 11.94)
})

test('house numbers: exact, between two on the same side, else the street', () => {
  const exact = search('11 Trần Hưng Đạo', ALL, KINDS, DALAT)[0]
  assert.equal(exact.name, '11 Trần Hưng Đạo')
  assert.match(exact.detail, /^Số nhà ·/)
  assert.equal(exact.lat, 11.9401)

  // 15 lies between 11 and 21 (odd side), 14 is on the other side
  const guess = search('15 tran hung dao', ALL, KINDS, DALAT)[0]
  assert.match(guess.detail, /ước tính/)
  assert.ok(Math.abs(guess.lat - 11.9405) < 1e-6)

  const street = search('400 Trần Phú', ALL, KINDS, DALAT)[0]
  assert.equal(street.name, 'Trần Phú')
  assert.match(street.detail, /chỉ tới đường/)
})

test('leaves are taken nearest first, within reach', () => {
  const leaves = [
    ['far', 106.6, 10.7, 106.8, 10.9],
    ['here', 108.4, 11.9, 108.5, 12.0],
    ['next', 108.5, 11.9, 108.6, 12.0],
  ]
  assert.deepEqual(leavesNear(leaves, DALAT, 12, 60), ['here', 'next'])
})
