# Riconciliazione pagamenti Alpstay

Controllo **al centesimo** che tutti i soldi incassati davvero siano registrati su Slope, e che ogni pagamento su Slope sia arrivato.

Pagina: `https://alpstay.github.io/Riconciliazione/` (dopo aver attivato GitHub Pages, vedi sotto).

- **Incassi reali**: POS Hobex (CSV dal server SFTP, scaricati da soli ogni giorno), estratti conto e pagamenti Hogast (caricati a mano).
- **Archivio storico**: ogni file Hobex, estratto conto e Hogast si conserva per sempre, cifrato, nella cartella `archivio/` (vedi sotto).
- **Slope**: pagamenti degli ultimi 62 giorni e saldi aperti, da La Scatola, aggiornati due volte al giorno.
- **Controllo pagamenti**: una riga per incasso o pagamento, con stato (OK solo se l'importo coincide al centesimo) e guida passo per passo su ogni anomalia.
- **Caparre**: caparre fiscalizzate (defalcate) per giorno del documento e struttura, e caparre aperte a una data, con Excel. Su GitHub dal 1° del mese scorso (nel file `pagamenti.json`), su claude.ai qualsiasi periodo.
- **Quadratura giornaliera**: POS contro carte su Slope, per giorno e struttura; la differenza deve essere 0,00 €.
- **Accrediti Hobex**: lordo, disagio, commissione, IVA e netto per bonifico, verificati contro il file SUM, il contratto e l'estratto conto.
- **Impostazioni**: terminali POS (TID), strutture e reparti, conti bancari, contratti Hogast, commissioni Hobex, regole, backup.
- Export Excel con 6 fogli.

Sorgente TypeScript in `src/`, compilato in `js/` con `npm run build`. Test: `npm test`.
La stessa pagina funziona anche come artefatto su claude.ai: lì legge La Scatola direttamente dal connettore.

## Messa in funzione

1. **Repository**: carica tutti i file di questa cartella nel repository `Alpstay/Riconciliazione` (pubblico, come gli altri).
2. **GitHub Pages**: Settings → Pages → Source «Deploy from a branch», branch `main`, cartella `/ (root)`.
3. **Password dei dati**: scegli una password lunga (almeno 10 caratteri) per l'amministrazione. Settings → Secrets and variables → Actions → New repository secret: `RICONCILIAZIONE_PASSWORD`. È la stessa che lo staff scrive nella pagina. Non va mai scritta in un file del repository.
4. **Hobex SFTP**: aggiungi i segreti descritti in `tools/SFTP.md`, poi Actions → «Hobex SFTP» → «Run workflow» per la prima prova.
5. **Slope**: crea l'attività pianificata oraria con la procedura `tools/AGGIORNA.md`.
6. **Impostazioni**: apri la pagina, registra terminali POS, conti, contratti Hogast e commissioni, salva, poi Backup → «Crea impostazioni.json» e caricalo nel repository: così valgono per tutti i computer.

## Archivio storico (non si cancella)

I dati di Hobex, degli estratti conto e di Hogast restano archiviati per sempre nella cartella `archivio/` del repository: per ogni file c'è l'originale così com'è (si può riscaricare come prova) e le righe lette.

- **File caricati a mano** (Carica file): la pagina li mette in coda nel riquadro «Archivio storico». «Scarica il file d'archivio» crea `archivio-AAAA-MM-GG_HHMM_….json`, cifrato con la password dei dati: caricalo nel repository nella cartella `archivio/` (Add file → Upload files). Un file già archiviato (stesso contenuto) non torna in coda.
- **Hobex SFTP**: il workflow archivia da solo i CSV nuovi a ogni scaricamento. `hobex.json` resta la finestra degli ultimi 62 giorni, l'archivio tiene tutto.
- **Protezione**: a ogni modifica della cartella il workflow «Archivio» rifà `archivio/indice.json` e rimette identico ogni file d'archivio cancellato o modificato, ripreso dalla storia git. «Svuota» e «×» nella pagina tolgono i file solo dalla schermata.
- **Rileggere lo storico**: sulla pagina GitHub, dopo la password, scegli il periodo e premi «Carica dall'archivio il periodo scelto»; accanto a ogni file c'è «Scarica l'originale».
- Strumenti: `node tools/archivio.mjs indice | proteggi | hobex <cartella> | controlla <file>`.

## Sicurezza

- Il repository è pubblico. In chiaro ci sono solo date, conteggi e ora di aggiornamento. Pagamenti, nomi degli ospiti, transazioni Hobex, archivio e impostazioni (IBAN, TID) sono in `pagamenti.json`, `hobex.json`, `archivio/` e `impostazioni.json` cifrati con AES-256-GCM. La chiave deriva dalla password con PBKDF2-SHA256 a 600 000 iterazioni, stesso schema di WelcomeHartmann e ColazioniSAS.
- `index.html` ha una Content-Security-Policy: la pagina scarica dati solo dal proprio sito, quindi password e dati non possono essere inviati altrove. Script esterni ammessi solo da cdnjs (libreria Excel SheetJS 0.18.5).
- Nel browser restano la password (se si spunta «Ricorda»), le impostazioni salvate e le righe verificate. «Dimentica la password su questo computer» è in Backup.
- I workflow usano azioni fissate a un commit preciso perché hanno accesso ai segreti; gli script non stampano mai credenziali o dati degli ospiti.
- Gli ID di Slope (payment_id, order_id, property_id) si copiano identici: `tools/feed.mjs` lo ricontrolla prima di pubblicare.

## File

| File | Cosa contiene | Chi lo aggiorna |
|---|---|---|
| `index.html`, `js/` | la pagina | `npm run build` |
| `pagamenti.json` | pagamenti Slope 62 giorni + saldi aperti (cifrato) | attività pianificata oraria (`tools/AGGIORNA.md`) |
| `hobex.json` | CSV Hobex 62 giorni (cifrato) | workflow «Hobex SFTP» due volte al giorno |
| `impostazioni.json` | anagrafiche e righe verificate (cifrato) | Backup → «Crea impostazioni.json», caricato a mano |
| `archivio/archivio-*.json` | archivio storico Hobex, estratti conto, Hogast: originali e righe (cifrato, mai cancellato) | pagina (Scarica il file d'archivio) e workflow «Hobex SFTP» |
| `archivio/indice.json` | elenco dei file d'archivio: fonte, date, righe, impronta (senza dati) | workflow «Archivio» |
| `stato-*.txt` | esito dell'ultimo aggiornamento (senza dati) | gli stessi aggiornamenti |
