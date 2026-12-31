// Caparre (pagamenti EARNEST / DEPOSIT) per struttura, con la logica della contabilità:
// • fiscalizzate («defalcate») dal … al … = caparre scalate in una ricevuta o fattura EMESSA nel periodo,
//   per giorno del documento, qualunque sia la data in cui l'ospite ha pagato;
// • aperte al … = caparre incassate fino a quella data e non ancora scalate in un documento emesso entro
//   quella data, qualunque sia il mese di pagamento.
// Viste di La Scatola: curated_fiscal_documents, curated_fiscal_document_payments, curated_payment_orders
// (+ curated_order_balances e curated_reservation_contacts per n° prenotazione e intestatario).
// Gli ID di Slope restano invariati.
import { dataOraRoma, spostaGiorno } from "./parse.js";
import { tutte } from "./slope.js";
export const TIPI_CAPARRA = ["EARNEST", "DEPOSIT"];
export const totali = (l) => ({
    n: l.length,
    importo: Math.round(l.reduce((s, c) => s + c.importo * 100, 0)) / 100,
    netto: Math.round(l.reduce((s, c) => s + c.netto * 100, 0)) / 100,
});
/**
 * Stato di una caparra alla data `al`: conta solo un documento non annullato emesso entro `al`.
 * Una caparra rimborsata per intero (netto 0) non va fiscalizzata: stato RIMBORSATA.
 */
export function statoCaparra(c, documenti, al) {
    const validi = documenti.filter((d) => !d.annullato).sort((x, y) => x.data.localeCompare(y.data));
    const entro = validi.find((d) => d.data <= al);
    if (entro)
        return { stato: "FISCALIZZATA", documento: entro };
    const dopo = validi[0]?.data;
    if (Math.abs(c.netto) < 0.005)
        return { stato: "RIMBORSATA", ...(dopo ? { fiscalizzataDopo: dopo } : {}) };
    return { stato: "APERTA", ...(dopo ? { fiscalizzataDopo: dopo } : {}) };
}
const nomeDa = (c) => c.booker_type === "COMPANY" && c.organization_name ? c.organization_name : [c.first_name, c.last_name].filter(Boolean).join(" ");
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
/** Errori del connettore per cui ha senso riprovare (La Scatola a volte rifiuta letture valide). */
function ripetibile(e) {
    const c = e?.code ?? "";
    return !!e?.retryable || c === "tool_error" || c === "server_unavailable" || c === "" || c === "unknown";
}
/** Una lettura con fino a `n` tentativi e attesa crescente. `attesa` è regolabile per i test. */
export async function conRiprova(f, n = 3, attesa = 1500) {
    for (let i = 0;; i++) {
        try {
            return await f();
        }
        catch (e) {
            if (i >= n - 1 || !ripetibile(e))
                throw e;
            await pausa(attesa * (i + 1) + Math.random() * 300);
        }
    }
}
/**
 * Righe con filtro `campo in valori` (più eventuali filtri fissi), a blocchi di 50, una richiesta alla volta.
 * Se un blocco è rifiutato anche dopo i tentativi lo divido a metà fino a isolare i valori che La Scatola non
 * riesce a leggere: quelli finiscono in `saltati`, il resto si legge comunque.
 */
export async function blocchiRobusti(mcp, view, campo, valori, saltati, op = {}, extra = []) {
    const out = [];
    const leggi = async (b) => {
        try {
            out.push(...await conRiprova(() => tutte(mcp, view, [...extra, { field: campo, op: "in", value: b }]), 3, op.attesa));
        }
        catch (e) {
            if (!ripetibile(e))
                throw e;
            if (b.length === 1) {
                saltati.add(b[0]);
                return;
            }
            const m = Math.ceil(b.length / 2);
            await leggi(b.slice(0, m));
            await leggi(b.slice(m));
        }
    };
    for (let i = 0; i < valori.length; i += 50)
        await leggi(valori.slice(i, i + 50));
    return out;
}
/**
 * Righe di un periodo [da, a] sul campo data `campo`, a settimane. Se una settimana è rifiutata la divido
 * fino al singolo giorno; i giorni che La Scatola non riesce a leggere finiscono in `giorniSaltati`.
 */
export async function periodoRobusto(mcp, view, base, da, a, giorniSaltati, avanzamento, op = {}, campo = "date") {
    const out = [];
    const leggi = async (d, f) => {
        try {
            out.push(...await conRiprova(() => tutte(mcp, view, [...base, { field: campo, op: "gte", value: d }, { field: campo, op: "lt", value: spostaGiorno(f, 1) }]), 3, op.attesa));
            avanzamento(out.length);
        }
        catch (e) {
            if (!ripetibile(e))
                throw e;
            if (d === f) {
                giorniSaltati.push(d);
                return;
            }
            const giorni = Math.round((Date.parse(f) - Date.parse(d)) / 86_400_000);
            const m = spostaGiorno(d, Math.floor(giorni / 2));
            await leggi(d, m);
            await leggi(spostaGiorno(m, 1), f);
        }
    };
    for (let d = da; d <= a; d = spostaGiorno(d, 7))
        await leggi(d, spostaGiorno(d, 6) < a ? spostaGiorno(d, 6) : a);
    return out;
}
const fmt = (g) => g.split("-").reverse().join("/");
const elencoGiorni = (l) => l.length === 1 ? `il ${fmt(l[0])}` : `${l.length} giorni (${l.map(fmt).join(", ")})`;
export const TIPI_DOC_VALIDI = ["INVOICE", "RECEIPT"];
export const MOTIVI_INCERTI = ["fiscal_detail_pending", "fiscal_document_not_mirrored", "ambiguous"];
const oggiRoma = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
const r2 = (n) => Math.round(n * 100) / 100;
/**
 * Elenco a una data dai dati grezzi: fiscalizzate = scalate in documenti emessi in [da, a] (il primo, se più d'uno);
 * aperte al `a` = pagate entro `a` e senza documento oggi, più quelle pagate entro `a` e scalate dopo `a`.
 */
export function componiCaparre(d, propertyId, da, a, letto, problemi = []) {
    const prop = (c) => !propertyId || c.propertyId === propertyId;
    const netto = (c) => r2(c.importo - c.rimborsato);
    const crea = (c, x) => ({
        paymentId: c.paymentId, propertyId: c.propertyId, giorno: c.giorno, importo: c.importo, rimborsato: c.rimborsato, netto: netto(c),
        metodo: c.metodo, tipo: c.tipo, incassato: c.incassato, orderId: c.orderId ?? null,
        ...(c.numeroPrenotazione !== undefined ? { numeroPrenotazione: c.numeroPrenotazione } : {}),
        ...(c.ospite ? { ospite: c.ospite } : {}), ...(c.motivo ? { motivo: c.motivo } : {}), ...x,
    });
    const out = new Map();
    const avvisi = [...problemi];
    if (da < d.docDa)
        avvisi.push(`I documenti fiscali disponibili partono dal ${fmt(d.docDa)}: le caparre scalate prima non sono nel totale delle fiscalizzate.`);
    if (a > d.docA)
        avvisi.push(`I dati arrivano al ${fmt(d.docA)}.`);
    // documenti per caparra, dal più vecchio
    const docs = new Map();
    for (const c of d.scalate)
        if (prop(c) && c.documento)
            (docs.get(c.paymentId) ?? docs.set(c.paymentId, []).get(c.paymentId)).push(c);
    for (const l of docs.values())
        l.sort((x, y) => x.documento.data.localeCompare(y.documento.data));
    for (const [id, l] of docs) {
        const primo = l[0], g = primo.documento.data;
        if (g >= da && g <= a)
            out.set(id, crea(primo, { stato: "FISCALIZZATA", documento: primo.documento }));
        else if (g > a && primo.giorno <= a)
            out.set(id, crea(primo, { stato: Math.abs(netto(primo)) < 0.005 ? "RIMBORSATA" : "APERTA", fiscalizzataDopo: g }));
    }
    for (const c of d.aperte) {
        if (!prop(c) || c.giorno > a || out.has(c.paymentId) || docs.has(c.paymentId))
            continue;
        out.set(c.paymentId, crea(c, { stato: Math.abs(netto(c)) < 0.005 ? "RIMBORSATA" : "APERTA" }));
    }
    const annoPrima = spostaGiorno(a, -365);
    for (const c of d.incerte) {
        if (!prop(c) || c.giorno > a || c.giorno < annoPrima || out.has(c.paymentId) || docs.has(c.paymentId))
            continue;
        out.set(c.paymentId, crea(c, { stato: "DA_VERIFICARE" }));
    }
    const caparre = [...out.values()].sort((x, y) => (x.documento?.data ?? x.giorno).localeCompare(y.documento?.data ?? y.giorno) || x.paymentId.localeCompare(y.paymentId));
    return { da, a, propertyId, fonte: "scatola", statoAllaData: true, caparre, letto, problemi: avvisi };
}
/** Riga di curated_payment_orders → caparra grezza (giorno locale di Ortisei). */
export const grezzaDaPagamento = (r) => ({
    paymentId: r.payment_id, propertyId: r.property_id, giorno: dataOraRoma(r.date)?.giorno ?? String(r.date).slice(0, 10),
    importo: Number(r.amount) || 0, rimborsato: Number(r.refunded_amount) || 0, metodo: r.method, tipo: r.type,
    incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null,
});
/** Riga di curated_fiscal_document_payments + documento → caparra scalata. */
export const grezzaDaLegame = (l, doc) => ({
    paymentId: l.payment_id, propertyId: l.property_id, giorno: dataOraRoma(l.date)?.giorno ?? String(l.date).slice(0, 10),
    importo: Number(l.amount) || 0, rimborsato: Number(l.refunded_amount) || 0, metodo: l.method, tipo: l.type,
    incassato: l.is_collected !== false, documento: doc,
});
/** Documento valido (ricevuta o fattura non annullata) da una riga di curated_fiscal_documents, altrimenti null. */
export const documentoValido = (x) => x.is_voided || !TIPI_DOC_VALIDI.includes(x.document_type) ? null : { id: x.fiscal_document_id, numero: x.number ?? "", tipo: x.document_type, data: String(x.issue_date).slice(0, 10), annullato: false };
/** Aggiunge n° prenotazione e intestatario (mappe per ordine) e l'ordine delle caparre scalate (mappa per pagamento). */
export function arricchisci(d, ordinePag, numero, nome) {
    for (const c of [...d.scalate, ...d.aperte, ...d.incerte]) {
        if (!c.orderId && ordinePag.has(c.paymentId))
            c.orderId = ordinePag.get(c.paymentId);
        if (c.orderId && numero.has(c.orderId))
            c.numeroPrenotazione = numero.get(c.orderId);
        if (c.orderId && nome.has(c.orderId))
            c.ospite = nome.get(c.orderId);
    }
}
/**
 * Lettura in diretta da La Scatola (artefatto su claude.ai con il connettore): documenti emessi da `da` a oggi,
 * caparre senza documento e con documento in sospeso, poi prenotazioni e intestatari; il calcolo è componiCaparre.
 */
export async function leggiCaparre(mcp, propertyId, da, a, avanzamento, op = {}) {
    const problemi = [];
    const prop = propertyId ? [{ field: "property_id", op: "eq", value: propertyId }] : [];
    const tipo = { field: "type", op: "in", value: TIPI_CAPARRA };
    const oggi = op.oggi ?? oggiRoma();
    const docA = a > oggi ? a : oggi;
    const d = { docDa: da, docA, scalate: [], aperte: [], incerte: [] };
    // 1. documenti emessi da `da` a oggi (servono anche quelli dopo `a`: dicono quali caparre erano ancora aperte)
    const saltatiG = [];
    const docs = await periodoRobusto(mcp, "curated_fiscal_documents", prop, da, docA, saltatiG, (n) => avanzamento(`Leggo i documenti fiscali… ${n}`), op, "issue_date");
    if (saltatiG.length)
        problemi.push(`La Scatola non ha restituito i documenti fiscali emessi ${elencoGiorni(saltatiG)}: i totali possono essere incompleti. Riprova più tardi.`);
    const doc = new Map();
    for (const x of docs) {
        const v = documentoValido(x);
        if (v)
            doc.set(v.id, v);
    }
    if (doc.size) {
        avanzamento(`Cerco le caparre nei documenti (${doc.size} documenti)…`);
        const saltati = new Set();
        const legami = await blocchiRobusti(mcp, "curated_fiscal_document_payments", "fiscal_document_id", [...doc.keys()], saltati, op, [tipo]);
        if (saltati.size)
            problemi.push(`Per ${saltati.size === 1 ? "un documento fiscale" : `${saltati.size} documenti fiscali`} La Scatola non ha restituito i pagamenti collegati: i totali possono essere incompleti.`);
        for (const l of legami) {
            const v = doc.get(l.fiscal_document_id);
            if (v)
                d.scalate.push(grezzaDaLegame(l, v));
        }
    }
    // 2. caparre che oggi non hanno documento, e quelle con documento in sospeso
    avanzamento("Leggo le caparre aperte…");
    d.aperte = (await conRiprova(() => tutte(mcp, "curated_payment_orders", [...prop, tipo, { field: "unresolved_reason", op: "eq", value: "no_fiscal_document" }, { field: "date", op: "lt", value: spostaGiorno(a, 2) }]), 3, op.attesa)).map(grezzaDaPagamento);
    try {
        d.incerte = (await conRiprova(() => tutte(mcp, "curated_payment_orders", [...prop, tipo,
            { field: "unresolved_reason", op: "in", value: MOTIVI_INCERTI },
            { field: "date", op: "gte", value: spostaGiorno(a, -366) }, { field: "date", op: "lt", value: spostaGiorno(a, 2) }]), 3, op.attesa)).map(grezzaDaPagamento);
    }
    catch (e) {
        if (!ripetibile(e))
            throw e;
        problemi.push("La Scatola non ha restituito le caparre con documento in sospeso: eventuali caparre «da verificare» mancano.");
    }
    // 3. n° prenotazione e intestatario
    const ordinePag = new Map();
    const senzaOrdine = [...new Set(d.scalate.map((c) => c.paymentId))];
    if (senzaOrdine.length) {
        avanzamento(`Collego le prenotazioni (${senzaOrdine.length} caparre)…`);
        for (const r of await blocchiRobusti(mcp, "curated_payment_orders", "payment_id", senzaOrdine, new Set(), op))
            if (r.order_id)
                ordinePag.set(r.payment_id, r.order_id);
    }
    const ordini = [...new Set([...ordinePag.values(), ...[...d.aperte, ...d.incerte].map((c) => c.orderId).filter((x) => !!x)])];
    const numero = new Map(), nome = new Map();
    if (ordini.length) {
        avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
        const ordSaltati = new Set();
        for (const x of await blocchiRobusti(mcp, "curated_order_balances", "order_id", ordini, ordSaltati, op))
            numero.set(x.order_id, x.order_number);
        for (const c of await blocchiRobusti(mcp, "curated_reservation_contacts", "order_id", ordini, ordSaltati, op)) {
            if (nome.has(c.order_id) && c.booking_status === "CANCELLED")
                continue;
            const n = nomeDa(c);
            if (n)
                nome.set(c.order_id, n);
        }
        if (ordSaltati.size)
            problemi.push(`Per ${ordSaltati.size === 1 ? "una prenotazione" : `${ordSaltati.size} prenotazioni`} La Scatola non ha restituito n° o intestatario: importi e stato non cambiano.`);
    }
    arricchisci(d, ordinePag, numero, nome);
    return componiCaparre(d, propertyId, da, a, new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }), problemi);
}
/** Fiscalizzate (defalcate) per giorno del documento e struttura, come la tabella mensile della contabilità. */
export function defalcatePerGiorno(caparre) {
    const out = new Map();
    for (const c of caparre) {
        if (c.stato !== "FISCALIZZATA" || !c.documento)
            continue;
        const g = out.get(c.documento.data) ?? new Map();
        g.set(c.propertyId, Math.round(((g.get(c.propertyId) ?? 0) + c.netto) * 100) / 100);
        out.set(c.documento.data, g);
    }
    return out;
}
/** Caparre aperte da più di un anno alla data di riferimento: quasi sempre prenotazioni da sistemare su Slope. */
export const vecchia = (c, al) => c.giorno < spostaGiorno(al, -365);
