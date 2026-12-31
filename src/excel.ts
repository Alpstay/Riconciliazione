// Esportazione Excel del controllo (SheetJS caricato da cdnjs come globale XLSX).

import { fmtG, dataRiga, type AnomaliaHobex, type Bonifico, type Quadratura } from "./match.js";
import { OPERAZIONI, type PagamentoSlope, type RigaControllo, type Stato } from "./types.js";

interface Foglio { "!cols"?: { wch: number }[]; "!autofilter"?: { ref: string } }
interface SheetJS {
  utils: {
    book_new(): unknown;
    aoa_to_sheet(dati: unknown[][]): Foglio;
    book_append_sheet(wb: unknown, ws: Foglio, nome: string): void;
    encode_range(r: { s: { r: number; c: number }; e: { r: number; c: number } }): string;
  };
  write(wb: unknown, opt: { bookType: "xlsx"; type: "array" }): ArrayBuffer;
}
declare const XLSX: SheetJS;

export const ETICHETTE: Record<Stato, string> = {
  OK: "OK",
  IMPORTO_DIVERSO: "Importo diverso",
  MANCA_SU_SLOPE: "Manca su Slope",
  MANCA_INCASSO: "Manca incasso",
  CARTA_SENZA_RISCONTRO: "Carta senza riscontro",
  RIMBORSATO: "Rimborsato",
  RIMBORSO_DA_REGISTRARE: "Rimborso da registrare",
  PREAUT_APERTA: "Preautorizzazione aperta",
  PREAUT_CHIUSA: "Preautorizzazione restituita",
  ESCLUSO: "Escluso",
};

const FONTE: Record<string, string> = { HOBEX: "Hobex (SFTP)", BANCA: "Banca (file)", HOGAST: "Hogast (file)" };

function foglio(dati: unknown[][], larghezze: number[]): Foglio {
  const ws = XLSX.utils.aoa_to_sheet(dati);
  ws["!cols"] = larghezze.map((wch) => ({ wch }));
  if (dati.length > 1) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: dati.length - 1, c: larghezze.length - 1 } }) };
  return ws;
}

export function creaExcel(righe: RigaControllo[], bonifici: Bonifico[], nonControllati: PagamentoSlope[], quadrature: Quadratura[], anomalie: AnomaliaHobex[], nomeStruttura: (id: string) => string, risolte: Record<string, { nota: string; data: string }> = {}): ArrayBuffer {
  const wb = XLSX.utils.book_new();

  const controllo: unknown[][] = [[
    "Stato", "Cosa devo fare", "Dove è arrivato", "Data", "Dettaglio / Circuito / Riferimento", "Importo lordo (€)",
    "Struttura", "Prenotazione", "Ospite su Slope", "Importo su Slope (€)", "Differenza (€)", "Tipo Slope", "Metodo Slope", "Motivo abbinamento", "Verificato", "Nota", "ID pagamento Slope",
  ]];
  for (const r of righe) {
    const lordo = r.incassi.reduce((s, i) => s + (i.operazione === "STORNO" ? -i.lordo : i.operazione === "PREAUT" || i.operazione === "PREAUT_STORNO" ? 0 : i.lordo), 0);
    const slope = r.slope.reduce((s, p) => s + p.importo - p.rimborsato, 0);
    const prop = r.slope[0]?.propertyId ?? r.incassi[0]?.propertyId ?? "";
    controllo.push([
      ETICHETTE[r.stato], r.cosaFare,
      r.incassi.length ? FONTE[r.incassi[0].fonte] : "—",
      fmtG(dataRiga(r)),
      r.incassi.length ? r.incassi.map((i) => i.descrizione).join(" + ") : "Nessun incasso trovato",
      r.incassi.length ? Math.round(lordo * 100) / 100 : 0,
      prop ? nomeStruttura(prop) : "",
      r.slope.map((p) => (p.numeroPrenotazione ? `#${p.numeroPrenotazione}` : "")).filter(Boolean).join(", "),
      r.slope.map((p) => p.ospite ?? "").filter(Boolean).join(", "),
      r.slope.length ? Math.round(slope * 100) / 100 : 0,
      r.differenza,
      r.slope.map((p) => (p.tipo === "EARNEST" ? "Caparra" : p.tipo === "BALANCE" ? "Saldo" : p.tipo)).join(", "),
      r.slope.map((p) => p.metodo).join(", "),
      r.motivo,
      risolte[r.id] ? `Sì, ${risolte[r.id].data}` : "",
      risolte[r.id]?.nota ?? "",
      r.slope.map((p) => p.paymentId).join(", "),
    ]);
  }
  XLSX.utils.book_append_sheet(wb, foglio(controllo, [20, 52, 15, 11, 44, 14, 20, 14, 24, 14, 12, 12, 15, 36, 14, 30, 38]), "Controllo");

  const hobex: unknown[][] = [["Data", "Ora", "Terminale", "Circuito", "Operazione", "Tipo Hobex", "Importo (€)", "Disagio", "Commissione tx", "IVA", "Netto (€)", "Data bonifico", "Riferimento SEPA", "Stato controllo"]];
  for (const r of righe) for (const i of r.incassi) if (i.fonte === "HOBEX") {
    const a = i.accredito;
    hobex.push([fmtG(i.giorno), i.minuti !== null ? `${String(Math.floor(i.minuti / 60)).padStart(2, "0")}:${String(i.minuti % 60).padStart(2, "0")}` : "",
      i.tid ?? "", i.circuito ?? "", OPERAZIONI[i.operazione ?? "VENDITA"].nome, OPERAZIONI[i.operazione ?? "VENDITA"].originale, i.operazione === "STORNO" ? -i.lordo : i.lordo, a?.disagio ?? "", a?.commissioneTx ?? "", a?.iva ?? "", a?.netto ?? "", a ? fmtG(a.dataBonifico) : "In attesa", a?.sepaRef ?? "", ETICHETTE[r.stato]]);
  }
  XLSX.utils.book_append_sheet(wb, foglio(hobex, [11, 7, 11, 18, 30, 18, 12, 9, 13, 8, 11, 13, 26, 24]), "Hobex dettaglio");

  const bon: unknown[][] = [["Data bonifico", "Riferimento SEPA", "N° transazioni", "Lordo (€)", "Disagio (€)", "Commissioni tx (€)", "IVA (€)", "Netto (€)", "Netto da file SUM (€)", "In banca", "Importo in banca (€)", "Differenza banca (€)"]];
  for (const b of bonifici) bon.push([fmtG(b.dataBonifico), b.sepaRef, b.numeroTx, b.lordo, b.disagio, b.commissioneTx, b.iva, b.netto, b.nettoSum ?? "",
    b.inBanca ? `Sì, ${fmtG(b.inBanca.giorno)}` : b.bancaCaricata ? "NON TROVATO" : "Estratto conto non caricato", b.inBanca?.lordo ?? "", b.differenzaBanca ?? ""]);
  XLSX.utils.book_append_sheet(wb, foglio(bon, [13, 26, 14, 11, 11, 16, 9, 11, 19, 26, 18, 18]), "Bonifici Hobex");

  const q: unknown[][] = [["Data", "Struttura", "Transazioni POS", "Lordo POS (€)", "Pagamenti carta Slope", "Carta su Slope (€)", "Differenza (€)", "Righe da sistemare"]];
  for (const x of quadrature) q.push([fmtG(x.giorno), nomeStruttura(x.propertyId), x.posTx, x.posLordo, x.slopeTx, x.slopeCarta, x.differenza, x.aperte]);
  XLSX.utils.book_append_sheet(wb, foglio(q, [11, 20, 15, 13, 20, 16, 13, 18]), "Quadratura giornaliera");

  const an: unknown[][] = [["Data", "Controllo", "Riferimento", "Atteso (€)", "Trovato (€)", "Differenza (€)", "Spiegazione"]];
  for (const a of anomalie) an.push([fmtG(a.giorno), a.tipo, a.riferimento, a.atteso, a.trovato, a.differenza, a.spiegazione]);
  XLSX.utils.book_append_sheet(wb, foglio(an, [11, 13, 40, 11, 11, 13, 70]), "Anomalie Hobex");

  const nc: unknown[][] = [["Data", "Struttura", "Prenotazione", "Ospite", "Importo (€)", "Tipo", "Metodo", "Perché non controllato", "ID pagamento Slope"]];
  for (const p of nonControllati) nc.push([fmtG(p.giorno), nomeStruttura(p.propertyId), p.numeroPrenotazione ? `#${p.numeroPrenotazione}` : "", p.ospite ?? "", p.importo, p.tipo, p.metodo,
    p.incassato === false ? "Su Slope risulta NON incassato: non è denaro ricevuto" : "Metodo o periodo non coperto dai file caricati", p.paymentId]);
  XLSX.utils.book_append_sheet(wb, foglio(nc, [11, 20, 13, 24, 11, 10, 15, 40, 38]), "Slope non controllati");

  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

/** Legge un file Excel in una tabella di celle (prima scheda). */
export function leggiExcel(buf: ArrayBuffer): (string | number | boolean | Date | null)[][] {
  const X = XLSX as unknown as {
    read(b: ArrayBuffer, o: { type: "array"; cellDates: boolean }): { SheetNames: string[]; Sheets: Record<string, unknown> };
    utils: { sheet_to_json(ws: unknown, o: { header: 1; raw: boolean; defval: null }): (string | number | boolean | Date | null)[][] };
  };
  const wb = X.read(buf, { type: "array", cellDates: true });
  return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
}

/** Excel del resoconto per periodo. */
export function creaExcelResoconto(r: import("./resoconto.js").Resoconto, nomeStruttura: (id: string) => string): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const intest = ["Tx POS", "Lordo POS (€)", "Rimborsi POS (€)", "Commissioni Hobex (€)", "Netto Hobex (€)", "POS non su Slope (€)", "Bonifici ospiti (€)", "Hogast (€)", "Incassato (€)", "Carta su Slope (€)", "Bonifico su Slope (€)", "Differenza (€)", "Righe da sistemare"];
  const voci = (v: import("./resoconto.js").Voci) => [v.posTx, v.posLordo, v.posRimborsi, v.posCommissioni, v.posNetto, v.posFuoriSlope, v.bonifici, v.hogast, v.incassato, v.slopeCarta, v.slopeBonifico, v.differenza, v.anomalie];
  const t: unknown[][] = [[r.raggruppa === "anno" ? "Anno" : r.raggruppa === "mese" ? "Mese" : "Giorno", ...intest]];
  for (const x of r.righe) t.push([x.etichetta, ...voci(x)]);
  t.push(["Totale", ...voci(r.totale)]);
  XLSX.utils.book_append_sheet(wb, foglio(t, [16, 8, 13, 15, 19, 15, 18, 17, 11, 13, 16, 18, 13, 16]), "Resoconto");
  const s: unknown[][] = [["Struttura", ...intest]];
  for (const x of r.perStruttura) s.push([nomeStruttura(x.propertyId), ...voci(x)]);
  XLSX.utils.book_append_sheet(wb, foglio(s, [22, 8, 13, 15, 19, 15, 18, 17, 11, 13, 16, 18, 13, 16]), "Per struttura");
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

const METODO: Record<string, string> = { CREDIT_CARD: "Carta", BANK_TRANSFER: "Bonifico", PAYPAL: "PayPal", CASH: "Contanti" };
const STATO_CAPARRA: Record<string, string> = { APERTA: "Aperta", FISCALIZZATA: "Fiscalizzata", RIMBORSATA: "Rimborsata", DA_VERIFICARE: "Da verificare" };

/** Excel delle caparre: un foglio per stato (aperte, fiscalizzate, rimborsate) e il riepilogo per struttura. */
export function creaExcelCaparre(e: import("./caparre.js").ElencoCaparre, nomeStruttura: (id: string) => string): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const intest = ["Data pagamento", "Struttura", "Importo (€)", "Rimborsato (€)", "Netto (€)", "Metodo", "Tipo", "N° prenotazione", "Intestatario", "Stato al " + fmtG(e.a), "Documento", "Data documento", "Fiscalizzata dopo il", "ID pagamento Slope"];
  const riga = (c: import("./caparre.js").Caparra) => [
    fmtG(c.giorno), nomeStruttura(c.propertyId), c.importo, c.rimborsato, c.netto, METODO[c.metodo] ?? c.metodo, c.tipo === "DEPOSIT" ? "Deposito" : "Caparra",
    c.numeroPrenotazione ?? "", c.ospite ?? "", STATO_CAPARRA[c.stato], c.documento ? `${c.documento.tipo === "INVOICE" ? "Fattura" : c.documento.tipo === "RECEIPT" ? "Ricevuta" : c.documento.tipo} ${c.documento.numero}` : "",
    c.documento ? fmtG(c.documento.data) : "", c.fiscalizzataDopo ? fmtG(c.fiscalizzataDopo) : "", c.paymentId,
  ];
  const larg = [14, 20, 12, 14, 12, 10, 10, 15, 26, 18, 18, 14, 18, 38];
  for (const [stato, nome] of [["APERTA", "Aperte"], ["FISCALIZZATA", "Fiscalizzate"], ["DA_VERIFICARE", "Da verificare"], ["RIMBORSATA", "Rimborsate"]] as const) {
    const l = e.caparre.filter((c) => c.stato === stato);
    if ((stato === "RIMBORSATA" || stato === "DA_VERIFICARE") && !l.length) continue;
    const t: unknown[][] = [intest, ...l.map(riga)];
    t.push(["Totale", `${l.length} ${l.length === 1 ? "caparra" : "caparre"}`, l.reduce((s, c) => s + c.importo, 0), l.reduce((s, c) => s + c.rimborsato, 0), l.reduce((s, c) => s + c.netto, 0)]);
    XLSX.utils.book_append_sheet(wb, foglio(t, larg), nome);
  }
  const strutture = [...new Set(e.caparre.map((c) => c.propertyId))];
  const r: unknown[][] = [["Struttura", "Aperte (n)", "Aperte netto (€)", "Fiscalizzate (n)", "Fiscalizzate netto (€)", "Rimborsate (n)"]];
  for (const p of strutture) {
    const l = e.caparre.filter((c) => c.propertyId === p);
    const s = (st: string) => l.filter((c) => c.stato === st);
    r.push([nomeStruttura(p), s("APERTA").length, s("APERTA").reduce((a, c) => a + c.netto, 0), s("FISCALIZZATA").length, s("FISCALIZZATA").reduce((a, c) => a + c.netto, 0), s("RIMBORSATA").length]);
  }
  for (const pr of e.problemi ?? []) r.push([], [`ATTENZIONE: ${pr}`]);
  r.push([], [`Caparre pagate dal ${fmtG(e.da)} al ${fmtG(e.a)}; stato ${e.statoAllaData ? `al ${fmtG(e.a)} (data di emissione dei documenti fiscali)` : `all'ultimo aggiornamento dei dati (${e.letto})`}. Letto il ${e.letto}.`]);
  XLSX.utils.book_append_sheet(wb, foglio(r, [24, 12, 18, 16, 22, 15]), "Riepilogo");
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}
