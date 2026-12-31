// Caparre (pagamenti EARNEST / DEPOSIT) per struttura, con la logica della contabilità:
// • fiscalizzate («defalcate») dal … al … = caparre scalate in una ricevuta o fattura EMESSA nel periodo,
//   per giorno del documento, qualunque sia la data in cui l'ospite ha pagato;
// • aperte al … = caparre incassate fino a quella data e non ancora scalate in un documento emesso entro
//   quella data, qualunque sia il mese di pagamento.
// Viste di La Scatola: curated_fiscal_documents, curated_fiscal_document_payments, curated_payment_orders
// (+ curated_order_balances e curated_reservation_contacts per n° prenotazione e intestatario).
// Gli ID di Slope restano invariati.

import { dataOraRoma, spostaGiorno } from "./parse.js";
import { tutte, type Filtro, type Mcp, type RigaContatto, type RigaSaldo } from "./slope.js";
import type { Giorno } from "./types.js";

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
  /** Periodo dei documenti fiscali (fiscalizzate); le aperte sono la situazione alla data `a`. */
  da: Giorno; a: Giorno; propertyId: string;
  fonte: "scatola";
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

export interface Opzioni { attesa?: number; oggi?: Giorno }

/**
 * Righe con filtro `campo in valori` (più eventuali filtri fissi), a blocchi di 50, una richiesta alla volta.
 * Se un blocco è rifiutato anche dopo i tentativi lo divido a metà fino a isolare i valori che La Scatola non
 * riesce a leggere: quelli finiscono in `saltati`, il resto si legge comunque.
 */
export async function blocchiRobusti<T>(mcp: Mcp, view: string, campo: string, valori: string[], saltati: Set<string>, op: Opzioni = {}, extra: Filtro[] = []): Promise<T[]> {
  const out: T[] = [];
  const leggi = async (b: string[]): Promise<void> => {
    try {
      out.push(...await conRiprova(() => tutte<T>(mcp, view, [...extra, { field: campo, op: "in", value: b }]), 3, op.attesa));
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
 * Righe di un periodo [da, a] sul campo data `campo`, a settimane. Se una settimana è rifiutata la divido
 * fino al singolo giorno; i giorni che La Scatola non riesce a leggere finiscono in `giorniSaltati`.
 */
export async function periodoRobusto<T>(mcp: Mcp, view: string, base: Filtro[], da: Giorno, a: Giorno, giorniSaltati: Giorno[], avanzamento: (n: number) => void, op: Opzioni = {}, campo = "date"): Promise<T[]> {
  const out: T[] = [];
  const leggi = async (d: Giorno, f: Giorno): Promise<void> => {
    try {
      out.push(...await conRiprova(() => tutte<T>(mcp, view, [...base, { field: campo, op: "gte", value: d }, { field: campo, op: "lt", value: spostaGiorno(f, 1) }]), 3, op.attesa));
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
  for (let d = da; d <= a; d = spostaGiorno(d, 7)) await leggi(d, spostaGiorno(d, 6) < a ? spostaGiorno(d, 6) : a);
  return out;
}

const fmt = (g: Giorno) => g.split("-").reverse().join("/");
const elencoGiorni = (l: Giorno[]) => l.length === 1 ? `il ${fmt(l[0])}` : `${l.length} giorni (${l.map(fmt).join(", ")})`;
const TIPI_DOC_VALIDI = ["INVOICE", "RECEIPT"];
const oggiRoma = (): Giorno => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());

interface RigaDocPagCompleta extends RigaDocPag {
  property_id: string; date: string; amount: number; refunded_amount: number | null; type: string; method: string; is_collected?: boolean | null;
}

/** Documenti validi (ricevute e fatture non annullate) emessi in [da, a], con i pagamenti di caparra collegati. */
async function caparreNeiDocumenti(mcp: Mcp, prop: Filtro[], da: Giorno, a: Giorno, problemi: string[], cosa: string, avanzamento: (m: string) => void, op: Opzioni): Promise<{ legame: RigaDocPagCompleta; doc: DocumentoCaparra }[]> {
  const saltatiG: Giorno[] = [];
  const docs = (await periodoRobusto<RigaDoc>(mcp, "curated_fiscal_documents", prop, da, a, saltatiG, (n) => avanzamento(`Leggo i documenti fiscali ${cosa}… ${n}`), op, "issue_date"))
    .filter((d) => !d.is_voided && TIPI_DOC_VALIDI.includes(d.document_type));
  if (saltatiG.length) problemi.push(`La Scatola non ha restituito i documenti fiscali ${cosa} emessi ${elencoGiorni(saltatiG)}: i totali possono essere incompleti. Riprova più tardi.`);
  const doc = new Map(docs.map((x) => [x.fiscal_document_id, { id: x.fiscal_document_id, numero: x.number ?? "", tipo: x.document_type, data: String(x.issue_date).slice(0, 10), annullato: false } satisfies DocumentoCaparra]));
  if (!doc.size) return [];
  avanzamento(`Cerco le caparre nei documenti ${cosa} (${doc.size} documenti)…`);
  const saltati = new Set<string>();
  const legami = await blocchiRobusti<RigaDocPagCompleta>(mcp, "curated_fiscal_document_payments", "fiscal_document_id", [...doc.keys()], saltati, op, [{ field: "type", op: "in", value: TIPI_CAPARRA }]);
  if (saltati.size) problemi.push(`Per ${saltati.size === 1 ? "un documento fiscale" : `${saltati.size} documenti fiscali`} ${cosa} La Scatola non ha restituito i pagamenti collegati: i totali possono essere incompleti.`);
  return legami.filter((l) => doc.has(l.fiscal_document_id)).map((l) => ({ legame: l, doc: doc.get(l.fiscal_document_id)! }));
}

const daLegame = (l: RigaDocPagCompleta, giorno: Giorno): Omit<Caparra, "stato"> => {
  const importo = Number(l.amount) || 0, rimborsato = Number(l.refunded_amount) || 0;
  return {
    paymentId: l.payment_id, propertyId: l.property_id, giorno, importo, rimborsato, netto: Math.round((importo - rimborsato) * 100) / 100,
    metodo: l.method, tipo: l.type, incassato: l.is_collected !== false, orderId: null,
  };
};

/**
 * Lettura in diretta da La Scatola (artefatto su claude.ai con il connettore):
 * fiscalizzate = caparre scalate in documenti emessi in [da, a]; aperte = situazione alla data `a`.
 */
export async function leggiCaparre(mcp: Mcp, propertyId: string, da: Giorno, a: Giorno, avanzamento: (msg: string) => void, op: Opzioni = {}): Promise<ElencoCaparre> {
  const problemi: string[] = [];
  const prop: Filtro[] = propertyId ? [{ field: "property_id", op: "eq", value: propertyId }] : [];
  const tipo: Filtro = { field: "type", op: "in", value: TIPI_CAPARRA };
  const oggi = op.oggi ?? oggiRoma();
  const caparre = new Map<string, Caparra>();

  // 1. fiscalizzate nel periodo: per data del documento (la prima, se una caparra compare in più documenti)
  for (const { legame, doc } of await caparreNeiDocumenti(mcp, prop, da, a, problemi, "del periodo", avanzamento, op)) {
    const g = dataOraRoma(legame.date)?.giorno ?? String(legame.date).slice(0, 10);
    const c = caparre.get(legame.payment_id);
    if (c?.documento && c.documento.data <= doc.data) continue;
    caparre.set(legame.payment_id, { ...daLegame(legame, g), stato: "FISCALIZZATA", documento: doc });
  }

  // 2a. aperte alla data: caparre pagate entro `a` che ancora oggi non hanno un documento
  avanzamento("Leggo le caparre aperte…");
  const aperte = await conRiprova(() => tutte<RigaPag>(mcp, "curated_payment_orders", [...prop, tipo, { field: "unresolved_reason", op: "eq", value: "no_fiscal_document" }, { field: "date", op: "lt", value: spostaGiorno(a, 2) }]), 3, op.attesa);
  for (const r of aperte) {
    const g = dataOraRoma(r.date)?.giorno;
    if (!g || g > a || caparre.has(r.payment_id)) continue;
    const importo = Number(r.amount) || 0, rimborsato = Number(r.refunded_amount) || 0, netto = Math.round((importo - rimborsato) * 100) / 100;
    caparre.set(r.payment_id, {
      paymentId: r.payment_id, propertyId: r.property_id, giorno: g, importo, rimborsato, netto, metodo: r.method, tipo: r.type,
      incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null, stato: Math.abs(netto) < 0.005 ? "RIMBORSATA" : "APERTA",
    });
  }

  // 2b. …e quelle pagate entro `a` ma scalate in un documento emesso DOPO `a`: alla data erano ancora aperte
  if (a < oggi) {
    for (const { legame, doc } of await caparreNeiDocumenti(mcp, prop, spostaGiorno(a, 1), oggi, problemi, `emessi dopo il ${fmt(a)}`, avanzamento, op)) {
      const g = dataOraRoma(legame.date)?.giorno;
      if (!g || g > a) continue;
      const c = caparre.get(legame.payment_id);
      if (c?.stato === "FISCALIZZATA") continue; // già scalata nel periodo
      if (c?.fiscalizzataDopo && c.fiscalizzataDopo <= doc.data) continue;
      const base = daLegame(legame, g);
      caparre.set(legame.payment_id, { ...base, stato: Math.abs(base.netto) < 0.005 ? "RIMBORSATA" : "APERTA", fiscalizzataDopo: doc.data });
    }
  }

  // 2c. caparre recenti che La Scatola non sa ancora collegare a un documento: stato incerto
  avanzamento("Controllo le caparre non ancora collegate…");
  try {
    const incerte = await conRiprova(() => tutte<RigaPag>(mcp, "curated_payment_orders", [...prop, tipo,
      { field: "unresolved_reason", op: "in", value: ["fiscal_detail_pending", "fiscal_document_not_mirrored", "ambiguous"] },
      { field: "date", op: "gte", value: spostaGiorno(a, -365) }, { field: "date", op: "lt", value: spostaGiorno(a, 2) }]), 3, op.attesa);
    for (const r of incerte) {
      const g = dataOraRoma(r.date)?.giorno;
      if (!g || g > a || caparre.has(r.payment_id)) continue;
      const importo = Number(r.amount) || 0, rimborsato = Number(r.refunded_amount) || 0;
      caparre.set(r.payment_id, {
        paymentId: r.payment_id, propertyId: r.property_id, giorno: g, importo, rimborsato, netto: Math.round((importo - rimborsato) * 100) / 100,
        metodo: r.method, tipo: r.type, incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null, stato: "DA_VERIFICARE",
      });
    }
  } catch (e) {
    if (!ripetibile(e)) throw e;
    problemi.push("La Scatola non ha restituito le caparre con documento in sospeso: eventuali caparre «da verificare» mancano.");
  }

  // 3. n° prenotazione e intestatario per le caparre collegate a un documento
  const senzaOrdine = [...caparre.values()].filter((c) => !c.orderId && (c.documento || c.fiscalizzataDopo)).map((c) => c.paymentId);
  if (senzaOrdine.length) {
    avanzamento(`Collego le prenotazioni (${senzaOrdine.length} caparre)…`);
    const righe = await blocchiRobusti<RigaPag>(mcp, "curated_payment_orders", "payment_id", senzaOrdine, new Set(), op);
    for (const r of righe) { const c = caparre.get(r.payment_id); if (c && r.order_id) c.orderId = r.order_id; }
  }
  const ordini = [...new Set([...caparre.values()].map((c) => c.orderId).filter((x): x is string => !!x))];
  if (ordini.length) {
    avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
    const ordSaltati = new Set<string>();
    const saldi = await blocchiRobusti<RigaSaldo>(mcp, "curated_order_balances", "order_id", ordini, ordSaltati, op);
    const contatti = await blocchiRobusti<RigaContatto & { booking_status?: string }>(mcp, "curated_reservation_contacts", "order_id", ordini, ordSaltati, op);
    const numero = new Map(saldi.map((x) => [x.order_id, x.order_number]));
    const nome = new Map<string, string>();
    for (const c of contatti) {
      if (nome.has(c.order_id) && c.booking_status === "CANCELLED") continue;
      const n = nomeDa(c);
      if (n) nome.set(c.order_id, n);
    }
    for (const c of caparre.values()) if (c.orderId) {
      if (numero.has(c.orderId)) c.numeroPrenotazione = numero.get(c.orderId);
      if (nome.has(c.orderId)) c.ospite = nome.get(c.orderId);
    }
    if (ordSaltati.size) problemi.push(`Per ${ordSaltati.size === 1 ? "una prenotazione" : `${ordSaltati.size} prenotazioni`} La Scatola non ha restituito n° o intestatario: importi e stato non cambiano.`);
  }

  const lista = [...caparre.values()].sort((x, y) => (x.documento?.data ?? x.giorno).localeCompare(y.documento?.data ?? y.giorno) || x.paymentId.localeCompare(y.paymentId));
  return { da, a, propertyId, fonte: "scatola", statoAllaData: true, caparre: lista, letto: new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }), problemi };
}

/** Fiscalizzate (defalcate) per giorno del documento e struttura, come la tabella mensile della contabilità. */
export function defalcatePerGiorno(caparre: Caparra[]): Map<Giorno, Map<string, number>> {
  const out = new Map<Giorno, Map<string, number>>();
  for (const c of caparre) {
    if (c.stato !== "FISCALIZZATA" || !c.documento) continue;
    const g = out.get(c.documento.data) ?? new Map<string, number>();
    g.set(c.propertyId, Math.round(((g.get(c.propertyId) ?? 0) + c.netto) * 100) / 100);
    out.set(c.documento.data, g);
  }
  return out;
}

/** Caparre aperte da più di un anno alla data di riferimento: quasi sempre prenotazioni da sistemare su Slope. */
export const vecchia = (c: Caparra, al: Giorno): boolean => c.giorno < spostaGiorno(al, -365);
