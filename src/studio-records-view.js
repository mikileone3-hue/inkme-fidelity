import { studioRecords } from './studio-records.js';
import { parseEuroCents, renderPaymentPanel } from './studio-payments.js';
import { renderConsentForm } from './studio-consent.js';

const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
};
const button = (text, action) => {
  const node = element('button', text);
  node.type = 'button'; node.className = 'secondary'; node.onclick = action;
  return node;
};
const field = (form, label, type, value = '') => {
  const wrap = element('label', label), input = element(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') input.type = type;
  input.value = value; input.required = true;
  wrap.append(input); form.append(wrap); return input;
};

// Mounted in the agenda. Nothing is fetched until the archive is opened.
export function renderStudioRecords(root, { studioId, supabase, appointments, clients }) {
  const api = studioRecords(supabase, studioId);
  root.className = 'panel studio-records';
  const details = element('details'), summary = element('summary', 'Pagamenti e consensi');
  const content = element('div'), status = element('p');
  status.setAttribute('role', 'status');
  details.append(summary, status, content); root.append(details);
  let loaded = false, loading = false, dispose = null, selected = '';
  const sessions = (appointments || []).filter(a => a?.id && a.customer_id);
  const customerById = new Map((clients || []).map(c => [String(c.id), c]));
  const reload = async () => {
    if (loading) return;
    loading = true; loaded = false;
    dispose?.(); dispose = null;
    content.replaceChildren(); status.textContent = 'Caricamento archivio…';
    try {
      const data = await api.load();
      if (!root.isConnected) return;
      loaded = true; status.textContent = '';
      draw(data);
    } catch {
      status.textContent = 'Archivio non disponibile. Verifica che il backend Studio sia stato predisposto.';
      content.append(button('Riprova', reload));
    } finally { loading = false; }
  };
  // Keep the same operation identifier after an unconfirmed response.
  const operations = new Map();
  const perform = async (key, action) => {
    if (!operations.has(key)) operations.set(key, crypto.randomUUID());
    const result = await action(operations.get(key));
    operations.delete(key);
    return result;
  };
  const save = async (key, action) => {
    await perform(key, action);
    await reload();
  };
  function draw(data) {
    content.replaceChildren();
    const selectLabel = element('label', 'Seduta'), select = element('select');
    select.append(element('option', 'Seleziona seduta'));
    select.firstChild.value = '';
    for (const a of sessions) {
      const option = element('option', [a.date, a.time, a.client || customerById.get(String(a.customer_id))?.name, a.service].filter(Boolean).join(' · '));
      option.value = a.id; select.append(option);
    }
    select.value = sessions.some(a => String(a.id) === selected) ? selected : '';
    selectLabel.append(select); content.append(selectLabel);
    const area = element('div'); content.append(area);
    const show = () => {
      dispose?.(); dispose = null; area.replaceChildren();
      selected = select.value;
      const appointment = sessions.find(a => String(a.id) === selected);
      if (!appointment) return;
      const customer = customerById.get(String(appointment.customer_id));
      if (!customer) { area.append(element('p', 'Cliente non disponibile.')); return; }
      const account = data.accounts.find(a => a.appointment_id === appointment.id);
      const entries = data.payments.filter(p => p.appointment_id === appointment.id);
      const reversed = new Set(entries.filter(p => p.reverses_id).map(p => p.reverses_id));
      const payments = entries.filter(p => !p.reverses_id && !reversed.has(p.id));
      const panel = element('section'); area.append(panel);
      if (!account) {
        const form = element('form'), total = field(form, 'Totale concordato in euro', 'text');
        const submit = element('button', 'Registra totale'); submit.className = 'primary';
        const feedback = element('p'); feedback.setAttribute('role', 'status');
        form.append(submit, feedback); panel.append(form);
        form.onsubmit = async e => {
          e.preventDefault();
          const cents = parseEuroCents(total.value);
          if (cents === null) { feedback.textContent = 'Importo non valido.'; return; }
          submit.disabled = true;
          try { await save('total:' + appointment.id + ':' + cents, id => api.setTotal(appointment.id, cents, id)); }
          catch { feedback.textContent = 'Esito non confermato. Ricarica lo storico prima di riprovare.'; }
          finally { submit.disabled = false; }
        };
      } else {
        const mapped = payments.map(p => ({ ...p, date: p.payment_date, project_id: appointment.id }));
        try {
          renderPaymentPanel(panel, {
            project: { id: appointment.id, customer_id: customer.id, name: 'Pagamenti seduta', total_cents: account.total_cents },
            payments: mapped,
            onSetTotal: ({ total_cents }) => save('total:' + appointment.id + ':' + total_cents, id => api.setTotal(appointment.id, total_cents, id)),
            onRecord: payment => save('payment:' + appointment.id + ':' + JSON.stringify(payment), id => api.recordPayment(appointment.id, payment, id))
          });
        } catch { panel.append(element('p', 'Importi non coerenti. Verifica lo storico.')); }
        for (const entry of entries) {
          const line = element('p', [entry.payment_date, entry.amount_cents + ' cent', entry.method,
            entry.reverses_id ? 'Rettifica' : reversed.has(entry.id) ? 'Rettificato' : 'Registrato'].filter(Boolean).join(' · '));
          if (!entry.reverses_id && !reversed.has(entry.id)) {
            line.append(button('Rettifica', async () => {
              const reason = prompt('Motivo della rettifica');
              if (!reason?.trim()) return;
              try { await save('reverse:' + entry.id, id => api.reversePayment(entry.id, reason.trim(), id)); }
              catch { status.textContent = 'Esito non confermato. Ricarica prima di riprovare.'; }
            }));
          }
          panel.append(line);
        }
      }
      const consent = element('section'); area.append(consent);
      consent.append(element('h3', 'Consensi della seduta'));
      const docs = data.consents.filter(c => c.appointment_id === appointment.id);
      for (const doc of docs) {
        const item = element('details');
        item.append(element('summary', 'Versione ' + (doc.template_version ?? '—') + ' · ' + (doc.signed_at || '')));
        item.append(element('p', doc.declaration || ''));
        item.append(element('p', [doc.name, doc.surname, doc.treatment].filter(Boolean).join(' · ')));
        for (const question of doc.question_snapshot || []) {
          const answer = doc.answers?.[question.id];
          item.append(element('p', question.label + ' · ' + (typeof answer === 'boolean' ? (answer ? 'Sì' : 'No') : String(answer ?? ''))));
        }
        if (doc.signature_png?.startsWith('data:image/png;base64,')) {
          const image = element('img'); image.src = doc.signature_png; image.alt = 'Firma grafica';
          image.className = 'studio-records-signature'; item.append(image);
        }
        item.append(button('Nuova versione', () => openForm(doc.id)));
        consent.append(item);
      }
      if (!docs.length) consent.append(element('p', 'Nessun consenso registrato.'));
      const formRoot = element('div'); consent.append(formRoot);
      const openForm = supersedesId => {
        dispose?.(); dispose = null; formRoot.replaceChildren();
        const template = data.templates.filter(t => t.active).sort((a, b) => Number(a.version) - Number(b.version)).at(-1);
        if (!template) { formRoot.append(element('p', 'Prepara prima un modello da validare professionalmente.')); return; }
        dispose = renderConsentForm(formRoot, {
          customer, appointment, template, supersedesId,
          onSign: async document => {
            await perform('sign:' + appointment.id + ':' + (supersedesId || template.id), id => api.sign(document, id));
            await reload();
          }
        });
      };
      consent.append(button('Compila consenso', () => openForm(null)));
    };
    select.onchange = show; show();
    const templateForm = element('details');
    templateForm.append(element('summary', 'Prepara modello di consenso'));
    const form = element('form'), title = field(form, 'Titolo del modello', 'text');
    const declaration = field(form, 'Testo da sottoporre a revisione professionale', 'textarea');
    const questions = field(form, 'Domande facoltative, una per riga', 'textarea');
    questions.required = false;
    const reviewedLabel = element('label'), reviewed = element('input');
    reviewed.type = 'checkbox';
    reviewedLabel.append(reviewed, document.createTextNode(' Attiva solo se il modello è stato revisionato professionalmente'));
    form.append(reviewedLabel);
    const submit = element('button', 'Salva nuova versione modello'); submit.className = 'primary';
    const feedback = element('p'); feedback.setAttribute('role', 'status');
    form.append(submit, feedback); templateForm.append(form); content.append(templateForm);
    form.onsubmit = async e => {
      e.preventDefault(); submit.disabled = true;
    const template = { title: title.value.trim(), declaration: declaration.value.trim(), active: reviewed.checked,
        questions: questions.value.split('\n').map(s => s.trim()).filter(Boolean)
          .map(label => ({ id: crypto.randomUUID(), label, type: 'text', required: false })) };
      try { await save('template:' + JSON.stringify([template.title, template.declaration, questions.value, template.active]), id => api.saveTemplate(template, id)); }
      catch { feedback.textContent = 'Esito non confermato. Ricarica prima di riprovare.'; }
      finally { submit.disabled = false; }
    };
  }
  details.ontoggle = () => { if (details.open && !loaded) reload(); };
}
