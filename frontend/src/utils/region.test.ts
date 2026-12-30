import test from 'node:test';
import assert from 'node:assert/strict';
import { setRegion } from './region.ts';
import { getRelativeISODate, getTodayISODate } from './dateUtils.ts';
import { samePhone, toE164 } from './phone.ts';

const at = (iso: string, timezone: string, t: { mock: typeof test.mock }) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  setRegion({ timezone });
};

test("the business day follows the store's time zone, not the computer's", t => {
  at('2026-03-31T20:00:00Z', 'Asia/Kolkata', t);
  assert.equal(getTodayISODate(), '2026-04-01');
  setRegion({ timezone: 'America/New_York' });
  assert.equal(getTodayISODate(), '2026-03-31');
});

for (const [zone, now, yesterday] of [
  ['Europe/London', '2026-03-29T12:00:00Z', '2026-03-28'],
  ['Europe/London', '2026-10-25T12:00:00Z', '2026-10-24'],
  ['Australia/Sydney', '2026-10-04T00:00:00Z', '2026-10-03'],
]) {
  test(`one day back is one calendar day across a clock change (${zone} ${now.slice(0, 10)})`, t => {
    at(now, zone, t);
    assert.equal(getRelativeISODate(-1), yesterday);
  });
}

test('an extension does not become part of the number, and junk matches nothing', () => {
  assert.equal(toE164('+1 212 736 5000 ext. 12', 'US'), '+12127365000');
  assert.equal(toE164('12 ext 4', 'US'), '');
  assert.equal(samePhone('', '', 'US'), false);
  assert.equal(samePhone('n/a', 'n/a', 'US'), false);
});
