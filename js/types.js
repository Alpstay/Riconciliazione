// Tipi di dominio della piattaforma di riconciliazione Alpstay.
// Regola: gli ID ricevuti da Slope / La Scatola non vengono mai modificati.
export const OPERAZIONI = {
    VENDITA: { nome: "Transazione incassata", originale: "Authorization", incasso: true },
    CAPTURE: { nome: "Preautorizzazione incassata", originale: "Capture", incasso: true },
    PREAUT: { nome: "Preautorizzazione (importo bloccato)", originale: "Pre-Auth", incasso: false },
    PREAUT_STORNO: { nome: "Preautorizzazione restituita", originale: "Pre-Auth Reversal", incasso: false },
    STORNO: { nome: "Pagamento rimborsato", originale: "Reversal", incasso: false },
};
/** Stati che richiedono un intervento (gli altri sono informativi: OK, rimborsato, preautorizzazione restituita, escluso). */
export const STATI_DA_SISTEMARE = ["MANCA_SU_SLOPE", "MANCA_INCASSO", "RIMBORSO_DA_REGISTRARE", "IMPORTO_DIVERSO", "CARTA_SENZA_RISCONTRO", "PREAUT_APERTA"];
export const daSistemare = (s) => STATI_DA_SISTEMARE.includes(s);
export const ACADIA = "11111111-1111-4111-8111-111111111111";
export const HARTMANN = "22222222-2222-4222-8222-222222222222";
export const SASLONG = "33333333-3333-4333-8333-333333333333";
/** Strutture presenti su Slope / La Scatola (property_id invariati). */
export const STRUTTURE_SLOPE = {
    [ACADIA]: "Hotel Acadia",
    [HARTMANN]: "Chalet Hartmann",
    [SASLONG]: "Smart Hotel Saslong",
};
export const METODI_SLOPE = ["CREDIT_CARD", "BANK_TRANSFER", "PAYPAL", "CASH"];
export const IMPOSTAZIONI_DEFAULT = {
    versione: 2,
    reparti: [
        { id: "acadia", nome: "Hotel Acadia", tipo: "hotel", propertyId: ACADIA, attivo: true },
        { id: "hartmann", nome: "Chalet Hartmann", tipo: "hotel", propertyId: HARTMANN, attivo: true },
        { id: "saslong", nome: "Smart Hotel Saslong", tipo: "hotel", propertyId: SASLONG, attivo: true },
        { id: "b24", nome: "Bistrot B24", tipo: "ristorante", propertyId: null, attivo: true },
        { id: "blue", nome: "Blue Restaurant", tipo: "ristorante", propertyId: null, attivo: true },
    ],
    terminali: [],
    conti: [],
    hogast: [],
    commissioni: [
        { id: "mcd", circuito: "Mastercard Debit", alias: "Mastercard-Debit, Debit Mastercard", disagioPerc: null, feeFissa: null },
        { id: "mc", circuito: "Mastercard", alias: "Mastercard, Mastercard-Credit, MC", disagioPerc: null, feeFissa: null },
        { id: "mae", circuito: "Maestro", alias: "Maestro", disagioPerc: null, feeFissa: null },
        { id: "vid", circuito: "Visa Debit", alias: "Visa-Debit, Visa Debit", disagioPerc: null, feeFissa: null },
        { id: "vi", circuito: "Visa", alias: "Visa, Visa-Credit, VI", disagioPerc: null, feeFissa: null },
        { id: "vp", circuito: "V PAY", alias: "Vpay, V PAY, VP", disagioPerc: null, feeFissa: null },
        { id: "amex", circuito: "American Express", alias: "Amex, American Express, AX", disagioPerc: null, feeFissa: null },
    ],
    metodiCarta: ["CREDIT_CARD"],
    metodiBonifico: ["BANK_TRANSFER"],
    metodiHogast: ["CREDIT_CARD", "BANK_TRANSFER"],
    finestraCartaGiorni: 1,
    finestraBonificoGiorni: 7,
    tolleranzaDiffEuro: 50,
    tolleranzaDiffPerc: 15,
    paroleEscluse: ["hobex", "paypal", "booking.com", "expedia", "airbnb", "hogast"],
};
/** Porta alla versione attuale impostazioni salvate con versioni precedenti (es. mappa TID → struttura). */
export function migraImpostazioni(raw) {
    const base = structuredClone(IMPOSTAZIONI_DEFAULT);
    if (!raw || typeof raw !== "object")
        return base;
    const r = raw;
    const out = { ...base, ...r, versione: 2 };
    for (const k of ["reparti", "terminali", "conti", "hogast", "commissioni"]) {
        if (!Array.isArray(out[k]))
            out[k] = base[k];
    }
    if (r.tidStruttura && !(r.terminali?.length)) {
        out.terminali = Object.entries(r.tidStruttura).map(([tid, propertyId]) => ({
            tid, nome: `POS ${tid}`, repartoId: out.reparti.find((x) => x.propertyId === propertyId)?.id ?? "",
            posizione: "", confrontaSlope: true, attivo: true, note: "",
        }));
    }
    delete out.tidStruttura;
    return out;
}
