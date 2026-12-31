// Prova del motore sui file Hobex di esempio + pagamenti Slope e banca simulati.
// Esecuzione: tsx test/prova.ts
import { readFileSync } from "node:fs";
import { decodifica, leggiCsv, leggiHobex, unisciHobex, proponiMappatura, leggiMovimenti, dataOraRoma, importo } from "../src/parse.js";
import { riconcilia, bonificiHobex, controlliHobex, quadratura } from "../src/match.js";
import { calcolaResoconto } from "../src/resoconto.js";
import { defalcatePerGiorno, leggiCaparre, statoCaparra, vecchia } from "../src/caparre.js";
import { aBase64, apriFileArchivio, costruisciIndice, creaFileArchivio, daBase64, fileNelPeriodo, impronteArchiviate, sha256, validaFileArchivio, type VoceArchivio } from "../src/archivio.js";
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
}

// caparre in diretta: defalcate per data del documento, aperte alla data, La Scatola che rifiuta alcune letture
{
  const err = () => Object.assign(new Error("Invalid input"), { code: "tool_error" });
  const S = "33333333-3333-4333-8333-333333333333", H = "22222222-2222-4222-8222-222222222222";
  const docs = [
    { fiscal_document_id: "d1", property_id: H, document_type: "INVOICE", number: "121H", issue_date: "2026-11-01", is_voided: false },
    { fiscal_document_id: "d2", property_id: S, document_type: "RECEIPT", number: "2249-0001", issue_date: "2026-11-04", is_voided: false },
    { fiscal_document_id: "d3", property_id: S, document_type: "RECEIPT", number: "X", issue_date: "2026-11-10", is_voided: true },
    { fiscal_document_id: "d4", property_id: S, document_type: "INVOICE", number: "130S", issue_date: "2026-12-05", is_voided: false },
    { fiscal_document_id: "d5", property_id: S, document_type: "INVOICE", number: "131S", issue_date: "2026-12-06", is_voided: false },
  ];
  const leg = (doc: string, pay: string, prop: string, date: string, amount: number, type = "EARNEST") => ({ fiscal_document_id: doc, payment_id: pay, property_id: prop, date, amount, refunded_amount: 0, type, method: "CREDIT_CARD", is_collected: true });
  const legami = [
    leg("d1", "p1", H, "2026-10-25T09:00:00+00:00", 711.8),
    leg("d2", "p2", S, "2026-09-11T09:00:00+00:00", 177.93), leg("d2", "p3", S, "2026-10-23T09:00:00+00:00", 439.47), leg("d2", "s2", S, "2026-11-04T09:00:00+00:00", 999, "BALANCE"),
    leg("d3", "p9", S, "2026-10-01T09:00:00+00:00", 50),
    leg("d4", "p4", S, "2026-11-15T09:00:00+00:00", 300), // pagata a novembre, scalata a dicembre → aperta al 30/11
    leg("d5", "p5", S, "2026-12-02T09:00:00+00:00", 80), // pagata a dicembre → fuori
  ];
  const aperteOggi = [
    { payment_id: "a1", property_id: S, date: "2026-11-28T09:00:00+00:00", amount: 400, refunded_amount: 0, type: "EARNEST", method: "BANK_TRANSFER", order_id: null, unresolved_reason: "no_fiscal_document" },
    { payment_id: "a2", property_id: S, date: "2025-01-10T09:00:00+00:00", amount: 120, refunded_amount: 0, type: "EARNEST", method: "CREDIT_CARD", order_id: null, unresolved_reason: "no_fiscal_document" },
    { payment_id: "a3", property_id: S, date: "2026-12-03T09:00:00+00:00", amount: 90, refunded_amount: 0, type: "EARNEST", method: "CREDIT_CARD", order_id: null, unresolved_reason: "no_fiscal_document" },
  ];
  let rifiuti = 0;
  const mcp = {
    async callTool(_s: string, _t: string, input: unknown) {
      const i = input as { view: string; filters: { field: string; op: string; value: unknown }[] };
      const f = (campo: string, op: string) => i.filters.find((x) => x.field === campo && x.op === op)?.value as string & string[];
      const ok = (data: unknown[]) => ({ payload: { data, page: { truncated: false } } });
      if (rifiuti++ % 4 === 0) throw err(); // La Scatola rifiuta una lettura ogni quattro
      if (i.view === "curated_fiscal_documents") return ok(docs.filter((d) => d.issue_date >= f("issue_date", "gte") && d.issue_date < f("issue_date", "lt")));
      if (i.view === "curated_fiscal_document_payments") { const ids = f("fiscal_document_id", "in"); const t = f("type", "in"); return ok(legami.filter((l) => ids.includes(l.fiscal_document_id) && (!t || t.includes(l.type)))); }
      if (i.view === "curated_payment_orders") {
        if (f("unresolved_reason", "eq") === "no_fiscal_document") return ok(aperteOggi.filter((r) => r.date < f("date", "lt")));
        if (f("payment_id", "in")) return ok(f("payment_id", "in").map((id) => ({ payment_id: id, order_id: id === "p1" ? "o1" : null })));
        return ok([]);
      }
      if (i.view === "curated_order_balances") return ok([{ order_id: "o1", order_number: 777 }]);
      return ok([]);
    },
  };
  const e = await leggiCaparre(mcp, "", "2026-11-01", "2026-11-30", () => {}, { attesa: 1, oggi: "2026-12-31" });
  const st = (id: string) => e.caparre.find((c) => c.paymentId === id);
  const g = defalcatePerGiorno(e.caparre);
  verifica(g.get("2026-11-01")?.get(H) === 711.8 && g.get("2026-11-04")?.get(S) === 617.4 && g.size === 2, "defalcate per giorno del documento, pagamenti di settembre/ottobre inclusi, saldi e documenti annullati esclusi");
  verifica(st("p1")?.numeroPrenotazione === 777, "fiscalizzata collegata alla prenotazione");
  verifica(st("a1")?.stato === "APERTA" && st("p4")?.stato === "APERTA" && st("p4")?.fiscalizzataDopo === "2026-12-05", "aperte al 30/11: senza documento + scalate a dicembre");
  verifica(!st("p5") && !st("a3"), "caparre pagate dopo la data esclusa");
  verifica(st("a2")?.stato === "APERTA" && vecchia(st("a2")!, "2026-11-30") && !vecchia(st("a1")!, "2026-11-30"), "aperta da più di un anno segnalata a parte");
  verifica(!(e.problemi ?? []).length, "rifiuti occasionali ripetuti senza perdere dati");
}

// archivio storico: originale e righe tornano identici, l'indice non contiene dati in chiaro
{
  const buf = readFileSync("esempi/turnover.csv");
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer;
  const e = leggiHobex(leggiCsv(decodifica(ab)), "turnover.csv")!;
  const grande = new Uint8Array(3_000_000).map((_, i) => (i * 7) % 256);
  verifica(daBase64(aBase64(grande)).every((b, i) => b === grande[i]), "base64 a blocchi di un file da 3 MB");
  const sha = await sha256(ab);
  const voci: VoceArchivio[] = [
    { nome: "turnover.csv", fonte: "HOBEX", tipo: "Transazioni", sha256: sha, caricato_il: "2026-12-31T10:00:00Z", da: "2024-01-26", a: "2024-01-29", righe: e.incassi.length, originale: aBase64(ab), incassi: e.incassi, riepiloghi: e.riepiloghi },
    { nome: "conto dicembre.xlsx", fonte: "BANCA", tipo: "Movimenti in entrata", sha256: await sha256(grande), caricato_il: "2026-12-31T10:00:00Z", da: "2026-12-01", a: "2026-12-31", righe: 1, originale: aBase64(grande), mappa: { rigaIntestazione: 0, data: 0, importo: 2, avere: -1, descrizione: [3] }, assegnazione: "conto1", incassi: [], riepiloghi: [] },
  ];
  const { nome, file } = await creaFileArchivio(voci, "password-di-prova", "pagina", new Date("2026-12-31T13:05:00Z"));
  verifica(/^archivio-2026-12-31_1405_[0-9a-f]{10}\.json$/.test(nome), `nome univoco con ora di Ortisei: ${nome}`);
  const testo = JSON.stringify(file);
  verifica(!testo.includes("turnover.csv") && !testo.includes("conto dicembre") && !testo.includes("Transazioni"), "in chiaro niente nomi di file né righe");
  const c = await apriFileArchivio(validaFileArchivio(JSON.parse(testo)), "password-di-prova");
  verifica(c.voci.length === 2 && await sha256(daBase64(c.voci[0].originale)) === sha && JSON.stringify(c.voci[0].incassi) === JSON.stringify(e.incassi) && c.voci[1].assegnazione === "conto1", "originale, righe e conto tornano identici");
  let rifiutata = false;
  try { await apriFileArchivio(file, "password-sbagliata"); } catch { rifiutata = true; }
  verifica(rifiutata, "password sbagliata rifiutata");
  const ind = costruisciIndice([{ file: nome, contenuto: file }, { file: "estratto.xlsx.json", contenuto: { altro: 1 } }]);
  verifica(ind.file.length === 1 && ind.non_validi[0] === "estratto.xlsx.json" && impronteArchiviate(ind).has(sha), "indice: file validi, non validi segnalati, impronte note");
  verifica(fileNelPeriodo(ind, { da: "2026-12-10", a: "2026-12-12" }).length === 1 && fileNelPeriodo(ind, { da: "2025-01-01", a: "2025-01-31" }).length === 0, "file d'archivio scelti per periodo");
}

console.log(errori ? `\n${errori} verifiche fallite` : "\nTutte le verifiche superate");
process.exit(errori ? 1 : 0);
