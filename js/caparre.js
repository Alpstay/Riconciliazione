// Caparre (pagamenti EARNEST / DEPOSIT) per struttura e periodo, con lo stato fiscale a una data:
// «aperta» = incassata senza documento fiscale emesso entro quella data; «fiscalizzata» = finita in una
// ricevuta o fattura emessa entro quella data. Lettura da La Scatola:
//   curated_payment_orders → curated_fiscal_document_payments (payment_id → documento) → curated_fiscal_documents
//   (numero, tipo, data di emissione, annullato). Nomi e n° prenotazione solo se La Scatola collega l'ordine.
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
 * Righe con filtro `campo in valori`, a blocchi di 50, una richiesta alla volta. Se un blocco è rifiutato
 * anche dopo i tentativi lo divido a metà fino a isolare i valori che La Scatola non riesce a leggere:
 * quelli finiscono in `saltati`, il resto si legge comunque.
 */
export async function blocchiRobusti(mcp, view, campo, valori, saltati, op = {}) {
    const out = [];
    const leggi = async (b) => {
        try {
            out.push(...await conRiprova(() => tutte(mcp, view, [{ field: campo, op: "in", value: b }]), 3, op.attesa));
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
 * Pagamenti di un periodo, a settimane. Se una settimana è rifiutata la divido fino al singolo giorno;
 * i giorni che La Scatola non riesce a leggere finiscono in `giorniSaltati`.
 */
export async function periodoRobusto(mcp, view, base, da, a, giorniSaltati, avanzamento, op = {}) {
    const out = [];
    const leggi = async (d, f) => {
        try {
            out.push(...await conRiprova(() => tutte(mcp, view, [...base, { field: "date", op: "gte", value: d }, { field: "date", op: "lt", value: spostaGiorno(f, 1) }]), 3, op.attesa));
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
    for (let d = da; d <= a; d = spostaGiorno(d, 7)) {
        const f = spostaGiorno(d, 6) < a ? spostaGiorno(d, 6) : a;
        await leggi(d, f);
    }
    return out;
}
/** Lettura in diretta da La Scatola (artefatto su claude.ai con il connettore). */
export async function leggiCaparre(mcp, propertyId, da, a, avanzamento, op = {}) {
    const problemi = [];
    const filtri = [{ field: "type", op: "in", value: TIPI_CAPARRA }];
    if (propertyId)
        filtri.push({ field: "property_id", op: "eq", value: propertyId });
    avanzamento("Leggo le caparre su Slope…");
    // date in UTC su La Scatola: allargo di un giorno per lato, poi filtro sul giorno locale (Ortisei)
    const giorniSaltati = [];
    const righe = await periodoRobusto(mcp, "curated_payment_orders", filtri, spostaGiorno(da, -1), spostaGiorno(a, 1), giorniSaltati, (n) => avanzamento(`Leggo le caparre su Slope… ${n}`), op);
    if (giorniSaltati.length)
        problemi.push(`La Scatola non ha restituito i pagamenti di ${giorniSaltati.length === 1 ? "un giorno" : `${giorniSaltati.length} giorni`} (${giorniSaltati.map((g) => g.split("-").reverse().join("/")).join(", ")}): le caparre di quei giorni mancano dall'elenco. Riprova più tardi.`);
    const viste = new Set();
    const base = [];
    for (const r of righe) {
        if (viste.has(r.payment_id))
            continue;
        viste.add(r.payment_id);
        const d = dataOraRoma(r.date);
        if (!d || d.giorno < da || d.giorno > a)
            continue;
        const importo = Number(r.amount) || 0, rimborsato = Number(r.refunded_amount) || 0;
        base.push({
            paymentId: r.payment_id, propertyId: r.property_id, giorno: d.giorno, importo, rimborsato,
            netto: Math.round((importo - rimborsato) * 100) / 100, metodo: r.method, tipo: r.type,
            incassato: r.is_collected !== false, orderId: r.order_id, motivo: r.unresolved_reason ?? null,
        });
    }
    // documenti fiscali collegati ai pagamenti
    const docPerPag = new Map();
    const incerte = new Set(); // caparre di cui non si è potuto leggere il documento
    if (base.length) {
        avanzamento(`Cerco i documenti fiscali (${base.length} caparre)…`);
        const pagSaltati = new Set();
        const legami = await blocchiRobusti(mcp, "curated_fiscal_document_payments", "payment_id", base.map((c) => c.paymentId), pagSaltati, op);
        pagSaltati.forEach((x) => incerte.add(x));
        const idDoc = [...new Set(legami.map((l) => l.fiscal_document_id))];
        const docSaltati = new Set();
        const docs = idDoc.length ? await blocchiRobusti(mcp, "curated_fiscal_documents", "fiscal_document_id", idDoc, docSaltati, op) : [];
        const doc = new Map(docs.map((x) => [x.fiscal_document_id, {
                id: x.fiscal_document_id, numero: x.number ?? "", tipo: x.document_type, data: String(x.issue_date).slice(0, 10), annullato: !!x.is_voided,
            }]));
        for (const l of legami) {
            const d = doc.get(l.fiscal_document_id);
            if (!d) {
                incerte.add(l.payment_id);
                continue;
            } // documento collegato ma non letto
            const lista = docPerPag.get(l.payment_id) ?? [];
            if (!lista.some((x) => x.id === d.id))
                lista.push(d);
            docPerPag.set(l.payment_id, lista);
        }
        // se almeno un documento valido entro la data è stato letto, la caparra è comunque fiscalizzata
        for (const id of [...incerte])
            if ((docPerPag.get(id) ?? []).some((d) => !d.annullato && d.data <= a))
                incerte.delete(id);
        if (incerte.size)
            problemi.push(`Per ${incerte.size === 1 ? "una caparra" : `${incerte.size} caparre`} La Scatola non ha restituito i documenti fiscali: sono nell'elenco «Da verificare», controllale su Slope o riprova più tardi.`);
    }
    // n° prenotazione e intestatario, solo per le caparre che La Scatola collega già a un ordine
    const ordini = [...new Set(base.map((c) => c.orderId).filter((x) => !!x))];
    const numero = new Map(), nome = new Map();
    if (ordini.length) {
        avanzamento(`Recupero prenotazioni e ospiti (${ordini.length} ordini)…`);
        const ordSaltati = new Set();
        const saldi = await blocchiRobusti(mcp, "curated_order_balances", "order_id", ordini, ordSaltati, op);
        const contatti = await blocchiRobusti(mcp, "curated_reservation_contacts", "order_id", ordini, ordSaltati, op);
        for (const s of saldi)
            numero.set(s.order_id, s.order_number);
        for (const c of contatti) {
            if (nome.has(c.order_id) && c.booking_status === "CANCELLED")
                continue;
            const n = nomeDa(c);
            if (n)
                nome.set(c.order_id, n);
        }
        if (ordSaltati.size)
            problemi.push(`Per ${ordSaltati.size === 1 ? "una prenotazione" : `${ordSaltati.size} prenotazioni`} La Scatola non ha restituito n° o intestatario: lo stato delle caparre non cambia.`);
    }
    const caparre = base.map((c) => ({
        ...c,
        ...(c.orderId && numero.has(c.orderId) ? { numeroPrenotazione: numero.get(c.orderId) } : {}),
        ...(c.orderId && nome.has(c.orderId) ? { ospite: nome.get(c.orderId) } : {}),
        ...(incerte.has(c.paymentId) ? { stato: "DA_VERIFICARE" } : statoCaparra(c, docPerPag.get(c.paymentId) ?? [], a)),
    }));
    caparre.sort((x, y) => x.giorno.localeCompare(y.giorno) || x.paymentId.localeCompare(y.paymentId));
    return { da, a, propertyId, fonte: "scatola", statoAllaData: true, caparre, letto: new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome" }), problemi };
}
/**
 * Pagina su GitHub: caparre ricavate da pagamenti.json (ultimi 62 giorni, carta e bonifico).
 * Lo stato è quello dell'ultimo aggiornamento: fiscalizzata = La Scatola ha collegato il pagamento a un ordine
 * tramite un documento fiscale; aperta = nessun documento.
 */
export function caparreDaFeed(pagamenti, propertyId, da, a, aggiornato) {
    const caparre = pagamenti
        .filter((p) => TIPI_CAPARRA.includes(p.tipo) && p.giorno >= da && p.giorno <= a && (!propertyId || p.propertyId === propertyId))
        .map((p) => {
        const netto = Math.round((p.importo - p.rimborsato) * 100) / 100;
        const stato = p.orderId ? "FISCALIZZATA" : Math.abs(netto) < 0.005 ? "RIMBORSATA" : "APERTA";
        return {
            paymentId: p.paymentId, propertyId: p.propertyId, giorno: p.giorno, importo: p.importo, rimborsato: p.rimborsato, netto,
            metodo: p.metodo, tipo: p.tipo, incassato: p.incassato !== false, orderId: p.orderId,
            ...(p.numeroPrenotazione !== undefined ? { numeroPrenotazione: p.numeroPrenotazione } : {}),
            ...(p.ospite ? { ospite: p.ospite } : {}),
            stato,
        };
    })
        .sort((x, y) => x.giorno.localeCompare(y.giorno) || x.paymentId.localeCompare(y.paymentId));
    return { da, a, propertyId, fonte: "file", statoAllaData: false, caparre, letto: aggiornato };
}
