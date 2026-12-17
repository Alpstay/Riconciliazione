// Resoconto per periodo (giorno, mese, anno, da–a): incassi reali, commissioni, registrato su Slope e differenze.
// Tutti i totali sono calcolati in centesimi interi: nessun errore di arrotondamento.
import { arricchisci, dataRiga } from "./match.js";
import { daSistemare } from "./types.js";
const vuote = () => ({ posTx: 0, posLordo: 0, posCommissioni: 0, posNetto: 0, posRimborsi: 0, posFuoriSlope: 0, bonifici: 0, bonificiTx: 0, hogast: 0, incassato: 0, slopeCarta: 0, slopeBonifico: 0, slopeAltro: 0, differenza: 0, anomalie: 0 });
const c = (n) => Math.round(n * 100);
const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
export function chiaveGruppo(g, r) {
    return r === "anno" ? g.slice(0, 4) : r === "mese" ? g.slice(0, 7) : g;
}
export function etichettaGruppo(k, r) {
    if (r === "anno")
        return k;
    if (r === "mese")
        return `${MESI[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
    return `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;
}
function aggiungiIncasso(v, i) {
    if (i.fonte === "HOBEX") {
        const op = i.operazione ?? "VENDITA";
        if (op === "PREAUT" || op === "PREAUT_STORNO")
            return; // importi solo bloccati o sbloccati: non sono incassi
        if (op === "STORNO") {
            v.posRimborsi += c(i.lordo);
            if (i.accredito) {
                v.posCommissioni += c(Math.abs(i.accredito.disagio) + Math.abs(i.accredito.commissioneTx) + Math.abs(i.accredito.iva));
                v.posNetto -= c(Math.abs(i.accredito.netto));
            }
            if (i.fuoriSlope)
                v.posFuoriSlope -= c(i.lordo);
            else
                v.incassato -= c(i.lordo);
            return;
        }
        v.posTx++;
        v.posLordo += c(i.lordo);
        if (i.accredito) {
            v.posCommissioni += c(i.accredito.disagio + i.accredito.commissioneTx + i.accredito.iva);
            v.posNetto += c(i.accredito.netto);
        }
        if (i.fuoriSlope)
            v.posFuoriSlope += c(i.lordo);
        else
            v.incassato += c(i.lordo);
    }
    else if (i.fonte === "BANCA") {
        if (i.fuoriSlope)
            return; // accrediti cumulativi (Hobex, OTA, PayPal): non sono pagamenti di ospiti
        v.bonifici += c(i.lordo);
        v.bonificiTx++;
        v.incassato += c(i.lordo);
    }
    else {
        v.hogast += c(i.lordo);
        v.incassato += c(i.lordo);
    }
}
function aggiungiSlope(v, p, imp) {
    const n = c(p.importo - p.rimborsato);
    if (imp.metodiCarta.includes(p.metodo))
        v.slopeCarta += n;
    else if (imp.metodiBonifico.includes(p.metodo))
        v.slopeBonifico += n;
    else
        v.slopeAltro += n;
}
function chiudi(v) {
    v.differenza = v.incassato - (v.slopeCarta + v.slopeBonifico);
    for (const k of Object.keys(v))
        if (k !== "posTx" && k !== "bonificiTx" && k !== "anomalie")
            v[k] /= 100;
    return v;
}
export function calcolaResoconto(incassiGrezzi, pagamenti, imp, assegn, da, a, raggruppa, righeControllo = []) {
    const incassi = arricchisci(incassiGrezzi.filter((i) => i.giorno >= da && i.giorno <= a), imp, assegn);
    const pag = pagamenti.filter((p) => p.giorno >= da && p.giorno <= a && p.incassato !== false);
    const gruppi = new Map();
    const prendi = (k) => { let v = gruppi.get(k); if (!v) {
        v = vuote();
        gruppi.set(k, v);
    } return v; };
    const totale = vuote();
    const strutture = new Map();
    const prendiS = (k) => { let v = strutture.get(k); if (!v) {
        v = vuote();
        strutture.set(k, v);
    } return v; };
    for (const i of incassi) {
        aggiungiIncasso(prendi(chiaveGruppo(i.giorno, raggruppa)), i);
        aggiungiIncasso(totale, i);
        if (i.propertyId)
            aggiungiIncasso(prendiS(i.propertyId), i);
    }
    for (const p of pag) {
        aggiungiSlope(prendi(chiaveGruppo(p.giorno, raggruppa)), p, imp);
        aggiungiSlope(totale, p, imp);
        aggiungiSlope(prendiS(p.propertyId), p, imp);
    }
    for (const r of righeControllo) {
        if (!daSistemare(r.stato))
            continue;
        const g = dataRiga(r);
        if (g < da || g > a)
            continue;
        prendi(chiaveGruppo(g, raggruppa)).anomalie++;
        totale.anomalie++;
        const prop = r.slope[0]?.propertyId ?? r.incassi[0]?.propertyId;
        if (prop)
            prendiS(prop).anomalie++;
    }
    const righe = [...gruppi.entries()].sort((x, y) => x[0].localeCompare(y[0]))
        .map(([chiave, v]) => ({ chiave, etichetta: etichettaGruppo(chiave, raggruppa), ...chiudi(v) }));
    return {
        da, a, raggruppa, righe,
        totale: chiudi(totale),
        perStruttura: [...strutture.entries()].map(([propertyId, v]) => ({ propertyId, ...chiudi(v) })).sort((x, y) => x.propertyId.localeCompare(y.propertyId)),
    };
}
