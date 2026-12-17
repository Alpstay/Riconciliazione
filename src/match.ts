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
import { daSistemare } from "./types.js";
import type { Commissione, Fonte, Giorno, Impostazioni, Incasso, PagamentoSlope, Reparto, RiepilogoHobex, RigaControllo, Stato, TerminalePos } from "./types.js";

/** Valore con segno di un'operazione: vendite +, rimborsi −, preautorizzazioni 0 (non sono denaro incassato). */
export function valore(i: Incasso): number {
  if (i.operazione === "STORNO") return -i.lordo;
  if (i.operazione === "PREAUT" || i.operazione === "PREAUT_STORNO") return 0;
  return i.lordo;
}
/** Incasso netto di una vendita dopo i rimborsi collegati. */
export const nettoIncasso = (i: Incasso): number => cent(i.lordo - (i.rimborsato ?? 0));
const conCollegate = (i: Incasso): Incasso[] => [i, ...(i.collegate ?? [])];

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
    differenza: cent(somma(incassi.map(valore)) - somma(slope.map((s) => s.importo - s.rimborsato))),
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

  // 0b. Operazioni POS: rimborsi (Reversal) e preautorizzazioni (Pre-Auth, Capture, Pre-Auth Reversal)
  consolidaPos(incassi, usatiInc, righe, slopeTutti, usatiSlope, imp);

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
    for (const s of slopeTutti) if (compatibile(i, s) && uguali(nettoIncasso(i), netto(s))) coppie.push({ i, s, p: punteggio(i, s) });
  }
  coppie.sort((a, b) => a.p - b.p);
  for (const { i, s } of coppie) {
    if (usatiInc.has(i.key) || usatiSlope.has(s.paymentId)) continue;
    usatiInc.add(i.key); usatiSlope.add(s.paymentId);
    const cosa = i.fonte === "HOBEX"
      ? (i.accredito ? `Niente. Netto ${euro(i.accredito.netto)} bonificato il ${fmtG(i.accredito.dataBonifico)}` : "Niente. Accredito Hobex non ancora nel file Settlement")
      : "Niente, tutto corrisponde al centesimo";
    const motivo = nomeCoincide(i.descrizione, s.ospite) ? "Stesso importo al centesimo e nome ospite nella causale" : "Stesso importo al centesimo, data vicina" + (i.propertyId ? " e stessa struttura" : "");
    righe.push(riga("OK", conCollegate(i), [s], cosa, motivo));
  }

  // 2a. Più scontrini POS = un pagamento Slope
  for (const s of slopeTutti) {
    if (usatiSlope.has(s.paymentId)) continue;
    const cand = incassi
      .filter((i) => i.fonte === "HOBEX" && !usatiInc.has(i.key) && compatibile(i, s) && nettoIncasso(i) < netto(s) && i.giorno === s.giorno)
      .sort((a, b) => punteggio(a, s) - punteggio(b, s));
    const gruppo = sottoinsiemeSomma(cand, nettoIncasso, netto(s), 4);
    if (gruppo) {
      gruppo.forEach((i) => usatiInc.add(i.key)); usatiSlope.add(s.paymentId);
      righe.push(riga("OK", gruppo.flatMap(conCollegate), [s], "Niente: più transazioni POS registrate come un unico pagamento", `${gruppo.length} transazioni POS = 1 pagamento Slope (somma al centesimo)`));
    }
  }
  // 2b. Uno scontrino POS = più pagamenti Slope
  for (const i of incassi) {
    if (usatiInc.has(i.key) || i.fonte !== "HOBEX") continue;
    const cand = slopeTutti.filter((s) => compatibile(i, s) && netto(s) < nettoIncasso(i) && s.giorno === i.giorno).sort((a, b) => punteggio(i, a) - punteggio(i, b));
    const gruppo = sottoinsiemeSomma(cand, netto, nettoIncasso(i), 3);
    if (gruppo) {
      usatiInc.add(i.key); gruppo.forEach((s) => usatiSlope.add(s.paymentId));
      righe.push(riga("OK", conCollegate(i), gruppo, "Niente: un incasso POS diviso su più pagamenti Slope", `1 transazione POS = ${gruppo.length} pagamenti Slope (somma al centesimo)`));
    }
  }

  // 3. Importo diverso (mai OK): serve un legame forte
  const vicini: { i: Incasso; s: PagamentoSlope; d: number }[] = [];
  for (const i of incassi) {
    if (usatiInc.has(i.key)) continue;
    for (const s of slopeTutti) {
      if (!compatibile(i, s)) continue;
      const d = Math.abs(nettoIncasso(i) - netto(s));
      const limite = Math.min(imp.tolleranzaDiffEuro, (Math.max(nettoIncasso(i), netto(s)) * imp.tolleranzaDiffPerc) / 100);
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
    const diff = cent(nettoIncasso(i) - netto(s));
    righe.push(riga("IMPORTO_DIVERSO", conCollegate(i), [s],
      `Differenza di ${euro(Math.abs(diff))}: ${diff > 0 ? "incassato più di quanto registrato" : "incassato meno di quanto registrato"}`,
      i.fonte === "HOBEX" ? "Stessa struttura, stesso giorno, registrato entro 90 minuti, importo vicino ma non uguale" : "Nome ospite nella causale, importo vicino ma non uguale"));
  }

  // 4a. Incassi rimasti
  for (const i of incassi) {
    if (usatiInc.has(i.key)) continue;
    const senzaTid = i.fonte === "HOBEX" && !terminale(imp, i.tid);
    righe.push(riga("MANCA_SU_SLOPE", conCollegate(i), [], `Registrare ${euro(nettoIncasso(i))} su Slope` + (senzaTid ? " (prima registra il POS nelle impostazioni)" : ""), "Nessun pagamento Slope con lo stesso importo al centesimo"));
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

  const ordine: Record<Stato, number> = { MANCA_SU_SLOPE: 0, MANCA_INCASSO: 1, RIMBORSO_DA_REGISTRARE: 2, IMPORTO_DIVERSO: 3, CARTA_SENZA_RISCONTRO: 4, PREAUT_APERTA: 5, OK: 6, RIMBORSATO: 7, PREAUT_CHIUSA: 8, ESCLUSO: 9 };
  righe.sort((a, b) => ordine[a.stato] - ordine[b.stato] || dataRiga(b).localeCompare(dataRiga(a)));
  return { righe, nonControllati, coperture, incassi };
}

export function dataRiga(r: RigaControllo): Giorno {
  return r.incassi[0]?.giorno ?? r.slope[0]?.giorno ?? "";
}

// ---------- operazioni POS: rimborsi e preautorizzazioni ----------

const istante = (i: Incasso): number => Date.parse(`${i.giorno}T00:00:00Z`) / 60000 + (i.minuti ?? 0);
const stessaCarta = (a: Incasso, b: Incasso): boolean => a.tid === b.tid && (!a.pan || !b.pan || a.pan === b.pan);
const ora2 = (m: number | null): string => (m === null ? "" : ` alle ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);

/**
 * Collega le operazioni POS tra loro prima dell'abbinamento con Slope:
 * - Reversal → alla vendita (Authorization/Capture) della stessa carta e terminale, precedente, con importo residuo sufficiente;
 * - Pre-Auth → al suo Capture (diventa incasso) oppure al suo Pre-Auth Reversal (restituita) oppure resta aperta.
 * Le vendite rimborsate per intero non si cercano su Slope come incassi: si controlla che il rimborso sia registrato.
 */
function consolidaPos(incassi: Incasso[], usatiInc: Set<string>, righe: RigaControllo[], slopeTutti: PagamentoSlope[], usatiSlope: Set<string>, imp: Impostazioni): void {
  const pos = incassi.filter((i) => i.fonte === "HOBEX" && !usatiInc.has(i.key)).sort((a, b) => istante(a) - istante(b));
  const op = (i: Incasso) => i.operazione ?? "VENDITA";
  const vendite = pos.filter((i) => op(i) === "VENDITA" || op(i) === "CAPTURE");
  for (const v of vendite) { v.rimborsato = 0; v.collegate = []; }

  // Rimborsi (Reversal)
  for (const s of pos.filter((i) => op(i) === "STORNO")) {
    const cand = vendite.filter((v) => stessaCarta(v, s) && istante(v) <= istante(s) && v.lordo - (v.rimborsato ?? 0) >= s.lordo - EPS);
    const esatto = cand.filter((v) => uguali(v.lordo - (v.rimborsato ?? 0), s.lordo));
    const v = (esatto.length ? esatto : cand).sort((a, b) => istante(b) - istante(a))[0];
    usatiInc.add(s.key);
    if (v) { v.rimborsato = cent((v.rimborsato ?? 0) + s.lordo); v.collegate!.push(s); continue; }
    righe.push(riga("RIMBORSO_DA_REGISTRARE", [s], [],
      `Controlla su Slope che il rimborso di ${euro(s.lordo)} sia registrato sul pagamento originale`,
      `Rimborso POS del ${fmtG(s.giorno)}${ora2(s.minuti)}: la vendita originale non è nei file caricati (giorno precedente al periodo?)`));
  }

  // Preautorizzazioni (Pre-Auth)
  const restituzioni = pos.filter((i) => op(i) === "PREAUT_STORNO");
  for (const p of pos.filter((i) => op(i) === "PREAUT")) {
    usatiInc.add(p.key);
    const capture = vendite.filter((c) => op(c) === "CAPTURE" && stessaCarta(c, p) && istante(c) >= istante(p) && !c.collegate!.some((x) => x.operazione === "PREAUT"))
      .sort((a, b) => istante(a) - istante(b))[0];
    if (capture) { capture.collegate!.unshift(p); continue; }
    const rest = restituzioni.filter((r) => !usatiInc.has(r.key) && stessaCarta(r, p) && istante(r) >= istante(p)).sort((a, b) => Math.abs(a.lordo - p.lordo) - Math.abs(b.lordo - p.lordo) || istante(a) - istante(b))[0];
    if (rest) {
      usatiInc.add(rest.key);
      righe.push(riga("PREAUT_CHIUSA", [p, rest], [], "Nessuna azione: l'importo bloccato è stato restituito al cliente", `Preautorizzazione del ${fmtG(p.giorno)} restituita il ${fmtG(rest.giorno)}`));
      continue;
    }
    righe.push(riga("PREAUT_APERTA", [p], [],
      `Importo di ${euro(p.lordo)} solo bloccato sulla carta: incassalo (Capture) o restituiscilo. Su Slope non va registrato come pagamento finché non è incassato`,
      `Preautorizzazione del ${fmtG(p.giorno)}${ora2(p.minuti)} senza Capture né restituzione nei file caricati`));
  }
  for (const r of restituzioni) if (!usatiInc.has(r.key)) {
    usatiInc.add(r.key);
    righe.push(riga("PREAUT_CHIUSA", [r], [], "Nessuna azione: preautorizzazione restituita al cliente", "La preautorizzazione d'origine è precedente ai file caricati"));
  }

  // Vendite rimborsate per intero
  for (const v of vendite) {
    if (nettoIncasso(v) > EPS) continue;
    usatiInc.add(v.key);
    const s = slopeTutti.filter((p) => !usatiSlope.has(p.paymentId) && imp.metodiCarta.includes(p.metodo) && (!v.propertyId || p.propertyId === v.propertyId)
      && Math.abs(giorniTra(v.giorno, p.giorno)) <= imp.finestraCartaGiorni && uguali(p.importo, v.lordo))
      .sort((a, b) => b.rimborsato - a.rimborsato)[0];
    if (s && s.rimborsato >= v.lordo - EPS) {
      usatiSlope.add(s.paymentId);
      righe.push(riga("RIMBORSATO", conCollegate(v), [s], "Nessuna azione: pagamento rimborsato, registrato anche su Slope", "Vendita e rimborso POS dello stesso importo; su Slope il pagamento risulta rimborsato"));
    } else if (s) {
      usatiSlope.add(s.paymentId);
      righe.push(riga("RIMBORSO_DA_REGISTRARE", conCollegate(v), [s], `Su Slope il pagamento di ${euro(s.importo)} risulta ancora incassato: registra il rimborso di ${euro(v.lordo)}`, "Il POS ha rimborsato l'intero importo, Slope no"));
    } else {
      righe.push(riga("RIMBORSATO", conCollegate(v), [], "Nessuna azione: vendita e rimborso si annullano e su Slope non c'è un pagamento da correggere", "Vendita rimborsata per intero al POS"));
    }
  }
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
  for (const i of r.incassi) if (i.fonte === "HOBEX" && i.propertyId && !i.fuoriSlope && (i.operazione ?? "VENDITA") !== "STORNO" && valore(i) !== 0) { const q = prendi(i.giorno, i.propertyId); q.posLordo += Math.round(nettoIncasso(i) * 100); q.posTx++; }
  const props = new Set([...mappa.values()].map((q) => q.propertyId));
  for (const s of slope) if (imp.metodiCarta.includes(s.metodo) && giorniPos.has(s.giorno) && props.has(s.propertyId)) {
    const q = prendi(s.giorno, s.propertyId); q.slopeCarta += Math.round((s.importo - s.rimborsato) * 100); q.slopeTx++;
  }
  for (const q of mappa.values()) {
    q.posLordo /= 100; q.slopeCarta /= 100;
    q.differenza = cent(q.posLordo - q.slopeCarta);
    q.aperte = r.righe.filter((x) => daSistemare(x.stato) && dataRiga(x) === q.giorno &&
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
    const lordo = tx.length ? somma(tx.map(valore)) : somma(sum.map((r) => r.lordo));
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
    if (i.fonte !== "HOBEX" || !i.accredito || valore(i) === 0) continue;
    const a = i.accredito;
    const calcolato = cent(i.lordo - a.disagio - a.commissioneTx - a.iva);
    // i rimborsi possono essere scritti con il segno meno: si confrontano i valori assoluti
    if (!uguali(calcolato, a.netto) && !(i.operazione === "STORNO" && uguali(Math.abs(cent(Math.abs(a.netto))), Math.abs(cent(i.lordo - Math.abs(a.disagio) - Math.abs(a.commissioneTx) - Math.abs(a.iva)))))) out.push({
      tipo: "ARITMETICA", giorno: i.giorno, riferimento: `${i.descrizione} · ${euro(i.lordo)}`,
      atteso: calcolato, trovato: a.netto, differenza: cent(a.netto - calcolato),
      spiegazione: "Nel file Settlement lordo − disagio − commissione − IVA non dà il netto bonificato.",
      passi: ["Apri il file Settlement di quel giorno e trova la riga (stesso terminale, ora e importo).", "Rifai il conto: lordo − Disagio − TxFee − TAX.", "Se il conto non torna, scrivi a Hobex indicando terminale, data/ora, importo e riferimento SEPA."],
    });
    const att = i.operazione === "STORNO" ? null : commissioneAttesa(imp, i);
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
