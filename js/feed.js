// File dati cifrati pubblicati nel repository GitHub (pubblico): pagamenti Slope, file Hobex SFTP, impostazioni.
// Stesso schema di WelcomeHartmann / ColazioniSAS: AES-256-GCM con chiave da PBKDF2-SHA256 (600 000 iterazioni).
// In chiaro restano solo date, conteggi e l'ora di aggiornamento. La password non è mai nel repository.
// Usato sia dalla pagina sia dagli strumenti Node in tools/ (stessa implementazione = stesso formato).
export const APP = "Riconciliazione";
export const ITERAZIONI = 600_000;
const subtle = () => globalThis.crypto.subtle;
const toB64 = (u) => { let s = ""; for (const b of u)
    s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function chiave(password, salt, iter, uso) {
    const base = await subtle().importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    return subtle().deriveKey({ name: "PBKDF2", salt: salt, iterations: iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, [uso]);
}
export async function cifra(dati, password, aad) {
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const k = await chiave(password, salt, ITERAZIONI, "encrypt");
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) }, k, new TextEncoder().encode(JSON.stringify(dati)));
    return { alg: "AES-GCM/PBKDF2-SHA256", iter: ITERAZIONI, salt: toB64(salt), iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}
export class PasswordErrata extends Error {
    constructor() { super("Password errata"); }
}
export async function decifra(enc, password, aad) {
    const k = await chiave(password, fromB64(enc.salt), enc.iter, "decrypt");
    try {
        const pt = await subtle().decrypt({ name: "AES-GCM", iv: fromB64(enc.iv), additionalData: new TextEncoder().encode(aad) }, k, fromB64(enc.ct));
        return JSON.parse(new TextDecoder().decode(pt));
    }
    catch {
        throw new PasswordErrata();
    }
}
/** AAD: lega il contenuto al tipo di file, così un file non può essere scambiato con un altro. */
export const aad = (tipo) => `${APP}/${tipo}/1`;
export function valida(v, tipo) {
    const o = v;
    if (!o || o.format !== 1 || o.app !== APP || o.tipo !== tipo || !o.enc?.ct)
        throw new Error(`File ${tipo}.json non valido`);
    return o;
}
