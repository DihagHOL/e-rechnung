// node tests/belegzuschlag.test.js
// Fracht und Nachlässe auf Belegebene (BG-20, BG-21) und Preis je Basismenge (BT-149):
// Netto ist die Steuerbasis (BT-109), und das lesbare PDF zeigt, wie sie zustande kommt.
const assert = require('assert');
const path = require('path');
require(path.join(__dirname, '../api/scripts/sync.js'));
const { convertXmlToPdf, parseInvoiceData } = require('../api/src/converter');
const { pdfText } = require('../api/src/pdftext');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

const beleg = (zuschlag, betrag, grund) => `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>${zuschlag}</udt:Indicator></ram:ChargeIndicator>`
  + `<ram:ActualAmount>${betrag}</ram:ActualAmount>${grund ? `<ram:Reason>${grund}</ram:Reason>` : ''}`
  + '<ram:CategoryTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:CategoryTradeTax></ram:SpecifiedTradeAllowanceCharge>';

const zeile = (nr, name, menge, preis, summe, basis) => `<ram:IncludedSupplyChainTradeLineItem>
  <ram:AssociatedDocumentLineDocument><ram:LineID>${nr}</ram:LineID></ram:AssociatedDocumentLineDocument>
  <ram:SpecifiedTradeProduct><ram:Name>${name}</ram:Name><ram:Description>Blockschrift, 20 mm hoch</ram:Description></ram:SpecifiedTradeProduct>
  <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${preis}</ram:ChargeAmount>${basis ? `<ram:BasisQuantity unitCode="H87">${basis}</ram:BasisQuantity>` : ''}</ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
  <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="H87">${menge}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
  <ram:SpecifiedLineTradeSettlement>
    <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19.00</ram:RateApplicablePercent></ram:ApplicableTradeTax>
    <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${summe}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
  </ram:SpecifiedLineTradeSettlement>
</ram:IncludedSupplyChainTradeLineItem>`;

const cii = (zeilen, zuAb, summen) => `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
<rsm:ExchangedDocument><ram:ID>RE-8001</ram:ID><ram:TypeCode>380</ram:TypeCode></rsm:ExchangedDocument>
<rsm:SupplyChainTradeTransaction>
${zeilen}
<ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Muster Zeichen KG</ram:Name></ram:SellerTradeParty><ram:BuyerTradeParty><ram:Name>Kunde AG</ram:Name></ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement>
<ram:ApplicableHeaderTradeDelivery/>
<ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
${zuAb}
<ram:SpecifiedTradeSettlementHeaderMonetarySummation>${summen}</ram:SpecifiedTradeSettlementHeaderMonetarySummation>
</ram:ApplicableHeaderTradeSettlement>
</rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

const summen = (positionen, basis, steuer, brutto, mehr = '') => `<ram:LineTotalAmount>${positionen}</ram:LineTotalAmount>${mehr}`
  + `<ram:TaxBasisTotalAmount>${basis}</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">${steuer}</ram:TaxTotalAmount>`
  + `<ram:GrandTotalAmount>${brutto}</ram:GrandTotalAmount><ram:DuePayableAmount>${brutto}</ram:DuePayableAmount>`;

const positionen = zeile('100', 'Zeichen 120', '400', '22.98', '91.92', '100') + zeile('200', 'Zeichen 116', '200', '17.84', '35.68', '100');
const fracht = cii(positionen, beleg('true', '8.00', 'Shipping and handling'),
  summen('127.60', '135.60', '25.76', '161.36', '<ram:ChargeTotalAmount>8.00</ram:ChargeTotalAmount>'));

const ubl = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
<cbc:ID>RE-8002</cbc:ID><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
<cac:AccountingSupplierParty><cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>Muster Zeichen KG</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
<cac:AccountingCustomerParty><cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>Kunde AG</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>
<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Mengenrabatt</cbc:AllowanceChargeReason><cbc:Amount currencyID="EUR">10.00</cbc:Amount></cac:AllowanceCharge>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">90.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">107.10</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">107.10</cbc:PayableAmount></cac:LegalMonetaryTotal>
<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="H87">500</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount>
<cac:Item><cbc:Name>Stift</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent></cac:ClassifiedTaxCategory></cac:Item>
<cac:Price><cbc:PriceAmount currencyID="EUR">20</cbc:PriceAmount><cbc:BaseQuantity unitCode="H87">100</cbc:BaseQuantity></cac:Price>
</cac:InvoiceLine>
</Invoice>`;

const alsText = async xml => (await pdfText(Buffer.from((await convertXmlToPdf(xml)).pdf), { maxSeiten: 5 })).text.replace(/\s+/g, ' ');

(async () => {
  // Lesen CII: Netto ist die Steuerbasis, nicht die Positionssumme
  const d = parseInvoiceData(fracht);
  gleich([d.positionenSumme, d.netTotal, d.vatTotal, d.grossTotal], [127.6, 135.6, 25.76, 161.36], 'CII: Summen');
  gleich(d.belegZuAbschlaege, [{ zuschlag: true, betrag: 8, grund: 'Shipping and handling' }], 'CII: Fracht auf Belegebene');
  gleich(d.positionen.map(p => [p.einzelpreis, p.preisbasis, p.preisbasisEinheit]), [[22.98, 100, 'Stk'], [17.84, 100, 'Stk']], 'CII: Preisbasis');

  const text = await alsText(fracht);
  gleich(/Summe Positionen 127,60 € zzgl\. Shipping and handling 8,00 € Nettobetrag 135,60 €/.test(text), true, 'Summenblock mit Fracht: ' + text);
  gleich((text.match(/je 100 Stk/g) || []).length, 2, 'Preisbasis an beiden Zeilen');
  gleich(/Shipping and handling.*Shipping and handling/.test(text), false, 'die Fracht steht nur einmal');

  // Ohne Zu- und Abschläge und ohne Preisbasis bleibt alles wie bisher
  const ohne = cii(zeile('10', 'Kabel', '3', '10.00', '30.00', ''), '', summen('30.00', '30.00', '5.70', '35.70'));
  const o = parseInvoiceData(ohne);
  gleich([o.netTotal, o.belegZuAbschlaege, o.positionen[0].preisbasis], [30, [], 1], 'ohne Zu- und Abschläge');
  const ot = await alsText(ohne);
  gleich(/Summe Positionen|je \d+ Stk/.test(ot), false, 'keine zusätzlichen Zeilen');
  gleich(/Nettobetrag 30,00 €/.test(ot), true, 'Netto wie bisher');

  // Nur Summen, keine Einzelangaben (schlanke Profile): Zu- und Abschläge als Sammelzeile
  const nurSummen = parseInvoiceData(cii('', '', summen('100.00', '103.00', '19.57', '122.57',
    '<ram:ChargeTotalAmount>5.00</ram:ChargeTotalAmount><ram:AllowanceTotalAmount>2.00</ram:AllowanceTotalAmount>')));
  gleich(nurSummen.belegZuAbschlaege, [{ zuschlag: true, betrag: 5, grund: '' }, { zuschlag: false, betrag: 2, grund: '' }], 'nur Summen');

  // Ohne Steuerbasis in der XML gilt die Positionssumme, eine Steuerbasis 0 bleibt 0
  gleich(parseInvoiceData(cii('', '', '<ram:LineTotalAmount>50.00</ram:LineTotalAmount>')).netTotal, 50, 'ohne Steuerbasis');
  gleich(parseInvoiceData(cii('', beleg('false', '50.00', 'Gutschein'), summen('50.00', '0.00', '0.00', '0.00'))).netTotal, 0, 'Steuerbasis 0');

  // UBL
  const u = parseInvoiceData(ubl);
  gleich([u.positionenSumme, u.netTotal, u.belegZuAbschlaege, u.positionen[0].preisbasis],
    [100, 90, [{ zuschlag: false, betrag: 10, grund: 'Mengenrabatt' }], 100], 'UBL');
  const ut = await alsText(ubl);
  gleich(/Summe Positionen 100,00 € abzgl\. Mengenrabatt -10,00 € Nettobetrag 90,00 €/.test(ut), true, 'UBL: Summenblock: ' + ut);

  console.log(`belegzuschlag: ${n} Prüfungen grün`);
})().catch(e => { console.error(e); process.exit(1); });
