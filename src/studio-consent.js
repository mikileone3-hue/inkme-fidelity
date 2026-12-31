// Pointer strokes are kept in memory until the caller explicitly saves a version.
export function attachSignaturePad(canvas) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas non disponibile');
  const strokes = [];
  let active = null;
  const draw = () => {
    const w = canvas.width, h = canvas.height;
    context.clearRect(0, 0, w, h);
    context.strokeStyle = '#222';
    context.fillStyle = '#222';
    context.lineWidth = Math.max(2, w / 350);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const stroke of strokes) {
      if (!stroke.length) continue;
      context.beginPath();
      context.moveTo(stroke[0][0] * w, stroke[0][1] * h);
      if (stroke.length === 1) {
        context.arc(stroke[0][0] * w, stroke[0][1] * h, context.lineWidth / 2, 0, Math.PI * 2);
        context.fill();
      } else {
        for (const [x, y] of stroke.slice(1)) context.lineTo(x * w, y * h);
        context.stroke();
      }
    }
  };
  const resize = () => {
    const rect = canvas.getBoundingClientRect(), ratio = globalThis.devicePixelRatio || 1;
    if (!rect.width || !rect.height) return;
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.height * ratio);
    draw();
  };
  const point = event => {
    const r = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)),
      Math.max(0, Math.min(1, (event.clientY - r.top) / r.height))];
  };
  const down = event => {
    if (active !== null) return;
    event.preventDefault();
    active = event.pointerId;
    canvas.setPointerCapture(active);
    strokes.push([point(event)]);
    draw();
  };
  const move = event => {
    if (event.pointerId !== active) return;
    event.preventDefault();
    strokes[strokes.length - 1].push(point(event));
    draw();
  };
  const up = event => { if (event.pointerId === active) active = null; };
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('lostpointercapture', up);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  observer?.observe(canvas);
  resize();
  return {
    hasSignature: () => strokes.length > 0,
    clear: () => { strokes.length = 0; active = null; draw(); },
    image: () => strokes.length ? canvas.toDataURL('image/png') : null,
    dispose: () => {
      observer?.disconnect();
      for (const [name, fn] of [['pointerdown', down], ['pointermove', move], ['pointerup', up],
        ['pointercancel', up], ['lostpointercapture', up]]) canvas.removeEventListener(name, fn);
      strokes.length = 0;
      draw();
    }
  };
}

// A professionally approved template and a persistence callback are required.
export function renderConsentForm(root, { customer, appointment, template, onSign, supersedesId = null }) {
  if (!customer?.id || !appointment?.id || !template?.id || !template.declaration || typeof onSign !== 'function') {
    throw new Error('Cliente, seduta, modello approvato e salvataggio sono necessari.');
  }
  const el = (tag, text) => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };
  const form = el('form');
  const field = (label, type, value = '', required = true) => {
    const wrap = el('label', label), input = el('input');
    input.type = type; input.value = value; input.required = required;
    wrap.append(input); form.append(wrap); return input;
  };
  const customerNameParts = String(customer.name || '').trim().split(/\\s+/).filter(Boolean);
  const suggestedFirstName = customer.first_name || customerNameParts.shift() || '';
  const suggestedSurname = customer.last_name || customerNameParts.join(' ');
  const name = field('Nome', 'text', suggestedFirstName);
  const surname = field('Cognome', 'text', suggestedSurname);
  const treatment = field('Trattamento e tatuaggio', 'text', appointment.description || '');
  const answers = [];
  for (const question of template.questions || []) {
    if (!question.id || !question.label || !['text', 'checkbox'].includes(question.type)) continue;
    answers.push([question.id, field(question.label, question.type, '', !!question.required)]);
  }
  const declaration = field(template.declaration, 'checkbox');
  const canvas = el('canvas');
  canvas.setAttribute('aria-label', 'Firma grafica');
  canvas.style.cssText = 'display:block;width:100%;height:160px;background:white;border-radius:10px';
  const clear = el('button', 'Cancella firma'); clear.type = 'button'; clear.className = 'secondary';
  const submit = el('button', 'Sottoscrivi'); submit.type = 'submit'; submit.className = 'primary';
  const feedback = el('p'); feedback.setAttribute('role', 'status');
  form.append(canvas, clear, submit, feedback);
  root.replaceChildren(form);
  const pad = attachSignaturePad(canvas);
  clear.onclick = () => pad.clear();
  form.onsubmit = async event => {
    event.preventDefault();
    if (!declaration.checked || !pad.hasSignature()) { feedback.textContent = 'Completa la dichiarazione e la firma.'; return; }
    submit.disabled = true;
    try {
      await onSign({
        customer_id: customer.id, appointment_id: appointment.id, template_id: template.id,
        template_version: template.version,
        question_snapshot: (template.questions || []).filter(q => q.id && q.label && ['text', 'checkbox'].includes(q.type))
          .map(({ id, label, type, required }) => ({ id, label, type, required: !!required })),
        supersedes_id: supersedesId, name: name.value.trim(), surname: surname.value.trim(),
        treatment: treatment.value.trim(), declaration: template.declaration,
        answers: Object.fromEntries(answers.map(([id, input]) => [id, input.type === 'checkbox' ? input.checked : input.value])),
        signed_at: new Date().toISOString(), signature_png: pad.image()
      });
      pad.dispose();
      root.replaceChildren(el('p', 'Sottoscrizione registrata.'));
    } catch (error) {
      feedback.textContent = error.message || 'Registrazione non riuscita.';
      submit.disabled = false;
    }
  };
  return () => pad.dispose();
}
