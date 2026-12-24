# Studio Loyalty PWA

Prototipo installabile su iOS e Android per tessera fedeltà, clienti, QR, punti, premi e agenda.

## Avvio locale
1. Installare Node.js 20 o superiore.
2. Nella cartella del progetto eseguire `npm install`.
3. Eseguire `npm run dev` e aprire l'indirizzo mostrato.
4. Per pubblicare: `npm run build`, poi distribuire la cartella `dist` su un hosting HTTPS.

## Installazione
- Android: aprire il sito HTTPS in Chrome e scegliere “Installa app” / “Aggiungi a schermata Home”.
- iPhone: aprire il sito in Safari, Condividi → Aggiungi alla schermata Home.
- La scansione QR richiede HTTPS e il permesso fotocamera.

## Stato e limiti di questa prima versione
Questa è una base MVP dimostrativa: i dati vengono salvati nel browser del dispositivo tramite localStorage. Non sono ancora condivisi tra telefoni o utenti diversi. Il profilo cliente nell'anteprima è un profilo demo. Per l'uso reale servono backend, autenticazione, database condiviso, regole di accesso, backup e servizio notifiche. Le notifiche push su iPhone richiedono iOS 16.4 o successivo, installazione alla schermata Home e consenso.

## Backend consigliato
Supabase (Postgres + Auth + Row Level Security). Prima di attivare dati reali, configurare un progetto Supabase e applicare uno schema con tabelle `profiles`, `clients`, `loyalty_transactions`, `rewards`, `redemptions`, `appointments`, `notification_preferences`. Non inserire dati personali reali in questa demo locale.
