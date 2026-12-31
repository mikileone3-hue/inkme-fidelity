import test from 'node:test';
import assert from 'node:assert/strict';
import { romeDateTime, romeInstant } from '../src/studio-agenda.js';
import { studioRecords } from '../src/studio-records.js';
import { renderConsentForm } from '../src/studio-consent.js';

test('Rome time handles winter, summer and daylight-saving transitions', () => {
  assert.equal(romeInstant('2026-01-15', '10:00'), '2026-01-15T09:00:00.000Z');
  assert.equal(romeInstant('2026-07-15', '10:00'), '2026-07-15T08:00:00.000Z');
  assert.deepEqual(romeDateTime('2026-07-15T08:00:00Z'), { date: '2026-07-15', time: '10:00' });
  assert.equal(romeInstant('2026-03-29', '02:30'), null);
  assert.equal(romeInstant('2026-10-25', '02:30'), null);
  assert.equal(romeDateTime('not a date'), null);
});

test('records adapter passes operation identifiers and propagates errors', async () => {
  const calls = [];
  const api = studioRecords({
    rpc(name, args) {
      calls.push({ name, args });
      return Promise.resolve({ data: { id: 'entry' }, error: null });
    }
  }, 'studio');
  await api.recordPayment('appointment', { amount_cents: 1250, date: '2026-12-29', method: 'Contanti' }, 'operation');
  assert.deepEqual(calls[0], {
    name: 'inkme_studio_record_payment',
    args: { p_studio_id: 'studio', p_appointment_id: 'appointment', p_amount_cents: 1250,
      p_payment_date: '2026-12-29', p_method: 'Contanti', p_operation_id: 'operation' }
  });
  const failed = studioRecords({ rpc: () => Promise.resolve({ error: { message: 'Unavailable' } }) }, 'studio');
  await assert.rejects(failed.setTotal('a', 100, 'op'), /Unavailable/);
});

test('consent submits the displayed template version and signature snapshot', async () => {
  const previous = globalThis.document;
  const context = Object.fromEntries(['clearRect','beginPath','moveTo','lineTo','stroke','arc','fill'].map(k => [k, () => {}]));
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.style = {}; this.events = {}; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute() {}
    addEventListener(name, fn) { this.events[name] = fn; }
    removeEventListener() {}
    getContext() { return context; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 100 }; }
    setPointerCapture() {}
    toDataURL() { return 'data:image/png;base64,test'; }
  }
  globalThis.document = { createElement: tag => new Node(tag) };
  try {
    const root = new Node('root');
    let saved;
    renderConsentForm(root, {
      customer: { id: 'c', name: 'Ada Rossi' }, appointment: { id: 'a', description: 'Seduta' },
      template: { id: 't', version: 3, declaration: 'Testo da revisionare',
        questions: [{ id: 'q', label: 'Domanda', type: 'text', required: true }] },
      supersedesId: 'old', onSign: async payload => { saved = payload; }
    });
    const form = root.children[0];
    const inputs = form.children.filter(n => n.tag === 'label').map(n => n.children[0]);
    assert.equal(inputs[0].value, 'Ada');
    assert.equal(inputs[1].value, 'Rossi');
    inputs[3].value = 'Risposta'; inputs[4].checked = true;
    const canvas = form.children.find(n => n.tag === 'canvas');
    canvas.events.pointerdown({ pointerId: 1, clientX: 20, clientY: 20, preventDefault() {} });
    await form.onsubmit({ preventDefault() {} });
    assert.equal(saved.template_version, 3);
    assert.equal(saved.supersedes_id, 'old');
    assert.equal(saved.question_snapshot[0].label, 'Domanda');
    assert.equal(saved.answers.q, 'Risposta');
    assert.match(saved.signature_png, /^data:image\/png/);
  } finally { globalThis.document = previous; }
});
