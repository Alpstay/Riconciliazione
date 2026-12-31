// Interfaccia della piattaforma di riconciliazione Alpstay: menu laterale, controllo al centesimo,
// guida passo per passo sulle anomalie e anagrafiche complete nelle impostazioni.

import { decodifica, leggiCsv, leggiHobex, leggiMovimenti, proponiMappatura, unisciHobex, unisciPerChiave, spostaGiorno, type Mappatura, type Tabella } from "./parse.js";
import { bonificiHobex, valore, commissioneAttesa, controlliHobex, dataRiga, fmtG, quadratura, riconcilia, terminale, type AnomaliaHobex, type Assegnazioni, type Bonifico, type Quadratura, type Risultato } from "./match.js";
import { cercaSaldiAperti, leggiPagamenti, spiegaErrore, SERVER } from "./slope.js";
import { creaExcel, creaExcelCaparre, creaExcelResoconto, ETICHETTE, leggiExcel } from "./excel.js";
import { componiCaparre, defalcatePerGiorno, leggiCaparre, totali, vecchia, type Caparra, type ElencoCaparre } from "./caparre.js";
import { calcolaResoconto, type Raggruppa, type Resoconto, type Voci } from "./resoconto.js";
import { guidaRiga, type AzionePasso } from "./guida.js";
import { ESEMPIO } from "./esempio.js";
import { apriFileArchivio, aBase64, CARTELLA, creaFileArchivio, daBase64, fileNelPeriodo, impronteArchiviate, INDICE, sha256, validaFileArchivio, validaIndice, type IndiceArchivio, type VoceArchivio } from "./archivio.js";
import { aad, cifra, decifra, PasswordErrata, valida, APP, type ContenutoHobex, type ContenutoImpostazioni, type ContenutoPagamenti, type FeedHobex, type FeedImpostazioni, type FeedPagamenti } from "./feed.js";
import {
  IMPOSTAZIONI_DEFAULT, METODI_SLOPE, STRUTTURE_SLOPE, migraImpostazioni, daSistemare, OPERAZIONI,
  type Commissione, type ContoBancario, type ContrattoHogast, type Fonte, type Impostazioni, type Incasso, type PagamentoSlope, type Reparto, type RiepilogoHobex, type RigaControllo, type Stato, type TerminalePos,
} from "./types.js";

// ---------- runtime claude (capability) ----------
interface ClaudeRuntime { use(nome: string): Promise<unknown> }
declare global { interface Window { claude?: ClaudeRuntime } }
type Mcp = Parameters<typeof leggiPagamenti>[0];
interface Downloads { save(r: { filename: string; data: ArrayBuffer | Blob }): Promise<{ status: string }> }
interface DocSnap { exists: boolean; data(): unknown }
interface Db {
  doc(p: string): { get(): Promise<DocSnap>; set(d: unknown): Promise<void>; delete(): Promise<void> };
  collection(p: string): { get(): Promise<{ docs: DocSnap[] }> };
}

let mcp: Mcp | null = null;
let downloads: Downloads | null = null;
let db: Db | null = null;

// ---------- stato ----------
interface FileCaricato { nome: string; fonte: Fonte; tipo: string; righe: number; da: string; a: string; avviso?: string; sha?: string }
/** File originale appena caricato, per l'archivio storico. */
interface Originale { buf: ArrayBuffer; sha: string }
interface InAttesa { nome: string; fonte: Fonte; tab: Tabella; mappa: Mappatura; orig?: Originale }
interface Verifica { id: string; nota: string; data: string }

let incassi: Incasso[] = [];
let riepiloghi: RiepilogoHobex[] = [];
const files: FileCaricato[] = [];
const assegnazioni: Assegnazioni = {};
let inAttesa: InAttesa | null = null;
let pagamenti: PagamentoSlope[] | null = null;
let aggiornamentoSlope = "";
let datiDiProva = false;
let imp: Impostazioni = structuredClone(IMPOSTAZIONI_DEFAULT);
let impSalvate: Impostazioni = structuredClone(IMPOSTAZIONI_DEFAULT);
let modificato = false;
let risultato: Risultato | null = null;
let bonifici: Bonifico[] = [];
let anomalie: AnomaliaHobex[] = [];
let quadrature: Quadratura[] = [];
const verifiche: Record<string, Verifica> = {};
const filtro = { stati: new Set<Stato>(), struttura: "", fonte: "", testo: "", limite: 200, mostraVerificate: false };
const aperte = new Set<string>();
const passiFatti: Record<string, Set<number>> = {};
const candidati: Record<string, string> = {};
/** "claude" = artefatto su claude.ai (connettore La Scatola); "github" = pagina su GitHub Pages (file cifrati del repository). */
let modo: "claude" | "github" = "github";
let password: string | null = null;
/** Archivio storico (archivio/ nel repository): indice pubblicato, file caricati non ancora archiviati, file d'archivio scaricati in questa sessione. */
let indiceArchivio: IndiceArchivio | null = null;
const daArchiviare: VoceArchivio[] = [];
const scaricatiArchivio: string[] = [];
let feedPag: ContenutoPagamenti | null = null;
let metaPag: FeedPagamenti | null = null;
let metaHobex: FeedHobex | null = null;
let metaImp: FeedImpostazioni | null = null;
const periodoScelto = { da: "", a: "" };
/** Passi della pagina Carica file che l'utente ha scelto di saltare (5 = banca, 6 = Hogast). */
const saltati = new Set<number>();
const incassiAttivi = (): Incasso[] => incassi.filter((i) => (!periodoScelto.da || i.giorno >= periodoScelto.da) && (!periodoScelto.a || i.giorno <= periodoScelto.a));

// ---------- utilità DOM ----------
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const esc = (v: unknown): string => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const euro = (n: number): string => n.toLocaleString("it-IT", { style: "currency", currency: "EUR" });
const ora = (m: number | null): string => (m === null ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const nomeStruttura = (id: string): string => imp.reparti.find((r) => r.propertyId === id)?.nome ?? STRUTTURE_SLOPE[id] ?? `Struttura ${id.slice(0, 8)}`;
const nuovoId = (): string => Math.random().toString(36).slice(2, 9);
const FONTI: Record<Fonte, string> = { HOBEX: "Hobex", BANCA: "Banca", HOGAST: "Hogast" };
const oggi = (): string => new Date().toLocaleDateString("it-IT", { timeZone: "Europe/Rome" });

function avviso(msg: string, tipo: "ok" | "err" | "info" = "info"): void {
  const el = $("#avviso");
  el.textContent = msg;
  el.className = `avviso ${tipo}`;
  el.hidden = !msg;
  if (msg && tipo !== "err") setTimeout(() => { if (el.textContent === msg) el.hidden = true; }, 6000);
}

// ---------- navigazione ----------
const PAGINE = ["controllo", "resoconto", "caparre", "quadratura", "carica", "accrediti", "pos", "reparti", "conti", "hogast", "commissioni", "regole", "backup", "guida"];

function vai(hash: string): void {
  if (location.hash !== `#${hash}`) location.hash = hash; else mostraPagina();
}

function mostraPagina(): void {
  const h = location.hash.slice(1);
  const pagina = PAGINE.includes(h) ? h : risultato ? "controllo" : "carica";
  document.querySelectorAll<HTMLElement>("main > section.pagina").forEach((s) => { s.hidden = s.id !== `p-${pagina}`; });
  document.querySelectorAll<HTMLAnchorElement>("nav a[href^='#']").forEach((a) => a.classList.toggle("attivo", a.getAttribute("href") === `#${pagina}`));
  $("main").scrollTop = 0;
  window.scrollTo({ top: 0 });
}

function aggiornaBadge(): void {
  const aperti = risultato ? risultato.righe.filter((r) => daSistemare(r.stato) && !verifiche[r.id]).length : 0;
  const tidNuovi = tidNonRegistrati().length;
  const set = (id: string, n: number, cls = "err") => { const b = $(`#b-${id}`); b.textContent = n ? String(n) : ""; b.className = `nb ${n ? cls : ""}`; };
  set("controllo", aperti);
  set("accrediti", anomalie.length);
  set("pos", tidNuovi, "warn");
  set("quadratura", quadrature.filter((q) => q.differenza !== 0).length, "warn");
}

// ---------- impostazioni (condivise via db, altrimenti nel browser) ----------
const CHIAVE_LOCALE = "alpstay-riconciliazione-impostazioni";
const CHIAVE_DATA = "alpstay-riconciliazione-salvate-il";
const CHIAVE_VERIFICHE = "alpstay-riconciliazione-verifiche";
const CHIAVE_PASSWORD = "alpstay-riconciliazione-password";
const leggiLocale = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const scriviLocale = (k: string, v: string | null): void => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* browser senza storage */ } };

async function caricaImpostazioni(): Promise<void> {
  try { const s = localStorage.getItem(CHIAVE_LOCALE); if (s) imp = migraImpostazioni(JSON.parse(s)); } catch { /* browser senza storage */ }
  if (db) {
    try {
      const snap = await db.doc("impostazioni/condivise").get();
      if (snap.exists) imp = migraImpostazioni(snap.data());
    } catch { /* resta la copia locale */ }
    try {
      const v = await db.collection("verifiche").get();
      for (const d of v.docs) { const x = d.data() as Verifica; if (x?.id) verifiche[x.id] = x; }
    } catch { /* nessuna verifica salvata */ }
  } else {
    try { Object.assign(verifiche, JSON.parse(leggiLocale(CHIAVE_VERIFICHE) ?? "{}")); } catch { /* nessuna */ }
  }
  impSalvate = structuredClone(imp);
}

async function salvaImpostazioni(): Promise<void> {
  const dup = imp.terminali.map((t) => t.tid.trim()).filter((t, i, a) => t && a.indexOf(t) !== i);
  if (dup.length) { avviso(`Terminale ${dup[0]} registrato due volte: correggi prima di salvare.`, "err"); return; }
  if (imp.terminali.some((t) => !t.tid.trim())) { avviso("C'è un terminale senza TID: compilalo o eliminalo.", "err"); return; }
  imp.terminali.forEach((t) => { t.tid = t.tid.trim(); });
  const copia = JSON.parse(JSON.stringify(imp));
  scriviLocale(CHIAVE_LOCALE, JSON.stringify(copia));
  scriviLocale(CHIAVE_DATA, new Date().toISOString());
  let condivise = false;
  if (db) { try { await db.doc("impostazioni/condivise").set(copia); condivise = true; } catch { /* solo locale */ } }
  impSalvate = structuredClone(imp);
  segnaModificato(false);
  avviso(condivise ? "Impostazioni salvate per tutto lo staff." : modo === "github" ? "Impostazioni salvate su questo computer. Per lo staff: Backup → «Pubblica per lo staff»." : "Impostazioni salvate su questo computer.", "ok");
  ricalcola();
}

function segnaModificato(v = true): void {
  modificato = v;
  $("#barraModifiche").hidden = !v;
}

// ---------- caricamento file ----------
async function leggiTabella(nome: string, buf: ArrayBuffer): Promise<Tabella> {
  if (/\.(xlsx|xls|xlsm)$/i.test(nome)) {
    if (typeof (window as unknown as { XLSX?: unknown }).XLSX === "undefined") throw new Error("la libreria Excel non è ancora caricata: riprova tra un istante.");
    return leggiExcel(buf);
  }
  if (/\.pdf$/i.test(nome)) throw new Error("PDF non supportato: scarica l'estratto conto in CSV o Excel dall'home banking.");
  return leggiCsv(decodifica(buf));
}

function periodo(xs: { giorno: string }[]): { da: string; a: string } {
  const g = xs.map((x) => x.giorno).sort();
  return { da: g[0] ?? "", a: g[g.length - 1] ?? "" };
}

/** Riconosce il conto bancario o il contratto Hogast dal nome file o dal contenuto. */
function riconosciAnagrafica(nome: string, tab: Tabella, fonte: Fonte): string {
  const testo = `${nome} ${tab.slice(0, 40).map((r) => r.join(" ")).join(" ")}`.toLowerCase().replace(/\s/g, "");
  if (fonte === "BANCA") {
    const attivi = imp.conti.filter((c) => c.attivo);
    const c = attivi.find((c) => (c.iban && testo.includes(c.iban.toLowerCase().replace(/\s/g, "").slice(-10))) ||
      c.riconoscimento.split(",").map((p) => p.trim().toLowerCase().replace(/\s/g, "")).some((p) => p && testo.includes(p)));
    return c?.id ?? (attivi.length === 1 ? attivi[0].id : "");
  }
  const attivi = imp.hogast.filter((h) => h.attivo);
  const h = attivi.find((h) => h.codice && testo.includes(h.codice.toLowerCase().replace(/\s/g, "")));
  return h?.id ?? (attivi.length === 1 ? attivi[0].id : "");
}

const TIPO_HOBEX = { TURNOVER: "Transazioni", SETTLEMENT: "Accrediti dettaglio", SUM: "Accrediti riepilogo" } as const;

async function caricaFile(lista: FileList | File[], fonteScelta: Fonte): Promise<void> {
  if (datiDiProva) svuota(true);
  for (const f of Array.from(lista)) {
    if (files.some((x) => x.nome === f.name)) { avviso(`${f.name} è già caricato.`, "info"); continue; }
    try {
      const buf = await f.arrayBuffer();
      const orig: Originale = { buf, sha: await sha256(buf) };
      const doppio = files.find((x) => x.sha === orig.sha);
      if (doppio) { avviso(`${f.name} è identico a ${doppio.nome}, già caricato.`, "info"); continue; }
      const tab = await leggiTabella(f.name, buf);
      const hobex = leggiHobex(tab, f.name);
      if (hobex) {
        const copia = structuredClone({ incassi: hobex.incassi, riepiloghi: hobex.riepiloghi }); // righe del solo file, prima dell'unione
        incassi = unisciHobex(incassi, hobex.incassi);
        for (const r of hobex.riepiloghi) if (!riepiloghi.some((x) => x.sepaRef === r.sepaRef && x.circuito === r.circuito && x.tid === r.tid)) riepiloghi.push(r);
        const p = hobex.tipo === "SUM" ? periodo(hobex.riepiloghi.map((r) => ({ giorno: r.dataBonifico }))) : periodo(hobex.incassi);
        const fc: FileCaricato = { nome: f.name, fonte: "HOBEX", tipo: TIPO_HOBEX[hobex.tipo], righe: hobex.incassi.length + hobex.riepiloghi.length, ...p, avviso: hobex.scartate ? `${hobex.scartate} righe illeggibili` : undefined, sha: orig.sha };
        files.push(fc);
        preparaArchivio(fc, orig, copia.incassi, copia.riepiloghi);
        continue;
      }
      if (fonteScelta === "HOBEX") throw new Error("non sembra un file Hobex (Turnover, Settlement o SUM).");
      const mappa = proponiMappatura(tab);
      if (!mappa) { inAttesa = { nome: f.name, fonte: fonteScelta, tab, mappa: { rigaIntestazione: 0, data: 0, importo: 1, avere: -1, descrizione: [2] }, orig }; disegnaMappatura(); continue; }
      aggiungiMovimenti(f.name, fonteScelta, tab, mappa, orig);
    } catch (e) {
      avviso(`${f.name}: ${(e as Error).message}`, "err");
    }
  }
  if (!datiDiProva) pagamenti = null; // file cambiati: il controllo va riavviato (passo 8)
  disegnaFile();
  ricalcola();
}

function aggiungiMovimenti(nome: string, fonte: Fonte, tab: Tabella, mappa: Mappatura, orig?: Originale): void {
  const m = leggiMovimenti(tab, mappa, fonte, nome);
  const copia = orig ? structuredClone(m.incassi) : [];
  incassi = unisciPerChiave(incassi, m.incassi);
  assegnazioni[nome] = riconosciAnagrafica(nome, tab, fonte);
  const avv = [m.scartate ? `${m.scartate} righe senza data/importo` : "", m.uscite ? `${m.uscite} uscite ignorate` : ""].filter(Boolean).join(", ");
  const fc: FileCaricato = { nome, fonte, tipo: "Movimenti in entrata", righe: m.incassi.length, ...periodo(m.incassi), avviso: avv || undefined, sha: orig?.sha };
  files.push(fc);
  if (orig) preparaArchivio(fc, orig, copia, [], mappa);
}

// ---------- archivio storico (archivio/ nel repository): i file caricati non si cancellano mai ----------
/** Mette in coda per l'archivio un file appena caricato, se non è già archiviato. */
function preparaArchivio(fc: FileCaricato, orig: Originale, righeIncassi: Incasso[], righeRiepiloghi: RiepilogoHobex[], mappa?: Mappatura): void {
  if (datiDiProva || impronteArchiviate(indiceArchivio).has(orig.sha) || daArchiviare.some((v) => v.sha256 === orig.sha)) return;
  daArchiviare.push({
    nome: fc.nome, fonte: fc.fonte, tipo: fc.tipo, sha256: orig.sha, caricato_il: new Date().toISOString(), da: fc.da, a: fc.a, righe: fc.righe,
    originale: aBase64(orig.buf), ...(mappa ? { mappa } : {}), ...(fc.avviso ? { avviso: fc.avviso } : {}), incassi: righeIncassi, riepiloghi: righeRiepiloghi,
  });
}

function disegnaArchivio(): void {
  const box = document.getElementById("archivio");
  if (!box) return;
  const n = indiceArchivio?.file.length ?? 0;
  const voci = indiceArchivio?.file.flatMap((f) => f.voci) ?? [];
  const per = (fonte: Fonte) => voci.filter((v) => v.fonte === fonte).length;
  const dal = voci.map((v) => v.da).filter(Boolean).sort()[0], al = voci.map((v) => v.a).filter(Boolean).sort().at(-1);
  const stato = modo === "claude"
    ? "Su claude.ai l'archivio del repository non si legge: aprilo dalla pagina GitHub."
    : indiceArchivio
      ? `In archivio: ${voci.length} file in ${n} ${n === 1 ? "caricamento" : "caricamenti"} (Hobex ${per("HOBEX")}, banca ${per("BANCA")}, Hogast ${per("HOGAST")})${dal ? `, dal ${fmtG(dal)} al ${fmtG(al!)}` : ""}.`
      : "Archivio ancora vuoto.";
  const coda = daArchiviare.length
    ? `<p><b>${daArchiviare.length} file da archiviare</b>: ${daArchiviare.map((v) => esc(v.nome)).join(", ")}.</p>
       <div class="azioni">${password ? "" : `<input type="password" id="pwdArchivio" placeholder="Password dei dati" aria-label="Password dei dati" autocomplete="off">`}<button class="primario" id="btnArchivia">Scarica il file d'archivio</button></div>`
    : `<p class="nota">Tutti i file caricati sono già in archivio.</p>`;
  const scaricati = scaricatiArchivio.length
    ? `<p class="nota">Da caricare nel repository, nella cartella <b>${CARTELLA}/</b> (Add file → Upload files): ${scaricatiArchivio.map(esc).join(", ")}. Finché non è caricato, il file è solo sul tuo computer.</p>`
    : "";
  box.innerHTML = `<h3>Archivio storico</h3>
    <p class="nota">Ogni file Hobex, estratto conto e Hogast caricato si conserva per sempre, cifrato, nella cartella ${CARTELLA}/ del repository: originale e righe lette. «Svuota» e «×» tolgono il file solo da questa schermata.</p>
    <p>${esc(stato)}</p>${coda}${scaricati}
    ${modo === "github" && n ? `<div class="azioni"><button id="btnDaArchivio">Carica dall'archivio il periodo scelto</button></div>` : ""}`;
  document.getElementById("btnArchivia")?.addEventListener("click", archivia);
  document.getElementById("btnDaArchivio")?.addEventListener("click", caricaDaArchivio);
}

async function archivia(): Promise<void> {
  if (!daArchiviare.length) return;
  const pwd = password ?? ((document.getElementById("pwdArchivio") as HTMLInputElement | null)?.value || null);
  if (!pwd || pwd.length < 10) { avviso("Scrivi la password dei dati per cifrare l'archivio.", "err"); return; }
  if (!password) {
    // una password sbagliata renderebbe l'archivio illeggibile: la provo sui file cifrati già pubblicati
    const prova = metaImp ? decifra(metaImp.enc, pwd, aad("impostazioni")) : metaPag ? decifra(metaPag.enc, pwd, aad("pagamenti")) : null;
    if (prova) { try { await prova; } catch { avviso("Password errata: l'archivio non è stato creato.", "err"); return; } }
  }
  for (const v of daArchiviare) if (v.fonte !== "HOBEX") v.assegnazione = assegnazioni[v.nome] ?? "";
  const { nome, file } = await creaFileArchivio(daArchiviare, pwd, "pagina");
  await salvaFile(nome, new Blob([JSON.stringify(file)], { type: "application/json" }));
  scaricatiArchivio.push(nome);
  daArchiviare.length = 0;
  disegnaArchivio();
  avviso(`Archivio pronto: carica ${nome} nella cartella ${CARTELLA}/ del repository.`, "ok");
}

async function scaricaIndiceArchivio(): Promise<void> {
  try {
    const r = await fetch(`${INDICE}?t=${Date.now()}`, { cache: "no-store" });
    indiceArchivio = r.ok ? validaIndice(await r.json()) : null;
  } catch { indiceArchivio = null; }
  // file caricati prima che l'indice arrivasse: tolgo quelli già archiviati
  const gia = impronteArchiviate(indiceArchivio);
  for (let i = daArchiviare.length - 1; i >= 0; i--) if (gia.has(daArchiviare[i].sha256)) daArchiviare.splice(i, 1);
  disegnaArchivio();
}

/** Aggiunge alla schermata un file dell'archivio, con le righe lette al momento del caricamento. */
function caricaVoce(v: VoceArchivio): boolean {
  if (files.some((x) => x.nome === v.nome || x.sha === v.sha256)) return false;
  if (v.fonte === "HOBEX") {
    incassi = unisciHobex(incassi, structuredClone(v.incassi));
    for (const r of v.riepiloghi) if (!riepiloghi.some((x) => x.sepaRef === r.sepaRef && x.circuito === r.circuito && x.tid === r.tid)) riepiloghi.push(r);
  } else {
    incassi = unisciPerChiave(incassi, structuredClone(v.incassi));
    assegnazioni[v.nome] = v.assegnazione ?? "";
  }
  files.push({ nome: v.nome, fonte: v.fonte, tipo: `${v.tipo} · dall'archivio`, righe: v.righe, da: v.da, a: v.a, avviso: v.avviso, sha: v.sha256 });
  return true;
}

async function caricaDaArchivio(): Promise<void> {
  if (!indiceArchivio) return;
  if (!password) { avviso("Sblocca prima i dati con la password.", "err"); mostraSblocco(true); return; }
  const p = periodoControllo();
  const scelti = fileNelPeriodo(indiceArchivio, p);
  if (!scelti.length) { avviso("Nell'archivio non ci sono file di questo periodo.", "info"); return; }
  if (datiDiProva) svuota(true);
  let n = 0;
  for (const f of scelti) {
    try {
      const r = await fetch(`${CARTELLA}/${encodeURIComponent(f.file)}`, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const c = await apriFileArchivio(validaFileArchivio(await r.json()), password);
      for (const v of c.voci) if ((!p || ((!v.da || v.da <= p.a) && (!v.a || v.a >= p.da))) && caricaVoce(v)) n++;
    } catch (e) { avviso(`${f.file}: ${e instanceof PasswordErrata ? "password diversa da quella dei dati" : (e as Error).message}`, "err"); }
  }
  pagamenti = null;
  disegnaFile(); ricalcola();
  avviso(n ? `${n} file caricati dall'archivio${p ? ` per il periodo dal ${fmtG(p.da)} al ${fmtG(p.a)}` : ""}.` : "I file dell'archivio di questo periodo sono già sulla schermata.", n ? "ok" : "info");
}

/** Riscarica il file originale di un file caricato dall'archivio (prova). */
async function scaricaOriginale(nome: string): Promise<void> {
  if (!indiceArchivio || !password) return;
  const sha = files.find((x) => x.nome === nome)?.sha;
  const f = indiceArchivio.file.find((x) => x.voci.some((v) => v.sha256 === sha));
  if (!f) return;
  const r = await fetch(`${CARTELLA}/${encodeURIComponent(f.file)}`, { cache: "no-store" });
  const v = (await apriFileArchivio(validaFileArchivio(await r.json()), password)).voci.find((x) => x.sha256 === sha);
  if (v) await salvaFile(v.nome, new Blob([daBase64(v.originale) as BlobPart]));
}

/** Toglie il file solo dalla schermata: se è in coda per l'archivio, resta in coda. */
function rimuoviFile(nome: string): void {
  const i = files.findIndex((f) => f.nome === nome);
  if (i < 0) return;
  files.splice(i, 1);
  incassi = incassi.filter((x) => x.file !== nome);
  riepiloghi = riepiloghi.filter((x) => x.file !== nome);
  delete assegnazioni[nome];
  if (!datiDiProva) pagamenti = null;
  disegnaFile();
  ricalcola();
}

function disegnaMappatura(): void {
  const box = $("#mappatura");
  if (!inAttesa) { box.hidden = true; box.innerHTML = ""; return; }
  const { tab, mappa, nome } = inAttesa;
  const intest = tab[mappa.rigaIntestazione] ?? [];
  const opzioni = (sel: number, vuota = false) => (vuota ? `<option value="-1">—</option>` : "") + intest.map((h, i) => `<option value="${i}" ${i === sel ? "selected" : ""}>${esc(h || `Colonna ${i + 1}`)}</option>`).join("");
  const anteprima = tab.slice(mappa.rigaIntestazione, mappa.rigaIntestazione + 5).map((r) => `<tr>${r.slice(0, 8).map((c) => `<td>${esc(c instanceof Date ? c.toLocaleDateString("it-IT") : c)}</td>`).join("")}</tr>`).join("");
  box.hidden = false;
  box.innerHTML = `
    <h3>Indica le colonne di «${esc(nome)}»</h3>
    <ol class="passi-mini"><li>Controlla nell'anteprima qual è la riga con le intestazioni e scrivi il suo numero.</li><li>Scegli la colonna della data e quella dell'importo (o, se la banca separa entrate e uscite, la colonna delle entrate).</li><li>Scegli la colonna con la causale: serve per riconoscere il nome dell'ospite.</li></ol>
    <div class="campi">
      <label>Riga intestazioni<input type="number" id="mRiga" min="1" value="${mappa.rigaIntestazione + 1}"></label>
      <label>Data<select id="mData">${opzioni(mappa.data)}</select></label>
      <label>Importo<select id="mImp">${opzioni(mappa.importo, true)}</select></label>
      <label>oppure Entrate / Avere<select id="mAvere">${opzioni(mappa.avere, true)}</select></label>
      <label>Causale<select id="mDesc">${opzioni(mappa.descrizione[0] ?? -1, true)}</select></label>
    </div>
    <div class="scroll"><table class="mini">${anteprima}</table></div>
    <div class="azioni"><button class="primario" id="mOk">Usa queste colonne</button><button id="mNo">Annulla</button></div>`;
  $("#mRiga").addEventListener("change", (e) => { inAttesa!.mappa.rigaIntestazione = Math.max(0, Number((e.target as HTMLInputElement).value) - 1); disegnaMappatura(); });
  $("#mOk").addEventListener("click", () => {
    const n = (id: string) => Number(($(id) as HTMLSelectElement).value);
    const m: Mappatura = { rigaIntestazione: inAttesa!.mappa.rigaIntestazione, data: n("#mData"), importo: n("#mImp"), avere: n("#mAvere"), descrizione: [n("#mDesc")].filter((x) => x > -1) };
    if (m.importo < 0 && m.avere < 0) { avviso("Scegli la colonna Importo o la colonna Entrate.", "err"); return; }
    aggiungiMovimenti(inAttesa!.nome, inAttesa!.fonte, inAttesa!.tab, m, inAttesa!.orig);
    inAttesa = null; disegnaMappatura(); disegnaFile(); ricalcola();
  });
  $("#mNo").addEventListener("click", () => { inAttesa = null; disegnaMappatura(); });
}

function tidNonRegistrati(): string[] {
  return [...new Set(incassi.filter((i) => i.tid && !terminale(imp, i.tid)).map((i) => i.tid as string))].sort();
}

function disegnaFile(): void {
  for (const fonte of ["HOBEX", "BANCA", "HOGAST"] as Fonte[]) {
    const l = files.filter((f) => f.fonte === fonte);
    const sel = (f: FileCaricato) => {
      if (fonte === "HOBEX") return "";
      const opz = fonte === "BANCA" ? imp.conti.filter((c) => c.attivo).map((c) => [c.id, `${c.nome}${c.banca ? ` – ${c.banca}` : ""}`]) : imp.hogast.filter((h) => h.attivo).map((h) => [h.id, h.nome]);
      return `<label class="assegna">${fonte === "BANCA" ? "Conto" : "Contratto"}<select data-assegna="${esc(f.nome)}"><option value="">— tutti / non indicato —</option>${opz.map(([v, t]) => `<option value="${esc(v)}" ${assegnazioni[f.nome] === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
    };
    $(`#file-${fonte}`).innerHTML = l.length
      ? l.map((f) => `<li><div><b>${esc(f.nome)}</b><span>${esc(f.tipo)} · ${f.righe} righe${f.da ? ` · ${fmtG(f.da)}${f.a !== f.da ? `–${fmtG(f.a)}` : ""}` : ""}</span>${f.avviso ? `<em>${esc(f.avviso)}</em>` : ""}${sel(f)}${f.tipo.endsWith("dall'archivio") ? `<button class="link" data-originale="${esc(f.nome)}">Scarica l'originale</button>` : ""}</div><button class="x" data-rimuovi="${esc(f.nome)}" aria-label="Togli ${esc(f.nome)} dalla schermata (resta in archivio)">×</button></li>`).join("")
      : `<li class="vuoto">Nessun file</li>`;
  }
  document.querySelectorAll<HTMLButtonElement>("[data-rimuovi]").forEach((b) => b.addEventListener("click", () => rimuoviFile(b.dataset.rimuovi as string)));
  document.querySelectorAll<HTMLButtonElement>("[data-originale]").forEach((b) => b.addEventListener("click", () => scaricaOriginale(b.dataset.originale as string)));
  document.querySelectorAll<HTMLSelectElement>("[data-assegna]").forEach((s) => s.addEventListener("change", () => { assegnazioni[s.dataset.assegna as string] = s.value; ricalcola(); }));
  const nuovi = tidNonRegistrati();
  const box = $("#tidAvviso");
  box.hidden = nuovi.length === 0;
  disegnaArchivio();
  box.innerHTML = nuovi.length ? `Nei file ci sono terminali non registrati: <b>${nuovi.map(esc).join(", ")}</b>. <a href="#pos">Registrali in Impostazioni → Terminali POS</a> per sapere a quale struttura appartengono.` : "";
  aggiornaPeriodo();
}

function periodoControllo(): { da: string; a: string } | null {
  const att = incassiAttivi();
  if (!att.length) return null;
  const p = periodo(att);
  const margine = Math.max(imp.finestraCartaGiorni, att.some((i) => i.fonte !== "HOBEX") ? imp.finestraBonificoGiorni : 0);
  return { da: spostaGiorno(p.da, -margine), a: spostaGiorno(p.a, margine) };
}

function aggiornaPeriodo(): void {
  const p = periodoControllo();
  $("#periodo").textContent = p ? `Slope dal ${fmtG(p.da)} al ${fmtG(p.a)}` : "Carica i file degli incassi";
  ($("#btnSlope") as HTMLButtonElement).disabled = !p;
  $("#btnSlope").textContent = pagamenti && !datiDiProva ? "Rileggi Slope" : "Leggi Slope e confronta";
  disegnaPassi();
}

function impostaPeriodo(da: string, a: string): void {
  if (da && a && da > a) [da, a] = [a, da];
  periodoScelto.da = da; periodoScelto.a = a;
  ($("#pDa") as HTMLInputElement).value = da; ($("#pA") as HTMLInputElement).value = a;
  if (!datiDiProva) pagamenti = null; // periodo cambiato: il controllo va riavviato (passo 8)
  ricalcola();
}

type EsitoPasso = { stato: "ok" | "todo" | "warn" | "skip" | "opt"; etichetta: string; testo: string };

function disegnaPassi(): void {
  if (!document.getElementById("passo-1")) return;
  const att = incassiAttivi();
  const per = periodoScelto.da && periodoScelto.a ? { da: periodoScelto.da, a: periodoScelto.a } : incassi.length ? periodo(incassi) : null;
  const giorni = (x: { da: string; a: string }) => Math.round((Date.parse(x.a) - Date.parse(x.da)) / 86400000) + 1;
  const e: Record<number, EsitoPasso> = {};

  // 1. Dati
  if (modo === "claude") e[1] = mcp ? { stato: "ok", etichetta: "OK", testo: "La Scatola è collegata: i pagamenti Slope si leggono in diretta." } : { stato: "warn", etichetta: "Da sistemare", testo: "Il connettore La Scatola non è disponibile in questa vista." };
  else if (!metaPag && !metaHobex && !metaImp) e[1] = { stato: "opt", etichetta: "Nessun dato automatico", testo: "Nel repository non ci sono ancora dati pubblicati: carica i file a mano ai passi 3–6." };
  else e[1] = password ? { stato: "ok", etichetta: "OK", testo: "Dati sbloccati su questo computer." } : { stato: "todo", etichetta: "Da fare", testo: "Scrivi la password dei dati per aprire i pagamenti Slope e i file Hobex." };
  $("#t-passo-1").textContent = modo === "claude" ? "Collegamento a La Scatola" : "Sblocca i dati";

  // 2. Periodo
  e[2] = periodoScelto.da && periodoScelto.a
    ? { stato: "ok", etichetta: "OK", testo: `Dal ${fmtG(periodoScelto.da)} al ${fmtG(periodoScelto.a)} · ${giorni(periodoScelto)} giorni.` }
    : per ? { stato: "ok", etichetta: "OK", testo: `Tutto il periodo dei file caricati: dal ${fmtG(per.da)} al ${fmtG(per.a)}.` }
    : { stato: "todo", etichetta: "Da fare", testo: "Scegli le date oppure premi «Ieri» o «Ultimi 7 giorni»." };

  // 3. Hobex
  const hob = att.filter((i) => i.fonte === "HOBEX");
  const conAccr = hob.filter((i) => i.accredito).length;
  e[3] = hob.length
    ? { stato: "ok", etichetta: "OK", testo: `${hob.length} transazioni POS nel periodo${conAccr ? `, ${conAccr} con accredito Hobex` : ". Manca il file Settlement: lordo, commissioni e netto non si possono controllare"}.` }
    : incassi.some((i) => i.fonte === "HOBEX") ? { stato: "warn", etichetta: "Fuori periodo", testo: "I file Hobex caricati non hanno transazioni nel periodo scelto: controlla le date al passo 2." }
    : { stato: "todo", etichetta: "Da fare", testo: modo === "github" ? "Nessun file Hobex: si caricano da soli quando l'automazione SFTP è attiva, altrimenti caricali qui." : "Carica i file CSV di Hobex." };

  // 4. Terminali
  const tidPeriodo = [...new Set(hob.map((i) => i.tid).filter((t): t is string => !!t))];
  const mancanti = tidPeriodo.filter((t) => !terminale(imp, t));
  e[4] = !hob.length ? { stato: "opt", etichetta: "Non serve", testo: "Serve solo quando ci sono incassi POS." }
    : mancanti.length ? { stato: "warn", etichetta: "Da sistemare", testo: `${mancanti.length === 1 ? "Un terminale non è registrato" : `${mancanti.length} terminali non sono registrati`}: senza struttura il confronto non è preciso.` }
    : { stato: "ok", etichetta: "OK", testo: `${tidPeriodo.length === 1 ? "Il terminale è registrato" : `Tutti i ${tidPeriodo.length} terminali sono registrati`} e assegnati a una struttura.` };

  // 5. Banca
  const fileBanca = incassi.filter((i) => i.fonte === "BANCA");
  const banca = att.filter((i) => i.fonte === "BANCA");
  const fineBanca = fileBanca.map((i) => i.giorno).sort().at(-1) ?? "";
  if (saltati.has(5)) e[5] = { stato: "skip", etichetta: "Saltato", testo: "I bonifici non vengono controllati in questo giro. Premi di nuovo il pulsante per annullare." };
  else if (!fileBanca.length) e[5] = { stato: "todo", etichetta: "Da fare", testo: "Carica l'estratto conto del periodo, oppure salta questo passo." };
  else if (per && fineBanca < spostaGiorno(per.a, -2)) e[5] = { stato: "warn", etichetta: "Incompleto", testo: `L'estratto conto arriva solo al ${fmtG(fineBanca)}: carica quello più recente, altrimenti i bonifici successivi risultano mancanti.` };
  else e[5] = { stato: "ok", etichetta: "OK", testo: `${banca.length} accrediti nel periodo, estratto conto fino al ${fmtG(fineBanca)}.` };

  // 6. Hogast
  const hog = att.filter((i) => i.fonte === "HOGAST");
  e[6] = saltati.has(6) ? { stato: "skip", etichetta: "Saltato", testo: "Hogast non viene controllato in questo giro." }
    : hog.length ? { stato: "ok", etichetta: "OK", testo: `${hog.length} pagamenti Hogast nel periodo.` }
    : incassi.some((i) => i.fonte === "HOGAST") ? { stato: "warn", etichetta: "Fuori periodo", testo: "Il file Hogast non ha pagamenti nel periodo scelto." }
    : { stato: "opt", etichetta: "Facoltativo", testo: "Carica il file Hogast se nel periodo ci sono pagamenti con link, altrimenti salta." };

  // 7. Slope
  if (modo === "claude") e[7] = pagamenti && !datiDiProva ? { stato: "ok", etichetta: "OK", testo: `${pagamenti.length} pagamenti Slope letti alle ${aggiornamentoSlope}.` } : { stato: "opt", etichetta: "All'avvio", testo: "Vengono letti in diretta da La Scatola quando premi «Avvia il controllo»." };
  else if (!metaPag) e[7] = { stato: "warn", etichetta: "Mancano", testo: "I pagamenti Slope non sono ancora pubblicati nel repository: avvisa chi gestisce la piattaforma." };
  else if (!feedPag) e[7] = { stato: "todo", etichetta: "Da fare", testo: "Sblocca i dati al passo 1." };
  else {
    const vecchio = oreFa(metaPag.generated_at) > 20;
    const scoperto = per && per.da < metaPag.from;
    e[7] = scoperto ? { stato: "warn", etichetta: "Periodo troppo vecchio", testo: `I pagamenti Slope disponibili partono dal ${fmtG(metaPag.from)}: scegli un periodo più recente.` }
      : { stato: vecchio ? "warn" : "ok", etichetta: vecchio ? "Dati vecchi" : "OK", testo: `${metaPag.counts.pagamenti} pagamenti Slope, aggiornati il ${quando(metaPag.generated_at)}${vecchio ? ": l'aggiornamento automatico non è andato a buon fine" : " (si aggiornano alle 6:37 e alle 11:37)"}.` };
  }

  // 8. Avvio
  const motivi: string[] = [];
  if (e[1].stato === "todo" || e[1].stato === "warn") motivi.push("passo 1");
  if (e[2].stato !== "ok") motivi.push("passo 2");
  if (![e[3], e[5], e[6]].some((x) => x.stato === "ok")) motivi.push("almeno una fonte di incassi (passo 3, 5 o 6)");
  if (e[4].stato === "warn") motivi.push("passo 4");
  if (e[5].stato === "todo") motivi.push("passo 5 (carica o salta)");
  if (modo === "github" && e[7].stato !== "ok" && e[7].etichetta !== "Dati vecchi") motivi.push("passo 7");
  const pronto = motivi.length === 0;
  e[8] = risultato && !datiDiProva ? { stato: "ok", etichetta: "OK", testo: "Controllo fatto. Apri «Controllo pagamenti» per vedere i risultati; se cambi file o periodo, premi di nuovo." }
    : pronto ? { stato: "todo", etichetta: "Pronto", testo: "Tutto pronto: avvia il controllo." }
    : { stato: "opt", etichetta: "In attesa", testo: `Prima completa: ${motivi.join(", ")}.` };
  ($("#btnAvvia") as HTMLButtonElement).disabled = !pronto;
  ($("#btnAvvia") as HTMLButtonElement).textContent = risultato && !datiDiProva ? "Rifai il controllo al centesimo" : "Avvia il controllo al centesimo";

  for (let n = 1; n <= 8; n++) {
    const li = $(`#passo-${n}`);
    li.className = `passo ${e[n].stato}`;
    (li.querySelector(".esito") as HTMLElement).textContent = e[n].stato === "ok" ? `✓ ${e[n].etichetta}` : e[n].etichetta;
    (li.querySelector(".dettaglio-esito") as HTMLElement).textContent = e[n].testo;
  }
  document.querySelectorAll<HTMLButtonElement>("[data-salta]").forEach((b) => {
    const n = Number(b.dataset.salta);
    b.textContent = saltati.has(n) ? "Annulla: voglio controllarlo" : n === 5 ? "Salta: oggi non controllo i bonifici" : "Salta: niente Hogast in questo periodo";
  });
}

// ---------- Slope ----------
async function leggiSlope(): Promise<void> {
  const p = periodoControllo();
  if (!p) { vai("carica"); return; }
  if (modo === "github") { usaFeedPagamenti(p); return; }
  if (!mcp) { avviso("Questa copia della pagina non può usare il connettore La Scatola: aprila da claude.ai con il connettore attivo.", "err"); return; }
  const btn = $("#btnSlope") as HTMLButtonElement;
  btn.disabled = true;
  try {
    const metodi = [...new Set([...imp.metodiCarta, ...imp.metodiBonifico, ...imp.metodiHogast])];
    const r = await leggiPagamenti(mcp, p.da, p.a, metodi, (m) => { $("#avanzamento").textContent = m; });
    pagamenti = r.pagamenti;
    aggiornamentoSlope = r.aggiornamento;
    datiDiProva = false;
    $("#avanzamento").textContent = `${r.pagamenti.length} pagamenti Slope · letti alle ${r.aggiornamento.split(", ")[1] ?? r.aggiornamento}`;
    ricalcola();
    vai("controllo");
  } catch (e) {
    $("#avanzamento").textContent = "";
    avviso(spiegaErrore(e), "err");
  } finally {
    btn.disabled = false;
    aggiornaPeriodo();
  }
}

// ---------- calcolo ----------
function ricalcola(): void {
  const att = incassiAttivi();
  risultato = pagamenti ? riconcilia(att, pagamenti, imp, assegnazioni) : null;
  bonifici = bonificiHobex(att, riepiloghi.filter((r) => (!periodoScelto.da || r.dataBonifico >= periodoScelto.da) && (!periodoScelto.a || r.dataBonifico <= periodoScelto.a)));
  anomalie = controlliHobex(att, riepiloghi, bonifici, imp);
  quadrature = risultato && pagamenti ? quadratura(risultato, pagamenti, imp) : [];
  disegnaControllo();
  disegnaQuadratura();
  disegnaAccrediti();
  disegnaResoconto();
  aggiornaBadge();
  aggiornaPeriodo();
}

// ---------- pagina Controllo ----------
/** Importo mostrato per una riga: incasso netto (vendite − rimborsi); per sole preautorizzazioni, l'importo bloccato. */
function importoRiga(r: RigaControllo): number {
  if (r.incassi.length && r.incassi.every((i) => i.operazione === "PREAUT" || i.operazione === "PREAUT_STORNO")) return r.incassi.find((i) => i.operazione === "PREAUT")?.lordo ?? r.incassi[0].lordo;
  return Math.round(r.incassi.reduce((s, i) => s + valore(i), 0) * 100) / 100;
}
const nomeOp = (i: Incasso): string => (i.fonte === "HOBEX" ? OPERAZIONI[i.operazione ?? "VENDITA"].nome : "");

const STATI: Stato[] = ["MANCA_SU_SLOPE", "MANCA_INCASSO", "RIMBORSO_DA_REGISTRARE", "IMPORTO_DIVERSO", "CARTA_SENZA_RISCONTRO", "PREAUT_APERTA", "OK", "RIMBORSATO", "PREAUT_CHIUSA", "ESCLUSO"];
const CLASSE: Record<Stato, string> = { OK: "ok", RIMBORSATO: "ok", PREAUT_CHIUSA: "neutro", IMPORTO_DIVERSO: "warn", MANCA_SU_SLOPE: "err", MANCA_INCASSO: "err", RIMBORSO_DA_REGISTRARE: "err", CARTA_SENZA_RISCONTRO: "warn", PREAUT_APERTA: "warn", ESCLUSO: "neutro" };

function righeFiltrate(): RigaControllo[] {
  if (!risultato) return [];
  const t = filtro.testo.toLowerCase().trim().replace(",", ".");
  return risultato.righe.filter((r) => {
    const problema = daSistemare(r.stato);
    if (problema && verifiche[r.id] && !filtro.mostraVerificate && !filtro.stati.size) return false;
    if (filtro.stati.size && !filtro.stati.has(r.stato)) return false;
    if (filtro.fonte && !r.incassi.some((i) => i.fonte === filtro.fonte)) return false;
    if (filtro.struttura && !(r.slope.some((s) => s.propertyId === filtro.struttura) || r.incassi.some((i) => i.propertyId === filtro.struttura))) return false;
    if (t) {
      const testo = [...r.incassi.map((i) => `${i.descrizione} ${i.lordo.toFixed(2)} ${i.tid ?? ""}`), ...r.slope.map((s) => `${s.ospite ?? ""} ${s.numeroPrenotazione ?? ""} ${s.importo.toFixed(2)}`)].join(" ").toLowerCase();
      if (!testo.includes(t)) return false;
    }
    return true;
  });
}

function disegnaControllo(): void {
  const vuoto = $("#controlloVuoto");
  const pieno = $("#controlloPieno");
  if (!risultato) {
    vuoto.hidden = false; pieno.hidden = true;
    vuoto.innerHTML = incassi.length
      ? `<h3>File caricati: ora leggi Slope</h3><p>Premi <b>«Leggi Slope e confronta»</b> in alto: la piattaforma scarica da La Scatola i pagamenti del periodo e li confronta al centesimo con gli incassi.</p>`
      : `<h3>Inizia caricando gli incassi</h3><ol><li>Vai su <a href="#carica">Carica file</a> e carica i CSV Hobex, l'estratto conto e i file Hogast.</li><li>Premi «Leggi Slope e confronta».</li><li>Lavora le righe rosse e ambra seguendo la guida passo per passo.</li></ol><p>Vuoi vedere come funziona? <button id="btnProva2">Prova con dati di esempio</button></p>`;
    $("#btnProva2")?.addEventListener("click", caricaProva);
    return;
  }
  vuoto.hidden = true; pieno.hidden = false;
  $("#provaEtichetta").hidden = !datiDiProva;
  $("#aggiornato").textContent = datiDiProva || !aggiornamentoSlope ? "" : `Slope letto il ${aggiornamentoSlope}`;
  const aperte_ = (s: Stato) => risultato!.righe.filter((r) => r.stato === s && (!daSistemare(s) || !verifiche[r.id]));
  const verificate = risultato.righe.filter((r) => daSistemare(r.stato) && verifiche[r.id]).length;
  $("#kpi").innerHTML = STATI.map((s) => {
    const l = aperte_(s);
    const tot = l.reduce((t, r) => t + (r.incassi.length ? importoRiga(r) : r.slope.reduce((a, p) => a + p.importo, 0)), 0);
    return `<button class="kpi ${CLASSE[s]} ${filtro.stati.has(s) ? "attivo" : ""}" data-stato="${s}" aria-pressed="${filtro.stati.has(s)}"><span>${ETICHETTE[s]}</span><b>${l.length}</b><small>${euro(tot)}</small></button>`;
  }).join("");
  document.querySelectorAll<HTMLButtonElement>("#kpi .kpi").forEach((b) => b.addEventListener("click", () => {
    const s = b.dataset.stato as Stato;
    if (filtro.stati.has(s)) filtro.stati.delete(s); else filtro.stati.add(s);
    filtro.limite = 200;
    disegnaControllo();
  }));
  const chk = $("#mostraVerificate") as HTMLInputElement;
  chk.checked = filtro.mostraVerificate;
  $("#contaVerificate").textContent = String(verificate);

  const righe = righeFiltrate();
  const mostrate = righe.slice(0, filtro.limite);
  $("#tabella").innerHTML = `
    <table class="stack controllo">
      <thead><tr><th>Stato</th><th>Fonte</th><th>Data</th><th>Dettaglio</th><th class="num">Incassato</th><th>Struttura</th><th>Prenotazione</th><th>Ospite su Slope</th><th class="num">Su Slope</th><th class="num">Differenza</th><th>Cosa devo fare</th></tr></thead>
      <tbody>${mostrate.map(rigaHtml).join("") || `<tr><td colspan="11" class="vuoto">Nessuna riga con questi filtri.</td></tr>`}</tbody>
    </table>
    ${righe.length > filtro.limite ? `<button id="altre" class="secondario">Mostra altre ${Math.min(200, righe.length - filtro.limite)} righe (di ${righe.length})</button>` : ""}
    <p class="nota">${risultato.nonControllati.length} pagamenti Slope non controllati: contanti, PayPal, date fuori dai file caricati${risultato.nonControllati.some((p) => p.incassato === false) ? ` e ${risultato.nonControllati.filter((p) => p.incassato === false).length} pagamenti che su Slope risultano «non incassati» (non sono denaro ricevuto)` : ""}. Sono nel foglio «Slope non controllati» dell'Excel.</p>`;
  $("#altre")?.addEventListener("click", () => { filtro.limite += 200; disegnaControllo(); });
  document.querySelectorAll<HTMLTableRowElement>("#tabella tr[data-id]").forEach((tr) => tr.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("button, input, a, textarea")) return;
    const id = tr.dataset.id as string;
    if (aperte.has(id)) aperte.delete(id); else aperte.add(id);
    disegnaControllo();
  }));
  collegaGuide();
}

function rigaHtml(r: RigaControllo): string {
  const lordo = importoRiga(r);
  const slope = r.slope.reduce((s, p) => s + p.importo - p.rimborsato, 0);
  const prop = r.slope[0]?.propertyId ?? r.incassi[0]?.propertyId;
  const fonte = r.incassi[0] ? FONTI[r.incassi[0].fonte] : "—";
  const vendite = r.incassi.filter((i) => valore(i) > 0);
  const rimborsi = r.incassi.filter((i) => i.operazione === "STORNO");
  const dettaglio = !r.incassi.length ? "Nessun incasso trovato"
    : r.incassi.length === 1 ? r.incassi[0].descrizione
    : rimborsi.length && vendite.length ? `${r.incassi[0].descrizione.split(" · ")[0]} · vendita ${euro(vendite.reduce((a, i) => a + i.lordo, 0))} − rimborso ${euro(rimborsi.reduce((a, i) => a + i.lordo, 0))}`
    : r.incassi.some((i) => i.operazione === "PREAUT") ? [...r.incassi].sort((a, b) => (a.minuti ?? 0) - (b.minuti ?? 0)).map((i) => nomeOp(i)).join(" → ")
    : `${r.incassi[0].descrizione.split(" – ")[0]} – ${r.incassi.length} transazioni`;
  const pren = r.slope.map((p) => (p.numeroPrenotazione ? `#${p.numeroPrenotazione}` : p.orderId ? "" : "non collegato a una prenotazione")).filter(Boolean).join(", ");
  const ospiti = r.slope.map((p) => p.ospite).filter(Boolean).join(", ");
  const aperta = aperte.has(r.id);
  const v = verifiche[r.id];
  const confronto = r.incassi.length && r.slope.length;
  let html = `<tr data-id="${r.id}" class="${aperta ? "aperta" : ""} ${v ? "verificata" : ""}" tabindex="0" aria-expanded="${aperta}">
    <td><span class="badge ${CLASSE[r.stato]}">${ETICHETTE[r.stato]}</span>${v ? `<span class="badge ok spunta">✓ Verificata</span>` : ""}</td>
    <td>${esc(fonte)}</td><td class="nowrap">${fmtG(dataRiga(r))}</td><td>${esc(dettaglio)}</td>
    <td class="num">${r.incassi.length ? `${euro(lordo)}${r.incassi.length === 1 && r.incassi[0].minuti !== null ? `<br><small class="ora">ore ${ora(r.incassi[0].minuti)}</small>` : ""}` : "—"}</td>
    <td>${prop ? esc(nomeStruttura(prop)) : ""}</td><td>${esc(pren)}</td><td>${esc(ospiti)}</td>
    <td class="num">${r.slope.length ? `${euro(slope)}${r.slope.length === 1 && r.slope[0].minuti !== null ? `<br><small class="ora">${fmtG(r.slope[0].giorno)} ${ora(r.slope[0].minuti)}</small>` : ""}` : "—"}</td>
    <td class="num ${confronto && r.differenza !== 0 ? "diff" : ""}">${confronto ? euro(r.differenza) : "—"}</td>
    <td class="cosa">${esc(r.cosaFare)}</td></tr>`;
  if (aperta) html += `<tr class="dettaglio"><td colspan="11">${dettaglioHtml(r)}</td></tr>`;
  return html;
}

function dettaglioHtml(r: RigaControllo): string {
  const inc = r.incassi.map((i) => {
    const att = i.accredito ? commissioneAttesa(imp, i) : null;
    return `<li><b>${FONTI[i.fonte]}${i.fonte === "HOBEX" ? ` · ${esc(nomeOp(i))}` : ""}</b>${i.fonte === "HOBEX" ? ` <small>(${OPERAZIONI[i.operazione ?? "VENDITA"].originale})</small>` : ""} · ${fmtG(i.giorno)} ${ora(i.minuti)} · <b>${i.operazione === "STORNO" ? "−" : ""}${euro(i.lordo)}</b> · ${esc(i.descrizione)}${i.pan ? ` · carta ${esc(i.pan)}` : ""}${i.accredito ? ` · disagio ${euro(i.accredito.disagio)} + commissione ${euro(i.accredito.commissioneTx)} + IVA ${euro(i.accredito.iva)} = netto <b>${euro(i.accredito.netto)}</b>${att !== null ? ` (contratto: ${euro(att)} + IVA)` : ""}, bonifico ${fmtG(i.accredito.dataBonifico)} rif. ${esc(i.accredito.sepaRef)}` : ""} <small>${esc(i.file)}</small></li>`;
  }).join("");
  const sl = r.slope.map((p) => `<li><b>Slope</b> · ${fmtG(p.giorno)} ${ora(p.minuti)} · <b>${euro(p.importo)}</b>${p.rimborsato ? ` (rimborsati ${euro(p.rimborsato)})` : ""} · ${p.tipo === "EARNEST" ? "caparra" : p.tipo === "BALANCE" ? "saldo" : esc(p.tipo)} · ${esc(p.metodo)} <small>ID ${esc(p.paymentId)}</small></li>`).join("");
  let html = `<div class="det"><div><p class="perche"><b>Perché:</b> ${esc(r.motivo)}</p><ul class="voci">${inc}${sl}</ul></div>`;
  const g = guidaRiga(r, imp, nomeStruttura);
  if (g) {
    const fatti = passiFatti[r.id] ?? new Set<number>();
    const v = verifiche[r.id];
    html += `<div class="guida"><h4>Guida passo per passo · ${esc(g.titolo)}</h4><ol>${g.passi.map((p, n) => `
      <li class="${fatti.has(n) ? "fatto" : ""}"><label class="spunta-passo"><input type="checkbox" data-passo="${r.id}:${n}" ${fatti.has(n) ? "checked" : ""}><span>${esc(p.testo)}</span></label>${azioneHtml(r.id, n, p.azione)}</li>`).join("")}
    </ol>
    <div class="verifica">${v
      ? `<p><b>✓ Verificata il ${esc(v.data)}</b>${v.nota ? ` — ${esc(v.nota)}` : ""}</p><button data-annulla-verifica="${r.id}">Riapri</button>`
      : `<label>Nota (cosa hai fatto o perché è corretto)<textarea data-nota="${r.id}" rows="2" placeholder="Es. pagamento online dal booking engine, nessuna correzione"></textarea></label><button class="primario" data-verifica="${r.id}">Segna come verificata</button>`}</div></div>`;
  }
  return html + "</div>";
}

function azioneHtml(id: string, n: number, a: AzionePasso | undefined): string {
  if (!a) return "";
  const k = `${id}:${n}`;
  switch (a.tipo) {
    case "cercaSaldo": return `<div class="az"><button data-cerca="${k}" data-importo="${a.importo}" data-prop="${a.propertyId ?? ""}">Cerca saldi aperti di ${euro(a.importo)}</button><div class="cand" id="cand-${k.replace(":", "-")}">${candidati[k] ?? ""}</div></div>`;
    case "vai": return `<div class="az"><a class="btn" href="#${a.hash}">${esc(a.etichetta)}</a></div>`;
    case "aggiungiTerminale": return `<div class="az"><button data-nuovo-tid="${esc(a.tid)}">Registra il terminale ${esc(a.tid)}</button></div>`;
    case "escludiParola": {
      const comuni = new Set(["bonifico", "bonifici", "sepa", "gutschrift", "accredito", "ueberweisung", "überweisung", "credit", "transfer", "dall", "dalla", "favore", "ordinante", "causale", "zahlung"]);
      const parola = a.testo.split(/[\s·:;,]+/).find((w) => w.length > 3 && /[a-z]/i.test(w) && !comuni.has(w.toLowerCase())) ?? "";
      return `<div class="az riga-az"><input data-parola="${k}" value="${esc(parola.toLowerCase())}" aria-label="Parola da escludere"><button data-escludi="${k}">Escludi questa parola</button></div>`;
    }
    case "rileggi": return `<div class="az"><button data-rileggi>Rileggi Slope</button></div>`;
  }
}

function collegaGuide(): void {
  document.querySelectorAll<HTMLInputElement>("[data-passo]").forEach((c) => c.addEventListener("change", () => {
    const [id, n] = (c.dataset.passo as string).split(":");
    (passiFatti[id] ??= new Set()).has(Number(n)) ? passiFatti[id].delete(Number(n)) : passiFatti[id].add(Number(n));
    c.closest("li")?.classList.toggle("fatto", c.checked);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-cerca]").forEach((b) => b.addEventListener("click", () => cercaCandidati(b)));
  document.querySelectorAll<HTMLButtonElement>("[data-nuovo-tid]").forEach((b) => b.addEventListener("click", () => nuovoTerminale(b.dataset.nuovoTid as string)));
  document.querySelectorAll<HTMLButtonElement>("[data-rileggi]").forEach((b) => b.addEventListener("click", leggiSlope));
  document.querySelectorAll<HTMLButtonElement>("[data-escludi]").forEach((b) => b.addEventListener("click", async () => {
    const v = (document.querySelector<HTMLInputElement>(`[data-parola="${b.dataset.escludi}"]`)?.value ?? "").trim().toLowerCase();
    if (!v) return;
    if (!imp.paroleEscluse.includes(v)) imp.paroleEscluse.push(v);
    await salvaImpostazioni();
    disegnaImpostazioni();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-verifica]").forEach((b) => b.addEventListener("click", () => {
    const id = b.dataset.verifica as string;
    const nota = (document.querySelector<HTMLTextAreaElement>(`[data-nota="${id}"]`)?.value ?? "").trim();
    salvaVerifica({ id, nota, data: oggi() });
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-annulla-verifica]").forEach((b) => b.addEventListener("click", () => salvaVerifica(null, b.dataset.annullaVerifica as string)));
}

async function salvaVerifica(v: Verifica | null, idDaRimuovere?: string): Promise<void> {
  const id = v?.id ?? idDaRimuovere!;
  if (v) verifiche[id] = v; else delete verifiche[id];
  if (db) {
    try { if (v) await db.doc(`verifiche/${id}`).set(v); else await db.doc(`verifiche/${id}`).delete(); }
    catch { avviso("Verifica registrata solo in questa finestra (salvataggio condiviso non riuscito).", "info"); }
  } else scriviLocale(CHIAVE_VERIFICHE, JSON.stringify(verifiche));
  disegnaControllo();
  aggiornaBadge();
}

async function cercaCandidati(b: HTMLButtonElement): Promise<void> {
  const k = b.dataset.cerca as string;
  const box = document.getElementById(`cand-${k.replace(":", "-")}`)!;
  if (modo === "github") { box.innerHTML = candidati[k] = htmlCandidati(saldiDaFeed(Number(b.dataset.importo), b.dataset.prop || undefined), feedPag !== null); return; }
  if (!mcp) { box.textContent = "Serve il connettore La Scatola (apri la pagina da claude.ai)."; return; }
  b.disabled = true;
  box.textContent = "Cerco su La Scatola…";
  try {
    const l = await cercaSaldiAperti(mcp, Number(b.dataset.importo), b.dataset.prop || undefined);
    candidati[k] = htmlCandidati(l, true);
    box.innerHTML = candidati[k];
  } catch (e) {
    box.textContent = spiegaErrore(e);
  } finally { b.disabled = false; }
}

type Candidato = { numero: number; ospite?: string; propertyId: string; arrivo?: string; partenza?: string; saldo: number; totale: number };
function htmlCandidati(l: Candidato[], datiPresenti: boolean): string {
  if (!datiPresenti) return "<p>Dati Slope non disponibili: sblocca i dati con la password.</p>";
  return l.length
    ? `<p>${l.length === 1 ? "Una prenotazione ha" : `${l.length} prenotazioni hanno`} un saldo aperto di esattamente questo importo:</p><ul>${l.map((o) => `<li><b>#${esc(o.numero)}</b> · ${esc(o.ospite ?? "ospite non indicato")} · ${esc(nomeStruttura(o.propertyId))}${o.arrivo ? ` · ${fmtG(o.arrivo)}–${fmtG(o.partenza ?? "")}` : ""} · saldo ${euro(o.saldo)} su ${euro(o.totale)}</li>`).join("")}</ul><p class="nota">Apri la prenotazione su Slope e registra lì il pagamento.</p>`
    : `<p>Nessuna prenotazione ha un saldo aperto di esattamente questo importo: passa al punto successivo.</p>`;
}
function saldiDaFeed(importo: number, propertyId?: string): Candidato[] {
  return (feedPag?.saldi ?? []).filter((x) => Math.abs(x.saldo - importo) < 0.005 && (!propertyId || x.propertyId === propertyId)).slice(0, 50);
}

// ---------- GitHub: file cifrati del repository ----------
async function scaricaFeed<T>(nome: string, tipo: string): Promise<T | null> {
  try {
    const r = await fetch(`${nome}?t=${Date.now()}`, { cache: "no-store" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return valida(await r.json(), tipo) as T;
  } catch (e) {
    avviso(`${nome}: ${(e as Error).message}`, "err");
    return null;
  }
}

const quando = (iso: string): string => new Date(iso).toLocaleString("it-IT", { timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const oreFa = (iso: string): number => (Date.now() - Date.parse(iso)) / 3600000;

async function avviaGithub(): Promise<void> {
  void scaricaIndiceArchivio();
  [metaPag, metaHobex, metaImp] = await Promise.all([
    scaricaFeed<FeedPagamenti>("pagamenti.json", "pagamenti"),
    scaricaFeed<FeedHobex>("hobex.json", "hobex"),
    scaricaFeed<FeedImpostazioni>("impostazioni.json", "impostazioni"),
  ]);
  const pill = $("#stato-scatola");
  if (!metaPag && !metaHobex && !metaImp) {
    pill.textContent = "Nessun dato automatico: carica i file a mano"; pill.className = "pill warn";
    return;
  }
  const salvata = leggiLocale(CHIAVE_PASSWORD);
  if (salvata && await sblocca(salvata, true)) return;
  mostraSblocco(true);
}

function mostraSblocco(v: boolean, errore = ""): void {
  const box = $("#sblocco");
  box.hidden = !v;
  if (!v) return;
  const righe = [
    metaPag ? `Pagamenti Slope aggiornati il ${quando(metaPag.generated_at)} (${metaPag.counts.pagamenti} pagamenti)` : "Pagamenti Slope: file non ancora pubblicato",
    metaHobex ? `File Hobex dal server SFTP: ${metaHobex.files}, aggiornati il ${quando(metaHobex.generated_at)}` : "Hobex SFTP: file non ancora pubblicato",
  ];
  $("#sbloccoInfo").innerHTML = righe.map((r) => `<li>${esc(r)}</li>`).join("");
  $("#sbloccoErrore").textContent = errore;
  ($("#pwd") as HTMLInputElement).focus();
}

async function sblocca(pwd: string, silenzioso = false): Promise<boolean> {
  const btn = $("#btnSblocca") as HTMLButtonElement;
  btn.disabled = true;
  $("#sbloccoErrore").textContent = silenzioso ? "" : "Controllo la password…";
  try {
    const [pag, hob, impR] = await Promise.all([
      metaPag ? decifra<ContenutoPagamenti>(metaPag.enc, pwd, aad("pagamenti")) : null,
      metaHobex ? decifra<ContenutoHobex>(metaHobex.enc, pwd, aad("hobex")) : null,
      metaImp ? decifra<ContenutoImpostazioni>(metaImp.enc, pwd, aad("impostazioni")) : null,
    ]);
    password = pwd;
    if (($("#ricorda") as HTMLInputElement).checked || silenzioso) scriviLocale(CHIAVE_PASSWORD, pwd);
    feedPag = pag;
    if (impR && metaImp) {
      const locale = leggiLocale(CHIAVE_DATA);
      if (!locale || locale < metaImp.saved_at) {
        imp = migraImpostazioni(impR.impostazioni); impSalvate = structuredClone(imp);
        scriviLocale(CHIAVE_LOCALE, JSON.stringify(imp)); scriviLocale(CHIAVE_DATA, metaImp.saved_at);
      }
      for (const [k, v] of Object.entries(impR.verifiche ?? {})) if (!verifiche[k]) verifiche[k] = v;
    }
    if (hob) caricaHobexAutomatico(hob);
    mostraSblocco(false);
    disegnaArchivio();
    const pill = $("#stato-scatola");
    if (metaPag) {
      const vecchio = oreFa(metaPag.generated_at) > 20; // aggiornamento alle 6:37 e 11:37
      pill.textContent = `Slope aggiornato il ${quando(metaPag.generated_at)}${vecchio ? " · dati vecchi" : ""}`;
      pill.className = vecchio ? "pill warn" : "pill ok";
    } else { pill.textContent = "Pagamenti Slope non ancora pubblicati"; pill.className = "pill warn"; }
    disegnaImpostazioni();
    ricalcola();
    mostraPagina();
    return true;
  } catch (e) {
    if (e instanceof PasswordErrata) { scriviLocale(CHIAVE_PASSWORD, null); if (!silenzioso) $("#sbloccoErrore").textContent = "Password errata."; }
    else $("#sbloccoErrore").textContent = `Errore: ${(e as Error).message}`;
    return false;
  } finally { btn.disabled = false; }
}

function caricaHobexAutomatico(c: ContenutoHobex): void {
  for (const f of c.files) {
    if (files.some((x) => x.nome === f.nome)) continue;
    const e = leggiHobex(leggiCsv(f.testo), f.nome);
    if (!e) continue;
    incassi = unisciHobex(incassi, e.incassi);
    for (const r of e.riepiloghi) if (!riepiloghi.some((x) => x.sepaRef === r.sepaRef && x.circuito === r.circuito && x.tid === r.tid)) riepiloghi.push(r);
    files.push({ nome: f.nome, fonte: "HOBEX", tipo: `${TIPO_HOBEX[e.tipo]} · SFTP automatico`, righe: e.incassi.length + e.riepiloghi.length, ...(e.tipo === "SUM" ? periodo(e.riepiloghi.map((r) => ({ giorno: r.dataBonifico }))) : periodo(e.incassi)) });
  }
  if (!periodoScelto.da && incassi.length) {
    const ultimo = periodo(incassi).a;
    periodoScelto.da = spostaGiorno(ultimo, -6); periodoScelto.a = ultimo;
    ($("#pDa") as HTMLInputElement).value = periodoScelto.da; ($("#pA") as HTMLInputElement).value = periodoScelto.a;
  }
  disegnaFile();
}

function usaFeedPagamenti(p: { da: string; a: string }, silenzioso = false): void {
  if (!feedPag || !metaPag) {
    avviso(metaPag ? "Sblocca prima i dati con la password." : "Il file dei pagamenti Slope (pagamenti.json) non è ancora pubblicato nel repository: vedi tools/AGGIORNA.md.", "err");
    if (metaPag) mostraSblocco(true);
    return;
  }
  pagamenti = feedPag.pagamenti.filter((x) => x.giorno >= p.da && x.giorno <= p.a);
  aggiornamentoSlope = quando(metaPag.generated_at);
  datiDiProva = false;
  const fuori = p.da < metaPag.from || p.a > metaPag.to;
  $("#avanzamento").textContent = `${pagamenti.length} pagamenti Slope del periodo`;
  if (fuori && !silenzioso) avviso(`Il file Slope copre dal ${fmtG(metaPag.from)} al ${fmtG(metaPag.to)}: fuori da queste date i pagamenti non ci sono e il controllo può segnalare righe false.`, "info");
  ricalcola();
  if (!silenzioso) vai("controllo");
}

/** Salva un file: capability downloads su claude.ai, link di download normale su GitHub. */
async function salvaFile(nome: string, dati: ArrayBuffer | Blob): Promise<void> {
  if (downloads) {
    try { await downloads.save({ filename: nome, data: dati }); avviso("File pronto.", "ok"); }
    catch (e) { const c = (e as { code?: string }).code; if (c !== "declined") avviso(c === "rate_limited" ? "Un download è già in corso: riprova tra poco." : "Download non riuscito.", "err"); }
    return;
  }
  if (modo === "claude") { avviso("Il download non è disponibile in questa vista.", "err"); return; }
  const url = URL.createObjectURL(dati instanceof Blob ? dati : new Blob([dati]));
  const a = document.createElement("a");
  a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function pubblicaImpostazioni(): Promise<void> {
  if (modified()) { avviso("Prima salva le impostazioni.", "err"); return; }
  const pwd = password ?? (($("#pwdPubblica") as HTMLInputElement).value || null);
  if (!pwd) { avviso("Scrivi la password dei dati per cifrare il file.", "err"); return; }
  const saved_at = leggiLocale(CHIAVE_DATA) ?? new Date().toISOString();
  const contenuto: ContenutoImpostazioni = { impostazioni: impSalvate, verifiche };
  const file: FeedImpostazioni = { format: 1, app: APP, tipo: "impostazioni", generated_at: new Date().toISOString(), saved_at, enc: await cifra(contenuto, pwd, aad("impostazioni")) };
  await salvaFile("impostazioni.json", new Blob([JSON.stringify(file)]));
}
const modified = (): boolean => modificato;

// ---------- pagina Resoconto ----------
const rsc = { tipo: "mese" as "giorno" | "mese" | "anno" | "periodo", giorno: "", mese: "", anno: "", da: "", a: "" };
let ultimoResoconto: Resoconto | null = null;

function oggiRoma(): string { return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date()); }
function fineMese(m: string): string { const [y, mm] = m.split("-").map(Number); return `${m}-${String(new Date(Date.UTC(y, mm, 0)).getUTCDate()).padStart(2, "0")}`; }

function periodoResoconto(): { da: string; a: string; r: Raggruppa } | null {
  switch (rsc.tipo) {
    case "giorno": return rsc.giorno ? { da: rsc.giorno, a: rsc.giorno, r: "giorno" } : null;
    case "mese": return rsc.mese ? { da: `${rsc.mese}-01`, a: fineMese(rsc.mese), r: "giorno" } : null;
    case "anno": return /^\d{4}$/.test(rsc.anno) ? { da: `${rsc.anno}-01-01`, a: `${rsc.anno}-12-31`, r: "mese" } : null;
    default: {
      if (!rsc.da || !rsc.a) return null;
      const [da, a] = rsc.da <= rsc.a ? [rsc.da, rsc.a] : [rsc.a, rsc.da];
      const giorni = (Date.parse(a) - Date.parse(da)) / 86400000;
      return { da, a, r: giorni > 62 ? "mese" : "giorno" };
    }
  }
}

function fonteSlopeResoconto(): PagamentoSlope[] {
  if (datiDiProva) return pagamenti ?? [];
  return modo === "github" ? (feedPag?.pagamenti ?? []) : (pagamenti ?? []);
}

function disegnaResoconto(): void {
  const box = document.getElementById("resocontoCorpo");
  if (!box) return;
  document.querySelectorAll<HTMLButtonElement>("[data-rtipo]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.rtipo === rsc.tipo)));
  document.querySelectorAll<HTMLElement>("[data-rcampo]").forEach((el) => { el.hidden = el.dataset.rcampo !== rsc.tipo; });
  const p = periodoResoconto();
  const slope = fonteSlopeResoconto();
  // copertura dei dati disponibili
  const rng = (xs: string[]) => { const s2 = [...xs].sort(); return s2.length ? `${fmtG(s2[0])} – ${fmtG(s2[s2.length - 1])}` : "nessun dato"; };
  const cop = [
    `POS Hobex: ${rng(incassi.filter((i) => i.fonte === "HOBEX").map((i) => i.giorno))}`,
    `Banca: ${rng(incassi.filter((i) => i.fonte === "BANCA").map((i) => i.giorno))}`,
    `Hogast: ${rng(incassi.filter((i) => i.fonte === "HOGAST").map((i) => i.giorno))}`,
    `Slope: ${modo === "github" && metaPag && feedPag ? `${fmtG(metaPag.from)} – ${fmtG(metaPag.to)}` : rng(slope.map((x) => x.giorno))}`,
  ];
  $("#resocontoCopertura").textContent = `Dati disponibili · ${cop.join(" · ")}`;
  if (!p) { box.innerHTML = `<p class="vuoto">Scegli il periodo.</p>`; ultimoResoconto = null; return; }
  if (!incassi.length && !slope.length) { box.innerHTML = `<p class="vuoto">Non ci sono ancora dati: sblocca i dati o carica i file in «Carica file».</p>`; ultimoResoconto = null; return; }
  const r = calcolaResoconto(incassi, slope, imp, assegnazioni, p.da, p.a, p.r, risultato?.righe ?? []);
  ultimoResoconto = r;
  const minS = modo === "github" && metaPag ? metaPag.from : [...slope.map((x) => x.giorno)].sort()[0];
  const avvisi: string[] = [];
  if (minS && p.da < minS) avvisi.push(`I pagamenti Slope disponibili partono dal ${fmtG(minS)}: prima di quella data la colonna Slope è incompleta.`);
  const t = r.totale;
  const kpi = (et: string, v: string, cls = "") => `<div class="rk ${cls}"><span>${esc(et)}</span><b>${v}</b></div>`;
  const cella = (n: number) => `<td class="num">${euro(n)}</td>`;
  const riga = (et: string, v: Voci, tag = "td") => `<tr><${tag}>${esc(et)}</${tag}><td class="num">${v.posTx}</td>${cella(v.posLordo)}${cella(-v.posRimborsi)}${cella(v.posCommissioni)}${cella(v.posNetto)}${cella(v.bonifici)}${cella(v.hogast)}<td class="num"><b>${euro(v.incassato)}</b></td>${cella(v.slopeCarta)}${cella(v.slopeBonifico)}<td class="num ${v.differenza ? "diff" : ""}"><b>${euro(v.differenza)}</b></td><td class="num">${v.anomalie || ""}</td></tr>`;
  const testa = (prima: string) => `<thead><tr><th>${prima}</th><th class="num">Tx POS</th><th class="num">Lordo POS</th><th class="num">Rimborsi</th><th class="num">Commissioni</th><th class="num">Netto Hobex</th><th class="num">Bonifici</th><th class="num">Hogast</th><th class="num">Incassato</th><th class="num">Carta su Slope</th><th class="num">Bonifico su Slope</th><th class="num">Differenza</th><th class="num">Da sistemare</th></tr></thead>`;
  box.innerHTML = `
    ${avvisi.map((a) => `<p class="info">${esc(a)}</p>`).join("")}
    <div class="rkpi">
      ${kpi("Incassato", euro(t.incassato))}
      ${kpi("Commissioni Hobex", euro(t.posCommissioni))}
      ${kpi("Netto bonificato da Hobex", euro(t.posNetto))}
      ${kpi("Registrato su Slope", euro(t.slopeCarta + t.slopeBonifico))}
      ${kpi("Differenza", euro(t.differenza), t.differenza ? "neg" : "pos")}
      ${kpi("Righe da sistemare", String(t.anomalie), t.anomalie ? "neg" : "pos")}
    </div>
    ${t.posFuoriSlope ? `<p class="nota">In più, ${euro(t.posFuoriSlope)} incassati ai POS dei ristoranti (non registrati su Slope, esclusi dal confronto).</p>` : ""}
    <h2 class="sez">${p.r === "mese" ? "Mese per mese" : "Giorno per giorno"}</h2>
    <div class="scroll"><table class="bon stack">${testa(p.r === "mese" ? "Mese" : "Giorno")}<tbody>${r.righe.map((x) => riga(x.etichetta, x)).join("") || `<tr><td colspan="13" class="vuoto">Nessun movimento nel periodo.</td></tr>`}</tbody><tfoot>${riga("Totale", t)}</tfoot></table></div>
    <h2 class="sez">Per struttura</h2>
    <div class="scroll"><table class="bon stack">${testa("Struttura")}<tbody>${r.perStruttura.map((x) => riga(nomeStruttura(x.propertyId), x)).join("") || `<tr><td colspan="13" class="vuoto">Nessun dato per struttura.</td></tr>`}</tbody></table></div>
    <p class="nota">Incassato = vendite POS (Authorization e Capture) − rimborsi POS (Reversal) delle strutture su Slope + bonifici degli ospiti + Hogast. Differenza = incassato − (carta + bonifico su Slope): una differenza può essere giusta (pagamenti online o carte virtuali OTA su Slope non passano dal POS). «Da sistemare» conta le righe aperte dell'ultimo controllo.</p>`;
}

// ---------- caparre: aperte e fiscalizzate per struttura e periodo ----------
let ultimeCaparre: ElencoCaparre | null = null;
let caparreInCorso = false;

function collegaCaparre(): void {
  const sel = $("#capStruttura") as HTMLSelectElement;
  sel.innerHTML = `<option value="">Tutte le strutture</option>` + Object.entries(STRUTTURE_SLOPE).map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join("");
  const imposta = (da: string, a: string) => { ($("#capDa") as HTMLInputElement).value = da; ($("#capA") as HTMLInputElement).value = a; };
  const o = oggiRoma();
  const primo = `${o.slice(0, 7)}-01`, fineScorso = spostaGiorno(primo, -1);
  imposta(`${fineScorso.slice(0, 7)}-01`, fineScorso);
  document.querySelectorAll<HTMLButtonElement>("[data-cper]").forEach((b) => b.addEventListener("click", () => {
    const g = oggiRoma(), p = `${g.slice(0, 7)}-01`, f = spostaGiorno(p, -1);
    if (b.dataset.cper === "mese-scorso") imposta(`${f.slice(0, 7)}-01`, f);
    else if (b.dataset.cper === "mese") imposta(p, g);
    else imposta(`${g.slice(0, 4)}-01-01`, g);
  }));
  $("#formCaparre").addEventListener("submit", (e) => { e.preventDefault(); void cercaCaparre(); });
  $("#btnExcelCaparre").addEventListener("click", async () => {
    if (!ultimeCaparre) { avviso("Prima premi «Mostra caparre».", "info"); return; }
    if (typeof (window as unknown as { XLSX?: unknown }).XLSX === "undefined") { avviso("La libreria Excel non è ancora caricata: riprova tra un istante.", "err"); return; }
    const e = ultimeCaparre;
    const chi = e.propertyId ? nomeStruttura(e.propertyId) : "tutte le strutture";
    await salvaFile(`Caparre ${chi} ${e.da} ${e.a}.xlsx`, creaExcelCaparre(e, nomeStruttura));
  });
}

async function cercaCaparre(): Promise<void> {
  if (caparreInCorso) return;
  const propertyId = ($("#capStruttura") as HTMLSelectElement).value;
  const da = ($("#capDa") as HTMLInputElement).value, a = ($("#capA") as HTMLInputElement).value;
  const box = $("#capCorpo");
  if (!da || !a) { box.innerHTML = `<p class="vuoto">Scegli le date dal … al ….</p>`; return; }
  if (da > a) { box.innerHTML = `<p class="avviso err">La data «dal» è dopo la data «al».</p>`; return; }
  if (modo === "github") {
    if (!feedPag || !metaPag) { box.innerHTML = `<p class="avviso err">Sblocca prima i dati con la password (riquadro in alto o «Carica file», passo 1).</p>`; return; }
    if (!feedPag.caparre) { box.innerHTML = `<p class="avviso err">Il file dei dati non contiene ancora le caparre: arriveranno con il prossimo aggiornamento automatico (6:37 o 11:37). Lo stato dell'ultimo aggiornamento è in «Carica file».</p>`; return; }
    ultimeCaparre = componiCaparre(feedPag.caparre, propertyId, da, a, new Date(metaPag.generated_at).toLocaleString("it-IT", { timeZone: "Europe/Rome" }));
    disegnaCaparre();
    return;
  }
  if (!mcp) { box.innerHTML = `<p class="avviso err">Serve il connettore La Scatola: apri la piattaforma da claude.ai con il connettore attivo.</p>`; return; }
  caparreInCorso = true;
  ($("#btnCaparre") as HTMLButtonElement).disabled = true;
  box.innerHTML = `<p class="vuoto">Leggo La Scatola…</p>`;
  try {
    ultimeCaparre = await leggiCaparre(mcp, propertyId, da, a, (m) => { $("#avanzamento").textContent = m; box.innerHTML = `<p class="vuoto">${esc(m)}</p>`; });
    disegnaCaparre();
  } catch (e) {
    ultimeCaparre = null;
    box.innerHTML = `<p class="avviso err">${esc(spiegaErrore(e))} Premi di nuovo «Mostra caparre» tra qualche istante.</p>`;
  } finally {
    caparreInCorso = false;
    ($("#btnCaparre") as HTMLButtonElement).disabled = false;
    $("#avanzamento").textContent = "";
  }
}

const METODO_IT: Record<string, string> = { CREDIT_CARD: "Carta", BANK_TRANSFER: "Bonifico", PAYPAL: "PayPal", CASH: "Contanti" };
const nCaparre = (n: number): string => `${n} ${n === 1 ? "caparra" : "caparre"}`;
const TIPO_DOC: Record<string, string> = { INVOICE: "Fattura", RECEIPT: "Ricevuta", CREDIT_NOTE: "Nota di credito" };
/** Ordine delle colonne come nella tabella della contabilità. */
const ORDINE_CASE = ["22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111", "33333333-3333-4333-8333-333333333333"];

function disegnaCaparre(): void {
  const e = ultimeCaparre;
  const box = $("#capCorpo");
  if (!e) return;
  const tutte = !e.propertyId;
  const fi = e.caparre.filter((c) => c.stato === "FISCALIZZATA");
  const apTutte = e.caparre.filter((c) => c.stato === "APERTA");
  const ap = apTutte.filter((c) => !vecchia(c, e.a)), apVecchie = apTutte.filter((c) => vecchia(c, e.a));
  const ri = e.caparre.filter((c) => c.stato === "RIMBORSATA"), dv = e.caparre.filter((c) => c.stato === "DA_VERIFICARE");
  const tA = totali(ap), tF = totali(fi), tV = totali(apVecchie);
  const kpi = (et: string, v: string, sotto: string, cls = "") => `<div class="rk ${cls}"><span>${esc(et)}</span><b>${v}</b><small>${esc(sotto)}</small></div>`;
  const metodo = (c: Caparra) => esc(METODO_IT[c.metodo] ?? c.metodo);
  const pren = (c: Caparra) => c.numeroPrenotazione ?? `<small class="vuoto">${c.documento || c.fiscalizzataDopo ? "—" : "non collegata"}</small>`;
  const casa = (c: Caparra) => tutte ? `<td>${esc(nomeStruttura(c.propertyId))}</td>` : "";
  const thCasa = tutte ? "<th>Struttura</th>" : "";
  const nc = tutte ? 1 : 0;

  // fiscalizzate: tabella giorno × casa (solo i giorni con importi) + dettaglio per documento
  const perGiorno = defalcatePerGiorno(fi);
  const case_ = tutte ? ORDINE_CASE : [e.propertyId];
  const giorni = [...perGiorno.keys()].sort();
  const totCasa = (p: string) => Math.round(giorni.reduce((s, g) => s + (perGiorno.get(g)?.get(p) ?? 0) * 100, 0)) / 100;
  const matrice = `<div class="scroll"><table class="bon stack"><thead><tr><th>Data documento</th>${case_.map((p) => `<th class="num">${esc(nomeStruttura(p))}</th>`).join("")}${tutte ? `<th class="num">Totale</th>` : ""}</tr></thead>
    <tbody>${giorni.map((g) => { const m = perGiorno.get(g)!; const t = [...m.values()].reduce((s, v) => s + v, 0); return `<tr><td>${fmtG(g)}</td>${case_.map((p) => `<td class="num">${m.get(p) ? euro(m.get(p)!) : ""}</td>`).join("")}${tutte ? `<td class="num"><b>${euro(t)}</b></td>` : ""}</tr>`; }).join("") || `<tr><td colspan="${case_.length + 2}" class="vuoto">Nessuna caparra scalata in documenti emessi nel periodo.</td></tr>`}</tbody>
    ${giorni.length ? `<tfoot><tr><td>Totale</td>${case_.map((p) => `<td class="num">${euro(totCasa(p))}</td>`).join("")}${tutte ? `<td class="num">${euro(tF.netto)}</td>` : ""}</tr></tfoot>` : ""}</table></div>`;
  const rigaF = (c: Caparra) => `<tr><td>${fmtG(c.documento!.data)}</td><td>${esc(TIPO_DOC[c.documento!.tipo] ?? c.documento!.tipo)} ${esc(c.documento!.numero)}</td>${casa(c)}<td class="num"><b>${euro(c.netto)}</b></td><td>${fmtG(c.giorno)}</td><td>${metodo(c)}</td><td>${pren(c)}</td><td>${esc(c.ospite ?? "")}</td></tr>`;
  const dettF = `<div class="scroll"><table class="bon stack"><thead><tr><th>Data documento</th><th>Documento</th>${thCasa}<th class="num">Caparra scalata</th><th>Pagata il</th><th>Metodo</th><th>Prenotazione</th><th>Intestatario</th></tr></thead><tbody>${fi.map(rigaF).join("")}</tbody>
    <tfoot><tr><td>Totale</td><td></td>${tutte ? "<td></td>" : ""}<td class="num">${euro(tF.netto)}</td><td colspan="4">${nCaparre(tF.n)}</td></tr></tfoot></table></div>`;

  // aperte alla data
  const rigaA = (c: Caparra) => `<tr${c.incassato ? "" : ` title="Su Slope risulta non incassato"`}><td>${fmtG(c.giorno)}${c.incassato ? "" : " <small>· non incassato</small>"}</td>${casa(c)}<td class="num">${euro(c.importo)}</td><td class="num">${c.rimborsato ? euro(-c.rimborsato) : ""}</td><td class="num"><b>${euro(c.netto)}</b></td><td>${metodo(c)}</td><td>${pren(c)}</td><td>${esc(c.ospite ?? "")}</td><td>${c.stato === "DA_VERIFICARE" ? `<span class="cap-stato verif">Da verificare</span>` : c.fiscalizzataDopo ? `<small>scalata il ${fmtG(c.fiscalizzataDopo)}</small>` : ""}</td></tr>`;
  const tabA = (l: Caparra[], vuoto: string) => { const t = totali(l); return `<div class="scroll"><table class="bon stack"><thead><tr><th>Pagata il</th>${thCasa}<th class="num">Importo</th><th class="num">Rimborsato</th><th class="num">Netto</th><th>Metodo</th><th>Prenotazione</th><th>Intestatario</th><th>Nota</th></tr></thead>
    <tbody>${l.map(rigaA).join("") || `<tr><td colspan="${8 + nc}" class="vuoto">${esc(vuoto)}</td></tr>`}</tbody>
    ${l.length ? `<tfoot><tr><td>Totale</td>${tutte ? "<td></td>" : ""}<td class="num">${euro(t.importo)}</td><td class="num">${t.importo !== t.netto ? euro(-(t.importo - t.netto)) : ""}</td><td class="num">${euro(t.netto)}</td><td colspan="4">${nCaparre(t.n)}</td></tr></tfoot>` : ""}</table></div>`; };
  const perCasaAperte = tutte ? ORDINE_CASE.map((p) => { const t = totali(ap.filter((c) => c.propertyId === p)); return `<tr><td>${esc(nomeStruttura(p))}</td><td class="num">${t.n}</td><td class="num">${euro(t.netto)}</td></tr>`; }).join("") : "";

  box.innerHTML = `
    ${(e.problemi ?? []).map((a) => `<p class="avviso err">${esc(a)}</p>`).join("")}
    <p class="nota">${esc(tutte ? "Tutte le strutture" : nomeStruttura(e.propertyId))} · letto da La Scatola il ${esc(e.letto)}</p>
    <div class="rkpi">
      ${kpi(`Fiscalizzate dal ${fmtG(e.da)} al ${fmtG(e.a)}`, euro(tF.netto), `${nCaparre(tF.n)} scalate in ricevute o fatture`, "pos")}
      ${kpi(`Aperte al ${fmtG(e.a)}`, euro(tA.netto), `${nCaparre(tA.n)} non ancora fiscalizzate`, tA.n ? "neg" : "pos")}
      ${dv.length ? kpi("Da verificare", euro(totali(dv).netto), `${nCaparre(dv.length)} con documento in sospeso`, "neg") : ""}
    </div>
    <h2 class="sez">Caparre fiscalizzate (defalcate) dal ${fmtG(e.da)} al ${fmtG(e.a)}</h2>
    <p class="nota">Caparre scalate in ricevute e fatture emesse nel periodo, per giorno del documento, qualunque sia la data in cui l'ospite ha pagato.</p>
    ${matrice}
    ${fi.length ? `<details class="anom"><summary>Dettaglio per documento (${nCaparre(fi.length)})</summary>${dettF}</details>` : ""}
    <h2 class="sez">Caparre aperte al ${fmtG(e.a)} (${ap.length})</h2>
    <p class="nota">Caparre incassate fino al ${fmtG(e.a)} (nell'ultimo anno) e non ancora scalate in un documento emesso entro quella data, qualunque sia il mese di pagamento. «Scalata il …» = chiusa dopo il ${fmtG(e.a)}. Le caparre ancora senza documento non sono collegate alla prenotazione su La Scatola: cercale su Slope con data, importo e metodo.</p>
    ${tutte ? `<div class="scroll"><table class="bon stack"><thead><tr><th>Struttura</th><th class="num">Aperte</th><th class="num">Aperte (netto)</th></tr></thead><tbody>${perCasaAperte}</tbody></table></div>` : ""}
    ${tabA(ap, "Nessuna caparra aperta.")}
    ${apVecchie.length ? `<details class="anom"><summary>Escluse dal totale: ${nCaparre(tV.n)} pagate prima del ${fmtG(spostaGiorno(e.a, -365))}, ${euro(tV.netto)} (presunte fiscalizzate)</summary><p class="nota">Le caparre vengono sempre fiscalizzate al 100%. La Scatola conserva i documenti fiscali solo degli ultimi 13 mesi circa: per queste caparre il documento non è disponibile, quindi si considerano già fiscalizzate.</p>${tabA(apVecchie, "")}</details>` : ""}
    ${dv.length ? `<h2 class="sez">Da verificare (${dv.length})</h2><p class="nota">La Scatola collega questi pagamenti a un documento non ancora letto: controllali su Slope.</p>${tabA(dv, "")}` : ""}
    ${ri.length ? `<h2 class="sez">Rimborsate per intero (${ri.length})</h2>${tabA(ri, "")}` : ""}`;
  const b = $("#b-caparre"); b.textContent = ap.length ? String(ap.length) : ""; b.className = `nb ${ap.length ? "warn" : ""}`;
}

function collegaResoconto(): void {
  const o = oggiRoma();
  rsc.giorno = spostaGiorno(o, -1); rsc.mese = o.slice(0, 7); rsc.anno = o.slice(0, 4); rsc.da = `${o.slice(0, 7)}-01`; rsc.a = o;
  ($("#rGiorno") as HTMLInputElement).value = rsc.giorno; ($("#rMese") as HTMLInputElement).value = rsc.mese;
  ($("#rAnno") as HTMLInputElement).value = rsc.anno; ($("#rDa") as HTMLInputElement).value = rsc.da; ($("#rA") as HTMLInputElement).value = rsc.a;
  document.querySelectorAll<HTMLButtonElement>("[data-rtipo]").forEach((b) => b.addEventListener("click", () => { rsc.tipo = b.dataset.rtipo as typeof rsc.tipo; disegnaResoconto(); }));
  for (const [id, k] of [["#rGiorno", "giorno"], ["#rMese", "mese"], ["#rAnno", "anno"], ["#rDa", "da"], ["#rA", "a"]] as const) {
    $(id).addEventListener("change", (e) => { rsc[k] = (e.target as HTMLInputElement).value.trim(); disegnaResoconto(); });
  }
  $("#btnExcelResoconto").addEventListener("click", async () => {
    if (!ultimoResoconto) { avviso("Scegli un periodo con dati.", "info"); return; }
    if (typeof (window as unknown as { XLSX?: unknown }).XLSX === "undefined") { avviso("La libreria Excel non è ancora caricata: riprova tra un istante.", "err"); return; }
    await salvaFile(`Resoconto pagamenti ${ultimoResoconto.da} ${ultimoResoconto.a}.xlsx`, creaExcelResoconto(ultimoResoconto, nomeStruttura));
  });
}

// ---------- pagina Quadratura ----------
function disegnaQuadratura(): void {
  const box = $("#quadraturaTab");
  if (!quadrature.length) { box.innerHTML = `<p class="vuoto">Serve almeno un file Hobex con terminali assegnati alle strutture e la lettura di Slope.</p>`; return; }
  const tot = quadrature.reduce((a, q) => ({ p: a.p + Math.round(q.posLordo * 100), s: a.s + Math.round(q.slopeCarta * 100) }), { p: 0, s: 0 });
  box.innerHTML = `<div class="scroll"><table class="bon quad">
    <thead><tr><th>Data</th><th>Struttura</th><th class="num">Tx POS</th><th class="num">Lordo POS</th><th class="num">Pag. carta Slope</th><th class="num">Carta su Slope</th><th class="num">Differenza</th><th>Esito</th></tr></thead>
    <tbody>${quadrature.map((q) => `<tr><td class="nowrap">${fmtG(q.giorno)}</td><td>${esc(nomeStruttura(q.propertyId))}</td><td class="num">${q.posTx}</td><td class="num">${euro(q.posLordo)}</td><td class="num">${q.slopeTx}</td><td class="num">${euro(q.slopeCarta)}</td><td class="num ${q.differenza ? "diff" : ""}"><b>${euro(q.differenza)}</b></td>
      <td>${q.differenza === 0 ? `<span class="badge ok">Quadra al centesimo</span>` : `<button class="link" data-giorno="${q.giorno}" data-prop="${q.propertyId}">${q.aperte} righe da sistemare →</button>`}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="3">Totale periodo</td><td class="num">${euro(tot.p / 100)}</td><td></td><td class="num">${euro(tot.s / 100)}</td><td class="num"><b>${euro((tot.p - tot.s) / 100)}</b></td><td></td></tr></tfoot>
  </table></div>`;
  box.querySelectorAll<HTMLButtonElement>("[data-giorno]").forEach((b) => b.addEventListener("click", () => {
    filtro.stati.clear(); filtro.struttura = b.dataset.prop as string; filtro.testo = "";
    ($("#fStruttura") as HTMLSelectElement).value = filtro.struttura;
    ($("#cerca") as HTMLInputElement).value = "";
    filtro.stati = new Set(["MANCA_SU_SLOPE", "IMPORTO_DIVERSO", "CARTA_SENZA_RISCONTRO"]);
    vai("controllo");
    disegnaControllo();
  }));
}

// ---------- pagina Accrediti ----------
function disegnaAccrediti(): void {
  const box = $("#bonifici");
  if (!bonifici.length) box.innerHTML = `<p class="vuoto">Carica i file Settlement di Hobex per vedere lordo, commissioni e netto bonificato.</p>`;
  else {
    const t = bonifici.reduce((a, b) => ({ l: a.l + b.lordo, d: a.d + b.disagio, f: a.f + b.commissioneTx, i: a.i + b.iva, n: a.n + b.netto }), { l: 0, d: 0, f: 0, i: 0, n: 0 });
    box.innerHTML = `<div class="scroll"><table class="bon">
      <thead><tr><th>Data bonifico</th><th>Riferimento SEPA</th><th class="num">Tx</th><th class="num">Lordo</th><th class="num">Disagio</th><th class="num">Comm. tx</th><th class="num">IVA</th><th class="num">Netto</th><th>File SUM</th><th>In banca</th></tr></thead>
      <tbody>${bonifici.map((b) => {
        const sum = b.nettoSum === null ? `<span class="badge neutro">Non caricato</span>` : Math.abs(b.nettoSum - b.netto) < 0.005 ? `<span class="badge ok">Coincide</span>` : `<span class="badge err">${euro(b.nettoSum)}</span>`;
        const banca = b.inBanca ? (b.differenzaBanca === 0 ? `<span class="badge ok">${fmtG(b.inBanca.giorno)} · al centesimo</span>` : `<span class="badge err">${euro(b.inBanca.lordo)} (${euro(b.differenzaBanca ?? 0)})</span>`) : b.bancaCaricata ? `<span class="badge err">Non trovato</span>` : `<span class="badge neutro">Estratto non caricato</span>`;
        return `<tr><td class="nowrap">${fmtG(b.dataBonifico)}</td><td><code>${esc(b.sepaRef)}</code></td><td class="num">${b.numeroTx}</td><td class="num">${euro(b.lordo)}</td><td class="num">${euro(b.disagio)}</td><td class="num">${euro(b.commissioneTx)}</td><td class="num">${euro(b.iva)}</td><td class="num"><b>${euro(b.netto)}</b></td><td>${sum}</td><td>${banca}</td></tr>`;
      }).join("")}</tbody>
      <tfoot><tr><td colspan="3">Totale</td><td class="num">${euro(t.l)}</td><td class="num">${euro(t.d)}</td><td class="num">${euro(t.f)}</td><td class="num">${euro(t.i)}</td><td class="num"><b>${euro(t.n)}</b></td><td colspan="2">${t.l ? `Costo effettivo ${((t.d + t.f + t.i) / t.l * 100).toLocaleString("it-IT", { maximumFractionDigits: 2 })}% del lordo` : ""}</td></tr></tfoot>
    </table></div>`;
  }
  const an = $("#anomalie");
  const contratto = imp.commissioni.some((c) => c.disagioPerc !== null || c.feeFissa !== null);
  an.innerHTML = (contratto ? "" : `<p class="info">Le commissioni del contratto Hobex non sono impostate: il controllo «trattenuto più del dovuto» è spento. <a href="#commissioni">Inseriscile in Impostazioni → Commissioni</a>.</p>`) +
    (anomalie.length
      ? anomalie.map((a) => `<details class="anom"><summary><span class="badge ${a.tipo === "COMMISSIONE" ? "warn" : "err"}">${{ ARITMETICA: "Conto non torna", COMMISSIONE: "Commissione fuori contratto", SUM: "SUM diverso", BANCA: "Banca diversa" }[a.tipo]}</span> <span class="nowrap">${fmtG(a.giorno)}</span> · ${esc(a.riferimento)} · atteso ${euro(a.atteso)}, trovato ${euro(a.trovato)} · <b>${euro(a.differenza)}</b></summary><p>${esc(a.spiegazione)}</p><ol>${a.passi.map((p) => `<li>${esc(p)}</li>`).join("")}</ol></details>`).join("")
      : bonifici.length ? `<p class="badge ok grande">Tutti i controlli al centesimo sugli accrediti sono superati.</p>` : "");
}

// ---------- impostazioni: editor tabellari ----------
type TipoCol = "text" | "number" | "numnull" | "check" | "select" | "multi";
interface Col<T> { k: keyof T & string; label: string; tipo: TipoCol; opzioni?: () => [string, string][]; ph?: string; w?: string }

function editor<T extends object>(contenitore: string, righe: T[], col: Col<T>[], nuovo: () => T, etichettaNuovo: string): void {
  const box = $(contenitore);
  const cella = (r: T, i: number, c: Col<T>): string => {
    const v = (r as Record<string, unknown>)[c.k];
    const data = `data-i="${i}" data-k="${c.k}" data-t="${c.tipo}" aria-label="${esc(c.label)}"`;
    switch (c.tipo) {
      case "check": return `<input type="checkbox" ${data} ${v ? "checked" : ""}>`;
      case "select": return `<select ${data}>${(c.opzioni?.() ?? []).map(([val, t]) => `<option value="${esc(val)}" ${String(v ?? "") === val ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
      case "multi": return `<div class="multi">${(c.opzioni?.() ?? []).map(([val, t]) => `<label><input type="checkbox" ${data} value="${esc(val)}" ${(v as string[]).includes(val) ? "checked" : ""}>${esc(t)}</label>`).join("")}</div>`;
      case "number": case "numnull": return `<input type="number" step="any" inputmode="decimal" ${data} value="${v === null || v === undefined ? "" : esc(v)}" placeholder="${esc(c.ph ?? "")}">`;
      default: return `<input type="text" ${data} value="${esc(v)}" placeholder="${esc(c.ph ?? "")}">`;
    }
  };
  box.innerHTML = `<div class="scroll"><table class="ed stack"><thead><tr>${col.map((c) => `<th style="${c.w ? `width:${c.w}` : ""}">${esc(c.label)}</th>`).join("")}<th></th></tr></thead>
    <tbody>${righe.map((r, i) => `<tr>${col.map((c) => `<td>${cella(r, i, c)}</td>`).join("")}<td><button class="x" data-del="${i}" aria-label="Elimina riga">×</button></td></tr>`).join("") || `<tr><td colspan="${col.length + 1}" class="vuoto">Nessuna voce registrata.</td></tr>`}</tbody></table></div>
    <button class="secondario" data-add>+ ${esc(etichettaNuovo)}</button>`;
  box.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-k]").forEach((el) => el.addEventListener("change", () => {
    const r = righe[Number(el.dataset.i)] as Record<string, unknown>;
    const k = el.dataset.k as string;
    switch (el.dataset.t) {
      case "check": r[k] = (el as HTMLInputElement).checked; break;
      case "multi": {
        const l = new Set(r[k] as string[]);
        if ((el as HTMLInputElement).checked) l.add(el.value); else l.delete(el.value);
        r[k] = [...l]; break;
      }
      case "number": r[k] = Number(el.value.replace(",", ".")) || 0; break;
      case "numnull": r[k] = el.value.trim() === "" ? null : Number(el.value.replace(",", ".")); break;
      default: r[k] = el.value;
    }
    segnaModificato();
  }));
  box.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) => b.addEventListener("click", () => { righe.splice(Number(b.dataset.del), 1); segnaModificato(); disegnaImpostazioni(); }));
  box.querySelector<HTMLButtonElement>("[data-add]")!.addEventListener("click", () => { righe.push(nuovo()); segnaModificato(); disegnaImpostazioni(); });
}

const opzReparti = (): [string, string][] => [["", "— scegli —"], ...imp.reparti.map((r) => [r.id, r.nome] as [string, string])];

function nuovoTerminale(tid = ""): void {
  if (tid && terminale(imp, tid)) { vai("pos"); return; }
  imp.terminali.push({ tid, nome: tid ? `POS ${tid}` : "", repartoId: "", posizione: "", confrontaSlope: true, attivo: true, note: "" });
  segnaModificato();
  disegnaImpostazioni();
  vai("pos");
  avviso(tid ? `Terminale ${tid} aggiunto: scegli la struttura e premi «Salva impostazioni».` : "Nuovo terminale aggiunto in fondo all'elenco.", "info");
}

function disegnaImpostazioni(): void {
  editor<TerminalePos>("#edPos", imp.terminali, [
    { k: "tid", label: "TID (n° terminale)", tipo: "text", ph: "es. 1234567", w: "130px" },
    { k: "nome", label: "Nome", tipo: "text", ph: "es. Reception Acadia" },
    { k: "repartoId", label: "Struttura / reparto", tipo: "select", opzioni: opzReparti },
    { k: "posizione", label: "Posizione", tipo: "text", ph: "es. banco reception" },
    { k: "confrontaSlope", label: "Confronta con Slope", tipo: "check" },
    { k: "attivo", label: "Attivo", tipo: "check" },
    { k: "note", label: "Note", tipo: "text", ph: "es. n° seriale, contratto" },
  ], () => ({ tid: "", nome: "", repartoId: "", posizione: "", confrontaSlope: true, attivo: true, note: "" }), "Aggiungi terminale");
  const nuovi = tidNonRegistrati();
  $("#tidTrovati").innerHTML = nuovi.length ? `<p>Trovati nei file ma non registrati:</p>${nuovi.map((t) => `<button data-nuovo-tid="${esc(t)}">+ ${esc(t)}</button>`).join(" ")}` : "";
  document.querySelectorAll<HTMLButtonElement>("#tidTrovati [data-nuovo-tid]").forEach((b) => b.addEventListener("click", () => nuovoTerminale(b.dataset.nuovoTid as string)));

  editor<Reparto>("#edReparti", imp.reparti, [
    { k: "nome", label: "Nome", tipo: "text" },
    { k: "tipo", label: "Tipo", tipo: "select", opzioni: () => [["hotel", "Hotel"], ["ristorante", "Ristorante"], ["bar", "Bar"], ["altro", "Altro"]] },
    { k: "propertyId", label: "Struttura su Slope", tipo: "select", opzioni: () => [["", "— non su Slope —"], ...Object.entries(STRUTTURE_SLOPE)] },
    { k: "attivo", label: "Attivo", tipo: "check" },
  ], () => ({ id: nuovoId(), nome: "", tipo: "altro", propertyId: null, attivo: true }), "Aggiungi reparto");
  document.querySelectorAll<HTMLSelectElement>("#edReparti select[data-k='propertyId']").forEach((s) => s.addEventListener("change", () => { imp.reparti[Number(s.dataset.i)].propertyId = s.value || null; }));

  editor<ContoBancario>("#edConti", imp.conti, [
    { k: "nome", label: "Nome", tipo: "text", ph: "es. Conto principale" },
    { k: "banca", label: "Banca", tipo: "text", ph: "es. Raiffeisen" },
    { k: "iban", label: "IBAN", tipo: "text", ph: "IT.." },
    { k: "reparti", label: "Riceve pagamenti di", tipo: "multi", opzioni: () => imp.reparti.filter((r) => r.propertyId).map((r) => [r.id, r.nome]) },
    { k: "riconoscimento", label: "Riconosci il file da", tipo: "text", ph: "parole nel nome file" },
    { k: "attivo", label: "Attivo", tipo: "check" },
  ], () => ({ id: nuovoId(), nome: "", banca: "", iban: "", reparti: [], riconoscimento: "", attivo: true }), "Aggiungi conto");

  editor<ContrattoHogast>("#edHogast", imp.hogast, [
    { k: "nome", label: "Nome", tipo: "text", ph: "es. Zahlknopf Hartmann" },
    { k: "codice", label: "N° contratto / Kunden-Nr", tipo: "text" },
    { k: "repartoId", label: "Struttura", tipo: "select", opzioni: opzReparti },
    { k: "attivo", label: "Attivo", tipo: "check" },
  ], () => ({ id: nuovoId(), nome: "", codice: "", repartoId: "", attivo: true }), "Aggiungi contratto");

  editor<Commissione>("#edComm", imp.commissioni, [
    { k: "circuito", label: "Circuito", tipo: "text" },
    { k: "alias", label: "Nome nei file Hobex", tipo: "text", ph: "separati da virgola" },
    { k: "disagioPerc", label: "Disagio %", tipo: "numnull", ph: "es. 0,25", w: "110px" },
    { k: "feeFissa", label: "Fisso € / tx", tipo: "numnull", ph: "es. 0,10", w: "110px" },
  ], () => ({ id: nuovoId(), circuito: "", alias: "", disagioPerc: null, feeFissa: null }), "Aggiungi circuito");

  ($("#sCarta") as HTMLInputElement).value = String(imp.finestraCartaGiorni);
  ($("#sBonifico") as HTMLInputElement).value = String(imp.finestraBonificoGiorni);
  ($("#sDiffE") as HTMLInputElement).value = String(imp.tolleranzaDiffEuro);
  ($("#sDiffP") as HTMLInputElement).value = String(imp.tolleranzaDiffPerc);
  ($("#sParole") as HTMLTextAreaElement).value = imp.paroleEscluse.join(", ");
  const metodi = (id: string, sel: string[]) => { $(id).innerHTML = METODI_SLOPE.map((m) => `<label><input type="checkbox" value="${m}" ${sel.includes(m) ? "checked" : ""}>${{ CREDIT_CARD: "Carta di credito", BANK_TRANSFER: "Bonifico", PAYPAL: "PayPal", CASH: "Contanti" }[m]}</label>`).join(""); };
  metodi("#mCarta", imp.metodiCarta); metodi("#mBonifico", imp.metodiBonifico); metodi("#mHogast", imp.metodiHogast);
  disegnaFile();
}

function collegaRegole(): void {
  const num = (id: string, k: "finestraCartaGiorni" | "finestraBonificoGiorni" | "tolleranzaDiffEuro" | "tolleranzaDiffPerc", min: number, max: number) =>
    $(id).addEventListener("change", (e) => { const v = Number((e.target as HTMLInputElement).value.replace(",", ".")); imp[k] = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : imp[k]; segnaModificato(); });
  num("#sCarta", "finestraCartaGiorni", 0, 5); num("#sBonifico", "finestraBonificoGiorni", 0, 30); num("#sDiffE", "tolleranzaDiffEuro", 0, 1000); num("#sDiffP", "tolleranzaDiffPerc", 0, 100);
  $("#sParole").addEventListener("change", (e) => { imp.paroleEscluse = (e.target as HTMLTextAreaElement).value.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean); segnaModificato(); });
  const metodi = (id: string, k: "metodiCarta" | "metodiBonifico" | "metodiHogast") => $(id).addEventListener("change", () => {
    imp[k] = [...document.querySelectorAll<HTMLInputElement>(`${id} input:checked`)].map((c) => c.value); segnaModificato();
  });
  metodi("#mCarta", "metodiCarta"); metodi("#mBonifico", "metodiBonifico"); metodi("#mHogast", "metodiHogast");
}

// ---------- backup ----------
function collegaBackup(): void {
  $("#btnCopiaBackup").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(impSalvate, null, 2)); avviso("Impostazioni copiate negli appunti.", "ok"); }
    catch { ($("#backupTesto") as HTMLTextAreaElement).value = JSON.stringify(impSalvate, null, 2); avviso("Copia non consentita: il testo è nel riquadro, selezionalo e copialo.", "info"); }
  });
  $("#btnScaricaBackup").addEventListener("click", async () => {
    await salvaFile(`impostazioni-riconciliazione-${new Date().toISOString().slice(0, 10)}.json`, new Blob([JSON.stringify(impSalvate, null, 2)]));
  });
  $("#btnRipristina").addEventListener("click", () => {
    try {
      const t = ($("#backupTesto") as HTMLTextAreaElement).value.trim();
      if (!t) { avviso("Incolla prima il testo del backup.", "err"); return; }
      imp = migraImpostazioni(JSON.parse(t));
      segnaModificato();
      disegnaImpostazioni();
      avviso("Backup letto: controlla e premi «Salva impostazioni» per renderlo definitivo.", "info");
    } catch { avviso("Il testo incollato non è un backup valido.", "err"); }
  });
  $("#btnPubblica").addEventListener("click", pubblicaImpostazioni);
  $("#fileBackup").addEventListener("change", async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) ($("#backupTesto") as HTMLTextAreaElement).value = await f.text();
  });
}

// ---------- export ----------
async function esporta(): Promise<void> {
  if (!risultato) { avviso("Prima leggi Slope e fai il confronto.", "info"); return; }
  if (typeof (window as unknown as { XLSX?: unknown }).XLSX === "undefined") { avviso("La libreria Excel non è ancora caricata: riprova tra un istante.", "err"); return; }
  const dati = creaExcel(risultato.righe, bonifici, risultato.nonControllati, quadrature, anomalie, nomeStruttura, verifiche);
  const p = periodo(incassiAttivi());
  await salvaFile(`Riconciliazione pagamenti ${p.da} ${p.a}.xlsx`, dati);
}

// ---------- dati di prova ----------
function caricaProva(): void {
  svuota(true);
  for (const [nome, csv] of Object.entries(ESEMPIO.hobex)) {
    const e = leggiHobex(leggiCsv(csv), nome)!;
    incassi = unisciHobex(incassi, e.incassi);
    riepiloghi.push(...e.riepiloghi);
    files.push({ nome, fonte: "HOBEX", tipo: TIPO_HOBEX[e.tipo], righe: e.incassi.length + e.riepiloghi.length, ...(e.tipo === "SUM" ? periodo(e.riepiloghi.map((r) => ({ giorno: r.dataBonifico }))) : periodo(e.incassi)) });
  }
  const tab = leggiCsv(ESEMPIO.banca);
  aggiungiMovimenti("estratto-conto-prova.csv", "BANCA", tab, proponiMappatura(tab)!);
  if (!terminale(imp, "1234567")) imp.terminali.push({ tid: "1234567", nome: "Reception (esempio)", repartoId: "acadia", posizione: "", confrontaSlope: true, attivo: true, note: "terminale dei file di esempio Hobex" });
  segnaModificato();
  pagamenti = ESEMPIO.slope;
  datiDiProva = true;
  disegnaImpostazioni();
  ricalcola();
  vai("controllo");
  avviso("Dati di prova: file Hobex di esempio, estratto conto e pagamenti Slope inventati. Il terminale di esempio non è salvato finché non premi «Salva».", "info");
}

function svuota(silenzioso = false): void {
  incassi = []; riepiloghi = []; files.length = 0; pagamenti = null; datiDiProva = false; aperte.clear(); filtro.stati.clear(); inAttesa = null;
  for (const k of Object.keys(assegnazioni)) delete assegnazioni[k];
  if (!silenzioso && modificato) { imp = structuredClone(impSalvate); segnaModificato(false); disegnaImpostazioni(); }
  $("#avanzamento").textContent = "";
  disegnaMappatura(); disegnaFile(); ricalcola();
  if (!silenzioso) avviso("Tutto svuotato.", "info");
}

// ---------- avvio ----------
function collegaEventi(): void {
  for (const fonte of ["HOBEX", "BANCA", "HOGAST"] as Fonte[]) {
    const zona = $(`#zona-${fonte}`);
    const input = zona.querySelector("input[type=file]") as HTMLInputElement;
    input.addEventListener("change", () => { if (input.files?.length) caricaFile(input.files, fonte).then(() => { input.value = ""; }); });
    zona.addEventListener("dragover", (e) => { e.preventDefault(); zona.classList.add("sopra"); });
    zona.addEventListener("dragleave", () => zona.classList.remove("sopra"));
    zona.addEventListener("drop", (e) => { e.preventDefault(); zona.classList.remove("sopra"); if (e.dataTransfer?.files.length) caricaFile(e.dataTransfer.files, fonte); });
  }
  $("#btnSlope").addEventListener("click", leggiSlope);
  $("#btnExcel").addEventListener("click", esporta);
  $("#btnProva").addEventListener("click", caricaProva);
  $("#btnSvuota").addEventListener("click", () => svuota());
  $("#btnSalva").addEventListener("click", salvaImpostazioni);
  $("#btnAnnullaMod").addEventListener("click", () => { imp = structuredClone(impSalvate); segnaModificato(false); disegnaImpostazioni(); ricalcola(); avviso("Modifiche annullate.", "info"); });
  $("#cerca").addEventListener("input", (e) => { filtro.testo = (e.target as HTMLInputElement).value; filtro.limite = 200; disegnaControllo(); });
  $("#fStruttura").addEventListener("change", (e) => { filtro.struttura = (e.target as HTMLSelectElement).value; disegnaControllo(); });
  $("#fFonte").addEventListener("change", (e) => { filtro.fonte = (e.target as HTMLSelectElement).value; disegnaControllo(); });
  $("#mostraVerificate").addEventListener("change", (e) => { filtro.mostraVerificate = (e.target as HTMLInputElement).checked; disegnaControllo(); });
  $("#btnAzzeraFiltri").addEventListener("click", () => { filtro.stati.clear(); filtro.struttura = ""; filtro.fonte = ""; filtro.testo = ""; ($("#fStruttura") as HTMLSelectElement).value = ""; ($("#fFonte") as HTMLSelectElement).value = ""; ($("#cerca") as HTMLInputElement).value = ""; disegnaControllo(); });
  ($("#fStruttura") as HTMLSelectElement).innerHTML = `<option value="">Tutte le strutture</option>` + Object.entries(STRUTTURE_SLOPE).map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join("");
  document.addEventListener("keydown", (e) => {
    const tr = (e.target as HTMLElement).closest?.("tr[data-id]") as HTMLTableRowElement | null;
    if (tr && e.target === tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); tr.click(); }
  });
  window.addEventListener("hashchange", mostraPagina);
  window.addEventListener("beforeunload", (e) => { if (modificato || daArchiviare.length) e.preventDefault(); });
  collegaRegole();
  collegaBackup();
  collegaResoconto();
  collegaCaparre();
  $("#formSblocco").addEventListener("submit", (e) => { e.preventDefault(); const v = ($("#pwd") as HTMLInputElement).value; if (v) sblocca(v); });
  $("#btnBlocca").addEventListener("click", () => { scriviLocale(CHIAVE_PASSWORD, null); location.reload(); });
  const per = () => impostaPeriodo(($("#pDa") as HTMLInputElement).value, ($("#pA") as HTMLInputElement).value);
  $("#pDa").addEventListener("change", per); $("#pA").addEventListener("change", per);
  const oggiG = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
  $("#btnIeri").addEventListener("click", () => { const g = spostaGiorno(oggiG(), -1); impostaPeriodo(g, g); });
  $("#btn7").addEventListener("click", () => impostaPeriodo(spostaGiorno(oggiG(), -7), spostaGiorno(oggiG(), -1)));
  $("#btnMese").addEventListener("click", () => {
    const o = oggiG(); const primo = `${o.slice(0, 7)}-01`; const fine = spostaGiorno(primo, -1);
    impostaPeriodo(`${fine.slice(0, 7)}-01`, fine);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-salta]").forEach((b) => b.addEventListener("click", () => {
    const n = Number(b.dataset.salta);
    if (saltati.has(n)) saltati.delete(n); else saltati.add(n);
    disegnaPassi();
  }));
  $("#btnMostraSblocco").addEventListener("click", () => { mostraSblocco(true); window.scrollTo({ top: 0, behavior: "smooth" }); });
  $("#btnAvvia").addEventListener("click", () => {
    const p = periodoControllo();
    if (!p) return;
    if (modo === "github") usaFeedPagamenti(p); else leggiSlope();
  });
}

/**
 * Runtime di claude.ai: può arrivare qualche istante dopo l'avvio della pagina (per esempio quando la pagina
 * si ricarica da sola dopo un aggiornamento). Su claude.ai aspetto fino a 5 secondi prima di passare alla
 * modalità GitHub; su GitHub Pages non aspetto.
 */
async function runtimeClaude(): Promise<ClaudeRuntime | undefined> {
  if (window.claude || /github\.io$/.test(location.hostname)) return window.claude;
  for (let i = 0; i < 50 && !window.claude; i++) await new Promise((r) => setTimeout(r, 100));
  return window.claude;
}

async function avvia(): Promise<void> {
  collegaEventi();
  disegnaImpostazioni();
  ricalcola();
  mostraPagina();
  const rt = await runtimeClaude();
  if (!rt) {
    modo = "github";
    document.body.classList.add("github");
    await caricaImpostazioni();
    disegnaImpostazioni();
    await avviaGithub();
    return;
  }
  modo = "claude";
  const [m, d, b] = await Promise.all([rt.use("mcp"), rt.use("downloads"), rt.use("db")]);
  mcp = m as Mcp | null; downloads = d as Downloads | null; db = b as Db | null;
  $("#stato-scatola").textContent = mcp ? `${SERVER} collegata` : "La Scatola non disponibile qui";
  $("#stato-scatola").className = mcp ? "pill ok" : "pill warn";
  await caricaImpostazioni();
  disegnaImpostazioni();
  ricalcola();
  mostraPagina();
}

avvia();
