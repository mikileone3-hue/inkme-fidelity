import QRCode from 'qrcode';
import { supabase } from './supabase.js';
 
const app = document.querySelector('#client-app');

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

function authView(mode = 'login') {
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

        <button class="secondary" id="switch-mode"
          style="width:100%;margin-top:12px;">
          ${activation
            ? 'Hai già attivato il tuo account? Accedi'
            : 'Primo accesso? Attiva il tuo account'}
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
    authView(activation ? 'login' : 'activate');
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

function showError(message) {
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
  const { data: sessionData } = await supabase.auth.getSession();

  if (!sessionData.session) {
    authView();
    return;
  }

  const [cardResult, rewardsResult] = await Promise.all([
    supabase.rpc('inkme_client_card'),
    supabase.rpc('inkme_client_rewards')
  ]);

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
    await supabase.auth.signOut();
    authView();
  };
}

loadClientCard().catch(error => {
  console.error(error);
  showError('Si è verificato un errore durante il caricamento.');
});
