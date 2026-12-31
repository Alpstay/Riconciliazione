// Archivio storico dei file caricati (Hobex, estratto conto, Hogast): non si cancella mai.
// Ogni caricamento diventa un file cifrato con nome univoco nella cartella archivio/ del repository:
// dentro c'è il file originale così com'è (per riscaricarlo come prova) e le righe lette (per i controlli).
// In chiaro restano solo fonte, date, numero di righe e l'impronta SHA-256 dei file originali.
// archivio/indice.json elenca i file d'archivio (lo rifà il workflow «Archivio»); il workflow rimette
// anche ogni file d'archivio cancellato o modificato. Usato dalla pagina e da tools/archivio.mjs.

import { APP, aad, cifra, decifra, type Cifrato } from "./feed.js";
import type { Mappatura } from "./parse.js";
import type { Fonte, Incasso, RiepilogoHobex } from "./types.js";

export const CARTELLA = "archivio";
export const INDICE = `${CARTELLA}/indice.json`;

/** Un file caricato, con originale e righe lette. */
export interface VoceArchivio {
  nome: string;
  fonte: Fonte;
  /** Descrizione del tipo (Transazioni, Accrediti dettaglio, Movimenti in entrata…). */
  tipo: string;
  sha256: string;
  caricato_il: string;
  da: string;
  a: string;
  righe: number;
  /** File originale in base64, byte per byte. */
  originale: string;
  /** Colonne usate per leggere estratto conto / Hogast. */
  mappa?: Mappatura;
  /** Conto bancario o contratto Hogast assegnato al file. */
  assegnazione?: string;
  avviso?: string;
  incassi: Incasso[];
  riepiloghi: RiepilogoHobex[];
}
export interface ContenutoArchivio { voci: VoceArchivio[] }

/** Dati in chiaro di una voce: niente nomi, niente importi. */
export interface VoceInChiaro { fonte: Fonte; sha256: string; da: string; a: string; righe: number }

export interface FileArchivio {
  format: 1; app: typeof APP; tipo: "archivio"; generated_at: string;
  /** "pagina" = caricato a mano; "sftp" = scaricato dal workflow Hobex. */
  origine: "pagina" | "sftp";
  from: string; to: string;
  voci: VoceInChiaro[];
  enc: Cifrato;
}

export interface VoceIndice { file: string; generated_at: string; origine: FileArchivio["origine"]; from: string; to: string; voci: VoceInChiaro[] }
export interface IndiceArchivio { format: 1; app: typeof APP; tipo: "indice-archivio"; generated_at: string; file: VoceIndice[]; non_validi: string[] }

const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function sha256(dati: ArrayBuffer | Uint8Array): Promise<string> {
  return hex(await globalThis.crypto.subtle.digest("SHA-256", dati as BufferSource));
}

/** Base64 a blocchi: un file Excel di qualche MB non passa in un solo String.fromCharCode. */
export function aBase64(dati: ArrayBuffer | Uint8Array): string {
  const u = dati instanceof Uint8Array ? dati : new Uint8Array(dati);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export const daBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const periodoVoci = (v: { da: string; a: string }[]): { from: string; to: string } => {
  const d = v.map((x) => x.da).filter(Boolean).sort(), a = v.map((x) => x.a).filter(Boolean).sort();
  return { from: d[0] ?? "", to: a.at(-1) ?? "" };
};

const ADESSO = (d: Date): string => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}_${g("hour")}${g("minute")}`;
};

/** Crea il file d'archivio cifrato e il suo nome univoco (archivio-AAAA-MM-GG_HHMM_<impronta>.json). */
export async function creaFileArchivio(voci: VoceArchivio[], password: string, origine: FileArchivio["origine"], ora = new Date()): Promise<{ nome: string; file: FileArchivio }> {
  if (!voci.length) throw new Error("niente da archiviare");
  const inChiaro: VoceInChiaro[] = voci.map((v) => ({ fonte: v.fonte, sha256: v.sha256, da: v.da, a: v.a, righe: v.righe }));
  const impronta = (await sha256(new TextEncoder().encode(voci.map((v) => v.sha256).sort().join(",")))).slice(0, 10);
  const file: FileArchivio = {
    format: 1, app: APP, tipo: "archivio", generated_at: ora.toISOString(), origine, ...periodoVoci(voci), voci: inChiaro,
    enc: await cifra({ voci } satisfies ContenutoArchivio, password, aad("archivio")),
  };
  return { nome: `archivio-${ADESSO(ora)}_${impronta}.json`, file };
}

export function validaFileArchivio(v: unknown): FileArchivio {
  const o = v as Partial<FileArchivio>;
  if (!o || o.format !== 1 || o.app !== APP || o.tipo !== "archivio" || !Array.isArray(o.voci) || !o.enc?.ct) throw new Error("file d'archivio non valido");
  return o as FileArchivio;
}

export async function apriFileArchivio(f: FileArchivio, password: string): Promise<ContenutoArchivio> {
  return decifra<ContenutoArchivio>(f.enc, password, aad("archivio"));
}

export function validaIndice(v: unknown): IndiceArchivio {
  const o = v as Partial<IndiceArchivio>;
  if (!o || o.format !== 1 || o.app !== APP || o.tipo !== "indice-archivio" || !Array.isArray(o.file)) throw new Error("indice dell'archivio non valido");
  return o as IndiceArchivio;
}

/** Indice dei file d'archivio, in ordine di nome (= di data). */
export function costruisciIndice(files: { file: string; contenuto: unknown }[], ora = new Date()): IndiceArchivio {
  const ok: VoceIndice[] = [], non_validi: string[] = [];
  for (const { file, contenuto } of [...files].sort((a, b) => a.file.localeCompare(b.file))) {
    try {
      const f = validaFileArchivio(contenuto);
      ok.push({ file, generated_at: f.generated_at, origine: f.origine, from: f.from, to: f.to, voci: f.voci });
    } catch { non_validi.push(file); }
  }
  return { format: 1, app: APP, tipo: "indice-archivio", generated_at: ora.toISOString(), file: ok, non_validi };
}

/** Impronte dei file originali già in archivio. */
export const impronteArchiviate = (i: IndiceArchivio | null): Set<string> => new Set(i?.file.flatMap((f) => f.voci.map((v) => v.sha256)) ?? []);

/** File d'archivio con almeno una voce nel periodo (estremi inclusi); senza periodo, tutti. */
export function fileNelPeriodo(i: IndiceArchivio, p: { da: string; a: string } | null): VoceIndice[] {
  return i.file.filter((f) => !p || f.voci.some((v) => (!v.da || v.da <= p.a) && (!v.a || v.a >= p.da)));
}
