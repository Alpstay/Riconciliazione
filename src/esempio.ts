// Dati di prova: i file Hobex di esempio forniti da Hobex, più estratto conto e pagamenti Slope INVENTATI.
import type { PagamentoSlope } from "./types.js";

const A = "11111111-1111-4111-8111-111111111111";
const p = (paymentId: string, giorno: string, ore: string, importo: number, metodo: string, tipo: string, numeroPrenotazione?: number, ospite?: string): PagamentoSlope => ({
  paymentId, propertyId: A, giorno, minuti: ore ? Number(ore.slice(0, 2)) * 60 + Number(ore.slice(3)) : null,
  importo, rimborsato: 0, tipo, metodo, orderId: numeroPrenotazione ? `prova-${numeroPrenotazione}` : null, numeroPrenotazione, ospite,
});

export const ESEMPIO = {
  hobex: {
  "Beispiel_SFTP_Turnover.csv": "ClearingDate;OrderType;TID;SubFunction;TransactionDate;Receipt;Currency;Amount;Reference;TruncatedPan\n30.01.2024 00:00;CARDS;1234567;Mastercard-Debit;30.01.2024 08:10;123456;EUR;57,7;1,23E+11;123456xxxxxx1234\n30.01.2024 00:00;CARDS;1234567;Mastercard-Debit;30.01.2024 11:38;123456;EUR;49,8;1,23E+11;123456xxxxxx1234\n30.01.2024 00:00;CARDS;1234567;Mastercard-Debit;30.01.2024 11:39;123456;EUR;49,8;1,23E+11;123456xxxxxx1234\n30.01.2024 00:00;CARDS;1234567;Visa;30.01.2024 13:32;123456;EUR;44,4;1,23E+11;123456xxxxxx1234\n",
  "Beispiel_SFTP_Settlement_transferref.csv": "TID;PaymulDate;OrderType;ClearingDate;TransactionDate;SubFunction;Receipt;Amount;Currency;Disagio;TxFee;TAX;TransferAmount;Reference;SePARef\n1234567;30.01.2024 00:00;CARDS;28.01.2024 00:00;28.01.2024 07:56;Mastercard-Debit;123456;28,1;EUR;0,08;0,1;0,04;27,88;1,23E+11;12345678912345678912A\n1234567;30.01.2024 00:00;CARDS;28.01.2024 00:00;28.01.2024 07:58;Mastercard-Debit;123456;29,6;EUR;0,2;0;0,04;29,36;1,23E+11;12345678912345678912A\n1234567;30.01.2024 00:00;CARDS;28.01.2024 00:00;28.01.2024 10:58;Visa;123456;110;EUR;0,75;0;0,15;109,1;1,23E+11;12345678912345678912A\n1234567;30.01.2024 00:00;CARDS;28.01.2024 00:00;28.01.2024 07:57;Vpay;123456;29,6;EUR;0,09;0,1;0,04;29,37;1,23E+11;12345678912345678912A\n",
  "Beispiel_SFTP_Settlement_SUM.csv": "textbox1;Terminal_ID;?berweisungsdatum;textbox2;Brand;Anzahl_TX;Umsatz;Disagio;TX_Geb?hr;Steuer;?berweisungsbetrag;Zahlungsreferenz\n12345678;1234567;30.01.2024 00:00;28.01.2024 00:00;MC;2;57,7;0,28;0,1;0,08;57,24;12345678912345678912A\n12345678;1234567;30.01.2024 00:00;28.01.2024 00:00;VI;1;110;0,75;0;0,15;109,1;12345678912345678912A\n12345678;1234567;30.01.2024 00:00;28.01.2024 00:00;VP;1;29,6;0,09;0,1;0,04;29,37;12345678912345678912A\n"
} as Record<string, string>,
  banca: "Data contabile;Data valuta;Importo;Descrizione\n02.02.2024;02.02.2024;850,00;BONIFICO DA ROSSI MARIO CAPARRA\n30.01.2024;30.01.2024;195,71;HOBEX AG 12345678912345678912A\n03.02.2024;03.02.2024;485,00;SEPA Gutschrift WEBER LUKAS Anzahlung\n04.02.2024;04.02.2024;-120,00;Addebito fornitore\n05.02.2024;05.02.2024;300,00;Bonifico Verdi Giulia",
  slope: [
    p("prova-1", "2024-01-30", "08:12", 57.7, "CREDIT_CARD", "BALANCE", 451254, "Anna Bianchi"),
    p("prova-2", "2024-01-30", "11:40", 99.6, "CREDIT_CARD", "BALANCE", 451867, "Thomas Gruber"),
    p("prova-3", "2024-01-30", "13:30", 40, "CREDIT_CARD", "BALANCE", 452577, "Paul Huber"),
    p("prova-4", "2024-01-28", "07:56", 28.1, "CREDIT_CARD", "BALANCE", 453187, "Sara Neri"),
    p("prova-5", "2024-01-28", "08:00", 59.2, "CREDIT_CARD", "BALANCE", 453898, "Jonas Mayr"),
    p("prova-6", "2024-01-31", "", 850, "BANK_TRANSFER", "EARNEST", 454012, "Mario Rossi"),
    p("prova-7", "2024-02-01", "", 500, "BANK_TRANSFER", "EARNEST", 454120, "Lukas Weber"),
    p("prova-8", "2024-01-31", "", 500, "BANK_TRANSFER", "EARNEST", 453989, "Elena Conti"),
    p("prova-9", "2024-01-29", "16:20", 230, "CREDIT_CARD", "EARNEST", 454301, "Marco Galli"),
  ] as PagamentoSlope[],
};
