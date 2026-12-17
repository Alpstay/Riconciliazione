#!/usr/bin/env node
// Crea i file cifrati letti dalla pagina GitHub. Usa lo stesso codice della pagina (js/feed.js, js/parse.js).
//
//   node tools/feed.mjs pagamenti <file o cartella…>   → pagamenti.json + stato-pagamenti.txt
//   node tools/feed.mjs hobex <cartella CSV>           → hobex.json + stato-hobex.txt
//   node tools/feed.mjs ordini <file o cartella…>      → righe ARGOMENTI per leggere numeri d'ordine e intestatari
//   node tools/feed.mjs controlla <file.json>          → prova a decifrare e stampa i conteggi
//
// Password: variabile d'ambiente RICONCILIAZIONE_PASSWORD (mai nel repository, mai stampata).
// Il repository è pubblico: questo programma non stampa mai nomi, importi dei singoli ospiti o ID.
// Gli ID di Slope si copiano identici; il programma lo ricontrolla.

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const radice = fileURLToPath(new URL("..", import.meta.url));
const { APP, aad, cifra, decifra } = await import(join(radice, "js/feed.js"));
const { decodifica, leggiCsv, leggiHobex, dataOraRoma, spostaGiorno } = await import(join(radice, "js/parse.js"));

const GIORNI = 62;
const oggiRoma = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
const ora = () => new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short" }).format(new Date());
const fail = (msg) => { console.error(`ERRORE ${msg}`); writeStato(process.argv[2], `non pubblicato · ${msg}`); process.exit(1); };
function writeStato(tipo, testo) { if (tipo === "pagamenti" || tipo === "hobex") writeFileSync(join(radice, `stato-${tipo}.txt`), `${ora()} ${testo}\n`); }

function password() {
  const p = process.env.RICONCILIAZIONE_PASSWORD ?? "";
  if (p.length < 10) fail("password mancante o troppo corta (RICONCILIAZIONE_PASSWORD, almeno 10 caratteri)");
  return p;
}

function elencaFile(argomenti, filtro) {
  const out = [];
  for (const a of argomenti) {
    if (!existsSync(a)) fail(`file non trovato: ${basename(a)}`);
    if (statSync(a).isDirectory()) for (const f of readdirSync(a).sort()) { if (filtro(f)) out.push(join(a, f)); }
    else out.push(a);
  }
  return out;
}

/** Righe di una risposta di La Scatola salvata su file: {data:[…]} così com'è, oppure {vista, rows:[…]}. */
function righe(file) {
  let j = JSON.parse(readFileSync(file, "utf8"));
  // Risposta salvata così com'è dal sistema: [{type:"text", text:"{…json…}"}]
  if (Array.isArray(j) && j.length && j[0] && typeof j[0].text === "string" && j[0].type === "text") j = JSON.parse(j.map((b) => b.text).join(""));
  else if (j && Array.isArray(j.content) && j.content[0]?.type === "text") j = JSON.parse(j.content.map((b) => b.text).join(""));
  const r = Array.isArray(j) ? j : Array.isArray(j.rows) ? j.rows : Array.isArray(j.data) ? j.data : null;
  if (!r) fail(`formato inatteso in ${basename(file)}`);
  return { righe: r, freshness: j.freshness ?? null };
}

async function pagamenti(argomenti) {
  const pwd = password();
  const files = elencaFile(argomenti, (f) => f.endsWith(".json"));
  const pag = [], saldi = [], contatti = [];
  let freshness = null, conteggio = null;
  for (const f of files) {
    const { righe: r, freshness: fr } = righe(f);
    if (!r.length) continue;
    const c = r[0];
    if ("count_amount" in c) { conteggio = { n: Number(c.count_amount), somma: Number(c.sum_amount) }; continue; }
    if ("payment_id" in c) { pag.push(...r); freshness ??= fr; }
    else if ("open_balance" in c) saldi.push(...r);
    else if ("booker_type" in c || "organization_name" in c) contatti.push(...r);
    else fail(`non riconosco la vista di ${basename(f)}`);
  }
  if (!pag.length) fail("nessun pagamento letto (curated_payment_orders)");
  if (!saldi.length) fail("mancano i saldi aperti e i numeri di prenotazione (passi 2 e 3 di tools/AGGIORNA.md): non pubblico");
  if (!contatti.length) fail("mancano gli intestatari (passo 3 di tools/AGGIORNA.md): non pubblico");

  const G = oggiRoma();
  const da = spostaGiorno(G, -GIORNI);

  // Completezza al centesimo: le righe lette devono coincidere con il conteggio di La Scatola (passo 1b di AGGIORNA.md).
  if (!conteggio) fail("manca il file del conteggio (passo 1b di tools/AGGIORNA.md): non pubblico");
  const D = spostaGiorno(G, -(GIORNI + 1));
  const unici = new Map();
  for (const r of pag) if (String(r.date) >= D) unici.set(r.payment_id, r);
  const sommaLetta = [...unici.values()].reduce((a, r) => a + Math.round(Number(r.amount) * 100), 0);
  if (unici.size !== conteggio.n || sommaLetta !== Math.round(conteggio.somma * 100)) {
    fail(`pagamenti incompleti: letti ${unici.size} su ${conteggio.n} (differenza ${((sommaLetta - Math.round(conteggio.somma * 100)) / 100).toFixed(2)} €). Rileggi tutte le pagine seguendo next_cursor`);
  }
  const numero = new Map(saldi.map((s) => [s.order_id, s.order_number]));
  const nome = new Map();
  const periodo = new Map();
  for (const c of contatti) {
    if (nome.has(c.order_id) && c.booking_status === "CANCELLED") continue;
    const n = c.booker_type === "COMPANY" && c.organization_name ? c.organization_name : [c.first_name, c.last_name].filter(Boolean).join(" ");
    if (n) nome.set(c.order_id, n);
    if (c.arrival) periodo.set(c.order_id, [String(c.arrival).slice(0, 10), String(c.departure ?? "").slice(0, 10)]);
  }

  const visti = new Set();
  const out = [];
  for (const r of pag) {
    if (visti.has(r.payment_id)) continue;
    visti.add(r.payment_id);
    const d = dataOraRoma(r.date);
    if (!d || d.giorno < da) continue;
    out.push({
      paymentId: r.payment_id, propertyId: r.property_id, giorno: d.giorno, minuti: d.minuti,
      importo: Number(r.amount) || 0, rimborsato: Number(r.refunded_amount) || 0,
      tipo: r.type, metodo: r.method, orderId: r.order_id ?? null, incassato: r.is_collected !== false,
      ...(r.order_id && numero.has(r.order_id) ? { numeroPrenotazione: numero.get(r.order_id) } : {}),
      ...(r.order_id && nome.has(r.order_id) ? { ospite: nome.get(r.order_id) } : {}),
    });
  }
  // Controllo: ogni ID pubblicato è identico a uno ricevuto.
  const originali = new Set(pag.map((r) => `${r.payment_id}|${r.property_id}|${r.order_id ?? ""}`));
  for (const p of out) if (!originali.has(`${p.paymentId}|${p.propertyId}|${p.orderId ?? ""}`)) fail("ATTENZIONE: un ID non coincide con La Scatola");

  const saldiOut = saldi.filter((s) => Number(s.open_balance) > 0.004).map((s) => ({
    orderId: s.order_id, numero: s.order_number, propertyId: s.property_id, saldo: Number(s.open_balance), totale: Number(s.order_total),
    ...(nome.has(s.order_id) ? { ospite: nome.get(s.order_id) } : {}),
    ...(periodo.has(s.order_id) ? { arrivo: periodo.get(s.order_id)[0], partenza: periodo.get(s.order_id)[1] } : {}),
  }));

  const ultimoSlope = freshness?.sources?.filter((s) => s.resource === "payment").map((s) => s.last_success_at).sort().at(-1) ?? new Date().toISOString();
  const file = {
    format: 1, app: APP, tipo: "pagamenti", generated_at: new Date().toISOString(), scatola_updated_at: ultimoSlope,
    from: da, to: G, counts: { pagamenti: out.length, saldi: saldiOut.length },
    enc: await cifra({ pagamenti: out, saldi: saldiOut }, pwd, aad("pagamenti")),
  };
  writeFileSync(join(radice, "pagamenti.json"), JSON.stringify(file));
  writeStato("pagamenti", `pubblicato · ${out.length} pagamenti, ${saldiOut.length} saldi aperti, dal ${da} al ${G}`);
  console.log(`OK pagamenti.json: ${out.length} pagamenti, ${saldiOut.length} saldi aperti, ${nome.size} nomi (dal ${da} al ${G})`);
}

async function hobex(argomenti) {
  const pwd = password();
  const files = elencaFile(argomenti, (f) => /\.csv$/i.test(f));
  const G = oggiRoma();
  const da = spostaGiorno(G, -GIORNI);
  const tenuti = [];
  let min = "", max = "", scartati = 0;
  for (const f of files) {
    const buf = readFileSync(f);
    const testo = decodifica(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
    const e = leggiHobex(leggiCsv(testo), basename(f));
    if (!e) { scartati++; continue; }
    const giorni = [...e.incassi.map((i) => i.giorno), ...e.riepiloghi.map((r) => r.dataBonifico)].filter(Boolean).sort();
    if (!giorni.length || giorni.at(-1) < da) continue;
    tenuti.push({ nome: basename(f), testo });
    if (!min || giorni[0] < min) min = giorni[0];
    if (giorni.at(-1) > max) max = giorni.at(-1);
  }
  if (!tenuti.length) fail(`nessun file Hobex degli ultimi ${GIORNI} giorni (${files.length} file letti, ${scartati} non riconosciuti)`);
  const file = {
    format: 1, app: APP, tipo: "hobex", generated_at: new Date().toISOString(), files: tenuti.length, from: min, to: max,
    enc: await cifra({ files: tenuti }, pwd, aad("hobex")),
  };
  writeFileSync(join(radice, "hobex.json"), JSON.stringify(file));
  writeStato("hobex", `pubblicato · ${tenuti.length} file dal ${min} al ${max}`);
  console.log(`OK hobex.json: ${tenuti.length} file dal ${min} al ${max}${scartati ? ` (${scartati} file non Hobex ignorati)` : ""}`);
}

/** Elenco degli order_id (pagamenti + saldi aperti) a blocchi di 50, per le letture con filtro "in". */
function ordini(argomenti) {
  const files = elencaFile(argomenti, (f) => f.endsWith(".json"));
  const ids = new Set();
  for (const f of files) for (const r of righe(f).righe) {
    if (("payment_id" in r || "open_balance" in r) && r.order_id) ids.add(r.order_id);
  }
  const l = [...ids];
  for (let i = 0; i < l.length; i += 50) {
    const blocco = l.slice(i, i + 50);
    for (const view of ["curated_order_balances", "curated_reservation_contacts"]) {
      console.log(`ARGOMENTI ${JSON.stringify({ view, filters: [{ field: "order_id", op: "in", value: blocco }], limit: 500 })}`);
    }
  }
  console.log(`OK ${l.length} ordini, ${Math.ceil(l.length / 50) * 2} letture`);
}

async function controlla([f]) {
  const j = JSON.parse(readFileSync(f, "utf8"));
  const c = await decifra(j.enc, password(), aad(j.tipo));
  const n = c.pagamenti ? `${c.pagamenti.length} pagamenti, ${c.saldi.length} saldi` : c.files ? `${c.files.length} file` : c.impostazioni ? `${c.impostazioni.terminali.length} terminali` : "?";
  console.log(`OK ${basename(f)} (${j.tipo}, ${j.generated_at}): ${n}`);
}

const [cmd, ...resto] = process.argv.slice(2);
if (cmd === "pagamenti") await pagamenti(resto);
else if (cmd === "hobex") await hobex(resto);
else if (cmd === "ordini") ordini(resto);
else if (cmd === "controlla") await controlla(resto);
else { console.error("Uso: node tools/feed.mjs pagamenti|hobex|controlla …"); process.exit(2); }
