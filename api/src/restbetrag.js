'use strict';
/**
 * Restbeträge einer Rechnung mit bereits gezahlten Beträgen
 * =========================================================
 * Eine Schlussrechnung nach Abschlägen nennt in der XML das Gesamte (BT-109, BT-110, BT-112),
 * die bereits gezahlten Beträge (BT-113) und den fälligen Betrag (BT-115). Das Sichtbild zeigt
 * meist nur den Rest. In die Spalten Netto, MwSt und Brutto gehören die Restbeträge, damit
 * der Betrag zur Zahlung und zum Sichtbild passt (Denis, 10.12.2026): Brutto ist der fällige
 * Betrag, MwSt anteilig (gleicher Anteil wie Brutto), Netto der Rest. Ohne gezahlte Beträge
 * oder ohne fälligen Betrag bleibt es bei den Gesamtbeträgen (null).
 *
 * @param {object} d  parseInvoiceData: grossTotal, vatTotal, netTotal, gezahlt, faelligerBetrag
 * @returns {{netto:number, mwst:number, brutto:number}|null}
 */
function restbetraege(d) {
  d = d || {};
  const brutto = Number(d.grossTotal || 0);
  const gezahlt = Number(d.gezahlt || 0);
  const faellig = Number(d.faelligerBetrag || 0);
  if (!(gezahlt > 0) || !(faellig > 0) || !(brutto > 0) || faellig >= brutto - 0.005) return null;
  const runden = x => Math.round(x * 100) / 100;
  const mwst = runden(Number(d.vatTotal || 0) * faellig / brutto);
  return { netto: runden(faellig - mwst), mwst, brutto: runden(faellig) };
}

/** Kurzer Hinweis für das Monitoring, z. B. „Abschläge abgezogen: gesamt 271.320,00 €, …“. */
function hinweisRestbetrag(d, rest) {
  if (!rest) return '';
  const eur = v => Number(v).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  return `Abschläge abgezogen: gesamt ${eur(d.grossTotal)} brutto, bereits gezahlt ${eur(d.gezahlt)}, `
    + `fällig ${eur(rest.brutto)}. Netto, MwSt und Brutto sind die Restbeträge.`;
}

module.exports = { restbetraege, hinweisRestbetrag };
