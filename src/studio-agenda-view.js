import { parseDay, addDays, addMonths, calendarDays, validTime, confirmedConflict, romeDateTime, romeInstant } from './studio-agenda.js';
import './studio-agenda.css';

let mode = 'week';
let cursor = romeDateTime().date;
let editingId = null;

const states = ['Richiesta', 'Confermato', 'Completato', 'Annullato'];
const stateName = value => states.find(s => s.toLowerCase() === String(value ?? '').toLowerCase()) || String(value || '');
const formatDay = (value, options) => {
  const date = parseDay(value);
  return date ? new Intl.DateTimeFormat('it-IT', options).format(date) : 'Data non disponibile';
};

export function renderStudioAgenda({ root, appointments, clients, studioId, supabase, esc, onChanged, renderRecords }) {
  const rows = (Array.isArray(appointments) ? appointments : []).filter(a => a && parseDay(a.date));
  const customers = (Array.isArray(clients) ? clients : []).filter(c => c && c.id);
  const editing = rows.find(a => String(a.id) === String(editingId));
  const days = calendarDays(cursor, mode);
  const label = mode === 'month'
    ? formatDay(cursor, { month: 'long', year: 'numeric' })
    : mode === 'day'
      ? formatDay(cursor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : formatDay(days[0], { day: 'numeric', month: 'long' }) + ' – ' +
        formatDay(days[6], { day: 'numeric', month: 'long', year: 'numeric' });
  const byDay = date => rows.filter(a => a.date === date)
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  const customerName = c => String(c?.name || 'Cliente');
  const options = customers.map(c => `<option value="${esc(c.id)}" ${String(c.id) === String(editing?.customer_id) ? 'selected' : ''}>${esc(customerName(c))}</option>`).join('');
  const archivedOption = editing?.customer_id && !customers.some(c => String(c.id) === String(editing.customer_id))
    ? `<option selected value="${esc(editing.customer_id)}">Cliente archiviato</option>` : '';
  const currentState = stateName(editing?.status) || 'Richiesta';
  const stateOptions = [...new Set([...states, currentState])].map(s =>
    `<option value="${esc(s)}" ${s === currentState ? 'selected' : ''}>${esc(s)}</option>`).join('');
  const projectIds = [...new Map(rows.filter(a => a.project_id && a.project_name && a.customer_id)
    .map(a => [String(a.project_id), { name: String(a.project_name), customer: String(a.customer_id) }])).entries()];
  const projectOptions = customer => projectIds.filter(([, p]) => p.customer === String(customer)).map(([id, p]) =>
    `<option value="${esc(id)}" ${String(editing?.project_id) === id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const cards = date => {
    const list = byDay(date);
    return list.map(a => `
      <article class="studio-agenda-entry">
        <div class="studio-agenda-entry-head">
          <strong>${esc(validTime(a.time) ? a.time : 'Ora non disponibile')}</strong>
          <span class="status">${esc(stateName(a.status) || 'Stato non disponibile')}</span>
        </div>
        <b>${esc(a.client || 'Cliente')}</b>
        <p>${esc(a.service || 'Trattamento non indicato')}</p>
        ${a.duration_minutes ? `<small>${esc(a.duration_minutes)} min</small>` : '<small>Durata non indicata</small>'}
        ${a.project_name ? `<small>Progetto · ${esc(a.project_name)}</small>` : ''}
        ${a.notes ? `<p class="studio-agenda-notes">${esc(a.notes)}</p>` : ''}
        ${a.id ? `<div class="studio-agenda-entry-actions">
          <button type="button" class="secondary" data-agenda-edit="${esc(a.id)}">Modifica</button>
          ${stateName(a.status) !== 'Annullato' ? `<button type="button" class="secondary" data-agenda-cancel="${esc(a.id)}">Annulla</button>` : ''}
        </div>` : ''}
      </article>`).join('');
  };
  const calendar = mode === 'month'
    ? `<div class="studio-agenda-month">
        ${['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map(d => `<span>${d}</span>`).join('')}
        ${days.map(date => {
          const count = byDay(date).length;
          return `<button type="button" data-agenda-day="${date}" aria-label="${esc(formatDay(date, { dateStyle: 'full' }))}, ${count} appuntamenti" class="${date.slice(0, 7) === cursor.slice(0, 7) ? '' : 'outside-month'}">
            <b>${parseDay(date).getDate()}</b><small>${count || '–'}</small></button>`;
        }).join('')}
      </div>`
    : `<div class="studio-agenda-days">${days.map(date => `
        <section class="studio-agenda-day">
          <h3>${esc(formatDay(date, { weekday: 'long', day: 'numeric', month: 'short' }))}</h3>
          ${cards(date) || '<p class="muted">Nessun appuntamento</p>'}
        </section>`).join('')}</div>`;

  root.innerHTML = `
    <div class="pagehead"><div class="eyebrow">PIANIFICAZIONE</div><h1>Agenda</h1></div>
    <section class="studio-agenda">
      <div class="studio-agenda-toolbar">
        <div class="studio-agenda-modes">
          ${[['day','Giorno'],['week','Settimana'],['month','Mese']].map(([id, text]) =>
            `<button type="button" class="secondary" data-agenda-mode="${id}" aria-pressed="${mode === id}">${text}</button>`).join('')}
        </div>
        <div class="studio-agenda-period">
          <button type="button" class="secondary" data-agenda-step="-1" aria-label="Periodo precedente">‹</button>
          <strong>${esc(label)}</strong>
          <button type="button" class="secondary" data-agenda-step="1" aria-label="Periodo successivo">›</button>
          <button type="button" class="secondary" data-agenda-today>Oggi</button>
        </div>
      </div>
      <p id="agendaFeedback" role="status" aria-live="polite"></p>
      ${calendar}
      <details class="panel studio-agenda-editor" id="agendaEditor" open>
        <summary>${editing ? 'Modifica appuntamento' : 'Nuovo appuntamento'}</summary>
        <form id="agendaForm">
          <label>Cliente<select name="client" required><option value="">Seleziona cliente</option>${archivedOption}${options}</select></label>
          <div class="formgrid">
            <label>Data<input name="date" type="date" required value="${esc(editing?.date || cursor)}"></label>
            <label>Ora iniziale<input name="time" type="time" required value="${esc(editing?.time || '')}"></label>
            <label>Durata in minuti<input name="duration" type="number" min="1" max="1440" step="1" required value="${esc(editing?.duration_minutes || '')}"></label>
            <label>Stato<select name="status">${stateOptions}</select></label>
          </div>
          <label>Tipologia e descrizione<input name="description" required value="${esc(editing?.service || '')}"></label>
          <label>Progetto esistente<select name="project"><option value="">Nuovo progetto o nessuno</option>${projectOptions(editing?.customer_id)}</select></label>
          <label>Nome nuovo progetto<input name="projectName" value="${esc(editing?.project_id ? '' : editing?.project_name || '')}"></label>
          <label>Note<textarea name="notes" rows="3">${esc(editing?.notes || '')}</textarea></label>
          <button class="primary" type="submit">${editing ? 'Salva modifiche' : 'Salva appuntamento'}</button>
          ${editing ? '<button type="button" class="secondary" data-agenda-reset>Chiudi modifica</button>' : ''}
          <p id="agendaFormFeedback" role="status" aria-live="polite"></p>
        </form>
      </details>
    </section>`;
  if (renderRecords) {
    const recordsRoot = document.createElement('section');
    root.append(recordsRoot);
    renderRecords(recordsRoot);
  }
  const rerender = () => renderStudioAgenda({ root, appointments, clients, studioId, supabase, esc, onChanged, renderRecords });
  const feedback = message => {
    const el = root.querySelector('#agendaFeedback');
    if (el) el.textContent = message;
  };
  const formFeedback = message => {
    const el = root.querySelector('#agendaFormFeedback');
    if (el) el.textContent = message;
  };
  root.querySelectorAll('[data-agenda-mode]').forEach(b => b.onclick = () => {
    mode = b.dataset.agendaMode; editingId = null; rerender();
  });
  root.querySelectorAll('[data-agenda-step]').forEach(b => b.onclick = () => {
    const n = Number(b.dataset.agendaStep);
    cursor = mode === 'month' ? addMonths(cursor, n) : addDays(cursor, n * (mode === 'week' ? 7 : 1));
    editingId = null; rerender();
  });
  root.querySelector('[data-agenda-today]').onclick = () => {
    cursor = romeDateTime().date; editingId = null; rerender();
  };
  root.querySelectorAll('[data-agenda-day]').forEach(b => b.onclick = () => {
    cursor = b.dataset.agendaDay; mode = 'day'; editingId = null; rerender();
  });
  root.querySelectorAll('[data-agenda-edit]').forEach(b => b.onclick = () => {
    editingId = b.dataset.agendaEdit; rerender();
    root.querySelector('#agendaEditor')?.scrollIntoView({ block: 'nearest' });
  });
  root.querySelector('[data-agenda-reset]')?.addEventListener('click', () => {
    editingId = null; rerender();
  });
  const finish = async () => {
    editingId = null;
    try { await onChanged(); }
    catch { feedback('Salvato. Impossibile ricaricare l’agenda. Aggiorna la pagina.'); }
  };
  const form = root.querySelector('#agendaForm');
  form.elements.client.onchange = () => {
    form.elements.project.innerHTML = '<option value="">Nuovo progetto o nessuno</option>' + projectOptions(form.elements.client.value);
    form.elements.project.value = '';
  };
  root.querySelectorAll('[data-agenda-cancel]').forEach(b => b.onclick = async () => {
    if (!confirm('Vuoi annullare questo appuntamento?')) return;
    b.disabled = true;
    try {
      const { error } = await supabase.from('appointments').update({ status: 'Annullato' })
        .eq('id', b.dataset.agendaCancel).eq('studio_id', studioId);
      if (error) { feedback('Annullamento non riuscito: ' + error.message); b.disabled = false; return; }
      await finish();
    } catch { feedback('Esito non confermato. Ricarica l’agenda prima di riprovare.'); b.disabled = false; }
  });
  root.querySelector('#agendaForm').onsubmit = async e => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form), button = form.querySelector('[type="submit"]');
    const date = String(f.get('date')), time = String(f.get('time'));
    const duration = Number(f.get('duration')), status = String(f.get('status'));
    const customer = String(f.get('client') || '');
    if (!parseDay(date) || !validTime(time) || !Number.isInteger(duration) || duration < 1 || duration > 1440 ||
      !customer || !states.includes(status) && status !== currentState) {
      formFeedback('Controlla cliente, data, ora, durata e stato.'); return;
    }
    const appointmentDate = romeInstant(date, time);
    if (!appointmentDate) {
      formFeedback('Ora non univoca o inesistente per il cambio dell’ora a Roma. Scegli un altro orario.'); return;
    }
    if (status === 'Confermato' && confirmedConflict(rows, date, time, duration, editingId)) {
      formFeedback('La durata si sovrappone a un appuntamento confermato.'); return;
    }
    const project = String(f.get('project') || ''), projectName = String(f.get('projectName') || '').trim();
    if (project && projectName) { formFeedback('Scegli un progetto esistente oppure inseriscine uno nuovo.'); return; }
    const existingProject = projectIds.find(([id]) => id === project);
    if (project && (!existingProject || existingProject[1].customer !== customer)) {
      formFeedback('Il progetto selezionato non appartiene al cliente.'); return;
    }
    const values = {
      customer_id: customer, appointment_date: appointmentDate,
      description: String(f.get('description') || '').trim(), status,
      duration_minutes: duration, notes: String(f.get('notes') || '').trim() || null,
      project_id: existingProject ? existingProject[0] : projectName ? crypto.randomUUID() : null,
      project_name: existingProject ? existingProject[1].name : projectName || null
    };
    if (!values.description) { formFeedback('Inserisci la descrizione del trattamento.'); return; }
    button.disabled = true;
    formFeedback('Salvataggio in corso…');
    try {
      const query = editingId
        ? supabase.from('appointments').update(values).eq('id', editingId).eq('studio_id', studioId)
        : supabase.from('appointments').insert({ ...values, studio_id: studioId });
      const { error } = await query;
      if (error) { formFeedback('Salvataggio non riuscito: ' + error.message); button.disabled = false; return; }
      cursor = date;
      await finish();
    } catch {
      formFeedback('Esito non confermato. Ricarica l’agenda prima di riprovare.');
      button.disabled = false;
    }
  };
}
