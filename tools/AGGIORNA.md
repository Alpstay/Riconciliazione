# Aggiornamento dei pagamenti Slope (La Scatola → pagamenti.json)

Procedura per l'attività pianificata che due volte al giorno (6:37 e 11:37) rigenera `pagamenti.json`, il file che la pagina usa per il confronto. Stesso schema di WelcomeHartmann e ColazioniSAS. La **password dei dati** NON è nel repository (è pubblico): viene data nel testo dell'attività pianificata, come variabile `RICONCILIAZIONE_PASSWORD`.

## Regole

- Gli ID ricevuti da La Scatola non si modificano mai: si copiano identici. Il programma li ricontrolla (riga `ATTENZIONE`).
- Nomi degli ospiti e importi dei singoli pagamenti non si stampano, non si riassumono e non si scrivono in chiaro in nessun file del repository: vivono solo in file dello scratchpad e, cifrati, in `pagamenti.json`.
- Si pubblicano solo `pagamenti.json` e `stato-pagamenti.txt`. Non modificare `index.html`, `js/`, `src/`, `tools/`.
- Se La Scatola non risponde o il programma risponde `ERRORE`: **non pubblicare** `pagamenti.json` (si può pubblicare solo `stato-pagamenti.txt`). La pagina continua con l'ultimo file riuscito e avvisa quando i dati sono vecchi.

## Dati

- `G` = oggi nel fuso Europe/Rome (AAAA-MM-GG); `D` = `G` − 63 giorni.
- Strutture: Acadia `11111111-1111-4111-8111-111111111111`, Hartmann `22222222-2222-4222-8222-222222222222`, Saslong `33333333-3333-4333-8333-333333333333`.

## Passi

1. **Pagamenti**: `query_curated_view` su `curated_payment_orders` con filtri `date gte D`, `method in ["CREDIT_CARD","BANK_TRANSFER"]`, `limit 500`; segui `next_cursor` con gli stessi filtri fino a quando `page.truncated` è false (con centinaia di pagamenti sono più pagine). Ogni pagina in un file di una cartella di lavoro FUORI dal repository (es. /tmp/scatola) (se il sistema salva la risposta su file perché grande, usa quel file così com'è).
   - Le pagine sono di circa 165 righe: per 900 pagamenti servono 6 letture. Ogni risposta va in un file: se il sistema la salva da solo (risposta grande) copia quel file così com'è; se arriva inline (di solito l'ultima pagina, più corta) NON ricopiarla a mano: rifai la lettura con gli stessi filtri e `order_by: [{"field":"date","direction":"desc"}]` e salva la prima pagina (è grande, il sistema la salva su file e contiene i pagamenti più recenti). Le righe doppie vengono scartate dal programma.
1b. **Conteggio di controllo**: `query_curated_view` su `curated_payment_orders` con gli STESSI filtri del passo 1 e `aggregates: [{"field":"amount","op":"count"},{"field":"amount","op":"sum"}]`. Salva la risposta in un file della stessa cartella. Il programma confronta righe e somma al centesimo e non pubblica se manca anche un solo pagamento: in quel caso torna al passo 1 e leggi TUTTE le pagine (ogni risposta con `page.truncated: true` ha un `next_cursor` da seguire, anche più volte).
2. **Saldi aperti**: `query_curated_view` su `curated_order_balances` con filtro `open_balance gt 0`, `limit 500`; segui `next_cursor`. Un file per pagina.
2c. **Caparre** (per la pagina «Caparre»; le risposte vanno nella sottocartella `caparre/` della cartella di lavoro, es. /tmp/scatola/caparre, mai insieme ai pagamenti):
   1. `node tools/feed.mjs caparre-inizio` stampa righe `ARGOMENTI {…}`: documenti fiscali a settimane dal 1° del mese scorso, il loro conteggio, le caparre aperte, il loro conteggio e le caparre in sospeso. Per ognuna chiama `query_curated_view` con esattamente quegli argomenti e salva ogni risposta in `caparre/`; dove `page.truncated` è true segui `next_cursor` con gli stessi argomenti (un file per pagina).
   2. `node tools/feed.mjs caparre-documenti /tmp/scatola/caparre` stampa le letture dei pagamenti collegati ai documenti: eseguile tutte, una risposta per file in `caparre/`.
   3. `node tools/feed.mjs caparre-ordini /tmp/scatola/caparre` stampa le letture che collegano le caparre alle prenotazioni: eseguile tutte, una risposta per file in `caparre/`.
   - Se La Scatola rifiuta una lettura ripetila (anche dopo qualche secondo). Se le caparre non si riescono a completare, cancella la cartella `caparre/` e prosegui: `pagamenti.json` esce senza caparre e la pagina lo segnala. Il programma confronta documenti e caparre aperte con i conteggi e non include caparre incomplete.
3. **Numeri d'ordine e intestatari**: `node tools/feed.mjs ordini <cartella scratchpad>` (legge da sola anche la sottocartella `caparre/`) stampa righe `ARGOMENTI {…}`: per ognuna chiama `query_curated_view` con esattamente quegli argomenti (viste `curated_order_balances` e `curated_reservation_contacts`, filtro `order_id in […]`) e salva ogni risposta in un file dello scratchpad. Le risposte degli intestatari contengono dati personali: non mostrarle.
4. **Crea il file**: `RICONCILIAZIONE_PASSWORD=… node tools/feed.mjs pagamenti <cartella scratchpad>` (include da solo le caparre di `caparre/`). Deve rispondere `OK pagamenti.json: N pagamenti, M saldi aperti, …, K caparre (documenti dal …)`; una riga `ATTENZIONE caparre non incluse` non blocca la pubblicazione.
5. **Controllo**: `RICONCILIAZIONE_PASSWORD=… node tools/feed.mjs controlla pagamenti.json` deve rispondere `OK`.
6. **Pubblica** (dalla cartella del repository): `git config user.name "Alpstay riconciliazione"; git config user.email "272578589+Alpstay@users.noreply.github.com"; bash tools/github-commit.sh "Pagamenti Slope $(TZ=Europe/Rome date '+%Y-%m-%d %H:%M')" pagamenti.json stato-pagamenti.txt`.
7. **Riepilogo** dell'attività: solo i conteggi stampati dal programma e l'esito della pubblicazione.

## In futuro: senza attività pianificata

Quando l'amministratore della Scatola assegnerà un `client_id` OAuth per GitHub (come per WelcomeHartmann, `tools/GITHUB.md` di quel repository), gli stessi passi potranno girare in un workflow GitHub Actions orario, senza Claude.
