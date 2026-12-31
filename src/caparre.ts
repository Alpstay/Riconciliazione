// Caparre (pagamenti EARNEST / DEPOSIT) per struttura e periodo, con lo stato fiscale a una data:
// «aperta» = incassata senza documento fiscale emesso entro quella data; «fiscalizzata» = finita in una
// ricevuta o fattura emessa entro quella data. Lettura da La Scatola:
//   curated_payment_orders → curated_fiscal_document_payments (payment_id → documento) → curated_fiscal_documents
//   (numero, tipo, data di emissione, annullato). Nomi e n° prenotazione solo se La Scatola collega l'ordine.
// Gli ID di Slope restano invariati.

import { dataOraRoma, spostaGiorno } from "./parse.js";
import { tutte, type Filtro, type Mcp, type RigaContatto, type RigaSaldo } from "./slope.js";
import type { Giorno, PagamentoSlope } from "./types.js";

export const TIPI_CAPARRA = ["EARNEST", "DEPOSIT"];

/** DA_VERIFICARE = La Scatola non ha risposto sui documenti di questa caparra: lo stato non è certo. */
export type StatoCaparra = "APERTA" | "FISCALIZZATA" | "RIMBORSATA" | "DA_VERIFICARE";

export interface DocumentoCaparra { id: string; numero: string; tipo: string; data: Giorno; annullato: boolean }

export interface Caparra {
  paymentId: string;
  propertyId: string;
  giorno: Giorno;
  importo: number;
  rimborsato: number;
  netto: number;
  metodo: string;
  tipo: string;
  incassato: boolean;
  orderId: string | null;
  numeroPrenotazione?: number;
  ospite?: string;
  stato: StatoCaparra;
  /** Documento fiscale che chiude la caparra entro la data di riferimento. */
  documento?: DocumentoCaparra;
  /** Aperta alla data di riferimento ma fiscalizzata dopo (data di emissione). */
  fiscalizzataDopo?: Giorno;
  /** Motivo per cui La Scatola non collega ancora l'ordine (es. no_fiscal_document). */
  motivo?: string | null;
}

export interface ElencoCaparre {
  da: Giorno; a: Giorno; propertyId: string;
  fonte: "scatola" | "file";
  /** true se lo stato è calcolato dalla data di emissione dei documenti (lettura in diretta). */
  statoAllaData: boolean;
  caparre: Caparra[];
  letto: string;
  /** Letture che La Scatola ha rifiutato anche dopo i tentativi: l'elenco può essere incompleto. */
  problemi?: string[];
}

export interface Totali { n: number; importo: number; netto: number }
export const totali = (l: Caparra[]): Totali => ({
  n: l.length,
  importo: Math.round(l.reduce((s, c) => s + c.importo * 100, 0)) / 100,
  netto: Math.round(l.reduce((s, c) => s + c.netto * 100, 0)) / 100,
});

interface RigaPag {
  payment_id: string; property_id: string; date: string; amount: number; refunded_amount: number | null;
  type: string; method: string; order_id: string | null; is_collected?: boolean | null; unresolved_reason?: string | null;
}
interface RigaDocPag { fiscal_document_id: string; payment_id: string }
interface RigaDoc { fiscal_document_id: string; document_type: string; number: string | null; issue_date: string; is_voided: boolean | null }

/**
 * Stato di una caparra alla data `al`: conta solo un documento non annullato emesso entro `al`.
 * Una caparra rimborsata per intero (netto 0) non va fiscalizzata: stato RIMBORSATA.
 */
export function statoCaparra(c: Pick<Caparra, "netto">, documenti: DocumentoCaparra[], al: Giorno): { stato: StatoCaparra; documento?: DocumentoCaparra; fiscalizzataDopo?: Giorno } {
  const validi = documenti.filter((d) => !d.annullato).sort((x, y) => x.data.localeCompare(y.data));
  const entro = validi.find((d) => d.data <= al);
  if (entro) return { stato: "FISCALIZZATA", documento: entro };
  const dopo = validi[0]?.data;
  if (Math.abs(c.netto) < 0.005) return { stato: "RIMBORSATA", ...(dopo ? { fiscalizzataDopo: dopo } : {}) };
  return { stato: "APERTA", ...(dopo ? { fiscalizzataDopo: dopo } : {}) };
}

const nomeDa = (c: RigaContatto): string =>
  c.booker_type === "COMPANY" && c.organization_name ? c.organization_name : [c.first_name, c.last_name].filter(Boolean).join(" ");

const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Errori del connettore per cui ha senso riprovare (La Scatola a volte rifiuta letture valide). */
function ripetibile(e: unknown): boolean {
  const c = (e as { code?: string; retryable?: boolean })?.code ?? "";
  return !!(e as { retryable?: boolean })?.retryable || c === "tool_error" || c === "server_unavailable" || c === "" || c === "unknown";
}

/** Una lettura con fino a `n` tentativi e attesa crescente. `attesa` è regolabile per i test. */
export async function conRiprova<T>(f: () => Promise<T>, n = 3, attesa = 1500): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) {
      if (i >= n - 1 || !ripetibile(e)) throw e;
      await pausa(attesa * (i + 1) + Math.random() * 300);
    }
  }
}

interface Opzioni { attesa?: number }

/**
 * Righe con filtro `campo in valori`, a blocchi di 50, una richiesta alla volta. Se un blocco è rifiutato
 * anche dopo i tentativi lo divido a metà fino a isolare i valori che La Scatola non riesce a leggere:
 * quelli finiscono in `saltati`, il resto si legge comunque.
 */
export async function blocchiRobusti<T>(mcp: Mcp, view: string, campo: string, valori: string[], saltati: Set<string>, op: Opzioni = {}): Promise<T[]> {
  const out: T[] = [];
  const leggi = async (b: string[]): Promise<void> => {
    try {
      out.push(...await conRiprova(() => tutte<T>(mcp, view, [{ field: campo, op: "in", value: b }]), 3, op.attesa));
    } catch (e) {
      if (!ripetibile(e)) throw e;
      if (b.length === 1) { saltati.add(b[0]); return; }
      const m = Math.ceil(b.length / 2);
      await leggi(b.slice(0, m));
      await leggi(b.slice(m));
    }
  };
  for (let i = 0; i < valori.length; i += 50) await leggi(valori.slice(i, i + 50));
  return out;
}

/**
 * Pagamenti di un periodo, a settimane. Se una settimana è rifiutata la divido fino al singolo giorno;
 * i giorni che La Scatola non riesce a leggere finiscono in `giorniSaltati`.
 */
export async function periodoRobusto<T>(mcp: Mcp, view: string, base: Filtro[], da: Giorno, a: Giorno, giorniSaltati: Giorno[], avanzamento: (n: number) => void, op: Opzioni = {}): Promise<T[]> {
  const out: T[] = [];
  const leggi = async (d: Giorno, f: Giorno): Promise<void> => { // [d, f] in giorni UTC
    try {
      out.push(...await conRiprova(() => tutte<T>(mcp, view, [...base, { field: "date", op: "gte", value: d }, { field: "date", op: "lt", value: spostaGiorno(f, 1) }]), 3, op.attesa));
      avanzamento(out.length);
    } catch (e) {
      if (!ripetibile(e)) throw e;
      if (d === f) { giorniSaltati.push(d); return; }
      const giorni = Math.round((Date.parse(f) - Date.parse(d)) / 86_400_000);
      const m = spostaGiorno(d, Math.floor(giorni / 2));
      await leggi(d, m);
      await leggi(spostaGiorno(m, 1), f);
    }
  };
  for (let d = da; d <= a; d = spostaGiorno(d, 7)) {
    const f = spostaGiorno(d, 6) < a ? spostaGiorno(d, 6) : a;
    await leggi(d, f);
  }
  return out;
}

/** Lettura in diretta da La Scatola (artefatto su claude.ai con il connettore). */
export async function leggiCaparre(mcp: Mcp, propertyId: string, da: Giorno, a: Giorno, avanzamento: (msg: string) => void, op: Opzioni = {}): Promise<ElencoCaparre> {
  const problemi: string[] = [];
  const filtri: Filtro[] = [{ field: "type", op: "in", value: TIPI_CAPARRA }];
  if (propertyId) filtri.push({ field: "property_id", op: "eq", value: propertyId });
  avanzamento("Leggo le caparre su Slope…");
  // date in UTC su La Scatola: allargo di un giorno per lato, poi filtro sul giorno locale (Ortisei)
  const giorniSaltati: Giorno[] = [];
  const righe = await periodoRobusto<RigaPag>(mcp, "curated_payment_orders", filtri, spostaGiorno(da, -1), spostaGiorno(a, 1), giorniSaltati, (n) => avanzamento(`Leggo le caparre su Slope… ${n}`), op);
  if (giorniSaltati.length) problemi.push(`La Scatola non ha restituito i pagamenti di ${giorniSaltati.length === 1 ? "un giorno" : `${giorniSaltati.length} giorni`} (${giorniSaltati.map((g) => g.split("-").reverse().join("/")).join(", ")}): le caparre di quei giorni mancano dall'elenco. Riprova più tardi.`);

  const viste = new Set<string>();
  const base: Omit<Caparra, "stato">[] = [];
  for (const r of righe) {
    if (viste.has(r.payment_id)) continue;
    viste.add(r.payment_id);
    const d = dataOraRoma(r.date);
    if (!d || d.giorno < da || d.giorno > a) continue;
    const importo = Number(r.amount) || 0, rimborsato = Number(r.refunded_amount) || 0;
    base.push({
      paymentId: r.payment_id, propertyId: r.property_id, giorno: d.giorno, importo, rimborsato,
      netto: Math.round((importo - rimborsato) * 100) / 100, metodo: r.method, tipo: r.type,
      incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null,
    });
  }

  // documenti fiscali collegati ai pagamenti
  const docPerPag = new Map<string, DocumentoCaparra[]>();
  const incerte = new Set<string>(); // caparre di cui non si è potuto leggere il documento
  if (base.length) {
    avanzamento(`Cerco i documenti fiscali (${base.length} caparre)…`);
    const pagSaltati = new Set<string>();
    const legami = await blocchiRobusti<RigaDocPag>(mcp, "curated_fiscal_document_payments", "payment_id", base.map((c) => c.paymentId), pagSaltati, op);
    pagSaltati.forEach((x) => incerte.add(x));
    const idDoc = [...new Set(legami.map((l) => l.fiscal_document_id))];
    const docSaltati = new Set<string>();
    const docs = idDoc.length ? await blocchiRobusti<RigaDoc>(mcp, "curated_fiscal_documents", "fiscal_document_id", idDoc, docSaltati, op) : [];
    const doc = new Map(docs.map((x) => [x.fiscal_document_id, {
      id: x.fiscal_document_id, numero: x.number ?? "", tipo: x.document_type, data: String(x.issue_date).slice(0, 10), annullato: !!x.is_voided,
    } satisfies DocumentoCaparra]));
    for (const l of legami) {
      const d = doc.get(l.fiscal_document_id);
      if (!d) { incerte.add(l.payment_id); continue; } // documento collegato ma non letto
      const lista = docPerPag.get(l.payment_id) ?? [];
      if (!lista.some((x) => x.id === d.id)) lista.push(d);
      docPerPag.set(l.payment_id, lista);
    }
    // se almeno un documento valido entro la data è stato letto, la caparra è comunque fiscalizzata
    for (const id of [...incerte]) if ((docPerPag.get(id) ?? []).some((d) => !d.annullato && d.data <= a)) incerte.delete(id);
    if (incerte.size) problemi.push(`Per ${incerte.size === 1 ? "una caparra" : `${incerte.size} caparre`} La Scatola non ha restituito i documenti fiscali: sono nell'elenco «Da verificare», controllale su Slope o riprova più tardi.`);
  }

  // n° prenotazione e intestatario, solo per le caparre che La Scatola collega già a un ordine
  const ordini = [...new Set(base.map((c) => c.orderId).filter((x): x is string => !!x))];
  const numero = new Map<string, number>(), nome = new Map<string, string>();
  if (ordini.length) {
    avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
    const ordSaltati = new Set<string>();
    const saldi = await blocchiRobusti<RigaSaldo>(mcp, "curated_order_balances", "order_id", ordini, ordSaltati, op);
    const contatti = await blocchiRobusti<RigaContatto & { booking_status?: string }>(mcp, "curated_reservation_contacts", "order_id", ordini, ordSaltati, op);
    for (const s of saldi) numero.set(s.order_id, s.order_number);
    for (const c of contatti) {
      if (nome.has(c.order_id) && c.booking_status === "CANCELLED") continue;
      const n = nomeDa(c);
      if (n) nome.set(c.order_id, n);
    }
    if (ordSaltati.size) problemi.push(`Per ${ordSaltati.size === 1 ? "una prenotazione" : `${ordSaltati.size} prenotazioni`} La Scatola non ha restituito n° o intestatario: lo stato delle caparre non cambia.`);
  }

  const caparre: Caparra[] = base.map((c) => ({
    ...c,
    ...(c.orderId && numero.has(c.orderId) ? { numeroPrenotazione: numero.get(c.orderId) } : {}),
    ...(c.orderId && nome.has(c.orderId) ? { ospite: nome.get(c.orderId) } : {}),
    ...(incerte.has(c.paymentId) ? { stato: "DA_VERIFICARE" as const } : statoCaparra(c, docPerPag.get(c.paymentId) ?? [], a)),
  }));
  caparre.sort((x, y) => x.giorno.localeCompare(y.giorno) || x.paymentId.localeCompare(y.paymentId));
  return { da, a, propertyId, fonte: "scatola", statoAllaData: true, caparre, letto: new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }), problemi };
}

/**
 * Pagina su GitHub: caparre ricavate da pagamenti.json (ultimi 62 giorni, carta e bonifico).
 * Lo stato è quello dell'ultimo aggiornamento: fiscalizzata = La Scatola ha collegato il pagamento a un ordine
 * tramite un documento fiscale; aperta = nessun documento.
 */
export function caparreDaFeed(pagamenti: PagamentoSlope[], propertyId: string, da: Giorno, a: Giorno, aggiornato: string): ElencoCaparre {
  const caparre: Caparra[] = pagamenti
    .filter((p) => TIPI_CAPARRA.includes(p.tipo) && p.giorno >= da && p.giorno <= a && (!propertyId || p.propertyId === propertyId))
    .map((p) => {
      const netto = Math.round((p.importo - p.rimborsato) * 100) / 100;
      const stato: StatoCaparra = p.orderId ? "FISCALIZZATA" : Math.abs(netto) < 0.005 ? "RIMBORSATA" : "APERTA";
      return {
        paymentId: p.paymentId, propertyId: p.propertyId, giorno: p.giorno, importo: p.importo, rimborsato: p.rimborsato, netto,
        metodo: p.metodo, tipo: p.tipo, incassato: p.incassato !== false, orderId: p.orderId,
        ...(p.numeroPrenotazione !== undefined ? { numeroPrenotazione: p.numeroPrenotazione } : {}),
        ...(p.ospite ? { ospite: p.ospite } : {}),
        stato,
      };
    })
    .sort((x, y) => x.giorno.localeCompare(y.giorno) || x.paymentId.localeCompare(y.paymentId));
  return { da, a, propertyId, fonte: "file", statoAllaData: false, caparre, letto: aggiornato };
}
