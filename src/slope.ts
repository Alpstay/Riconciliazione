// Lettura dei pagamenti Slope da La Scatola tramite il connettore del visitatore (capability `mcp`).
// Viste usate: curated_payment_orders (pagamenti), curated_order_balances (n° prenotazione),
// curated_reservation_contacts (intestatario). Gli ID restano quelli di Slope, mai modificati.

import { dataOraRoma, spostaGiorno } from "./parse.js";
import type { Giorno, PagamentoSlope } from "./types.js";

export const SERVER = "La Scatola";
const TOOL = "query_curated_view";

interface McpErrore { code: string; message: string; retryable?: boolean; retryAfterMs?: number }
export interface Mcp {
  callTool(server: string, tool: string, input?: unknown, options?: unknown): Promise<{ payload?: unknown }>;
}

interface Pagina<T> { data: T[]; page?: { next_cursor?: string | null; truncated?: boolean }; freshness?: { overall?: { status?: string } } }

interface RigaPagamento {
  payment_id: string; property_id: string; date: string; amount: number; refunded_amount: number | null;
  type: string; method: string; order_id: string | null; is_collected?: boolean | null;
}
export interface RigaSaldo { order_id: string; order_number: number }
export interface RigaContatto { order_id: string; booker_type: string | null; first_name: string | null; last_name: string | null; organization_name: string | null }

export type Filtro = { field: string; op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte" | "in"; value: unknown };

export class ErroreScatola extends Error {
  constructor(public code: string, message: string) { super(message); }
}

/** Messaggio per lo staff in base al codice d'errore del connettore. */
export function spiegaErrore(e: unknown): string {
  const code = (e as McpErrore)?.code ?? "";
  switch (code) {
    case "needs_reauth": return "Il collegamento a La Scatola è scaduto: ricollegalo in claude.ai → Impostazioni → Connettori.";
    case "server_not_connected": return "Il connettore La Scatola non è attivo per il tuo account: aggiungilo in claude.ai → Impostazioni → Connettori.";
    case "selection_required": return "Hai più connettori chiamati La Scatola: scegli quale usare nel messaggio di claude.ai.";
    case "not_in_manifest": case "approval_required": return "Serve il tuo consenso per leggere La Scatola da questa pagina: premi di nuovo «Leggi Slope» e conferma.";
    case "blocked_by_policy": return "La lettura di La Scatola non è disponibile da questa pagina per il tuo account.";
    case "server_unavailable": return "La Scatola non risponde in questo momento. Riprova tra qualche minuto.";
    case "response_too_large": return "Troppi dati in una volta: riduci il periodo dei file caricati.";
    case "tool_error": return `La Scatola ha rifiutato la richiesta: ${(e as McpErrore).message}`;
    case "held_export": return (e as McpErrore).message || "I connettori non sono disponibili su questa copia della pagina.";
    default: return `Lettura di La Scatola non riuscita (${code || "errore sconosciuto"}).`;
  }
}

const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function chiama<T>(mcp: Mcp, input: Record<string, unknown>): Promise<Pagina<T>> {
  try {
    const r = await mcp.callTool(SERVER, TOOL, input, { cache: false });
    return r.payload as Pagina<T>;
  } catch (e) {
    const err = e as McpErrore;
    if (err?.retryable) { // una sola ripetizione, solo letture
      await pausa((err.retryAfterMs ?? 800) + Math.random() * 400);
      const r = await mcp.callTool(SERVER, TOOL, input, { cache: false });
      return r.payload as Pagina<T>;
    }
    throw e;
  }
}

export async function tutte<T>(mcp: Mcp, view: string, filters: Filtro[], avanzamento?: (n: number) => void): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null | undefined;
  do {
    const p = await chiama<T>(mcp, { view, filters, limit: 500, ...(cursor ? { cursor } : {}) });
    out.push(...(p.data ?? []));
    avanzamento?.(out.length);
    cursor = p.page?.truncated ? p.page.next_cursor : null;
  } while (cursor);
  return out;
}

export async function aBlocchi<T>(mcp: Mcp, view: string, campo: string, valori: string[]): Promise<T[]> {
  const blocchi: string[][] = [];
  for (let i = 0; i < valori.length; i += 50) blocchi.push(valori.slice(i, i + 50));
  const out: T[] = [];
  for (let i = 0; i < blocchi.length; i += 4) { // 4 richieste in parallelo
    const parti = await Promise.all(blocchi.slice(i, i + 4).map((b) => tutte<T>(mcp, view, [{ field: campo, op: "in", value: b }])));
    parti.forEach((p) => out.push(...p));
  }
  return out;
}

export interface EsitoSlope { pagamenti: PagamentoSlope[]; aggiornamento: string }

/**
 * Pagamenti Slope nel periodo [da, a] (giorni locali), solo per i metodi indicati,
 * arricchiti con numero prenotazione e nome intestatario quando Slope li ha collegati a un ordine.
 */
export async function leggiPagamenti(mcp: Mcp, da: Giorno, a: Giorno, metodi: string[], avanzamento: (msg: string) => void): Promise<EsitoSlope> {
  // date in UTC su La Scatola: allargo di un giorno per lato, poi filtro sul giorno locale
  const filtri: Filtro[] = [
    { field: "date", op: "gte", value: spostaGiorno(da, -1) },
    { field: "date", op: "lt", value: spostaGiorno(a, 2) },
    { field: "method", op: "in", value: metodi },
  ];
  avanzamento("Leggo i pagamenti su Slope…");
  const righe = await tutte<RigaPagamento>(mcp, "curated_payment_orders", filtri, (n) => avanzamento(`Leggo i pagamenti su Slope… ${n}`));

  const pagamenti: PagamentoSlope[] = [];
  for (const r of righe) {
    const d = dataOraRoma(r.date);
    if (!d || d.giorno < da || d.giorno > a) continue;
    pagamenti.push({
      paymentId: r.payment_id,
      propertyId: r.property_id,
      giorno: d.giorno,
      minuti: d.minuti,
      importo: Number(r.amount) || 0,
      rimborsato: Number(r.refunded_amount) || 0,
      tipo: r.type,
      metodo: r.method,
      orderId: r.order_id,
      incassato: r.is_collected !== false,
    });
  }

  const ordini = [...new Set(pagamenti.map((p) => p.orderId).filter((x): x is string => !!x))];
  if (ordini.length) {
    avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
    const [saldi, contatti] = await Promise.all([
      aBlocchi<RigaSaldo>(mcp, "curated_order_balances", "order_id", ordini),
      aBlocchi<RigaContatto>(mcp, "curated_reservation_contacts", "order_id", ordini),
    ]);
    const numero = new Map(saldi.map((s) => [s.order_id, s.order_number]));
    const nome = new Map<string, string>();
    for (const c of contatti) {
      if (nome.has(c.order_id)) continue;
      const n = c.booker_type === "COMPANY" && c.organization_name ? c.organization_name : [c.first_name, c.last_name].filter(Boolean).join(" ");
      if (n) nome.set(c.order_id, n);
    }
    for (const p of pagamenti) if (p.orderId) {
      p.numeroPrenotazione = numero.get(p.orderId);
      p.ospite = nome.get(p.orderId);
    }
  }
  return { pagamenti, aggiornamento: new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }) };
}

export interface SaldoAperto { orderId: string; numero: number; propertyId: string; struttura: string; saldo: number; totale: number; ospite?: string; arrivo?: string; partenza?: string }

/** Prenotazioni con saldo aperto uguale al centesimo all'importo incassato: candidate per un pagamento mancante. */
export async function cercaSaldiAperti(mcp: Mcp, importo: number, propertyId?: string): Promise<SaldoAperto[]> {
  const filtri: Filtro[] = [{ field: "open_balance", op: "eq", value: Math.round(importo * 100) / 100 }];
  if (propertyId) filtri.push({ field: "property_id", op: "eq", value: propertyId });
  const righe = await tutte<{ order_id: string; order_number: number; property_id: string; property_name: string; open_balance: number; order_total: number }>(mcp, "curated_order_balances", filtri);
  const out: SaldoAperto[] = righe.slice(0, 50).map((r) => ({ orderId: r.order_id, numero: r.order_number, propertyId: r.property_id, struttura: r.property_name, saldo: r.open_balance, totale: r.order_total }));
  if (out.length) {
    const contatti = await tutte<RigaContatto & { arrival: string; departure: string; booking_status: string }>(mcp, "curated_reservation_contacts", [{ field: "order_id", op: "in", value: out.map((o) => o.orderId) }]);
    for (const o of out) {
      const c = contatti.find((x) => x.order_id === o.orderId && x.booking_status !== "CANCELLED") ?? contatti.find((x) => x.order_id === o.orderId);
      if (c) {
        o.ospite = c.booker_type === "COMPANY" && c.organization_name ? c.organization_name : [c.first_name, c.last_name].filter(Boolean).join(" ");
        o.arrivo = c.arrival?.slice(0, 10); o.partenza = c.departure?.slice(0, 10);
      }
    }
  }
  return out;
}
