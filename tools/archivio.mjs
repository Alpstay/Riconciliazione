#!/usr/bin/env node
// Archivio storico dei file Hobex, estratto conto e Hogast (cartella archivio/): non si cancella mai.
// Usa lo stesso codice della pagina (js/archivio.js).
//
//   node tools/archivio.mjs indice                 → rifà archivio/indice.json dai file d'archivio
//   node tools/archivio.mjs proteggi               → rimette i file d'archivio cancellati o modificati (dalla storia git)
//   node tools/archivio.mjs hobex <cartella CSV>   → archivia i CSV Hobex non ancora in archivio (workflow Hobex SFTP)
//   node tools/archivio.mjs controlla <file.json>  → prova a decifrare un file d'archivio e stampa i conteggi
//
// Password (solo hobex e controlla): variabile d'ambiente RICONCILIAZIONE_PASSWORD, mai stampata.
// Il repository è pubblico: questo programma stampa solo nomi di file d'archivio, date e conteggi.

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const radice = fileURLToPath(new URL("..", import.meta.url));
const A = await import(join(radice, "js/archivio.js"));
const { decodifica, leggiCsv, leggiHobex } = await import(join(radice, "js/parse.js"));

const cartella = join(radice, A.CARTELLA);
const fail = (msg) => { console.error(`ERRORE ${msg}`); process.exit(1); };
const git = (...a) => execFileSync("git", a, { cwd: radice, encoding: "utf8", maxBuffer: 1 << 30 });
const fileArchivio = () => (existsSync(cartella) ? readdirSync(cartella).filter((f) => f.endsWith(".json") && f !== basename(A.INDICE)).sort() : []);
function password() {
  const p = process.env.RICONCILIAZIONE_PASSWORD ?? "";
  if (p.length < 10) fail("RICONCILIAZIONE_PASSWORD mancante o troppo corta");
  return p;
}

function indice() {
  const files = fileArchivio().map((file) => {
    let contenuto = null;
    try { contenuto = JSON.parse(readFileSync(join(cartella, file), "utf8")); } catch { /* non valido */ }
    return { file, contenuto };
  });
  const i = A.costruisciIndice(files);
  mkdirSync(cartella, { recursive: true });
  writeFileSync(join(radice, A.INDICE), JSON.stringify(i, null, 1) + "\n");
  const voci = i.file.reduce((n, f) => n + f.voci.length, 0);
  console.log(`OK indice: ${i.file.length} file d'archivio, ${voci} file originali${i.non_validi.length ? `; ATTENZIONE non validi (lasciati dove sono): ${i.non_validi.join(", ")}` : ""}`);
}

/** Ogni file mai entrato in archivio/ deve esserci ancora, identico alla prima versione. */
function proteggi() {
  const aggiunti = git("log", "--diff-filter=A", "--name-only", "--format=", "--", `${A.CARTELLA}/`).split("\n").map((s) => s.trim())
    .filter((f) => f.endsWith(".json") && f !== A.INDICE && !f.slice(A.CARTELLA.length + 1).includes("/"));
  const rimessi = [];
  for (const f of [...new Set(aggiunti)]) {
    const primo = git("log", "--diff-filter=A", "--format=%H", "--", f).trim().split("\n").filter(Boolean).at(-1);
    if (!primo) continue;
    const originale = execFileSync("git", ["show", `${primo}:${f}`], { cwd: radice, maxBuffer: 1 << 30 });
    const p = join(radice, f);
    if (existsSync(p) && readFileSync(p).equals(originale)) continue;
    writeFileSync(p, originale);
    rimessi.push(f);
  }
  console.log(rimessi.length ? `RIMESSI ${rimessi.length} file d'archivio cancellati o modificati: ${rimessi.map((f) => basename(f)).join(", ")}` : "OK nessun file d'archivio cancellato o modificato");
  if (rimessi.length) writeFileSync(join(radice, ".archivio-rimessi"), rimessi.join("\n") + "\n");
}

async function hobex([dir]) {
  const pwd = password();
  if (!dir || !existsSync(dir)) fail("cartella dei CSV non trovata");
  const gia = new Set();
  for (const file of fileArchivio()) {
    try { for (const v of A.validaFileArchivio(JSON.parse(readFileSync(join(cartella, file), "utf8"))).voci) gia.add(v.sha256); } catch { /* non valido */ }
  }
  const TIPO = { TURNOVER: "Transazioni", SETTLEMENT: "Accrediti dettaglio", SUM: "Accrediti riepilogo" };
  const voci = [];
  let presenti = 0, scartati = 0;
  for (const f of readdirSync(dir).filter((x) => /\.csv$/i.test(x)).sort()) {
    const buf = readFileSync(join(dir, f));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    const sha = await A.sha256(ab);
    if (gia.has(sha)) { presenti++; continue; }
    const e = leggiHobex(leggiCsv(decodifica(ab)), f);
    if (!e) { scartati++; continue; }
    const giorni = (e.tipo === "SUM" ? e.riepiloghi.map((r) => r.dataBonifico) : e.incassi.map((i) => i.giorno)).filter(Boolean).sort();
    voci.push({
      nome: f, fonte: "HOBEX", tipo: `${TIPO[e.tipo]} · SFTP automatico`, sha256: sha, caricato_il: new Date().toISOString(), da: giorni[0] ?? "", a: giorni.at(-1) ?? "",
      righe: e.incassi.length + e.riepiloghi.length, originale: A.aBase64(ab), ...(e.scartate ? { avviso: `${e.scartate} righe illeggibili` } : {}), incassi: e.incassi, riepiloghi: e.riepiloghi,
    });
    gia.add(sha);
  }
  if (!voci.length) { console.log(`OK archivio Hobex: niente di nuovo (${presenti} file già in archivio${scartati ? `, ${scartati} non Hobex` : ""})`); return; }
  const { nome, file } = await A.creaFileArchivio(voci, pwd, "sftp");
  mkdirSync(cartella, { recursive: true });
  writeFileSync(join(cartella, nome), JSON.stringify(file));
  console.log(`OK archivio Hobex: ${voci.length} file nuovi in ${A.CARTELLA}/${nome} (${presenti} già in archivio${scartati ? `, ${scartati} non Hobex` : ""})`);
  indice();
}

async function controlla([f]) {
  const pwd = password();
  if (!f) fail("indica il file d'archivio");
  const c = await A.apriFileArchivio(A.validaFileArchivio(JSON.parse(readFileSync(f, "utf8"))), pwd);
  for (const v of c.voci) {
    const ok = (await A.sha256(A.daBase64(v.originale))) === v.sha256;
    if (!ok) fail(`${basename(f)}: l'originale di una voce non corrisponde alla sua impronta`);
  }
  const per = (x) => c.voci.filter((v) => v.fonte === x).length;
  console.log(`OK ${basename(f)}: ${c.voci.length} file (Hobex ${per("HOBEX")}, banca ${per("BANCA")}, Hogast ${per("HOGAST")}), originali integri`);
}

const [cmd, ...arg] = process.argv.slice(2);
if (cmd === "indice") indice();
else if (cmd === "proteggi") proteggi();
else if (cmd === "hobex") await hobex(arg);
else if (cmd === "controlla") await controlla(arg);
else fail("comando sconosciuto: indice | proteggi | hobex <cartella> | controlla <file>");
