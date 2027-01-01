const test = require('node:test');
const assert = require('node:assert');
const { nextShow } = require('../lib/newyear');
const TZ = 'America/Denver', MID = Date.parse('2027-01-01T07:00:00Z');

test('the show is at midnight Mountain time, before, during and after', () => {
  for (const t of ['2026-07-01T00:00:00Z', '2027-01-01T01:00:00Z', '2027-01-01T06:59:59Z', '2027-01-01T07:01:59Z']) assert.equal(nextShow(Date.parse(t), TZ).at, MID);
  assert.equal(nextShow(MID + 120000, TZ).at, Date.parse('2028-01-01T07:00:00Z'));
});
test('time zones ahead of UTC', () => assert.equal(nextShow(Date.parse('2026-12-31T12:00:00Z'), 'Asia/Tokyo').at, Date.parse('2026-12-31T15:00:00Z')));
