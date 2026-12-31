// Prova del motore sui file Hobex di esempio + pagamenti Slope e banca simulati.
// Esecuzione: tsx test/prova.ts
import { readFileSync } from "node:fs";
import { decodifica, leggiCsv, leggiHobex, unisciHobex, proponiMappatura, leggiMovimenti, dataOraRoma, importo } from "../src/parse.js";
import { riconcilia, bonificiHobex, controlliHobex, quadratura } from "../src/match.js";
import { calcolaResoconto } from "../src/resoconto.js";
import { caparreDaFeed, leggiCaparre, statoCaparra, totali } from "../src/caparre.js";
import { IMPOSTAZIONI_DEFAULT, migraImpostazioni, type Incasso, type PagamentoSlope, type RiepilogoHobex } from "../src/types.js";

let errori = 0;
const verifica = (cond: boolean, msg: string): void => { console.log(`${cond ? "✓" : "✗"} ${msg}`); if (!cond) errori++; };

const leggi = (f: string) => { const b = readFileSync(f); return leggiCsv(decodifica(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer)); };

// numeri e date
verifica(importo("1.240,50") === 1240.5 && importo("57,7") === 57.7 && importo("1,240.50") === 1240.5 && importo("1.240") === 1240 && importo("-30,00") === -30, "importi IT/DE/EN");
verifica(dataOraRoma("2026-12-09T16:15:23+00:00")?.giorno === "2026-12-09" && dataOraRoma("2026-12-09T23:30:00+00:00")?.giorno === "2026-12-10", "fuso orario Slope → Ortisei");

let incassi: Incasso[] = [];
const riepiloghi: RiepilogoHobex[] = [];
for (const f of ["esempi/turnover.csv", "esempi/settlement.csv", "esempi/sum.csv", "esempi/turnover.csv"]) {
  const e = leggiHobex(leggi(f), f);
  verifica(!!e, `riconosciuto ${f} come ${e?.tipo}`);
  if (!e) continue;
  incassi = unisciHobex(incassi, e.incassi);
  riepiloghi.push(...e.riepiloghi.filter((r) => !riepiloghi.some((x) => x.sepaRef === r.sepaRef && x.circuito === r.circuito)));
}
verifica(incassi.length === 8, `8 transazioni POS uniche (turnover caricato 2 volte): ${incassi.length}`);
verifica(riepiloghi.length === 3, "3 righe SUM");

// banca simulata: bonifico ospite, bonifico Hobex con riferimento SEPA, bonifico con spese
const csvBanca = [
  "Data contabile;Data valuta;Importo;Descrizione",
  "02.02.2024;02.02.2024;850,00;BONIFICO DA ROSSI MARIO CAPARRA",
  "30.01.2024;30.01.2024;195,71;HOBEX AG 12345678912345678912A",
  "03.02.2024;03.02.2024;485,00;SEPA Gutschrift WEBER LUKAS Anzahlung",
  "04.02.2024;04.02.2024;-120,00;Addebito fornitore",
  "05.02.2024;05.02.2024;300,00;Bonifico Verdi Giulia",
].join("\n");
const tabB = leggiCsv(csvBanca);
const map = proponiMappatura(tabB);
verifica(!!map && map.data === 0 && map.importo === 2, "mappatura colonne banca automatica");
const mov = leggiMovimenti(tabB, map!, "BANCA", "banca.csv");
verifica(mov.incassi.length === 4 && mov.uscite === 1, "solo entrate dalla banca");
incassi.push(...mov.incassi);

const P = "11111111-1111-4111-8111-111111111111";
const slope = (id: string, giorno: string, ore: string, importo: number, metodo: string, ospite?: string): PagamentoSlope => ({
  paymentId: id, propertyId: P, giorno, minuti: ore ? Number(ore.slice(0, 2)) * 60 + Number(ore.slice(3)) : null,
  importo, rimborsato: 0, tipo: "EARNEST", metodo, orderId: null, ospite,
});
const pagamenti: PagamentoSlope[] = [
  slope("s1", "2024-01-30", "08:12", 57.7, "CREDIT_CARD"),
  slope("s2", "2024-01-30", "11:40", 99.6, "CREDIT_CARD"), // = 49,8 + 49,8 (due scontrini)
  slope("s3", "2024-01-30", "13:30", 40.0, "CREDIT_CARD"), // POS 44,4 → importo diverso
  slope("s4", "2024-01-28", "07:56", 28.1, "CREDIT_CARD"),
  slope("s5", "2024-01-28", "08:00", 59.2, "CREDIT_CARD"), // 29,6 + 29,6 (MC + Vpay)
  slope("s6", "2024-01-31", "", 850, "BANK_TRANSFER", "Mario Rossi"),
  slope("s7", "2024-02-01", "", 500, "BANK_TRANSFER", "Lukas Weber"), // arrivano 485
  slope("s8", "2024-01-31", "", 500, "BANK_TRANSFER", "Elena Conti"), // nessun bonifico
  slope("s9", "2024-01-30", "", 20, "CASH"),
];
const imp = migraImpostazioni({ tidStruttura: { "1234567": P } });
verifica(imp.terminali.length === 1 && imp.terminali[0].repartoId === "acadia", "migrazione vecchie impostazioni TID → anagrafica POS");
const ris = riconcilia(incassi, pagamenti, imp);
const stato = (id: string) => ris.righe.find((r) => r.slope.some((s) => s.paymentId === id))?.stato;
for (const r of ris.righe) console.log("  ", r.stato.padEnd(22), r.incassi.map((i) => `${i.fonte} ${i.giorno} ${i.lordo}`).join(" + ").padEnd(60), "|", r.slope.map((s) => `${s.paymentId} ${s.importo}`).join(" + "), "|", r.cosaFare);
verifica(stato("s1") === "OK", "POS 57,70 = Slope 57,70");
verifica(stato("s2") === "OK" && ris.righe.find((r) => r.slope[0]?.paymentId === "s2")!.incassi.length === 2, "due scontrini 49,80 = un pagamento 99,60");
verifica(stato("s3") === "IMPORTO_DIVERSO", "POS 44,40 vs Slope 40,00 → importo diverso");
verifica(stato("s5") === "OK", "MC 29,60 + Vpay 29,60 = 59,20");
verifica(stato("s6") === "OK", "bonifico Rossi 850 = Slope");
verifica(stato("s7") === "IMPORTO_DIVERSO", "bonifico Weber 485 vs 500 → importo diverso (spese)");
verifica(stato("s8") === "MANCA_INCASSO", "Conti 500 senza bonifico → manca incasso");
verifica(ris.righe.some((r) => r.stato === "MANCA_SU_SLOPE" && r.incassi[0]?.lordo === 300), "bonifico Verdi 300 → manca su Slope");
verifica(ris.righe.some((r) => r.stato === "ESCLUSO" && /HOBEX/.test(r.incassi[0].descrizione)), "accredito Hobex escluso dal confronto ospiti");
verifica(ris.righe.some((r) => r.stato === "MANCA_SU_SLOPE" && r.incassi[0]?.lordo === 110), "Visa 110 senza Slope → manca su Slope");
verifica(ris.nonControllati.some((s) => s.paymentId === "s9"), "contanti non controllati");

const bon = bonificiHobex(incassi, riepiloghi);
verifica(bon.length === 1 && bon[0].netto === 195.71 && bon[0].nettoSum === 195.71, `netto dettaglio = netto SUM (${bon[0]?.netto} / ${bon[0]?.nettoSum})`);
verifica(bon[0].lordo === 197.3 && bon[0].commissioni === 1.59, `lordo 197,30 commissioni 1,59 (${bon[0].lordo} / ${bon[0].commissioni})`);
verifica(!!bon[0].inBanca, "bonifico Hobex trovato in banca col riferimento SEPA");

// pagamento Slope "non incassato": mai abbinato
const conNonIncassato = [...pagamenti, { ...pagamenti[0], paymentId: "nc-1", importo: 110, giorno: "2024-01-28", minuti: 650, incassato: false }];
const risNC = riconcilia(incassi, conNonIncassato, imp);
verifica(!risNC.righe.some((r) => r.slope.some((s) => s.paymentId === "nc-1")) && risNC.nonControllati.some((s) => s.paymentId === "nc-1"), "pagamento Slope non incassato escluso dal confronto e messo tra i non controllati");
verifica(risNC.righe.some((r) => r.stato === "MANCA_SU_SLOPE" && r.incassi[0]?.lordo === 110), "Visa 110 resta «manca su Slope» anche se su Slope c'è un 110 non incassato");

// quadratura al centesimo
const q = quadratura(ris, pagamenti, imp);
const q30 = q.find((x) => x.giorno === "2024-01-30")!;
verifica(q30.posLordo === 201.7 && q30.slopeCarta === 197.3 && q30.differenza === 4.4, `quadratura 30/01: POS 201,70 − Slope 197,30 = 4,40 (${q30.posLordo} / ${q30.slopeCarta} / ${q30.differenza})`);

// commissioni da contratto: Mastercard Debit 0,25% + 0,10 → la seconda transazione (0,20 di disagio) è fuori contratto
const imp2 = structuredClone(imp);
imp2.commissioni.find((c) => c.id === "mcd")!.disagioPerc = 0.25;
imp2.commissioni.find((c) => c.id === "mcd")!.feeFissa = 0.1;
const an = controlliHobex(incassi, riepiloghi, bon, imp2);
verifica(an.length === 2 && an.every((a) => a.tipo === "COMMISSIONE") && an.some((a) => a.trovato === 0.2 && a.differenza === 0.03) && an.some((a) => a.trovato === 0.18 && a.differenza === 0.01), `commissione fuori contratto rilevata (${an.map((a) => `${a.tipo} ${a.atteso}→${a.trovato}`).join(", ")})`);

// POS di un ristorante: escluso dal confronto con Slope
const imp3 = structuredClone(imp);
imp3.terminali[0].repartoId = "blue";
const ris3 = riconcilia(incassi, pagamenti, imp3);
verifica(ris3.righe.filter((r) => r.stato === "ESCLUSO" && r.incassi[0]?.fonte === "HOBEX").length === 8, "POS del Blue Restaurant: tutte le transazioni escluse");

// resoconto mensile al centesimo
const rs = calcolaResoconto(incassi, pagamenti, imp, {}, "2024-01-01", "2024-01-31", "giorno", ris.righe);
verifica(rs.totale.posLordo === 399 && rs.totale.posTx === 8 && rs.totale.posCommissioni === 1.59 && rs.totale.posNetto === 195.71, `resoconto gennaio: POS 399,00 · 8 tx · commissioni 1,59 · netto 195,71 (${rs.totale.posLordo} / ${rs.totale.posTx} / ${rs.totale.posCommissioni} / ${rs.totale.posNetto})`);
verifica(rs.totale.slopeCarta === 284.6 && rs.totale.slopeBonifico === 1350 && rs.totale.slopeAltro === 20 && rs.righe.length === 3, `Slope carta 284,60, bonifici 1.350,00, contanti 20,00 in gennaio su 3 giorni (${rs.totale.slopeCarta} / ${rs.totale.slopeBonifico} / ${rs.righe.length})`);
const ra = calcolaResoconto(incassi, pagamenti, imp, {}, "2024-01-01", "2024-12-31", "mese", ris.righe);
verifica(ra.righe.length === 2 && ra.totale.bonifici === 1635 && ra.totale.incassato === 2034, `resoconto annuale per mese: bonifici ospiti 1.635,00 (payout Hobex escluso), incassato 2.034,00 (${ra.righe.map((r) => r.chiave).join(",")} / ${ra.totale.bonifici} / ${ra.totale.incassato})`);

// tipi di operazione Hobex: Authorization, Reversal, Pre-Auth, Capture, Pre-Auth Reversal
const csvOp = [
  "ClearingDate;OrderType;TID;SubFunction;TransactionType;TransactionDate;Receipt;Currency;Amount;Reference;TruncatedPan",
  "10.03.2024 00:00;CARDS;1234567;Visa;Authorization;10.03.2024 09:00;1;EUR;80,00;r1;411111xxxxxx1111",
  "10.03.2024 00:00;CARDS;1234567;Visa;Reversal;10.03.2024 09:05;2;EUR;80,00;r2;411111xxxxxx1111",
  "10.03.2024 00:00;CARDS;1234567;Visa;Authorization;10.03.2024 10:00;3;EUR;100,00;r3;422222xxxxxx2222",
  "10.03.2024 00:00;CARDS;1234567;Visa;Reversal;10.03.2024 10:30;4;EUR;-30,00;r4;422222xxxxxx2222",
  "10.03.2024 00:00;CARDS;1234567;Mastercard;Pre-Auth;10.03.2024 11:00;5;EUR;500,00;r5;533333xxxxxx3333",
  "10.03.2024 00:00;CARDS;1234567;Mastercard;Capture;10.03.2024 12:00;6;EUR;420,00;r6;533333xxxxxx3333",
  "10.03.2024 00:00;CARDS;1234567;Mastercard;Pre-Auth;10.03.2024 13:00;7;EUR;300,00;r7;544444xxxxxx4444",
  "10.03.2024 00:00;CARDS;1234567;Mastercard;Pre-Auth Reversal;10.03.2024 14:00;8;EUR;300,00;r8;544444xxxxxx4444",
  "10.03.2024 00:00;CARDS;1234567;Mastercard;Pre-Auth;10.03.2024 15:00;9;EUR;250,00;r9;555555xxxxxx5555",
  "10.03.2024 00:00;CARDS;1234567;Visa;Authorization;10.03.2024 16:00;10;EUR;60,00;r10;466666xxxxxx6666",
  "10.03.2024 00:00;CARDS;1234567;Visa;Reversal;10.03.2024 16:10;11;EUR;60,00;r11;466666xxxxxx6666",
].join("\n");
const eo = leggiHobex(leggiCsv(csvOp), "operazioni.csv")!;
const ops = eo.incassi.map((i) => i.operazione).join(",");
verifica(ops === "VENDITA,STORNO,VENDITA,STORNO,PREAUT,CAPTURE,PREAUT,PREAUT_STORNO,PREAUT,VENDITA,STORNO", `tipi riconosciuti: ${ops}`);
verifica(eo.incassi.every((i) => i.lordo > 0) && eo.incassi[1].key !== eo.incassi[0].key, "importi in positivo e chiavi distinte per vendita e rimborso dello stesso importo");
const slOp: PagamentoSlope[] = [
  slope("o1", "2024-03-10", "10:05", 70, "CREDIT_CARD"),   // 100 − 30 rimborsati
  slope("o2", "2024-03-10", "12:05", 420, "CREDIT_CARD"),  // capture
  { ...slope("o3", "2024-03-10", "16:05", 60, "CREDIT_CARD"), rimborsato: 0 }, // rimborso non registrato su Slope
];
const ro = riconcilia(eo.incassi, slOp, imp);
for (const r of ro.righe) console.log("  ", r.stato.padEnd(24), r.incassi.map((i) => `${i.operazione} ${i.lordo}`).join(" + ").padEnd(50), "|", r.slope.map((s) => s.paymentId).join(","), "|", r.cosaFare);
const so = (id: string) => ro.righe.find((r) => r.slope.some((s) => s.paymentId === id))?.stato;
verifica(so("o1") === "OK", "vendita 100 − rimborso parziale 30 = Slope 70");
verifica(so("o2") === "OK" && ro.righe.find((r) => r.slope[0]?.paymentId === "o2")!.incassi.some((i) => i.operazione === "PREAUT"), "preautorizzazione 500 incassata 420 (Capture) = Slope 420");
verifica(so("o3") === "RIMBORSO_DA_REGISTRARE", "vendita 60 rimborsata al POS ma ancora incassata su Slope → rimborso da registrare");
verifica(ro.righe.some((r) => r.stato === "RIMBORSATO" && r.incassi.length === 2 && r.incassi[0].lordo === 80), "vendita 80 + rimborso 80 senza Slope → rimborsato, nessuna azione");
verifica(ro.righe.some((r) => r.stato === "PREAUT_CHIUSA" && r.incassi[0].lordo === 300), "preautorizzazione 300 restituita → nessuna azione");
verifica(ro.righe.some((r) => r.stato === "PREAUT_APERTA" && r.incassi[0].lordo === 250), "preautorizzazione 250 senza Capture → aperta");
verifica(!ro.righe.some((r) => r.stato === "MANCA_SU_SLOPE"), "nessuna operazione POS finisce per errore in «manca su Slope»");
const qo = quadratura(ro, slOp, imp).find((x) => x.giorno === "2024-03-10")!;
verifica(qo.posLordo === 490, `quadratura: incassi POS netti 70 + 420 + 0 + 0 = 490 (${qo.posLordo})`);

// caparre: stato alla data di riferimento (fine mese)
{
  const ric = { id: "d1", numero: "2105-0003", tipo: "RECEIPT", data: "2026-12-06", annullato: false };
  verifica(statoCaparra({ netto: 500 }, [], "2026-11-30").stato === "APERTA", "caparra senza documento → aperta");
  verifica(statoCaparra({ netto: 500 }, [ric], "2026-12-31").stato === "FISCALIZZATA", "documento emesso entro la data → fiscalizzata");
  const dopo = statoCaparra({ netto: 500 }, [ric], "2026-11-30");
  verifica(dopo.stato === "APERTA" && dopo.fiscalizzataDopo === "2026-12-06", "a fine novembre era aperta, fiscalizzata il 6 dicembre");
  verifica(statoCaparra({ netto: 500 }, [{ ...ric, annullato: true }], "2026-12-31").stato === "APERTA", "documento annullato non chiude la caparra");
  verifica(statoCaparra({ netto: 0 }, [], "2026-12-31").stato === "RIMBORSATA", "caparra rimborsata per intero → rimborsata");
  const base = { minuti: null, rimborsato: 0, metodo: "CREDIT_CARD", incassato: true };
  const feed: PagamentoSlope[] = [
    { ...base, paymentId: "c1", propertyId: "S", giorno: "2026-11-05", importo: 300, tipo: "EARNEST", orderId: null },
    { ...base, paymentId: "c2", propertyId: "S", giorno: "2026-11-20", importo: 200.1, tipo: "EARNEST", orderId: "o2", numeroPrenotazione: 42 },
    { ...base, paymentId: "c3", propertyId: "A", giorno: "2026-11-21", importo: 99, tipo: "EARNEST", orderId: null },
    { ...base, paymentId: "s1", propertyId: "S", giorno: "2026-11-22", importo: 800, tipo: "BALANCE", orderId: "o2" },
    { ...base, paymentId: "c4", propertyId: "S", giorno: "2026-12-01", importo: 50, tipo: "EARNEST", orderId: null },
  ];
  const e = caparreDaFeed(feed, "S", "2026-11-01", "2026-11-30", "oggi");
  verifica(e.caparre.length === 2 && e.caparre.every((c) => c.propertyId === "S" && c.tipo === "EARNEST"), "elenco: solo caparre della struttura e del periodo (saldi esclusi)");
  verifica(totali(e.caparre.filter((c) => c.stato === "APERTA")).netto === 300 && e.caparre.find((c) => c.paymentId === "c2")?.stato === "FISCALIZZATA", "dal file: senza ordine → aperta, con ordine → fiscalizzata");
}

// caparre in diretta con La Scatola che rifiuta alcune letture
{
  const err = () => Object.assign(new Error("Invalid input"), { code: "tool_error" });
  const pag = [
    { payment_id: "p1", property_id: "S", date: "2026-11-03T09:00:00+00:00", amount: 100, refunded_amount: 0, type: "EARNEST", method: "CREDIT_CARD", order_id: null },
    { payment_id: "p2", property_id: "S", date: "2026-11-10T09:00:00+00:00", amount: 200, refunded_amount: 0, type: "EARNEST", method: "CREDIT_CARD", order_id: null },
    { payment_id: "p3", property_id: "S", date: "2026-11-20T09:00:00+00:00", amount: 300, refunded_amount: 0, type: "EARNEST", method: "CREDIT_CARD", order_id: "o3" },
    { payment_id: "p4", property_id: "S", date: "2026-11-25T09:00:00+00:00", amount: 400, refunded_amount: 0, type: "EARNEST", method: "CREDIT_CARD", order_id: "o4" },
  ];
  let primaVolta = true;
  const mcp = {
    async callTool(_s: string, _t: string, input: unknown) {
      const i = input as { view: string; filters: { field: string; op: string; value: unknown }[] };
      const f = (campo: string, op: string) => i.filters.find((x) => x.field === campo && x.op === op)?.value as string & string[];
      if (i.view === "curated_payment_orders") {
        const da = f("date", "gte"), a = f("date", "lt");
        if (primaVolta) { primaVolta = false; throw err(); } // rifiuto occasionale
        if (da <= "2026-11-10" && a > "2026-11-10") throw err(); // giorno con una riga che La Scatola non legge
        return { payload: { data: pag.filter((r) => r.date.slice(0, 10) >= da && r.date.slice(0, 10) < a), page: { truncated: false } } };
      }
      if (i.view === "curated_fiscal_document_payments") {
        const ids = f("payment_id", "in");
        if (ids.includes("p3")) throw err();
        return { payload: { data: ids.includes("p4") ? [{ fiscal_document_id: "d4", payment_id: "p4" }] : [], page: { truncated: false } } };
      }
      if (i.view === "curated_fiscal_documents") return { payload: { data: [{ fiscal_document_id: "d4", document_type: "RECEIPT", number: "R-4", issue_date: "2026-11-28", is_voided: false }], page: { truncated: false } } };
      return { payload: { data: [], page: { truncated: false } } };
    },
  };
  const e = await leggiCaparre(mcp, "", "2026-11-01", "2026-11-30", () => {}, { attesa: 1 });
  const st = (id: string) => e.caparre.find((c) => c.paymentId === id)?.stato;
  verifica(st("p1") === "APERTA" && st("p4") === "FISCALIZZATA", "rifiuto occasionale ripetuto: lettura completata");
  verifica(!st("p2") && (e.problemi ?? []).some((x) => x.includes("10/11/2026")), "giorno illeggibile isolato e segnalato, il resto del mese letto");
  verifica(st("p3") === "DA_VERIFICARE", "documenti non letti → «da verificare», mai «aperta»");
}

console.log(errori ? `\n${errori} verifiche fallite` : "\nTutte le verifiche superate");
process.exit(errori ? 1 : 0);
