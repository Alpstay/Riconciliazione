// Guida passo per passo per ogni anomalia: cosa aprire, cosa controllare, come correggere su Slope.
// I passi usano i dati concreti della riga (importi al centesimo, data, ora, terminale, ospite).

import { cent } from "./parse.js";
import { fmtG, terminale } from "./match.js";
import type { Impostazioni, Incasso, PagamentoSlope, RigaControllo } from "./types.js";

export type AzionePasso =
  | { tipo: "cercaSaldo"; importo: number; propertyId?: string }
  | { tipo: "vai"; hash: string; etichetta: string }
  | { tipo: "aggiungiTerminale"; tid: string }
  | { tipo: "escludiParola" ; testo: string }
  | { tipo: "rileggi" };

export interface Passo { testo: string; azione?: AzionePasso }
export interface Guida { titolo: string; passi: Passo[] }

const euro = (n: number): string => n.toLocaleString("it-IT", { style: "currency", currency: "EUR" });
const ora = (m: number | null): string => (m === null ? "" : ` alle ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const metodoIt = (m: string): string => ({ CREDIT_CARD: "Carta di credito", BANK_TRANSFER: "Bonifico", PAYPAL: "PayPal", CASH: "Contanti" })[m] ?? m;
const tipoIt = (t: string): string => (t === "EARNEST" ? "caparra" : t === "BALANCE" ? "saldo" : t);

const RILEGGI: Passo = {
  testo: "Quando hai corretto su Slope, aspetta 2–3 minuti (La Scatola si aggiorna da sola) e premi «Rileggi Slope»: la riga deve diventare OK al centesimo.",
  azione: { tipo: "rileggi" },
};

function descriviIncasso(i: Incasso): string {
  if (i.fonte === "HOBEX") return `transazione POS del ${fmtG(i.giorno)}${ora(i.minuti)}, terminale ${i.tid}, ${i.circuito}, ${euro(i.lordo)}`;
  return `${i.fonte === "BANCA" ? "accredito in banca" : "pagamento Hogast"} del ${fmtG(i.giorno)} di ${euro(i.lordo)} («${i.descrizione}»)`;
}

function descriviSlope(s: PagamentoSlope, nome: (id: string) => string): string {
  return `${tipoIt(s.tipo)} di ${euro(s.importo)} del ${fmtG(s.giorno)}${ora(s.minuti)} – ${metodoIt(s.metodo)} – ${nome(s.propertyId)}${s.numeroPrenotazione ? `, prenotazione #${s.numeroPrenotazione}` : ""}${s.ospite ? `, ${s.ospite}` : ""}`;
}

/** Come trovare su Slope un pagamento che non è legato a una prenotazione. */
function passoTrovaSuSlope(s: PagamentoSlope, nome: (id: string) => string): Passo | null {
  if (s.orderId) return null;
  return { testo: `Come trovarlo su Slope: questo pagamento non è collegato a nessuna prenotazione né a un documento fiscale, quindi non compare nella scheda di una prenotazione. Cercalo nell'elenco dei pagamenti di ${nome(s.propertyId)} del ${fmtG(s.giorno)}${ora(s.minuti)}, ${tipoIt(s.tipo)} di ${euro(s.importo)} con ${metodoIt(s.metodo)}. Codice del pagamento: ${s.paymentId.slice(0, 8)}… Di solito è una caparra registrata senza collegarla alla prenotazione: collegala alla prenotazione giusta, così compare anche il nome dell'ospite.` };
}

export function guidaRiga(r: RigaControllo, imp: Impostazioni, nome: (id: string) => string): Guida | null {
  const i = r.incassi[0];
  const s = r.slope[0];
  const totInc = cent(r.incassi.reduce((a, x) => a + x.lordo, 0));

  switch (r.stato) {
    case "OK":
    case "ESCLUSO":
    case "RIMBORSATO":
    case "PREAUT_CHIUSA":
      return null;

    case "RIMBORSO_DA_REGISTRARE": {
      const rimb = r.incassi.filter((x) => x.operazione === "STORNO");
      const totRimb = cent(rimb.reduce((a, x) => a + x.lordo, 0));
      const passi: Passo[] = [
        { testo: `Dato certo: al POS è stato fatto un rimborso (Reversal) di ${euro(totRimb)}${rimb[0] ? ` il ${fmtG(rimb[0].giorno)}${ora(rimb[0].minuti)}, terminale ${rimb[0].tid}${rimb[0].pan ? `, carta ${rimb[0].pan}` : ""}` : ""}. Il denaro è tornato al cliente.` },
      ];
      if (s) {
        passi.push({ testo: `Su Slope il pagamento collegato risulta ancora incassato: ${descriviSlope(s, nome)}.` });
        const trova = passoTrovaSuSlope(s, nome);
        if (trova) passi.push(trova);
        passi.push({ testo: `Apri quel pagamento su Slope e registra il rimborso di ${euro(totRimb)} (o annulla il pagamento se era un errore di battitura). Se il rimborso serve a correggere un importo sbagliato, controlla che resti registrato l'importo giusto.` });
      } else {
        passi.push({ testo: "La vendita originale non è nei file caricati: di solito è di un giorno precedente al periodo scelto. Allarga il periodo al passo 2 di «Carica file» per vederla." });
        passi.push({ testo: `Su Slope cerca il pagamento con carta di ${euro(totRimb)} di quel cliente e verifica che il rimborso sia registrato.` });
      }
      passi.push(RILEGGI);
      return { titolo: `Registrare su Slope il rimborso di ${euro(totRimb)}`, passi };
    }

    case "PREAUT_APERTA":
      return {
        titolo: `Preautorizzazione aperta di ${euro(i.lordo)}`,
        passi: [
          { testo: `Dato certo: il ${fmtG(i.giorno)}${ora(i.minuti)} al terminale ${i.tid} è stata fatta una preautorizzazione (Pre-Auth) di ${euro(i.lordo)}${i.pan ? ` sulla carta ${i.pan}` : ""}. L'importo è solo bloccato sulla carta del cliente: NON è ancora un incasso.` },
          { testo: "Su Slope non va registrato come pagamento finché non è incassato (Capture). Se su Slope l'hai già registrato come pagamento con carta, la riga compare come «Carta senza riscontro»: lasciala finché la preautorizzazione non viene incassata." },
          { testo: "Se il cliente è partito o il servizio è stato pagato: fai il Capture dal terminale per l'importo dovuto. Al prossimo controllo comparirà come «Preautorizzazione incassata» e verrà confrontata con Slope." },
          { testo: "Se non serve più (garanzia non usata): fai la restituzione (Pre-Auth Reversal) dal terminale, così l'importo viene sbloccato al cliente." },
          { testo: "Attenzione: le preautorizzazioni scadono dopo alcuni giorni (dipende dal circuito). Una preautorizzazione vecchia potrebbe non essere più incassabile: in quel caso chiedi al cliente un nuovo pagamento." },
        ],
      };

    case "MANCA_SU_SLOPE": {
      const passi: Passo[] = [];
      if (i.fonte === "HOBEX" && !terminale(imp, i.tid)) {
        passi.push({ testo: `Il terminale ${i.tid} non è registrato. Registralo e indica a quale struttura o ristorante appartiene: se è la cassa di un ristorante esterno, la transazione verrà esclusa da sola.`, azione: { tipo: "aggiungiTerminale", tid: i.tid ?? "" } });
      }
      passi.push({ testo: `Dato certo: ${descriviIncasso(i)}. Su Slope non c'è nessun pagamento ${i.fonte === "HOBEX" ? "con carta" : "compatibile"} di esattamente ${euro(i.lordo)}${i.fonte === "HOBEX" ? ` intorno a quell'ora` : " nei giorni vicini"}.` });
      passi.push({ testo: `Cerca le prenotazioni con un saldo aperto di esattamente ${euro(i.lordo)}: spesso è l'ospite che ha pagato.`, azione: { tipo: "cercaSaldo", importo: i.lordo, propertyId: i.propertyId } });
      if (i.fonte === "HOBEX") {
        passi.push({ testo: `Se non trovi il saldo: su Slope apri le partenze e gli ospiti in casa del ${fmtG(i.giorno)}${i.propertyId ? ` in ${nome(i.propertyId)}` : ""} e cerca chi ha pagato con carta${ora(i.minuti)}. Controlla anche la ricevuta POS ${i.ricevuta ? `n° ${i.ricevuta}` : ""} nella chiusura del terminale.` });
        passi.push({ testo: "Se il pagamento è su Slope ma con importo, data o metodo diversi (es. registrato come contanti), correggilo: metodo «Carta di credito», data e importo al centesimo." });
        passi.push({ testo: `Se non c'è: nella prenotazione trovata aggiungi un pagamento di ${euro(i.lordo)}, metodo «Carta di credito», data ${fmtG(i.giorno)}, tipo caparra o saldo.` });
      } else {
        passi.push({ testo: "Leggi la causale: nome dell'ordinante e riferimento (n° prenotazione, date del soggiorno). Cerca quel nome nelle prenotazioni su Slope." });
        passi.push({ testo: "Se è un accredito cumulativo (OTA, PayPal, Hobex, Hogast…) e non il pagamento di un ospite, aggiungi una parola della causale alle regole: verrà escluso anche in futuro.", azione: { tipo: "escludiParola", testo: i.descrizione } });
        passi.push({ testo: `Se è il pagamento di un ospite: nella sua prenotazione aggiungi un pagamento di ${euro(i.lordo)}, metodo «${i.fonte === "BANCA" ? "Bonifico" : "Carta di credito"}», data ${fmtG(i.giorno)} (data valuta), tipo caparra o saldo.` });
      }
      passi.push(RILEGGI);
      return { titolo: `Registrare ${euro(totInc)} su Slope`, passi };
    }

    case "MANCA_INCASSO":
      return {
        titolo: `Bonifico di ${euro(s.importo)} non trovato in banca`,
        passi: [
          ...[passoTrovaSuSlope(s, nome)].filter((x): x is Passo => !!x),
          { testo: `Su Slope risulta: ${descriviSlope(s, nome)}. Nell'estratto conto caricato non c'è un accredito di esattamente ${euro(s.importo - s.rimborsato)} nei ${imp.finestraBonificoGiorni} giorni vicini.` },
          { testo: "Controlla di aver caricato l'estratto del conto giusto e che copra il periodo (un bonifico può arrivare su un altro conto o qualche giorno dopo).", azione: { tipo: "vai", hash: "carica", etichetta: "Vai a Carica file" } },
          { testo: "Cerca nell'estratto un importo simile con lo stesso nome: se l'ospite ha pagato meno (spese bancarie trattenute), la riga comparirà come «Importo diverso» quando il nome è nella causale." },
          { testo: "Se l'ospite ha pagato in un altro modo (carta, PayPal), correggi il metodo del pagamento su Slope." },
          { testo: "Se il bonifico non è mai arrivato: elimina o segna come non riscosso il pagamento su Slope e contatta l'ospite per il saldo." },
          RILEGGI,
        ],
      };

    case "IMPORTO_DIVERSO": {
      const diff = cent(totInc - (s.importo - s.rimborsato));
      const passi: Passo[] = [
        { testo: `Incassato davvero: ${descriviIncasso(i)}.` },
        { testo: `Registrato su Slope: ${descriviSlope(s, nome)}.` },
        { testo: `Differenza da sistemare: ${euro(Math.abs(diff))} (${diff > 0 ? "su Slope manca" : "su Slope c'è in più"}). Il dato vero è sempre quello ${i.fonte === "HOBEX" ? "dello scontrino POS" : "dell'estratto conto"}.` },
      ];
      if (i.fonte === "BANCA" && diff < 0) {
        passi.push({ testo: `Probabili spese bancarie trattenute dalla banca dell'ospite. Su Slope porta il pagamento a ${euro(i.lordo)} (quello arrivato): i ${euro(-diff)} restano come saldo aperto da chiedere all'ospite o da stornare come spese, secondo la vostra prassi.` });
      } else if (i.fonte === "HOBEX") {
        passi.push({ testo: `Controlla la ricevuta POS${i.ricevuta ? ` n° ${i.ricevuta}` : ""}: se l'importo battuto è giusto, correggi su Slope il pagamento a ${euro(i.lordo)}. Se manca un secondo scontrino (es. extra pagati a parte), cercalo nello stesso giorno.` });
      } else {
        passi.push({ testo: `Correggi su Slope l'importo del pagamento a ${euro(i.lordo)}, oppure registra la differenza come pagamento separato.` });
      }
      passi.push(RILEGGI);
      return { titolo: `Sistemare ${euro(Math.abs(diff))} di differenza`, passi };
    }

    case "CARTA_SENZA_RISCONTRO":
      return {
        titolo: `Carta di ${euro(s.importo)} su Slope senza POS`,
        passi: [
          ...[passoTrovaSuSlope(s, nome)].filter((x): x is Passo => !!x),
          { testo: `Su Slope risulta: ${descriviSlope(s, nome)}. Nei file Hobex di quel giorno non c'è una transazione di esattamente ${euro(s.importo - s.rimborsato)} per questa struttura.` },
          { testo: "Se è stato pagato online (booking engine, link di pagamento) o con carta virtuale dell'OTA, non passa dal POS Hobex: nessuna correzione, segna la riga come verificata." },
          { testo: "Se è stato pagato al POS: controlla che il terminale usato sia registrato e assegnato alla struttura giusta.", azione: { tipo: "vai", hash: "pos", etichetta: "Apri Terminali POS" } },
          { testo: "Se l'ospite ha pagato con un altro metodo (contanti, bonifico), correggi il metodo su Slope." },
          RILEGGI,
        ],
      };
  }
}
