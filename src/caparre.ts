// Caparre (pagamenti EARNEST / DEPOSIT) per struttura e periodo, con lo stato fiscale a una data:
// «aperta» = incassata senza documento fiscale emesso entro quella data; «fiscalizzata» = finita in una
// ricevuta o fattura emessa entro quella data. Lettura da La Scatola:
//   curated_payment_orders → curated_fiscal_document_payments (payment_id → documento) → curated_fiscal_documents
//   (numero, tipo, data di emissione, annullato). Nomi e n° prenotazione solo se La Scatola collega l'ordine.
// Gli ID di Slope restano invariati.

import { dataOraRoma, spostaGiorno } from "./parse.js";
import { aBlocchi, tutte, type Filtro, type Mcp, type RigaContatto, type RigaSaldo } from "./slope.js";
import type { Giorno, PagamentoSlope } from "./types.js";

export const TIPI_CAPARRA = ["EARNEST", "DEPOSIT"];

export type StatoCaparra = "APERTA" | "FISCALIZZATA" | "RIMBORSATA";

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

/** Lettura in diretta da La Scatola (artefatto su claude.ai con il connettore). */
export async function leggiCaparre(mcp: Mcp, propertyId: string, da: Giorno, a: Giorno, avanzamento: (msg: string) => void): Promise<ElencoCaparre> {
  // date in UTC su La Scatola: allargo di un giorno per lato, poi filtro sul giorno locale (Ortisei)
  const filtri: Filtro[] = [
    { field: "type", op: "in", value: TIPI_CAPARRA },
    { field: "date", op: "gte", value: spostaGiorno(da, -1) },
    { field: "date", op: "lt", value: spostaGiorno(a, 2) },
  ];
  if (propertyId) filtri.push({ field: "property_id", op: "eq", value: propertyId });
  avanzamento("Leggo le caparre su Slope…");
  const righe = await tutte<RigaPag>(mcp, "curated_payment_orders", filtri, (n) => avanzamento(`Leggo le caparre su Slope… ${n}`));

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
  if (base.length) {
    avanzamento(`Cerco i documenti fiscali (${base.length} caparre)…`);
    const legami = await aBlocchi<RigaDocPag>(mcp, "curated_fiscal_document_payments", "payment_id", base.map((c) => c.paymentId));
    const idDoc = [...new Set(legami.map((l) => l.fiscal_document_id))];
    const docs = idDoc.length ? await aBlocchi<RigaDoc>(mcp, "curated_fiscal_documents", "fiscal_document_id", idDoc) : [];
    const doc = new Map(docs.map((x) => [x.fiscal_document_id, {
      id: x.fiscal_document_id, numero: x.number ?? "", tipo: x.document_type, data: String(x.issue_date).slice(0, 10), annullato: !!x.is_voided,
    } satisfies DocumentoCaparra]));
    for (const l of legami) {
      const d = doc.get(l.fiscal_document_id);
      if (!d) continue;
      const lista = docPerPag.get(l.payment_id) ?? [];
      if (!lista.some((x) => x.id === d.id)) lista.push(d);
      docPerPag.set(l.payment_id, lista);
    }
  }

  // n° prenotazione e intestatario, solo per le caparre che La Scatola collega già a un ordine
  const ordini = [...new Set(base.map((c) => c.orderId).filter((x): x is string => !!x))];
  const numero = new Map<string, number>(), nome = new Map<string, string>();
  if (ordini.length) {
    avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
    const [saldi, contatti] = await Promise.all([
      aBlocchi<RigaSaldo>(mcp, "curated_order_balances", "order_id", ordini),
      aBlocchi<RigaContatto & { booking_status?: string }>(mcp, "curated_reservation_contacts", "order_id", ordini),
    ]);
    for (const s of saldi) numero.set(s.order_id, s.order_number);
    for (const c of contatti) {
      if (nome.has(c.order_id) && c.booking_status === "CANCELLED") continue;
      const n = nomeDa(c);
      if (n) nome.set(c.order_id, n);
    }
  }

  const caparre: Caparra[] = base.map((c) => ({
    ...c,
    ...(c.orderId && numero.has(c.orderId) ? { numeroPrenotazione: numero.get(c.orderId) } : {}),
    ...(c.orderId && nome.has(c.orderId) ? { ospite: nome.get(c.orderId) } : {}),
    ...statoCaparra(c, docPerPag.get(c.paymentId) ?? [], a),
  }));
  caparre.sort((x, y) => x.giorno.localeCompare(y.giorno) || x.paymentId.localeCompare(y.paymentId));
  return { da, a, propertyId, fonte: "scatola", statoAllaData: true, caparre, letto: new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }) };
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
