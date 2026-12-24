import QRCode from 'qrcode';
import { Html5Qrcode } from 'html5-qrcode';
import { supabase } from './supabase.js';
import './style.css';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));

let studioId = null;
let db = { clients: [], rewards: [], appointments: [] };
let page = 'home';
let scanner = null;

function shell(html) {
  $('#app').innerHTML = html;
}

function loginView(message = '') {
  shell(`
    <main class="pagehead">
      <div class="eyebrow">!inkMe · AREA RISERVATA</div>
      <h1>Accesso <em>Studio</em></h1>
      <p>Gestisci clienti, tessere e premi.</p>
      ${message ? `<p class="muted">${esc(message)}</p>` : ''}
      <form id="loginForm" class="panel">
        <label>Email
          <input name="email" type="email" required autocomplete="username">
        </label>
        <label>Password
          <input name="password" type="password" required autocomplete="current-password">
        </label>
        <button class="primary">Accedi</button>
      </form>
    </main>
  `);

  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const button = e.target.querySelector('button');
    button.disabled = true;
    button.textContent = 'Accesso in corso...';

    const { error } = await supabase.auth.signInWithPassword({
      email: f.get('email'),
      password: f.get('password')
    });

    if (error) {
      loginView('Accesso non riuscito: ' + error.message);
      return;
    }

    await startApp();
  };
}

async function startApp() {
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    loginView();
    return;
  }

  const { data: studio, error } = await supabase
    .from('studios')
    .select('id,name')
    .eq('owner_id', user.id)
    .maybeSingle();

  if (error || !studio) {
    loginView('Studio non trovato. Verifica la configurazione.');
    await supabase.auth.signOut();
    return;
  }

  studioId = studio.id;
  await loadData();
  render();
}

async function loadData() {
  const [clients, rewards, appointments] = await Promise.all([
    supabase.from('customers').select('*').eq('studio_id', studioId),
    supabase.from('rewards').select('*').eq('studio_id', studioId),
    supabase.from('appointments')
      .select('*, customers(name)')
      .eq('studio_id', studioId)
  ]);

  for (const result of [clients, rewards, appointments]) {
    if (result.error) throw result.error;
  }

  db.clients = clients.data.map(c => ({
    ...c,
    points: c.points_balance,
    visits: c.visits,
    lastVisit: c.last_visit
  }));

  db.rewards = rewards.data.map(r => ({
    ...r,
    cost: r.points_required
  }));

  db.appointments = appointments.data.map(a => ({
    ...a,
    client: a.customers?.name || 'Cliente',
    date: a.appointment_date?.slice(0, 10),
    time: a.appointment_date?.slice(11, 16),
    service: a.description || '',
    status: a.status
  }));
}

async function refresh() {
  try {
    await loadData();
    render();
  } catch (e) {
    alert('Errore caricamento dati: ' + e.message);
  }
}

function render() {
  shell(`
    <header>
      <div class="brand">
        <span class="mark">✳</span>
        <div><b>!inkMe</b><small>CLIENTI · PUNTI · PREMI</small></div>
      </div>
      <button class="switch" id="logout">ESCI</button>
    </header>
    <main id="view"></main>
    <nav>
      <button data-page="home">⌂<small>Home</small></button>
      <button data-page="clients">♙<small>Clienti</small></button>
      <button data-page="appointments">▦<small>Agenda</small></button>
      <button data-page="rewards">◇<small>Premi</small></button>
    </nav>
  `);

  $('#logout').onclick = async () => {
    await supabase.auth.signOut();
    studioId = null;
    loginView();
  };

  document.querySelectorAll('[data-page]').forEach(b => {
    b.onclick = () => {
      page = b.dataset.page;
      render();
    };
  });

  if (page === 'home') homeView();
  if (page === 'clients') clientsView();
  if (page === 'appointments') appointmentsView();
  if (page === 'rewards') rewardsView();
}

function clientRow(c) {
  return `
    <div class="clientrow">
      <div class="avatar">${esc(c.name.slice(0,1).toUpperCase())}</div>
      <div class="grow">
        <b>${esc(c.name)}</b>
        <small>${esc(c.id.slice(0,8))} · ${c.visits || 0} visite</small>
      </div>
      <strong>${c.points} pt</strong>
      <button class="dots" data-client="${c.id}">›</button>
    </div>
  `;
}

function homeView() {
  const v = $('#view');
  const points = db.clients.reduce((a,c) => a + c.points, 0);

  v.innerHTML = `
    <section class="hero">
      <div class="eyebrow">PANNELLO DI CONTROLLO</div>
      <h1>Il tuo studio.<br><em>I tuoi clienti.</em></h1>
      <p>Gestisci la raccolta punti, i premi e gli appuntamenti.</p>
      <div class="stats">
        <div><b>${db.clients.length}</b><small>CLIENTI</small></div>
        <div><b>${points}</b><small>PUNTI TOTALI</small></div>
        <div><b>${db.appointments.length}</b><small>APPUNTAMENTI</small></div>
      </div>
    </section>
    <div class="actions">
      <button class="tile" id="addClient">＋<b>Nuovo cliente</b></button>
      <button class="tile" id="addAppt">＋<b>Appuntamento</b></button>
      <button class="tile" id="openRewards">◇<b>Gestisci premi</b></button>
    </div>
    <div class="sectionhead"><h2>Ultimi clienti</h2></div>
    ${db.clients.slice(-4).reverse().map(clientRow).join('')}
    <div id="modal"></div>
  `;

  $('#addClient').onclick = clientForm;
  $('#addAppt').onclick = () => { page='appointments'; render(); };
  $('#openRewards').onclick = () => { page='rewards'; render(); };
  bindClientRows();
}

function clientsView() {
  $('#view').innerHTML = `
    <div class="pagehead">
      <div class="eyebrow">ARCHIVIO</div>
      <h1>I clienti</h1>
      <p>Le tessere digitali del tuo studio.</p>
    </div>
    <button class="primary" id="newClient">＋ Aggiungi cliente</button>
    <input class="search" id="search" placeholder="Cerca cliente...">
    <div id="clientList">${db.clients.map(clientRow).join('')}</div>
    <div id="modal"></div>
  `;

  $('#newClient').onclick = clientForm;
  $('#search').oninput = e => {
    document.querySelectorAll('.clientrow').forEach(r => {
      r.hidden = !r.textContent.toLowerCase().includes(e.target.value.toLowerCase());
    });
  };
  bindClientRows();
}

function bindClientRows() {
  document.querySelectorAll('[data-client]').forEach(b => {
    b.onclick = () => clientDetail(b.dataset.client);
  });
}

function clientForm() {
  const host = $('#modal') || $('#view');
  host.insertAdjacentHTML('beforeend', `
    <div class="modal">
      <form id="clientForm">
        <button type="button" class="close" id="close">×</button>
        <div class="eyebrow">NUOVA TESSERA</div>
        <h2>Registra cliente</h2>
        <label>Nome e cognome
          <input name="name" required placeholder="Nome cliente">
        </label>
        <label>Telefono
          <input name="phone" type="tel">
        </label>
        <label>Email
          <input name="email" type="email">
        </label>
        <button class="primary">Crea tessera</button>
      </form>
    </div>
  `);

  $('#close').onclick = () => $('.modal').remove();

  $('#clientForm').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);

    const { error } = await supabase.from('customers').insert({
      studio_id: studioId,
      name: f.get('name'),
      phone: f.get('phone'),
      email: f.get('email')
    });

    if (error) {
      alert('Errore: ' + error.message);
      return;
    }

    await refresh();
  };
}

async function clientDetail(id) {
  const c = db.clients.find(x => x.id === id);
  if (!c) return;

  const [historyResult, pointsResult] = await Promise.all([
    supabase
      .from('reward_redemptions')
      .select('created_at, rewards(name)')
      .eq('customer_id', id)
      .order('created_at', { ascending: false }),

    supabase
      .from('point_transactions')
      .select('points, description, created_at')
      .eq('customer_id', id)
      .order('created_at', { ascending: false })
  ]);

  if (historyResult.error || pointsResult.error) {
    alert(
      'Errore caricamento storico: ' +
      (historyResult.error || pointsResult.error).message
    );
    return;
  }

  const history = historyResult.data || [];
  const movements = pointsResult.data || [];

  const cardUrl = `${window.location.origin}/?card=${c.public_token}`;

  const qr = await QRCode.toDataURL(cardUrl, {
    width: 240,
    margin: 1
  });

  $('#modal')?.remove();

  $('#view').insertAdjacentHTML('beforeend', `
    <div class="modal">
      <div class="dialog">
        <button class="close" id="close">×</button>

        <div class="eyebrow">TESSERA CLIENTE</div>
        <h2>${esc(c.name)}</h2>
        <p class="muted">${esc(c.phone || '')}</p>

        <div class="qr">
          <img src="${qr}">
          <b>${c.points} pt</b>
        </div>

        <div class="formgrid">
          <button class="primary" id="plus">＋ Assegna punti</button>
          <button class="secondary" id="redeem">Riscatta premio</button>
        </div>

        <p class="muted">Visite: ${c.visits || 0}</p>

        <h3 style="margin-top:24px;">Storico premi riscattati</h3>

        ${
          history.length
            ? history.map(item => `
                <div class="reward">
                  <div class="rewardicon">◇</div>
                  <div class="grow">
                    <b>${esc(item.rewards?.name || 'Premio')}</b>
                    <small>${new Date(item.created_at).toLocaleString('it-IT')}</small>
                  </div>
                </div>
              `).join('')
            : '<p class="muted">Nessun premio riscattato.</p>'
        }

        <h3 style="margin-top:24px;">Movimenti punti</h3>

        ${
          movements.length
            ? movements.map(item => `
                <div class="reward">
                  <div class="rewardicon">◇</div>
                  <div class="grow">
                    <b>${esc(item.description || 'Movimento punti')}</b>
                    <small>${new Date(item.created_at).toLocaleString('it-IT')}</small>
                  </div>
                  <b style="color:${Number(item.points) >= 0 ? '#65b987' : '#e58a8a'}">
                    ${Number(item.points) > 0 ? '+' : ''}${item.points} pt
                  </b>
                </div>
              `).join('')
            : '<p class="muted">Nessun movimento registrato.</p>'
        }
      </div>
    </div>
  `);

  $('#close').onclick = () => $('.modal').remove();
  $('#plus').onclick = () => pointsForm(c.id);
  $('#redeem').onclick = () => redeem(c.id);
}

async function adjustPoints(id, amount, description) {
  const { error } = await supabase.rpc('inkme_adjust_points', {
    p_customer_id: id,
    p_delta: amount,
    p_description: description
  });

  if (error) throw error;
}

async function pointsForm(id) {
  const n = prompt('Quanti punti vuoi assegnare?');
  const amount = Math.floor(Number(n));

  if (!Number.isFinite(amount) || amount <= 0) return;

  try {
    await adjustPoints(id, amount, 'Punti assegnati');
    await refresh();
  } catch (e) {
    alert('Errore: ' + e.message);
  }
}

async function redeem(id) {
  const c = db.clients.find(x => x.id === id);
  if (!c) return;

  const list = db.rewards.filter(
    r => r.active && c.points >= r.cost
  );

  if (!list.length) {
    alert('Punti insufficienti per i premi disponibili.');
    return;
  }

  const choice = prompt(
    'Inserisci il numero del premio:\n' +
    list.map((r, i) =>
      `${i + 1}. ${r.name} (${r.cost} pt)`
    ).join('\n')
  );

  if (choice === null) return;

  const reward = list[Number(choice) - 1];
  if (!reward) {
    alert('Selezione non valida.');
    return;
  }

  try {
    const { error } = await supabase.rpc(
      'inkme_redeem_reward',
      {
        p_customer_id: id,
        p_reward_id: reward.id
      }
    );

    if (error) throw error;

    await refresh();
    alert('Premio riscattato correttamente.');
  } catch (e) {
    alert('Errore durante il riscatto: ' + e.message);
  }
}

function rewardsView() {
  $('#view').innerHTML = `
    <div class="pagehead">
      <div class="eyebrow">CATALOGO</div>
      <h1>Premi</h1>
      <p>Imposta i punti necessari per ogni ricompensa.</p>
    </div>

    <form class="panel" id="rewardForm">
      <h2>Nuovo premio</h2>

      <label>
        Nome premio
        <input name="name" required>
      </label>

      <label>
        Punti necessari
        <input name="cost" type="number" min="1" required>
      </label>

      <button class="primary">Aggiungi premio</button>
    </form>

    ${db.rewards.map(r => `
      <div class="reward">
        <div class="rewardicon">◇</div>
        <div class="grow">
          <b>${esc(r.name)}</b>
          <small>${r.cost} pt</small>
        </div>
        <button class="dots" data-delete="${r.id}">×</button>
      </div>
    `).join('')}
  `;

  $('#rewardForm').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);

    const { error } = await supabase.from('rewards').insert({
      studio_id: studioId,
      name: f.get('name'),
      points_required: Number(f.get('cost'))
    });

    if (error) return alert(error.message);
    await refresh();
  };

  document.querySelectorAll('[data-delete]').forEach(b => {
    b.onclick = async () => {
      if (!confirm('Eliminare questo premio?')) return;

      const { error } = await supabase.from('rewards')
        .delete().eq('id', b.dataset.delete);

      if (error) return alert(error.message);
      await refresh();
    };
  });
}
function appointmentsView() {
  $('#view').innerHTML = `
    <div class="pagehead">
      <div class="eyebrow">PIANIFICAZIONE</div>
      <h1>Agenda</h1>
    </div>
    <form class="panel" id="apptForm">
      <h2>Nuovo appuntamento</h2>
      <label>Cliente
        <select name="client">
          ${db.clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
        </select>
      </label>
      <div class="formgrid">
        <label>Data<input name="date" type="date" required></label>
        <label>Ora<input name="time" type="time" required></label>
      </div>
      <label>Servizio<input name="service" placeholder="Sessione tattoo"></label>
      <button class="primary">Salva appuntamento</button>
    </form>
    <div class="sectionhead"><h2>Appuntamenti</h2></div>
    ${db.appointments.map(a => `
      <div class="appt">
        <div class="grow">
          <b>${esc(a.client)}</b>
          <small>${esc(a.date)} · ${esc(a.time)} · ${esc(a.service)}</small>
        </div>
        <span class="status">${esc(a.status)}</span>
      </div>
    `).join('')}
  `;

  $('#apptForm').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const date = f.get('date') + 'T' + f.get('time') + ':00';

    const { error } = await supabase.from('appointments').insert({
      studio_id: studioId,
      customer_id: f.get('client') || null,
      appointment_date: date,
      description: f.get('service'),
      status: 'Confermato'
    });

    if (error) return alert(error.message);
    await refresh();
  };
}
async function publicCardView(token) {
  const [cardResult, rewardsResult] = await Promise.all([
    supabase.rpc('inkme_public_card', { token }),
    supabase.rpc('inkme_public_rewards', { token })
  ]);

  const { data, error } = cardResult;
  const rewardsError = rewardsResult.error;

  if (error || rewardsError || !data?.[0]) {
    console.error(error || rewardsError);

    shell(`
      <main class="view">
        <h2>Tessera non disponibile</h2>
        <p>Il collegamento non è valido o non è più disponibile.</p>
      </main>
    `);
    return;
  }

  const client = data[0];
  const rewards = rewardsResult.data || [];
  const points = Number(client.points || 0);

  const available = rewards.filter(r =>
    Number(r.points_required) <= points
  );

  const nextRewards = rewards
    .filter(r => Number(r.points_required) > points)
    .sort((a, b) =>
      Number(a.points_required) - Number(b.points_required)
    );

  const nextReward = nextRewards[0];
  const previousReward = [...available].sort((a, b) =>
    Number(b.points_required) - Number(a.points_required)
  )[0];

  let progress = 100;
  let progressText = 'Hai raggiunto tutti gli obiettivi!';

  if (nextReward) {
    const start = Number(previousReward?.points_required || 0);
    const target = Number(nextReward.points_required);

    progress = Math.max(0, Math.min(100,
      ((points - start) / (target - start)) * 100
    ));

    progressText = `${points} / ${target} punti`;
  }

  const lastVisit = client.last_visit
    ? new Date(client.last_visit).toLocaleDateString('it-IT')
    : 'Non ancora registrata';

  shell(`
    <main class="view" style="
      min-height:100vh;
      background:#101010;
      color:#f5f0e8;
      padding:24px 18px 40px;
    ">

      <header style="
        display:flex;
        align-items:center;
        gap:12px;
        margin-bottom:30px;
      ">
        <div style="
          width:46px;
          height:46px;
          border:1px solid #c9a46a;
          color:#c9a46a;
          display:grid;
          place-items:center;
          font-size:26px;
        ">✳</div>

        <div>
          <div style="font-size:23px;font-weight:800;letter-spacing:2px;">
            !inkMe
          </div>
          <div style="font-size:10px;letter-spacing:3px;color:#c9a46a;">
            TATTOO LOYALTY CLUB
          </div>
        </div>
      </header>

      <section style="
        background:linear-gradient(145deg,#242424,#151515);
        border:1px solid #80663e;
        border-radius:20px;
        padding:26px 22px;
        box-shadow:0 12px 35px #0008;
      ">
        <div style="
          color:#c9a46a;
          font-size:11px;
          letter-spacing:3px;
        ">MEMBERSHIP CARD</div>

        <h2 style="font-size:27px;margin:12px 0 5px;">
          ${esc(client.customer_name)}
        </h2>

        <div style="color:#aaa;font-size:12px;">
          TESSERA FEDELTÀ PERSONALE
        </div>

        <div style="
          margin-top:28px;
          padding:22px;
          border-radius:14px;
          background:#0d0d0d;
          text-align:center;
        ">
          <div style="
            color:#c9a46a;
            font-size:11px;
            letter-spacing:3px;
          ">IL TUO SALDO</div>

          <div style="
            font-size:54px;
            font-weight:800;
            margin:8px 0;
            color:#e4c28a;
          ">${points}</div>

          <div style="font-size:12px;color:#aaa;">PUNTI</div>
        </div>

        <div style="
          display:flex;
          justify-content:space-between;
          gap:12px;
          margin-top:22px;
          font-size:12px;
        ">
          <div>
            <div style="color:#999;">VISITE</div>
            <b style="font-size:19px;">${client.visits ?? 0}</b>
          </div>

          <div style="text-align:right;">
            <div style="color:#999;">ULTIMA VISITA</div>
            <b>${esc(lastVisit)}</b>
          </div>
        </div>
      </section>

      <section style="margin-top:32px;">
        <div style="
          color:#c9a46a;
          font-size:11px;
          letter-spacing:3px;
        ">IL TUO PERCORSO</div>

        <h3 style="font-size:22px;margin:8px 0;">
          Prossimo obiettivo
        </h3>

        <div style="color:#aaa;font-size:13px;margin-bottom:12px;">
          ${nextReward
            ? `${progressText} · ${esc(nextReward.reward_name)}`
            : progressText}
        </div>

        <div style="
          height:11px;
          background:#333;
          border-radius:20px;
          overflow:hidden;
        ">
          <div style="
            height:100%;
            width:${progress}%;
            background:linear-gradient(90deg,#9b7541,#e4c28a);
            border-radius:20px;
          "></div>
        </div>
      </section>

      <section style="margin-top:32px;">
        <div style="
          color:#c9a46a;
          font-size:11px;
          letter-spacing:3px;
        ">LE TUE RICOMPENSE</div>

        <h3 style="font-size:22px;margin:8px 0 16px;">
          Premi sbloccati
        </h3>

        ${
          available.length
            ? available.map(r => `
                <div style="
                  display:flex;
                  align-items:center;
                  gap:14px;
                  padding:15px;
                  margin-bottom:10px;
                  background:#242018;
                  border:1px solid #80663e;
                  border-radius:12px;
                ">
                  <div style="font-size:23px;color:#d9b477;">◇</div>
                  <div style="flex:1;">
                    <b>${esc(r.reward_name)}</b>
                    <div style="font-size:12px;color:#aaa;">
                      ${r.points_required} punti
                    </div>
                  </div>
                  <span style="color:#d9b477;">✓</span>
                </div>
              `).join('')
            : '<p style="color:#999;">Non hai ancora sbloccato premi.</p>'
        }
      </section>

      <section style="margin-top:30px;">
        <h3 style="font-size:22px;margin-bottom:16px;">
          Prossime ricompense
        </h3>

        ${
          nextRewards.length
            ? nextRewards.map(r => `
                <div style="
                  display:flex;
                  align-items:center;
                  gap:14px;
                  padding:15px;
                  margin-bottom:10px;
                  background:#1b1b1b;
                  border:1px solid #393939;
                  border-radius:12px;
                ">
                  <div style="font-size:23px;color:#c9a46a;">◇</div>
                  <div style="flex:1;">
                    <b>${esc(r.reward_name)}</b>
                    <div style="font-size:12px;color:#aaa;">
                      ${r.points_required} punti
                    </div>
                  </div>
                  <span style="font-size:12px;color:#aaa;">
                    ${Math.max(0, Number(r.points_required) - points)} pt
                  </span>
                </div>
              `).join('')
            : '<p style="color:#999;">Hai raggiunto tutti gli obiettivi!</p>'
        }
      </section>

      <footer style="
        text-align:center;
        margin-top:40px;
        color:#777;
        font-size:11px;
        letter-spacing:2px;
      ">
        !inkMe · TATTOO LOYALTY CLUB
      </footer>

    </main>
  `);
}
supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') {
    studioId = null;
    loginView();
  }
});

async function initApp() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('card');

  if (token) {
    await publicCardView(token);
    return;
  }

  await startApp();
}

initApp().catch(e => {
  console.error(e);
  loginView('Errore durante l’avvio dell’app.');
});