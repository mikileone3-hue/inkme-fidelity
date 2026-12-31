import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Load the view without the CSS side effect for the Node-only test.
const viewUrl = new URL('../src/studio-agenda-view.js', import.meta.url);
const helperUrl = new URL('../src/studio-agenda.js', import.meta.url).href;
const source = (await readFile(viewUrl, 'utf8'))
  .replace("'./studio-agenda.js'", JSON.stringify(helperUrl))
  .replace("import './studio-agenda.css';", '');
const { renderStudioAgenda } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function fixture(appointments = []) {
  const feedback = {}, button = {};
  const form = { elements: { client: {}, project: {} }, querySelector: () => button };
  const root = {
    innerHTML: '',
    querySelectorAll: () => [],
    querySelector: selector => selector === '#agendaForm' ? form :
      selector === '[data-agenda-reset]' ? null : selector.includes('Feedback') ? feedback : {}
  };
  const writes = [];
  const supabase = { from: table => ({ insert: async value => { writes.push({ table, value }); return { error: null }; } }) };
  let refreshed = 0;
  renderStudioAgenda({ root, appointments, clients: [{ id: 'c', name: 'Cliente' }],
    studioId: 's', supabase, esc: String, onChanged: async () => { refreshed++; } });
  return { root, form, feedback, writes, refreshed: () => refreshed };
}

test('new appointment uses existing client, duration and studio', async () => {
  const f = fixture();
  const old = globalThis.FormData;
  globalThis.FormData = class {
    get(key) { return { client: 'c', date: '2026-12-29', time: '10:00', duration: '90',
      status: 'Confermato', description: 'Seduta', notes: 'Nota', project: '', projectName: '' }[key]; }
  };
  try {
    await f.form.onsubmit({ preventDefault() {}, currentTarget: f.form });
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].table, 'appointments');
    assert.equal(f.writes[0].value.studio_id, 's');
    assert.equal(f.writes[0].value.customer_id, 'c');
    assert.equal(f.writes[0].value.duration_minutes, 90);
    assert.equal(f.refreshed(), 1);
  } finally { globalThis.FormData = old; }
});

test('overlapping confirmed appointment is not submitted', async () => {
  const f = fixture([{ id: 'a', date: '2026-12-29', time: '10:00', duration_minutes: 90, status: 'Confermato' }]);
  const old = globalThis.FormData;
  globalThis.FormData = class {
    get(key) { return { client: 'c', date: '2026-12-29', time: '11:00', duration: '30',
      status: 'Confermato', description: 'Seduta', notes: '', project: '', projectName: '' }[key]; }
  };
  try {
    await f.form.onsubmit({ preventDefault() {}, currentTarget: f.form });
    assert.equal(f.writes.length, 0);
    assert.match(f.feedback.textContent, /sovrappone/);
  } finally { globalThis.FormData = old; }
});
