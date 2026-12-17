// Lettura e normalizzazione dei file: CSV Hobex (SFTP), estratti conto, Hogast.
// Gestisce: separatore ; o , o tab, decimali con virgola, date DD.MM.YYYY / DD/MM/YYYY / ISO,
// numeri seriali Excel, codifica UTF-8 o Windows-1252 (umlaut nei file Hobex SUM).

import type { AccreditoHobex, Fonte, Giorno, Incasso, Operazione, RiepilogoHobex } from "./types.js";

export type Cella = string | number | boolean | Date | null | undefined;
export type Tabella = Cella[][];

// ---------- testo e CSV ----------

export function decodifica(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

export function leggiCsv(testo: string): Tabella {
  const righe = testo.split(/\r?\n/).filter((r) => r.trim() !== "");
  if (righe.length === 0) return [];
  const prima = righe[0];
  const sep = [";", "\t", ","].map((s) => [s, prima.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  return righe.map((r) => splitCsv(r, sep));
}

function splitCsv(riga: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < riga.length; i++) {
    const c = riga[i];
    if (inQ) {
      if (c === '"' && riga[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === sep) { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** Normalizza un'intestazione: minuscole, solo lettere/cifre (gli umlaut corrotti spariscono). */
export function norm(h: Cella): string {
  return String(h ?? "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
}

// ---------- numeri ----------

/** Importo da testo europeo o anglosassone. "1.240,50" → 1240.5 ; "57,7" → 57.7 ; "1,240.50" → 1240.5 */
export function importo(v: Cella): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).replace(/[€\s ]|EUR/gi, "");
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith("-")) { neg = true; s = s.slice(0, -1); }
  const ultimaVirgola = s.lastIndexOf(",");
  const ultimoPunto = s.lastIndexOf(".");
  if (ultimaVirgola > -1 && ultimoPunto > -1) {
    s = ultimaVirgola > ultimoPunto ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (ultimaVirgola > -1) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (ultimoPunto > -1 && /^\-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ""); // 1.240 = milleduecentoquaranta (formato IT/DE)
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -Math.abs(n) : n;
}

export const cent = (n: number): number => Math.round(n * 100) / 100;

// ---------- date ----------

export interface DataOra { giorno: Giorno; minuti: number | null }

const pad = (n: number): string => String(n).padStart(2, "0");

export function dataOra(v: Cella): DataOra | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date && !isNaN(v.getTime())) {
    return { giorno: `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`, minuti: v.getHours() * 60 + v.getMinutes() || null };
  }
  if (typeof v === "number" && v > 20000 && v < 80000) {
    // Numero seriale Excel (giorni dal 30/12/1899)
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    const min = Math.round((v % 1) * 1440);
    return { giorno: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, minuti: min || null };
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const min = m[4] ? Number(m[4]) * 60 + Number(m[5]) : null;
    return { giorno: `${y}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`, minuti: min === 0 ? null : min };
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (m) {
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return dataOraRoma(s);
    const min = m[4] ? Number(m[4]) * 60 + Number(m[5]) : null;
    return { giorno: `${m[1]}-${m[2]}-${m[3]}`, minuti: min === 0 ? null : min };
  }
  return null;
}

const fmtRoma = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** Timestamp con fuso (es. Slope "2026-12-09T16:15:23+00:00") → giorno e ora locali di Ortisei. */
export function dataOraRoma(iso: string): DataOra | null {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  const p = Object.fromEntries(fmtRoma.formatToParts(d).map((x) => [x.type, x.value]));
  return { giorno: `${p.year}-${p.month}-${p.day}`, minuti: Number(p.hour) * 60 + Number(p.minute) };
}

export function giorniTra(a: Giorno, b: Giorno): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

export function spostaGiorno(g: Giorno, delta: number): Giorno {
  const d = new Date(Date.parse(g + "T00:00:00Z") + delta * 86400000);
  return d.toISOString().slice(0, 10);
}

// ---------- riconoscimento tipo file Hobex ----------

export type TipoHobex = "TURNOVER" | "SETTLEMENT" | "SUM";

export function tipoHobex(intestazione: Cella[]): TipoHobex | null {
  const h = intestazione.map(norm);
  if (h.includes("sepraref") || (h.includes("transferamount") && h.includes("paymuldate"))) return "SETTLEMENT";
  if (h.includes("anzahltx") || h.some((x) => x.includes("berweisungsbetrag"))) return "SUM";
  if (h.includes("truncatedpan") || (h.includes("tid") && h.includes("transactiondate") && h.includes("amount"))) return "TURNOVER";
  return null;
}

function indici(intestazione: Cella[]): (nome: string) => number {
  const h = intestazione.map(norm);
  return (nome: string) => h.indexOf(norm(nome));
}

const testo = (v: Cella): string => (v === null || v === undefined ? "" : String(v).trim());

/** Chiave di una transazione POS, identica tra Turnover e Settlement. */
function chiavePos(tid: string, d: DataOra, lordo: number, ricevuta: string, op: Operazione): string {
  return `HOBEX|${tid}|${d.giorno}|${d.minuti ?? ""}|${lordo.toFixed(2)}|${ricevuta}${op === "VENDITA" || op === "CAPTURE" ? "" : `|${op}`}`;
}

/** Riconosce il tipo di operazione Hobex dal testo (Authorization, Capture, Pre-Auth, Pre-Auth Reversal, Reversal, anche in tedesco). */
export function operazioneHobex(v: Cella): Operazione | null {
  const t = norm(v);
  if (!t) return null;
  const preaut = /^pre?auth|^preautor|^vorautor|^reserv/.test(t);
  const storno = /reversal|storno|reversa|refund|gutschrift|rueckbuch|ruckbuch|cancel/.test(t);
  if (preaut && storno) return "PREAUT_STORNO";
  if (preaut) return "PREAUT";
  if (storno) return "STORNO";
  if (/^capture|^incasso|^abschluss|^buchung/.test(t)) return "CAPTURE";
  if (/^authori|^autoriz|^sale|^vendita|^kauf|^purchase/.test(t)) return "VENDITA";
  return null;
}

/** Colonna con il tipo di operazione: si riconosce dai valori (almeno metà delle righe con un tipo noto). */
function colonnaOperazione(tab: Tabella): number {
  const righe = tab.slice(1, 200);
  if (!righe.length) return -1;
  for (let c = 0; c < tab[0].length; c++) {
    const noti = righe.filter((r) => operazioneHobex(r[c]) !== null).length;
    if (noti > 0 && noti >= righe.length / 2) return c;
  }
  return -1;
}

/** Aggiunge #n alle chiavi ripetute nello stesso file (due scontrini identici restano due). */
function chiaviUniche<T extends { key: string }>(righe: T[]): T[] {
  const visti = new Map<string, number>();
  for (const r of righe) {
    const n = (visti.get(r.key) ?? 0) + 1;
    visti.set(r.key, n);
    r.key = `${r.key}#${n}`;
  }
  return righe;
}

export interface EsitoHobex {
  tipo: TipoHobex;
  incassi: Incasso[];
  riepiloghi: RiepilogoHobex[];
  scartate: number;
}

export function leggiHobex(tab: Tabella, file: string): EsitoHobex | null {
  const tipo = tab.length ? tipoHobex(tab[0]) : null;
  if (!tipo) return null;
  const col = indici(tab[0]);
  const colOp = tipo === "SUM" ? -1 : colonnaOperazione(tab);
  const incassi: Incasso[] = [];
  const riepiloghi: RiepilogoHobex[] = [];
  let scartate = 0;

  for (const r of tab.slice(1)) {
    if (tipo === "SUM") {
      const h = tab[0].map(norm);
      const i = (pred: (x: string) => boolean) => h.findIndex(pred);
      const lordo = importo(r[i((x) => x === "umsatz")]);
      const dataBon = dataOra(r[i((x) => x.includes("berweisungsdatum"))]);
      if (lordo === null || !dataBon) { scartate++; continue; }
      riepiloghi.push({
        tid: testo(r[i((x) => x === "terminalid")]),
        dataBonifico: dataBon.giorno,
        dataClearing: dataOra(r[i((x) => x === "textbox2")])?.giorno ?? "",
        circuito: testo(r[i((x) => x === "brand")]),
        numeroTx: importo(r[i((x) => x === "anzahltx")]) ?? 0,
        lordo,
        disagio: importo(r[i((x) => x === "disagio")]) ?? 0,
        commissioneTx: importo(r[i((x) => x.startsWith("txgeb"))]) ?? 0,
        iva: importo(r[i((x) => x === "steuer")]) ?? 0,
        netto: importo(r[i((x) => x.includes("berweisungsbetrag"))]) ?? 0,
        sepaRef: testo(r[i((x) => x === "zahlungsreferenz")]),
        file,
      });
      continue;
    }

    const valore = importo(r[col("Amount")]);
    const d = dataOra(r[col("TransactionDate")]);
    if (valore === null || !d) { scartate++; continue; }
    // Tipo di operazione dalla colonna dedicata; senza colonna, un importo negativo è un rimborso.
    const op: Operazione = (colOp > -1 ? operazioneHobex(r[colOp]) : null) ?? (valore < 0 ? "STORNO" : "VENDITA");
    const lordo = Math.abs(valore);
    const tid = testo(r[col("TID")]);
    const ricevuta = testo(r[col("Receipt")]);
    const circuito = testo(r[col("SubFunction")]);
    let accredito: AccreditoHobex | undefined;
    if (tipo === "SETTLEMENT") {
      accredito = {
        dataBonifico: dataOra(r[col("PaymulDate")])?.giorno ?? "",
        disagio: importo(r[col("Disagio")]) ?? 0,
        commissioneTx: importo(r[col("TxFee")]) ?? 0,
        iva: importo(r[col("TAX")]) ?? 0,
        netto: importo(r[col("TransferAmount")]) ?? 0,
        sepaRef: testo(r[col("SePARef")]),
      };
    }
    const pan = col("TruncatedPan") > -1 ? testo(r[col("TruncatedPan")]) : "";
    incassi.push({
      key: chiavePos(tid, d, lordo, ricevuta, op),
      fonte: "HOBEX",
      giorno: d.giorno,
      minuti: d.minuti,
      lordo,
      descrizione: `Terminale ${tid} – ${circuito}${op !== "VENDITA" ? ` · ${{ CAPTURE: "Preautorizzazione incassata", PREAUT: "Preautorizzazione", PREAUT_STORNO: "Preautorizzazione restituita", STORNO: "Rimborso" }[op]}` : ""}`,
      tid,
      circuito,
      ricevuta,
      operazione: op,
      ...(pan ? { pan } : {}),
      accredito,
      file,
    });
  }
  return { tipo, incassi: chiaviUniche(incassi), riepiloghi, scartate };
}

/** Unisce Turnover e Settlement: stessa transazione → un solo incasso, con i dati di accredito se presenti. */
export function unisciHobex(esistenti: Incasso[], nuovi: Incasso[]): Incasso[] {
  const mappa = new Map(esistenti.map((x) => [x.key, x]));
  for (const n of nuovi) {
    const e = mappa.get(n.key);
    if (!e) mappa.set(n.key, n);
    else if (n.accredito && !e.accredito) mappa.set(n.key, { ...e, accredito: n.accredito });
  }
  return [...mappa.values()];
}

// ---------- estratti conto e Hogast (formato libero con mappatura colonne) ----------

export interface Mappatura {
  rigaIntestazione: number;
  data: number;
  importo: number; // -1 se si usano avere/dare
  avere: number;
  descrizione: number[];
}

const ALIAS = {
  data: ["datacontabile", "dataoperazione", "data", "buchungsdatum", "buchungstag", "datum", "valuta", "valutadatum", "date", "bookingdate", "datavaluta", "datapagamento", "zahlungsdatum"],
  importo: ["importo", "betrag", "amount", "importoeur", "betrageur", "umsatz", "summe"],
  avere: ["avere", "entrate", "accrediti", "haben", "eingang", "gutschrift", "credit", "einnahmen"],
  descrizione: ["descrizione", "causale", "descrizioneoperazione", "verwendungszweck", "buchungstext", "dettagli", "description", "ordinante", "auftraggeber", "beneficiario", "nome", "name", "gast", "kunde", "zahler", "riferimento", "referenz", "text", "info"],
};

export function proponiMappatura(tab: Tabella): Mappatura | null {
  for (let r = 0; r < Math.min(tab.length, 30); r++) {
    const h = tab[r].map(norm);
    const trova = (alias: string[]) => {
      for (const a of alias) { const i = h.indexOf(a); if (i > -1) return i; }
      for (const a of alias) { const i = h.findIndex((x) => x.length > 2 && x.startsWith(a)); if (i > -1) return i; }
      return -1;
    };
    const data = trova(ALIAS.data);
    const imp = trova(ALIAS.importo);
    const avere = trova(ALIAS.avere);
    if (data > -1 && (imp > -1 || avere > -1)) {
      const descrizione = h.map((x, i) => (ALIAS.descrizione.some((a) => x.includes(a)) ? i : -1)).filter((i) => i > -1);
      return { rigaIntestazione: r, data, importo: imp, avere, descrizione };
    }
  }
  return null;
}

export function leggiMovimenti(tab: Tabella, m: Mappatura, fonte: Fonte, file: string): { incassi: Incasso[]; scartate: number; uscite: number } {
  const incassi: Incasso[] = [];
  let scartate = 0;
  let uscite = 0;
  for (const r of tab.slice(m.rigaIntestazione + 1)) {
    const d = dataOra(r[m.data]);
    const v = m.importo > -1 ? importo(r[m.importo]) : importo(r[m.avere]);
    if (!d || v === null) { scartate++; continue; }
    if (v <= 0) { uscite++; continue; } // solo entrate
    const descrizione = m.descrizione.map((i) => testo(r[i])).filter(Boolean).join(" · ");
    incassi.push({
      key: `${fonte}|${d.giorno}|${v.toFixed(2)}|${descrizione.toLowerCase().slice(0, 80)}`,
      fonte,
      giorno: d.giorno,
      minuti: d.minuti,
      lordo: cent(v),
      descrizione,
      file,
    });
  }
  return { incassi: chiaviUniche(incassi), scartate, uscite };
}

export function unisciPerChiave(esistenti: Incasso[], nuovi: Incasso[]): Incasso[] {
  const mappa = new Map(esistenti.map((x) => [x.key, x]));
  for (const n of nuovi) if (!mappa.has(n.key)) mappa.set(n.key, n);
  return [...mappa.values()];
}
