// Amounts are represented in cents to avoid floating-point rounding in totals.
export function parseEuroCents(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,9}([,.]\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.replace(',', '.').split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function paymentSummary(totalCents, payments) {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0 || !Array.isArray(payments)) return null;
  let paid = 0;
  for (const payment of payments) {
    if (!Number.isSafeInteger(payment.amount_cents) || payment.amount_cents <= 0) return null;
    paid += payment.amount_cents;
    if (!Number.isSafeInteger(paid) || paid > totalCents) return null;
  }
  const remaining = totalCents - paid;
  return { paid, remaining, status: remaining === 0 ? 'Saldato' : paid ? 'Parzialmente pagato' : 'Da pagare' };
}

const euro = cents => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(cents / 100);

// The caller supplies persistence callbacks. No data is stored by this component.
export function renderPaymentPanel(root, { project, payments, onSetTotal, onRecord }) {
  if (!project?.id || !project.customer_id || typeof onSetTotal !== 'function' || typeof onRecord !== 'function') {
    throw new Error('Progetto e operazioni di salvataggio necessari');
  }
  const entries = payments.filter(p => p.project_id === project.id && p.customer_id === project.customer_id);
  const summary = paymentSummary(project.total_cents, entries);
  if (!summary) throw new Error('Importi del progetto non coerenti');
  root.replaceChildren();
  const el = (tag, text) => { const node = document.createElement(tag); if (text) node.textContent = text; return node; };
  const feedback = el('p'); feedback.setAttribute('role', 'status');
  root.append(el('h3', project.name || 'Pagamenti'),
    el('p', 'Totale ' + euro(project.total_cents) + ' · Versato ' + euro(summary.paid) +
      ' · Residuo ' + euro(summary.remaining) + ' · ' + summary.status));
  const formFor = (title, fields, submit) => {
    const form = el('form');
    for (const [name, label, type, value] of fields) {
      const wrapper = el('label', label), input = el('input');
      input.name = name; input.type = type; input.required = true;
      if (value) input.value = value;
      wrapper.append(input); form.append(wrapper);
    }
    const button = el('button', title); button.type = 'submit'; button.className = 'primary';
    form.append(button);
    form.onsubmit = async event => {
      event.preventDefault();
      const f = new FormData(form);
      button.disabled = true;
      try { await submit(f); feedback.textContent = 'Operazione registrata. Ricarica lo storico.'; }
      catch (error) { feedback.textContent = error.message || 'Registrazione non riuscita.'; }
      finally { button.disabled = false; }
    };
    root.append(form);
  };
  formFor('Aggiorna totale', [['total', 'Totale concordato in euro', 'text', (project.total_cents / 100).toFixed(2)]], async f => {
    const total = parseEuroCents(f.get('total'));
    if (total === null || total < summary.paid) throw new Error('Il totale deve coprire i pagamenti già registrati.');
    await onSetTotal({ project_id: project.id, customer_id: project.customer_id, total_cents: total });
  });
  if (summary.remaining > 0) formFor('Registra pagamento', [
    ['amount', 'Importo ricevuto in euro', 'text'], ['date', 'Data', 'date'], ['method', 'Metodo', 'text']
  ], async f => {
    const amount = parseEuroCents(f.get('amount'));
    if (!amount || amount > summary.remaining) throw new Error('Importo non valido o superiore al residuo.');
    await onRecord({ project_id: project.id, customer_id: project.customer_id,
      amount_cents: amount, date: String(f.get('date')), method: String(f.get('method')).trim() });
  });
  root.append(feedback, el('h4', 'Storico pagamenti'));
  const list = el('ul');
  for (const p of entries) list.append(el('li', p.date + ' · ' + euro(p.amount_cents) + ' · ' + p.method));
  root.append(entries.length ? list : el('p', 'Nessun pagamento registrato.'));
}
