import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, parseDay, addDays, addMonths, weekStart, calendarDays, validTime, confirmedConflict } from '../src/studio-agenda.js';
import { parseEuroCents, paymentSummary } from '../src/studio-payments.js';
import { attachSignaturePad } from '../src/studio-consent.js';

test('calendar handles leap years, weeks and month boundaries', () => {
  assert.equal(dayKey(parseDay('2028-02-29')), '2028-02-29');
  assert.equal(parseDay('2027-02-29'), null);
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(weekStart('2026-12-29'), '2026-12-28');
  assert.equal(calendarDays('2026-12-29', 'week').length, 7);
  assert.equal(calendarDays('2026-12-29', 'month')[0], '2026-11-30');
  assert.equal(calendarDays('2026-12-29', 'month').length, 35);
  assert.equal(calendarDays('2026-12-29', 'day').length, 1);
  assert.equal(validTime('24:00'), false);
  assert.equal(validTime('09:30'), true);
});

test('confirmed appointments overlap by duration, including across midnight', () => {
  const rows = [{ id: 'a', date: '2026-12-29', time: '23:30', duration_minutes: 90, status: 'Confermato' }];
  assert.equal(confirmedConflict(rows, '2026-12-30', '00:30', 30), true);
  assert.equal(confirmedConflict(rows, '2026-12-30', '01:00', 30), false);
  assert.equal(confirmedConflict(rows, '2026-12-29', '23:30', 90, 'a'), false);
  assert.equal(confirmedConflict([{ ...rows[0], status: 'Annullato' }], '2026-12-29', '23:30', 30), false);
  assert.equal(confirmedConflict([{ ...rows[0], duration_minutes: null }], '2026-12-30', '10:00', 30), true);
});

test('payments use exact cents and reject inconsistent totals', () => {
  assert.equal(parseEuroCents('12,34'), 1234);
  assert.equal(parseEuroCents('12.3'), 1230);
  for (const value of ['-2', '1.234', 'abc', '1e3', '']) assert.equal(parseEuroCents(value), null);
  assert.deepEqual(paymentSummary(10000, [{ amount_cents: 2500 }]), {
    paid: 2500, remaining: 7500, status: 'Parzialmente pagato'
  });
  assert.equal(paymentSummary(100, [{ amount_cents: 101 }]), null);
  assert.equal(paymentSummary(100, [{ amount_cents: 0 }]), null);
  assert.equal(paymentSummary(100, [{ amount_cents: 100 }]).status, 'Saldato');
});

test('signature pad captures, clears and detaches pointer events', () => {
  const handlers = new Map();
  const context = Object.fromEntries(['clearRect','beginPath','moveTo','lineTo','stroke','arc','fill'].map(k => [k, () => {}]));
  const canvas = {
    style: {}, getContext: () => context, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    addEventListener: (k, fn) => handlers.set(k, fn), removeEventListener: k => handlers.delete(k),
    setPointerCapture: () => {}, toDataURL: () => 'data:image/png;base64,test'
  };
  const pad = attachSignaturePad(canvas);
  assert.equal(pad.hasSignature(), false);
  handlers.get('pointerdown')({ pointerId: 1, clientX: 20, clientY: 30, preventDefault() {} });
  handlers.get('pointermove')({ pointerId: 1, clientX: 80, clientY: 40, preventDefault() {} });
  handlers.get('pointerup')({ pointerId: 1 });
  assert.equal(pad.hasSignature(), true);
  assert.match(pad.image(), /^data:image\/png/);
  pad.clear();
  assert.equal(pad.image(), null);
  pad.dispose();
  assert.equal(handlers.size, 0);
});
