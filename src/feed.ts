// File dati cifrati pubblicati nel repository GitHub (pubblico): pagamenti Slope, file Hobex SFTP, impostazioni.
// Stesso schema di WelcomeHartmann / ColazioniSAS: AES-256-GCM con chiave da PBKDF2-SHA256 (600 000 iterazioni).
// In chiaro restano solo date, conteggi e l'ora di aggiornamento. La password non è mai nel repository.
// Usato sia dalla pagina sia dagli strumenti Node in tools/ (stessa implementazione = stesso formato).

import type { Impostazioni, PagamentoSlope } from "./types.js";
import type { DatiCaparre } from "./caparre.js";

export const APP = "Riconciliazione";
export const ITERAZIONI = 600_000;

export interface Cifrato {
  readonly alg: "AES-GCM/PBKDF2-SHA256";
  readonly iter: number;
  readonly salt: string;
  readonly iv: string;
  readonly ct: string;
}

interface Base { format: 1; app: typeof APP; generated_at: string; enc: Cifrato }

export interface SaldoFeed { orderId: string; numero: number; propertyId: string; saldo: number; totale: number; ospite?: string; arrivo?: string; partenza?: string }

export interface FeedPagamenti extends Base {
  tipo: "pagamenti";
  scatola_updated_at: string;
  from: string;
  to: string;
  counts: { pagamenti: number; saldi: number; caparre?: number };
  /** Primo giorno dei documenti fiscali delle caparre contenuti nel file. */
  caparre_from?: string;
}
/** caparre: documenti fiscali dal 1° del mese scorso e caparre aperte (assente nei file più vecchi). */
export interface ContenutoPagamenti { pagamenti: PagamentoSlope[]; saldi: SaldoFeed[]; caparre?: DatiCaparre }

export interface FeedHobex extends Base { tipo: "hobex"; files: number; from: string; to: string }
export interface ContenutoHobex { files: { nome: string; testo: string }[] }

export interface FeedImpostazioni extends Base { tipo: "impostazioni"; saved_at: string }
export interface ContenutoImpostazioni { impostazioni: Impostazioni; verifiche: Record<string, { id: string; nota: string; data: string }> }

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const toB64 = (u: Uint8Array): string => { let s = ""; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function chiave(password: string, salt: Uint8Array, iter: number, uso: KeyUsage): Promise<CryptoKey> {
  const base = await subtle().importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "PBKDF2", salt: salt as BufferSource, iterations: iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, [uso]);
}

export async function cifra(dati: unknown, password: string, aad: string): Promise<Cifrato> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const k = await chiave(password, salt, ITERAZIONI, "encrypt");
  const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) }, k, new TextEncoder().encode(JSON.stringify(dati)));
  return { alg: "AES-GCM/PBKDF2-SHA256", iter: ITERAZIONI, salt: toB64(salt), iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}

export class PasswordErrata extends Error { constructor() { super("Password errata"); } }

export async function decifra<T>(enc: Cifrato, password: string, aad: string): Promise<T> {
  const k = await chiave(password, fromB64(enc.salt), enc.iter, "decrypt");
  try {
    const pt = await subtle().decrypt({ name: "AES-GCM", iv: fromB64(enc.iv) as BufferSource, additionalData: new TextEncoder().encode(aad) }, k, fromB64(enc.ct) as BufferSource);
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  } catch {
    throw new PasswordErrata();
  }
}

/** AAD: lega il contenuto al tipo di file, così un file non può essere scambiato con un altro. */
export const aad = (tipo: "pagamenti" | "hobex" | "impostazioni" | "archivio"): string => `${APP}/${tipo}/1`;

export function valida<T extends Base>(v: unknown, tipo: string): T {
  const o = v as Partial<T> & { tipo?: string };
  if (!o || o.format !== 1 || o.app !== APP || o.tipo !== tipo || !o.enc?.ct) throw new Error(`File ${tipo}.json non valido`);
  return o as T;
}
