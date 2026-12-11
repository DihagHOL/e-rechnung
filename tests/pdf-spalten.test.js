// node tests/pdf-spalten.test.js
// Positionstabelle im lesbaren PDF (js/xml2pdf.js): Die Zahlenspalten wachsen mit dem Betrag,
// damit „19 %“ und ein sechs- oder siebenstelliger Gesamtbetrag nicht ineinanderlaufen. Menge deutsch formatiert.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
require(path.join(__dirname, '../api/scripts/sync.js'));
const { convertXmlToPdf } = require('../api/src/converter');

let n = 0;
const ok = (b, m) => { assert.ok(b, m); n++; };
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

// 1) Spalten rechnen: ohne Bedarf die gewohnten Breiten, mit Bedarf wachsen die Zahlenspalten
const quelle = fs.readFileSync(path.join(__dirname, '../js/xml2pdf.js'), 'utf8');
// eslint-disable-next-line no-new-func
const { _pdfSpalten } = new Function('PDFLib', 'fontkit', 'EMBED_FONTS', `${quelle}\n;return { _pdfSpalten };`)({}, null, null);
const M = 50, R = 595.28 - 50;
const alt = _pdfSpalten(M, R);
gleich([alt.besch.x, alt.besch.w, alt.menge.x, alt.einheit.x, alt.preis.x, alt.mwst.x, alt.gesamt.x],
  [M + 36, 204, M + 244, M + 294, M + 338, M + 404, M + 444], 'ohne Bedarf wie bisher');
gleich(_pdfSpalten(M, R, { gesamt: 40, preis: 30, mwst: 15, menge: 20 }), alt, 'kleine Beträge: wie bisher');
const neu = _pdfSpalten(M, R, { gesamt: 80, preis: 70 });
const folge = ['besch', 'menge', 'einheit', 'preis', 'mwst', 'gesamt'];
ok(neu.gesamt.x + neu.gesamt.w <= R + 0.01 && neu.gesamt.w >= 86, 'Gesamt wächst, bleibt im Rand');
ok(folge.every((k, i) => !i || neu[folge[i - 1]].x + neu[folge[i - 1]].w <= neu[k].x), 'keine Spalte reicht in die nächste');
ok(neu.besch.w < alt.besch.w && neu.besch.w > 150, 'Beschreibung gibt den Platz ab');

// 2) Echtes PDF mit sechs- und siebenstelligen Beträgen (erfunden)
const zeile = (nr, name, menge, preis, summe) => `<ram:IncludedSupplyChainTradeLineItem>
  <ram:AssociatedDocumentLineDocument><ram:LineID>${nr}</ram:LineID></ram:AssociatedDocumentLineDocument>
  <ram:SpecifiedTradeProduct><ram:Name>${name}</ram:Name></ram:SpecifiedTradeProduct>
  <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${preis}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
  <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="MWH">${menge}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
  <ram:SpecifiedLineTradeSettlement>
    <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19.00</ram:RateApplicablePercent></ram:ApplicableTradeTax>
    <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${summe}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
  </ram:SpecifiedLineTradeSettlement>
</ram:IncludedSupplyChainTradeLineItem>`;
const cii = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
<rsm:ExchangedDocument><ram:ID>RE-9001</ram:ID><ram:TypeCode>380</ram:TypeCode></rsm:ExchangedDocument>
<rsm:SupplyChainTradeTransaction>
${zeile('1', 'Vergütung für Garantieleistung November 2026', '14250', '20.00', '285000.00')}
${zeile('2', 'Vergütung für Garantieleistung Jahr 2026', '61728.3945', '20.00', '1234567.89')}
<ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Muster Energie GmbH</ram:Name></ram:SellerTradeParty><ram:BuyerTradeParty><ram:Name>Kunde AG</ram:Name></ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement>
<ram:ApplicableHeaderTradeDelivery/>
<ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>1519567.89</ram:LineTotalAmount><ram:TaxBasisTotalAmount>1519567.89</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">288717.90</ram:TaxTotalAmount><ram:GrandTotalAmount>1808285.79</ram:GrandTotalAmount><ram:DuePayableAmount>1808285.79</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>
</ram:ApplicableHeaderTradeSettlement>
</rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

(async () => {
  const { pdf } = await convertXmlToPdf(cii);
  const pdfjs = await import(require('url').pathToFileURL(path.join(__dirname, '../api/node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0, disableFontFace: true, useSystemFonts: false }).promise;
  const items = (await (await doc.getPage(1)).getTextContent()).items
    .filter(i => i.str.trim()).map(i => ({ s: i.str.trim(), x: i.transform[4], y: Math.round(i.transform[5]), r: i.transform[4] + i.width }));
  for (const betrag of ['285.000,00 €', '1.234.567,89 €']) {
    const b = items.find(i => i.s === betrag);
    ok(!!b, betrag + ' steht im PDF');
    const zeileItems = items.filter(i => i.y === b.y && i !== b).sort((a, c) => a.x - c.x);
    const mwst = zeileItems.find(i => i.s === '19 %');
    ok(!!mwst && mwst.r + 3 <= b.x, betrag + ': „19 %“ endet vor dem Betrag (' + (mwst && mwst.r.toFixed(1)) + ' < ' + b.x.toFixed(1) + ')');
    ok(zeileItems.every((i, k) => !k || zeileItems[k - 1].r <= i.x + 0.5), betrag + ': nichts in der Zeile überlappt');
    ok(b.r <= 595.28 - 50 + 0.5, betrag + ': im Rand');
  }
  // Menge deutsch formatiert
  ok(items.some(i => /^14\.250( |$)/.test(i.s)) && items.some(i => /^61\.728,3945( |$)/.test(i.s)), 'Menge mit Tausenderpunkt und Komma');
  ok(!items.some(i => i.s.includes('61728.3945')), 'Menge nicht mehr mit Punkt als Komma');
  console.log(`pdf-spalten: ${n} Prüfungen grün`);
})().catch(e => { console.error(e); process.exit(1); });
