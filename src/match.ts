// Motore di riconciliazione: soldi incassati davvero (Hobex, banca, Hogast) ↔ pagamenti su Slope.
//
// Regola d'oro: una riga è OK solo se gli importi combaciano AL CENTESIMO.
// Ordine dei passaggi (dal più sicuro al meno sicuro):
//  0. arricchimento dalle anagrafiche: POS → reparto/struttura; conto o contratto Hogast → strutture ammesse;
//     POS dei ristoranti e accrediti cumulativi → ESCLUSO (non vanno su Slope)
//  1. stesso importo al centesimo, stessa struttura, data entro la finestra → OK
//  2. più scontrini POS dello stesso giorno = un pagamento Slope (o viceversa), somma al centesimo → OK
//  3. importo vicino ma NON uguale, con legame forte (stessa struttura+giorno o nome ospite) → IMPORTO_DIVERSO
//  4. resto: incasso senza Slope → MANCA_SU_SLOPE; Slope senza incasso → MANCA_INCASSO / CARTA_SENZA_RISCONTRO

import { cent, giorniTra, norm } from "./parse.js";
import type { Commissione, Fonte, Giorno, Impostazioni, Incasso, PagamentoSlope, Reparto, RiepilogoHobex, RigaControllo, Stato, TerminalePos } from "./types.js";

export interface Periodo { da: Giorno; a: Giorno }

export interface Risultato {
  righe: RigaControllo[];
  /** Pagamenti Slope fuori dai metodi/periodi controllati (contanti, PayPal, date non coperte). */
  nonControllati: PagamentoSlope[];
  coperture: Partial<Record<Fonte, Periodo>>;
  /** Incassi arricchiti con struttura/esclusioni (servono a quadratura e controlli). */
  incassi: Incasso[];
}

/** Assegnazione file → conto bancario o contratto Hogast (id anagrafica). */
export type Assegnazioni = Record<string, string>;

const EPS = 0.005;
/** Un bonifico SEPA arriva entro 1-2 giorni lavorativi: gli ultimi 2 giorni dell'estratto non generano allarmi. */
const MARGINE_SEPA = 2;
const uguali = (a: number, b: number): boolean => Math.abs(cent(a) - cent(b)) < EPS;
const somma = (xs: number[]): number => cent(xs.reduce((s, x) => s + Math.round(x * 100), 0) / 100);
const euro = (n: number): string => n.toLocaleString("it-IT", { style: "currency", currency: "EUR" });

export function fmtG(g: Giorno): string {
  return g ? `${g.slice(8, 10)}/${g.slice(5, 7)}/${g.slice(0, 4)}` : "";
}

// ---------- anagrafiche ----------

export function terminale(imp: Impostazioni, tid: string | undefined): TerminalePos | undefined {
  return tid ? imp.terminali.find((t) => t.tid === tid) : undefined;
}
export function reparto(imp: Impostazioni, id: string | undefined): Reparto | undefined {
  return id ? imp.reparti.find((r) => r.id === id) : undefined;
}

/** Applica le anagrafiche agli incassi grezzi (non modifica l'originale). */
export function arricchisci(incassi: Incasso[], imp: Impostazioni, assegn: Assegnazioni): Incasso[] {
  const esclusi = imp.paroleEscluse.map((p) => p.toLowerCase().trim()).filter(Boolean);
  return incassi.map((i0) => {
    const i: Incasso = { ...i0, propertyId: undefined, proprietaAmmesse: undefined, fuoriSlope: undefined };
    if (i.fonte === "HOBEX") {
      const t = terminale(imp, i.tid);
      const r = reparto(imp, t?.repartoId);
      if (t && !t.confrontaSlope) i.fuoriSlope = `POS «${t.nome}» impostato come non registrato su Slope`;
      else if (r && !r.propertyId) i.fuoriSlope = `POS di ${r.nome}: incassi non registrati su Slope`;
      else if (r?.propertyId) i.propertyId = r.propertyId;
    } else {
      const id = assegn[i.file];
      if (i.fonte === "BANCA") {
        const c = imp.conti.find((x) => x.id === id);
        const props = (c?.reparti ?? []).map((rid) => reparto(imp, rid)?.propertyId).filter((x): x is string => !!x);
        if (props.length) i.proprietaAmmesse = props;
        const parola = esclusi.find((p) => i.descrizione.toLowerCase().includes(p));
        if (parola) i.fuoriSlope = `Accredito cumulativo («${parola}» nella causale)`;
      } else {
        const h = imp.hogast.find((x) => x.id === id);
        const p = reparto(imp, h?.repartoId)?.propertyId;
        if (p) i.propertyId = p;
      }
    }
    return i;
  });
}

// ---------- abbinamento ----------

function paroleNome(nome: string | undefined): string[] {
  if (!nome) return [];
  return nome.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z]+/).filter((p) => p.length >= 3);
}

export function nomeCoincide(descrizione: string, nome: string | undefined): boolean {
  const d = descrizione.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const parole = paroleNome(nome);
  return parole.length > 0 && parole.some((p) => new RegExp(`\\b${p}\\b`).test(d));
}

function copertura(incassi: Incasso[], fonte: Fonte): Periodo | undefined {
  const g = incassi.filter((x) => x.fonte === fonte).map((x) => x.giorno).sort();
  return g.length ? { da: g[0], a: g[g.length - 1] } : undefined;
}

/** Sottoinsieme (2..maxK elementi) la cui somma è il target al centesimo. Ricerca esaustiva su pochi candidati. */
function sottoinsiemeSomma<T>(cand: T[], val: (x: T) => number, target: number, maxK: number): T[] | null {
  const n = Math.min(cand.length, 14);
  const tc = Math.round(target * 100);
  let best: T[] | null = null;
  const rec = (start: number, scelti: T[], tot: number): void => {
    if (best) return;
    if (scelti.length >= 2 && tot === tc) { best = [...scelti]; return; }
    if (scelti.length === maxK || tot > tc) return;
    for (let i = start; i < n; i++) { scelti.push(cand[i]); rec(i + 1, scelti, tot + Math.round(val(cand[i]) * 100)); scelti.pop(); }
  };
  rec(0, [], 0);
  return best;
}

/** Chiave stabile di una riga (stessi incassi e stessi pagamenti → stessa chiave), per salvare le risoluzioni. */
export function chiaveRiga(incassi: Incasso[], slope: PagamentoSlope[]): string {
  const s = [...incassi.map((i) => i.key), ...slope.map((p) => p.paymentId)].sort().join("|");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `r${h.toString(36)}${s.length.toString(36)}`;
}

function riga(stato: Stato, incassi: Incasso[], slope: PagamentoSlope[], cosaFare: string, motivo: string): RigaControllo {
  return {
    id: chiaveRiga(incassi, slope),
    stato,
    incassi,
    slope,
    differenza: cent(somma(incassi.map((i) => i.lordo)) - somma(slope.map((s) => s.importo - s.rimborsato))),
    cosaFare,
    motivo,
  };
}

export function riconcilia(incassiGrezzi: Incasso[], slopeRicevuti: PagamentoSlope[], imp: Impostazioni, assegn: Assegnazioni = {}): Risultato {
  const incassi = arricchisci(incassiGrezzi, imp, assegn);
  // Pagamenti che su Slope risultano NON incassati non sono denaro ricevuto: non si abbinano mai.
  const nonIncassati = slopeRicevuti.filter((p) => p.incassato === false);
  const slopeTutti = slopeRicevuti.filter((p) => p.incassato !== false);
  const righe: RigaControllo[] = [];
  const usatiSlope = new Set<string>();
  const usatiInc = new Set<string>();
  const netto = (s: PagamentoSlope): number => cent(s.importo - s.rimborsato);

  // 0. Esclusi
  for (const i of incassi) if (i.fuoriSlope) {
    righe.push(riga("ESCLUSO", [i], [], "Nessuna azione: non va registrato su Slope", i.fuoriSlope));
    usatiInc.add(i.key);
  }

  const metodiPer: Record<Fonte, string[]> = { HOBEX: imp.metodiCarta, BANCA: imp.metodiBonifico, HOGAST: imp.metodiHogast };
  const finestraPer = (f: Fonte): number => (f === "HOBEX" ? imp.finestraCartaGiorni : imp.finestraBonificoGiorni);

  const compatibile = (i: Incasso, s: PagamentoSlope): boolean => {
    if (usatiSlope.has(s.paymentId) || !metodiPer[i.fonte].includes(s.metodo)) return false;
    if (i.propertyId && s.propertyId !== i.propertyId) return false;
    if (i.proprietaAmmesse && !i.proprietaAmmesse.includes(s.propertyId)) return false;
    return Math.abs(giorniTra(i.giorno, s.giorno)) <= finestraPer(i.fonte);
  };
  const punteggio = (i: Incasso, s: PagamentoSlope): number => {
    let p = Math.abs(giorniTra(i.giorno, s.giorno)) * 1440;
    if (i.minuti !== null && s.minuti !== null && i.giorno === s.giorno) p += Math.abs(i.minuti - s.minuti);
    else p += 720;
    if (i.fonte !== "HOBEX" && nomeCoincide(i.descrizione, s.ospite)) p -= 100000;
    return p;
  };

  // 1. Importo identico al centesimo
  const coppie: { i: Incasso; s: PagamentoSlope; p: number }[] = [];
  for (const i of incassi) {
    if (usatiInc.has(i.key)) continue;
    for (const s of slopeTutti) if (compatibile(i, s) && uguali(i.lordo, netto(s))) coppie.push({ i, s, p: punteggio(i, s) });
  }
  coppie.sort((a, b) => a.p - b.p);
  for (const { i, s } of coppie) {
    if (usatiInc.has(i.key) || usatiSlope.has(s.paymentId)) continue;
    usatiInc.add(i.key); usatiSlope.add(s.paymentId);
    const cosa = i.fonte === "HOBEX"
      ? (i.accredito ? `Niente. Netto ${euro(i.accredito.netto)} bonificato il ${fmtG(i.accredito.dataBonifico)}` : "Niente. Accredito Hobex non ancora nel file Settlement")
      : "Niente, tutto corrisponde al centesimo";
    const motivo = nomeCoincide(i.descrizione, s.ospite) ? "Stesso importo al centesimo e nome ospite nella causale" : "Stesso importo al centesimo, data vicina" + (i.propertyId ? " e stessa struttura" : "");
    righe.push(riga("OK", [i], [s], cosa, motivo));
  }

  // 2a. Più scontrini POS = un pagamento Slope
  for (const s of slopeTutti) {
    if (usatiSlope.has(s.paymentId)) continue;
    const cand = incassi
      .filter((i) => i.fonte === "HOBEX" && !usatiInc.has(i.key) && compatibile(i, s) && i.lordo < netto(s) && i.giorno === s.giorno)
      .sort((a, b) => punteggio(a, s) - punteggio(b, s));
    const gruppo = sottoinsiemeSomma(cand, (x) => x.lordo, netto(s), 4);
    if (gruppo) {
      gruppo.forEach((i) => usatiInc.add(i.key)); usatiSlope.add(s.paymentId);
      righe.push(riga("OK", gruppo, [s], "Niente: più transazioni POS registrate come un unico pagamento", `${gruppo.length} transazioni POS = 1 pagamento Slope (somma al centesimo)`));
    }
  }
  // 2b. Uno scontrino POS = più pagamenti Slope
  for (const i of incassi) {
    if (usatiInc.has(i.key) || i.fonte !== "HOBEX") continue;
    const cand = slopeTutti.filter((s) => compatibile(i, s) && netto(s) < i.lordo && s.giorno === i.giorno).sort((a, b) => punteggio(i, a) - punteggio(i, b));
    const gruppo = sottoinsiemeSomma(cand, netto, i.lordo, 3);
    if (gruppo) {
      usatiInc.add(i.key); gruppo.forEach((s) => usatiSlope.add(s.paymentId));
      righe.push(riga("OK", [i], gruppo, "Niente: un incasso POS diviso su più pagamenti Slope", `1 transazione POS = ${gruppo.length} pagamenti Slope (somma al centesimo)`));
    }
  }

  // 3. Importo diverso (mai OK): serve un legame forte
  const vicini: { i: Incasso; s: PagamentoSlope; d: number }[] = [];
  for (const i of incassi) {
    if (usatiInc.has(i.key)) continue;
    for (const s of slopeTutti) {
      if (!compatibile(i, s)) continue;
      const d = Math.abs(i.lordo - netto(s));
      const limite = Math.min(imp.tolleranzaDiffEuro, (Math.max(i.lordo, netto(s)) * imp.tolleranzaDiffPerc) / 100);
      if (d > limite) continue;
      // POS: stessa struttura, stesso giorno e registrazione su Slope entro 90 minuti dalla transazione
      const vicinoOra = i.minuti !== null && s.minuti !== null && Math.abs(i.minuti - s.minuti) <= 90;
      const legame = i.fonte === "HOBEX" ? !!i.propertyId && i.giorno === s.giorno && vicinoOra : nomeCoincide(i.descrizione, s.ospite);
      if (legame) vicini.push({ i, s, d });
    }
  }
  vicini.sort((a, b) => a.d - b.d);
  for (const { i, s } of vicini) {
    if (usatiInc.has(i.key) || usatiSlope.has(s.paymentId)) continue;
    usatiInc.add(i.key); usatiSlope.add(s.paymentId);
    const diff = cent(i.lordo - netto(s));
    righe.push(riga("IMPORTO_DIVERSO", [i], [s],
      `Differenza di ${euro(Math.abs(diff))}: ${diff > 0 ? "incassato più di quanto registrato" : "incassato meno di quanto registrato"}`,
      i.fonte === "HOBEX" ? "Stessa struttura, stesso giorno, registrato entro 90 minuti, importo vicino ma non uguale" : "Nome ospite nella causale, importo vicino ma non uguale"));
  }

  // 4a. Incassi rimasti
  for (const i of incassi) {
    if (usatiInc.has(i.key)) continue;
    const senzaTid = i.fonte === "HOBEX" && !terminale(imp, i.tid);
    righe.push(riga("MANCA_SU_SLOPE", [i], [], `Registrare ${euro(i.lordo)} su Slope` + (senzaTid ? " (prima registra il POS nelle impostazioni)" : ""), "Nessun pagamento Slope con lo stesso importo al centesimo"));
  }

  // 4b. Pagamenti Slope rimasti, solo dove abbiamo dati reali per confrontare
  const coperture: Partial<Record<Fonte, Periodo>> = { HOBEX: copertura(incassi, "HOBEX"), BANCA: copertura(incassi, "BANCA"), HOGAST: copertura(incassi, "HOGAST") };
  const dentro = (g: Giorno, p: Periodo | undefined, margineFine: number): boolean => !!p && g >= p.da && giorniTra(g, p.a) >= margineFine;
  const struttureHobex = new Set(incassi.filter((i) => i.fonte === "HOBEX" && i.propertyId).map((i) => i.propertyId as string));
  const nonControllati: PagamentoSlope[] = [...nonIncassati];
  for (const s of slopeTutti) {
    if (usatiSlope.has(s.paymentId)) continue;
    const bonifico = imp.metodiBonifico.includes(s.metodo) && dentro(s.giorno, coperture.BANCA, MARGINE_SEPA);
    const carta = imp.metodiCarta.includes(s.metodo) && struttureHobex.has(s.propertyId) && dentro(s.giorno, coperture.HOBEX, 0);
    if (bonifico) righe.push(riga("MANCA_INCASSO", [], [s], "Verificare se il bonifico è arrivato o se il pagamento è registrato per errore", "Nessun accredito in banca con lo stesso importo al centesimo"));
    else if (carta) righe.push(riga("CARTA_SENZA_RISCONTRO", [], [s], "Verificare: pagamento online/VCC OTA oppure POS mancante", "Carta su Slope senza transazione POS con lo stesso importo"));
    else nonControllati.push(s);
  }

  const ordine: Record<Stato, number> = { MANCA_SU_SLOPE: 0, MANCA_INCASSO: 1, IMPORTO_DIVERSO: 2, CARTA_SENZA_RISCONTRO: 3, OK: 4, ESCLUSO: 5 };
  righe.sort((a, b) => ordine[a.stato] - ordine[b.stato] || dataRiga(b).localeCompare(dataRiga(a)));
  return { righe, nonControllati, coperture, incassi };
}

export function dataRiga(r: RigaControllo): Giorno {
  return r.incassi[0]?.giorno ?? r.slope[0]?.giorno ?? "";
}

// ---------- quadratura analitica giorno × struttura ----------

export interface Quadratura {
  giorno: Giorno;
  propertyId: string;
  posLordo: number;
  posTx: number;
  slopeCarta: number;
  slopeTx: number;
  /** POS − Slope: deve essere 0,00. */
  differenza: number;
  /** Righe del controllo che spiegano la differenza. */
  aperte: number;
}

export function quadratura(r: Risultato, slope: PagamentoSlope[], imp: Impostazioni): Quadratura[] {
  const giorniPos = new Set(r.incassi.filter((i) => i.fonte === "HOBEX").map((i) => i.giorno));
  const mappa = new Map<string, Quadratura>();
  const prendi = (g: Giorno, p: string): Quadratura => {
    const k = `${g}|${p}`;
    let q = mappa.get(k);
    if (!q) { q = { giorno: g, propertyId: p, posLordo: 0, posTx: 0, slopeCarta: 0, slopeTx: 0, differenza: 0, aperte: 0 }; mappa.set(k, q); }
    return q;
  };
  for (const i of r.incassi) if (i.fonte === "HOBEX" && i.propertyId && !i.fuoriSlope) { const q = prendi(i.giorno, i.propertyId); q.posLordo += Math.round(i.lordo * 100); q.posTx++; }
  const props = new Set([...mappa.values()].map((q) => q.propertyId));
  for (const s of slope) if (imp.metodiCarta.includes(s.metodo) && giorniPos.has(s.giorno) && props.has(s.propertyId)) {
    const q = prendi(s.giorno, s.propertyId); q.slopeCarta += Math.round((s.importo - s.rimborsato) * 100); q.slopeTx++;
  }
  for (const q of mappa.values()) {
    q.posLordo /= 100; q.slopeCarta /= 100;
    q.differenza = cent(q.posLordo - q.slopeCarta);
    q.aperte = r.righe.filter((x) => x.stato !== "OK" && x.stato !== "ESCLUSO" && dataRiga(x) === q.giorno &&
      (x.incassi.some((i) => i.fonte === "HOBEX" && i.propertyId === q.propertyId) || x.slope.some((s) => s.propertyId === q.propertyId && imp.metodiCarta.includes(s.metodo)))).length;
  }
  return [...mappa.values()].sort((a, b) => b.giorno.localeCompare(a.giorno) || a.propertyId.localeCompare(b.propertyId));
}

// ---------- controlli analitici Hobex ----------

export interface AnomaliaHobex {
  tipo: "ARITMETICA" | "COMMISSIONE" | "SUM" | "BANCA";
  giorno: Giorno;
  riferimento: string;
  atteso: number;
  trovato: number;
  differenza: number;
  spiegazione: string;
  passi: string[];
}

export function commissioneDi(imp: Impostazioni, circuito: string | undefined): Commissione | undefined {
  const c = norm(circuito);
  if (!c) return undefined;
  const alias = (x: Commissione) => x.alias.split(",").map(norm).filter(Boolean);
  return imp.commissioni.find((x) => alias(x).includes(c)) ?? imp.commissioni.find((x) => alias(x).some((a) => a.length > 2 && c.startsWith(a)));
}

/** Commissioni attese (IVA esclusa) secondo contratto, o null se il contratto non è impostato. */
export function commissioneAttesa(imp: Impostazioni, i: Incasso): number | null {
  const c = commissioneDi(imp, i.circuito);
  if (!c || (c.disagioPerc === null && c.feeFissa === null)) return null;
  return cent((i.lordo * (c.disagioPerc ?? 0)) / 100 + (c.feeFissa ?? 0));
}

export interface Bonifico {
  sepaRef: string;
  dataBonifico: Giorno;
  numeroTx: number;
  lordo: number;
  disagio: number;
  commissioneTx: number;
  iva: number;
  commissioni: number;
  netto: number;
  /** Netto dal file SUM, se caricato. */
  nettoSum: number | null;
  inBanca: Incasso | null;
  /** Importo in banca − netto atteso (0 = ok). */
  differenzaBanca: number | null;
  bancaCaricata: boolean;
}

export function bonificiHobex(incassi: Incasso[], riepiloghi: RiepilogoHobex[]): Bonifico[] {
  const perRef = new Map<string, Incasso[]>();
  for (const i of incassi) if (i.fonte === "HOBEX" && i.accredito?.sepaRef) {
    const l = perRef.get(i.accredito.sepaRef) ?? [];
    l.push(i);
    perRef.set(i.accredito.sepaRef, l);
  }
  for (const r of riepiloghi) if (r.sepaRef && !perRef.has(r.sepaRef)) perRef.set(r.sepaRef, []);
  const banca = incassi.filter((i) => i.fonte === "BANCA");
  const out: Bonifico[] = [];
  for (const [ref, tx] of perRef) {
    const sum = riepiloghi.filter((r) => r.sepaRef === ref);
    const nettoSum = sum.length ? somma(sum.map((r) => r.netto)) : null;
    const netto = tx.length ? somma(tx.map((t) => t.accredito!.netto)) : (nettoSum ?? 0);
    const lordo = tx.length ? somma(tx.map((t) => t.lordo)) : somma(sum.map((r) => r.lordo));
    const disagio = tx.length ? somma(tx.map((t) => t.accredito!.disagio)) : somma(sum.map((r) => r.disagio));
    const commissioneTx = tx.length ? somma(tx.map((t) => t.accredito!.commissioneTx)) : somma(sum.map((r) => r.commissioneTx));
    const iva = tx.length ? somma(tx.map((t) => t.accredito!.iva)) : somma(sum.map((r) => r.iva));
    const atteso = nettoSum ?? netto;
    const perRif = banca.find((b) => b.descrizione.replace(/\s/g, "").includes(ref));
    const inBanca = perRif ?? banca.find((b) => uguali(b.lordo, atteso) && /hobex/i.test(b.descrizione)) ?? null;
    out.push({
      sepaRef: ref,
      dataBonifico: tx[0]?.accredito?.dataBonifico ?? sum[0]?.dataBonifico ?? "",
      numeroTx: tx.length || sum.reduce((s, r) => s + r.numeroTx, 0),
      lordo, disagio, commissioneTx, iva,
      commissioni: cent(disagio + commissioneTx + iva),
      netto,
      nettoSum,
      inBanca,
      differenzaBanca: inBanca ? cent(inBanca.lordo - atteso) : null,
      bancaCaricata: banca.length > 0,
    });
  }
  return out.sort((a, b) => b.dataBonifico.localeCompare(a.dataBonifico));
}

/** Tutti i controlli al centesimo sugli accrediti Hobex. */
export function controlliHobex(incassi: Incasso[], riepiloghi: RiepilogoHobex[], bonifici: Bonifico[], imp: Impostazioni): AnomaliaHobex[] {
  const out: AnomaliaHobex[] = [];
  for (const i of incassi) {
    if (i.fonte !== "HOBEX" || !i.accredito) continue;
    const a = i.accredito;
    const calcolato = cent(i.lordo - a.disagio - a.commissioneTx - a.iva);
    if (!uguali(calcolato, a.netto)) out.push({
      tipo: "ARITMETICA", giorno: i.giorno, riferimento: `${i.descrizione} · ${euro(i.lordo)}`,
      atteso: calcolato, trovato: a.netto, differenza: cent(a.netto - calcolato),
      spiegazione: "Nel file Settlement lordo − disagio − commissione − IVA non dà il netto bonificato.",
      passi: ["Apri il file Settlement di quel giorno e trova la riga (stesso terminale, ora e importo).", "Rifai il conto: lordo − Disagio − TxFee − TAX.", "Se il conto non torna, scrivi a Hobex indicando terminale, data/ora, importo e riferimento SEPA."],
    });
    const att = commissioneAttesa(imp, i);
    const reale = cent(a.disagio + a.commissioneTx);
    if (att !== null && reale - att > EPS) out.push({
      tipo: "COMMISSIONE", giorno: i.giorno, riferimento: `${i.descrizione} · ${euro(i.lordo)}`,
      atteso: att, trovato: reale, differenza: cent(reale - att),
      spiegazione: `Hobex ha trattenuto ${euro(reale)} (IVA esclusa), il contratto prevede ${euro(att)} per ${commissioneDi(imp, i.circuito)?.circuito}.`,
      passi: ["Controlla in Impostazioni → Commissioni che percentuale e fisso del circuito siano quelli del contratto in vigore.", "Se sono giusti, raccogli le righe segnalate (Excel, foglio «Anomalie Hobex»).", "Invia a Hobex la richiesta di verifica/rimborso con elenco transazioni e differenza totale."],
    });
  }
  for (const b of bonifici) {
    if (b.nettoSum !== null && b.numeroTx && !uguali(b.nettoSum, b.netto)) out.push({
      tipo: "SUM", giorno: b.dataBonifico, riferimento: b.sepaRef, atteso: b.netto, trovato: b.nettoSum, differenza: cent(b.nettoSum - b.netto),
      spiegazione: "Il riepilogo SUM non coincide con la somma delle singole transazioni del Settlement.",
      passi: ["Verifica di aver caricato tutti i file Settlement di quel bonifico (a volte arrivano in più file).", "Se mancano, caricali: il controllo si aggiorna da solo.", "Se ci sono tutti, segnala a Hobex il riferimento SEPA e la differenza."],
    });
    const sumR = riepiloghi.filter((r) => r.sepaRef === b.sepaRef);
    if (sumR.length && b.numeroTx) {
      const lordoSum = somma(sumR.map((r) => r.lordo));
      if (!uguali(lordoSum, b.lordo) && uguali(b.nettoSum ?? b.netto, b.netto)) out.push({
        tipo: "SUM", giorno: b.dataBonifico, riferimento: b.sepaRef, atteso: b.lordo, trovato: lordoSum, differenza: cent(lordoSum - b.lordo),
        spiegazione: "Il lordo del SUM non coincide con il lordo delle transazioni.",
        passi: ["Carica tutti i file Settlement di quel bonifico.", "Se il lordo resta diverso, segnala a Hobex il riferimento SEPA."],
      });
    }
    if (b.differenzaBanca !== null && Math.abs(b.differenzaBanca) >= EPS) out.push({
      tipo: "BANCA", giorno: b.inBanca!.giorno, riferimento: b.sepaRef, atteso: b.nettoSum ?? b.netto, trovato: b.inBanca!.lordo, differenza: b.differenzaBanca,
      spiegazione: "L'accredito in banca con questo riferimento SEPA non è uguale al netto comunicato da Hobex.",
      passi: ["Apri l'estratto conto alla data indicata e controlla l'importo accreditato.", "Verifica che nel bonifico non siano compensati storni o chargeback (cercali nei file Hobex).", "Se non c'è una spiegazione, chiedi a Hobex il dettaglio del bonifico."],
    });
  }
  return out.sort((a, b) => b.giorno.localeCompare(a.giorno));
}
