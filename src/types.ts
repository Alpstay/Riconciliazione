// Tipi di dominio della piattaforma di riconciliazione Alpstay.
// Regola: gli ID ricevuti da Slope / La Scatola non vengono mai modificati.

export type Fonte = "HOBEX" | "BANCA" | "HOGAST";

/**
 * Tipo di operazione POS Hobex:
 * VENDITA = Authorization (transazione incassata) · CAPTURE = Capture (preautorizzazione incassata)
 * PREAUT = Pre-Auth (importo solo bloccato sulla carta, non incassato) · PREAUT_STORNO = Pre-Auth Reversal (preautorizzazione restituita)
 * STORNO = Reversal (pagamento rimborsato al cliente)
 */
export type Operazione = "VENDITA" | "CAPTURE" | "PREAUT" | "PREAUT_STORNO" | "STORNO";

export const OPERAZIONI: Record<Operazione, { nome: string; originale: string; incasso: boolean }> = {
  VENDITA: { nome: "Transazione incassata", originale: "Authorization", incasso: true },
  CAPTURE: { nome: "Preautorizzazione incassata", originale: "Capture", incasso: true },
  PREAUT: { nome: "Preautorizzazione (importo bloccato)", originale: "Pre-Auth", incasso: false },
  PREAUT_STORNO: { nome: "Preautorizzazione restituita", originale: "Pre-Auth Reversal", incasso: false },
  STORNO: { nome: "Pagamento rimborsato", originale: "Reversal", incasso: false },
};

/** Giorno locale (Europe/Rome) in formato ISO YYYY-MM-DD. */
export type Giorno = string;

/** Un incasso reale: transazione POS Hobex, riga di estratto conto o pagamento Hogast. */
export interface Incasso {
  /** Chiave stabile per de-duplicare file caricati più volte. */
  key: string;
  fonte: Fonte;
  giorno: Giorno;
  /** Minuti dalla mezzanotte, se noti (POS). */
  minuti: number | null;
  /** Importo lordo incassato (per la banca: importo accreditato). */
  lordo: number;
  descrizione: string;
  /** Solo Hobex. */
  tid?: string;
  circuito?: string;
  ricevuta?: string;
  /** Tipo di operazione POS (Hobex); assente = vendita. */
  operazione?: Operazione;
  /** Carta mascherata (TruncatedPan), per collegare rimborsi e preautorizzazioni alla transazione giusta. */
  pan?: string;
  /** Somma rimborsata con Reversal collegati: l'incasso netto è lordo − rimborsato. */
  rimborsato?: number;
  /** Operazioni POS collegate (rimborsi, preautorizzazione d'origine). */
  collegate?: Incasso[];
  /** Dati di accredito Hobex (da Settlement), se disponibili. */
  accredito?: AccreditoHobex;
  /** Struttura Slope dedotta (dal terminale POS), se nota. */
  propertyId?: string;
  /** Strutture Slope ammesse (dal conto bancario o dal contratto Hogast). */
  proprietaAmmesse?: string[];
  /** Motivo per cui questo incasso non va confrontato con Slope (es. POS del ristorante). */
  fuoriSlope?: string;
  /** File di provenienza, per tracciabilità. */
  file: string;
}

export interface AccreditoHobex {
  dataBonifico: Giorno;
  disagio: number;
  commissioneTx: number;
  iva: number;
  netto: number;
  sepaRef: string;
}

/** Riga del file Settlement SUM (riepilogo per circuito e bonifico). */
export interface RiepilogoHobex {
  tid: string;
  dataBonifico: Giorno;
  dataClearing: Giorno;
  circuito: string;
  numeroTx: number;
  lordo: number;
  disagio: number;
  commissioneTx: number;
  iva: number;
  netto: number;
  sepaRef: string;
  file: string;
}

/** Pagamento registrato su Slope (da La Scatola: curated_payment_orders). */
export interface PagamentoSlope {
  /** UUID Slope, invariato. */
  paymentId: string;
  propertyId: string;
  giorno: Giorno;
  minuti: number | null;
  importo: number;
  rimborsato: number;
  /** EARNEST (caparra) | BALANCE (saldo) | altro. */
  tipo: string;
  /** CREDIT_CARD | BANK_TRANSFER | PAYPAL | CASH | ... */
  metodo: string;
  orderId: string | null;
  /** false = su Slope il pagamento risulta NON incassato (is_collected = false): non è denaro ricevuto. */
  incassato?: boolean;
  numeroPrenotazione?: number;
  ospite?: string;
}

export type Stato =
  | "OK"
  | "RIMBORSATO"
  | "RIMBORSO_DA_REGISTRARE"
  | "PREAUT_APERTA"
  | "PREAUT_CHIUSA"
  | "IMPORTO_DIVERSO"
  | "MANCA_SU_SLOPE"
  | "MANCA_INCASSO"
  | "CARTA_SENZA_RISCONTRO"
  | "ESCLUSO";

/** Stati che richiedono un intervento (gli altri sono informativi: OK, rimborsato, preautorizzazione restituita, escluso). */
export const STATI_DA_SISTEMARE: Stato[] = ["MANCA_SU_SLOPE", "MANCA_INCASSO", "RIMBORSO_DA_REGISTRARE", "IMPORTO_DIVERSO", "CARTA_SENZA_RISCONTRO", "PREAUT_APERTA"];
export const daSistemare = (s: Stato): boolean => STATI_DA_SISTEMARE.includes(s);

export interface RigaControllo {
  id: string;
  stato: Stato;
  incassi: Incasso[];
  slope: PagamentoSlope[];
  /** Somma lordo incassi − somma importi Slope. */
  differenza: number;
  cosaFare: string;
  /** Spiegazione breve dell'abbinamento (perché la piattaforma li ha legati). */
  motivo: string;
}

// ---------- anagrafiche (Impostazioni) ----------

/** Struttura o punto vendita. propertyId null = incassi che non passano da Slope (ristoranti esterni). */
export interface Reparto {
  id: string;
  nome: string;
  tipo: "hotel" | "ristorante" | "bar" | "altro";
  /** property_id di Slope (La Scatola), invariato. */
  propertyId: string | null;
  attivo: boolean;
}

export interface TerminalePos {
  /** Terminal ID Hobex (TID), come nei file SFTP. */
  tid: string;
  nome: string;
  repartoId: string;
  posizione: string;
  /** Se falso, le transazioni di questo POS non vengono cercate su Slope (es. cassa ristorante). */
  confrontaSlope: boolean;
  attivo: boolean;
  note: string;
}

export interface ContoBancario {
  id: string;
  nome: string;
  banca: string;
  iban: string;
  /** Reparti i cui pagamenti arrivano su questo conto (vuoto = tutti). */
  reparti: string[];
  /** Parole che identificano il file di questo conto (nome file o testo), separate da virgola. */
  riconoscimento: string;
  attivo: boolean;
}

export interface ContrattoHogast {
  id: string;
  nome: string;
  /** Numero contratto / Kunden-Nr Hogast. */
  codice: string;
  repartoId: string;
  attivo: boolean;
}

/** Commissioni contrattuali Hobex per circuito: servono a controllare quanto viene trattenuto. */
export interface Commissione {
  id: string;
  circuito: string;
  /** Nomi del circuito nei file Hobex (SubFunction / Brand), separati da virgola. */
  alias: string;
  /** Disagio in % del lordo; null = non controllare. */
  disagioPerc: number | null;
  /** Commissione fissa per transazione (€, IVA esclusa); null = non controllare. */
  feeFissa: number | null;
}

export interface Impostazioni {
  versione: 2;
  reparti: Reparto[];
  terminali: TerminalePos[];
  conti: ContoBancario[];
  hogast: ContrattoHogast[];
  commissioni: Commissione[];
  metodiCarta: string[];
  metodiBonifico: string[];
  metodiHogast: string[];
  /** Giorni di tolleranza tra data POS e data registrazione su Slope. */
  finestraCartaGiorni: number;
  /** Giorni di tolleranza tra data bonifico e data registrazione su Slope. */
  finestraBonificoGiorni: number;
  /** Differenza massima (assoluta, €) per proporre "importo diverso". */
  tolleranzaDiffEuro: number;
  /** Differenza massima (%) per proporre "importo diverso". */
  tolleranzaDiffPerc: number;
  /** Parole che identificano accrediti da escludere (payout OTA, PayPal, Hobex). */
  paroleEscluse: string[];
}

export const ACADIA = "11111111-1111-4111-8111-111111111111";
export const HARTMANN = "22222222-2222-4222-8222-222222222222";
export const SASLONG = "33333333-3333-4333-8333-333333333333";

/** Strutture presenti su Slope / La Scatola (property_id invariati). */
export const STRUTTURE_SLOPE: Record<string, string> = {
  [ACADIA]: "Hotel Acadia",
  [HARTMANN]: "Chalet Hartmann",
  [SASLONG]: "Smart Hotel Saslong",
};

export const METODI_SLOPE = ["CREDIT_CARD", "BANK_TRANSFER", "PAYPAL", "CASH"] as const;

export const IMPOSTAZIONI_DEFAULT: Impostazioni = {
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
export function migraImpostazioni(raw: unknown): Impostazioni {
  const base = structuredClone(IMPOSTAZIONI_DEFAULT);
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<Impostazioni> & { tidStruttura?: Record<string, string> };
  const out: Impostazioni = { ...base, ...r, versione: 2 } as Impostazioni;
  for (const k of ["reparti", "terminali", "conti", "hogast", "commissioni"] as const) {
    if (!Array.isArray(out[k])) (out as unknown as Record<string, unknown>)[k] = base[k];
  }
  if (r.tidStruttura && !(r.terminali?.length)) {
    out.terminali = Object.entries(r.tidStruttura).map(([tid, propertyId]) => ({
      tid, nome: `POS ${tid}`, repartoId: out.reparti.find((x) => x.propertyId === propertyId)?.id ?? "",
      posizione: "", confrontaSlope: true, attivo: true, note: "",
    }));
  }
  delete (out as unknown as Record<string, unknown>).tidStruttura;
  return out;
}
