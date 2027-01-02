# Moduli InkMe Studio

## Stato

L’Agenda usa la tabella esistente `appointments`. Le date vengono mostrate e
inviate nel fuso Europe/Rome. Una nuova seduta parte come richiesta. Gli orari
ambigui o inesistenti nel cambio dell’ora devono essere scelti nuovamente.
La migrazione versionata
20270102094012_studio_agenda_integrity.sql è stata applicata al progetto
Supabase remoto. Aggiunge durata, note e progetto, valida il cliente rispetto
allo studio e serializza il controllo delle sovrapposizioni confermate. Gli
appuntamenti storici senza durata restano validi e vengono trattati in modo
prudenziale dal controllo degli incroci.

Pagamenti e consensi sono collegati all’Agenda tramite una sezione espandibile.
L’interfaccia carica gli archivi solo quando viene aperta. La migrazione
20270102094030_studio_records_secure_schema.sql è stata applicata a Supabase:
crea tabelle, RLS, vincoli relazionali e operazioni transazionali con verifica
del proprietario. Il frontend è già collegato a queste operazioni. Restano da
eseguire prove funzionali autenticate dall’app Studio prima di considerare i
flussi verificati sul dispositivo.

## Agenda

La UI Studio usa la tabella `appointments` esistente. La migrazione remota
aggiunge `duration_minutes`, `notes`, `project_id` e `project_name`.
Il trigger impedisce sovrapposizioni tra sedute confermate, serializza i
controlli per Studio e verifica che il cliente appartenga allo Studio.
Gli appuntamenti storici senza durata restano compatibili; per il controllo
delle sovrapposizioni sono trattati prudenzialmente come occupazioni di
24 ore. Gli aggiornamenti che non modificano la pianificazione non rivalutano
gli incroci storici.

## Contratto di persistenza attivo

Le letture previste sono `studio_billing_accounts`, `studio_payment_entries`,
`studio_consent_templates` e `studio_consents`. Il frontend si aspetta
identificativi studio, cliente e appuntamento, totale in centesimi e voci di
pagamento con data, metodo, importo e riferimento all’eventuale rettifica.
Le rettifiche sono nuove voci, senza cancellare la transazione originale.

Le operazioni applicative disponibili sul backend sono

- `inkme_studio_set_payment_total`
- `inkme_studio_record_payment`
- `inkme_studio_reverse_payment`
- `inkme_studio_save_consent_template`
- `inkme_studio_sign_consent`

Le firme degli argomenti sono in `src/studio-records.js`. Le operazioni sono
presenti sul backend remoto. Il contratto applica gestione atomica del residuo
e degli identificativi di operazione, rettifiche non distruttive e versioni dei
documenti conservate integralmente. Le letture sono limitate al proprietario
dello Studio; le scritture passano da RPC che verificano il proprietario e
l'appuntamento. Le migrazioni precedenti con timestamp 20261229 e 20261231
sono proposte storiche; la versione applicata e tracciata per il backend è
quella con timestamp 20270102. Le bozze in `supabase/drafts/` restano documenti storici non applicabili:
entrambe interrompono intenzionalmente l’esecuzione. Usare come base di
revisione le migrazioni versionate, non le bozze.
Non applicare la sola migrazione Agenda
aspettandosi che crei gli archivi di pagamento o consenso.

L’ordine previsto, dopo il completamento e la verifica indipendente dello
schema e degli accessi, è Agenda, archivi Studio, operazioni applicative.
Non usare direttamente le bozze come migrazioni di produzione.

Il modello di consenso parte vuoto e richiede revisione professionale. Il modulo
raccoglie testo, risposte e firma grafica. Una firma grafica semplice non viene
presentata come firma elettronica qualificata o avanzata. L’ora fornita dal
dispositivo non costituisce una marca temporale affidabile.

## Registrazione Client tramite QR

La migrazione `20261231210000_client_registration_qr.sql` aggiunge un token
pubblico permanente per ogni Studio e la coda privata
`studio_registration_requests`. Il QR apre `client.html?join=...` e raccoglie
nome, cognome e telefono. L'invio crea soltanto una richiesta in attesa:
non crea un utente Auth e non abilita l'accesso.

La Edge Function `inkme-client-registration` gestisce invio pubblico,
limitazione delle richieste, lettura della coda, approvazione e rifiuto.
L'approvazione verifica il proprietario dello Studio, collega un cliente
esistente non attivato con lo stesso numero oppure crea una nuova tessera.
Dopo l'approvazione, Studio genera il normale codice temporaneo di attivazione
tramite `inkme-client-auth`; il cliente sceglie la propria password nel flusso
di primo accesso già esistente. Nessuna password viene raccolta o conservata
durante la richiesta QR.

La migrazione e la nuova Edge Function sono presenti nel branch di recupero.
NON sono state applicate/deployate su Supabase. Il QR e il flusso non saranno
operativi finché la migrazione non sarà applicata e la funzione non sarà
distribuita. Verificare anche la politica di conservazione delle richieste
rifiutate e i limiti anti-abuso prima della pubblicazione.

## Verifiche locali

Eseguire `node --test tests/studio-*.test.js` e
`npx vite build --config vite.studio.config.js`. I test usano dati simulati.
Le operazioni su un database reale e la verifica su Samsung restano da eseguire
in un ambiente autorizzato.
