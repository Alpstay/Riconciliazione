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
const TIPI_DOC_VALIDI = ["INVOICE", "RECEIPT"];
const oggiRoma = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
/** Documenti validi (ricevute e fatture non annullate) emessi in [da, a], con i pagamenti di caparra collegati. */
async function caparreNeiDocumenti(mcp, prop, da, a, problemi, cosa, avanzamento, op) {
    const saltatiG = [];
    const docs = (await periodoRobusto(mcp, "curated_fiscal_documents", prop, da, a, saltatiG, (n) => avanzamento(`Leggo i documenti fiscali ${cosa}… ${n}`), op, "issue_date"))
        .filter((d) => !d.is_voided && TIPI_DOC_VALIDI.includes(d.document_type));
    if (saltatiG.length)
        problemi.push(`La Scatola non ha restituito i documenti fiscali ${cosa} emessi ${elencoGiorni(saltatiG)}: i totali possono essere incompleti. Riprova più tardi.`);
    const doc = new Map(docs.map((x) => [x.fiscal_document_id, { id: x.fiscal_document_id, numero: x.number ?? "", tipo: x.document_type, data: String(x.issue_date).slice(0, 10), annullato: false }]));
    if (!doc.size)
        return [];
    avanzamento(`Cerco le caparre nei documenti ${cosa} (${doc.size} documenti)…`);
    const saltati = new Set();
    const legami = await blocchiRobusti(mcp, "curated_fiscal_document_payments", "fiscal_document_id", [...doc.keys()], saltati, op, [{ field: "type", op: "in", value: TIPI_CAPARRA }]);
    if (saltati.size)
        problemi.push(`Per ${saltati.size === 1 ? "un documento fiscale" : `${saltati.size} documenti fiscali`} ${cosa} La Scatola non ha restituito i pagamenti collegati: i totali possono essere incompleti.`);
    return legami.filter((l) => doc.has(l.fiscal_document_id)).map((l) => ({ legame: l, doc: doc.get(l.fiscal_document_id) }));
}
const daLegame = (l, giorno) => {
    const importo = Number(l.amount) || 0, rimborsato = Number(l.refunded_amount) || 0;
    return {
        paymentId: l.payment_id, propertyId: l.property_id, giorno, importo, rimborsato, netto: Math.round((importo - rimborsato) * 100) / 100,
        metodo: l.method, tipo: l.type, incassato: l.is_collected !== false, orderId: null,
    };
};
/**
 * Lettura in diretta da La Scatola (artefatto su claude.ai con il connettore):
 * fiscalizzate = caparre scalate in documenti emessi in [da, a]; aperte = situazione alla data `a`.
 */
export async function leggiCaparre(mcp, propertyId, da, a, avanzamento, op = {}) {
    const problemi = [];
    const prop = propertyId ? [{ field: "property_id", op: "eq", value: propertyId }] : [];
    const tipo = { field: "type", op: "in", value: TIPI_CAPARRA };
    const oggi = op.oggi ?? oggiRoma();
    const caparre = new Map();
    // 1. fiscalizzate nel periodo: per data del documento (la prima, se una caparra compare in più documenti)
    for (const { legame, doc } of await caparreNeiDocumenti(mcp, prop, da, a, problemi, "del periodo", avanzamento, op)) {
        const g = dataOraRoma(legame.date)?.giorno ?? String(legame.date).slice(0, 10);
        const c = caparre.get(legame.payment_id);
        if (c?.documento && c.documento.data <= doc.data)
            continue;
        caparre.set(legame.payment_id, { ...daLegame(legame, g), stato: "FISCALIZZATA", documento: doc });
    }
    // 2a. aperte alla data: caparre pagate entro `a` che ancora oggi non hanno un documento
    avanzamento("Leggo le caparre aperte…");
    const aperte = await conRiprova(() => tutte(mcp, "curated_payment_orders", [...prop, tipo, { field: "unresolved_reason", op: "eq", value: "no_fiscal_document" }, { field: "date", op: "lt", value: spostaGiorno(a, 2) }]), 3, op.attesa);
    for (const r of aperte) {
        const g = dataOraRoma(r.date)?.giorno;
        if (!g || g > a || caparre.has(r.payment_id))
            continue;
        const importo = Number(r.amount) || 0, rimborsato = Number(r.refunded_amount) || 0, netto = Math.round((importo - rimborsato) * 100) / 100;
        caparre.set(r.payment_id, {
            paymentId: r.payment_id, propertyId: r.property_id, giorno: g, importo, rimborsato, netto, metodo: r.method, tipo: r.type,
            incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null, stato: Math.abs(netto) < 0.005 ? "RIMBORSATA" : "APERTA",
        });
    }
    // 2b. …e quelle pagate entro `a` ma scalate in un documento emesso DOPO `a`: alla data erano ancora aperte
    if (a < oggi) {
        for (const { legame, doc } of await caparreNeiDocumenti(mcp, prop, spostaGiorno(a, 1), oggi, problemi, `emessi dopo il ${fmt(a)}`, avanzamento, op)) {
            const g = dataOraRoma(legame.date)?.giorno;
            if (!g || g > a)
                continue;
            const c = caparre.get(legame.payment_id);
            if (c?.stato === "FISCALIZZATA")
                continue; // già scalata nel periodo
            if (c?.fiscalizzataDopo && c.fiscalizzataDopo <= doc.data)
                continue;
            const base = daLegame(legame, g);
            caparre.set(legame.payment_id, { ...base, stato: Math.abs(base.netto) < 0.005 ? "RIMBORSATA" : "APERTA", fiscalizzataDopo: doc.data });
        }
    }
    // 2c. caparre recenti che La Scatola non sa ancora collegare a un documento: stato incerto
    avanzamento("Controllo le caparre non ancora collegate…");
    try {
        const incerte = await conRiprova(() => tutte(mcp, "curated_payment_orders", [...prop, tipo,
            { field: "unresolved_reason", op: "in", value: ["fiscal_detail_pending", "fiscal_document_not_mirrored", "ambiguous"] },
            { field: "date", op: "gte", value: spostaGiorno(a, -365) }, { field: "date", op: "lt", value: spostaGiorno(a, 2) }]), 3, op.attesa);
        for (const r of incerte) {
            const g = dataOraRoma(r.date)?.giorno;
            if (!g || g > a || caparre.has(r.payment_id))
                continue;
            const importo = Number(r.amount) || 0, rimborsato = Number(r.refunded_amount) || 0;
            caparre.set(r.payment_id, {
                paymentId: r.payment_id, propertyId: r.property_id, giorno: g, importo, rimborsato, netto: Math.round((importo - rimborsato) * 100) / 100,
                metodo: r.method, tipo: r.type, incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null, stato: "DA_VERIFICARE",
            });
        }
    }
    catch (e) {
        if (!ripetibile(e))
            throw e;
        problemi.push("La Scatola non ha restituito le caparre con documento in sospeso: eventuali caparre «da verificare» mancano.");
    }
    // 3. n° prenotazione e intestatario per le caparre collegate a un documento
    const senzaOrdine = [...caparre.values()].filter((c) => !c.orderId && (c.documento || c.fiscalizzataDopo)).map((c) => c.paymentId);
    if (senzaOrdine.length) {
        avanzamento(`Collego le prenotazioni (${senzaOrdine.length} caparre)…`);
        const righe = await blocchiRobusti(mcp, "curated_payment_orders", "payment_id", senzaOrdine, new Set(), op);
        for (const r of righe) {
            const c = caparre.get(r.payment_id);
            if (c && r.order_id)
                c.orderId = r.order_id;
        }
    }
    const ordini = [...new Set([...caparre.values()].map((c) => c.orderId).filter((x) => !!x))];
    if (ordini.length) {
        avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
        const ordSaltati = new Set();
        const saldi = await blocchiRobusti(mcp, "curated_order_balances", "order_id", ordini, ordSaltati, op);
        const contatti = await blocchiRobusti(mcp, "curated_reservation_contacts", "order_id", ordini, ordSaltati, op);
        const numero = new Map(saldi.map((x) => [x.order_id, x.order_number]));
        const nome = new Map();
        for (const c of contatti) {
            if (nome.has(c.order_id) && c.booking_status === "CANCELLED")
                continue;
            const n = nomeDa(c);
            if (n)
                nome.set(c.order_id, n);
        }
        for (const c of caparre.values())
            if (c.orderId) {
                if (numero.has(c.orderId))
                    c.numeroPrenotazione = numero.get(c.orderId);
                if (nome.has(c.orderId))
                    c.ospite = nome.get(c.orderId);
            }
        if (ordSaltati.size)
            problemi.push(`Per ${ordSaltati.size === 1 ? "una prenotazione" : `${ordSaltati.size} prenotazioni`} La Scatola non ha restituito n° o intestatario: importi e stato non cambiano.`);
    }
    const lista = [...caparre.values()].sort((x, y) => (x.documento?.data ?? x.giorno).localeCompare(y.documento?.data ?? y.giorno) || x.paymentId.localeCompare(y.paymentId));
    return { da, a, propertyId, fonte: "scatola", statoAllaData: true, caparre: lista, letto: new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }), problemi };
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
