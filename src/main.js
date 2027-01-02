import { renderStudioAgenda } from './studio-agenda-view.js';
import { romeDateTime } from './studio-agenda.js';
import { renderStudioRecords } from './studio-records-view.js';
﻿import QRCode from 'qrcode';
import { Html5Qrcode } from 'html5-qrcode';
import { supabase } from './supabase.js';
import { Capacitor } from '@capacitor/core';
import { LiveUpdate } from '@capawesome/capacitor-live-update';
import { PushNotifications } from '@capacitor/push-notifications';
import './style.css';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));

let studioId = null;
let db = { clients: [], archivedClients: [], rewards: [], appointments: [] };
let page = 'home';
let scanner = null;
let studioPushListenersReady = false;
let studioPushUserId = null;
let studioPushState = 'unknown';

const INKME_OTA_BASE_URL = 'https://raw.githubusercontent.com/mikileone3-hue/inkme-fidelity/ota';
const INKME_PUBLIC_CLIENT_URL = 'https://inkme-fidelity-gpmy.netlify.app/client.html';

function initializeInkMeLiveUpdates(app) {
  if (!Capacitor.isNativePlatform()) return;
  void (async () => {
    try {
      await LiveUpdate.ready();
    } catch (error) {
      console.warn('Live Update non disponibile in questa versione nativa:', error);
      return;
    }
    try {
      const response = await fetch(`${INKME_OTA_BASE_URL}/${app}/latest.json?ts=${Date.now()}`, {
        cache: 'no-store'
      });
      if (!response.ok) return;
      const release = await response.json();
      if (!release?.bundleId || !release?.url || !release?.checksum || !release?.signature) return;
      const [{ bundleId: currentBundleId }, { bundleId: nextBundleId }, { bundleIds }] = await Promise.all([
        LiveUpdate.getCurrentBundle(),
        LiveUpdate.getNextBundle(),
        LiveUpdate.getDownloadedBundles()
      ]);
      if (release.bundleId === currentBundleId || release.bundleId === nextBundleId) return;
      if (!bundleIds.includes(release.bundleId)) {
        await LiveUpdate.downloadBundle({
          bundleId: release.bundleId,
          url: release.url,
          checksum: release.checksum,
          signature: release.signature
        });
      }
      await LiveUpdate.setNextBundle({ bundleId: release.bundleId });
      console.info('Aggiornamento InkMe scaricato. Sarà applicato al prossimo avvio.');
    } catch (error) {
      console.warn('Controllo aggiornamenti InkMe non riuscito:', error);
    }
  })();
}


function shell(html) {
  $('#app').innerHTML = html;
}

function setStudioPushStatus(message) {
  const target = $('#studioPushPermissionStatus');
  if (target) target.textContent = message;
}

async function registerStudioPushNotifications(userId) {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android' || !userId) {
    studioPushState = 'unavailable';
    return false;
  }
  if (import.meta.env.VITE_STUDIO_FCM_ENABLED !== 'true') {
    studioPushState = 'unavailable';
    setStudioPushStatus('Notifiche non attivabili: configurazione Firebase Android mancante per InkMe Studio.');
    return false;
  }
  studioPushUserId = userId;
  setStudioPushStatus('Verifica autorizzazione notifiche...');
  try {
    let permission = await PushNotifications.checkPermissions();
    if (permission.receive !== 'granted') permission = await PushNotifications.requestPermissions();
    if (permission.receive !== 'granted') {
      studioPushState = permission.receive || 'denied';
      setStudioPushStatus('Permesso non concesso. Abilita le notifiche da Impostazioni Android → App → InkMe Studio → Notifiche.');
      return false;
    }
    if (!studioPushListenersReady) {
      await PushNotifications.createChannel({
        id: 'inkme_studio',
        name: 'InkMe Studio',
        description: 'Notifiche operative di InkMe Studio',
        importance: 5,
        visibility: 1
      });
      await PushNotifications.addListener('registration', async token => {
        const currentUserId = studioPushUserId;
        if (!currentUserId || !token?.value) return;
        const { error } = await supabase.from('device_tokens').upsert({
          user_id: currentUserId,
          token: token.value,
          platform: 'android',
          updated_at: new Date().toISOString()
        }, { onConflict: 'user_id,token' });
        if (error) {
          console.error('Salvataggio token push Studio non riuscito:', error);
          setStudioPushStatus('Permesso attivo, ma registrazione del dispositivo non riuscita.');
          return;
        }
        studioPushState = 'registered';
        setStudioPushStatus('Notifiche autorizzate e dispositivo registrato.');
      });
      await PushNotifications.addListener('registrationError', error => {
        console.error('Registrazione push Studio non riuscita:', error);
        studioPushState = 'error';
        setStudioPushStatus('Registrazione push non riuscita. Verifica Firebase.');
      });
      await PushNotifications.addListener('pushNotificationReceived', notification => {
        console.info('Notifica ricevuta da InkMe Studio:', notification);
      });
      studioPushListenersReady = true;
    }
    await PushNotifications.register();
    studioPushState = 'granted';
    setStudioPushStatus('Autorizzazione concessa. Registrazione del dispositivo in corso...');
    return true;
  } catch (error) {
    console.error('Inizializzazione notifiche Studio non riuscita:', error);
    studioPushState = 'error';
    setStudioPushStatus('Notifiche non configurate: verifica Firebase e google-services.json.');
    return false;
  }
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
        <button class="secondary" id="forgotStudioPassword" type="button" style="width:100%;margin-top:10px;">Password dimenticata?</button>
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
  $('#forgotStudioPassword').onclick = async () => {
    const email = $('#loginForm').elements.email.value.trim();
    if (!email) { alert('Inserisci prima la tua email.'); return; }
    const button = $('#forgotStudioPassword');
    button.disabled = true; button.textContent = 'Invio email...';
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: 'https://inkme-fidelity-gpmy.netlify.app/client.html?studioRecovery=1'
    });
    if (error) alert('Invio non riuscito: ' + error.message);
    else alert('Se l’indirizzo è registrato, riceverai un link per impostare una nuova password.');
    button.disabled = false; button.textContent = 'Password dimenticata?';
  };
}

function studioPasswordRecoveryView() {
  shell(`
    <main class="pagehead">
      <div class="eyebrow">!inkMe · SICUREZZA ACCOUNT</div>
      <h1>Nuova password</h1>
      <p>Imposta una nuova password per InkMe Studio.</p>
      <form id="studioRecoveryForm" class="panel">
        <label>Nuova password
          <input name="password" type="password" minlength="8" autocomplete="new-password" required>
        </label>
        <label>Conferma password
          <input name="confirm" type="password" minlength="8" autocomplete="new-password" required>
        </label>
        <button class="primary">Aggiorna password</button>
      </form>
      <p id="studioRecoveryStatus" class="muted"></p>
    </main>`);
  $('#studioRecoveryForm').onsubmit = async e => {
    e.preventDefault();
    const form = e.target, values = new FormData(form);
    const password = values.get('password'), confirmPassword = values.get('confirm');
    const status = $('#studioRecoveryStatus'), button = form.querySelector('button');
    if (password !== confirmPassword) { status.textContent = 'Le password non coincidono.'; return; }
    button.disabled = true; button.textContent = 'Aggiornamento...';
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      status.textContent = 'Aggiornamento non riuscito: ' + error.message;
      button.disabled = false; button.textContent = 'Aggiorna password';
      return;
    }
    status.textContent = 'Password aggiornata. Accedi con la nuova password.';
    setTimeout(() => { void supabase.auth.signOut(); loginView(); }, 1200);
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
  void registerStudioPushNotifications(user.id);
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

 db.clients = clients.data.filter(c => !c.is_archived).map(c => ({
    ...c,
    points: c.points_balance,
    visits: c.visits,
    lastVisit: c.last_visit
  }));

  db.archivedClients = clients.data.filter(c => c.is_archived).map(c => ({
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
    date: a.appointment_date ? romeDateTime(a.appointment_date)?.date : null,
    time: a.appointment_date ? romeDateTime(a.appointment_date)?.time : null,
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
    <div class="studio-admin">
    <svg class="studio-sprite" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <symbol id="studio-i-mark" viewBox="0 0 24 24">
        <path d="M5 19l5-8 3 2-5 8M9 10l5-7 6 4-5 7zM14 5l4 3M5 19l-1 3 3-2"/>
      </symbol>
      <symbol id="studio-i-home" viewBox="0 0 24 24">
        <path d="M3 11l9-8 9 8M6 9v11h12V9M10 20v-7h4v7"/>
      </symbol>
      <symbol id="studio-i-clients" viewBox="0 0 24 24">
        <circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0112 0v2M16 5a3 3 0 010 6M17 14a5 5 0 014 5v1"/>
      </symbol>
      <symbol id="studio-i-calendar" viewBox="0 0 24 24">
        <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18M8 14h3M14 14h3M8 17h3"/>
      </symbol>
      <symbol id="studio-i-rewards" viewBox="0 0 24 24">
        <path d="M7 4h10v5a5 5 0 01-10 0zM7 6H3v2a4 4 0 004 4M17 6h4v2a4 4 0 01-4 4M12 14v5M8 20h8"/>
      </symbol>
      <symbol id="studio-i-bell" viewBox="0 0 24 24">
        <path d="M5 17h14l-2-3V9a5 5 0 00-10 0v5zM10 20a2 2 0 004 0M12 2v2"/>
      </symbol>
      <symbol id="studio-i-user-plus" viewBox="0 0 24 24">
        <circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0112 0v2M18 7v7M14.5 10.5h7"/>
      </symbol>
      <symbol id="studio-i-calendar-plus" viewBox="0 0 24 24">
        <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18M12 13v5M9.5 15.5h5"/>
      </symbol>
    </svg>
    <header class="studio-header">
      <div class="brand">
        <span class="studio-brand-mark" aria-hidden="true"><svg class="studio-icon"><use href="#studio-i-mark"></use></svg></span>
        <div><b>InkMe <span>Studio</span></b><small>AREA TITOLARE</small></div>
      </div>
      <button class="switch" id="logout">Esci</button>
    </header>
    <main id="view"></main>
    <nav aria-label="Navigazione Studio">
      ${[
        ['home', 'Home', 'home'],
        ['clients', 'Clienti', 'clients'],
        ['appointments', 'Agenda', 'calendar'],
        ['rewards', 'Premi', 'rewards'],
        ['notifications', 'Notifiche', 'bell']
      ].map(([id, label, icon]) => `
        <button data-page="${id}" ${page === id ? 'aria-current="page"' : ''}>
          <svg class="studio-icon" aria-hidden="true"><use href="#studio-i-${icon}"></use></svg>
          <span>${label}</span>
        </button>
      `).join('')}
    </nav>
    </div>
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
  if (page === 'notifications') notificationsView();
}

function clientRow(c, archived = false) {
  const name = String(c.name ?? '');
  const id = String(c.id ?? '');
  const points = Number(c.points);
  const visits = Number(c.visits);
  return `
    <div class="clientrow">
      <div class="avatar">${esc(name.slice(0,1).toUpperCase())}</div>
      <div class="grow client-identity">
        <b class="client-name">${esc(name)}</b>
        <small class="client-contact">${esc(c.phone ?? '')}</small>
        <small class="client-meta">${esc(id.slice(0,8))} · ${Number.isFinite(visits) ? visits : 0} visite</small>
      </div>
      <div class="client-trailing">
        <strong class="client-points">${Number.isFinite(points) ? points : 0} pt</strong>
        ${archived
          ? `<button class="secondary" data-restore="${esc(id)}">Ripristina</button>`
          : `<button class="dots" data-client="${esc(id)}" aria-label="Apri scheda cliente">›</button>`}
      </div>
    </div>
  `;
}

function homeView() {
  const v = $('#view');
  const clients = Array.isArray(db.clients) ? db.clients.filter(c => c != null) : [];
  const appointments = Array.isArray(db.appointments) ? db.appointments : [];
  const points = clients.reduce((sum, c) => {
    const value = Number(c.points);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);

  v.innerHTML = `
    <section class="hero dashboard-hero">
      <div class="eyebrow">PANNELLO DI CONTROLLO</div>
      <h1>Il tuo studio.<br><em>I tuoi clienti.</em></h1>
      <p>Gestisci la raccolta punti, i premi e gli appuntamenti.</p>
      <div class="stats dashboard-stats">
        <div><small>CLIENTI</small><b>${clients.length}</b></div>
        <div><small>PUNTI TOTALI</small><b>${points}</b></div>
        <div><small>APPUNTAMENTI</small><b>${appointments.length}</b></div>
      </div>
    </section>
    <section class="dashboard-actions">
      <div class="sectionhead"><h2>Azioni rapide</h2></div>
      <div class="actions">
        <button class="tile" id="addClient">
          <span class="action-icon"><svg class="studio-icon" aria-hidden="true"><use href="#studio-i-user-plus"></use></svg></span>
          <b>Nuovo cliente</b>
        </button>
        <button class="tile" id="addAppt">
          <span class="action-icon"><svg class="studio-icon" aria-hidden="true"><use href="#studio-i-calendar-plus"></use></svg></span>
          <b>Appuntamento</b>
        </button>
        <button class="tile" id="openRewards">
          <span class="action-icon"><svg class="studio-icon" aria-hidden="true"><use href="#studio-i-rewards"></use></svg></span>
          <b>Gestisci premi</b>
        </button>
      </div>
    </section>
    <section class="dashboard-recent">
      <div class="sectionhead"><h2>Ultimi clienti</h2></div>
      <div class="dashboard-client-list">${clients.slice(-4).reverse().map(c => clientRow(c)).join('')}</div>
    </section>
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
      <div class="eyebrow">GESTIONE CLIENTI</div>
      <h1>I clienti</h1>
      <p>Gestisci le tessere digitali del tuo studio.</p>
    </div>

    <div class="formgrid">
      <button class="primary" id="activeClients">Clienti attivi</button>
      <button class="secondary" id="archivedClients">Archiviati</button>
    </div>

    <button class="primary" id="newClient">＋ Aggiungi cliente</button>
    <section class="panel" id="registrationPanel" style="margin:18px 0;">
      <div class="eyebrow">NUOVE ISCRIZIONI</div>
      <h2>QR di registrazione</h2>
      <p class="muted">Il cliente invia nome e telefono. L'account viene creato solo dopo la tua approvazione.</p>
      <div id="registrationQr" class="muted">Caricamento QR...</div>
      <div id="registrationRequests" style="margin-top:16px;">Caricamento richieste...</div>
    </section>
    <input class="search" id="search" placeholder="Cerca cliente...">
    <div id="clientList">${db.clients.map(c => clientRow(c)).join('') || '<p class="studio-empty">Nessun cliente attivo.</p>'}</div>
    <div id="modal"></div>
  `;

  $('#newClient').onclick = clientForm;
  $('#activeClients').onclick = () => showClients(false);
  $('#archivedClients').onclick = () => showClients(true);

  $('#search').oninput = e => {
    document.querySelectorAll('.clientrow').forEach(r => {
      r.hidden = !r.textContent.toLowerCase().includes(e.target.value.toLowerCase());
    });
  };

  bindClientRows();
  loadRegistrationPanel();
}

async function loadRegistrationPanel() {
  const qrHost = $('#registrationQr');
  const requestsHost = $('#registrationRequests');
  if (!qrHost || !requestsHost) return;
  try {
    const { data: studio, error: studioError } = await supabase
      .from('studios').select('registration_token').eq('id', studioId).maybeSingle();
    if (studioError) throw studioError;
    if (!studio?.registration_token) throw new Error('QR non disponibile. Applica la migrazione di registrazione.');
    const joinUrl = `https://inkme-fidelity-gpmy.netlify.app/client.html?join=${encodeURIComponent(studio.registration_token)}`;
    const qr = await QRCode.toDataURL(joinUrl, { width: 220, margin: 1 });
    qrHost.innerHTML = `
      <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">
        <img src="${qr}" alt="QR registrazione InkMe" style="width:160px;height:160px;background:#fff;padding:8px;border-radius:10px;">
        <div style="flex:1;min-width:180px;">
          <p class="muted">QR permanente del tuo studio. Puoi stamparlo e lasciarlo in reception.</p>
          <button class="secondary" id="copyRegistrationLink" type="button">COPIA LINK</button>
        </div>
      </div>`;
    $('#copyRegistrationLink').onclick = async () => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(joinUrl);
        } else {
          const field = document.createElement('textarea');
          field.value = joinUrl;
          field.setAttribute('readonly', '');
          field.style.position = 'fixed';
          field.style.opacity = '0';
          document.body.appendChild(field);
          field.select();
          const copied = document.execCommand('copy');
          field.remove();
          if (!copied) throw new Error('Copia automatica non disponibile');
        }
        alert('Link copiato.');
      } catch {
        qrHost.insertAdjacentHTML('beforeend', `<input aria-label="Link registrazione" readonly value="${esc(joinUrl)}" style="width:100%;margin-top:12px;">`);
      }
    };

    const { data, error } = await supabase.functions.invoke('inkme-client-registration', {
      body: { action: 'list', studio_id: studioId }
    });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Richieste non disponibili.');
    const requests = data.requests || [];
    requestsHost.innerHTML = requests.length ? requests.map(request => `
      <article class="reward" style="margin-top:10px;">
        <b>${esc(request.full_name)}</b>
        <div class="muted">${esc(request.phone)} · ${new Date(request.created_at).toLocaleString('it-IT')}</div>
        <div class="muted">Stato: ${request.status === 'pending' ? 'In attesa' : request.status === 'approved' ? (request.claimed_at ? 'Account attivato' : 'Approvata · in attesa del cliente') : 'Rifiutata'}</div>
        <div class="formgrid" style="margin-top:8px;">
          ${request.status === 'pending' ? `
            <button class="primary" data-registration-approve="${esc(request.id)}">APPROVA</button>
            <button class="secondary" data-registration-reject="${esc(request.id)}">RIFIUTA</button>
          ` : ''}
          ${request.status === 'approved' && request.customer_id && !request.claimed_at && !request.has_claim_token ? `
            <button class="secondary" data-registration-code="${esc(request.customer_id)}">CODICE PER VECCHIA RICHIESTA</button>
          ` : ''}

        </div>
        <p class="muted" data-registration-result="${esc(request.id)}"></p>
      </article>`).join('') : '<p class="muted">Nessuna richiesta ricevuta.</p>';

    requestsHost.querySelectorAll('[data-registration-approve]').forEach(button => {
      button.onclick = async () => {
        button.disabled = true;
        const { data: result, error: invokeError } = await supabase.functions.invoke('inkme-client-registration', {
          body: { action: 'approve', request_id: button.dataset.registrationApprove }
        });
        if (invokeError || !result?.success) {
          alert(invokeError?.message || result?.error || 'Approvazione non riuscita.');
          button.disabled = false;
          return;
        }
        await loadData();
        const clientList = $('#clientList');
        if (clientList) clientList.innerHTML = db.clients.map(client => clientRow(client)).join('') || '<p class="studio-empty">Nessun cliente attivo.</p>';
        bindClientRows();
        await loadRegistrationPanel();
      };
    });
    requestsHost.querySelectorAll('[data-registration-code]').forEach(button => {
      button.onclick = async () => {
        button.disabled = true;
        const { data: result, error: invokeError } = await supabase.functions.invoke('inkme-client-auth', {
          body: { action: 'generate_activation', customer_id: button.dataset.registrationCode }
        });
        if (invokeError || !result?.success) {
          alert(invokeError?.message || result?.error || 'Generazione codice non riuscita.');
          button.disabled = false;
          return;
        }
        const target = button.closest('article')?.querySelector('[data-registration-result]');
        if (target) target.textContent = `Codice per vecchia richiesta: ${result.code} · Scade: ${new Date(result.expires_at).toLocaleTimeString('it-IT')}.`;
        button.disabled = false;
      };
    });

    requestsHost.querySelectorAll('[data-registration-reject]').forEach(button => {
      button.onclick = async () => {
        if (!confirm('Rifiutare questa richiesta?')) return;
        button.disabled = true;
        const { data: result, error: invokeError } = await supabase.functions.invoke('inkme-client-registration', {
          body: { action: 'reject', request_id: button.dataset.registrationReject }
        });
        if (invokeError || !result?.success) {
          alert(invokeError?.message || result?.error || 'Rifiuto non riuscito.');
          button.disabled = false;
          return;
        }
        await loadRegistrationPanel();
      };
    });

  } catch (error) {
    qrHost.textContent = error.message || 'QR non disponibile.';
    requestsHost.textContent = 'Impossibile caricare le richieste.';
  }
}

function bindClientRows() {
  document.querySelectorAll('[data-client]').forEach(b => {
    b.onclick = () => clientDetail(b.dataset.client);
  });
}
function showClients(archived) {
  const clients = archived ? db.archivedClients : db.clients;

  $('#clientList').innerHTML = clients.map(c => clientRow(c, archived)).join('') || '<p class="studio-empty">Nessun cliente in questo elenco.</p>';

  bindClientRows();

  document.querySelectorAll('[data-restore]').forEach(b => {
    b.onclick = async () => {
      const id = b.dataset.restore;

      if (!confirm('Vuoi ripristinare questo cliente?')) return;

      const { error } = await supabase
        .from('customers')
        .update({ is_archived: false })
        .eq('id', id);

      if (error) {
        alert('Errore durante il ripristino: ' + error.message);
        return;
      }

      await refresh();
    };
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

  const clientPoints = Number.isFinite(Number(c.points)) ? Number(c.points) : 0;
  const clientVisits = Number.isFinite(Number(c.visits)) ? Number(c.visits) : 0;
  const formatDetailDate = value => {
    if (value == null || value === '') return 'Data non disponibile';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('it-IT') : 'Data non disponibile';
  };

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
    alert('Errore caricamento storico: ' +
      (historyResult.error || pointsResult.error).message);
    return;
  }

  const history = historyResult.data || [];
  const movements = (pointsResult.data || []).map(item => ({
    ...item,
    points: Number.isFinite(Number(item.points)) ? Number(item.points) : 0
  }));

  const { data: preferences, error: preferencesError } = await supabase
    .from('customer_notification_preferences')
    .select('*')
    .eq('customer_id', id)
    .maybeSingle();

  if (preferencesError) {
    alert('Errore caricamento preferenze: ' + preferencesError.message);
    return;
  }

  const serviceEnabled = preferences?.service_notifications ?? true;
  const marketingEnabled = preferences?.marketing_consent ?? false;

  const cardUrl = `${window.location.origin}/client.html?card=${encodeURIComponent(c.public_token)}`;

  const qr = await QRCode.toDataURL(cardUrl, {
    width: 240,
    margin: 1
  });

  $('.modal')?.remove();

  $('#view').insertAdjacentHTML('beforeend', `
    <div class="modal">
      <div class="dialog client-detail">
        <button class="close" id="close">X</button>

        <div class="eyebrow">TESSERA CLIENTE</div>
        <h2>${esc(c.name)}</h2>
        <p class="muted">${esc(c.phone || '')}</p>

        <div class="qr client-detail-card">
          <img src="${qr}">
          <b>${clientPoints} pt</b>
         <button class="secondary" id="copyCardLink"
  style="margin-top:12px;width:100%;">
  Copia link tessera
</button>

<button class="primary" id="generateActivation"
  style="margin-top:8px;width:100%;">
  Genera codice di attivazione
</button>
<button class="secondary" id="generatePasswordRecovery"
  style="margin-top:8px;width:100%;">
  Genera QR recupero password
</button>
        </div>

        <div class="formgrid client-detail-actions">
          <button class="primary" id="plus">Assegna punti</button>
          <button class="secondary" id="redeem">Riscatta premio</button>
          <button class="secondary" id="archive">Archivia cliente</button>
          <button class="secondary" id="deleteClient">Elimina definitivamente</button>
        </div>

        <p class="muted">Visite: ${clientVisits}</p>

        <section class="panel" style="margin-top:20px;">
          <h3>Preferenze notifiche</h3>

          <label style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;">
            <span>Notifiche di servizio</span>
            <input type="checkbox" id="serviceNotifications"
              ${serviceEnabled ? 'checked' : ''}>
          </label>

          <label style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;">
            <span>Consenso comunicazioni marketing</span>
            <input type="checkbox" id="marketingConsent"
              ${marketingEnabled ? 'checked' : ''}>
          </label>

          <p id="preferenceStatus" class="muted">Preferenze caricate.</p>
        </section>

        <h3 style="margin-top:24px;">Storico premi riscattati</h3>

        ${
          history.length
            ? history.map(item => `
                <div class="reward">
                  <div class="rewardicon">*</div>
                  <div class="grow">
                    <b>${esc(item.rewards?.name || 'Premio')}</b>
                    <small>${formatDetailDate(item.created_at)}</small>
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
                  <div class="rewardicon">*</div>
                  <div class="grow">
                    <b>${esc(item.description || 'Movimento punti')}</b>
                    <small>${formatDetailDate(item.created_at)}</small>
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

  const modal = document.querySelector('.modal');
  if (!modal) return;

  const serviceInput = modal.querySelector('#serviceNotifications');
  const marketingInput = modal.querySelector('#marketingConsent');
  const status = modal.querySelector('#preferenceStatus');

  modal.querySelector('#copyCardLink').onclick = async () => {
    const button = modal.querySelector('#copyCardLink');

    try {
      await navigator.clipboard.writeText(cardUrl);
      button.textContent = 'Link copiato!';
    } catch (error) {
      prompt('Copia questo collegamento:', cardUrl);
    }
  };
modal.querySelector('#generateActivation').onclick = async () => {
    const button = modal.querySelector('#generateActivation');

    button.disabled = true;
    button.textContent = 'Generazione in corso...';

    try {
      const { data, error } = await supabase.functions.invoke(
        'inkme-client-auth',
        {
          body: {
            action: 'generate_activation',
            customer_id: c.id
          }
        }
      );

      if (error) throw error;
      if (!data?.success || !data?.code) {
        throw new Error(data?.error || 'Generazione non riuscita');
      }

      const expiration = new Date(data.expires_at)
        .toLocaleTimeString('it-IT', {
          hour: '2-digit',
          minute: '2-digit'
        });

      modal.querySelector('#activationResult')?.remove();

      const result = document.createElement('section');
      result.id = 'activationResult';
      result.style.cssText = 'margin-top:18px;padding:18px;background:#171717;border:1px solid #a83232;border-radius:12px;text-align:center;';

      const heading = document.createElement('h3');
      heading.textContent = 'CODICE DI ATTIVAZIONE';
      heading.style.cssText = 'margin:0 0 12px;color:#fff;';

      const codeValue = document.createElement('div');
      codeValue.textContent = data.code;
      codeValue.style.cssText = 'font-size:25px;font-weight:800;letter-spacing:3px;color:#fff;padding:14px 6px;overflow-wrap:anywhere;user-select:all;';

      const expiry = document.createElement('p');
      expiry.textContent = `Scade oggi alle ${expiration}`;
      expiry.style.cssText = 'color:#ccc;font-size:13px;margin:8px 0 14px;';

      const copyButton = document.createElement('button');
      copyButton.className = 'primary';
      copyButton.textContent = 'Copia codice';
      copyButton.style.cssText = 'width:100%;';

      copyButton.onclick = async () => {
        try {
          await navigator.clipboard.writeText(data.code);
        } catch {
          const field = document.createElement('textarea');
          field.value = data.code;
          field.style.position = 'fixed';
          field.style.opacity = '0';
          document.body.appendChild(field);
          field.select();
          document.execCommand('copy');
          field.remove();
        }
        copyButton.textContent = 'Codice copiato!';
      };

      result.append(heading, codeValue, expiry, copyButton);

      const actions = modal.querySelector('.client-detail-actions');
      if (actions) {
        actions.before(result);
      } else {
        modal.querySelector('.client-detail').append(result);
      }

      button.textContent = 'Codice generato';
    } catch (error) {
      console.error(error);
      alert('Errore: ' + (error.message || 'Generazione non riuscita'));
      button.disabled = false;
      button.textContent = 'Genera codice di attivazione';
    }
  };
  modal.querySelector('#generatePasswordRecovery').onclick = async () => {
    const button = modal.querySelector('#generatePasswordRecovery');
    button.disabled = true; button.textContent = 'Generazione QR...';
    try {
      const { data, error } = await supabase.functions.invoke('inkme-client-password-recovery', {
        body: { action: 'create', customer_id: c.id }
      });
      if (error) throw error;
      if (!data?.success || !data?.recovery_token) throw new Error(data?.error || 'Generazione QR non riuscita.');
      const recoveryUrl = `${INKME_PUBLIC_CLIENT_URL}?recover=${encodeURIComponent(data.recovery_token)}`;
      const image = await QRCode.toDataURL(recoveryUrl, { width: 280, margin: 1 });
      modal.querySelector('#passwordRecoveryResult')?.remove();
      const result = document.createElement('section');
      result.id = 'passwordRecoveryResult';
      result.style.cssText = 'margin-top:18px;padding:18px;background:#171717;border:1px solid #a83232;border-radius:12px;text-align:center;';
      const heading = document.createElement('h3'); heading.textContent = 'QR RECUPERO PASSWORD';
      const qrImage = document.createElement('img'); qrImage.src = image; qrImage.alt = 'QR recupero password'; qrImage.style.cssText = 'display:block;width:220px;max-width:100%;margin:12px auto;background:#fff;padding:8px;border-radius:8px;';
      const expiry = document.createElement('p'); expiry.className = 'muted'; expiry.textContent = 'Valido 15 minuti · utilizzabile una sola volta';
      const copy = document.createElement('button'); copy.className = 'secondary'; copy.textContent = 'Copia link recupero'; copy.style.width = '100%';
      copy.onclick = async () => { try { await navigator.clipboard.writeText(recoveryUrl); copy.textContent = 'Link copiato'; } catch { prompt('Copia il link di recupero:', recoveryUrl); } };
      result.append(heading, qrImage, expiry, copy);
      const actions = modal.querySelector('.client-detail-actions');
      if (actions) actions.before(result); else modal.querySelector('.client-detail').append(result);
      button.textContent = 'Genera nuovo QR';
      button.disabled = false;
    } catch (error) {
      alert(error.message || 'Recupero non riuscito.');
      button.disabled = false; button.textContent = 'Genera QR recupero password';
    }
  };

  const savePreferences = async () => {
    serviceInput.disabled = true;
    marketingInput.disabled = true;
    status.textContent = 'Salvataggio...';

    const { error } = await supabase
      .from('customer_notification_preferences')
      .upsert({
        studio_id: studioId,
        customer_id: c.id,
        service_notifications: serviceInput.checked,
        marketing_consent: marketingInput.checked,
        consent_updated_at: new Date().toISOString()
      }, { onConflict: 'customer_id' });

    serviceInput.disabled = false;
    marketingInput.disabled = false;

    if (error) {
      status.textContent = 'Errore: ' + error.message;
      return false;
    }

    status.textContent = 'Preferenze salvate.';
    return true;
  };

  serviceInput.onchange = async () => {
    const selected = serviceInput.checked;
    if (!(await savePreferences())) {
      serviceInput.checked = !selected;
    }
  };

  marketingInput.onchange = async () => {
    const selected = marketingInput.checked;

    if (selected && !confirm(
      'Confermi che il cliente ha espresso esplicitamente il consenso alle comunicazioni promozionali?'
    )) {
      marketingInput.checked = false;
      return;
    }

    if (!(await savePreferences())) {
      marketingInput.checked = !selected;
    }
  };

  modal.querySelector('#close').onclick = () => modal.remove();
  modal.querySelector('#plus').onclick = () => pointsForm(c.id);
  modal.querySelector('#redeem').onclick = () => redeem(c.id);

  modal.querySelector('#deleteClient').onclick = async () => {
    if (!confirm(
      `ATTENZIONE!\n\nVuoi eliminare definitivamente ${c.name}?\n\nVerranno cancellati anche tutti i movimenti punti e i premi riscattati. L'operazione non è reversibile.`
    )) return;

    const confirmation = prompt(
      `Per confermare, scrivi esattamente il nome del cliente:\n${c.name}`
    );

    if (confirmation !== c.name) {
      alert('Nome non corrispondente. Eliminazione annullata.');
      return;
    }

    const { error } = await supabase
      .from('customers')
      .delete()
      .eq('id', c.id);

    if (error) {
      alert('Errore durante l’eliminazione: ' + error.message);
      return;
    }

    db.clients = db.clients.filter(x => x.id !== c.id);
    db.archivedClients = db.archivedClients.filter(x => x.id !== c.id);

    modal.remove();
    render();
    alert('Cliente eliminato definitivamente.');
  };

  modal.querySelector('#archive').onclick = async () => {
    if (!confirm(`Vuoi archiviare il cliente ${c.name}?`)) return;

    const { error } = await supabase
      .from('customers')
      .update({ is_archived: true })
      .eq('id', c.id);

    if (error) {
      alert('Errore durante l’archiviazione: ' + error.message);
      return;
    }

    db.clients = db.clients.filter(x => x.id !== c.id);

    modal.remove();
    render();
    alert('Cliente archiviato correttamente.');
  };
}
async function adjustPoints(id, amount, description) {
  const { error } = await supabase.rpc('inkme_adjust_points', {
    p_customer_id: id,
    p_delta: amount,
    p_description: description
  });

  if (error) throw error;

  const { data: pushData, error: pushError } =
    await supabase.functions.invoke('inkme-send-push', {
      body: {
        customer_id: id,
        event_type: 'points_added',
        title: '!inkMe',
        body: `Hai ricevuto ${amount} nuovi punti!`
      }
    });

  if (pushError) {
    console.error('Punti aggiornati, ma notifica non inviata:', pushError);
  } else {
    console.log('Notifica punti inviata:', pushData);
  }
  alert('Punti aggiornati correttamente.');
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

    const { data: pushData, error: pushError } =
      await supabase.functions.invoke('inkme-send-push', {
        body: {
          customer_id: id,
          event_type: 'reward_redeemed',
          title: '!inkMe',
          body: `Hai riscattato il premio: ${reward.name}!`
        }
      });

    console.log('RISULTATO PUSH PREMIO:', pushData);
    console.log('ERRORE PUSH PREMIO:', pushError);

    if (pushError) {
      console.error('Premio riscattato, ma notifica non inviata:', pushError);
    }

    await refresh();
    alert('Premio riscattato correttamente.');
  } catch (e) {
    alert('Errore durante il riscatto: ' + e.message);
  }
}
function rewardsView() {
  const rewards = Array.isArray(db.rewards) ? db.rewards.filter(r => r != null) : [];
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

    ${rewards.map(r => `
      <div class="reward">
        <div class="rewardicon">◇</div>
        <div class="grow">
          <b>${esc(typeof r.name === 'string' && r.name.trim() ? r.name : 'Premio')}</b>
          <small>${Number.isFinite(Number(r.cost)) ? Number(r.cost) : 0} pt</small>
        </div>
        <button class="dots" data-delete="${esc(r.id ?? '')}" ${r.id == null || String(r.id).trim() === '' ? 'disabled' : ''}>×</button>
      </div>
    `).join('') || '<p class="studio-empty">Nessun premio nel catalogo.</p>'}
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
  renderStudioAgenda({
    root: $('#view'), appointments: db.appointments, clients: db.clients,
    studioId, supabase, esc,
    renderRecords: root => renderStudioRecords(root, {
      studioId, supabase, appointments: db.appointments,
      clients: [...db.clients, ...db.archivedClients]
    }),
    onChanged: async () => {
      await loadData();
      if (page === 'appointments') render();
    }
  });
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
let marketingBroadcastInFlight = false;

const serviceCommunications = new Map();
let notificationHistoryRequest = 0;
let updateServiceCommunication = null;

function serviceCommunicationState(id) {
  if (!serviceCommunications.has(id)) {
    serviceCommunications.set(id, { inFlight: false, result: null, message: '' });
  }
  return serviceCommunications.get(id);
}

function serviceEligibility(customer, preferences) {
  if (!customer) return 'Seleziona un cliente.';
  if (customer.is_archived) return 'Cliente archiviato.';
  if (!customer.auth_user_id) return 'Account cliente non attivato.';
  if (!preferences) return 'Consenso di servizio non disponibile.';
  if (preferences.service_notifications !== true) return 'Notifiche di servizio disattivate.';
  return '';
}

function serviceResultMessage(data) {
  if (!data || typeof data !== 'object') {
    return 'Esito non confermato. Verifica lo storico prima di un eventuale nuovo invio.';
  }
  let message;
  if (data.skipped) {
    message = data.reason === 'no_android_device'
      ? 'Invio saltato · Nessun dispositivo Android disponibile.'
      : 'Invio saltato · ' + (data.reason || 'Consenso di servizio assente.');
  } else if (data.status === 'partial') {
    message = `Invio parziale · ${data.sent ?? 0} dispositivi accettati dal provider, ${data.failed ?? 0} non accettati.`;
  } else if (data.status === 'sent' && data.success === true) {
    message = `Notifica accettata dal provider per ${data.sent ?? 0} dispositivi. La consegna al telefono non è confermata.`;
  } else if (data.status === 'failed') {
    message = 'Invio fallito · Nessun dispositivo accettato dal provider.';
  } else if (['Lettura preferenze non riuscita.', 'Recupero dispositivi non riuscito.',
    'Preparazione invio FCM non riuscita.', 'Dati della notifica non validi'].includes(data.error)) {
    message = 'Preparazione dell’invio non riuscita · ' + data.error;
  } else {
    message = 'Esito non confermato. Verifica lo storico prima di un eventuale nuovo invio.';
    if (typeof data.error === 'string') message += ' ' + data.error;
  }
  if (data.log_saved === false) {
    message += ' Lo storico non è stato salvato. L’invio potrebbe essere avvenuto: non ripetere automaticamente.';
  }
  return message;
}

async function loadNotificationHistory() {
  const historyBox = $('#notificationHistory');
  if (!historyBox) return;
  const request = ++notificationHistoryRequest;
  historyBox.innerHTML = '<p class="muted">Caricamento storico...</p>';
  try {
    const { data: logs, error } = await supabase
      .from('notification_logs')
      .select('*')
      .eq('studio_id', studioId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (page !== 'notifications' || request !== notificationHistoryRequest || $('#notificationHistory') !== historyBox) return;
    if (error) throw error;

    const eventLabels = {
      welcome: 'Benvenuto',
      service_custom: 'Comunicazione di servizio',
      points_added: 'Punti assegnati',
      reward_redeemed: 'Premio riscattato',
      appointment_reminder: 'Promemoria appuntamento',
      reactivation: 'Riattivazione'
    };
    const statusLabels = {
      pending: 'In attesa',
      sent: 'Accettata dal provider',
      partial: 'Accettazione parziale',
      failed: 'Fallita',
      skipped: 'Saltata',
      delivered: 'Consegnata (stato storico)'
    };
    if (!logs?.length) {
      historyBox.innerHTML = '<p class="muted">Nessuna notifica registrata.</p>';
      return;
    }
    historyBox.innerHTML = logs.map(log => {
      const customer = [...db.clients, ...db.archivedClients].find(c => c.id === log.customer_id);
      const recipient = customer?.name || log.recipient || log.customer_id || 'Non specificato';
      const date = log.created_at ? new Date(log.created_at).toLocaleString('it-IT') : 'Data non disponibile';
      return `
        <article class="notification-log">
          <strong>${esc(eventLabels[log.event_type] || log.event_type || 'Notifica')}</strong>
          <div class="muted">Destinatario: ${esc(recipient)}</div>
          <div class="muted">Titolo: ${esc(log.title || 'Non disponibile')}</div>
          <div class="notification-log-body">Messaggio: ${esc(log.body || 'Non disponibile')}</div>
          <div class="muted">Stato: ${esc(statusLabels[log.status] || log.status || 'Non specificato')}</div>
          <div class="muted">Canale: ${esc(log.channel || 'Non specificato')} · ${esc(date)}</div>
          ${log.error_message ? `<div class="notification-error">Errore: ${esc(log.error_message)}</div>` : ''}
        </article>`;
    }).join('');
  } catch (error) {
    if (page === 'notifications' && request === notificationHistoryRequest && $('#notificationHistory') === historyBox) {
      historyBox.textContent = 'Errore caricamento storico: ' + (error?.message || 'Riprova più tardi.');
    }
  }
}

function setupServiceCommunication() {
  const form = $('#serviceCommunication');
  const search = $('#serviceCustomerSearch');
  const select = $('#serviceCustomer');
  const title = $('#serviceTitle');
  const body = $('#serviceBody');
  const button = $('#sendServiceCommunication');
  const eligibility = $('#serviceEligibility');
  const status = $('#serviceCommunicationStatus');
  const previewTitle = $('#servicePreviewTitle');
  const previewBody = $('#servicePreviewBody');
  const reload = $('#reloadServicePreferences');
  const owner = studioId;
  const operation = serviceCommunicationState(owner);
  let preferences = null;
  let preferenceRequest = 0;
  let preferenceMessage = 'Caricamento preferenze…';

  function selectedCustomer() {
    return db.clients.find(c => String(c.id) === select.value);
  }

  function update() {
    if (page !== 'notifications' || studioId !== owner || $('#serviceCommunication') !== form) return;
    const customer = selectedCustomer();
    const reason = serviceEligibility(customer, preferences?.get(String(customer?.id)));
    eligibility.textContent = preferences === null
      ? preferenceMessage
      : reason || 'Cliente idoneo alle notifiche di servizio.';
    previewTitle.textContent = title.value.trim() || 'Titolo della notifica';
    previewBody.textContent = body.value.trim() || 'Il messaggio apparirà qui.';
    button.disabled = operation.inFlight || preferences === null || !!reason ||
      !title.value.trim() || !body.value.trim();
    for (const input of [search, select, title, body]) input.disabled = operation.inFlight;
    reload.disabled = preferenceMessage === 'Caricamento preferenze…' || operation.inFlight;
    button.textContent = operation.inFlight ? 'Invio in corso…' : 'Invia comunicazione';
    status.textContent = operation.message;
  }
  updateServiceCommunication = update;

  function filterCustomers() {
    const previous = select.value;
    const query = search.value.trim().toLocaleLowerCase('it-IT');
    const digits = query.replace(/\D/g, '');
    const matches = db.clients.filter(c => !c.is_archived && (!query ||
      String(c.name || '').toLocaleLowerCase('it-IT').includes(query) ||
      String(c.phone || '').toLocaleLowerCase('it-IT').includes(query) ||
      (digits && String(c.phone || '').replace(/\D/g, '').includes(digits))));
    select.replaceChildren(new Option('Seleziona un cliente', ''));
    for (const c of matches) select.add(new Option([c.name || 'Cliente', c.phone].filter(Boolean).join(' · '), String(c.id)));
    if (matches.some(c => String(c.id) === previous)) select.value = previous;
    update();
  }
  search.oninput = filterCustomers;
  select.onchange = update;
  title.oninput = update;
  body.oninput = update;
  filterCustomers();

  async function loadPreferences() {
    const request = ++preferenceRequest;
    preferences = null;
    preferenceMessage = 'Caricamento preferenze…';
    update();
    try {
      const { data, error } = await supabase.from('customer_notification_preferences')
        .select('customer_id,service_notifications').eq('studio_id', studioId);
      if (error) throw error;
      if (request !== preferenceRequest || $('#serviceCommunication') !== form || studioId !== owner) return;
      preferences = new Map((data || []).map(p => [String(p.customer_id), p]));
      preferenceMessage = '';
    } catch {
      if (request !== preferenceRequest || $('#serviceCommunication') !== form || studioId !== owner) return;
      preferenceMessage = 'Impossibile verificare le preferenze. Usa Ricarica preferenze per riprovare.';
    }
    update();
  }
  reload.onclick = loadPreferences;
  void loadPreferences();

  form.onsubmit = async e => {
    e.preventDefault();
    if (page !== 'notifications' || studioId !== owner || $('#serviceCommunication') !== form) return;
    const customer = selectedCustomer();
    if (operation.inFlight || !preferences ||
      serviceEligibility(customer, preferences.get(String(customer?.id))) ||
      !title.value.trim() || !body.value.trim()) return;
    const payload = {
      customer_id: customer.id,
      event_type: 'service_custom',
      title: title.value.trim(),
      body: body.value.trim()
    };
    if (!window.confirm(`Confermi l’invio della comunicazione di servizio a ${customer.name || 'questo cliente'}?`)) return;
    operation.inFlight = true;
    operation.result = null;
    operation.message = 'Invio in corso…';
    update();
    try {
      const { data, error } = await supabase.functions.invoke('inkme-send-push', { body: payload });
      if (error) {
        let detail = null;
        if (error.context instanceof Response) {
          try { detail = await error.context.clone().json(); } catch { /* Risposta non JSON. */ }
        }
        operation.result = detail;
        operation.message = serviceResultMessage(detail);
      } else {
        operation.result = data;
        operation.message = serviceResultMessage(data);
      }
    } catch (error) {
      operation.message = serviceResultMessage(null);
    } finally {
      operation.inFlight = false;
      if (page === 'notifications' && studioId === owner) {
        updateServiceCommunication?.();
        void loadNotificationHistory();
      }
    }
  };
}

async function notificationsView() {
  const events = [
    { id: 'welcome', label: 'Benvenuto nuovo cliente' },
    { id: 'points_added', label: 'Conferma punti assegnati' },
    { id: 'reward_redeemed', label: 'Conferma premio riscattato' },
    { id: 'appointment_reminder', label: 'Promemoria appuntamento' },
    { id: 'reactivation', label: 'Riattivazione cliente inattivo' }
  ];

  const channels = [
    { id: 'push', label: 'Notifica Push' },
    { id: 'whatsapp', label: 'WhatsApp' }
  ];

  $('#view').innerHTML = `
    <div class="studio-notifications">
      <div class="pagehead">
        <div class="eyebrow">!inkMe · AUTOMAZIONI</div>
        <h1>Centro <em>Notifiche</em></h1>
        <p>Gestisci automazioni e messaggi per i tuoi clienti.</p>
      </div>

      <section class="panel" id="studioPushPermissionPanel">
        <div class="eyebrow">DISPOSITIVO</div>
        <h2>Notifiche su questo telefono</h2>
        <p class="muted" id="studioPushPermissionStatus">Verifica autorizzazione notifiche...</p>
        <button class="secondary" id="enableStudioPush" type="button">ATTIVA NOTIFICHE</button>
      </section>

      <section class="panel service-communication">
        <div class="eyebrow">COMUNICAZIONE DI SERVIZIO</div>
        <h2>Nuova comunicazione</h2>
        <p class="muted">Invia una notifica personalizzata a un singolo cliente.</p>
        <form id="serviceCommunication">
          <label>Cerca cliente per nome o telefono
            <input id="serviceCustomerSearch" type="search" placeholder="Nome o telefono" autocomplete="off">
          </label>
          <label>Cliente
            <select id="serviceCustomer" required></select>
          </label>
          <p id="serviceEligibility" class="service-hint" role="status"></p>
          <button class="secondary" id="reloadServicePreferences" type="button" disabled>Ricarica preferenze</button>
          <label>Titolo della notifica
            <input id="serviceTitle" required placeholder="Inserisci il titolo">
          </label>
          <label>Messaggio
            <textarea id="serviceBody" required rows="4" placeholder="Scrivi il messaggio"></textarea>
          </label>
          <div class="service-preview">
            <div class="eyebrow">ANTEPRIMA PUSH</div>
            <strong id="servicePreviewTitle">Titolo della notifica</strong>
            <p id="servicePreviewBody">Il messaggio apparirà qui.</p>
          </div>
          <button class="primary" id="sendServiceCommunication" type="submit" disabled>Invia comunicazione</button>
          <p id="serviceCommunicationStatus" class="service-hint" role="status" aria-live="polite"></p>
        </form>
      </section>

      <section class="panel">
        <h2>Automazioni</h2>
        <div id="notificationSettings">
          <p class="muted">Caricamento...</p>
        </div>
      </section>

      <section class="panel">
        <h2>Modelli dei messaggi</h2>
        <p class="muted">Personalizza i testi inviati ai clienti.</p>

        <label>Automazione
          <select id="templateEvent">
            ${events.map(e => `<option value="${e.id}">${e.label}</option>`).join('')}
          </select>
        </label>

        <label>Canale
          <select id="templateChannel">
            ${channels.map(c => `<option value="${c.id}">${c.label}</option>`).join('')}
          </select>
        </label>

        <label>Titolo notifica
          <input id="templateTitle" placeholder="Es. Benvenuto in !inkMe">
        </label>

        <label>Testo del messaggio
          <textarea id="templateBody" rows="5"
            placeholder="Scrivi qui il messaggio..."></textarea>
        </label>

        <p class="muted">
          Variabili disponibili: {nome}, {punti}, {premio}
        </p>

        <button class="primary" id="saveTemplate">SALVA MODELLO</button>
       <p id="templateStatus" class="muted"></p>
      </section>

      <section class="panel">
        <h2>Promemoria marketing</h2>
        <p class="muted">Invia il promemoria ai clienti con consenso marketing attivo.</p>
        <button class="primary" id="sendMarketingReminder" type="button"
          ${marketingBroadcastInFlight ? 'disabled' : ''}>Invia promemoria a tutti</button>
        <p id="marketingReminderStatus" class="muted" role="status" aria-live="polite" style="white-space:pre-line;"></p>
      </section>

      <section class="panel">
        <h2>Storico notifiche</h2>
        <p class="muted">Ultime 50 notifiche registrate.</p>
        <div id="notificationHistory">
          <p class="muted">Caricamento storico...</p>
        </div>
      </section>
    </div>
  `;

  const enablePushButton = $('#enableStudioPush');
  enablePushButton.onclick = async () => {
    enablePushButton.disabled = true;
    await registerStudioPushNotifications(studioPushUserId);
    enablePushButton.disabled = false;
  };
  if (studioPushState === 'registered') {
    setStudioPushStatus('Notifiche autorizzate e dispositivo registrato.');
  } else if (studioPushState === 'denied' || studioPushState === 'prompt') {
    setStudioPushStatus('Abilita le notifiche da Impostazioni Android → App → InkMe Studio → Notifiche.');
  } else if (studioPushState === 'error') {
    setStudioPushStatus('Registrazione push non riuscita. Verifica Firebase e google-services.json.');
  } else if (Capacitor.isNativePlatform()) {
    setStudioPushStatus('Verifica autorizzazione notifiche...');
  } else {
    setStudioPushStatus('Le notifiche push sono disponibili nell’app Android.');
  }

  setupServiceCommunication();
  void loadNotificationHistory();

  const marketingButton = $('#sendMarketingReminder');
  const marketingStatus = $('#marketingReminderStatus');
  if (marketingBroadcastInFlight) marketingStatus.textContent = 'Invio in corso…';

  marketingButton.onclick = async () => {
    if (marketingBroadcastInFlight) return;
    if (!window.confirm('Il promemoria sarà inviato esclusivamente ai clienti che hanno attivato il consenso marketing. Confermi l’invio?')) return;

    marketingBroadcastInFlight = true;
    marketingButton.disabled = true;
    marketingStatus.textContent = 'Invio del promemoria in corso…';

    try {
      const { data, error } = await supabase.functions.invoke(
        'inkme-send-marketing-broadcast', { body: { confirm: true } }
      );
      if (error) throw error;
      if (!data || data.error || data.success === false) {
        throw new Error(data?.error?.message || data?.error || 'Risposta della funzione non valida.');
      }

      const fields = ['targeted_customers', 'sent_customers', 'failed_customers', 'skipped_no_device', 'sent_devices'];
      if (!fields.every(key => Number.isInteger(data[key]) && data[key] >= 0)) {
        throw new Error('Riepilogo incompleto. Verifica lo storico prima di ripetere l’invio.');
      }

      marketingStatus.textContent = [
        data.failed_customers ? 'Invio concluso con errori.' : 'Invio concluso.',
        `Clienti destinatari con consenso e account attivo: ${data.targeted_customers}`,
        `Invii riusciti: ${data.sent_customers}`,
        `Invii falliti: ${data.failed_customers}`,
        `Clienti senza dispositivo: ${data.skipped_no_device}`,
        `Dispositivi raggiunti: ${data.sent_devices}`
      ].join('\n');
    } catch (error) {
      let detail = error?.message || 'Errore imprevisto.';
      if (error?.context instanceof Response) {
        try {
          const response = await error.context.clone().json();
          if (typeof response.error === 'string') detail = response.error;
          else if (typeof response.message === 'string') detail = response.message;
        } catch { /* Mantieni il messaggio restituito dal client Supabase. */ }
      }
      marketingStatus.textContent = 'Invio non confermato. Verifica lo storico prima di riprovare. ' + detail;
    } finally {
      marketingBroadcastInFlight = false;
      marketingButton.disabled = false;
      const currentButton = $('#sendMarketingReminder');
      if (currentButton) currentButton.disabled = false;
      const currentStatus = $('#marketingReminderStatus');
      if (currentStatus && currentStatus !== marketingStatus) currentStatus.textContent = marketingStatus.textContent;
    }
  };

  const settingsBox = $('#notificationSettings');

  const { data: settings, error: settingsError } = await supabase
    .from('notification_settings')
    .select('*')
    .eq('studio_id', studioId);

  if (page !== 'notifications') return;

  if (settingsError) {
    settingsBox.textContent = settingsError.message;
    return;
  }

  settingsBox.innerHTML = events.map(event => {
    const setting = (settings || []).find(s => s.event_type === event.id);
    return `
      <label style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 0;border-bottom:1px solid #ffffff14;">
        <span>${event.label}</span>
        <input type="checkbox"
          data-notification="${esc(event.id)}"
          ${setting?.enabled ? 'checked' : ''}
          style="width:22px;height:22px;accent-color:#e9943d;">
      </label>
    `;
  }).join('');

  settingsBox.querySelectorAll('[data-notification]').forEach(input => {
    input.onchange = async () => {
      input.disabled = true;

      const { error } = await supabase
        .from('notification_settings')
        .upsert({
          studio_id: studioId,
          event_type: input.dataset.notification,
          enabled: input.checked
        }, { onConflict: 'studio_id,event_type' });

      if (error) {
        alert('Errore salvataggio: ' + error.message);
        input.checked = !input.checked;
      }

      input.disabled = false;
    };
  });

  let templateRequest = 0;
  async function loadTemplate() {
    const request = ++templateRequest;
    const eventInput = $('#templateEvent');
    const channelInput = $('#templateChannel');
    if (!eventInput || !channelInput) return;
    const eventType = eventInput.value;
    const channel = channelInput.value;
    const current = () => page === 'notifications' && request === templateRequest &&
      $('#templateEvent') === eventInput && $('#templateChannel') === channelInput &&
      eventInput.value === eventType && channelInput.value === channel;

    $('#templateTitle').value = '';
    $('#templateBody').value = '';

    $('#templateStatus').textContent = 'Caricamento modello...';

    let data, error;
    try {
      ({ data, error } = await supabase
        .from('notification_templates')
        .select('*')
        .eq('studio_id', studioId)
        .eq('event_type', eventType)
        .eq('channel', channel)
        .maybeSingle());
    } catch (caught) {
      error = caught;
    }

    if (!current()) return;

    if (error) {
      $('#templateStatus').textContent = 'Errore: ' + error.message;
      return;
    }

    if (data) {
      $('#templateTitle').value = data.title || '';
      $('#templateBody').value = data.body || '';
      $('#templateStatus').textContent = 'Modello caricato.';
    } else {
      $('#templateStatus').textContent = 'Nessun modello salvato. Scrivine uno nuovo.';
    }
  }

  $('#templateEvent').onchange = loadTemplate;
  $('#templateChannel').onchange = loadTemplate;

  $('#saveTemplate').onclick = async () => {
    const button = $('#saveTemplate');
    const title = $('#templateTitle').value.trim();
    const body = $('#templateBody').value.trim();

    if (!body) {
      alert('Inserisci il testo del messaggio.');
      return;
    }

    button.disabled = true;
    button.textContent = 'SALVATAGGIO...';

    const { error } = await supabase
      .from('notification_templates')
      .upsert({
        studio_id: studioId,
        event_type: $('#templateEvent').value,
        channel: $('#templateChannel').value,
        title,
        body,
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'studio_id,event_type,channel'
      });

    button.disabled = false;
    button.textContent = 'SALVA MODELLO';

    $('#templateStatus').textContent = error
      ? 'Errore: ' + error.message
      : 'Modello salvato correttamente.';

  };

  await loadTemplate();
}
supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') {
    studioPasswordRecoveryView();
    return;
  }
  if (event === 'SIGNED_OUT') {
    studioId = null;
    loginView();
  }
});

async function initApp() {
  initializeInkMeLiveUpdates('studio');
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

