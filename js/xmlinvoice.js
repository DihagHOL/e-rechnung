/**
 * E-Rechnungs-XML → Datenobjekt
 * ==============================
 * Liest XRechnung / ZUGFeRD-XML in beiden Syntaxen:
 *   - UN/CEFACT CII  (rsm:CrossIndustryInvoice)  — auch von dieser App erzeugt
 *   - OASIS UBL      (ubl:Invoice)
 * Ergebnis nutzt dieselben Feldnamen wie der Rest der App
 * (verkaeufer, kaeufer, positionen, …).
 */

/**
 * Haupteinstieg: XML-String → Rechnungsdaten.
 * @throws {Error} wenn das XML kein bekanntes Rechnungsformat ist
 */
function parseInvoiceXML(xmlString) {
  const doc = new DOMParser().parseFromString(xmlString.replace(/^﻿/, ''), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Ungültiges XML, die Datei konnte nicht gelesen werden.');
  }
  const root = doc.documentElement;
  const rootName = root.localName || root.nodeName.replace(/^.*:/, '');

  if (rootName === 'CrossIndustryInvoice') return _parseCII(root);
  if (rootName === 'Invoice')              return _parseUBL(root);
  if (rootName === 'CreditNote')           return _parseUBL(root);
  throw new Error(`Kein bekanntes E-Rechnungsformat (Wurzelelement: ${rootName}). ` +
                  'Erwartet: CrossIndustryInvoice (CII) oder Invoice (UBL).');
}

/* ══════════════════════════════════════════════════════
   DOM-Helfer (namespace-agnostisch über localName)
══════════════════════════════════════════════════════ */

/** Kind-Elemente (nodeType 1) — funktioniert auch ohne .children-Support. */
function _children(el) {
  if (!el) return [];
  if (el.children) return Array.from(el.children);
  return Array.from(el.childNodes || []).filter(n => n.nodeType === 1);
}

/** Erstes Nachfahren-Element entlang eines localName-Pfads. */
function _q(el, ...path) {
  let cur = el;
  for (const name of path) {
    if (!cur) return null;
    cur = _children(cur).find(c => c.localName === name) || null;
  }
  return cur;
}

/** Textinhalt entlang eines Pfads ('' wenn nicht vorhanden). */
function _t(el, ...path) {
  const n = _q(el, ...path);
  return n ? n.textContent.trim() : '';
}

/** Alle Hinweise eines Elements als Zeilen (BT-22 der Rechnung, BT-127 der Position):
 *  CII IncludedNote/Content, UBL Note. Eine XML darf mehrere haben, bis 12/2026 kam nur der erste
 *  ins lesbare PDF. Das Peppol-Präfix „#AAI#“ vor dem Text fällt weg. */
function _hinweise(el, name, sub) {
  return _children(el).filter(c => c.localName === name)
    .flatMap(n => sub ? _children(n).filter(c => c.localName === sub) : [n])
    .map(n => n.textContent.trim().replace(/^#[A-Z]{3}#/, '').trim())
    .filter(Boolean).join('\n');
}

/** Alle direkten/tiefen Kind-Elemente mit localName (rekursiv). */
function _all(el, name) {
  const out = [];
  const walk = n => {
    for (const c of _children(n)) {
      if (c.localName === name) out.push(c);
      walk(c);
    }
  };
  if (el) walk(el);
  return out;
}

/** "20260518" oder "2026-05-18" → "2026-05-18" */
function _xmlDate(s) {
  if (!s) return '';
  const c = s.trim();
  const iso = /^\d{8}$/.test(c) ? `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6, 8)}`
    : /^\d{4}-\d{2}-\d{2}/.test(c) ? c.slice(0, 10) : '';
  // Manche Rechnungsprogramme schreiben für „kein Datum“ 00010101. Ein Datum vor 1900 gilt als
  // fehlend, SharePoint nimmt es auch nicht an (ZAI, Drechsler, 21.12.2026: Ablage ohne Daten).
  return iso && iso.slice(0, 4) >= '1900' ? iso : '';
}

/**
 * UN/ECE-Einheitencode (Recommendation 20) → Einheit zum Anzeigen. Ein Code, den die Tabelle nicht
 * kennt, bleibt als Code stehen: Eine unverständliche Einheit fällt auf, eine falsche („Stk“ statt
 * KWH, 11/2026 bei SachsenEnergie) nicht. Ohne Code gilt Stück.
 */
function _unitFromCode(code) {
  const map = {
    C62: 'Stk', H87: 'Stk', PCE: 'Stk', EA: 'Stk', NAR: 'Stk', SET: 'Satz', PR: 'Paar', LS: 'Pausch.',
    HUR: 'h', MIN: 'min', DAY: 'Tag', WEE: 'Woche', MON: 'Monat', ANN: 'Jahr',
    KGM: 'kg', GRM: 'g', TNE: 't',
    MTR: 'm', CMT: 'cm', MMT: 'mm', KMT: 'km', MTK: 'm²', MTQ: 'm³', LTR: 'l',
    KWH: 'kWh', MWH: 'MWh', KWT: 'kW', K1: 'kW',
  };
  const c = String(code || '').trim();
  return c ? (map[c.toUpperCase()] || c) : 'Stk';
}

/* ══════════════════════════════════════════════════════
   CII  (rsm:CrossIndustryInvoice)
══════════════════════════════════════════════════════ */
function _parseCII(root) {
  const r = { syntax: 'CII', positionen: [] };

  const exDoc = _q(root, 'ExchangedDocument');
  r.rechnungsnummer = _t(exDoc, 'ID');
  r.rechnungsart    = _t(exDoc, 'TypeCode');   // BT-3 (380 Rechnung, 381 Gutschrift, 384 Korrektur, …)
  r.rechnungsdatum  = _xmlDate(_t(exDoc, 'IssueDateTime', 'DateTimeString'));
  r.notiz           = _hinweise(exDoc, 'IncludedNote', 'Content');   // BT-22, alle

  const trans     = _q(root, 'SupplyChainTradeTransaction');
  const agreement = _q(trans, 'ApplicableHeaderTradeAgreement');
  const delivery  = _q(trans, 'ApplicableHeaderTradeDelivery');
  const settle    = _q(trans, 'ApplicableHeaderTradeSettlement');

  // Verkäufer
  const seller = _q(agreement, 'SellerTradeParty');
  if (seller) {
    r.verkaeufer       = _t(seller, 'Name');
    r.lieferantennummer = _t(seller, 'ID');           // BT-29: Kennung des Verkäufers beim Käufer
    r.rechtsangaben    = _t(seller, 'Description');   // BT-33
    r.registernr       = _t(seller, 'SpecifiedLegalOrganization', 'ID');   // BT-30
    r.verkaeufkontakt  = _t(seller, 'DefinedTradeContact', 'PersonName');
    r.verkaeuftel      = _t(seller, 'DefinedTradeContact', 'TelephoneUniversalCommunication', 'CompleteNumber');
    r.verkaeuferemail  = _t(seller, 'DefinedTradeContact', 'EmailURIUniversalCommunication', 'URIID')
                       || _t(seller, 'URIUniversalCommunication', 'URIID');
    r.verkaeufstrasse  = _t(seller, 'PostalTradeAddress', 'LineOne');
    r.verkaeufplz      = _t(seller, 'PostalTradeAddress', 'PostcodeCode');
    r.verkaeufstadt    = _t(seller, 'PostalTradeAddress', 'CityName');
    r.verkaeufland     = _t(seller, 'PostalTradeAddress', 'CountryID') || 'DE';
    for (const reg of _all(seller, 'SpecifiedTaxRegistration')) {
      const id = _q(reg, 'ID');
      if (!id) continue;
      const scheme = id.getAttribute('schemeID');
      if (scheme === 'VA') r.verkaeufervat      = id.textContent.trim();
      if (scheme === 'FC') r.verkaeufersteuernr = id.textContent.trim();
    }
  }

  // Käufer
  const buyer = _q(agreement, 'BuyerTradeParty');
  if (buyer) {
    r.kaeufer        = _t(buyer, 'Name');
    r.kundennummer   = _t(buyer, 'ID');               // BT-46
    r.kaeuferstrasse = _t(buyer, 'PostalTradeAddress', 'LineOne');
    r.kaeuferzusatz  = _t(buyer, 'PostalTradeAddress', 'LineTwo');
    r.kaeuferplz     = _t(buyer, 'PostalTradeAddress', 'PostcodeCode');
    r.kaeuferstadt   = _t(buyer, 'PostalTradeAddress', 'CityName');
    r.kaeuferland    = _t(buyer, 'PostalTradeAddress', 'CountryID') || 'DE';
    const uri = _q(buyer, 'URIUniversalCommunication', 'URIID');
    if (uri) {
      if (uri.getAttribute('schemeID') === '0204') r.leitwegid  = uri.textContent.trim();
      else                                          r.kaeufermail = uri.textContent.trim();
    }
    // Käufer-USt-IdNr (BT-48)
    const bReg = _q(buyer, 'SpecifiedTaxRegistration', 'ID');
    if (bReg && bReg.getAttribute('schemeID') === 'VA') r.kaeufervat = bReg.textContent.trim();
  }
  if (!r.leitwegid) {
    const buyerRef = _t(agreement, 'BuyerReference');
    // BuyerReference = Käuferreferenz/Leitweg-ID, sofern sie nicht nur die Rechnungsnummer spiegelt
    if (buyerRef && buyerRef !== r.rechnungsnummer) r.leitwegid = buyerRef;
  }

  // Referenzen: BT-13 Bestellnummer, BT-12 Vertragsnummer, BT-11 Projektreferenz
  r.bestellnummer   = _t(agreement, 'BuyerOrderReferencedDocument', 'IssuerAssignedID');
  r.vertragsnummer  = _t(agreement, 'ContractReferencedDocument', 'IssuerAssignedID');
  r.projektreferenz = _t(agreement, 'SpecifiedProcuringProject', 'ID');

  r.lieferdatum = _xmlDate(_t(delivery, 'ActualDeliverySupplyChainEvent', 'OccurrenceDateTime', 'DateTimeString'));

  // Lieferanschrift (BG-13 DELIVER TO)
  const shipTo = _q(delivery, 'ShipToTradeParty');
  if (shipTo) {
    r.lieferName    = _t(shipTo, 'Name');
    r.lieferStrasse = _t(shipTo, 'PostalTradeAddress', 'LineOne');
    r.lieferPlz     = _t(shipTo, 'PostalTradeAddress', 'PostcodeCode');
    r.lieferStadt   = _t(shipTo, 'PostalTradeAddress', 'CityName');
    r.lieferLand    = _t(shipTo, 'PostalTradeAddress', 'CountryID');
  }

  // Zahlung / Summen
  if (settle) {
    r.zahlungsreferenz  = _t(settle, 'PaymentReference');
    r.iban              = _t(settle, 'SpecifiedTradeSettlementPaymentMeans', 'PayeePartyCreditorFinancialAccount', 'IBANID');
    r.bic               = _t(settle, 'SpecifiedTradeSettlementPaymentMeans', 'PayeeSpecifiedCreditorFinancialInstitution', 'BICID');
    r.faelligkeitsdatum = _xmlDate(_t(settle, 'SpecifiedTradePaymentTerms', 'DueDateDateTime', 'DateTimeString'));
    r.kontoinhaber        = _t(settle, 'SpecifiedTradeSettlementPaymentMeans', 'PayeePartyCreditorFinancialAccount', 'AccountName');   // BT-85
    r.zahlungsart         = _t(settle, 'SpecifiedTradeSettlementPaymentMeans', 'TypeCode');                       // BT-81
    r.kundeIban           = _t(settle, 'SpecifiedTradeSettlementPaymentMeans', 'PayerPartyDebtorFinancialAccount', 'IBANID');   // BT-91
    r.mandatsreferenz     = _t(settle, 'SpecifiedTradePaymentTerms', 'DirectDebitMandateID');                   // BT-89
    r.glaeubigerId        = _t(settle, 'CreditorReferenceID');                                                   // BT-90
    r.zahlungsbedingungen = _t(settle, 'SpecifiedTradePaymentTerms', 'Description')    // BT-20
      .replace(/^#SKONTO#[^\n]*\n?/gm, '').trim();                                          // Skonto-Zeile nur für Maschinen
    r.waehrung            = _t(settle, 'InvoiceCurrencyCode') || 'EUR';                    // BT-5
    r.vorrechnungsnummer  = _t(settle, 'InvoiceReferencedDocument', 'IssuerAssignedID');   // BT-25
    r.vorrechnungsdatum   = _xmlDate(_t(settle, 'InvoiceReferencedDocument', 'FormattedIssueDateTime', 'DateTimeString'));   // BT-26
    r.abrZeitraumStart    = _xmlDate(_t(settle, 'BillingSpecifiedPeriod', 'StartDateTime', 'DateTimeString'));   // BT-73
    r.abrZeitraumEnde     = _xmlDate(_t(settle, 'BillingSpecifiedPeriod', 'EndDateTime', 'DateTimeString'));     // BT-74
    const sums = _q(settle, 'SpecifiedTradeSettlementHeaderMonetarySummation');
    // Netto ist die Steuerbasis (BT-109). Die Positionssumme (BT-106) enthält Fracht und andere
    // Zu- und Abschläge auf Belegebene nicht. Ohne Steuerbasis in der XML gilt die Positionssumme.
    r.positionenSumme = parseFloat(_t(sums, 'LineTotalAmount')) || 0;
    const steuerbasis = _t(sums, 'TaxBasisTotalAmount');
    r.netTotal   = steuerbasis ? parseFloat(steuerbasis) || 0 : r.positionenSumme;
    r.belegZuAbschlaege = _belegZuAbschlaege(_children(settle).map(c => {
      if (c.localName === 'SpecifiedTradeAllowanceCharge') {
        return _belegZuAbschlag(_t(c, 'ChargeIndicator', 'Indicator'), _t(c, 'ActualAmount'), _t(c, 'Reason'));
      }
      // Logistikzuschlag (ZUGFeRD EXTENDED)
      return c.localName === 'SpecifiedLogisticsServiceCharge' ? _belegZuAbschlag('true', _t(c, 'AppliedAmount'), _t(c, 'Description')) : null;
    }), _t(sums, 'ChargeTotalAmount'), _t(sums, 'AllowanceTotalAmount'));
    r.vatTotal   = parseFloat(_t(sums, 'TaxTotalAmount'))   || 0;
    r.grossTotal = parseFloat(_t(sums, 'GrandTotalAmount')) || 0;
    r.gezahlt         = parseFloat(_t(sums, 'TotalPrepaidAmount')) || 0;   // BT-113
    r.rundung         = parseFloat(_t(sums, 'RoundingAmount'))     || 0;   // BT-114
    r.faelligerBetrag = parseFloat(_t(sums, 'DuePayableAmount'))   || 0;   // BT-115

    // Steuerbefreiung (BT-118/BT-120): Kategorie + Grund aus dem VAT-Breakdown
    for (const tt of _children(settle).filter(c => c.localName === 'ApplicableTradeTax')) {
      const cat = _t(tt, 'CategoryCode');
      if (cat && cat !== 'S') {
        r.steuerkategorie = cat;
        r.befreiungsgrund = _t(tt, 'ExemptionReason');
        break;
      }
    }
  }

  // Positionen
  for (const li of _all(trans, 'IncludedSupplyChainTradeLineItem')) {
    const qtyEl = _q(li, 'SpecifiedLineTradeDelivery', 'BilledQuantity');
    const menge = qtyEl ? parseFloat(qtyEl.textContent) || 0 : 0;
    const basisEl = _q(li, 'SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'BasisQuantity');
    r.positionen.push({
      posnr:        _t(li, 'AssociatedDocumentLineDocument', 'LineID'),
      beschreibung: _t(li, 'SpecifiedTradeProduct', 'Name'),
      details:      _t(li, 'SpecifiedTradeProduct', 'Description'),                                // BT-154
      bestellposition: _t(li, 'SpecifiedLineTradeAgreement', 'BuyerOrderReferencedDocument', 'LineID'),   // BT-132
      menge,
      einheit:      _unitFromCode(qtyEl ? qtyEl.getAttribute('unitCode') : ''),
      einzelpreis:  parseFloat(_t(li, 'SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'ChargeAmount')) || 0,
      ..._preisbasis(basisEl),
      mwst:         parseFloat(_t(li, 'SpecifiedLineTradeSettlement', 'ApplicableTradeTax', 'RateApplicablePercent')) || 0,
      gesamt:       parseFloat(_t(li, 'SpecifiedLineTradeSettlement', 'SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount')) || 0,
      leistungVon:  _xmlDate(_t(li, 'SpecifiedLineTradeSettlement', 'BillingSpecifiedPeriod', 'StartDateTime', 'DateTimeString')),   // BT-134
      leistungBis:  _xmlDate(_t(li, 'SpecifiedLineTradeSettlement', 'BillingSpecifiedPeriod', 'EndDateTime', 'DateTimeString')),     // BT-135
    });
  }

  _extraCII(trans, agreement, delivery, settle, r);
  return r;
}

/* ══════════════════════════════════════════════════════
   UBL  (ubl:Invoice)
══════════════════════════════════════════════════════ */
function _parseUBL(root) {
  const r = { syntax: 'UBL', positionen: [] };

  r.rechnungsnummer   = _t(root, 'ID');
  r.rechnungsart      = _t(root, 'InvoiceTypeCode') || _t(root, 'CreditNoteTypeCode');   // BT-3
  r.rechnungsdatum    = _xmlDate(_t(root, 'IssueDate'));
  r.faelligkeitsdatum = _xmlDate(_t(root, 'DueDate'));
  r.notiz             = _hinweise(root, 'Note');   // BT-22, alle
  r.lieferdatum       = _xmlDate(_t(root, 'Delivery', 'ActualDeliveryDate'));

  // Lieferanschrift (BG-13): cac:Delivery > DeliveryLocation/Address + DeliveryParty
  const dloc = _q(root, 'Delivery', 'DeliveryLocation', 'Address');
  if (dloc) {
    r.lieferStrasse = _t(dloc, 'StreetName');
    r.lieferStadt   = _t(dloc, 'CityName');
    r.lieferPlz     = _t(dloc, 'PostalZone');
    r.lieferLand    = _t(dloc, 'Country', 'IdentificationCode');
  }
  r.lieferName = _t(root, 'Delivery', 'DeliveryParty', 'PartyName', 'Name');

  const buyerRef = _t(root, 'BuyerReference');

  // Referenzen (BT-13/12/11), Abrechnungszeitraum (BT-73/74), Zahlungsbedingungen (BT-20)
  r.bestellnummer       = _t(root, 'OrderReference', 'ID');
  r.waehrung            = _t(root, 'DocumentCurrencyCode') || 'EUR';                   // BT-5
  r.vorrechnungsnummer  = _t(root, 'BillingReference', 'InvoiceDocumentReference', 'ID');           // BT-25
  r.vorrechnungsdatum   = _xmlDate(_t(root, 'BillingReference', 'InvoiceDocumentReference', 'IssueDate'));   // BT-26
  r.lieferantennummer   = _t(root, 'AccountingSupplierParty', 'Party', 'PartyIdentification', 'ID');   // BT-29
  r.kundennummer        = _t(root, 'AccountingCustomerParty', 'Party', 'PartyIdentification', 'ID');   // BT-46
  r.vertragsnummer      = _t(root, 'ContractDocumentReference', 'ID');
  r.projektreferenz     = _t(root, 'ProjectReference', 'ID');
  r.abrZeitraumStart    = _xmlDate(_t(root, 'InvoicePeriod', 'StartDate'));
  r.abrZeitraumEnde     = _xmlDate(_t(root, 'InvoicePeriod', 'EndDate'));
  r.zahlungsbedingungen = _t(root, 'PaymentTerms', 'Note');

  // Verkäufer
  const sp = _q(root, 'AccountingSupplierParty', 'Party');
  if (sp) {
    r.verkaeufer      = _t(sp, 'PartyLegalEntity', 'RegistrationName') || _t(sp, 'PartyName', 'Name');
    r.registernr      = _t(sp, 'PartyLegalEntity', 'CompanyID');       // BT-30
    r.rechtsangaben   = _t(sp, 'PartyLegalEntity', 'CompanyLegalForm'); // BT-33
    r.verkaeufstrasse = _t(sp, 'PostalAddress', 'StreetName');
    r.verkaeufplz     = _t(sp, 'PostalAddress', 'PostalZone');
    r.verkaeufstadt   = _t(sp, 'PostalAddress', 'CityName');
    r.verkaeufland    = _t(sp, 'PostalAddress', 'Country', 'IdentificationCode') || 'DE';
    r.verkaeufervat   = _t(sp, 'PartyTaxScheme', 'CompanyID');
    r.verkaeufkontakt = _t(sp, 'Contact', 'Name');
    r.verkaeuftel     = _t(sp, 'Contact', 'Telephone');
    r.verkaeuferemail = _t(sp, 'Contact', 'ElectronicMail') || _t(sp, 'EndpointID');
  }

  // Käufer
  const cp = _q(root, 'AccountingCustomerParty', 'Party');
  if (cp) {
    r.kaeufer        = _t(cp, 'PartyLegalEntity', 'RegistrationName') || _t(cp, 'PartyName', 'Name');
    r.kaeuferstrasse = _t(cp, 'PostalAddress', 'StreetName');
    r.kaeuferplz     = _t(cp, 'PostalAddress', 'PostalZone');
    r.kaeuferstadt   = _t(cp, 'PostalAddress', 'CityName');
    r.kaeuferland    = _t(cp, 'PostalAddress', 'Country', 'IdentificationCode') || 'DE';
    r.kaeufermail    = _t(cp, 'EndpointID') || _t(cp, 'Contact', 'ElectronicMail');
    r.kaeufervat     = _t(cp, 'PartyTaxScheme', 'CompanyID');   // BT-48
  }
  if (buyerRef && buyerRef !== r.rechnungsnummer) r.leitwegid = buyerRef;

  // Zahlung
  const pm = _q(root, 'PaymentMeans');
  if (pm) {
    r.zahlungsreferenz = _t(pm, 'PaymentID');
    r.iban             = _t(pm, 'PayeeFinancialAccount', 'ID');
    r.bic              = _t(pm, 'PayeeFinancialAccount', 'FinancialInstitutionBranch', 'ID');
    r.kontoinhaber     = _t(pm, 'PayeeFinancialAccount', 'Name');   // BT-85
    r.zahlungsart      = _t(pm, 'PaymentMeansCode');                    // BT-81
    r.mandatsreferenz  = _t(pm, 'PaymentMandate', 'ID');                // BT-89
    r.kundeIban        = _t(pm, 'PaymentMandate', 'PayerFinancialAccount', 'ID');   // BT-91
  }
  // Gläubiger-ID (BT-90): Kennung mit schemeID SEPA beim Verkäufer oder Zahlungsempfänger
  const sepaId = _all(root, 'PartyIdentification').map(pi => _q(pi, 'ID'))
    .find(id => id && id.getAttribute('schemeID') === 'SEPA');
  if (sepaId) r.glaeubigerId = sepaId.textContent.trim();

  // Summen
  const lmt = _q(root, 'LegalMonetaryTotal');
  if (lmt) {
    r.positionenSumme = parseFloat(_t(lmt, 'LineExtensionAmount')) || 0;   // BT-106
    r.netTotal   = parseFloat(_t(lmt, 'TaxExclusiveAmount')) || r.positionenSumme;
    r.belegZuAbschlaege = _belegZuAbschlaege(_children(root).filter(c => c.localName === 'AllowanceCharge')
      .map(c => _belegZuAbschlag(_t(c, 'ChargeIndicator'), _t(c, 'Amount'), _t(c, 'AllowanceChargeReason'))),
      _t(lmt, 'ChargeTotalAmount'), _t(lmt, 'AllowanceTotalAmount'));
    r.grossTotal = parseFloat(_t(lmt, 'TaxInclusiveAmount')) || parseFloat(_t(lmt, 'PayableAmount')) || 0;
    r.vatTotal   = parseFloat(_t(root, 'TaxTotal', 'TaxAmount')) || (r.grossTotal - r.netTotal);
    r.gezahlt         = parseFloat(_t(lmt, 'PrepaidAmount'))         || 0;   // BT-113
    r.rundung         = parseFloat(_t(lmt, 'PayableRoundingAmount')) || 0;   // BT-114
    r.faelligerBetrag = parseFloat(_t(lmt, 'PayableAmount'))         || 0;   // BT-115
  }

  // Steuerbefreiung: Kategorie + Grund aus dem TaxSubtotal
  for (const ts of _all(root, 'TaxSubtotal')) {
    const cat = _t(ts, 'TaxCategory', 'ID');
    if (cat && cat !== 'S') {
      r.steuerkategorie = cat;
      r.befreiungsgrund = _t(ts, 'TaxCategory', 'TaxExemptionReason');
      break;
    }
  }

  // Positionen
  for (const li of _all(root, 'InvoiceLine')) {
    const qtyEl = _q(li, 'InvoicedQuantity');
    r.positionen.push({
      posnr:        _t(li, 'ID'),
      beschreibung: _t(li, 'Item', 'Name') || _t(li, 'Item', 'Description'),
      details:      _t(li, 'Item', 'Name') ? _t(li, 'Item', 'Description') : '',      // BT-154
      bestellposition: _t(li, 'OrderLineReference', 'LineID'),                        // BT-132
      menge:        qtyEl ? parseFloat(qtyEl.textContent) || 0 : 0,
      einheit:      _unitFromCode(qtyEl ? qtyEl.getAttribute('unitCode') : ''),
      einzelpreis:  parseFloat(_t(li, 'Price', 'PriceAmount')) || 0,
      ..._preisbasis(_q(li, 'Price', 'BaseQuantity')),
      mwst:         parseFloat(_t(li, 'Item', 'ClassifiedTaxCategory', 'Percent')) || 0,
      gesamt:       parseFloat(_t(li, 'LineExtensionAmount')) || 0,
      leistungVon:  _xmlDate(_t(li, 'InvoicePeriod', 'StartDate')),   // BT-134
      leistungBis:  _xmlDate(_t(li, 'InvoicePeriod', 'EndDate')),     // BT-135
    });
  }

  _extraUBL(root, r);
  return r;
}

/* ══════════════════════════════════════════════════════
   Weitere Angaben (Seite 2): Felder, die Seite 1 nicht zeigt
══════════════════════════════════════════════════════ */

/** CII: füllt r.weitere + je Position r.positionen[i].note / .posExtra */
function _extraCII(trans, agreement, delivery, settle, r) {
  const wz = r.waehrung && r.waehrung !== 'EUR' ? r.waehrung : '€';   // Währungszeichen der Rechnung
  const w = [];
  const push = (group, label, value) => { const v = (value || '').trim(); if (v) w.push({ group, label, value: v }); };

  // Referenzen
  push('Referenzen', 'Auftragsnr. Verkäufer', _t(agreement, 'SellerOrderReferencedDocument', 'IssuerAssignedID'));
  for (const d of _all(agreement, 'AdditionalReferencedDocument')) {
    if (_t(d, 'TypeCode') !== '916') continue;
    const name = _t(d, 'Name'), id = _t(d, 'IssuerAssignedID');
    push('Referenzen', 'Anlage (BG-24)', name && name !== id ? `${name} (${id})` : id);
  }
  // Lieferschein: Lieferschein-Referenz, sonst Versandavis (BT-16), das der Konverter schreibt
  const lieferschein = (_t(delivery, 'DeliveryNoteReferencedDocument', 'IssuerAssignedID') || '').trim();
  const versandavis = (_t(delivery, 'DespatchAdviceReferencedDocument', 'IssuerAssignedID') || '').trim();
  r.lieferscheinnummer = lieferschein || versandavis;
  if (lieferschein && versandavis && versandavis !== lieferschein) push('Referenzen', 'Versandavis (BT-16)', versandavis);

  // Verkäufer
  const seller = _q(agreement, 'SellerTradeParty');
  for (const reg of _all(seller, 'SpecifiedTaxRegistration')) {
    const id = _q(reg, 'ID');
    if (id && id.getAttribute('schemeID') === 'FC') push('Verkäufer', 'Steuernummer (BT-32)', id.textContent);
  }
  push('Verkäufer', 'Abteilung', _t(seller, 'DefinedTradeContact', 'DepartmentName'));
  push('Verkäufer', 'Handelsname', _t(seller, 'SpecifiedLegalOrganization', 'TradingBusinessName'));

  // Käufer
  const buyer = _q(agreement, 'BuyerTradeParty');

  // Zahlung: weitere Konten
  const pmeans = _children(settle).filter(c => c.localName === 'SpecifiedTradeSettlementPaymentMeans');
  pmeans.forEach((pm, i) => {
    if (i > 0) push('Zahlung', 'Weiteres Konto IBAN', _t(pm, 'PayeePartyCreditorFinancialAccount', 'IBANID'));
  });

  // Steuer: Stichtag + Aufschlüsselung je Satz
  for (const tt of _children(settle).filter(c => c.localName === 'ApplicableTradeTax')) {
    push('Steuer', 'Steuerstichtag (BT-7)', _xmlDate(_t(tt, 'TaxPointDate', 'DateString')));
    const rate = _t(tt, 'RateApplicablePercent'), basis = _t(tt, 'BasisAmount'), amt = _t(tt, 'CalculatedAmount'), cat = _t(tt, 'CategoryCode');
    if (basis || amt) push('Steueraufschlüsselung', `${cat} · ${rate} %`, `Basis ${basis} ${wz} · Steuer ${amt} ${wz}`);
  }

  r.weitere = w;

  // Je Position
  const lis = _all(trans, 'IncludedSupplyChainTradeLineItem');
  r.positionen.forEach((p, i) => {
    const li = lis[i];
    if (!li) return;
    p.note = _hinweise(_q(li, 'AssociatedDocumentLineDocument'), 'IncludedNote', 'Content');
    p.positionsnotiz = p.note;                                  // BT-127, steht im PDF unter der Position
    const ex = [];
    const prod = _q(li, 'SpecifiedTradeProduct');
    const addEx = (label, value) => { const v = (value || '').trim(); if (v) ex.push({ label, value: v }); };
    addEx('Artikelnr. Verkäufer (BT-155)', _t(prod, 'SellerAssignedID'));
    addEx('Artikelnr. Käufer (BT-156)', _t(prod, 'BuyerAssignedID'));
    addEx('Warennr./HS (BT-158)', _t(prod, 'DesignatedProductClassification', 'ClassCode'));
    addEx('Ursprungsland (BT-159)', _t(prod, 'OriginTradeCountry', 'ID'));
    for (const ch of _all(prod, 'ApplicableProductCharacteristic')) addEx(_t(ch, 'Description') || 'Merkmal', _t(ch, 'Value'));
    p.posExtra = ex;
    p.zuAbschlaege = _children(_q(li, 'SpecifiedLineTradeSettlement'))
      .filter(c => c.localName === 'SpecifiedTradeAllowanceCharge')
      .map(ac => _zuAbschlag(_t(ac, 'ChargeIndicator', 'Indicator'), _t(ac, 'ActualAmount'), _t(ac, 'Reason')));
  });
}

/** Zu- oder Abschlag auf Belegebene (BG-20, BG-21), Vorzeichen wie in der XML. */
function _belegZuAbschlag(indikator, betrag, grund) {
  return { zuschlag: /^(true|1)$/i.test(indikator), betrag: parseFloat(betrag) || 0, grund: (grund || '').trim() };
}

/** Einzelangaben ohne leere Einträge. Nennt die XML nur die Summen (BT-107/108), stehen diese. */
function _belegZuAbschlaege(einzeln, zuschlaege, abschlaege) {
  const liste = einzeln.filter(z => z && z.betrag);
  if (liste.length) return liste;
  return [_belegZuAbschlag('true', zuschlaege, ''), _belegZuAbschlag('false', abschlaege, '')].filter(z => z.betrag);
}

/** Preisbasismenge (BT-149, BT-150): Der Preis gilt zum Beispiel je 100 Stück. */
function _preisbasis(el) {
  const menge = el ? parseFloat(el.textContent) || 1 : 1;
  const code = el ? el.getAttribute('unitCode') : '';
  return { preisbasis: menge, preisbasisEinheit: code ? _unitFromCode(code) : '' };
}

/** Zu- oder Abschlag einer Position (BG-27, BG-28). Der Positionswert BT-131 enthält ihn schon. */
function _zuAbschlag(indikator, betrag, grund) {
  return { zuschlag: /^(true|1)$/i.test(indikator), betrag: Math.abs(parseFloat(betrag)) || 0, grund: grund || '' };
}

/** UBL: füllt r.weitere + je Position r.positionen[i].note / .posExtra */
function _extraUBL(root, r) {
  const wz = r.waehrung && r.waehrung !== 'EUR' ? r.waehrung : '€';   // Währungszeichen der Rechnung
  const w = [];
  const push = (group, label, value) => { const v = (value || '').trim(); if (v) w.push({ group, label, value: v }); };

  r.lieferscheinnummer = (_t(root, 'DespatchDocumentReference', 'ID') || '').trim();
  push('Referenzen', 'Empfangsbestätigung', _t(root, 'ReceiptDocumentReference', 'ID'));

  const sp = _q(root, 'AccountingSupplierParty', 'Party');
  for (const pts of _all(sp, 'PartyTaxScheme')) {
    if (_t(pts, 'TaxScheme', 'ID') === 'FC') push('Verkäufer', 'Steuernummer (BT-32)', _t(pts, 'CompanyID'));
  }
  push('Verkäufer', 'Registernr. (BT-30)', _t(sp, 'PartyLegalEntity', 'CompanyID'));

  const cp = _q(root, 'AccountingCustomerParty', 'Party');

  const pms = _children(root).filter(c => c.localName === 'PaymentMeans');
  pms.forEach((pm, i) => { if (i > 0) push('Zahlung', 'Weiteres Konto IBAN', _t(pm, 'PayeeFinancialAccount', 'ID')); });
  const pmc = _q(root, 'PaymentMeans', 'PaymentMeansCode');
  if (pmc && pmc.getAttribute('name')) push('Zahlung', 'Zahlungsart', pmc.getAttribute('name'));

  for (const ts of _all(root, 'TaxSubtotal')) {
    const rate = _t(ts, 'TaxCategory', 'Percent'), basis = _t(ts, 'TaxableAmount'), amt = _t(ts, 'TaxAmount'), cat = _t(ts, 'TaxCategory', 'ID');
    if (basis || amt) push('Steueraufschlüsselung', `${cat} · ${rate} %`, `Basis ${basis} ${wz} · Steuer ${amt} ${wz}`);
  }

  r.weitere = w;

  const lines = _all(root, 'InvoiceLine');
  r.positionen.forEach((p, i) => {
    const li = lines[i];
    if (!li) return;
    p.note = _hinweise(li, 'Note');
    p.positionsnotiz = p.note;
    const item = _q(li, 'Item');
    const ex = [];
    const addEx = (label, value) => { const v = (value || '').trim(); if (v) ex.push({ label, value: v }); };
    addEx('Artikelnr. Verkäufer (BT-155)', _t(item, 'SellersItemIdentification', 'ID'));
    addEx('Artikelnr. Käufer (BT-156)', _t(item, 'BuyersItemIdentification', 'ID'));
    addEx('Warennr./HS (BT-158)', _t(item, 'CommodityClassification', 'ItemClassificationCode'));
    addEx('Ursprungsland (BT-159)', _t(item, 'OriginCountry', 'IdentificationCode'));
    for (const ap of _all(item, 'AdditionalItemProperty')) addEx(_t(ap, 'Name') || 'Merkmal', _t(ap, 'Value'));
    p.posExtra = ex;
    // Nur direkt an der Zeile: AllowanceCharge unter Price ist der Preisnachlass (BT-147)
    p.zuAbschlaege = _children(li).filter(c => c.localName === 'AllowanceCharge')
      .map(ac => _zuAbschlag(_t(ac, 'ChargeIndicator'), _t(ac, 'Amount'), _t(ac, 'AllowanceChargeReason')));
  });
}
