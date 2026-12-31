// Archivio storico dei file caricati (Hobex, estratto conto, Hogast): non si cancella mai.
// Ogni caricamento diventa un file cifrato con nome univoco nella cartella archivio/ del repository:
// dentro c'è il file originale così com'è (per riscaricarlo come prova) e le righe lette (per i controlli).
// In chiaro restano solo fonte, date, numero di righe e l'impronta SHA-256 dei file originali.
// archivio/indice.json elenca i file d'archivio (lo rifà il workflow «Archivio»); il workflow rimette
// anche ogni file d'archivio cancellato o modificato. Usato dalla pagina e da tools/archivio.mjs.
import { APP, aad, cifra, decifra } from "./feed.js";
export const CARTELLA = "archivio";
export const INDICE = `${CARTELLA}/indice.json`;
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function sha256(dati) {
    return hex(await globalThis.crypto.subtle.digest("SHA-256", dati));
}
/** Base64 a blocchi: un file Excel di qualche MB non passa in un solo String.fromCharCode. */
export function aBase64(dati) {
    const u = dati instanceof Uint8Array ? dati : new Uint8Array(dati);
    let s = "";
    for (let i = 0; i < u.length; i += 0x8000)
        s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
}
export const daBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const periodoVoci = (v) => {
    const d = v.map((x) => x.da).filter(Boolean).sort(), a = v.map((x) => x.a).filter(Boolean).sort();
    return { from: d[0] ?? "", to: a.at(-1) ?? "" };
};
const ADESSO = (d) => {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
    const g = (t) => p.find((x) => x.type === t)?.value ?? "";
    return `${g("year")}-${g("month")}-${g("day")}_${g("hour")}${g("minute")}`;
};
/** Crea il file d'archivio cifrato e il suo nome univoco (archivio-AAAA-MM-GG_HHMM_<impronta>.json). */
export async function creaFileArchivio(voci, password, origine, ora = new Date()) {
    if (!voci.length)
        throw new Error("niente da archiviare");
    const inChiaro = voci.map((v) => ({ fonte: v.fonte, sha256: v.sha256, da: v.da, a: v.a, righe: v.righe }));
    const impronta = (await sha256(new TextEncoder().encode(voci.map((v) => v.sha256).sort().join(",")))).slice(0, 10);
    const file = {
        format: 1, app: APP, tipo: "archivio", generated_at: ora.toISOString(), origine, ...periodoVoci(voci), voci: inChiaro,
        enc: await cifra({ voci }, password, aad("archivio")),
    };
    return { nome: `archivio-${ADESSO(ora)}_${impronta}.json`, file };
}
export function validaFileArchivio(v) {
    const o = v;
    if (!o || o.format !== 1 || o.app !== APP || o.tipo !== "archivio" || !Array.isArray(o.voci) || !o.enc?.ct)
        throw new Error("file d'archivio non valido");
    return o;
}
export async function apriFileArchivio(f, password) {
    return decifra(f.enc, password, aad("archivio"));
}
export function validaIndice(v) {
    const o = v;
    if (!o || o.format !== 1 || o.app !== APP || o.tipo !== "indice-archivio" || !Array.isArray(o.file))
        throw new Error("indice dell'archivio non valido");
    return o;
}
/** Indice dei file d'archivio, in ordine di nome (= di data). */
export function costruisciIndice(files, ora = new Date()) {
    const ok = [], non_validi = [];
    for (const { file, contenuto } of [...files].sort((a, b) => a.file.localeCompare(b.file))) {
        try {
            const f = validaFileArchivio(contenuto);
            ok.push({ file, generated_at: f.generated_at, origine: f.origine, from: f.from, to: f.to, voci: f.voci });
        }
        catch {
            non_validi.push(file);
        }
    }
    return { format: 1, app: APP, tipo: "indice-archivio", generated_at: ora.toISOString(), file: ok, non_validi };
}
/** Impronte dei file originali già in archivio. */
export const impronteArchiviate = (i) => new Set(i?.file.flatMap((f) => f.voci.map((v) => v.sha256)) ?? []);
/** File d'archivio con almeno una voce nel periodo (estremi inclusi); senza periodo, tutti. */
export function fileNelPeriodo(i, p) {
    return i.file.filter((f) => !p || f.voci.some((v) => (!v.da || v.da <= p.a) && (!v.a || v.a >= p.da)));
}
