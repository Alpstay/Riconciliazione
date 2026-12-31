# Hobex SFTP → hobex.json

Il workflow `.github/workflows/hobex-sftp.yml` scarica ogni giorno (7:20 e 13:20 ora italiana) i CSV Hobex degli ultimi 62 giorni, li cifra in `hobex.json` e li pubblica. La pagina li carica da sola dopo la password. I CSV nuovi vanno anche nell'archivio storico `archivio/` (`tools/archivio.mjs hobex`), che non si cancella mai.

## Segreti (Settings → Secrets and variables → Actions)

| Segreto | Obbligatorio | Valore |
|---|---|---|
| `RICONCILIAZIONE_PASSWORD` | sì | password dei dati (la stessa della pagina, almeno 10 caratteri) |
| `HOBEX_SFTP_HOST` | sì | indirizzo del server SFTP comunicato da Hobex |
| `HOBEX_SFTP_USER` | sì | utente SFTP |
| `HOBEX_SFTP_KEY` | uno dei due | chiave privata SSH (testo completo, da `-----BEGIN` a `-----END`) |
| `HOBEX_SFTP_PASSWORD` | uno dei due | password SFTP, se Hobex non usa la chiave |
| `HOBEX_SFTP_PORT` | no | porta, se diversa da 22 |
| `HOBEX_SFTP_DIR` | no | cartella dei file sul server (es. `/out`), se non è quella iniziale |
| `HOBEX_SFTP_KNOWN_HOSTS` | consigliato | impronta del server: riga che dà `ssh-keyscan -p PORTA HOST` (verificala con Hobex) |

## Da chiedere a Hobex prima di attivarlo

1. **Indirizzi IP**: se il server SFTP accetta solo IP autorizzati, i server di GitHub non hanno un IP fisso e la connessione viene rifiutata. In quel caso serve un'alternativa: un piccolo server con IP fisso, oppure che Hobex autorizzi l'accesso con chiave SSH senza filtro IP.
2. **Nomi e cartella dei file**: il programma prende tutti i `.csv` della cartella; Turnover, Settlement e SUM vengono riconosciuti dalle intestazioni.
3. **Formato originale**: i file non devono passare da Excel (nei file di esempio il campo `Reference` è diventato `1,23E+11`).

## Prova

Actions → «Hobex SFTP» → «Run workflow». In `stato-hobex.txt` compare l'esito: «pubblicato · N file dal … al …» oppure il motivo del mancato aggiornamento. Se l'aggiornamento non riesce, la pagina continua con l'ultimo `hobex.json` buono e mostra la data.
