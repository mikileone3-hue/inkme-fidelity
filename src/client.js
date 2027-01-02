import QRCode from 'qrcode';
import { supabase } from './supabase.js';
import { PushNotifications } from '@capacitor/push-notifications';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LiveUpdate } from '@capawesome/capacitor-live-update';
const app = document.querySelector('#client-app');
let pushListenersRegistered = false;
let clientLoadVersion = 0;
let activeClientUserId = null;
let activeIntro = null;
const completedIntros = new Set();

const INKME_OTA_BASE_URL = 'https://raw.githubusercontent.com/mikileone3-hue/inkme-fidelity/ota';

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

const introSteps = [
  {
    title: 'Benvenuto in InkMe',
    text: 'Entra nel programma fedeltà del tuo studio. La tua esperienza InkMe ti accompagna a ogni visita.',
    art: 'welcome'
  },
  {
    title: 'Accumula punti',
    text: 'Con le visite e le attività previste dal programma puoi accumulare punti. Segui il saldo sulla tua tessera.',
    art: 'points'
  },
  {
    title: 'Scopri i tuoi premi',
    text: 'Consulta il saldo e il catalogo dei premi. Quando raggiungi i punti richiesti, chiedi allo studio di riscattare il premio.',
    art: 'rewards'
  },
  {
    title: 'Tutto sotto controllo',
    text: 'Ritrova la tessera digitale, i tuoi appuntamenti e le comunicazioni dello studio nella tua area personale.',
    art: 'control'
  }
];

function introKey(customerId) {
  return 'inkme:intro:v1:' + customerId;
}

function hasCompletedIntro(customerId) {
  const key = introKey(customerId);
  if (completedIntros.has(key)) return true;
  try {
    return localStorage.getItem(key) === 'complete';
  } catch {
    return false;
  }
}

function completeIntro(customerId) {
  const key = introKey(customerId);
  completedIntros.add(key);
  try {
    localStorage.setItem(key, 'complete');
  } catch {
    // Keep the choice for this app session if storage is unavailable.
  }
}

function dismissIntro() {
  if (!activeIntro) return;
  const { dialog } = activeIntro;
  activeIntro = null;
  if (dialog.open) dialog.close();
  dialog.remove();
}

function showIntro(customerId, userId, replay = false) {
  if (!customerId || activeClientUserId !== userId || activeIntro) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'client-intro';
  dialog.setAttribute('aria-labelledby', 'client-intro-title');
  dialog.setAttribute('aria-describedby', 'client-intro-description');
  let step = 0;
  const previousFocus = document.activeElement;
  activeIntro = { dialog, userId };

  function renderStep() {
    const current = introSteps[step];
    dialog.innerHTML = `
      <div class="intro-content">
        <div class="intro-top">
          <span class="intro-brand">!inkMe</span>
          <button type="button" class="intro-skip" data-intro-action="skip">${replay ? 'CHIUDI' : 'SALTA'}</button>
        </div>
        <div class="intro-art intro-art--${current.art}" aria-hidden="true">
          <span class="intro-orbit"></span><span class="intro-core"></span>
        </div>
        <p class="intro-kicker">INKME · ${step + 1} / ${introSteps.length}</p>
        <h2 id="client-intro-title" tabindex="-1">${current.title}</h2>
        <p id="client-intro-description" class="intro-description">${current.text}</p>
        <div class="intro-progress" aria-label="Passaggio ${step + 1} di ${introSteps.length}">
          ${introSteps.map((_, index) => `<span class="${index <= step ? 'is-active' : ''}"></span>`).join('')}
        </div>
        <div class="intro-actions">
          ${step > 0 ? '<button type="button" class="intro-back" data-intro-action="back">INDIETRO</button>' : ''}
          <button type="button" class="intro-next" data-intro-action="next">${step === introSteps.length - 1 ? 'INIZIA' : 'AVANTI'}</button>
        </div>
      </div>`;
  }

  function finish(markComplete) {
    if (activeIntro?.dialog !== dialog || activeClientUserId !== userId) return;
    if (markComplete && !replay) completeIntro(customerId);
    dismissIntro();
    if (previousFocus?.isConnected) previousFocus.focus();
  }

  dialog.addEventListener('click', event => {
    const action = event.target.closest('[data-intro-action]')?.dataset.introAction;
    if (!action) return;
    if (action === 'skip') return finish(true);
    if (action === 'next' && step === introSteps.length - 1) return finish(true);
    if (action === 'next') step++;
    if (action === 'back' && step > 0) step--;
    renderStep();
    dialog.querySelector('#client-intro-title').focus();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    finish(true);
  });
  renderStep();
  document.body.appendChild(dialog);
  try {
    dialog.showModal();
    dialog.querySelector('#client-intro-title').focus();
  } catch (error) {
    dismissIntro();
    console.error('Presentazione non disponibile:', error);
  }
}

function resetClientPresentation() {
  clientLoadVersion++;
  activeClientUserId = null;
  dismissIntro();
}

async function registerPushNotifications() {
  if (!Capacitor.isNativePlatform()) return;

  try {
    if (!pushListenersRegistered) {
      await PushNotifications.addListener('registration', async token => {
        console.log('Token FCM ricevuto');

        const { data: { user }, error: userError } =
          await supabase.auth.getUser();

        if (userError || !user) {
          console.error('Utente non autenticato: token non salvato.');
          return;
        }

        const { error } = await supabase
          .from('device_tokens')
          .upsert({
            user_id: user.id,
            token: token.value,
            platform: Capacitor.getPlatform(),
            updated_at: new Date().toISOString()
          }, {
            onConflict: 'user_id,token'
          });

        if (error) {
          console.error('Errore salvataggio token:', error);
        } else {
          console.log('Token dispositivo salvato.');
        }
      });

      await PushNotifications.addListener('registrationError', error => {
        console.error('Errore registrazione push:', error);
      });

      await PushNotifications.addListener(
        'pushNotificationReceived',
        notification => {
          console.log('Notifica ricevuta:', notification);
        }
      );

      await PushNotifications.addListener(
        'pushNotificationActionPerformed',
        action => {
          console.log('Notifica aperta:', action);
        }
      );

      pushListenersRegistered = true;
    }

    let permission = await PushNotifications.checkPermissions();

    if (permission.receive === 'prompt') {
      permission = await PushNotifications.requestPermissions();
    }

    if (permission.receive !== 'granted') {
      console.log('Permesso notifiche non concesso.');
      return;
    }

    await PushNotifications.register();

  } catch (error) {
    console.error('Errore configurazione notifiche:', error);
  }
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

function normalizePhone(value) {
  let digits = String(value || '').replace(/\D/g, '');

  if (digits.length === 10) digits = '39' + digits;

  return digits;
}

function showMessage(message, type = 'error') {
  const element = document.querySelector('#auth-message');
  if (!element) return;

  element.textContent = message;
  element.style.color = type === 'success' ? '#65b987' : '#e58a8a';
}

function studioPasswordRecoveryView() {
  resetClientPresentation();
  app.innerHTML = `
    <header class="header"><div class="brand">!inkMe</div><div class="subtitle">RECUPERO PASSWORD STUDIO</div></header>
    <main><section class="card">
      <div class="eyebrow">SICUREZZA ACCOUNT</div>
      <h1 class="customer-name">Imposta una nuova password</h1>
      <form id="studio-recovery-form">
        <label class="section"><div class="muted">NUOVA PASSWORD</div>
          <input id="studio-recovery-password" type="password" minlength="8" autocomplete="new-password" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
        </label>
        <label class="section"><div class="muted">CONFERMA PASSWORD</div>
          <input id="studio-recovery-confirm" type="password" minlength="8" autocomplete="new-password" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
        </label>
        <button class="primary" type="submit" style="width:100%;margin-top:20px;">AGGIORNA PASSWORD</button>
      </form>
      <p id="studio-recovery-message" class="muted" role="status"></p>
    </section></main>`;
  document.querySelector('#studio-recovery-form').onsubmit = async event => {
    event.preventDefault();
    const password = document.querySelector('#studio-recovery-password').value;
    const confirmation = document.querySelector('#studio-recovery-confirm').value;
    const button = event.currentTarget.querySelector('button');
    const message = document.querySelector('#studio-recovery-message');
    if (password !== confirmation) { message.textContent = 'Le password non coincidono.'; return; }
    button.disabled = true; button.textContent = 'AGGIORNAMENTO...';
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      message.textContent = 'Link non valido o scaduto: ' + error.message;
      button.disabled = false; button.textContent = 'AGGIORNA PASSWORD';
      return;
    }
    message.textContent = 'Password Studio aggiornata. Puoi tornare a InkMe Studio e accedere.';
    message.style.color = '#65b987';
    event.currentTarget.remove();
  };
}

function passwordRecoveryView(recoveryToken) {
  resetClientPresentation();
  if (!/^[0-9a-f]{64}$/i.test(recoveryToken || '')) {
    app.innerHTML = '<main class="card"><h1>QR non valido</h1><p class="muted">Richiedi allo Studio un nuovo QR di recupero.</p></main>';
    return;
  }
  app.innerHTML = `
    <header class="header"><div class="brand">!inkMe</div><div class="subtitle">RECUPERO PASSWORD</div></header>
    <main><section class="card">
      <div class="eyebrow">RECUPERO ACCOUNT</div>
      <h1 class="customer-name">Crea una nuova password</h1>
      <p class="muted">Il QR è temporaneo e può essere utilizzato una sola volta.</p>
      <form id="recovery-form">
        <label class="section"><div class="muted">NUOVA PASSWORD</div>
          <input id="recovery-password" type="password" minlength="8" maxlength="72" autocomplete="new-password" required placeholder="Almeno 8 caratteri" style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
        </label>
        <label class="section"><div class="muted">CONFERMA PASSWORD</div>
          <input id="recovery-confirm" type="password" minlength="8" maxlength="72" autocomplete="new-password" required placeholder="Ripeti la password" style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
        </label>
        <button class="primary" id="recovery-submit" type="submit" style="width:100%;margin-top:20px;">AGGIORNA PASSWORD</button>
      </form>
      <p id="recovery-message" class="muted" role="status" aria-live="polite"></p>
    </section></main>
    <footer class="footer">!inkMe · TATTOO LOYALTY CLUB</footer>`;
  document.querySelector('#recovery-form').onsubmit = async event => {
    event.preventDefault();
    const password = document.querySelector('#recovery-password').value;
    const confirmPassword = document.querySelector('#recovery-confirm').value;
    const button = document.querySelector('#recovery-submit');
    const message = document.querySelector('#recovery-message');
    if (password !== confirmPassword) { message.textContent = 'Le password non coincidono.'; return; }
    button.disabled = true; button.textContent = 'AGGIORNAMENTO...';
    try {
      const { data, error } = await supabase.functions.invoke('inkme-client-password-recovery', {
        body: { action: 'claim', recovery_token: recoveryToken, password }
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error || 'Recupero non riuscito.');
      message.textContent = 'Password aggiornata. Ora puoi accedere a InkMe con la nuova password.';
      message.style.color = '#65b987';
      document.querySelector('#recovery-form').remove();
      const back = document.createElement('button');
      back.className = 'secondary'; back.textContent = 'TORNA AL LOGIN'; back.style.width = '100%';
      back.onclick = () => { history.replaceState({}, '', '/client.html'); authView('login'); };
      message.after(back);
    } catch (error) {
      message.textContent = error.message || 'QR scaduto o non valido. Rivolgiti allo Studio.';
      button.disabled = false; button.textContent = 'AGGIORNA PASSWORD';
    }
  };
}

function authView(mode = 'login') {
  resetClientPresentation();
  const activation = mode === 'activate';

  app.innerHTML = `
    <header class="header">
      <div class="brand">!inkMe</div>
      <div class="subtitle">TATTOO LOYALTY CLUB</div>
    </header>

    <main>
      <section class="card">
        <div class="eyebrow">
          ${activation ? 'PRIMO ACCESSO' : 'AREA CLIENTI'}
        </div>

        <h1 class="customer-name">
          ${activation ? 'Attiva il tuo account' : 'Bentornato'}
        </h1>

        <p class="muted">
          ${activation
            ? 'Inserisci il numero registrato in studio, il codice ricevuto e crea la tua password.'
            : 'Accedi alla tua tessera fedeltà personale.'}
        </p>

        <form id="auth-form">
          <label class="section">
            <div class="muted">NUMERO DI TELEFONO</div>
            <input id="phone" type="tel" autocomplete="tel"
              placeholder="333 1234567" required
              style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
          </label>

          ${activation ? `
            <label class="section">
              <div class="muted">CODICE DI ATTIVAZIONE</div>
              <input id="activation-code" type="text"
                autocomplete="one-time-code" maxlength="16"
                placeholder="Inserisci il codice" required
                style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
            </label>
          ` : ''}

          <label class="section">
            <div class="muted">PASSWORD</div>
            <div style="display:flex;gap:8px;align-items:center;margin-top:8px;">
              <input id="password" type="password"
                autocomplete="${activation ? 'new-password' : 'current-password'}"
                minlength="8" placeholder="Almeno 8 caratteri"
                required
                style="flex:1;min-width:0;width:100%;padding:14px;border-radius:8px;">
              <button type="button" class="secondary" id="toggle-password"
                style="padding:12px;white-space:nowrap;">
                Mostra
              </button>
            </div>
          </label>

          <button class="primary" id="auth-submit" type="submit"
            style="width:100%;margin-top:20px;">
            ${activation ? 'Attiva account' : 'Accedi'}
          </button>
        </form>

        <p id="auth-message" class="muted" style="margin-top:16px;"></p>

        <p class="muted" style="text-align:center;margin:14px 0 4px;">Hai dimenticato la password? Chiedi allo Studio un QR di recupero.</p>
        <button class="secondary" id="switch-mode"
          style="width:100%;margin-top:12px;">
          Primo accesso? Registrati con QR dello Studio
        </button>
      </section>
    </main>

    <footer class="footer">
      !inkMe · TATTOO LOYALTY CLUB
    </footer>
  `;

  document.querySelector('#toggle-password').onclick = () => {
    const passwordInput = document.querySelector('#password');
    const toggleButton = document.querySelector('#toggle-password');

    const visible = passwordInput.type === 'password';

    passwordInput.type = visible ? 'text' : 'password';
    toggleButton.textContent = visible ? 'Nascondi' : 'Mostra';
  };

  document.querySelector('#switch-mode').onclick = () => {
    showMessage('Per il primo accesso non serve un codice: scansiona il QR di registrazione fornito dallo Studio con la fotocamera del telefono.', 'success');
  };

  document.querySelector('#auth-form').onsubmit = async event => {
    event.preventDefault();

    const button = document.querySelector('#auth-submit');
    const phone = normalizePhone(document.querySelector('#phone').value);
    const password = document.querySelector('#password').value;

    if (!phone.startsWith('39') || phone.length !== 12) {
      showMessage('Inserisci un numero italiano valido.');
      return;
    }

    button.disabled = true;
    button.textContent = 'Attendere...';

    try {
      const email = `${phone}@login.inkme.invalid`;

      if (activation) {
        const code = document.querySelector('#activation-code')
          .value.trim().toUpperCase();

        const { data, error } = await supabase.functions.invoke(
          'inkme-client-auth',
          {
            body: {
              action: 'activate',
              phone,
              code,
              password
            }
          }
        );

        if (error) throw error;
        if (!data?.success) {
          throw new Error(data?.error || 'Attivazione non riuscita.');
        }
      }

      const { error: loginError } =
        await supabase.auth.signInWithPassword({
          email,
          password
        });

      if (loginError) throw loginError;

      await loadClientCard();
    } catch (error) {
      console.error(error);
      showMessage(error.message || 'Operazione non riuscita.');
      button.disabled = false;
      button.textContent = activation ? 'Attiva account' : 'Accedi';
    }
  };
}

function registrationView(studioToken) {
  resetClientPresentation();
  if (!/^[0-9a-f-]{36}$/i.test(studioToken || '')) {
    app.innerHTML = '<main class="card"><h1>QR non valido</h1><p class="muted">Il collegamento dello studio non è corretto.</p></main>';
    return;
  }

  const storageKey = `inkme-registration-claim:${studioToken}`;
  const savedClaimToken = localStorage.getItem(storageKey);
  app.innerHTML = `
    <header class="header"><div class="brand">!inkMe</div><div class="subtitle">TATTOO LOYALTY CLUB</div></header>
    <main><section class="card">
      <div class="eyebrow">REGISTRAZIONE CLIENTE</div>
      <h1 class="customer-name">Entra in InkMe</h1>
      <p class="muted">Invia i tuoi dati allo studio. Dopo l'approvazione potrai creare la password direttamente da questo dispositivo.</p>
      ${savedClaimToken ? '' : `
        <form id="registration-form">
          <label class="section"><div class="muted">NOME</div>
            <input id="registration-first-name" type="text" maxlength="60" autocomplete="given-name" placeholder="Nome" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
          </label>
          <label class="section"><div class="muted">COGNOME</div>
            <input id="registration-last-name" type="text" maxlength="60" autocomplete="family-name" placeholder="Cognome" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
          </label>
          <label class="section"><div class="muted">NUMERO DI TELEFONO</div>
            <input id="registration-phone" type="tel" autocomplete="tel" placeholder="333 1234567" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
          </label>
          <button class="primary" id="registration-submit" type="submit" style="width:100%;margin-top:20px;">INVIA RICHIESTA</button>
        </form>
      `}
      <p id="registration-message" class="muted" role="status" aria-live="polite" style="margin-top:16px;">${savedClaimToken ? 'Richiesta già inviata. Verifica approvazione dello studio...' : ''}</p>
    </section></main>
    <footer class="footer">!inkMe · TATTOO LOYALTY CLUB</footer>
  `;

  if (savedClaimToken) {
    void pollRegistrationClaim(studioToken, savedClaimToken);
    return;
  }

  const form = document.querySelector('#registration-form');
  form.onsubmit = async event => {
    event.preventDefault();
    const button = document.querySelector('#registration-submit');
    const message = document.querySelector('#registration-message');
    const firstName = document.querySelector('#registration-first-name').value.trim().replace(/\s+/g, ' ');
    const lastName = document.querySelector('#registration-last-name').value.trim().replace(/\s+/g, ' ');
    const fullName = firstName + ' ' + lastName;
    const phone = normalizePhone(document.querySelector('#registration-phone').value);
    if (firstName.length < 1 || firstName.length > 60 || lastName.length < 1 || lastName.length > 60 || !phone.startsWith('39') || phone.length !== 12) {
      message.textContent = 'Controlla nome, cognome e numero di telefono.';
      return;
    }
    button.disabled = true;
    button.textContent = 'INVIO...';
    try {
      const { data, error } = await supabase.functions.invoke('inkme-client-registration', {
        body: { action: 'request', studio_token: studioToken, full_name: fullName, phone }
      });
      if (error) throw error;
      if (!data?.success || !data?.claim_token) throw new Error(data?.error || 'Invio non riuscito.');
      localStorage.setItem(storageKey, data.claim_token);
      form.remove();
      message.textContent = data.message || 'Richiesta inviata. Attendi l’approvazione dello studio.';
      message.style.color = '#65b987';
      void pollRegistrationClaim(studioToken, data.claim_token);
    } catch (error) {
      message.textContent = error.message || 'Invio non riuscito. Riprova.';
      button.disabled = false;
      button.textContent = 'INVIA RICHIESTA';
    }
  };
}

async function pollRegistrationClaim(studioToken, claimToken) {
  const storageKey = `inkme-registration-claim:${studioToken}`;
  const message = document.querySelector('#registration-message');
  if (!message || localStorage.getItem(storageKey) !== claimToken) return;

  try {
    const { data, error } = await supabase.functions.invoke('inkme-client-registration', {
      body: { action: 'check_claim', claim_token: claimToken }
    });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Verifica richiesta non riuscita.');

    if (data.status === 'pending') {
      message.textContent = 'Richiesta ricevuta. In attesa dell’approvazione dello studio...';
      setTimeout(() => void pollRegistrationClaim(studioToken, claimToken), 5000);
      return;
    }
    if (data.status === 'rejected') {
      message.textContent = 'La richiesta non è stata approvata. Rivolgiti allo studio.';
      localStorage.removeItem(storageKey);
      return;
    }
    if (data.status !== 'approved') throw new Error('Stato della richiesta non valido.');

    const phone = data.phone;
    const card = message.closest('.card');
    card.querySelector('h1').textContent = 'Crea la tua password';
    card.querySelector('p.muted').textContent = 'La registrazione è stata approvata. Scegli una password di almeno 8 caratteri.';
    card.querySelector('#registration-form')?.remove();
    message.insertAdjacentHTML('beforebegin', `
      <form id="registration-claim-form">
        <label class="section"><div class="muted">NUOVA PASSWORD</div>
          <input id="registration-password" type="password" minlength="8" maxlength="72" autocomplete="new-password" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
        </label>
        <label class="section"><div class="muted">CONFERMA PASSWORD</div>
          <input id="registration-password-confirm" type="password" minlength="8" maxlength="72" autocomplete="new-password" required style="width:100%;padding:14px;margin-top:8px;border-radius:8px;">
        </label>
        <button class="primary" id="registration-claim-submit" type="submit" style="width:100%;margin-top:16px;">CREA ACCOUNT</button>
      </form>
    `);
    message.textContent = 'Account approvato. Completa il primo accesso.';
    const claimForm = document.querySelector('#registration-claim-form');
    claimForm.onsubmit = async event => {
      event.preventDefault();
      const password = document.querySelector('#registration-password').value;
      const confirmation = document.querySelector('#registration-password-confirm').value;
      const button = document.querySelector('#registration-claim-submit');
      if (password.length < 8 || password.length > 72 || password !== confirmation) {
        message.textContent = password !== confirmation ? 'Le password non coincidono.' : 'La password deve contenere almeno 8 caratteri.';
        return;
      }
      button.disabled = true;
      button.textContent = 'CREAZIONE ACCOUNT...';
      try {
        const { data: result, error: claimError } = await supabase.functions.invoke('inkme-client-registration', {
          body: { action: 'claim', claim_token: claimToken, password }
        });
        if (claimError) throw claimError;
        if (!result?.success) throw new Error(result?.error || 'Creazione account non riuscita.');
        const { error: loginError } = await supabase.auth.signInWithPassword({
          email: `${phone}@login.inkme.invalid`,
          password
        });
        if (loginError) throw loginError;
        localStorage.removeItem(storageKey);
        await loadClientCard();
      } catch (error) {
        message.textContent = error.message || 'Attivazione non riuscita. Riprova.';
        button.disabled = false;
        button.textContent = 'CREA ACCOUNT';
      }
    };
  } catch (error) {
    message.textContent = error.message || 'Richiesta non verificabile.';
    if (/scaduta|già utilizzata|non valido/i.test(message.textContent)) {
      localStorage.removeItem(storageKey);
      message.insertAdjacentHTML('afterend', '<button class="secondary" id="registration-restart" type="button">RIPETI REGISTRAZIONE</button>');
      document.querySelector('#registration-restart').onclick = () => registrationView(studioToken);
      return;
    }
    setTimeout(() => void pollRegistrationClaim(studioToken, claimToken), 8000);
  }
}
function showError(message) {
  resetClientPresentation();
  app.innerHTML = `
    <div class="error">
      <div class="brand">!inkMe</div>
      <h2>Tessera non disponibile</h2>
      <p class="muted">${escapeHTML(message)}</p>
      <button class="secondary" id="back-login">Torna all'accesso</button>
    </div>
  `;

  document.querySelector('#back-login').onclick = () => authView();
}

async function loadClientCard() {
  const version = ++clientLoadVersion;
  dismissIntro();
  try {
    await loadClientCardForVersion(version);
  } catch (error) {
    if (version !== clientLoadVersion) return;
    console.error(error);
    showError('Si è verificato un errore durante il caricamento.');
  }
}

async function loadClientCardForVersion(version) {
  const { data: sessionData } = await supabase.auth.getSession();
  if (version !== clientLoadVersion) return;

  if (!sessionData.session?.user?.id) {
    authView();
    return;
  }
  const userId = sessionData.session.user.id;
  activeClientUserId = userId;
await registerPushNotifications();
  if (version !== clientLoadVersion) return;
  const [cardResult, rewardsResult] = await Promise.all([
    supabase.rpc('inkme_client_card'),
    supabase.rpc('inkme_client_rewards')
  ]);
  if (version !== clientLoadVersion) return;

 if (cardResult.error || rewardsResult.error || !cardResult.data) {
    console.error('Errore caricamento tessera:', {
      cardError: cardResult.error,
      rewardsError: rewardsResult.error,
      cardData: cardResult.data
    });

    const details =
      cardResult.error?.message ||
      rewardsResult.error?.message ||
      'Nessun cliente risulta collegato a questo account.';

    showError(details);
    return;
  }

  const client = cardResult.data;
  const rewards = rewardsResult.data || [];
  // Recupera il contesto sicuro del cliente autenticato
  const { data: clientContext, error: contextError } =
    await supabase.rpc('inkme_client_context');
  if (version !== clientLoadVersion) return;

  if (contextError || !clientContext?.customer_id) {
    console.error('Errore caricamento profilo cliente:', contextError);
    showError('Impossibile caricare il profilo cliente.');
    return;
  }

  // Recupera gli appuntamenti del cliente
  const { data: appointments, error: appointmentsError } =
    await supabase
      .from('appointments')
      .select('id, appointment_date, description, status')
      .eq('customer_id', clientContext.customer_id)
      .order('appointment_date', { ascending: true });
  if (version !== clientLoadVersion) return;

  if (appointmentsError) {
    console.error('Errore caricamento appuntamenti:', appointmentsError);
    showError('Impossibile caricare gli appuntamenti.');
    return;
  }
  const points = Number(client.points || 0);

  const available = rewards.filter(reward =>
    Number(reward.points_required) <= points
  );

  const nextRewards = rewards
    .filter(reward => Number(reward.points_required) > points)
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

  const cardUrl = `${window.location.origin}/client.html?card=${encodeURIComponent(client.public_token)}`;

  const qrImage = await QRCode.toDataURL(cardUrl, {
    width: 240,
    margin: 1
  });

  const { data: currentSession } = await supabase.auth.getSession();
  if (version !== clientLoadVersion) return;
  if (currentSession.session?.user?.id !== userId) {
    authView();
    return;
  }

  app.innerHTML = `
    <header class="header">
      <div class="brand">!inkMe</div>
      <div class="subtitle">TATTOO LOYALTY CLUB</div>
    </header>

    <main>
      <section class="card">
        <div class="eyebrow">MEMBERSHIP CARD</div>

        <h1 class="customer-name">
          ${escapeHTML(client.customer_name)}
        </h1>

        <div class="muted">LA TUA TESSERA FEDELTÀ PERSONALE</div>

        <div class="points-box">
          <div class="eyebrow">IL TUO SALDO</div>
          <div class="points-number">${points}</div>
          <div class="muted">PUNTI</div>
        </div>

        <div class="stats">
          <div>
            <div class="muted">VISITE</div>
            <span class="stat-value">${Number(client.visits || 0)}</span>
          </div>

          <div style="text-align:right">
            <div class="muted">ULTIMA VISITA</div>
            <span class="stat-value">${escapeHTML(lastVisit)}</span>
          </div>
        </div>

        <div class="qr-box">
          <img src="${qrImage}" alt="QR personale !inkMe">
          <div class="qr-caption">MOSTRA IL QR IN STUDIO</div>
        </div>
        <a class="notification-link" href="#notification-preferences">Gestisci le mie notifiche</a>
      </section>

      <section class="section">
        <div class="eyebrow">IL TUO PERCORSO</div>
        <h2>Prossimo obiettivo</h2>

        <p class="muted">
          ${nextReward
            ? `${escapeHTML(progressText)} · ${escapeHTML(nextReward.reward_name)}`
            : escapeHTML(progressText)}
        </p>

        <div class="progress-track">
          <div class="progress-fill" style="width:${progress}%"></div>
        </div>
      </section>

      <section class="section">
        <div class="eyebrow">LE TUE RICOMPENSE</div>
        <h2>Premi sbloccati</h2>

        ${available.length
          ? available.map(reward => `
              <div class="reward unlocked">
                <div class="reward-icon">◇</div>
                <div class="reward-info">
                  <strong>${escapeHTML(reward.reward_name)}</strong>
                  <div class="reward-points">
                    ${Number(reward.points_required)} punti
                  </div>
                </div>
                <span class="reward-icon">✓</span>
              </div>
            `).join('')
          : '<p class="muted">Non hai ancora sbloccato premi.</p>'
        }
      </section>

      <section class="section">
        <div class="eyebrow">CONTINUA A COLLEZIONARE</div>
        <h2>Prossime ricompense</h2>

        ${nextRewards.length
          ? nextRewards.map(reward => `
              <div class="reward">
                <div class="reward-icon">◇</div>
                <div class="reward-info">
                  <strong>${escapeHTML(reward.reward_name)}</strong>
                  <div class="reward-points">
                    ${Number(reward.points_required)} punti
                  </div>
                </div>
                <span class="reward-distance">
                  ${Math.max(0, Number(reward.points_required) - points)} pt
                </span>
              </div>
            `).join('')
          : '<p class="muted">Hai raggiunto tutti gli obiettivi!</p>'
        }
      </section>

      <section class="section">
        <div class="eyebrow">IL TUO STUDIO</div>
        <h2>I miei appuntamenti</h2>

        ${appointments.length
          ? appointments.map(appointment => {
              const date = new Date(appointment.appointment_date);
              return `
                <div class="reward">
                  <div class="reward-icon">◇</div>
                  <div class="reward-info">
                    <strong>
                      ${date.toLocaleDateString('it-IT', {
                        day: '2-digit',
                        month: 'long',
                        year: 'numeric'
                      })}
                    </strong>

                    <div class="reward-points">
                      ${date.toLocaleTimeString('it-IT', {
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </div>

                    ${appointment.description
                      ? `<div class="muted">${escapeHTML(appointment.description)}</div>`
                      : ''}
                  </div>

                  <span class="reward-distance">
                    ${escapeHTML(appointment.status || 'Confermato')}
                  </span>
                </div>
              `;
            }).join('')
          : '<p class="muted">Non hai appuntamenti registrati.</p>'
        }
      </section>

      <section class="section" id="notification-preferences" tabindex="-1" aria-labelledby="notification-heading">
        <div class="eyebrow">PERSONALIZZA LA TUA ESPERIENZA</div>
        <h2 id="notification-heading">Le mie notifiche</h2>

        <label class="reward notification-option" for="service-notifications">
          <span class="reward-info">
            <strong>Notifiche di servizio</strong>
            <span class="muted">
              Aggiornamenti e promemoria relativi ai tuoi appuntamenti.
            </span>
          </span>
          <input
            type="checkbox"
            id="service-notifications"
            ${clientContext.service_notifications === true ? 'checked' : ''}
          >
        </label>

        <label class="reward notification-option" for="marketing-consent">
          <span class="reward-info">
            <strong>Novità e promozioni</strong>
            <span class="muted">
              Comunicazioni promozionali e iniziative !inkMe.
            </span>
          </span>
          <input
            type="checkbox"
            id="marketing-consent"
            ${clientContext.marketing_consent === true ? 'checked' : ''}
          >
        </label>

        <p class="muted preferences-message" id="preferences-message" role="status" aria-live="polite"></p>
      </section>

      <section class="section" aria-labelledby="presentation-heading">
        <div class="eyebrow">AREA PERSONALE</div>
        <h2 id="presentation-heading">Presentazione InkMe</h2>
        <button type="button" class="intro-replay" id="replay-intro">RIVEDI PRESENTAZIONE</button>
      </section>
    </main>

    <footer class="footer">
      !inkMe · TATTOO LOYALTY CLUB
      <button class="secondary" id="logout"
        style="display:block;width:100%;margin-top:18px;">
        Esci dall'account
      </button>
    </footer>
  `;

  document.querySelector('#logout').onclick = async () => {
    const button = document.querySelector('#logout');
    button.disabled = true;
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      authView();
    } catch (error) {
      console.error('Errore durante il logout:', error);
      button.disabled = false;
      const message = document.querySelector('#preferences-message');
      message.textContent = 'Impossibile uscire dall’account. Riprova.';
    }
  };

  document.querySelector('#replay-intro').onclick = () => {
    showIntro(clientContext.customer_id, userId, true);
  };

  const serviceInput = document.querySelector('#service-notifications');
  const marketingInput = document.querySelector('#marketing-consent');
  const preferencesMessage = document.querySelector('#preferences-message');
  let savedPreferences = {
    service_notifications: serviceInput.checked,
    marketing_consent: marketingInput.checked
  };

  const savePreferences = async () => {
    const preferences = {
      service_notifications: serviceInput.checked,
      marketing_consent: marketingInput.checked
    };
    serviceInput.disabled = true;
    marketingInput.disabled = true;
    preferencesMessage.dataset.state = 'saving';
    preferencesMessage.textContent = 'Salvataggio delle preferenze in corso…';

    try {
      const customerId = clientContext.customer_id;
      const studioId = clientContext.studio_id;
      if (!customerId || !studioId) {
        throw new Error('Contesto cliente incompleto: ID cliente o studio mancante.');
      }

      const { error } = await supabase.from('customer_notification_preferences')
        .upsert({
          studio_id: studioId,
          customer_id: customerId,
          ...preferences,
          consent_updated_at: new Date().toISOString()
        }, { onConflict: 'customer_id' });

      if (error) throw error;
      savedPreferences = preferences;
      preferencesMessage.dataset.state = 'success';
      preferencesMessage.textContent = 'Preferenze salvate.';
    } catch (error) {
      console.error('Errore salvataggio preferenze:', error);
      serviceInput.checked = savedPreferences.service_notifications;
      marketingInput.checked = savedPreferences.marketing_consent;
      preferencesMessage.dataset.state = 'error';
      preferencesMessage.textContent = 'Salvataggio non riuscito. Le preferenze precedenti sono state ripristinate. Riprova.';
    } finally {
      serviceInput.disabled = false;
      marketingInput.disabled = false;
    }
  };

  serviceInput.onchange = savePreferences;
  marketingInput.onchange = savePreferences;

  if (!hasCompletedIntro(clientContext.customer_id)) {
    showIntro(clientContext.customer_id, userId);
  }
}

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') {
    authView();
  } else if (event === 'SIGNED_IN' && activeClientUserId &&
             session?.user?.id !== activeClientUserId) {
    resetClientPresentation();
    app.innerHTML = '<div class="loading">!inkMe</div>';
    // Let the auth callback finish before starting another load.
    setTimeout(() => loadClientCard(), 0);
  }
});

function handleRegistrationUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const allowedHosts = new Set([
      'inkme-fidelity-gpmy.netlify.app',
      window.location.host
    ]);
    if (!allowedHosts.has(url.host) || !url.pathname.endsWith('/client.html')) return false;
    if (url.searchParams.get('studioRecovery') === '1') { studioPasswordRecoveryView(); return true; }
    const recoveryToken = url.searchParams.get('recover');
    if (recoveryToken) { passwordRecoveryView(recoveryToken); return true; }
    const token = url.searchParams.get('join');
    if (!token) return false;
    registrationView(token);
    return true;
  } catch {
    return false;
  }
}

async function bootstrapClient() {
  initializeInkMeLiveUpdates('client');
  let openedFromRegistrationLink = handleRegistrationUrl(window.location.href);

  if (Capacitor.isNativePlatform()) {
    try {
      await App.addListener('appUrlOpen', event => {
        handleRegistrationUrl(event.url);
      });
      const launch = await App.getLaunchUrl();
      if (launch?.url) openedFromRegistrationLink =
        handleRegistrationUrl(launch.url) || openedFromRegistrationLink;
    } catch (error) {
      console.error('Deep link InkMe non disponibile:', error);
    }
  }

  if (!openedFromRegistrationLink) loadClientCard();
}

bootstrapClient();
