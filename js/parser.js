/**
 * PDF Invoice Parser
 * Extracts structured invoice data from German PDF invoices using PDF.js text content.
 * Strategy:
 *   - footerText      → seller (USt-IdNr, Steuer-Nr, IBAN, BIC, Adresse)
 *   - leftColumnText  → buyer (Adressfenster links oben)
 *   - rightText       → metadata (Rechnungsnummer, Datum, …)
 *   - _COMPANY_REGISTRY → bekannte Rechnungssteller (WGC, SHB) werden am PDF
 *                         erkannt und vollständig vorausgefüllt
 */

/* ══════════════════════════════════════════════════════
   Bekannte Rechnungssteller — Stammdaten-Registry
   Erkennung erfolgt automatisch anhand von PDF-Inhalt.
   Registry-Daten überschreiben extrahierte Seller-Felder
   (kanonische Quelle für Adresse, USt-IdNr., Kontakt).
══════════════════════════════════════════════════════ */

/**
 * Leerer Registry-Eintrag (Gerüst) für ein noch nicht gepflegtes Werk.
 * Inaktiv (_detect:null, _aktiv:false) → wird von _detectCompany übersprungen,
 * bis Stammdaten gepflegt und _detect/_aktiv gesetzt sind.
 */
function _werkGeruest(werk) {
  return {
    verkaeufer: '', verkaeufstrasse: '', verkaeufplz: '', verkaeufstadt: '',
    verkaeufland: 'DE', verkaeuftel: '', verkaeuferemail: '',
    verkaeufervat: '', verkaeufersteuernr: '', iban: '', bic: '',
    handelsregister: '', registernr: '', geschaeftsfuehrung: '',
    _werk: werk, _detect: null, _aktiv: false,
  };
}

const _COMPANY_REGISTRY = {

  WGC: {
    verkaeufer:         'Walzengießerei Coswig GmbH',
    verkaeufstrasse:    'Grenzstraße 1',
    verkaeufplz:        '01640',
    verkaeufstadt:      'Coswig',
    verkaeufland:       'DE',
    verkaeuftel:        '+49 3523 950',
    verkaeuferemail:    'sales@walze-coswig.de',
    verkaeufervat:      'DE140598967',
    verkaeufersteuernr: '209/197/00034',
    iban:               'DE33820700000130805501',
    bic:                'DEUTDE8EXXX',
    // Regulatorische Pflichtangaben (BT-30 / BT-33) — laut Briefkopf (Footer ist
    // eine Grafik, daher nicht per Text auslesbar → hier fest hinterlegt):
    handelsregister:    'Amtsgericht Dresden',
    registernr:         'HRB 312',
    geschaeftsfuehrung: 'Viktor Babushchak',
    // detect: E-Mail-Domain oder Firmenname im PDF
    _detect: /walze-coswig|walzengi.{0,6}erei\s+coswig|account\s+holder[:\s]+walzen/i,
  },

  SHB: {
    verkaeufer:         'SHB Stahl- und Hartgusswerk Bösdorf GmbH',
    verkaeufstrasse:    'Werkstraße 7',
    verkaeufplz:        '04249',
    verkaeufstadt:      'Leipzig',
    verkaeufland:       'DE',
    verkaeufkontakt:    'Vertrieb',   // ohne „Uns. Zeichen“ auf dem Beleg
    verkaeuftel:        '+49 341 42 79 0',
    verkaeuferemail:    'sales@shb-guss.de',
    verkaeufervat:      'DE812264517',
    verkaeufersteuernr: '232/118/07369',
    // Zahlungskonto laut Zahlungsaufforderung ("Wir erbitten die Zahlungen … IBAN: DE 77 … 01");
    // je Beleg gilt das Konto der Aufforderung (_shbZahlungskonto), Proforma und Anzahlung nennen DE07 … 00
    iban:               'DE77820700000338669501',
    bic:                'DEUTDE8EXXX',
    // Regulatorische Pflichtangaben (BT-30 / BT-33) — laut Rechnungsfuß
    handelsregister:    'Amtsgericht Leipzig',
    registernr:         'HRB 13893',
    geschaeftsfuehrung: 'Viktor Babushchak',
    // detect: E-Mail-Domain, Firmenname oder „Bösdorf" im PDF
    _detect: /shb-guss|bösdorf|b.sdorf|stahl-?\s*und\s*hartguss|shb\s+stahl/i,
  },

  // ── ZAI · Zaigler (DIHAG-Gruppe) ────────────────────────────────────────
  // Ausgangsrechnungen aus dem ERP (combit List & Label). Format-Parser unten:
  // _isZaiInvoice + extract*Zai. Aus dem PDF-TEXT lesbar sind nur Tel/E-Mail/
  // IBAN/BIC — die regulatorischen Stammdaten stehen im Briefkopf (Grafik) und
  // MÜSSEN hier gepflegt werden. TODO ausfüllen, dann ist ZAI vollständig:
  ZAI: {
    verkaeufer:         'Dihag Zaigler GmbH',
    verkaeufstrasse:    'Gummistr. 28',
    verkaeufplz:        '95326',
    verkaeufstadt:      'Kulmbach',
    verkaeufland:       'DE',
    verkaeuftel:        '',   // „Telefon:" des Ansprechpartners aus dem PDF, sonst Zentrale (extractMetadataZai)
    verkaeuferemail:    '',   // keine feste Sales-Adresse geliefert → Kontakt-Mail aus PDF-Text
    verkaeufervat:      'DE368990137',
    verkaeufersteuernr: '208/124/40021',
    // Master-Bankverbindung (Deutsche Bank) — nur FALLBACK. Entschieden: die
    // E-Rechnung SPIEGELT die auf der Rechnung gedruckte Bank (Factoring-Regel:
    // extrahierte Fuß-IBAN hat Vorrang), z. B. Sparkasse Donnersberg. Diese
    // Master-IBAN greift nur, wenn keine IBAN im PDF steht.
    iban:               'DE77820700000154699301',
    bic:                'DEUTDE8EXXX',
    handelsregister:    'Amtsgericht München',
    registernr:         'HRB 291945',
    geschaeftsfuehrung: 'Viktor Babushchak',
    // detect: E-Mail-Domain/AGB-URL „dihag-zaigler.com" oder Firmenname im PDF
    _detect: /dihag-zaigler|zaigler/i,
    // Rechnungsmail (Denis, 04.11.2026): aus dem Vertriebspostfach, Gruß vom Team statt vom
    // Ansprechpartner. Die Kontakt-Mail aus dem PDF steht weiter darunter.
    _versandPostfach: 'vertrieb@dihag-zaigler.com',
    _mailGruss: ['Ihr Team von der', 'DIHAG Zaigler GmbH', 'Tel.: +49 9221 944-0'],
    _aktiv: true,
  },

  // ── Gerüst der übrigen 7 Werke (Layouts unterschiedlich) ────────────────
  // Inaktiv bis Stammdaten + je ein Beispiel-PDF vorliegen. Dann: Felder in
  // _werkGeruest-Ausgabe ausfüllen bzw. Eintrag wie ZAI ausschreiben, _detect
  // setzen, _aktiv:true — UND je Werk einen Format-Parser (_is<Werk>Invoice +
  // extract*<Werk>) ergänzen und in extractInvoiceDataFromItems einhängen.
  // ── EIS · DIHAG Gienanth, Eisenberg (SAP-Formular, Parser extractEis) ──
  // E-Rechnung nur für Kunden mit Anschrift im Inland (_nurInland): EU-Ausland
  // und Drittland bleiben PDF, Drittland zudem unterschrieben (Präferenzangaben).
  EIS: {
    verkaeufer:         'DIHAG Gienanth GmbH',
    verkaeufstrasse:    'Ramsener Str. 1',
    verkaeufplz:        '67304',
    verkaeufstadt:      'Eisenberg (Pfalz)',
    verkaeufland:       'DE',
    verkaeuftel:        '',   // Durchwahl des Ansprechpartners aus Feld (13), sonst Zentrale aus dem Fuß
    verkaeuferemail:    '',
    verkaeufervat:      'DE368676368',
    verkaeufersteuernr: '',
    iban:               'DE46820700000154698501',
    bic:                'DEUTDE8EXXX',
    handelsregister:    'Amtsgericht Kaiserslautern',
    registernr:         'HRB 34046',
    geschaeftsfuehrung: 'Viktor Babushchak, Dr. Hans-Jürgen Brenninger',
    _detect: /dihag-gienanth\.com|HRB\s*34046/i,
    // Reiter „Manuelle Rechnung“: die bisherigen Word-Rechnungen tragen die Sparkasse Donnersberg
    _manuell: { iban: 'DE84540519900007044100', bic: 'MALADE51ROK' },
    _nurInland: true,
    _drittlandUnterschrift: true,   // Drittland nur mit unterschriebenem Original (Präferenzangaben)
    // Rechnungsmail (Vertriebsinnendienst, 02.12.2026): „Freundliche Grüße“, darunter Name und Adresse des
    // Absenders statt des Ansprechpartners aus der Rechnung (die Telefonnummer ist die Zentrale)
    _mailGrussformel: 'Freundliche Grüße',
    _mailAbsender: { telefon: '+49 6351 408-0' },
    _aktiv: true,
  },
  DSO: _werkGeruest('DSO'),
  // ── LEG · Lintorfer Eisengießerei (SAP Adobe-Formular wie EWA) ─────────
  LEG: {
    verkaeufer:         'Lintorfer Eisengießerei GmbH',
    verkaeufstrasse:    'Rehhecke 83-87',
    verkaeufplz:        '40885',
    verkaeufstadt:      'Ratingen',
    verkaeufland:       'DE',
    verkaeuftel:        '+49 2102 3806 0',
    verkaeuferemail:    'info@lintorfereg.de',
    verkaeufervat:      'DE811154479',
    verkaeufersteuernr: '147/5846/1173',
    iban:               'DE29820700000114511901',   // Fallback; die IBAN auf dem Beleg gilt
    bic:                'DEUTDE8EXXX',
    handelsregister:    'Amtsgericht Düsseldorf',
    registernr:         'HRB 42982',
    geschaeftsfuehrung: 'Dipl.-Ing. Gunnar Jentsch, Viktor Babushchak',
    _detect: /lintorfereg\.de|HRB\s*42982/i,
    _nurInland: true,
    _aktiv: true,
  },
  // ── EWA · Eisenwerk Arnstadt (SAP Adobe-Formular, Parser extractSapFormular) ──
  // Wie EIS: E-Rechnung ohne Rückfrage nur für Kunden im Inland (_nurInland)
  EWA: {
    verkaeufer:         'Eisenwerk Arnstadt GmbH',
    verkaeufstrasse:    'Bierweg 4',
    verkaeufplz:        '99310',
    verkaeufstadt:      'Arnstadt',
    verkaeufland:       'DE',
    verkaeuftel:        '',   // Durchwahl aus dem Kopf („Telefon"), sonst Zentrale aus dem Fuß
    verkaeuferemail:    'invoicing@ewa-guss.de',   // Vertrieb, bei Staatsbahnen hinterlegt (nicht info@)
    verkaeufervat:      'DE812737567',
    verkaeufersteuernr: '',
    iban:               'DE92820700000126644400',   // EUR-Konto; GBP-Rechnungen nennen ein eigenes, das aus dem PDF gilt
    bic:                'DEUTDE8EXXX',
    handelsregister:    'Amtsgericht Jena',
    registernr:         'HRB 110887',
    geschaeftsfuehrung: 'Viktor Babushchak',
    _detect: /ewa-guss\.de|HRB\s*110887/i,
    _nurInland: true,
    _versandPostfach: 'invoicing@ewa-guss.de',   // Outlook-Entwurf mit diesem Absender (Vertrieb hat Zugriff)
    _aktiv: true,
  },
  // ── HOL · DIHAG Holding (manuelle Rechnungen aus Vorlagen, js/vorlagen.js) ──
  // Stammdaten laut Rechnungsfuß. Sitz Düsseldorf (Handelsregister), nicht Coswig.
  HOL: {
    verkaeufer:         'DIHAG Holding GmbH',
    verkaeufstrasse:    'Arnheimer Straße 142',
    verkaeufplz:        '40489',
    verkaeufstadt:      'Düsseldorf',
    verkaeufland:       'DE',
    verkaeuftel:        '+49 3523 95 400',
    verkaeuferemail:    'info@dihag.com',
    verkaeufervat:      'DE281233945',
    verkaeufersteuernr: '',
    iban:               'DE93820700000620170100',   // Deutsche Bank
    bic:                'DEUTDE8EXXX',
    handelsregister:    'Amtsgericht Düsseldorf',
    registernr:         'HRB 111213',
    geschaeftsfuehrung: 'Dr. Alex Lissitsa, Viktor Babushchak',
    _detect: /HRB[-\s]*(?:Nr\.?\s*)?111213/i,
    _aktiv: true,
  },
  // ── MEG · Meuselwitz Guss (pdfFactory-Druck aus dem ERP) ─────────────
  // Briefkopf und Fuß sind Grafik und stehen nicht im Text. Bank, Register und
  // Kontakt hier aus dem Rechnungsfuß abgelesen (Belege 09/10 2026).
  MEG: {
    verkaeufer:         'Meuselwitz Guss Eisengießerei GmbH',
    verkaeufstrasse:    'Industriepark Nord',
    verkaeufplz:        '04610',
    verkaeufstadt:      'Meuselwitz',
    verkaeufland:       'DE',
    verkaeufkontakt:    'Vertrieb',   // ohne Bearbeiter auf dem Beleg
    verkaeuftel:        '+49 3448 82-0',
    verkaeuferemail:    'info@meuselwitz-guss.de',
    verkaeufervat:      'DE150528912',
    verkaeufersteuernr: '',
    iban:               'DE11860700000208986000',
    bic:                'DEUTDE8LXXX',
    handelsregister:    'Amtsgericht Jena',
    registernr:         'HRB 203104',
    geschaeftsfuehrung: 'Viktor Babushchak',
    _detect: /UST-ID\.Nr\.\s*DE\s?150\s?528\s?912|meuselwitz-guss\.de/i,
    _aktiv: true,
  },
  SCH: _werkGeruest('SCH'),

};

/** Gedruckte Rechnungsmail des Kunden („Rechnungsempfänger: …“, „Rechnungs-Mail: …“) */
const _KUNDENMAIL_RE = /Rechnungs-?(?:empf(?:ä|ae)nger(?:-?(?:E-?Mail|Mail))?|(?:E-?)?Mail(?:-?Adresse)?)\s*:\s*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i;

/**
 * Erkennt den Rechnungssteller anhand des PDF-Volltexts.
 * Gibt die Registry-Daten (ohne _detect) zurück oder null.
 *
 * Auf einer Rechnung zwischen eigenen Werken stehen zwei Werke im Text. Den Aussteller verrät zuerst
 * das Formular (layoutWerke, von extractInvoiceDataFromItems), dann der Rechnungsfuß. Die gedruckte
 * Rechnungsmail des Kunden zählt nie: Bei Zaigler steht „Rechnungsempfänger: …@dihag-gienanth.com“
 * unten, der eigene Briefkopf ist dagegen Grafik und fehlt im Text.
 */
function _detectCompany(fullText, footerText, layoutWerke) {
  const ohneKundenmail = t => String(t || '').replace(new RegExp(_KUNDENMAIL_RE.source, 'gi'), ' ');
  const text = ohneKundenmail(fullText);
  const fuss = ohneKundenmail(footerText);
  // Skelett-/inaktive Werke überspringen (kein _detect oder _aktiv:false)
  const imText = Object.entries(_COMPANY_REGISTRY)
    .filter(([, entry]) => entry._aktiv !== false && entry._detect && entry._detect.test(text));
  if (!imText.length) return null;
  const imLayout = imText.filter(([key]) => (layoutWerke || []).includes(key));
  const treffer = imLayout.length ? imLayout : imText;
  // Mehrere Werke im Text: Der Aussteller steht im Rechnungsfuß, der Kunde in der Anschrift oben.
  // Eine Rechnung von Gienanth an SHB nennt SHB im Anschriftfenster, der Fuß gehört Gienanth.
  const imFuss = treffer.filter(([, entry]) => entry._detect.test(fuss));
  const [key, entry] = (imFuss.length ? imFuss : treffer)[0];
  // Interne Felder (_detect, _aktiv, _werk, …) nicht ins Ergebnis
  const data = {};
  for (const [k, v] of Object.entries(entry)) if (!k.startsWith('_')) data[k] = v;
  // Registry-Schlüssel = Werk-Kürzel (WGC/SHB/ZAI…) → als Gesellschaft mitgeben,
  // damit der manuelle Konverter die Ausgangsrechnung ins richtige AR_<Werk> legt.
  data.gesellschaft = key;
  return data;
}

/**
 * Aktive Werk-Kürzel aus der Registry (WGC/SHB/ZAI…) — Skelette/inaktive Werke
 * (kein _detect oder _aktiv:false) ausgeschlossen. Einzige Quelle für das
 * Gesellschaft-Dropdown, damit neue Werke automatisch erscheinen, sobald ihr
 * Registry-Eintrag gepflegt und _aktiv ist.
 */
function activeWerke() {
  return Object.keys(_COMPANY_REGISTRY).filter(k => {
    const e = _COMPANY_REGISTRY[k];
    return e && e._aktiv !== false && e._detect;
  });
}

/**
 * Bequemer Einstieg: sammelt Text-Items aus dem PDF (PDF.js-Textebene)
 * und extrahiert daraus die Rechnungsdaten.
 */
async function extractInvoiceData(pdfDoc) {
  const items = await collectPdfItems(pdfDoc);
  return extractInvoiceDataFromItems(items);
}

/**
 * Extrahiert Rechnungsdaten aus einer Liste von Text-Items.
 * Items stammen entweder aus der PDF-Textebene (collectPdfItems)
 * oder aus der OCR-Texterkennung (ocr.js → ocrCollectItems).
 * Item-Form: { text, x, y, pw, ph, w, page }
 */
function extractInvoiceDataFromItems(allItems) {
  const { fullText, leftText, leftColumnText, rightText, footerText, buyerBlock } =
    _buildSections(allItems);

  let result;
  let eigenesLayout = false;   // Parser liest Lieferanschrift und Lieferschein selbst
  let layoutWerke = [];        // Werke, die dieses Formular ausstellen (für _detectCompany)

  // Englischsprachige WGC-Rechnung (Item/Product/pcs.-Format)
  if (_isEnglishIndustrialInvoice(fullText)) {
    layoutWerke = ['WGC'];
    result = {
      ...extractMetadataEnglish(fullText),
      ...extractSellerEnglish(footerText, fullText),
      ...extractBuyerEnglish(buyerBlock, leftColumnText, fullText),
      positionen: extractLineItemsEnglish(fullText),
    };
  // Deutschsprachige WGC-Rechnung (Pos/Artikel/Stück-Format)
  } else if (_isGermanWGCInvoice(fullText)) {
    layoutWerke = ['WGC'];
    result = {
      ...extractMetadataGermanWGC(fullText),
      ...extractSeller(footerText, fullText),
      ...extractBuyerWGCGerman(buyerBlock, leftColumnText, leftText, fullText),
      positionen: extractLineItemsGermanWGC(fullText),
    };
  // SHB-Rechnung (Bezeichnung/Preis/Nettowert-Format)
  } else if (_isGermanSHBInvoice(fullText)) {
    layoutWerke = ['SHB'];
    result = {
      ...extractMetadataGermanSHB(fullText),
      ...extractSeller(footerText, fullText),
      ...extractBuyerGermanSHB(buyerBlock, fullText),
      positionen: extractLineItemsGermanSHB(fullText),
      ..._shbZahlungskonto(fullText),
    };
  // MEG-Rechnung (Meuselwitz Guss, pdfFactory-Druck, Kopf und Fuß als Grafik)
  } else if (_isMegInvoice(fullText)) {
    layoutWerke = ['MEG'];
    result = extractMeg(fullText);
    eigenesLayout = true;
  // SAP Adobe-Formular (EWA, LEG; de/en/fr)
  } else if (_isSapFormular(fullText)) {
    layoutWerke = ['EWA', 'LEG'];
    result = { ...extractSeller(footerText, fullText), ...extractSapFormular(fullText, allItems) };
    eigenesLayout = true;
  // EIS-Rechnung (Gienanth, SAP-Formular mit Feldnummern (10) bis (34))
  } else if (_isEisInvoice(fullText)) {
    layoutWerke = ['EIS'];
    result = { ...extractSeller(footerText, fullText), ...extractEis(fullText, _eisBestellblock(allItems)) };
    eigenesLayout = true;
  // ZAI-Rechnung (Zaigler, combit-Layout: Beleg-Nr./Pos. Bezeichnung Menge …)
  } else if (_isZaiInvoice(fullText)) {
    layoutWerke = ['ZAI'];
    result = {
      ...extractMetadataZai(fullText),
      ...extractSeller(footerText, fullText),   // Tel/E-Mail/IBAN/BIC aus dem Text
      ...extractBuyerZai(buyerBlock, leftColumnText, fullText),
      positionen: extractLineItemsZai(fullText),
    };
  } else {
    result = {
      ...extractMetadata(rightText, fullText),
      ...extractSeller(footerText, fullText),
      ...extractBuyer(leftColumnText, leftText, fullText),
      positionen: extractLineItems(fullText),
    };
  }

  if (!eigenesLayout) {
    // Lieferanschrift (Shipping Address) — steht bei WGC/SHB am Rechnungsende
    Object.assign(result, _extractShipTo(fullText));

    // Lieferschein-/Versandavis-Nummer (BT-16), falls noch nicht gesetzt
    if (!result.lieferscheinnummer) Object.assign(result, _extractLieferschein(fullText));
  }

  // Rechnungsmail des Kunden (BT-49), wenn das ERP sie druckt
  // („Rechnungsempfänger: rechnung@kunde.de", ALF seit Oktober 2026; „Rechnungs-Mail :“, SHB)
  if (!result.kaeufermail) {
    const rm = fullText.match(_KUNDENMAIL_RE);
    // Eine Adresse mit der Domain des Rechnungsstellers ist dessen eigene Rechnungsadresse, nicht die des Kunden
    const domain = s => String(s || '').toLowerCase().split('@')[1] || '';
    if (rm && !(domain(result.verkaeuferemail) && domain(rm[1]) === domain(result.verkaeuferemail))) result.kaeufermail = rm[1];
  }

  // Leitweg-ID öffentlicher Auftraggeber (BT-10, BT-49 mit 0204), wenn das ERP sie druckt
  // („Leitweg-ID: 04011000-1234512345-06“, öffentliche Auftraggeber, 07.12.2026). Alle Werke.
  if (!result.leitwegid) {
    const lw = _leitwegAusText(fullText);
    if (lw) result.leitwegid = lw;
  }

  // Steuerkategorie für 0%-Positionen erkennen (UNTDID 5305: K/AE/G)
  Object.assign(result, _detectTaxCategory(fullText, result));

  // Proformarechnung: keine Rechnung im Sinne von § 14 UStG, die App warnt vor dem Export
  if (/^\s*(?:Pro-?\s?forma(?:-?\s?(?:Rechnung|Invoice|Faktura))?|Proformarechnung|Facture\s+pro-?\s?forma)\s*$/im.test(fullText)) result.proforma = true;

  // Bekannten Rechnungssteller erkennen → kanonische Stammdaten überschreiben.
  // IBAN/BIC sind hiervon AUSGENOMMEN: sie stammen aus dem Rechnungsfuß, weil
  // WGC je nach Factoring zwei verschiedene Bankkonten (IBANs) verwendet.
  const company = _detectCompany(fullText, footerText, layoutWerke);
  if (company) {
    const extractedIban = result.iban;
    const extractedBic  = result.bic;
    // Ansprechpartner aus dem Beleg (SHB „Uns. Zeichen“) geht vor Vertrieb/Zentrale der Registry
    const kontakt = result._kontaktAusBeleg || null;
    // Nur befüllte Registry-Felder überlagern — leere TODO-Platzhalter (z. B.
    // noch nicht gepflegte Werke) dürfen die aus dem Text gelesenen Werte
    // NICHT mit Leerstrings überschreiben.
    for (const [k, v] of Object.entries(company)) {
      if (v !== null && v !== undefined && v !== '') result[k] = v;
    }
    if (extractedIban) result.iban = extractedIban;
    if (extractedBic)  result.bic  = extractedBic;
    // Gleiche Bank wie das Stammdatenkonto (Bankleitzahl in der IBAN): dann gilt dessen BIC
    if (extractedIban && company.iban && company.bic && extractedIban.slice(4, 12) === company.iban.slice(4, 12)) result.bic = company.bic;
    if (kontakt) for (const [k, v] of Object.entries(kontakt)) if (v) result[k] = v;
  }
  delete result._kontaktAusBeleg;

  return result;
}

/* ══════════════════════════════════════════════════════
   Detektoren: WGC-Rechnungsformate
══════════════════════════════════════════════════════ */
function _isEnglishIndustrialInvoice(text) {
  return /Invoice\s*Nr[:\s]/i.test(text) &&
         /\bpcs\./i.test(text) &&
         /Item\s+Product\s+Quantity\s+Unit\s+price/i.test(text);
}

function _isGermanWGCInvoice(text) {
  return /Pos\s+Artikel\s+Menge\s+Einzelpreis/i.test(text) &&
         /walze-coswig|walzengi/i.test(text);
}

// SHB deutsch und englisch, auch steuerfrei (ohne „Nettowert“) und als Anzahlungsrechnung
function _isGermanSHBInvoice(text) {
  return /(?:Rechnungs-Nr\.?|Invoice[- ]?N(?:r|o)[.,]?)\s*[:;]/i.test(text) &&
         /^\s*(?:Nettowert|Rechnungsbetrag|Amount\s+total)\b/im.test(text) &&
         /(shb-guss|bösdorf|b.sdorf|Hartgusswerk)/i.test(text);
}

// ZAI/Zaigler (combit List & Label): verkäufer-verankert (dihag-zaigler-Domain
// in Kontakt-Mail/AGB-URL) + charakteristisches "Beleg-Nr."-Label.
function _isZaiInvoice(text) {
  return /dihag-zaigler/i.test(text) && /Beleg-?Nr\.?\s*:/i.test(text);
}

/* ══════════════════════════════════════════════════════
   DEUTSCHSPRACHIGE WGC-RECHNUNG
   (TKP, NEUMAN, FAIR, VOESTDON — Pos/Artikel/Stück)
══════════════════════════════════════════════════════ */

function extractMetadataGermanWGC(fullText) {
  const r = {};

  // Rechnungsnummer: "Rechnung Nr: 4260264" — auch Gutschrift/Rechnungskorrektur
  const invM = fullText.match(/(?:Rechnung(?:skorrektur)?|Gutschrift)\s+Nr[:\s]+(\d{4,12})/i);
  if (invM) r.rechnungsnummer = invM[1];

  // Datum-Zeile: "Lieferdatum Datum" + Datenzeile "08.05.26  12.05.26"
  const dtM = fullText.match(
    /Lieferdatum\s+Datum[\s\S]{0,200}?(\d{2}\.\d{2}\.\d{2})\s+(\d{2}\.\d{2}\.\d{2})/i
  );
  if (dtM) {
    r.lieferdatum    = _deDate(_fixYear(dtM[1]));
    r.rechnungsdatum = _deDate(_fixYear(dtM[2]));
  }

  // Fälligkeitsdatum: verbindlicher LETZTER Zahltermin.
  // Bei Skonto gibt es zwei "zum …"-Zeilen — der Netto-Termin ("rein netto")
  // ist maßgeblich, nicht der frühere (kürzere) Skonto-Termin.
  const dueNetto = fullText.match(/zum\s+(\d{2}\.\d{2}\.\d{4})\s+rein\s+netto/i);
  const dueAll   = [...fullText.matchAll(/zum\s+(\d{2}\.\d{2}\.\d{4})/gi)];
  if (dueNetto)          r.faelligkeitsdatum = _deDate(dueNetto[1]);
  else if (dueAll.length) r.faelligkeitsdatum = _deDate(dueAll[dueAll.length - 1][1]);

  // Ansprechpartner: Nachname unter der "Bearbeiter:"-Kopfzeile
  // "Bearbeiter: Telefon Fax Kunde …" → Datenzeile "Viehrig 95-211 95-205 …"
  const bearbM = fullText.match(/Bearbeiter\s*:[^\n]*\n\s*([A-ZÄÖÜ][A-Za-zäöüß\-]+)/);
  if (bearbM) r.verkaeufkontakt = bearbM[1];

  // Zahlungsbedingungen → Notiz: kompletter Block ("Zahlung"-Zeile + alle
  // folgenden Konditionszeilen: Tage / Skonto / zum … netto). Zeilenanker
  // gegen "Anzahlung"/"Sonderzahlung".
  const notiz = _extractZahlungsblock(fullText, /^[ \t]*Zahlung\b[ \t:]*/, /(\d+\s*Tage|Skonto|^zum\s+\d|rein\s+netto|%|EUR|netto)/i);
  if (notiz) r.notiz = notiz;

  return r;
}

/**
 * Kompletten Zahlungsbedingungs-Block als mehrzeilige Notiz extrahieren.
 * @param {string} fullText
 * @param {RegExp} labelRe  Anker der Startzeile (z. B. /^Zahlung/ oder /^Payment/)
 * @param {RegExp} condRe   Muster einer Konditions-Folgezeile
 * @returns {string} "Zahlung: …\n…" oder '' wenn kein Block gefunden
 */
function _extractZahlungsblock(fullText, labelRe, condRe) {
  const lines = fullText.split('\n');
  const zi = lines.findIndex(l => labelRe.test(l));
  if (zi < 0) return '';

  const first = lines[zi].replace(labelRe, '').trim();
  const block = [];
  // Layout-Quirk (z. B. MULTIGEAR): "N Tage netto" steht direkt ÜBER dem
  // "Zahlung"-Label — mitnehmen, wenn das Label selbst leer ist.
  if (!first && zi > 0 && /^\d+\s*(Tage|days)\b/i.test(lines[zi - 1].trim())) {
    block.push(lines[zi - 1].trim());
  }
  if (first) block.push(first);
  for (let k = zi + 1; k < Math.min(zi + 6, lines.length); k++) {
    const l = lines[k].trim();
    if (!l || !condRe.test(l)) break;   // Ende des Blocks
    block.push(l);
  }
  return block.length ? 'Zahlung: ' + block.join('\n') : '';
}

/**
 * Käufer für deutsche WGC-Rechnungen.
 * Primär: isoliertes Adressfenster (Seite 1 links oben) — verhindert
 * Fehltreffer aus Konditionen-/Bestellzeilen weiter unten.
 * Fallback: bisherige Extraktion aus der linken Spalte.
 */
function extractBuyerWGCGerman(buyerBlock, leftColumnText, leftText, fullText) {
  // Käufer-USt-IdNr: "Ihre USt-Id-Nr: DE815902511" (optional, BT-48)
  // oder Schweizer Format "Empfänger MwStNr.: CHE-101.390.201"
  const vatM = fullText.match(/Ihre\s+USt-?Id-?Nr\.?\s*:?[ \t]*([A-Z]{2}[\dA-Z ]{2,18})/i)
            || fullText.match(/(?:Empf.nger\s+)?MwSt-?Nr\.?\s*:?[ \t]*(CHE-?[\d.\s]{9,15})/i);
  const kaeufervat = vatM ? vatM[1].replace(/\s+/g, '') : '';

  const w = _parseBuyerWindow(buyerBlock);
  if (kaeufervat) w.kaeufervat = kaeufervat;
  if (w.kaeufer && w.kaeuferplz) return w;

  const r = extractBuyer(leftColumnText, leftText, fullText);

  // Fallback: PLZ-Muster "DE 59269 Stadt" oder "CZ 73961 TRINEC"
  if (!r.kaeuferplz && leftColumnText) {
    const plzM = leftColumnText.match(
      /\b([A-Z]{2})\s+(\d{4,5})\s+([A-ZÄÖÜ][A-ZÄÖÜa-zäöüß\s\-]+)/
    );
    if (plzM) {
      r.kaeuferland  = plzM[1];
      r.kaeuferplz   = plzM[2];
      r.kaeuferstadt = plzM[3].trim().split(/\s{2,}/)[0];
    }
  }

  // Fenster-Teilergebnisse haben Vorrang, wo vorhanden
  for (const [k, v] of Object.entries(w)) if (v) r[k] = v;
  return r;
}

/**
 * Positionen für deutsche WGC-Rechnungen.
 * Format: [Pos] Artikel Menge Stück Einzelpreis [%] Gesamtpreis
 * Beschreibung steht auf der Folgezeile.
 * MwSt wird aus der "MWSt." Summenzeile gelesen.
 */
function extractLineItemsGermanWGC(fullText) {
  const items = [];
  const lines = fullText.split('\n');

  // Dokument-MwSt aus Summenzeile "MWSt.  nettobetrag  19,00  steuer"
  const mwstDocM = fullText.match(/MWSt\.\s+[\d.,]+\s+(\d{1,2})(?:,\d+)?\s+[\d.,]+/i);
  const mwstDoc  = mwstDocM ? parseFloat(mwstDocM[1]) : 0;

  // Strukturzeilen, die definitiv keine Positionen oder Beschreibungen sind
  const skipRe = /^(?:Nettosumme|Zwischensumme|Endsumme|MWSt|Anzahlung|CDR|FDR|FAT|SAT|Rechnung\s+Nr|Seite\s*\d|Pos\s+Artikel|^EUR\b|Versandart|Lieferbedingung|Zahlung|Hinweis|Warenursprung|HS-Code|Hiermit|Ware\s+bleibt|Zeitpunkt|Bank|Konto|IBAN|BIC|Wir\s+bitten)/i;

  // WGC-spezifische technische Detailzeilen (Bestellreferenzen, Maßdaten, Werkstoff …)
  // BEWUSST ENG: echte Beschreibungen wie "Material documentation", "Shielding block"
  // oder "External verification" dürfen NICHT hier stehen!
  const techRe = /^(?:Ihre\s+Bestellung|Auftrags-Nr|Kundenzeichn|Modellnummer|Abmessung|Werkstoff|Masse\s*[\/|]|Ober|Produktions|Verbringung|Abgang|Lieferreferenz|z\.\s*Zt\.|KE\d|Pattern\s+\d)/i;

  // Positionszeile: [PosNr] ArtikelCode Menge Einheit [...]
  // PosNr optional & mehrstufig: "1", "10", "1.1", "1.2.1", "1,2", "1,2,3"
  //   (Komma wird später zu Punkt normalisiert)
  // \s* statt \s+: toleriert PDF.js-Glyphen ohne Zwischenraum (gap < 2 pt)
  // Einheiten: St(ück)/VE/Stk/ME/Pce/pcs
  const itemRe = /^(?:(\d+(?:[.,]\d+)*)\s+)?(\d{2,6})\s+(\d+)\s*(?:St|VE|Stk|ME|Pce|pcs)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || skipRe.test(line)) continue;

    const codeM = line.match(itemRe);
    if (!codeM) continue;

    const posnr = _normPosNr(codeM[1]);
    const code  = codeM[2];
    const menge = parseFloat(codeM[3]) || 1;

    // Beträge in der aktuellen Zeile — Minus-Zeichen miterfassen (Gutschriften)
    let amounts = (line.match(/-?[\d.]+,\d{2}/g) || []).map(_parseDE);

    // Fallback: Beträge auf der nächsten Zeile (manche PDFs brechen die Zeile um)
    if (amounts.length === 0) {
      for (let k = i + 1; k <= i + 2 && k < lines.length; k++) {
        const nl = lines[k].trim();
        if (nl && /^[-\d.,\s]+$/.test(nl)) {
          amounts = (nl.match(/-?[\d.]+,\d{2}/g) || []).map(_parseDE);
          break;
        }
      }
    }
    if (amounts.length === 0) continue;

    const total     = amounts[amounts.length - 1];
    let einzelpreis = menge > 0 ? total / menge : amounts[0];

    // %-Spalte (zwischen Einzelpreis und Gesamtpreis): [einzel, pct, gesamt]
    // Richtung mathematisch prüfen: Zuschlag (1+p/100) oder Rabatt (1−p/100).
    // App-Konvention: rabatt > 0 mindert → Zuschlag wird als negativer Rabatt gemappt.
    let rabatt = 0;
    if (amounts.length >= 3 && menge > 0) {
      const einzelRaw = amounts[0];
      const pct       = amounts[amounts.length - 2];
      if (pct > 0 && pct < 100) {
        const withZuschlag = menge * einzelRaw * (1 + pct / 100);
        const withRabatt   = menge * einzelRaw * (1 - pct / 100);
        if (Math.abs(withZuschlag - total) <= 0.02) {
          einzelpreis = einzelRaw;
          rabatt      = -pct;                 // Zuschlag (z. B. NEUMAN +5 %)
        } else if (Math.abs(withRabatt - total) <= 0.02) {
          einzelpreis = einzelRaw;
          rabatt      = pct;                  // echter Rabatt
        }
      }
    }

    // Beschreibung: erste sinnvolle Folgezeile (nicht techn. Detail, nicht Nummer, nicht zu kurz)
    let desc = code;
    for (let j = i + 1; j <= i + 6 && j < lines.length; j++) {
      const nl = lines[j].trim();
      if (!nl) continue;
      if (skipRe.test(nl) || techRe.test(nl)) continue;   // Strukturzeile / techn. Detail
      if (itemRe.test(nl)) break;                           // nächste Position beginnt
      if (/^[-\d.,\s]{2,}$/.test(nl)) continue;            // reine Zahlenzeile
      if (nl.length < 3) continue;                          // zu kurz
      desc = nl;
      break;
    }

    items.push({
      posnr,
      beschreibung: `${code} – ${desc}`,
      menge,
      einheit:      'Stk',
      einzelpreis,
      rabatt,
      mwst:         mwstDoc,
    });
  }

  // Endsumme-Prüfung: stimmt die Summe der Positionen mit der Nettosumme überein?
  return _validateAndFallback(items, _extractNetTotalGermanWGC(fullText), mwstDoc);
}

/* ══════════════════════════════════════════════════════
   SHB-RECHNUNG (Stahl- und Hartgusswerk Bösdorf GmbH), deutsch und englisch
   Format: Bezeichnung / Preis €/ME Gesamt / Nettowert oder (steuerfrei) Rechnungsbetrag
══════════════════════════════════════════════════════ */

function extractMetadataGermanSHB(fullText) {
  const r = {};

  // Rechnungsnummer: "Rechnungs-Nr. : 2600290", "Rechnungs-Nr.: V2600030", "Invoice No. : 2600626"
  const nrM = fullText.match(/(?:Rechnungs-Nr\.?|Invoice[- ]?N(?:r|o)[.,]?)\s*[:;]\s*([A-Z]{0,2}\d{4,12})\b/i);
  if (nrM) r.rechnungsnummer = nrM[1];

  // Rechnungsdatum: "Re.-Datum : 08.05.2026", "Invoice date: 18.03.2026"
  const datM = fullText.match(/(?:Re\.-Datum|Invoice\s*date)\s*[:;]?\s*(\d{2}\.\d{2}\.\d{4})/i);
  if (datM) r.rechnungsdatum = _deDate(datM[1]);

  // Leistungs-/Lieferdatum: "Leistungs-Dat. : 08.05.2026" (auch ohne Doppelpunkt), "Date of delivery"
  const leistM = fullText.match(/(?:Leistungs-Dat\.?|Date\s*of\s*delivery)\s*[:;]?\s*(\d{2}\.\d{2}\.\d{4})/i);
  if (leistM) r.lieferdatum = _deDate(leistM[1]);

  // Fälligkeit: "Zahlungseingang : Bis zum 07.07.2026 netto", "Receipt of payment : Up to 08.11.2026 net"
  const faellM = fullText.match(/(?:Zahlungseingang|Receipt\s*of\s*payment)\s*[:;]?\s*(?:Bis\s*zum|Up\s*to)\s*(\d{2}\.\d{2}\.\d{4})/i);
  if (faellM) r.faelligkeitsdatum = _deDate(faellM[1]);

  // Bestellung des Kunden (BT-13) und Kunden-Nr. (BT-46). „Order N°“ ist der eigene Auftrag.
  const bestM = fullText.match(/(?:Bestellung|Your\s*Order\s*No[.,]?|\bOrder)\s*[:;]\s*([^\n]+)/i);
  if (bestM) r.bestellnummer = bestM[1].trim().slice(0, 100);
  const kdM = fullText.match(/(?:Kunden-Nr\.?|Cust[.,]?\s*ID-No[.,]?)\s*[:;]\s*([A-Z0-9-]+)/i);
  if (kdM) r.kundennummer = kdM[1];

  // Ansprechpartner (BR-DE-5 bis 7): „Ihr Ansprechpartner“ (nur der Name, ohne Frau/Herr, Denis
  // 07.12.2026), sonst „Uns. Zeichen“, jeweils mit Telefon und E-Mail aus dem Kopf.
  // Ohne beides gelten Vertrieb, Zentrale und sales@ aus der Registry.
  const zeichenM = fullText.match(/Ihr\s*Ansprechpartner\s*:\s*([^\n]+)/i) || fullText.match(/Uns\.\s*Zeichen\s*:\s*([^\n]+)/i);
  const kontaktName = zeichenM ? zeichenM[1].trim().replace(/^(?:Frau|Herrn?|Fr\.|Hr\.)\s+/i, '').trim() : '';
  if (kontaktName) {
    const k = { verkaeufkontakt: kontaktName };
    const telM = fullText.match(/(?:^|\s)Telefon\s*:\s*(\+?\d[\d \/()-]{4,})/im);
    if (telM) k.verkaeuftel = telM[1].trim();
    const mailM = fullText.match(/(?:^|\s)E-Mail\s*:\s*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/im);
    if (mailM) k.verkaeuferemail = mailM[1];
    Object.assign(r, k);
    r._kontaktAusBeleg = k;   // geht vor Registry und Fußzeile (extractInvoiceDataFromItems)
  }

  // Anzahlungsrechnung (BT-3 = 386)
  if (/^\s*(?:Anzahlungsrechnung|Down\s*payment\s+invoice|Prepayment\s+invoice)\s*$/im.test(fullText)) r.rechnungsart = '386';

  // Steuerfrei (innergemeinschaftlich, § 4 Nr. 2 UStG …): Begründung aus dem Text (BT-120)
  if (!/MwSt\s*:\s*[1-9]/i.test(fullText)) {
    const frei = fullText.match(/^[^\n]*(?:steuerfrei|tax\s+free)[^\n]*$/im);
    if (frei) r.befreiungsgrund = frei[0].trim().slice(0, 200);
  }

  // Hinweise (BT-22): Zahlungsbedingung (BT-20 über „Zahlungsbedingung: …“), Preisstellung, Vorsteuer-Hinweis
  const hinweise = [];
  const zbM = fullText.match(/(?:Zahlungseingang|Zahlungsbedingung|Receipt\s+of\s+payment|Payment\s+Terms)\s*:?[ \t]*([^\n]+)(?:\n(Payable[^\n]+))?/i);
  const sauber = t => t.replace(/[\s|_—-]+$/, '').trim();
  if (zbM) hinweise.push('Zahlungsbedingung: ' + [zbM[1], zbM[2]].filter(Boolean).map(sauber).join(', '));
  const psM = fullText.match(/(Preisstellung|Delivery\s+Terms)\s*:?[ \t]*([^\n]+)/i);
  if (psM) hinweise.push(`${psM[1].replace(/\s+/g, ' ')}: ${sauber(psM[2])}`);
  const vstM = fullText.match(/^[^\n]*berechtigt\s+nicht\s+zum\s+Vorsteuerabzug[^\n]*$/im);
  if (vstM) hinweise.push(vstM[0].trim());
  if (hinweise.length) r.notiz = hinweise.join('\n');

  return r;
}

/** Kfz-Länderkennzeichen vor der PLZ („F-68025“, „CZ-186 00“) → ISO 3166-1 */
const _KFZ_ISO = {
  D: 'DE', A: 'AT', B: 'BE', BG: 'BG', CH: 'CH', CZ: 'CZ', DK: 'DK', E: 'ES', EST: 'EE', F: 'FR', FIN: 'FI',
  GB: 'GB', GR: 'GR', H: 'HU', HR: 'HR', I: 'IT', IRL: 'IE', L: 'LU', LT: 'LT', LV: 'LV', N: 'NO', NL: 'NL',
  P: 'PT', PL: 'PL', RO: 'RO', S: 'SE', SK: 'SK', SLO: 'SI', TR: 'TR', USA: 'US',
};

/**
 * Zeilen des SHB-Adressfensters. Erst aus buyerBlock; ist der leer (Kopf und Anschrift liegen
 * auf denselben Zeilen), aus dem Fließtext ab der Absenderzeile, rechte Kopfspalte abgeschnitten.
 */
function _shbAdressZeilen(buyerBlock, fullText) {
  const absender = /Hart[gq]usswerk|Werkstr[.,]\s*7|04249\s+Leipzig/i;   // auch OCR („Hartqusswerk“, „Werkstr, 7“)
  const ohneAbsender = l => !absender.test(l);
  const block = (buyerBlock || '').split('\n').map(l => l.trim()).filter(Boolean).filter(ohneAbsender);
  if (block.length >= 2) return block.slice(0, 8);

  const alle = fullText.split('\n').map(l => l.trim());
  const start = alle.findIndex(l => absender.test(l));
  if (start < 0) return block;
  const rechts = /\s*\b(?:Rechnungs-Nr|Re\.-Datum|Auftrags-Nr|Uns\.\s*Zeichen|Ihr\s+Zeichen|Telefon|E-Mail|Fax-Nr|Bestellung|Bestell-Datum|Kunden-Nr|Liefer\.-Nr|Leistungs-Dat|I\.\s*Ust|Ihre\s+USt|Invoice|Order|Your\s|Cust\.|Date\s+of)\b.*$/i;
  const out = [];
  for (let k = start + 1; k < alle.length && out.length < 8; k++) {
    if (/^(?:Bitte\s+geben|By\s+payment|Pos\.|Item\b)/i.test(alle[k])) break;
    const l = alle[k].replace(rechts, '').trim();
    if (l) out.push(l);
  }
  return out;
}

/**
 * Käufer aus dem SHB-Adressfenster (Seite 1, links oben).
 * Block-Aufbau: [Name (1-2 Zeilen)] [Abteilung, Postfach] [Straße] [Land-PLZ Ort]
 */
function extractBuyerGermanSHB(buyerBlock, fullText) {
  const r = {};

  // Käufer-USt-IdNr (BT-48): "Ihre USt-Id-Nr: DE…", "I. Ust-Id-Nr : FR …", "Your VAT-No. : CZ…"
  const vatM = fullText.match(/(?:Ihre\s+USt-?Id-?Nr\.?|I\.\s*Ust-?Id-?Nr\.?|Your\s*VAT(?:-?No[.,]?)?)\s*[:;]?[ \t]*([A-Z]{2}[\dA-Z ]{2,18})/i);
  if (vatM) r.kaeufervat = vatM[1].replace(/\s+/g, '');

  return Object.assign(_anschriftAusZeilen(_shbAdressZeilen(buyerBlock, fullText)), r);
}

/**
 * Zahlungskonto laut Zahlungsaufforderung („Wir erbitten die Zahlungen auf unser Konto …“), geht vor
 * dem Briefkopf-Fuß. Nur mit gültiger Prüfziffer (OCR). Bei der Bank aus den Stammdaten gilt deren BIC,
 * sonst der gedruckte, wenn er wie ein BIC aussieht („DEUTDE8SEXXX“ aus der OCR fällt so heraus).
 */
function _shbZahlungskonto(fullText) {
  const m = fullText.match(/(?:Wir\s+erbitten\s+die\s+Zahlung(?:en)?|Please\s+send\s+your\s+payment)[\s\S]{0,160}?IBAN\s*:?\s*([A-Z]{2}[\d ]{12,34}\d)([\s\S]{0,60})/i);
  if (!m) return {};
  const iban = m[1].replace(/\s/g, '');
  if (!_ibanPruefzifferOk(iban)) return {};
  const reg = _COMPANY_REGISTRY.SHB || {};
  const bicM = m[2].match(/BIC\s*:?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/);
  const bic = reg.iban && iban.slice(4, 12) === reg.iban.slice(4, 12) ? reg.bic : (bicM ? bicM[1] : '');
  return bic ? { iban, bic } : { iban };
}

/**
 * Leitweg-ID aus der Zeile „Leitweg-ID: …“ (auch „Leitweg ID“, „Leitweg-Nr.“).
 * Aufbau nach KoSIT: Grobadressierung (2 bis 12 Ziffern), Feinadressierung (optional,
 * bis 30 Buchstaben oder Ziffern), Prüfziffer (2 Ziffern), getrennt durch Bindestriche.
 * Übernommen wird sie nur mit gültiger Prüfziffer, damit ein Lesefehler keine falsche
 * Adresse ergibt. Rückgabe in der Form „04011000-1234512345-06“ oder ''.
 */
function _leitwegAusText(text) {
  const re = /Leitweg\W{0,2}(?:ID|Nr|Nummer)?\.?[^\S\n]*[:;]?[^\S\n]*([^\n]{4,80})/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const t = m[1].match(/[A-Za-z0-9]+/g) || [];
    if (!/^\d{2,12}$/.test(t[0] || '')) continue;
    const kandidaten = [[t[0], t[1], t[2]], [t[0], '', t[1]]];
    for (const [grob, fein, pz] of kandidaten) {
      if (!/^\d{2}$/.test(pz || '') || (fein && !/^[A-Za-z0-9]{1,30}$/.test(fein))) continue;
      if (_leitwegPruefziffer(grob + fein) === pz) return fein ? `${grob}-${fein}-${pz}` : `${grob}-${pz}`;
    }
  }
  return '';
}

/** Prüfziffer der Leitweg-ID (ISO 7064 Modulo 97-10, Buchstaben A=10 bis Z=35). */
function _leitwegPruefziffer(s) {
  let rest = 0;
  for (const c of String(s).toUpperCase() + '00') {
    const z = /[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c;
    for (const d of z) rest = (rest * 10 + Number(d)) % 97;
  }
  return String(98 - rest).padStart(2, '0');
}

/** IBAN-Prüfziffer (ISO 13616, Modulo 97). */
function _ibanPruefzifferOk(iban) {
  const s = String(iban || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  let rest = 0;
  for (const c of s.slice(4) + s.slice(0, 4)) {
    const z = /[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c;
    for (const d of z) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

/**
 * Positionen für SHB-Rechnungen (deutsch und englisch).
 *   0001 ...                                   (Bezeichnung auch in derselben Zeile)
 *   Bezeichnung | Name : <Text> <Menge> <Einheit>
 *   Preis [...] : <Einzel> €/<Einheit> <Gesamt> €     (Hauptposition, erste Preiszeile)
 *   Modelleinrichtung, 50 % Anzahlung … : …           (Hauptposition, Text an die Bezeichnung)
 *   MTZ | ETZ | … price escalation surcharge : …     (Zuschlag → eigene Position)
 *   Transport / Verpackg. (Rahmen): … €/Pos. … €     (weitere Preiszeile → eigene Position)
 * Einzelpreis der Hauptposition = Gesamt/Menge → Summe bleibt exakt.
 */
function extractLineItemsGermanSHB(fullText) {
  const items = [];
  // Manche PDFs (Word, fett durch Doppeldruck) enthalten jede Zeile zweimal hintereinander
  const lines = fullText.split('\n').map(l => l.trim()).filter((l, i, a) => l && l !== a[i - 1]);

  // Ohne MwSt-Zeile ist die Rechnung steuerfrei (innergemeinschaftlich, § 4 UStG)
  const mwstM   = fullText.match(/MwSt\.?\s*:?\s*(\d{1,2})(?:,\d+)?\s*%/i);
  const mwstDoc = mwstM ? parseFloat(mwstM[1]) : 0;

  // Preiszeile generisch:  LABEL  EINZEL €/EINHEIT  GESAMT €  ("€ / pc.", Unterstriche vor dem Betrag,
  // aus der OCR auch "E€" oder "E" statt "€")
  const priceRe = /^(.+?)\s*:?\s*(-?[\d.]+,\d{2,3})\s*(?:E?€|E)\s*\/\s*([A-Za-zäöüÄÖÜ.]+)[\s_]+(-?[\d.]+,\d{2})\s*(?:E?€|E)?\s*$/i;
  // Bezeichnung mit nachgestellter Menge+Einheit
  const bezRe   = /^(?:Bezeichnung|Name)\s*:\s*(.+?)\s+(\d+(?:[.,]\d+)?)\s+(Stk|St[üu]ck|St|Anz|Pos\.?|kg|t|p[ce]{1,2}s?\.?)\s*$/i;

  let desc = null, menge = 1, einheit = 'Stk', posNr = null, hauptDa = false;

  for (let line of lines) {
    // Ende des Positionsbereichs
    if (/^(?:Nettowert|Rechnungsbetrag|Amount\s+total)\b/i.test(line)) break;

    // Positionsnummer "0001 ...", der Rest der Zeile kann schon die Bezeichnung sein
    const posM = line.match(/^(0\d{3})\b\s*(.*)$/);
    if (posM) {
      posNr = posM[1];
      hauptDa = false;
      line = posM[2];
      if (!line) continue;
    }

    const bezM = line.match(bezRe);
    if (bezM) {
      desc    = bezM[1].trim();
      menge   = _parseDE(bezM[2]) || 1;
      einheit = /^p[ce]/i.test(bezM[3]) ? 'pcs' : bezM[3];
      hauptDa = false;
      continue;
    }
    // Bezeichnung ohne erkennbare Menge/Einheit
    const bezPlain = line.match(/^(?:Bezeichnung|Name)\s*:\s*(.+)$/i);
    if (bezPlain) { desc = bezPlain[1].trim(); menge = 1; einheit = 'Stk'; hauptDa = false; continue; }

    const pM = line.match(priceRe);
    if (!pM) continue;
    const label  = pM[1].replace(/\s*:\s*$/, '').trim();
    const gesamt = _parseDE(pM[4]);

    if (/^(?:MTZ|ETZ)\b|price\s+escalation\s+surcharge/i.test(label)) {
      // Zuschlag nur wenn das Label MIT MTZ/ETZ BEGINNT ("Preis inkl. ETZ/MTZ …" ist Hauptposition)
      const name = /^MTZ|^Material/i.test(label)
        ? 'MTZ – Materialteuerungszuschlag'
        : 'ETZ – Energieteuerungszuschlag';
      items.push({ posnr: '', beschreibung: name, menge: 1, einheit: 'Pausch.', einzelpreis: gesamt, mwst: mwstDoc });
    } else if (!hauptDa) {
      // Hauptposition: Preis / Price / Modelleinrichtung / 50 % Anzahlung …
      const m = menge > 0 ? menge : 1;
      const art = desc && !/^(?:Preis|Price)\b/i.test(label) ? `, ${label}` : '';
      items.push({
        posnr:        _normPosNr(posNr),
        beschreibung: (desc || label) + art,
        menge:        m,
        einheit:      _unitCode(einheit),
        einzelpreis:  gesamt / m,   // Gesamt/Menge → Summe bleibt exakt
        mwst:         mwstDoc,
      });
      hauptDa = true;
    } else {
      // Weitere Preiszeile derselben Position (Transport/Verpackung, Modell …) als eigene Position
      items.push({ posnr: '', beschreibung: label, menge: 1, einheit: 'Pausch.', einzelpreis: gesamt, mwst: mwstDoc });
    }
  }

  return _validateAndFallback(items, _extractNetTotalGermanSHB(fullText), mwstDoc);
}

/**
 * Käuferanschrift aus den Zeilen des Adressfensters (SHB, MEG):
 * [Name (1-2 Zeilen)] [Zusatz: Abteilung, c/o, Postfach …] [Straße] [Land-PLZ Ort].
 * Kfz-Kennzeichen vor der PLZ ergeben das Land. Die Zeile vor der PLZ ist nur Straße,
 * wenn sie eine Hausnummer hat oder wie eine Straße heißt („Abteilung ABC“ ist Zusatz).
 */
function _anschriftAusZeilen(lines) {
  const r = { kaeuferland: 'DE' };
  if (!lines.length) return r;

  // PLZ/Ort: letzte Zeile wie "D-16748 Hennigsdorf", "F-67000 STRASBOURG-Cedex", "CZ-186 00 Praha 8"
  let plzIdx = -1, plzM = null;
  lines.forEach((l, i) => {
    const m = l.match(/^([A-Z]{1,3})?-?(\d{4,5}|\d{3}\s\d{2})\s+(.+)$/);
    if (m && i > 0) { plzIdx = i; plzM = m; }
  });
  if (plzM) {
    r.kaeuferland  = plzM[1] ? (_KFZ_ISO[plzM[1]] || plzM[1]) : 'DE';
    r.kaeuferplz   = plzM[2];
    r.kaeuferstadt = plzM[3].trim();
  }

  // Name = erste Zeile; fehlt die Rechtsform, zweite (ziffernlose) Zeile anhängen
  // (z.B. "KOMATSU" + "Germany GmbH", "Werkzeugmaschinenfabrik" + "WALDRICH COBURG GmbH")
  const legalForm = /\b(GmbH|AG|KG|SE|mbH|e\.K\.|OHG|OG|Co\b|S\.p\.A\.|SAS|S\.A\.|SA|a\.s\.)/i;
  let name = lines[0];
  let nameZeilen = 1;
  if (!legalForm.test(name) && lines.length > 1 && legalForm.test(lines[1]) && !/\d/.test(lines[1])) {
    name = `${name} ${lines[1]}`;
    nameZeilen = 2;
  }
  r.kaeufer = name;

  const ende = plzIdx >= 0 ? plzIdx : lines.length;
  const vor = ende - 1;
  const strasse = vor >= nameZeilen && plzIdx >= 0 &&
    (/\d/.test(lines[vor]) || /stra(?:ss|ß)e|str\.|weg\b|platz|allee|ring\b|damm\b|ufer\b|gasse/i.test(lines[vor]));
  if (strasse) r.kaeuferstrasse = lines[vor];
  const zusatz = lines.slice(nameZeilen, strasse ? vor : ende);
  // Ohne Straße wird die letzte Zusatzzeile die Adresszeile ("Abteilung ABC"), das Formular verlangt eine
  if (!strasse && plzIdx >= 0 && zusatz.length) r.kaeuferstrasse = zusatz.pop();
  if (zusatz.length) r.kaeuferzusatz = zusatz.join(', ');
  return r;
}

/* ══════════════════════════════════════════════════════
   MEG-RECHNUNG (Meuselwitz Guss Eisengießerei GmbH), deutsch und englisch
   pdfFactory-Druck aus dem ERP. Briefkopf und Fuß sind Grafik, im Text steht nur
   die eigene USt-IdNr. im Kopf ("UST-ID.Nr. DE150528912").
   Position: "0001 Grundpreis 2, ST 1.636,38 EUR/ST 3.272,76 EUR", weitere Preiszeilen
   (Material TZ, Teuerungszuschlag, Transportkosten …), darunter Bezeichnung und
   Lieferschein, Abschluss "Positionssumme" bzw. "item price".
══════════════════════════════════════════════════════ */
function _isMegInvoice(text) {
  return /UST-ID\.Nr\.\s*DE\s?150\s?528\s?912/i.test(text) &&
         /(?:Rechnungs-Nr\.|invoice-no\.)\s+\d{6,}/i.test(text);
}

const _MEG_ZUSCHLAG = { 'material tz': 'Materialteuerungszuschlag', 'energie tz': 'Energieteuerungszuschlag' };

/** Preiszeile: Text, Mengenangabe ("2, ST" oder "1 x 8,8 %kg"), Einzelpreis, Gesamt. */
function _megPreiszeile(m) {
  const p = { label: m[1].trim(), einzel: _parseDE(m[2]), gesamt: _parseDE(m[4]), menge: null, einheit: '', spec: '' };
  const kg = p.label.match(/^(.*?)\s+(\d[\d.]*,?\d*)\s*x\s+([\d.]*,\d*)\s*%\s*kg$/i);   // 1 x 8,8 %kg  (je 100 kg)
  const st = p.label.match(/^(.*?)\s+(\d[\d.]*),(\d*)\s+([A-Za-z]{1,4})$/);              // 2, ST
  if (kg) {
    p.label = kg[1].trim();
    p.stueck = _parseDE(kg[2]) || 1;
    p.spec = `${kg[2].replace(/,$/, '')} x ${kg[3].replace(/^,/, '0,').replace(/,$/, '')} %kg à ${m[2]} EUR/%kg`;
  } else if (st) {
    p.label = st[1].trim();
    p.menge = _parseDE(`${st[2]},${st[3] || '0'}`) || 1;
    p.einheit = _unitCode(st[4]);
  }
  return p;
}

function extractMeg(fullText) {
  // Fett gedruckte Zeilen stehen doppelt im PDF
  const z = fullText.split('\n').map(l => l.trim()).filter((l, i, a) => l && l !== a[i - 1]);
  const r = { positionen: [] };

  const nrM = fullText.match(/(?:Rechnungs-Nr\.|invoice-no\.)\s+(\d{6,12})/i);
  if (nrM) r.rechnungsnummer = nrM[1];
  const datM = fullText.match(/\b(?:Datum|date)\s+(\d{2}\.\d{2}\.\d{4})/);
  if (datM) r.rechnungsdatum = _deDate(datM[1]);
  if (/^\s*(?:Gutschrift|Credit\s+note)\s*$/im.test(fullText)) r.rechnungsart = '381';
  if (/^\s*(?:Anzahlungsrechnung|Down\s*payment\s+invoice|Prepayment\s+invoice)\s*$/im.test(fullText)) r.rechnungsart = '386';
  if (/Pro-?\s?forma-?\s?(?:Rechnung|Invoice)/i.test(fullText)) r.proforma = true;

  // Anschrift: Zeilen nach dem Titel bis zur Kundentabelle, rechte Kopfspalte abgeschnitten
  const iTitel = z.findIndex(l => /^(?:Rechnung|Invoice|Gutschrift|Credit\s+note|Anzahlungsrechnung)$/i.test(l));
  const iKd = z.findIndex(l => /^(?:Ihre\s+Kunden-Nr\.|customer-no\.)/i.test(l));
  if (iKd > 0) {
    const zeilen = z.slice(iTitel + 1, iKd)
      .filter(l => !/^UST-ID\.Nr\./i.test(l))
      .map(l => l.replace(/\s+(?:Rechnungs-Nr\.|invoice-no\.)\s+\d.*$/i, '').replace(/\s+(?:Datum|date)\s+\d{2}\.\d{2}\.\d{4}.*$/, '').trim())
      .filter(Boolean);
    Object.assign(r, _anschriftAusZeilen(zeilen));
    // Wertezeile: Kunden-Nr., Ihre Zeichen, Bestell-Nr. (BT-13), Bestelldatum
    const kd = (z[iKd + 1] || '').match(/^(\S+)\s+(.*?)\s*(\S+)\s+(\d{2}\.\d{2}\.\d{4})$/);
    if (kd) { r.kundennummer = kd[1]; r.bestellnummer = kd[3]; }
  }

  // Zweite Tabelle: Auftrags-Nr., Unsere Zeichen, Ihren Auftrag bearbeitet, USt-IdNr. des Kunden.
  // Ansprechpartner (BR-DE-5) ist die Sachbearbeiterin unter „Unsere Zeichen“ (Nachname). Name und
  // Mail schlägt der Konverter im Firmenverzeichnis nach (kontaktZeichen, js/kontakt.js).
  const iAuf = z.findIndex(l => /^(?:Unsere\s+Auftrags-Nr\.|our\s+order-no\.)/i.test(l));
  const auf = iAuf >= 0 ? (z[iAuf + 1] || '') : '';
  const vatM = auf.match(/\s([A-Z]{2}U?\s?\d[\d ]{5,14}\d)$/);
  if (vatM) r.kaeufervat = vatM[1].replace(/\s+/g, '');
  const aufTeile = (vatM ? auf.slice(0, vatM.index) : auf).trim().split(/\s+/);
  if (aufTeile.length >= 2 && /^\d+$/.test(aufTeile[0])) {
    const rest = aufTeile.slice(1);
    const anrede = rest.findIndex(t => /^(?:Herr|Frau|Hr\.?|Fr\.?|Mr\.?|Mrs\.?|Ms\.?)$/i.test(t));
    const zeichen = (anrede > 0 ? rest.slice(0, anrede) : anrede < 0 ? rest.slice(0, 1) : []).join(' ');
    const bearbeiter = (anrede >= 0 ? rest.slice(anrede) : rest.slice(1)).join(' ');
    r.verkaeufkontakt = zeichen || bearbeiter;
    if (zeichen) r.kontaktZeichen = zeichen;
    if (r.verkaeufkontakt) r._kontaktAusBeleg = { verkaeufkontakt: r.verkaeufkontakt };   // geht vor „Vertrieb“ aus der Registry
  }

  // Kopfangaben bis zur Positionstabelle: Lieferant-Nr., Zahlungsbedingung, Preisstellung, Freitext
  const iPos = z.findIndex(l => /^(?:Pos\.\s+B\s*e\s*s\s*c\s*h|i\s+t\s+e\s+m\b)/i.test(l));
  const kopfEnde = iPos >= 0 ? iPos : z.length;
  let zahlung = '', preis = '';
  const freiText = [];
  for (let k = iAuf >= 0 ? iAuf + 2 : 0; k < kopfEnde; k++) {
    const l = z[k];
    let m;
    if ((m = l.match(/^(?:Lieferant-Nr\.|supplier-no)\s*:?\s*(\S+)/i))) { r.lieferantennummer = m[1]; continue; }
    if ((m = l.match(/^(?:Zahlungsbed\.|terms)\s*:\s*(.+)$/i))) { zahlung = m[1].trim(); continue; }
    if ((m = l.match(/^(?:Preisstellung|price\s+condition)\s*:\s*(.+)$/i))) { preis = m[1].trim(); continue; }
    if (/^(?:Lieferart|tran?s?port\s+route)\s*:/i.test(l)) continue;   // auch vertippt „tranport route“
    if (/^[_=*\s-]+$/.test(l)) continue;
    if (/^(?:Lieferadresse|delivery\s+address)\b/i.test(l)) break;
    const t = l.replace(/^[-*\s]+|[-*\s]+$/g, '');
    freiText.push(/^S\s*C\s*H\s*L\s*U\s*S\s*S\s*-\s*R\s*E\s*C\s*H\s*N\s*U\s*N\s*G$/i.test(t) ? 'Schlussrechnung' : t);
  }
  const hinweise = [];
  if (zahlung) hinweise.push('Zahlungsbedingung: ' + zahlung);   // BT-20, Skonto liest xrechnung.js daraus
  if (preis) hinweise.push('Preisstellung: ' + preis);
  hinweise.push(...freiText.filter(Boolean));
  if (hinweise.length) r.notiz = hinweise.join('\n');
  const nettoTage = zahlung.match(/(\d+)\s*Tage\s*netto/i);
  if (nettoTage && r.rechnungsdatum) {
    const d = new Date(r.rechnungsdatum + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + Number(nettoTage[1]));
    r.faelligkeitsdatum = d.toISOString().slice(0, 10);
  }

  // Steuer: ohne MWSt-Zeile steuerfrei, Begründung aus dem Freitext (BT-120)
  const mwstM = fullText.match(/MWSt\s+(\d{1,2})(?:,\d+)?\s*%/i);
  const mwst = mwstM ? parseFloat(mwstM[1]) : 0;
  if (!mwstM) {
    const frei = freiText.find(l => /steuerbefreit|steuerfrei|tax[- ]?free|exempt|innergemeinschaftlich|intra-?community/i.test(l));
    if (frei) r.befreiungsgrund = frei;
  }

  // Schlussrechnung über den Rest: Bezug auf die Anzahlungsrechnung (BT-25/26)
  const anzM = fullText.match(/Anzahlung\s*#?\s*(\d{6,12})\s+vom\s+(\d{2}\.\d{2}\.\d{4})/i);
  if (anzM && /Schluss|S\s*C\s*H\s*L\s*U\s*S\s*S\s*-/i.test(fullText)) { r.vorrechnungsnummer = anzM[1]; r.vorrechnungsdatum = _deDate(anzM[2]); }

  // Positionsblöcke ab "0001 …" bis zur Summe
  const ende = /^(?:Rechnungsbetrag|Gesamtbetrag|total\s+price|invoice\s+amount)\b/i;
  const rauschen = /^(?:Blatt\s+\d+\s+zu|page\s+\d+\s+to|Pos\.\s+B\s*e\s*s|i\s+t\s+e\s+m\b|[_=-]{5,}$|Kundeninformation$|customer\s+information$)/i;
  const bloecke = [];
  let blk = null;
  for (let k = kopfEnde; k < z.length; k++) {
    const l = z[k];
    if (ende.test(l)) break;
    const posM = l.match(/^(0\d{3})\s+(.+)$/);
    if (posM) { blk = { posnr: posM[1], zeilen: [posM[2]] }; bloecke.push(blk); continue; }
    if (blk && !rauschen.test(l)) blk.zeilen.push(l);
  }

  const preisRe = /^(.*?)\s*(-?[\d.]*,\d{2,3})\s*EUR\/\s*(\S+)\s+_*\s*(-?[\d.]+,\d{2})\s*EUR$/;
  const lieferscheine = [];
  for (const b of bloecke) {
    const preise = [];
    const info = { details: [] };
    let summe = null;
    for (const l of b.zeilen) {
      let m;
      if ((m = l.match(/^(?:Positionssumme|item\s+price)\s*_*\s*(-?[\d.]+,\d{2})\s*EUR/i))) { summe = _parseDE(m[1]); continue; }
      if ((m = l.match(preisRe))) { preise.push(_megPreiszeile(m)); continue; }
      if ((m = l.match(/^(?:Bezeichnung|name)\s*:\s*(.+)$/i))) { if (!info.name) info.name = m[1].trim(); continue; }
      if ((m = l.match(/^(?:Lieferschein|delivery\s+note)\s*:\s*(\S+?)\s*(?:für\s+Lieferung\s+vom|for\s+delivery\s+from)\s+(\d{2}\.\d{2}\.\d{4})/i))) {
        info.ls = m[1]; info.lsDatumText = m[2]; info.lsDatum = _deDate(m[2]); continue;
      }
      if ((m = l.match(/^(?:Pos-Nr\.|item-no\.)\s*:\s*(\S+)/i))) { info.bestellpos = m[1]; continue; }
      if ((m = l.match(/^(Artikel-Nr\.|part-no\.|Zeichn\.-Nr\.|draw-no\.|Werkstoff|material|Material-Nr\.|material-no\.)\s*:\s*(.+)$/i))) {
        info.details.push(`${m[1]} ${m[2].trim()}`);
      }
    }
    const lsNotiz = info.ls ? `Lieferschein ${info.ls}${info.lsDatumText ? ' vom ' + info.lsDatumText : ''}` : '';
    const gemeinsam = { mwst, leistungVon: info.lsDatum || '' };   // Lieferdatum je Position (BG-26)
    const summePreise = Math.round(preise.reduce((s, p) => s + p.gesamt, 0) * 100) / 100;
    // BT-16: alle Lieferscheine der Rechnung (je Teil ein eigener, z. B. bei Enercon), BT-72 aus der ersten Position
    if (info.ls && !lieferscheine.includes(info.ls)) lieferscheine.push(info.ls);
    if (!r.lieferdatum && info.lsDatum) r.lieferdatum = info.lsDatum;

    if (!preise.length || (summe != null && Math.abs(summePreise - summe) > 0.011)) {
      // Preiszeilen nicht lesbar (Frachtzeile mit überlagertem Text): Positionssumme als eine Position
      const label = (b.zeilen[0].match(/^[^\d]+/) || [''])[0].trim();
      r.positionen.push({
        posnr: _normPosNr(b.posnr), beschreibung: [label, info.name].filter(Boolean).join(' ') || 'Position ' + _normPosNr(b.posnr),
        details: info.details.join('; '), positionsnotiz: lsNotiz, bestellposition: info.bestellpos || '',
        menge: 1, einheit: 'Pausch.', einzelpreis: summe != null ? summe : summePreise, ...gemeinsam,
      });
      continue;
    }

    // Erste Preiszeile = Hauptposition (Grundpreis, Preis /% kg, 50% Rest …), Einzelpreis = Gesamt/Menge
    const [haupt, ...rest] = preise;
    const stueck = haupt.menge || haupt.stueck || 1;
    const grund = /^(?:Grundpreis|basic\s+price|Preis)\b/i.test(haupt.label);
    r.positionen.push({
      posnr: _normPosNr(b.posnr),
      beschreibung: info.name ? (grund ? info.name : `${info.name}, ${haupt.label}`) : haupt.label,
      details: [haupt.spec, ...info.details].filter(Boolean).join('; '),
      positionsnotiz: lsNotiz, bestellposition: info.bestellpos || '',
      menge: stueck, einheit: haupt.einheit || 'Stk', einzelpreis: haupt.gesamt / stueck, ...gemeinsam,
    });
    // Weitere Preiszeilen (Zuschläge, Transport, Werkszeugnis, Bearbeitung) als eigene Positionen
    for (const p of rest) {
      const jeStueck = p.menge != null;
      r.positionen.push({
        posnr: '', beschreibung: _MEG_ZUSCHLAG[p.label.toLowerCase()] || p.label, details: p.spec,
        menge: jeStueck ? p.menge : 1, einheit: jeStueck ? (p.einheit || 'Stk') : 'Pausch.',
        einzelpreis: jeStueck ? p.gesamt / p.menge : p.gesamt, ...gemeinsam,
      });
    }
  }

  const nettoM = fullText.match(/^(?:Rechnungsbetrag|invoice\s+amount)\s+_*\s*(-?[\d.]+,\d{2})\s*EUR/im)
    || (!mwstM && fullText.match(/^(?:Gesamtbetrag|total\s+price)\s+_*\s*(-?[\d.]+,\d{2})\s*EUR/im));
  r.positionen = _validateAndFallback(r.positionen, nettoM ? _parseDE(nettoM[1]) : null, mwst);
  if (lieferscheine.length) r.lieferscheinnummer = lieferscheine.join(', ');

  Object.assign(r, _extractShipTo(fullText));
  return r;
}

/* ══════════════════════════════════════════════════════
   ZAI-RECHNUNG  (Zaigler, DIHAG-Gruppe)
   combit-Layout: "Beleg-Nr."/"Beleg-Datum" + Positionstabelle
   "Pos. Bezeichnung Menge Einheit Einzelpreis EUR Gesamtpreis EUR".
   Verkäufer-Stammdaten liefert die Registry (ZAI); hier nur Metadaten,
   Käufer (auslandsfähig via _parseBuyerWindow) und Positionen.
══════════════════════════════════════════════════════ */

function extractMetadataZai(fullText) {
  const r = {};

  // Rechnungsnummer: "Beleg-Nr.: 2026.001772" (der Punkt gehört zur ERP-Nummer).
  // Nur mit Bindestrich und Doppelpunkt: Bei Storno-Rechnungen steht im Kopf zusätzlich
  // "zu Belegnr. 2026.001234" (die stornierte Rechnung), die darf nicht greifen.
  const nrM = fullText.match(/Beleg-Nr\.?\s*:\s*([0-9][0-9.\-\/]{3,20})/i);
  if (nrM) r.rechnungsnummer = nrM[1].trim();

  // Storno-Rechnung / Gutschrift → BT-3 381, Bezug auf die stornierte Rechnung (BT-25)
  if (/Storno-?\s*Rechnung|^\s*Gutschrift\b/im.test(fullText)) {
    r.rechnungsart = '381';
    const vorM = fullText.match(/zu\s+Beleg-?\s*nr\.?\s*:?\s*([0-9][0-9.\-\/]{3,20})/i);
    if (vorM) r.vorrechnungsnummer = vorM[1].trim();
  }

  // Rechnungsdatum: "Beleg-Datum: 16.09.2026"
  const datM = fullText.match(/Beleg-?Datum\s*:?\s*(\d{2}\.\d{2}\.\d{4})/i);
  if (datM) r.rechnungsdatum = _deDate(datM[1]);

  // Leistungs-/Lieferdatum: "Lieferdatum: 16.09.2026"
  const ldM = fullText.match(/Lieferdatum\s*:?\s*(\d{2}\.\d{2}\.\d{4})/i);
  if (ldM) r.lieferdatum = _deDate(ldM[1]);

  // Fälligkeit: "Zahlbar ohne Abzug bis zum 15.11.2026!"
  const faellM = fullText.match(/bis\s+zum\s+(\d{2}\.\d{2}\.\d{4})/i);
  if (faellM) r.faelligkeitsdatum = _deDate(faellM[1]);

  // Ansprechpartner (Verkäuferkontakt, BT-41): "Ansprechpartner: Döring Gerhard"
  const apM = fullText.match(/Ansprechpartner\s*:?\s*([A-ZÄÖÜ][A-Za-zäöüß.\-]+(?:\s+[A-ZÄÖÜ][A-Za-zäöüß.\-]+)?)/);
  if (apM) r.verkaeufkontakt = apM[1].trim();

  // Kunden-Nr. (BT-46, Kennung des Käufers) und Lieferanten-Nr. (BT-29, unter dieser
  // Nummer führt der Kunde ZAI als Lieferanten; viele Kunden buchen damit automatisch)
  const kdM = fullText.match(/Kunden-Nr\.?\s*:\s*([A-Z0-9][A-Z0-9\-\/]*)/i);
  if (kdM) r.kundennummer = kdM[1];
  const lfM = fullText.match(/Lieferanten-Nr\.?\s*:\s*([A-Z0-9][A-Z0-9\-\/]*)/i);
  if (lfM) r.lieferantennummer = lfM[1];

  // Bestellnummer des Kunden (BT-13): erste "Best.Nr. 4500012345 Pos. 20" → 4500012345
  const bestM = fullText.match(/Best\.?\s*-?\s*Nr\.?\s*:?\s*([A-Z0-9][A-Z0-9\-\/.]*)/i);
  if (bestM) r.bestellnummer = bestM[1].replace(/[.\/]+$/, '');

  // Summe des Originals (_zaiSummen). Die MwSt übernimmt die E-Rechnung von hier, statt sie
  // neu zu rechnen: Das ERP rundet anders (186,69 statt 186,70). EN 16931 (BR-CO-17) lässt
  // diese Abweichung zu. Die letzte Summe zählt. Fehlt sie, warnt die App vor dem Export,
  // denn ohne Summe stünde die Rechnung mit 0 % MwSt da.
  const summe = _zaiSummen(fullText).pop();
  if (summe) {
    r.steuerbetrag = summe.mwst;
    r.gesamtbetrag = summe.brutto;
  } else {
    r.summeNichtGelesen = true;
  }

  // Hinweise (BT-22): Zahlungsbedingung und die Fußtexte bis zur Bankverbindung
  // (AGB-Hinweis, Leistungstag, Lieferbedingung, ggf. Hinweis zur Steuerschuldnerschaft)
  const zeilen = fullText.split('\n').map(z => z.trim());
  const zb = zeilen.findIndex(z => /^Zahlungsbedingung\b/i.test(z));
  const hinweise = [];
  if (zb >= 0) {
    const zbText = zeilen[zb].replace(/^Zahlungsbedingung\s*:?\s*/i, '').replace(/^"|"$|!+"?$/g, '').replace(/"/g, '').trim();
    if (zbText) hinweise.push('Zahlungsbedingung: ' + zbText.replace(/!+$/, ''));
    for (let i = zb + 1; i < zeilen.length; i++) {
      const z = zeilen[i];
      if (!z) continue;
      if (/^Unsere\s+Bankverbindung|^Seite\s*:?\s*\d|^(?:Deutsche\s+Bank|Sparkasse|IBAN|BIC)\b/i.test(z)) break;
      hinweise.push(z);
    }
  }
  // Steuertexte stehen manchmal erst auf der Folgeseite (z. B. Hinweis auf § 13b)
  for (const z of zeilen) {
    if (z && /Steuerschuldnerschaft|§\s*13b|innergemeinschaftlich|Ausfuhrlieferung|steuerfreie/i.test(z) && !hinweise.includes(z)) hinweise.push(z);
  }
  // Zwei Zeilen des AGB-Hinweises zu einem Satz zusammenfassen
  if (hinweise.length) r.notiz = hinweise.join('\n').replace(/Geschäftsbedingungen\.\nDie AGB/, 'Geschäftsbedingungen. Die AGB');

  // Telefon des Ansprechpartners (BT-42), sonst die Zentrale
  const tel = fullText.match(/^Telefon\s*:?\s*(\+?\d[\d\s\/()-]{5,})$/im);
  r.verkaeuftel = tel ? tel[1].trim() : '+49 9221 944-0';

  return r;
}

function extractBuyerZai(buyerBlock, leftColumnText, fullText) {
  // Auslandsfähiges Adressfenster nutzen (erkennt SAS/SARL, „FRANKREICH" → FR)
  const r = _parseBuyerWindow((buyerBlock && buyerBlock.trim()) ? buyerBlock : (leftColumnText || ''));

  // Käufer-USt-IdNr (BT-48): "Ihre Ust.ID: FR51530107341"
  const vatM = fullText.match(/Ihre\s+Ust\.?-?\s*ID\.?\s*:?\s*([A-Z]{2}[\dA-Z]{6,14})/i);
  if (vatM) r.kaeufervat = vatM[1].replace(/\s+/g, '');

  return r;
}

/**
 * Positionen einer ZAI-Rechnung, blockweise über alle Seiten:
 *   Bestellblock (Bestellung vom / Best.Nr. / Komm. / Auftrags/Pos.-Nr.) → Positionshinweis
 *   Positionszeile (Pos. Artikel Menge Einheit Einzelpreis Gesamtpreis)
 *   Detailzeilen (Zeichnung, Guss-Nr., AVO …) → Positionsbeschreibung
 *   Lieferschein-Nr. / Lieferdatum → Positionshinweis
 * Preiszeilen ohne Positionsnummer ("Erstmusterkosten 1 Stück …") sind eigene
 * Positionen oder, wenn die Position davor noch keinen Preis hat, deren Preis.
 * Die auf jeder Seite wiederholten Köpfe (Seite: n … Pos. Bezeichnung …) fallen heraus.
 */
function extractLineItemsZai(fullText) {
  const EINHEIT = '(St[üu]ck|Stk|St|kg|to?|m|Std|h|l|Pausch\\.?)';
  const BETRAG = '(-?[\\d.]+,\\d{2})';
  const mitNr = new RegExp('^(\\d{1,3})\\s+(?:(\\S.*?)\\s+)?(\\d+(?:[.,]\\d+)?)\\s+' + EINHEIT + '\\s+' + BETRAG + '\\s+' + BETRAG + '$', 'i');
  const ohneNr = new RegExp('^(\\S.*?)\\s+(\\d+(?:[.,]\\d+)?)\\s+' + EINHEIT + '\\s+' + BETRAG + '\\s+' + BETRAG + '$', 'i');
  const nurKopf = /^(\d{1,3})\s+(\S.*)$/;
  const bestellZeile = /^(?:Bestellung\s+vom|Best\.?\s*-?\s*Nr|Komm\.|Kommission\s*:|Auftrags?\/?\s*Pos)/i;
  const lsZeile = /^(?:Lieferschein-?\s*Nr|Lieferdatum)\b/i;
  const summenKopf = /^Nettobetrag\s+MwSt/i;

  // Dokument-MwSt aus der (letzten) Summe
  const summen = _zaiSummen(fullText);
  const mwstDoc = summen.length ? summen[summen.length - 1].satz : 0;
  const summenZeilen = new Set(summen.flatMap(s => Array.from({ length: s.bis - s.von + 1 }, (_, k) => s.von + k)));

  // Nur den Positionsbereich nehmen, Seitenköpfe und Zwischensummen überspringen
  const roh = fullText.split('\n').map(z => z.trim());
  const zeilen = [];
  let imBereich = false, imKopf = false;
  for (let i = 0; i < roh.length; i++) {
    const z = roh[i];
    if (!z) continue;
    if (/^Pos\.\s+Bezeichnung/i.test(z)) { imBereich = true; imKopf = false; continue; }
    if (!imBereich) continue;
    if (/^Seite\s*:?\s*\d/i.test(z)) { imKopf = true; continue; }
    if (imKopf) continue;
    if (summenKopf.test(z)) {
      // Echte Endsumme direkt darunter: Positionsbereich zu Ende. Sonst Zwischensumme.
      if (summen.some(s => s.nachKopf === i && (s.netto || s.brutto))) break;
      continue;
    }
    if (summenZeilen.has(i)) continue;
    if (/^\d{1,2}(?:,\d+)?\s*%\s+-?[\d.]+,\d{2}$/.test(z)) continue;   // "19,00 % 0,00"
    if (/^Zahlungsbedingung\b/i.test(z)) break;
    zeilen.push(z);
  }

  const items = [];
  let offen = null;            // aktuelle Position
  let bestellung = [];         // Bestellblock für die nächste Position
  const neuePos = (posnr, artikel) => {
    offen = { posnr, artikel: (artikel || '').replace(/\s{2,}/g, ' ').trim(), details: [], hinweise: bestellung.slice(),
      bestellposition: _bestellposition(bestellung), menge: null, einheit: 'C62', einzelpreis: 0, preis: false };
    bestellung = [];
    items.push(offen);
    return offen;
  };
  const letzteNr = () => {
    for (let i = items.length - 1; i >= 0; i--) if (/^\d+$/.test(items[i].posnr)) return Number(items[i].posnr);
    return 0;
  };

  for (const z of zeilen) {
    let m;
    if (bestellZeile.test(z) && !(offen && /^Kommission\s*:/i.test(z))) {
      bestellung.push(z.replace(/\s+/g, ' '));
      offen = null;
      continue;
    }
    if ((m = z.match(mitNr))) {
      const p = neuePos(_normPosNr(m[1]), m[2] || '');
      p.menge = _parseDE(m[3]) || 1;
      p.einheit = _unitCode(m[4]);
      const gesamt = _parseDE(m[6]);
      p.einzelpreis = _preisAusGesamt(gesamt, p.menge, _parseDE(m[5]));
      p.preis = true;
      continue;
    }
    if ((m = z.match(nurKopf)) && Number(m[1]) === letzteNr() + 1 && !/\d{2}\.\d{2}\.\d{4}/.test(z)) {
      neuePos(_normPosNr(m[1]), m[2]);
      continue;
    }
    if ((m = z.match(ohneNr)) && !lsZeile.test(z)) {
      const menge = _parseDE(m[2]) || 1;
      const gesamt = _parseDE(m[5]);
      let p;
      if (offen && !offen.preis) {
        // Preis zur Position davor (z. B. Storno: Kopfzeile ohne Preis, Preis weiter unten)
        p = offen;
        p.preisText = m[1].trim();
      } else {
        const basis = letzteNr() || 1;
        const geschwister = items.filter(x => String(x.posnr).startsWith(basis + '.')).length;
        p = neuePos(`${basis}.${geschwister + 1}`, m[1]);
      }
      p.menge = menge;
      p.einheit = _unitCode(m[3]);
      p.einzelpreis = _preisAusGesamt(gesamt, menge, _parseDE(m[4]));
      p.preis = true;
      continue;
    }
    if (!offen) continue;
    if (lsZeile.test(z)) { offen.hinweise.push(z.replace(/\s+/g, ' ')); continue; }
    offen.details.push(z);
  }

  const fertig = items.filter(p => p.preis).map(p => {
    // Name (BT-153): Artikel + erste sprechende Detailzeile, wie bisher
    const sprechend = p.details.find(d => d.length >= 3 && !/^[-\d.,\s%\/#]+$/.test(d) && !/^\d/.test(d))
      || p.details.find(d => d.length >= 3) || '';
    const zusatz = p.preisText || sprechend;   // bepreiste Zeile (Storno) geht vor
    const name = p.artikel ? (zusatz && zusatz !== p.artikel ? `${p.artikel} – ${zusatz}` : p.artikel) : zusatz;
    return {
      posnr: p.posnr,
      beschreibung: name || 'Position ' + p.posnr,
      details: p.details.join('\n'),                 // BT-154 Positionsbeschreibung
      positionsnotiz: p.hinweise.join('\n'),         // BT-127 Positionshinweis
      bestellposition: p.bestellposition,            // BT-132
      menge: p.menge,
      einheit: p.einheit,
      einzelpreis: p.einzelpreis,
      mwst: mwstDoc,
    };
  });

  return _validateAndFallback(fertig, _extractNetTotalZai(fullText), mwstDoc);
}

/**
 * Einzelpreis so wählen, dass Menge mal Preis den gedruckten Gesamtpreis ergibt.
 * Das ERP rechnet mit mehr Stellen als es druckt (3 x 160,88 = 482,64, gedruckt 482,63).
 * Daher der gedruckte Preis, wenn er passt, sonst so wenige Nachkommastellen wie nötig.
 */
function _preisAusGesamt(gesamt, menge, gedruckt) {
  if (!(menge > 0)) return gedruckt;
  const r2 = x => Math.round(x * 100) / 100;
  // Gedruckter Preis (ggf. je 3 Stück umgerechnet) mit so wenigen Stellen wie möglich
  for (const st of [2, 3, 4, 6]) {
    const f = Math.pow(10, st), p = Math.round(gedruckt * f) / f;
    if (r2(menge * p) === r2(gesamt)) return p;
  }
  if (r2(menge * gedruckt) === r2(gesamt)) return gedruckt;
  for (const st of [3, 4, 6]) {
    const f = Math.pow(10, st);
    const preis = Math.round(gesamt / menge * f) / f;
    if (r2(menge * preis) === r2(gesamt)) return preis;
  }
  return gesamt / menge;
}

/** Positionsnummer der Bestellung aus "Best.Nr. 4500012345 Pos. 20" bzw. "… / M21 Pos. 4". */
function _bestellposition(bestellung) {
  const z = (bestellung || []).find(x => /Best\.?\s*-?\s*Nr/i.test(x)) || '';
  const m = z.match(/\bPos\.?\s*(\d+(?:\s*[+,]\s*\d+)*)/i);
  return m ? m[1].replace(/\s+/g, '') : '';
}

/* ══════════════════════════════════════════════════════
   SAP Adobe-Formular der Gruppe: EWA (Eisenwerk Arnstadt), LEG (Lintorfer
   Eisengießerei). Deutsch, englisch, französisch; Währung laut Beleg.
   Im Kopf stehen links die Anschriften, rechts Beschriftung und Wert in
   zwei Spalten. Die Zeilen mischt pdf.js, daher liest der Kopf über die
   x-Position der Textstücke, Positionen und Summen über die Zeilen.
   Erkannt wird das Formular am Aufbau, das Werk über die Registry.
══════════════════════════════════════════════════════ */
function _isSapFormular(text) {
  return /^(?:Nummer|Number|Numéro)\s+\d{6,10}$/m.test(text)
    && /\b(?:Kundenauftrag|Order Number|notre no\. de commande)\b/.test(text)
    && /^\d{1,4}\s+(?:Material|Matériel)\s/m.test(text);
}

/**
 * Zahlenformat des Belegs aus den Beträgen am Zeilenende. Die Sprache allein
 * reicht nicht: Es gibt deutsche Belege mit englischen Zahlen (20,100.00).
 */
function _sapZahlformat(text, titel) {
  let en = 0, de = 0, fr = 0;
  for (const roh of String(text || '').split('\n')) {
    const t = roh.trim();
    if (/\d \d{3},\d{2}$/.test(t)) fr++;
    else if (/\d,\d{3}\.\d{2}$|(?:^|\s)-?\d+\.\d{2}$/.test(t)) en++;
    else if (/\d\.\d{3},\d{2}$|(?:^|\s)-?\d+,\d{2}$/.test(t)) de++;
  }
  if (fr > 0 || (/^(?:Facture|Avoir)/i.test(titel) && de >= en)) return 'fr';
  return en > de ? 'en' : 'de';
}

/** Zahl im Format des Belegs: en 32,400.00 · de 32.400,00 · fr 32 400,00 */
function _sapZahl(s, sprache) {
  let t = String(s || '').trim().replace(/\s+/g, ' ');
  if (sprache === 'en') t = t.replace(/,/g, '');
  else t = t.replace(sprache === 'fr' ? / /g : /\./g, '').replace(/ /g, '').replace(',', '.');
  const n = parseFloat(t);
  return isFinite(n) ? n : 0;
}

const _SAP_LABEL = [
  ['nummer', /^(?:Nummer|Number|Numéro)$/i],
  ['datum', /^(?:Datum|Date)$/i],
  ['auftrag', /^(?:Kundenauftrag|Order Number|notre no\. de commande)\b\s*(.*)$/i],
  ['bestellung', /^(?:Referenznummer|Reference Number|votre no\. de commande)\b\s*(.*)$/i],
  ['lieferung', /^(?:Lieferungsnummer|Delivery Number|Numéro de livraison)\b\s*(.*)$/i],
  ['kunde', /^(?:Kundennummer|Customer Number|Numéro de client)\b\s*(.*)$/i],
  ['leistung', /^(?:Liefer\/Leistungsdatum|Delivery\/Service date|Date de livraison\/?)\s*(.*)$/i],
  ['ihreUst', /^(?:Ihre UST-ID|Your tax Number|Votre numéro de TVA)\b\s*(.*)$/i],
  ['unsereUst', /^(?:Unsere UST-ID|Our tax Number|Notre numéro de TVA)\b\s*(.*)$/i],
  ['bearbeiter', /^(?:Sachbearbeiter|Clerk|responsable du dossier)\b\s*(.*)$/i],
  ['telefon', /^(?:Telefon|Tel\.?|Durchwahl|Phone|Téléphone)\b\.?:?\s*(.*)$/i],
];
const _SAP_VERSAND = /^(?:Versandanschrift|Ship-to address|Adresse d'expédition)$/i;

function extractSapFormular(fullText, items) {
  const r = {};
  const titel = (fullText.match(/^(Rechnung|Gutschrift|Lastschrift|Invoice|Credit\s+memo|Credit\s+note|Debit\s+note|Facture|Avoir)$/im) || [])[1] || '';
  const sprache = _sapZahlformat(fullText, titel);
  r.rechnungsart = /^(?:Gutschrift|Credit|Avoir)/i.test(titel) ? '381' : '380';
  const zahl = s => _sapZahl(s, sprache);
  const BETRAG = sprache === 'en' ? '-?\\d{1,3}(?:,\\d{3})*\\.\\d{2}' : sprache === 'fr' ? '-?\\d{1,3}(?: \\d{3})*,\\d{2}' : '-?\\d{1,3}(?:\\.\\d{3})*,\\d{2}';
  const MENGE = sprache === 'en' ? '\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?' : sprache === 'fr' ? '\\d{1,3}(?: \\d{3})*(?:,\\d+)?' : '\\d{1,3}(?:\\.\\d{3})*(?:,\\d+)?';
  const datum = s => {
    const de = String(s || '').match(/(\d{2})\.(\d{2})\.(\d{4})/);
    if (de) return `${de[3]}-${de[2]}-${de[1]}`;
    const iso = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})/);
    return iso ? iso[0] : '';
  };

  // ── Kopf aus den Textstücken der ersten Seite ────────────────────────────
  const s1 = (items || []).filter(it => (it.page || 1) === 1 && it.text && it.text.trim());
  const rel = it => it.x / (it.pw || 595);
  const iWaehrung = s1.find(it => /^(?:Währung|Currency|Monnaie)$/i.test(it.text.trim()));
  const yGrenze = iWaehrung ? iWaehrung.y : 0;
  if (iWaehrung) {
    const w = s1.find(it => it !== iWaehrung && Math.abs(it.y - iWaehrung.y) < 3 && rel(it) > rel(iWaehrung));
    if (w && /^[A-Z]{3}$/.test(w.text.trim())) r.waehrung = w.text.trim();
  }
  // Absenderzeile („Firma | Straße | Ort") ausblenden: alle Stücke auf der Höhe eines Stücks mit „|"
  const yAbsender = s1.filter(it => /\|/.test(it.text)).map(it => it.y);
  const kopf = s1.filter(it => it.y > yGrenze + 2 && rel(it) < 0.85 && !yAbsender.some(y => Math.abs(y - it.y) < 3));
  const zeilen = liste => {
    const out = [];
    liste.slice().sort((a, b) => b.y - a.y || a.x - b.x).forEach(it => {
      const z = out[out.length - 1];
      if (z && Math.abs(z.y - it.y) < 3) z.text += ' ' + it.text.trim();
      else out.push({ y: it.y, text: it.text.trim() });
    });
    return out;
  };
  const links = zeilen(kopf.filter(it => rel(it) < 0.45)).map(z => z.text);
  const labels = kopf.filter(it => rel(it) >= 0.45 && rel(it) < 0.70);
  const werte = kopf.filter(it => rel(it) >= 0.70);
  const kopfWerte = {};
  const verbraucht = new Set();
  for (const l of labels.sort((a, b) => b.y - a.y)) {
    for (const [key, re] of _SAP_LABEL) {
      const m = l.text.trim().match(re);
      if (!m) continue;
      let wert = (m[1] || '').trim();
      if (!wert) {
        const w = werte.filter(x => !verbraucht.has(x) && Math.abs(x.y - l.y) <= 9)
          .sort((a, b) => Math.abs(a.y - l.y) - Math.abs(b.y - l.y))[0];
        if (w) { verbraucht.add(w); wert = w.text.trim(); }
      }
      if (wert && !kopfWerte[key]) kopfWerte[key] = wert;
      break;
    }
  }
  if (kopfWerte.nummer) r.rechnungsnummer = kopfWerte.nummer;
  if (kopfWerte.datum) r.rechnungsdatum = datum(kopfWerte.datum);
  if (kopfWerte.bestellung) r.bestellnummer = kopfWerte.bestellung;
  if (kopfWerte.lieferung) r.lieferscheinnummer = kopfWerte.lieferung;
  if (kopfWerte.kunde) r.kundennummer = kopfWerte.kunde;
  if (kopfWerte.leistung) r.lieferdatum = datum(kopfWerte.leistung);
  if (kopfWerte.ihreUst) r.kaeufervat = kopfWerte.ihreUst.replace(/\s+/g, '');
  if (kopfWerte.bearbeiter) r.verkaeufkontakt = kopfWerte.bearbeiter;
  // Durchwahl des Sachbearbeiters (BT-42), sonst bleibt die Zentrale aus dem Fuß
  if (kopfWerte.telefon && /^\+?[\d\s\/()-]{6,}$/.test(kopfWerte.telefon)) r.verkaeuftel = kopfWerte.telefon.trim();

  // Anschriften: Rechnungsempfänger, danach ggf. Versandanschrift
  const iVersand = links.findIndex(l => _SAP_VERSAND.test(l));
  const kaeuferZeilen = iVersand >= 0 ? links.slice(0, iVersand) : links;
  const mails = [];
  const ohneMail = kaeuferZeilen.filter(l => {
    const m = l.match(/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/);
    if (m) mails.push(m[0]);
    return !m;
  });
  if (mails.length) r.kaeufermail = mails[0];                 // BT-49 steht bei manchen Kunden im Anschriftfeld
  const k = _sapAnschrift(ohneMail);
  Object.assign(r, { kaeufer: k.name, kaeuferzusatz: k.zusatz, kaeuferstrasse: k.strasse, kaeuferplz: k.plz, kaeuferstadt: k.stadt, kaeuferland: k.land });
  if (iVersand >= 0) {
    const v = _sapAnschrift(links.slice(iVersand + 1));
    if (v.name && !(v.strasse === k.strasse && v.plz === k.plz)) {
      Object.assign(r, { lieferName: v.name, lieferStrasse: v.strasse, lieferPlz: v.plz, lieferStadt: v.stadt, lieferLand: v.land });
    } else if (v.land) r.lieferLand = v.land;
  }

  // ── Zeilen unterhalb des Kopfs ───────────────────────────────────────────
  const z = fullText.split('\n').map(l => l.trim()).filter(Boolean);
  const SEITENKOPF = /^(?:Beleg|Document)\s+\d+$|^(?:Datum|Date)\s+\d{2}\.\d{2}\.\d{4}\s+(?:Seite|Page)|^(?:Seite|Page)\s*\d+\s*(?:von|of|de)\s*\d+$/i;
  const FUSS = /^[^|]*GmbH\s*·.*\|\s*www\.|^Mail\s+\S+@\S+\s*\||^Geschäftsführung\s/;
  const iZahl = z.findIndex(l => /^(?:Zahlungsbedingungen|Terms of payment|Conditions de paiement)\b/i.test(l));
  const iLief = z.findIndex(l => /^(?:Lieferbedingungen|Terms of delivery|Conditions de livraison)\b/i.test(l));
  let zahlung = '';
  if (iZahl >= 0) {
    const teile = [z[iZahl].replace(/^(?:Zahlungsbedingungen|Terms of payment|Conditions de paiement)\s*/i, '')];
    for (let i = iZahl + 1; i < (iLief > iZahl ? iLief : iZahl + 3); i++) teile.push(z[i]);
    zahlung = teile.filter(Boolean).join('; ');
    // Fälligkeit: Datum „ohne Abzug", sonst das letzte Datum
    const netto = zahlung.match(/(\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})[^;]*?(?:ohne Abzug|without deduction)|(?:Sans déduction jusqu'au|Up to)\s+(\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})\s*(?:without deduction)?(?:;|$)/i);
    const alle = [...zahlung.matchAll(/\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2}/g)].map(m => m[0]);
    const f = netto ? (netto[1] || netto[2]) : alle[alle.length - 1];
    if (f) r.faelligkeitsdatum = datum(f);
  }
  const lieferbedingung = iLief >= 0 ? z[iLief].replace(/^(?:Lieferbedingungen|Terms of delivery|Conditions de livraison)\s*/i, '') : '';

  // ── Positionen ───────────────────────────────────────────────────────────
  const posRe = /^(\d{1,4})\s+(?:Material|Matériel)\s+(.+)$/i;
  const iErste = z.findIndex(l => posRe.test(l));

  // Zwischen Kopf und erster Position: Gewichte, Hinweise (§ 13b, „100% Anzahlung …")
  // und bei Schlussrechnungen der Block der erhaltenen Anzahlungen (BT-113)
  const vorPos = iErste > 0 ? z.slice(Math.max(iLief, iZahl, 0) + 1, iErste) : [];
  const anzZeile = new RegExp('^(' + BETRAG + ')\\s+(' + BETRAG + ')\\s+(' + BETRAG + ')\\s+(' + BETRAG + ')$');
  const vorText = [];
  let gezahlt = 0, imAnz = false;
  for (const l of vorPos) {
    let m;
    if (/^(?:Anzahlungen|Down payments?|Acomptes?)$/i.test(l)) { imAnz = true; continue; }
    if (imAnz && (m = l.match(anzZeile))) { gezahlt += zahl(m[4]); continue; }
    if (imAnz && /Nettobetrag|Net amount|Montant net/i.test(l)) continue;
    imAnz = false;
    if (/^(?:Nettogewicht|Bruttogewicht|Volumen|Net weight|Gross weight|Volume|Poids net|Poids brut)\b/i.test(l)) continue;
    if (SEITENKOPF.test(l) || FUSS.test(l)) continue;
    vorText.push(l);
  }
  if (gezahlt) r.gezahlt = Math.round(gezahlt * 100) / 100;
  const iSumme = z.findIndex(l => /^(?:Gesamtbetrag ohne Steuer|Total net value|Total sans taxe)\b/i.test(l));
  const bereich = iErste >= 0 ? z.slice(iErste, iSumme > iErste ? iSumme : z.length) : [];
  const zeileBetrag = new RegExp('^(.*?)\\s*(' + BETRAG + ')$');
  const mengeRe = new RegExp('^(?:Menge|Quantity|Quantité)\\s+(' + MENGE + ')\\s+(\\S+)$', 'i');
  const proRe = new RegExp('(' + BETRAG + '|-?[\\d.,]+\\s*%)\\s*(?:[A-Z]{3}\\s+)?(?:pro|per|par)\\s+(' + MENGE + ')\\s+(\\S+)', 'i');
  const items2 = [];
  let p = null, imKond = false, warennr = false;
  for (const l of bereich) {
    if (SEITENKOPF.test(l) || FUSS.test(l)) continue;
    let m;
    if ((m = l.match(posRe))) {
      p = { posnr: m[1], text: m[2].trim(), menge: 1, einheit: 'Stk', preis: null, preisMenge: 1, betraege: [], nettowert: null, details: [], notiz: [] };
      items2.push(p); imKond = false; warennr = false;
      continue;
    }
    if (!p) continue;
    if ((m = l.match(/^(?:Kundenmaterial|Customer Material|Matériel du client)\s+(.+)$/i))) { p.details.push('Kundenmaterial ' + m[1]); continue; }
    if ((m = l.match(mengeRe))) { p.menge = zahl(m[1]); p.einheit = /^(?:KG)$/i.test(m[2]) ? 'kg' : 'Stk'; continue; }
    if ((m = l.match(/^(?:Konditionen|Conditions)\b\s*(.*)$/i))) { imKond = true; if (!m[1]) continue; }
    if (imKond && (m = (/^(?:Konditionen|Conditions)\b/i.test(l) ? l.replace(/^(?:Konditionen|Conditions)\s*/i, '') : l).match(zeileBetrag)) && /(?:pro|per|par)\s|%/i.test(m[1])) {
      const betrag = zahl(m[2]);
      const name = m[1].replace(/\s+-?\d[\d.,\s]*\s*(?:%|[A-Z]{3}\s+(?:pro|per|par)\b.*)$/i, '').trim();
      if (/^(?:Nettowert|Net value|Valeur nette)/i.test(name)) p.nettowert = betrag;
      else {
        p.betraege.push(betrag);
        const pro = m[1].match(proRe);
        // Erste Kondition mit „pro" ist der Grundpreis, alles Weitere (Zuschlag, Abschlag) steht in der Beschreibung
        if (p.preis === null && pro && !/%$/.test(pro[1].trim())) { p.preis = zahl(pro[1]); p.preisMenge = zahl(pro[2]) || 1; }
        else p.details.push(`${m[1].trim()} = ${m[2]}`);
      }
      continue;
    }
    imKond = false;
    if (/^(?:Statistische Warennr\.|Commodity code|Code statistique des)\s*$/i.test(l)) { warennr = true; continue; }
    if (/^marchandises$/i.test(l)) continue;
    if (/^(?:Herkunftsland|Country of origin|Pays d.origine)$/i.test(l)) continue;   // ohne Wert                    // zweite Zeile von „Code statistique des marchandises“
    if (warennr && /^\d{6,10}$/.test(l)) { p.details.push('Warennr. ' + l); warennr = false; continue; }
    if ((m = l.match(/^(?:Statistische Warennr\.|Commodity code)\s+(\d+)$/i))) { p.details.push('Warennr. ' + m[1]); continue; }
    if (/^(?:zu Bestellung|Gutschriftsanforderung|Charge|Lieferschein|Delivery note)\b/i.test(l)) { p.notiz.push(l); continue; }
    p.details.push(l);
  }

  // ── Summen, Zuschläge auf Belegebene, Hinweise ───────────────────────────
  let netto = null, satz = null;
  const notiz = [];
  let imBank = false;
  for (let i = iSumme >= 0 ? iSumme : z.length; i < z.length; i++) {
    const l = z[i];
    let m;
    if (SEITENKOPF.test(l) || FUSS.test(l)) continue;
    if ((m = l.match(new RegExp('^(?:Gesamtbetrag ohne Steuer|Total net value|Total sans taxe)\\s+(' + BETRAG + ')$', 'i')))) { netto = zahl(m[1]); continue; }
    if ((m = l.match(new RegExp('^(?:Umsatzsteuer|Value added tax|Taxe|TVA)\\s+([\\d.,]+)\\s*%\\s+(' + BETRAG + ')$', 'i')))) {
      satz = zahl(m[1]); r.steuerbetrag = zahl(m[2]); continue;
    }
    if ((m = l.match(new RegExp('^(?:Endbetrag|Final amount|Montant final)\\s+(' + BETRAG + ')$', 'i')))) { r.gesamtbetrag = zahl(m[1]); continue; }
    // Zuschlag auf Belegebene, z. B. „Verpackungszuschlag 1,14 EUR pro 1 ST 408,12"
    // oder ohne Menge „Frachtzuschlag 130,90", „Freight in Delivery 123.50"
    if (satz === null && netto !== null && (m = l.match(zeileBetrag)) && /[A-Za-zÄÖÜäöüß]{3}/.test(m[1])) {
      const pro = /(?:pro|per|par)\s/i.test(m[1]) ? m[1].match(proRe) : null;
      const betrag = zahl(m[2]);
      const name = (pro ? m[1].replace(/\s*-?[\d.,]+.*$/, '') : m[1]).trim() || 'Zuschlag';
      const menge = pro && zahl(pro[1]) ? Math.round(betrag / (zahl(pro[1]) / (zahl(pro[2]) || 1)) * 1000) / 1000 : 1;
      items2.push({ posnr: '', text: name, menge, einheit: 'Stk', preis: pro ? zahl(pro[1]) : betrag, preisMenge: pro ? zahl(pro[2]) || 1 : 1,
        betraege: [betrag], nettowert: null, details: [], notiz: [], belegebene: true });
      continue;
    }
    if (/^(?:Bankverbindung|Bank details|coordonnées bancaires)\s*:?$/i.test(l)) { imBank = true; continue; }
    if (imBank) { if (/^(?:Kontoinhaber|Account holder|propriétaire du compte)\b/i.test(l)) imBank = false; continue; }
    notiz.push(l);
  }
  const mwst = satz !== null ? satz : 19;

  // Anzahlungsanforderung: Positionen ohne Preis, Betrag nur im Endbetrag („100% Anzahlung …")
  if (!netto && r.gesamtbetrag > 0 && /Anzahlung|down payment|acompte/i.test(vorText.join(' '))) {
    r.rechnungsart = '386';
    const n = mwst > 0 ? Math.round(r.gesamtbetrag / (1 + mwst / 100) * 100) / 100 : r.gesamtbetrag;
    r.steuerbetrag = Math.round((r.gesamtbetrag - n) * 100) / 100;
    if (items2.length === 1) { items2[0].betraege = [n]; items2[0].nettowert = null; items2[0].preis = null; }
    else {
      const namen = items2.map(x => x.text);
      items2.length = 0;
      items2.push({ posnr: '10', text: 'Anzahlung', menge: 1, einheit: 'Stk', preis: null, preisMenge: 1, betraege: [n], nettowert: null, details: namen, notiz: [] });
    }
    netto = n;
  }

  // Steuerart
  const text = fullText;
  if (mwst > 0) r.steuerkategorie = 'S';
  else if (/Steuerschuldnerschaft|§\s*13b|reverse charge|autoliquidation/i.test(text)) r.steuerkategorie = 'AE';
  else if (/innergemeinschaftlich|intra-?community|intracommunautaire/i.test(text)) r.steuerkategorie = 'K';
  else if (/export|Ausfuhr/i.test(text)) r.steuerkategorie = 'G';
  if (r.steuerkategorie === 'K' && !r.lieferLand && r.kaeuferland && r.kaeuferland !== 'DE') r.lieferLand = r.kaeuferland;
  if (r.steuerkategorie === 'K' && !r.lieferdatum) r.lieferdatum = r.rechnungsdatum;

  // Gutschrift ohne Zahlungsziel (BR-CO-25)
  if (!zahlung && !r.faelligkeitsdatum && r.rechnungsart === '381') zahlung = 'Gutschrift';

  const kopfZeilen = [];
  if (kopfWerte.auftrag) kopfZeilen.push('Unsere Auftragsnummer ' + kopfWerte.auftrag);
  if (lieferbedingung) kopfZeilen.push('Lieferbedingung: ' + lieferbedingung);
  r.notiz = [zahlung ? 'Zahlungsbedingung: ' + zahlung : '', ...kopfZeilen, ...vorText, notiz.join('\n')]
    .filter((x, i, a) => x && a.indexOf(x) === i).join('\n');

  const fertig = items2.map((x, i) => {
    const gesamt = x.nettowert !== null ? x.nettowert : x.betraege.reduce((s, b) => s + b, 0);
    const menge = x.menge || 1;
    const gedruckt = x.preis !== null ? x.preis / (x.preisMenge || 1) : gesamt / menge;
    return {
      posnr: x.posnr || String((parseInt((items2[i - 1] || {}).posnr, 10) || 0) + 10),
      beschreibung: x.text,
      details: x.details.join('\n'),
      positionsnotiz: x.notiz.join('\n'),
      menge,
      einheit: x.einheit,
      einzelpreis: _preisAusGesamt(Math.round(gesamt * 100) / 100, menge, gedruckt),
      mwst,
    };
  });
  const erwartet = netto !== null ? netto + items2.filter(x => x.belegebene).reduce((s, x) => s + x.betraege[0], 0) : null;
  r.positionen = _validateAndFallback(fertig, erwartet, mwst);
  return r;
}

/**
 * Anschriftzeilen: Name, ggf. Zusatz, Straße, PLZ und Ort, Land.
 * Formate: „10115 Berlin", „SE-411 01 STADT / SCHWEDEN", „110 00 STADT",
 * britisch Ort und Postcode auf eigenen Zeilen („SAMPLETON", „AB1 2CD").
 */
function _sapAnschrift(zeilen) {
  const a = zeilen.map(l => l.trim()).filter(Boolean);
  const r = { name: '', zusatz: '', strasse: '', plz: '', stadt: '', land: 'DE' };
  if (!a.length) return r;
  const landCode = l => (/^[A-ZÄÖÜß ]{3,30}$/.test(l) ? _countryCode(l, true) : '');
  if (a.length > 2 && landCode(a[a.length - 1])) r.land = landCode(a.pop());
  let iOrt = -1;
  for (let i = a.length - 1; i > 0; i--) {
    if (/^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/.test(a[i]) && i > 1) {          // britischer Postcode
      r.plz = a[i]; r.stadt = a[i - 1]; iOrt = i - 1; break;
    }
    const m = a[i].match(/^(?:[A-Z]{1,2}-)?(\d{3}\s\d{2}|\d{4,6})\s+(.+?)(?:\s*\/\s*[A-ZÄÖÜß ]+)?$/);
    if (m) { r.plz = m[1]; r.stadt = m[2].trim(); iOrt = i; break; }
  }
  if (iOrt < 0) { r.name = a[0]; r.strasse = a.slice(1).join(', '); return r; }
  r.strasse = iOrt >= 2 ? a[iOrt - 1] : '';
  const vorStrasse = a.slice(0, iOrt >= 2 ? iOrt - 1 : iOrt);
  const RECHTSFORM = /\b(?:GmbH|AG|KG|SE|Ltd\.?|Limited|S\.?A\.?|a\.\s?s\.|s\.r\.o\.|S\.p\.A\.|S\.r\.l\.|Inc\.?|AB|BV|NV|Co\.)\b/i;
  r.name = vorStrasse[0] || '';
  const rest = vorStrasse.slice(1);
  // Rechtsform in der zweiten Zeile („Muster-Armaturen" / „Beispiel GmbH & Co. KG") gehört zum Namen
  if (rest.length && !RECHTSFORM.test(r.name) && RECHTSFORM.test(rest[0])) r.name += ' ' + rest.shift();
  r.zusatz = rest.join(', ');
  return r;
}

/* ══════════════════════════════════════════════════════
   EIS · DIHAG Gienanth (SAP-Formular mit VDA-Feldnummern)
   Rechnung, Lastschrift (Überschrift „Rechnung"), Gutschrift, Anzahlung;
   deutsch oder englisch (Invoice, Credit Memo, Down payment req.).
   Kopffelder stehen als Beschriftung mit Wert in der nächsten Zeile.
══════════════════════════════════════════════════════ */
function _isEisInvoice(text) {
  return /Ramsener\s+Str/i.test(text) && /(Konto bei Empfänger|account number at recipient)/i.test(text);
}

const _EIS_DATUM = /(\d{2}\.\d{2}\.\d{4})/;
const _EIS_FUSS = /^(?:DIHAG Gienanth GmbH\s*·|Handelsregister\s+Amtsgericht|IBAN\s+DE\d{2}\s)/;
const _EIS_SEITENKOPF = /^(?:Rechnung|Gutschrift|Lastschrift|Invoice|Credit\s+Memo|Credit\s+note|Down\s+payment\s+req\.?)\s+Nr\.?\s*(\d{6,10})\s+(?:vom|from)\s+(\d{2}\.\d{2}\.\d{4})/i;
const _EIS_TITEL = /^(?:Rechnung|Gutschrift|Lastschrift|Invoice|Credit\s+Memo|Credit\s+note|Down|payment\s+req\.?|Anzahlung\w*|Schlussrechnung)$/i;

/**
 * Bestellblock (10) bis (14) nach Spalten lesen. Im Fließtext lassen sich die Felder nicht sicher
 * trennen: Eine umgebrochene Bestellnummer, „Ihr Zeichen“ und die Auftragsnummer stehen dort als
 * lose Zahlen hintereinander (17.12.2026). Die Beschriftungen geben die linken Kanten vor.
 * @returns {{bestellnummer, datum, kontakt, durchwahl, auftrag}|null} null = Beschriftungen fehlen
 */
function _eisBestellblock(items) {
  const alle = items || [];
  const l10 = alle.find(i => /^\(10\)/.test(i.text));
  if (!l10) return null;
  const seite = alle.filter(i => (i.page || 0) === (l10.page || 0));
  const kante = re => { const i = seite.find(k => Math.abs(k.y - l10.y) < 3 && k.x > l10.x && re.test(k.text)); return i ? i.x - 3 : null; };
  const kanten = [/^\(11\)/, /^(?:Datum|date)$/i, /^\(12\)/, /^\(13\)/, /^\(14\)/].map(kante);
  if (kanten.some((k, i) => k === null || (i && k <= kanten[i - 1]))) return null;
  // Nach unten begrenzt die nächste Beschriftungszeile „frei (20) unfrei (15) …“
  const darunter = seite.filter(i => i.y < l10.y - 12 && /^\((?:15|19|20|21)\)|^(?:frei|free)\b/i.test(i.text)).map(i => i.y);
  const unten = darunter.length ? Math.max(...darunter) + 3 : l10.y - 32;
  const feld = n => {
    const rechts = n + 1 < kanten.length ? kanten[n + 1] : Infinity;
    const inhalt = seite.filter(i => i.x >= kanten[n] && i.x < rechts && i.y < l10.y - 3 && i.y > unten
      && !/^(?:Auftragsnummer|order number)$/i.test(i.text.trim())).sort((a, b) => b.y - a.y || a.x - b.x);
    let wert = '', vorher = null;
    for (const i of inhalt) {
      const t = i.text.trim();
      if (!t) continue;
      // Neue Zeile: Füllte die vorige ihre Spalte aus, hat SAP mitten im Wort umbrochen.
      // Die Durchwahl (13) bekommt immer ein Leerzeichen, so bleibt sie lesbar.
      const neu = vorher && vorher.y - i.y > 3;
      const voll = neu && n !== 3 && (/[-\/+_.]$/.test(wert) || rechts + 3 - (vorher.x + (vorher.w || 0)) < 12);
      const eng = vorher && !neu && i.x - (vorher.x + (vorher.w || 0)) < 2;
      wert += (!wert || voll || eng ? '' : ' ') + t;
      vorher = i;
    }
    return wert;
  };
  const [bestellnummer, datum, kontakt, durchwahl, auftrag] = kanten.map((_, n) => feld(n));
  return { bestellnummer, datum, kontakt, durchwahl, auftrag };
}

function extractEis(fullText, spalten) {
  const z = fullText.split('\n').map(l => l.trim()).filter(Boolean);
  const r = {};
  const idx = (re, ab = 0) => { for (let i = ab; i < z.length; i++) if (re.test(z[i])) return i; return -1; };

  // ── Kopf bis zur Kundennummer ────────────────────────────────────────────
  const iKunde = idx(/^(?:Kundennummer|customer number)\b/i);
  const kopf = z.slice(0, iKunde > 0 ? iKunde : 20);
  const kopfText = kopf.join('\n');
  if (/^(?:Gutschrift|Credit\s+(?:Memo|note))\b/im.test(kopfText)) r.rechnungsart = '381';
  else if (/^(?:Down$|Anzahlung)/im.test(kopfText)) r.rechnungsart = '386';
  else r.rechnungsart = '380';

  const seitenkopf = z.map(l => l.match(_EIS_SEITENKOPF)).find(Boolean);
  const benutzt = new Set();
  // Belegnummer: Zeile nach „Nummer" bzw. „no." (nicht „delivery note no.")
  const iNr = kopf.findIndex(l => (/(?:^|\s)Nummer$/.test(l) || /(?:^|\s)no\.$/i.test(l)) && !/delivery note no\./i.test(l));
  if (iNr >= 0) {
    for (let k = iNr + 1; k <= iNr + 2 && k < kopf.length; k++) {
      const m = kopf[k].match(/(?:^|\s)(\d{6,10})$/);
      // Steht nur die Nummer in der Zeile, ist sie verbraucht; sonst trägt die Zeile auch PLZ und Ort
      if (m) { r.rechnungsnummer = m[1]; if (kopf[k] === m[1]) benutzt.add(k); break; }
    }
  }
  if (!r.rechnungsnummer && seitenkopf) r.rechnungsnummer = seitenkopf[1];
  // Belegdatum: Zeile nach „Datum" bzw. „date"
  const iDat = kopf.findIndex(l => /(?:^|\s)(?:Datum|date)$/.test(l) && !/dispatch date$/i.test(l));
  for (let k = iDat + 1; iDat >= 0 && k <= iDat + 2; k++) {
    const m = (z[k] || '').match(_EIS_DATUM);
    if (m) { r.rechnungsdatum = _deDate(m[1]); if (k < kopf.length) benutzt.add(k); break; }
  }
  if (!r.rechnungsdatum && seitenkopf) r.rechnungsdatum = _deDate(seitenkopf[2]);
  // Versanddatum (4) = Leistungsdatum
  const iVers = kopf.findIndex(l => /(?:Versanddatum|dispatch date)$/i.test(l));
  if (iVers >= 0 && /^\d{2}\.\d{2}\.\d{4}$/.test(kopf[iVers + 1] || '')) {
    r.lieferdatum = _deDate(kopf[iVers + 1]); benutzt.add(iVers + 1);
  }
  // Reine Zahlenzeilen im Kopf: Lieferschein (80…) und Konto bei Empfänger
  kopf.forEach((l, k) => {
    if (k < 2 || benutzt.has(k) || !/^\d[\d ]*$/.test(l)) return;
    benutzt.add(k);
    for (const t of l.split(/\s+/)) {
      if (/^80\d{6}$/.test(t)) r.lieferscheinnummer = r.lieferscheinnummer || t;
      else if (!r.lieferantennummer) r.lieferantennummer = t;   // BT-29: unser Konto beim Kunden
    }
  });

  // Rechnungsadresse: übrige Kopfzeilen ohne Beschriftungen, Titel und Werte
  const adresse = [];
  kopf.forEach((l, k) => {
    if (k < 2 || benutzt.has(k)) return;
    if (/Konto bei Empfänger|account number|Rechnungsadresse|invoice address|Versanddatum|dispatch date/i.test(l)) return;
    if (_EIS_TITEL.test(l) || /^(?:Datum|date|Nummer|no\.)$/i.test(l) || /^\d{2}\.\d{2}\.\d{4}$/.test(l)) return;
    let rein = l.replace(/\s+(?:Nummer|no\.|Datum|date)$/i, '').trim();
    if (r.rechnungsnummer && rein.endsWith(' ' + r.rechnungsnummer)) rein = rein.slice(0, -r.rechnungsnummer.length).trim();
    if (rein) adresse.push(rein);
  });
  // Konto bei Empfänger mit Buchstaben (z. B. 120069EISE01) steht in der Zeile des Namens: Nummer abtrennen (BT-29)
  const konto = adresse.length ? adresse[0].match(/^([A-Z0-9]{6,})\s+(\S.*)$/) : null;
  if (konto && /[A-Z]/.test(konto[1]) && /\d{4}/.test(konto[1])) {
    if (!r.lieferantennummer) r.lieferantennummer = konto[1];
    adresse[0] = konto[2];
  }
  Object.assign(r, _eisAdresse(adresse));

  // Kundennummer und USt-IdNr. des Kunden
  if (iKunde >= 0) {
    const werte = (z[iKunde + 1] || '').split(/\s+/);
    const nr = werte.find(t => /^\d{5,10}$/.test(t));
    const vat = werte.find(t => /^[A-Z]{2}[A-Z0-9]{5,14}$/.test(t) && !/^Page/i.test(t));
    if (nr) r.kundennummer = nr;
    if (vat) r.kaeufervat = vat;
  }

  // ── Bestellblock (10) bis (14) ───────────────────────────────────────────
  const i10 = idx(/^\(10\)\s*(?:Ihr Zeichen|your reference)/i);
  const i20 = idx(/^(?:frei|free)\s*\(20\)/i);
  let auftrag = '', bestelldatum = '';
  if (spalten) {
    if (spalten.bestellnummer) r.bestellnummer = spalten.bestellnummer;
    if (/^[A-Za-zÄÖÜäöüß][^\d]*$/.test(spalten.kontakt)) r.verkaeufkontakt = spalten.kontakt;
    if (/^[+(]?\d[\d\s()\/-]{4,}$/.test(spalten.durchwahl)) r.verkaeuftel = spalten.durchwahl;
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(spalten.datum)) bestelldatum = spalten.datum;
    if (/^\d{3,10}$/.test(spalten.auftrag)) auftrag = spalten.auftrag;
  } else if (i10 >= 0 && i20 > i10) {
    // Ohne erkannte Spalten (Beschriftung fehlt oder falsch gelesen): aus dem Fließtext
    const block = z.slice(i10 + 1, i20).filter(l => !/^Auftragsnummer$/i.test(l));
    const erste = block[0] || '';
    // „Bestellnummer Nachname Vorname Durchwahl", die Durchwahl kann fehlen
    const m = erste.match(/^(\S+)\s+([A-Za-zÄÖÜäöüß][^\d]*?)(?:\s+((?:\(0\)\s*)?\d[\d\/\- ]{4,}))?$/);
    if (m) {
      r.bestellnummer = m[1];
      r.verkaeufkontakt = m[2].trim();
      if (m[3]) r.verkaeuftel = m[3].trim();
    } else if (/^\S+$/.test(erste)) r.bestellnummer = erste;
    block.slice(1).forEach(l => {
      const d = l.match(/^(\d{2}\.\d{2}\.\d{4})((?:\s+\d+){0,2})$/);
      if (d && !bestelldatum) {
        bestelldatum = d[1];
        for (const zahl of d[2].trim().split(/\s+/).filter(Boolean)) {
          // Englisches Formular: der Rest der Durchwahl rutscht hinter das Bestelldatum. Nur ergänzen, wenn
          // sie nach der Anlage 408 abbricht, sonst ist die Zahl die Auftragsnummer (Feld 14, 17.12.2026)
          if (/408[\s\/-]*$/.test(r.verkaeuftel || '') && /^\d{1,3}$/.test(zahl)) r.verkaeuftel += ' ' + zahl;
          else if (/^\d{3,10}$/.test(zahl) && !auftrag) auftrag = zahl;
        }
      } else if (/^\d{3,10}$/.test(l) && !auftrag) auftrag = l;
    });
  }

  // Kontakt des Rechnungsstellers (BT-41 bis BT-43): SAP druckt „Nachname Vorname",
  // die Mail folgt dem Muster vorname.nachname@dihag-gienanth.com
  if (r.verkaeufkontakt) r.verkaeuferemail = _eisKontaktMail(r.verkaeufkontakt);
  if (!r.verkaeuftel) r.verkaeuftel = '+49 6351 408-0';

  // ── Lieferbedingung (15) ─────────────────────────────────────────────────
  let lieferbedingung = '';
  if (i20 >= 0) {
    const l1 = (z[i20 + 1] || '').replace(/\s+(?:gewicht|weight)$/i, '').trim();
    const l2 = (z[i20 + 2] || '').replace(/^X\s*/, '').replace(/(?:\s+[\d.]+){1,2}$/, '')
      .replace(/\s+(?:LKW|Bahn|Schiff|See\w*|Luft\w*|Paket\w*|Spedition|Kurier|Abholung)$/i, '').trim();
    lieferbedingung = [l1, /^[A-Za-zÄÖÜäöüß][\wÄÖÜäöüß .\/-]*$/.test(l2) ? l2 : ''].filter(Boolean).join(' ');
  }

  // ── Versandanschrift (25) und Zahlungsbedingung ──────────────────────────
  const i25 = idx(/^\(25\)\s*(?:Versandanschrift|shipping-address)/i);
  let zahlung = '';
  if (i25 >= 0) {
    let l1 = z[i25 + 1] || '';
    const zb = l1.match(/\s(\d+\s+(?:Tage|days)\b.*|sofort.*|immediately.*)$/i);
    if (zb) { zahlung = zb[1].trim(); l1 = l1.slice(0, zb.index).trim(); }
    const strasse = (z[i25 + 2] || '').replace(/\s*(?:Fälligkeitsdatum|Due date)\s*:.*$/i, '').trim();
    const m = l1.match(/^(\d{6,8})\s+(.+?)\s+(\d{5})\s+(.+)$/);
    if (m && m[1] !== r.kundennummer) {
      // SAP kürzt den Namen auf 35 Zeichen: gleicher Anfang wie der Kunde → voller Name
      const kurz = m[2].replace(/\s+\S{0,3}$/, '');
      const name = r.kaeufer && kurz.length > 10 && r.kaeufer.startsWith(kurz) ? r.kaeufer : m[2];
      Object.assign(r, { lieferName: name, lieferStrasse: strasse, lieferPlz: m[3], lieferStadt: m[4], lieferLand: 'DE' });
    }
  }
  const faellig = fullText.match(/(?:Fälligkeitsdatum|Due date)\s*:\s*(\d{2}\.\d{2}\.\d{4})/i);
  if (faellig) r.faelligkeitsdatum = _deDate(faellig[1]);

  // ── Positionen ───────────────────────────────────────────────────────────
  const iPos = idx(/^Pos\.\s*\(21\)/i);
  const iSumme = idx(/^(?:Summe Positionen|Total Amount Before Tax)\b/i, iPos + 1);
  const bereich = iPos >= 0 ? z.slice(iPos + 1, iSumme > iPos ? iSumme : z.length) : [];
  const kopfNotiz = [];
  const items = [];
  let offen = null, imShipTo = false, shipTo = [];
  const posRe = /^(\d{3})\s+(.+?)\s+(\d{1,3}(?:\.\d{3})*(?:,\d+)?)\s+(\d)(?:\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2}))?$/;
  for (const l of bereich) {
    if (_EIS_FUSS.test(l) || _EIS_SEITENKOPF.test(l) || /^\(2[78]\)|^Pos\.\s*\(21\)/i.test(l)) continue;
    let m;
    if ((m = l.match(posRe))) {
      offen = { posnr: _normPosNr(m[1]), text: m[2], menge: _parseDE(m[3]), preis: m[5] ? _parseDE(m[5]) : null,
        gesamt: m[6] ? _parseDE(m[6]) : null, einheit: 'Stk', preiseinheit: 1, details: [], notiz: [] };
      items.push(offen);
      imShipTo = false;
      continue;
    }
    if (!offen) {
      // Zeilen vor der ersten Position: Bezug, Grund, abweichende Anschriften
      if (/^Ship to ad+ress/i.test(l)) { imShipTo = true; continue; }
      if (/^Bill to/i.test(l)) { imShipTo = false; }
      if (imShipTo) { shipTo.push(l); continue; }
      kopfNotiz.push(l);
      continue;
    }
    if (offen.gesamt === null && (m = l.match(/^(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})$/))) {
      offen.preis = _parseDE(m[1]); offen.gesamt = _parseDE(m[2]);
      continue;
    }
    if ((m = l.match(/^(.*?)\s*\/\s*(\d+)\s+([A-Z]{1,4})$/))) {
      offen.preiseinheit = parseInt(m[2], 10) || 1;
      offen.einheit = /^(?:KG)$/i.test(m[3]) ? 'kg' : /^(?:M)$/i.test(m[3]) ? 'm' : 'Stk';
      if (m[1]) offen.details.push(/^\S+$/.test(m[1]) ? 'Sach-Nr. ' + m[1] : m[1]);
      continue;
    }
    if ((m = l.match(/^Gesamtnettowert\s+[\d.]+,\d{2}\s+(-?[\d.]+,\d{2})$/i))) {
      offen.gesamt = _parseDE(m[1]);                      // Preis inkl. Zuschlägen
      continue;
    }
    if (/^\+{3,}$/.test(l)) continue;
    if (/^(?:LS\s+\d|Lieferschein|Auftragsnummer|Bestellnummer|Neuberechnung|#\d)/i.test(l)) { offen.notiz.push(l); continue; }
    offen.details.push(l);
  }

  // ── Summen und Hinweise nach den Positionen ──────────────────────────────
  let netto = null, satz = null;
  const notiz = [];
  const anzahlungen = [];
  let imAnzahlung = false;
  for (let i = iSumme >= 0 ? iSumme : z.length; i < z.length; i++) {
    const l = z[i];
    let m;
    // Schlussrechnung: Block der erhaltenen Anzahlungen (BT-113)
    if (/^(?:payments received until|erhaltene Anzahlungen|Anzahlungen bis)/i.test(l)) { imAnzahlung = true; continue; }
    if (imAnzahlung) {
      if ((m = l.match(/^(\d{6,10})\s*\/\s*(\d{2}\.\d{2}\.\d{4})\s+[\d,]+\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})$/))) {
        anzahlungen.push({ nr: m[1], datum: m[2], netto: _parseDE(m[3]), steuer: _parseDE(m[4]), brutto: _parseDE(m[5]) });
        continue;
      }
      if (/^(?:invoice no\.?\s*\/\s*date|Rechnungs?-?\s*Nr\.?\s*\/\s*Datum|total amount\s+[\d,]+\s|Summe\s+[\d,]+\s|remaining amount|Restbetrag|VAT\s+[\d,]+\s*%|MwSt\.?\s+[\d,]+\s*%|due remaining|fälliger Restbetrag)/i.test(l)) continue;
      imAnzahlung = false;
    }
    if ((m = l.match(/^(?:Summe Positionen|Total Amount Before Tax)\s+(-?[\d.]+,\d{2})$/i))) { netto = _parseDE(m[1]); continue; }
    if ((m = l.match(/^(?:Umsatzsteuer|German VAT)\s+(\d{1,2},\d{2})\s*%?\s+(-?[\d.]+,\d{2})$/i))) {
      satz = _parseDE(m[1]); r.steuerbetrag = _parseDE(m[2]); continue;
    }
    if ((m = l.match(/^(?:Endbetrag|Total Amount)\s+(-?[\d.]+,\d{2})$/i))) { r.gesamtbetrag = _parseDE(m[1]); continue; }
    if (_EIS_FUSS.test(l) || _EIS_SEITENKOPF.test(l) || /^-{5,}$|^signat/i.test(l)) continue;
    notiz.push(l);
  }
  const mwst = satz !== null ? satz : 19;

  // Schlussrechnung: bereits gezahlte Anzahlungen abziehen
  if (anzahlungen.length) {
    r.gezahlt = Math.round(anzahlungen.reduce((s, a) => s + a.brutto, 0) * 100) / 100;
    notiz.unshift('Anzahlungen: ' + anzahlungen.map(a => `${a.nr} vom ${a.datum} über ${a.brutto.toFixed(2).replace('.', ',')} EUR`).join('; '));
    if (!r.vorrechnungsnummer && anzahlungen.length === 1) {
      r.vorrechnungsnummer = anzahlungen[0].nr; r.vorrechnungsdatum = _deDate(anzahlungen[0].datum);
    }
  }

  // Bezug auf die ursprüngliche Rechnung (Gutschrift)
  const bezugText = kopfNotiz.concat(notiz).join(' ');
  const bezug = bezugText.match(/(?:GS\s+zu\s+RE|Credit note for invoice no\.?)\s*#?\s*(\d{6,10})\s+(?:vom|from)\s+(\d{2})[.\/](\d{2})[.\/](\d{4})/i);
  if (bezug) { r.vorrechnungsnummer = bezug[1]; r.vorrechnungsdatum = `${bezug[4]}-${bezug[3]}-${bezug[2]}`; }

  // Lieferort aus „Ship to adress" (letzte Zeile = Land), sonst Land des Kunden
  if (shipTo.length) {
    const land = _countryCode(shipTo[shipTo.length - 1]);
    if (/^[A-Z]{2}$/.test(land)) r.lieferLand = land;
  }
  if (!r.lieferLand && r.kaeuferland && r.kaeuferland !== 'DE') r.lieferLand = r.kaeuferland;

  // Leistungsdatum bei Sammelrechnung: letztes Lieferscheindatum
  if (!r.lieferdatum) {
    const ls = [...fullText.matchAll(/\bLS\s+\d{8}\s+vom\s+(\d{2}\.\d{2}\.\d{4})/g)].map(m => _deDate(m[1])).sort();
    if (ls.length) r.lieferdatum = ls[ls.length - 1];
  }

  // Steuerart
  if (mwst > 0) r.steuerkategorie = 'S';
  else if (/innergemeinschaftlich|intra[- ]?(?:EU|community)/i.test(fullText)) r.steuerkategorie = 'K';
  else if (/Tax-Exempt Export|Ausfuhr/i.test(fullText)) r.steuerkategorie = 'G';
  // Innergemeinschaftlich braucht ein Leistungsdatum (BR-IC-11). Ohne Versand
  // (Lastschrift, Gutschrift) gilt das Belegdatum.
  if (r.steuerkategorie === 'K' && !r.lieferdatum) r.lieferdatum = r.rechnungsdatum;

  // Gutschrift ohne Zahlungsziel: EN 16931 verlangt Fälligkeit oder Zahlungsbedingung (BR-CO-25)
  if (!zahlung && !r.faelligkeitsdatum && r.rechnungsart === '381') zahlung = 'Gutschrift';

  // Hinweis (BT-22): Bestellung, Lieferbedingung, Zahlungsbedingung, Texte des Belegs
  const kopfZeilen = [];
  if (r.bestellnummer) kopfZeilen.push(`Bestellung ${r.bestellnummer}${bestelldatum ? ' vom ' + bestelldatum : ''}${auftrag ? ', unsere Auftragsnummer ' + auftrag : ''}`);
  if (lieferbedingung) kopfZeilen.push('Lieferbedingung: ' + lieferbedingung);
  r.notiz = [zahlung ? 'Zahlungsbedingung: ' + zahlung : '', ...kopfZeilen, kopfNotiz.join('\n'), notiz.join('\n')]
    .filter(Boolean).join('\n');

  const fertig = items.filter(p => p.gesamt !== null).map(p => {
    const gedruckt = p.preis !== null ? p.preis / p.preiseinheit : 0;
    return {
      posnr: p.posnr,
      beschreibung: p.text,
      details: p.details.join('\n'),                  // BT-154
      positionsnotiz: p.notiz.join('\n'),             // BT-127
      menge: p.menge || 1,
      einheit: p.einheit,
      einzelpreis: _preisAusGesamt(p.gesamt, p.menge || 1, gedruckt),
      mwst,
    };
  });
  r.positionen = _validateAndFallback(fertig, netto, mwst);
  return r;
}

/** „Müller Anna" → anna.mueller@dihag-gienanth.com */
function _eisKontaktMail(name) {
  const teile = String(name || '').trim().toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .split(/\s+/).map(t => t.replace(/[^a-z-]/g, '')).filter(Boolean);
  if (teile.length < 2) return '';
  const nachname = teile[0], vorname = teile.slice(1).join('-');
  return `${vorname}.${nachname}@dihag-gienanth.com`;
}

/** Erzeugt das Werk E-Rechnungen nur für Kunden im Inland (Registry _nurInland)? */
function werkNurInland(werk) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  return !!(e && e._nurInland);
}

/** Postfach, aus dem der Outlook-Entwurf des Werks gehen soll (Registry _versandPostfach), sonst ''. */
function werkVersandPostfach(werk) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  return (e && e._versandPostfach) || '';
}

/** Grußzeilen der Rechnungsmail des Werks (Registry _mailGruss), sonst [] = Ansprechpartner aus der Rechnung. */
function werkMailGruss(werk) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  return (e && Array.isArray(e._mailGruss)) ? e._mailGruss.slice() : [];
}

/** Schlussformel der Rechnungsmail (Registry _mailGrussformel), sonst „Mit freundlichen Grüßen“. */
function werkMailGrussformel(werk) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  return (e && e._mailGrussformel) || 'Mit freundlichen Grüßen';
}

/**
 * Unterschrift der Rechnungsmail mit den Angaben dessen, der die Mail verschickt (Registry _mailAbsender),
 * statt des Ansprechpartners aus der Rechnung. name ist der Anzeigename des Postfachs („Nachname, Vorname“
 * oder „Vorname Nachname“), mail die Adresse des Postfachs. Gibt die Zeilen zurück, [] ohne Absender-Angaben
 * oder bei einem Werk ohne diese Regel (dann gilt die Unterschrift mit dem Ansprechpartner).
 */
function werkMailAbsenderUnterschrift(werk, name, mail) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  const regel = e && e._mailAbsender;
  const adresse = String(mail || '').trim();
  if (!regel || !adresse) return [];
  let n = String(name || '').trim();
  const komma = n.match(/^([^,]+),\s*(.+)$/);
  if (komma) n = komma[2].trim() + ' ' + komma[1].trim();
  if (n.includes('@')) n = '';
  return [n, e.verkaeufer, regel.telefon ? 'Tel.: ' + regel.telefon : '', adresse].filter(Boolean);
}

/** Braucht eine Drittlandrechnung des Werks das unterschriebene Original (Registry _drittlandUnterschrift)? */
function werkDrittlandUnterschrift(werk) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  return !!(e && e._drittlandUnterschrift);
}

/* ── Stammdaten des Rechnungsstellers: im Konverter gesperrt ──
 * Denis, 11.11.2026: komplett gesperrt, auch nicht nach Rückfrage zu entsperren. Sie kommen nur aus der
 * Registry oben, geändert werden sie dort über einen Commit der IT. Ansprechpartner, Telefon und
 * Kontakt-Mail gehören nicht dazu. */
const STAMMDATEN_FELDER = {
  verkaeufer: 'Firma', verkaeufstrasse: 'Straße', verkaeufplz: 'PLZ', verkaeufstadt: 'Ort', verkaeufland: 'Land',
  verkaeufervat: 'USt-IdNr.', verkaeufersteuernr: 'Steuernummer', iban: 'IBAN', bic: 'BIC',
  handelsregister: 'Registergericht', registernr: 'Registernummer', geschaeftsfuehrung: 'Geschäftsführung',
};

/** Stammdaten eines aktiven Werks, im Reiter „Manuelle Rechnung“ mit den Abweichungen aus _manuell. null = kein aktives Werk. */
function werkStammdaten(werk, manuell) {
  const e = _COMPANY_REGISTRY[String(werk || '').toUpperCase()];
  if (!e || e._aktiv === false || !e._detect) return null;
  const s = {};
  for (const k of Object.keys(STAMMDATEN_FELDER)) s[k] = e[k] || '';
  if (!s.verkaeufland) s.verkaeufland = 'DE';
  if (manuell && e._manuell) for (const k of Object.keys(STAMMDATEN_FELDER)) if (e._manuell[k]) s[k] = e._manuell[k];
  return s;
}

/**
 * Welche Stammdaten weichen von denen des Werks ab? Liefert die Feldnamen, leer heißt: alles passt.
 * beleg: die erkannten Daten des hochgeladenen PDF. Stammt es vom selben Werk, gelten zusätzlich dessen
 * IBAN und BIC (Factoring, Zahlungskonto laut Beleg) und dessen Werte für Felder ohne Eintrag in der Registry.
 */
function stammdatenAbweichungen(werk, daten, beleg, manuell) {
  const soll = werkStammdaten(werk, manuell);
  if (!soll) return ['Werk ' + (werk || '?') + ' ohne Stammdaten'];
  const vomWerk = beleg && String(beleg.gesellschaft || '').toUpperCase() === String(werk).toUpperCase() ? beleg : null;
  const norm = (k, x) => {
    const s = String(x == null ? '' : x).trim().replace(/\s+/g, ' ');
    return k === 'iban' || k === 'bic' ? s.replace(/ /g, '').toUpperCase() : s;
  };
  const d = daten || {};
  const out = [];
  for (const [k, name] of Object.entries(STAMMDATEN_FELDER)) {
    const erlaubt = [];
    if (soll[k]) erlaubt.push(soll[k]);
    if (vomWerk && (k === 'iban' || k === 'bic') && vomWerk[k]) erlaubt.push(vomWerk[k]);
    if (!soll[k]) erlaubt.push(vomWerk ? vomWerk[k] : '');
    if (!erlaubt.some(x => norm(k, x) === norm(k, d[k]))) out.push(name);
  }
  return out;
}

/** Die Stammdaten fürs Formular: vom Beleg, wenn er von diesem Werk stammt, sonst aus der Registry. */
function stammdatenFuerWerk(werk, beleg, manuell) {
  const soll = werkStammdaten(werk, manuell);
  if (!soll) return null;
  const vomWerk = beleg && String(beleg.gesellschaft || '').toUpperCase() === String(werk).toUpperCase() ? beleg : null;
  if (!vomWerk) return soll;
  const s = {};
  for (const k of Object.keys(STAMMDATEN_FELDER)) s[k] = vomWerk[k] || soll[k];
  return s;
}

// Britische Postleitzahl (Outward + Inward Code): DL1 4PW, CV21 2DX, SW1A 1AA
const _PLZ_UK = /[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}/;
const _PLZ_REST = /\s+(\S.*)$/;       // Ort hinter der Postleitzahl
const _PLZ_DAVOR = /^(.+?)[,\s]+/;   // Ort vor der Postleitzahl

/** Britische Postleitzahl mit Leerzeichen vor dem Inward Code: NN118NU wird NN11 8NU. */
function _ukPlz(s) {
  const k = String(s).replace(/\s+/g, '');
  return k.slice(0, -3) + ' ' + k.slice(-3);
}

/**
 * Zeile mit Postleitzahl: { plz, stadt, uk } oder null. stadt ist leer, wenn die Zeile nur
 * die Postleitzahl trägt (britische Anschrift: Ort davor, Postleitzahl allein in der Zeile).
 */
function _plzZeile(zeile) {
  const z = String(zeile || '').trim();
  let m;
  if ((m = z.match(new RegExp('^(' + _PLZ_UK.source + ')$')))) return { plz: _ukPlz(m[1]), stadt: '', uk: true };
  if ((m = z.match(new RegExp('^(' + _PLZ_UK.source + ')' + _PLZ_REST.source)))) return { plz: _ukPlz(m[1]), stadt: m[2], uk: true };
  if ((m = z.match(new RegExp(_PLZ_DAVOR.source + '(' + _PLZ_UK.source + ')$')))) return { plz: _ukPlz(m[2]), stadt: m[1], uk: true };
  if ((m = z.match(/^(\d{4}\s?[A-Z]{2})\s+(\S.*)$/))) return { plz: m[1], stadt: m[2] };       // Niederlande
  if ((m = z.match(/^(\d{2}-\d{3})\s+(\S.*)$/))) return { plz: m[1], stadt: m[2] };            // Polen
  if ((m = z.match(/^((?:\d{4,6}|\d{3}\s\d{2}))\s+(\S.*)$/))) return { plz: m[1], stadt: m[2] };
  if (/\d{3}[- ]?\d{2,4}$/.test(z) && (m = z.match(/^(.+?)[,\s]+([A-Z]{0,2}\s?\d{3,6}(?:-\d{3,4})?)$/))) return { plz: m[2].trim(), stadt: m[1] };
  return null;
}

// Zeile, die nach Straße aussieht: mit Hausnummer oder einem der üblichen Wörter
const _STRASSE = /\d|\b(?:Road|Street|Lane|Way|Avenue|Drive|Park|Close|Square|Court|Place|Estate|Straße|Strasse|Str\.|Weg|Platz|Allee|Ring|Gasse|Damm|Ufer|Chaussee)\b/i;

/**
 * Anschrift aus den Kopfzeilen: Name (eine oder mehrere Zeilen), Straße,
 * PLZ und Ort, im Ausland zuletzt das Land in Großbuchstaben.
 */
function _eisAdresse(zeilen) {
  const r = {};
  const a = zeilen.slice();
  if (!a.length) return r;
  const letzte = a[a.length - 1];
  if (a.length > 2 && /^[A-ZÄÖÜ][A-ZÄÖÜ .]{1,30}$/.test(letzte) && !_plzZeile(letzte)) { r.kaeuferland = _countryCode(letzte); a.pop(); }
  else r.kaeuferland = 'DE';
  let iOrt = -1;
  for (let i = a.length - 1; i > 0; i--) {
    if (_plzZeile(a[i])) { iOrt = i; break; }
  }
  if (iOrt < 0) iOrt = a.length - 1;
  const p = _plzZeile(a[iOrt]);
  if (p) { r.kaeuferplz = p.plz; r.kaeuferstadt = p.stadt; }
  else r.kaeuferstadt = a[iOrt];
  if (p && (p.uk || !p.stadt)) {
    // Britische Anschrift: Straße, dann Ort (auch Grafschaft) vor und hinter der Postleitzahl
    let iStr = -1;
    for (let i = iOrt - 1; i >= 1; i--) if (_STRASSE.test(a[i])) { iStr = i; break; }
    if (iStr < 0) iStr = iOrt >= 2 ? iOrt - 1 : -1;
    // Erste Ortszeile ist die Stadt („DAVENTRY, NORTHANTS“ ergibt DAVENTRY), Grafschaft und Rest kommen in den Adresszusatz
    const ortTeile = [...a.slice(iStr >= 0 ? iStr + 1 : iOrt, iOrt), p.stadt].filter(Boolean);
    if (ortTeile.length) {
      const komma = ortTeile[0].indexOf(',');
      r.kaeuferstadt = (komma > 0 ? ortTeile[0].slice(0, komma) : ortTeile[0]).trim();
      const rest = [komma > 0 ? ortTeile[0].slice(komma + 1).trim() : '', ...ortTeile.slice(1)].filter(Boolean);
      if (rest.length) r.kaeuferzusatz = rest.join(', ');
    }
    if (iStr >= 0) { r.kaeuferstrasse = a[iStr]; r.kaeufer = a.slice(0, iStr).join(' '); }
    else r.kaeufer = a.slice(0, iOrt).join(' ');
  } else if (iOrt >= 2) { r.kaeuferstrasse = a[iOrt - 1]; r.kaeufer = a.slice(0, iOrt - 1).join(' '); }
  else { r.kaeufer = a.slice(0, iOrt).join(' '); }
  // Weitere Zeilen nach dem Ort (z. B. Bezirk in Indien) an die Stadt hängen
  if (iOrt < a.length - 1) r.kaeuferstadt = [r.kaeuferstadt, ...a.slice(iOrt + 1)].join(' ');
  return r;
}

/** Netto-Erwartungswert: Nettobetrag der (letzten) ZAI-Summe. */
function _extractNetTotalZai(fullText) {
  const s = _zaiSummen(fullText).pop();
  return s ? s.netto : null;
}

/**
 * Summen einer ZAI-Rechnung unter „Nettobetrag MwSt. MwSt.-Betrag Rechnungsbetrag“.
 * pdf.js liefert die vier Werte in einer Zeile („982,63 19,00 % 186,69 1.169,32“) oder,
 * wenn sie nicht genau auf einer Höhe stehen, auf zwei Zeilen („19,00 % 190,00“ und
 * „1.000,00 1.190,00“). Die MwSt steht immer direkt hinter dem Satz. Eine Summe zählt nur,
 * wenn Netto + MwSt = Brutto. Die leere Zwischensumme am Seitenende („19,00 % 0,00“) hat
 * nur einen Betrag und zählt nicht. Eine einzelne Zeile mit allen vier Werten zählt auch
 * ohne Kopf darüber.
 * Rückgabe: [{ netto, satz, mwst, brutto, von, bis, nachKopf }], von/bis = Zeilen im
 * fullText, nachKopf = Zeile des Kopfs darüber oder -1.
 */
function _zaiSummen(fullText) {
  const zeilen = String(fullText || '').split('\n').map(z => z.trim());
  const WERT = /\d{1,2}(?:,\d+)?\s*%|-?[\d.]+,\d{2}(?!\d)/g;   // Satz zuerst, sonst wäre „19,00“ ein Betrag
  const nurWerte = z => !!z && z.replace(WERT, '').trim() === '';
  const vier = /^-?[\d.]+,\d{2}\s+\d{1,2}(?:,\d+)?\s*%\s+-?[\d.]+,\d{2}\s+-?[\d.]+,\d{2}$/;
  const out = [];
  for (let i = 0; i < zeilen.length; i++) {
    if (!nurWerte(zeilen[i])) continue;
    let k = i - 1;
    while (k >= 0 && !zeilen[k]) k--;
    const kopf = k >= 0 && /^Nettobetrag\s+MwSt/i.test(zeilen[k]) ? k : -1;
    if (kopf < 0 && !vier.test(zeilen[i])) continue;
    // Wertezeilen direkt darunter gehören dazu (höchstens drei)
    let bis = i;
    while (kopf >= 0 && bis + 1 < zeilen.length && bis - i < 2 && nurWerte(zeilen[bis + 1])) bis++;
    const teile = zeilen.slice(i, bis + 1).join(' ').match(WERT) || [];
    const p = teile.findIndex(t => /%$/.test(t));
    const betraege = teile.filter(t => !/%$/.test(t)).map(_parseDE);
    if (p < 0 || p + 1 >= teile.length || /%$/.test(teile[p + 1]) || betraege.length !== 3) { i = bis; continue; }
    const mwst = _parseDE(teile[p + 1]);
    const [a, b] = betraege.filter((_, j) => j !== teile.slice(0, p + 1).filter(t => !/%$/.test(t)).length);
    const passt = (n, br) => Math.abs(n + mwst - br) < 0.005;
    const netto = passt(a, b) ? a : passt(b, a) ? b : null;
    if (netto != null) {
      out.push({ netto, satz: _parseDE(teile[p].replace(/\s*%$/, '')), mwst, brutto: netto === a ? b : a, von: i, bis, nachKopf: kopf });
    }
    i = bis;
  }
  return out;
}

/* ══════════════════════════════════════════════════════
   Text Extraction
══════════════════════════════════════════════════════ */

/**
 * Sammelt Text-Items aus der PDF.js-Textebene.
 * Item-Form: { text, x, y, pw, ph, w, page }.
 * Koordinaten in PDF-Punkten, y von unten (PDF-Konvention).
 */
async function collectPdfItems(pdfDoc) {
  const allItems = [];

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page    = await pdfDoc.getPage(p);
    const vp      = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();

    for (const item of content.items) {
      const s = item.str;
      if (!s || !s.trim()) continue;
      allItems.push({
        text: s,
        x:   item.transform[4],
        y:   item.transform[5],
        pw:  vp.width,
        ph:  vp.height,
        w:   item.width || 0,
        page: p,            // ← Seitennummer: verhindert y-Überlappung zwischen Seiten
      });
    }
  }

  return allItems;
}

/**
 * Cluster items into visual lines (±4 pt) and return newline-joined string.
 *
 * WICHTIG: Jede Seite hat einen eigenen Cluster-Namespace.
 * Ohne diese Trennung würden Items von Seite 2 (gleicher y-Bereich wie Seite 1)
 * zwischen Items von Seite 1 einsortiert und die Zeilenreihenfolge zerstören.
 *
 * Sortierung: Seite aufsteigend → innerhalb Seite y absteigend (oben zuerst)
 *             → innerhalb Zeile x aufsteigend (links zuerst).
 * Gap-Joining: gap < 2 pt → kein Leerzeichen
 *   (behebt "Me uselwitz" → "Meuselwitz", "D-0 4610" → "D-04610").
 */
function _toLines(items) {
  const rows = new Map();
  for (const it of items) {
    const key = `${it.page || 0}|${Math.round(it.y / 4) * 4}`;
    if (!rows.has(key)) rows.set(key, { page: it.page || 0, y: it.y, ls: [] });
    rows.get(key).ls.push(it);
  }
  return [...rows.values()]
    .sort((a, b) => a.page - b.page || b.y - a.y)
    .map(({ ls }) => {
      const sorted = ls.sort((a, b) => a.x - b.x);
      return sorted.reduce((acc, it, i) => {
        if (i === 0) return it.text;
        const prev = sorted[i - 1];
        const gap  = it.x - (prev.x + (prev.w || 0));
        return acc + (gap < 2 ? '' : ' ') + it.text;
      }, '');
    })
    .join('\n');
}

/**
 * Baut aus Text-Items die Abschnitts-Strings, auf denen die Extraktoren arbeiten.
 * Identisch für PDF.js-Items und OCR-Items (gleiche Item-Form).
 */
function _buildSections(allItems) {
  const toLines = _toLines;

  const fullText       = toLines(allItems);
  const leftColumnText = toLines(allItems.filter(i => i.x < i.pw * 0.48));
  const leftText       = allItems
    .filter(i => i.x < i.pw * 0.48)
    .sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x)
    .map(i => i.text).join(' ');
  const rightText      = toLines(allItems.filter(i => i.x > i.pw * 0.48));
  // Footer = bottom 22 % jeder Seite (y < ph*0.22 in PDF-Koordinaten)
  // + letzte 15 Zeilen als Fallback (Seller-Daten die per y nicht erwischt werden)
  const footerByY   = toLines(allItems.filter(i => i.y < i.ph * 0.22));
  const footerByEnd = fullText.split('\n').slice(-15).join('\n');
  const footerText  = footerByY + '\n' + footerByEnd;

  // Käufer-Adressfenster: Seite 1, linke Spalte, oberes Drittel (y > ph*0.68).
  // Isoliert den Empfänger-Adressblock von der rechts stehenden Metadaten-Spalte.
  const buyerBlock  = toLines(allItems.filter(i => i.page === 1 && i.x < i.pw * 0.48 && i.y > i.ph * 0.68));

  return { fullText, leftText, leftColumnText, rightText, footerText, buyerBlock };
}

/* ══════════════════════════════════════════════════════
   Metadata  (Rechnungsnummer, Datum, …)
══════════════════════════════════════════════════════ */
function extractMetadata(rightText, fullText) {
  const r   = {};
  const src = rightText + '\n' + fullText;

  _try(src, [
    /Rechnungs-?Nr\.?\s*[:\s]+([A-Z0-9][A-Z0-9\-\/\.]{2,20})/i,
    /Invoice\s*(?:No|Nr)\.?\s*[:\s]+([A-Z0-9][A-Z0-9\-\/\.]{2,20})/i,
  ], m => r.rechnungsnummer = m[1].trim());

  _try(src, [
    /Re\.?-?Datum\s*[:\s]+(\d{2}\.\d{2}\.\d{4})/i,
    /Rechnungsdatum\s*[:\s]+(\d{2}\.\d{2}\.\d{4})/i,
    /Datum\s*[:\s]+(\d{2}\.\d{2}\.\d{4})/,
  ], m => r.rechnungsdatum = _deDate(m[1]));

  const ldm = src.match(/Leistungs-?Dat\.?\s*[:\s]+(\d{2}\.\d{2}\.\d{4})/i);
  if (ldm) r.lieferdatum = _deDate(ldm[1]);

  const zbm = fullText.match(/Zahlungsbedingung\s*[:\s]+(.{5,100})/i);
  if (zbm) r.notiz = 'Zahlungsbedingung: ' + zbm[1].trim().replace(/\s+/g, ' ');

  return r;
}

/* ══════════════════════════════════════════════════════
   Seller  (Rechnungssteller)
   Sucht zuerst in footerText, dann im gesamten fullText.
══════════════════════════════════════════════════════ */
function extractSeller(footerText, fullText) {
  const r   = {};
  // footerText first → most reliable source for seller data
  const src = footerText + '\n' + fullText;

  // ── USt-IdNr ──────────────────────────────────────────────────────────────
  // Separator: space / colon / · (U+00B7) / • (U+2022 bullet) / pipe
  // Primary: label + value.  Fallback: "DE NNN NNN NNN" value pattern directly.
  const _sep = /[\s:·•|]*/;
  const vatm =
    src.match(/USt-?Id\.?-?Nr\.?[\s:·•|]*\s*(DE(?:\s*\d){9})/i) ||
    src.match(/(DE\s+\d{3}\s+\d{3}\s+\d{3})\b/);          // "DE 812 264 517"
  if (vatm) r.verkaeufervat = vatm[1].replace(/\s/g, '');

  // ── Steuernummer ──────────────────────────────────────────────────────────
  // Primary: label + value.  Fallback: xxx/xxx/xxxxx pattern (unique in invoice).
  const stm =
    src.match(/Steuer-?(?:Nr\.?|nummer)[\s:·•|]*\s*(\d{1,3}\/\d{2,3}\/\d{4,8})/i) ||
    src.match(/\b(\d{3}\/\d{3}\/\d{4,8})\b/);             // "232/118/07369"
  if (stm) r.verkaeufersteuernr = stm[1];

  // ── IBAN ──────────────────────────────────────────────────────────────────
  const ibanm = src.match(/IBAN[\s:·•|]*\s*(DE\d{2}[\s\d]{15,27})/i);
  if (ibanm) r.iban = ibanm[1].replace(/\s/g, '');

  // ── BIC ───────────────────────────────────────────────────────────────────
  const bicm = src.match(/BIC[\s:·•|]*\s*([A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)/i);
  if (bicm) r.bic = bicm[1];

  // ── Telefon ───────────────────────────────────────────────────────────────
  // Matches "Tel: +49 341 123456" or "Telefon: 0341/123456"
  const telm = src.match(/Tel\.?(?:efon)?\s*[:\s•|]+([+\d][\d\s()\/\-\.]{5,20})/i);
  if (telm) r.verkaeuftel = telm[1].trim().replace(/\s+/g, ' ');

  // ── E-Mail ────────────────────────────────────────────────────────────────
  const emailm = src.match(/E-?Mail\s*[:\s•|]+([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/i) ||
                 src.match(/([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/);
  if (emailm) r.verkaeuferemail = emailm[1].trim();

  // Name + Adresse — Suche bevorzugt in Fußzeile
  // Pattern 1: "Name · Straße · PLZ Stadt"  (beliebiges Sonderzeichen als Trenner)
  const dotPat = /([A-ZÄÖÜ].+?(?:GmbH|AG|KG|OHG|SE|UG|e\.V\.))\s*[^\wäöüÄÖÜß\s\n\-,\.]{1,3}\s*(.+?(?:str(?:aße|\.)?|[Ww]eg|[Gg]asse|[Pp]latz|[Ss]traße).+?)\s*[^\wäöüÄÖÜß\s\n\-,\.]{1,3}\s*(\d{4,5})\s+([A-ZÄÖÜa-zäöüß][A-ZÄÖÜa-zäöüß\-]+)/i;
  // Pattern 2: "Name - Str. - PLZ Stadt"  (Leerzeichen um Bindestrich = Trenner, nicht Bindestrich im Namen)
  const dashPat = /([A-ZÄÖÜ].+?(?:GmbH|AG|KG|OHG|SE|UG))\s{1,3}-\s{1,3}(.+?(?:str(?:aße|\.)?|[Ww]eg|[Gg]asse|[Ss]tr\.).+?)\s{1,3}-\s{1,3}(\d{4,5})\s+([A-ZÄÖÜa-zäöüß][A-ZÄÖÜa-zäöüß\-]+)/i;

  for (const pat of [dotPat, dashPat]) {
    // Try footer first, then full text
    const m = footerText.match(pat) || fullText.match(pat);
    if (m) {
      r.verkaeufer      = m[1].trim();
      r.verkaeufstrasse = m[2].trim().replace(/\s{2,}/g, ' ');
      r.verkaeufplz     = m[3];
      r.verkaeufstadt   = m[4].trim();
      r.verkaeufland    = 'DE';
      break;
    }
  }

  return r;
}

/* ══════════════════════════════════════════════════════
   Buyer  (Rechnungsempfänger)
   Primärstrategie: linke Spalte mit Zeilenstruktur.
   Die Absenderzeile wird erkannt durch: GmbH/AG/KG UND
   eine 5-stellige PLZ auf DERSELBEN Zeile.
══════════════════════════════════════════════════════ */
function extractBuyer(leftColumnText, leftText, fullText) {
  const r = {};

  // Absenderzeile-Erkennung: Company + PLZ auf einer Zeile
  // z. B. "Stahl- und Hartgusswerk Bösdorf GmbH Werkstr. 7 - 04249 Leipzig"
  const isAbsender = l => /(?:GmbH|AG|KG|OHG|UG|e\.V\.)/.test(l) && /\b\d{5}\b/.test(l);

  // ── Strategie 1: linke Spalte mit Zeilenstruktur ──
  if (leftColumnText) {
    const lcLines = leftColumnText
      .split('\n')
      .map(l => l.trim())
      .filter(l => l.length > 2 && !/^[-_=]+$/.test(l) && !isAbsender(l));

    const compIdx = lcLines.findIndex(l =>
      /\b(?:GmbH|AG|KG|GbR|e\.V\.|mbH)\b/i.test(l)
    );

    if (compIdx >= 0) {
      r.kaeufer = lcLines[compIdx];

      // PLZ + Stadt — z. B. "D-04610 Meuselwitz" oder "04610 Meuselwitz"
      for (const line of lcLines.slice(compIdx + 1)) {
        const plzm = line.match(/[A-Z]?-?(\d{5})\s+([A-ZÄÖÜa-zäöüß][A-ZÄÖÜa-zäöüß\-]+)/);
        if (plzm) { r.kaeuferplz = plzm[1]; r.kaeuferstadt = plzm[2]; break; }
      }

      // Straße: erste Zeile nach Firmenname, die NICHT die PLZ-Zeile ist
      for (const line of lcLines.slice(compIdx + 1)) {
        if (/[A-Z]?-?\d{5}/.test(line)) break; // PLZ erreicht → Abbruch
        if (!r.kaeuferstrasse && line !== r.kaeufer) {
          r.kaeuferstrasse = line;
        }
      }

      r.kaeuferland = 'DE';
    }
  }

  // ── Strategie 2: fullText-Block zwischen RECHNUNG und Rechnungs-Nr. ──
  if (!r.kaeufer) {
    const bm = fullText.match(
      /RECHNUNG[\s\S]{0,500}?(\n[A-ZÄÖÜ][^\n]+(?:GmbH|AG|KG|GbR|e\.V\.|mbH)[^\n]*\n[\s\S]{0,500}?)Rechnungs-?Nr/i
    );
    if (bm) {
      const block    = bm[1];
      const rawLines = block
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.length > 2 && !/^[-_=]+$/.test(l) && !isAbsender(l));

      if (rawLines[0]) r.kaeufer = rawLines[0];

      const plzm = block.match(/[A-Z]?-?(\d{5})\s+([A-ZÄÖÜa-zäöüß\-]+)/);
      if (plzm) { r.kaeuferplz = plzm[1]; r.kaeuferstadt = plzm[2]; }

      for (const line of rawLines.slice(1)) {
        if (/[A-Z]?-?\d{5}/.test(line)) break;
        if (!r.kaeuferstrasse && line !== r.kaeufer) r.kaeuferstrasse = line;
      }
      r.kaeuferland = 'DE';
    }
  }

  // ── Strategie 3: flat leftText als letzter Ausweg ──
  if (!r.kaeufer && leftText) {
    const words   = leftText.split(/\s{3,}|\n/).map(s => s.trim()).filter(Boolean);
    const compIdx = words.findIndex(l => /GmbH|AG|KG|GbR/i.test(l));
    if (compIdx >= 0) {
      r.kaeufer = words[compIdx];
      if (words[compIdx + 1]) r.kaeuferstrasse = words[compIdx + 1];
      const plzm = leftText.match(/[A-Z]?-?(\d{5})\s+([A-ZÄÖÜa-zäöüß]+)/);
      if (plzm) { r.kaeuferplz = plzm[1]; r.kaeuferstadt = plzm[2]; }
      r.kaeuferland = 'DE';
    }
  }

  return r;
}

/* ══════════════════════════════════════════════════════
   Line Items
══════════════════════════════════════════════════════ */
function extractLineItems(fullText) {
  const items = [];

  // ── Pattern A: SHB-Format "Beschreibung : Preis Gesamt €/Einheit €" ──
  const shbRe = /([A-Za-zÄÖÜäöüß0-9][^:\n]{3,80}?)\s*:\s*([\d]+[,.][\d]{2})\s+([\d]+[,.][\d]{2})\s*€\/([\w\.]+)\s*€/g;
  let m;
  while ((m = shbRe.exec(fullText)) !== null) {
    const desc = m[1].trim().replace(/^0+\d+\s+/, '').trim();
    if (!desc || desc.length < 3 || /^[-_\s]+$/.test(desc)) continue;

    const pre   = fullText.substring(Math.max(0, m.index - 300), m.index);
    const menm  = pre.match(/Menge\s*[:\s]+\s*([\d,]+)\s*x/i);
    const menge = menm ? _parseDE(menm[1]) : 1;

    const post  = fullText.substring(m.index, m.index + 500);
    const mwstm = post.match(/MwSt\s*[:\s]+\s*([\d,]+)\s*%/i);
    const mwst  = mwstm ? _parseDE(mwstm[1]) : 19;

    items.push({
      beschreibung: desc,
      menge:        menge || 1,
      einheit:      _unitCode(m[4]),
      einzelpreis:  _parseDE(m[2]),
      mwst,
    });
  }
  if (items.length > 0) return items;

  // ── Pattern A2: "Name: Einzelpreis €/Einheit Gesamtpreis €"  (SHB-Format) ──
  // e.g. "Philips B Line 346B1C/00: 299,00 €/Stk 299,00 €"
  const shbRe2 = /([A-Za-zÄÖÜäöüß0-9][^:\n]{3,80}?)\s*:\s*([\d]+[,.][\d]{2})\s*€\/([\w\.]+)\s+([\d]+[,.][\d]{2})\s*€/g;
  while ((m = shbRe2.exec(fullText)) !== null) {
    const desc = m[1].trim().replace(/^\d+\.?\s+/, '').trim();
    if (!desc || desc.length < 3 || /^[-_\s]+$/.test(desc)) continue;

    const unitPrice = _parseDE(m[2]);
    const total     = _parseDE(m[4]);
    const menge     = unitPrice > 0 ? Math.round((total / unitPrice) * 1000) / 1000 : 1;
    const context   = fullText.substring(m.index, m.index + 400);
    const mwstm     = context.match(/MwSt\.?\s*[:\s]+\s*([\d,]+)\s*%/i) ||
                      context.match(/(\d{1,2})[,.]?0*\s*%/);
    const mwst      = mwstm ? parseFloat(mwstm[1]) : 19;

    items.push({
      beschreibung: desc,
      menge:        menge || 1,
      einheit:      _unitCode(m[3]),
      einzelpreis:  unitPrice,
      mwst,
    });
  }
  if (items.length > 0) return items;

  // ── Pattern B: Tabellen-Format "Bezeichnung  Menge  Einheit  Preis  MwSt%" ──
  const tableRe = /([A-Za-zÄÖÜäöüß0-9][^\n]{4,80})\s+([\d,]+)\s+(Stk|Std|h|kg|m|lfm|Psch|Pkt)\s+([\d,.]+)\s+(19|7|0),?0*\s*%/gi;
  while ((m = tableRe.exec(fullText)) !== null) {
    items.push({
      beschreibung: m[1].trim(),
      menge:        _parseDE(m[2]),
      einheit:      _unitCode(m[3]),
      einzelpreis:  _parseDE(m[4]),
      mwst:         parseFloat(m[5]),
    });
  }
  if (items.length > 0) return items;

  // ── Pattern C: Fallback — Nettowert als Einzelposition ──
  // Try to read the actual product/service description from the text before the total.
  const netm   = fullText.match(/Nettowert?\s*[:\s]+\s*([\d.]+,[\d]{2})\s*€/i) ||
                 fullText.match(/Netto(?:betrag|summe)?\s*[:\s]+\s*([\d.]+,[\d]{2})/i);
  const mwstPct = fullText.match(/MwSt\s*[:\s]+\s*([\d,]+)\s*%/i);
  if (netm) {
    const netIdx    = netm.index;
    const preceding = fullText.substring(Math.max(0, netIdx - 1500), netIdx);

    // Lines that are clearly NOT product descriptions
    const skipLine = /^(Re\.?-?(?:Nr|Datum)|Rechnungs|Liefer(?:datum|ung)?[:\s]|Zahlungs|Kunden-?Nr|Bestell|Pos(?:ition)?\.?\s*\d|Artikel-?Nr\.?|Beschreibung|Bezeichnung|Menge\s|Einheit\s|Einzel|Gesamt|Netto|Brutto|MwSt|USt|Summe|Total|Betrag|Seite\s*\d|Bank|IBAN|BIC|Tel\.?|Fax|E-?Mail|www\.|An\s|Von\s|Firma|PLZ|DIHAG|SHB)/i;

    const candidateLines = preceding
      .split('\n')
      .map(l => l.trim())
      .filter(l =>
        l.length >= 5 &&
        /[A-Za-zÄÖÜäöüß]{2,}/.test(l) &&  // at least 2 consecutive letters
        !/^\d+[.,]\d{2}/.test(l) &&        // not starting with amount
        !/^[\d\s.,/\-–]+$/.test(l) &&      // not purely numbers / separators
        !skipLine.test(l)
      );

    const descRaw = candidateLines.length > 0
      ? candidateLines[candidateLines.length - 1]
      : '';

    // Strip trailing price info: ": 299,00 €/Stk 299,00 €"  or  "299,00 €/Stk"
    const descClean = descRaw
      .replace(/\s*:\s*[\d.,]+\s*€\/[\w\.]+.*$/i, '')
      .replace(/\s+[\d.,]+\s*€\/[\w\.]+.*$/i, '')
      .trim();

    items.push({
      beschreibung: descClean.length >= 5 ? descClean : 'Lieferung / Leistung (aus Nettowert)',
      menge:        1,
      einheit:      'Pausch.',
      einzelpreis:  _parseDE(netm[1]),
      mwst:         mwstPct ? _parseDE(mwstPct[1]) : 19,
    });
  }

  return items;
}

/* ══════════════════════════════════════════════════════
   ENGLISCHE INDUSTRIERECHNUNG — Spezialisierte Extraktion
   (Walzengiesserei Coswig / PIOMBINO-Format)
══════════════════════════════════════════════════════ */

/**
 * Metadaten: Rechnungsnummer, Datum (DD.MM.YY → 4-stellig),
 * Lieferdatum, Fälligkeitsdatum
 */
function extractMetadataEnglish(fullText) {
  const r = {};

  // Rechnungsnummer: "Invoice Nr: 4240007"
  const invM = fullText.match(/Invoice\s*Nr[:\s]+(\d{4,12})/i);
  if (invM) r.rechnungsnummer = invM[1].trim();

  // Datum-Zeile nach Header "Delivery note Delivery date Date":
  // Datenzeile enthält "3240007  08.01.24  08.01.24" (Delivery date + Invoice date)
  const dtRowM = fullText.match(
    /Delivery\s+note\s+Delivery\s+date\s+Date[\s\S]{0,200}?(\d{2}\.\d{2}\.\d{2})\s+(\d{2}\.\d{2}\.\d{2})/i
  );
  if (dtRowM) {
    r.lieferdatum    = _deDate(_fixYear(dtRowM[1]));
    r.rechnungsdatum = _deDate(_fixYear(dtRowM[2]));
  }

  // Fälligkeitsdatum: verbindlicher LETZTER Zahltermin ("net =").
  // Bei Skonto stünde der Skonto-Termin zuerst → Netto-Termin bevorzugen.
  const dueNet = fullText.match(/until\s+(\d{2}\.\d{2}\.\d{4})\s+net\b/i);
  const dueAll = [...fullText.matchAll(/until\s+(\d{2}\.\d{2}\.\d{4})/gi)];
  if (dueNet)          r.faelligkeitsdatum = _deDate(dueNet[1]);
  else if (dueAll.length) r.faelligkeitsdatum = _deDate(dueAll[dueAll.length - 1][1]);

  // Ansprechpartner: Nachname unter der "Operator:"-Kopfzeile
  // "Operator: Tel. Fax Customer …" → Datenzeile "Buchs 95-246 95-215 …"
  const opM = fullText.match(/Operator\s*:[^\n]*\n\s*([A-ZÄÖÜ][A-Za-zäöüß\-]+)/);
  if (opM) r.verkaeufkontakt = opM[1];

  // Zahlungsbedingungen → Notiz: kompletter Block ("Payment"-Zeile + Folgezeilen).
  // Zeilenanker gegen "Prepayment"/"Payment Term:".
  const notiz = _extractZahlungsblock(fullText, /^[ \t]*Payment\b[ \t:]*/, /(\d+\s*days|discount|cash|^until\s+\d|^at\s+latest|net\b|%|EUR|USD)/i);
  if (notiz) r.notiz = notiz;

  return r;
}

/**
 * Verkäufer: Name aus "Account holder:", IBAN, BIC, E-Mail
 * (Adresse ist in diesem PDF-Format nicht enthalten)
 */
function extractSellerEnglish(footerText, fullText) {
  const r = {};
  const src = footerText + '\n' + fullText;

  // Name aus "Account holder: Walzengiesserei Coswig GmbH"
  const ahM = fullText.match(/Account\s+holder[:\s]+(.+)/i);
  if (ahM) r.verkaeufer = ahM[1].trim().replace(/\s{2,}/g, ' ');

  // IBAN
  const ibanM = src.match(/IBAN[:\s·•|]+([A-Z]{2}\d{2}[\s\d]{10,30})/i);
  if (ibanM) r.iban = ibanM[1].replace(/\s/g, '');

  // BIC: sowohl "BIC:" als auch "BIC code:"
  const bicM = src.match(/BIC(?:\s+code)?[:\s·•|]+([A-Z]{6}[A-Z0-9]{2,5})/i);
  if (bicM) r.bic = bicM[1];

  // E-Mail (Operator-Zeile mit der Adresse des Bearbeiters)
  const emailM = src.match(/([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/);
  if (emailM) r.verkaeuferemail = emailM[1];

  return r;
}

/**
 * Käufer: Firmenname, Adresse, PLZ, Stadt, Land — primär aus dem
 * isolierten Adressfenster (Seite 1, links oben), Fallback linke Spalte.
 * Käufer-USt-IdNr aus "Your VAT reg. no.:"
 */
function extractBuyerEnglish(buyerBlock, leftColumnText, fullText) {
  const r = {};

  // Käufer-USt-IdNr: "Your VAT reg. no.: IT01804670493"
  const vatM = fullText.match(/Your\s+VAT\s+reg\.?\s*no\.?\s*[:\s]+([A-Z]{2}[\dA-Z]{2,12})/i);
  if (vatM) r.kaeufervat = vatM[1];

  // Primär das Adressfenster nutzen — die linke Spalte enthält weiter unten
  // Konditionen ("Pricing DAP …", "Payment …"), die sonst als Adresse
  // fehlinterpretiert werden (INCOTERMS matcht z. B. auf "Inc").
  const src = (buyerBlock && buyerBlock.trim()) ? buyerBlock : (leftColumnText || '');
  return Object.assign(r, _parseBuyerWindow(src));
}

/**
 * Adressfenster (Name / [Abteilung] / Straße / PLZ Ort / [Land]) parsen.
 * Gemeinsame Logik für englische und deutsche WGC-Rechnungen.
 */
function _parseBuyerWindow(src) {
  const r = {};

  const lines = (src || '')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 1)
    .filter(l => !/walze-coswig|walzengie/i.test(l))   // Absenderzeile
    .filter(l => !/^Your\s+VAT|^Ihre\s+USt|^Operator|^Bearbeiter|^Invoice\s+Nr|^Rechnung\s+Nr|@/i.test(l));

  if (!lines.length) return r;

  // Internationale Rechtsformen — mit Wortgrenzen (kein Treffer in "INCOTERMS")
  const intlForms = /(?:^|\s)(?:S\.p\.A\.?|S\.A\.?|S\.?C\.?A\.?|SCA|S\.r\.l\.?|a\.s\.?|Ltd\.?|Inc\.?|Corp\.?|GmbH|AG|SE|KG|B\.V\.?|N\.V\.?|Oy|A\/S|AB|PLC|SAS)(?=[\s,.;)]|$)/i;

  // Firmenzeile: erste Zeile mit Rechtsform — sonst erste Zeile des Fensters.
  // Mehrzeilige Namen: alle Zeilen vom Fensteranfang bis zur Rechtsform-Zeile
  // gehören zum Namen (z. B. "Deutsche Edelstahlwerke" + "Witten/Krefeld GmbH & Co. KG").
  // Vorangehende Zeilen dürfen aber keine Straße/PLZ sein (Sicherheitsnetz).
  let ci = lines.findIndex(l => intlForms.test(l));
  if (ci < 0) ci = 0;
  const addrLike = /^[A-Z]{0,2}[-\s]?\d{4,6}\s|(?:stra(?:ß|ss)e|str\.|weg|gasse|platz|allee)\b/i;
  const nameParts = lines.slice(0, ci + 1).filter(l => !addrLike.test(l));
  r.kaeufer = (nameParts.length ? nameParts : [lines[ci]]).join(' ');

  const after = lines.slice(ci + 1);

  // PLZ-Zeile: "LU 1160 LUXEMBOURG", "D-04610 Meuselwitz", "57025 PIOMBINO (LI)"
  let plzIdx = -1, plzM = null;
  for (let i = 0; i < after.length; i++) {
    let m = after[i].match(/^([A-Z]{1,2})?[-\s]?(\d{4,6})\s+([A-ZÄÖÜ][^\n]*?)(?:\s+\([A-Z]{2}\))?$/);
    // Fallback: PLZ mit Leerzeichen aus PDF.js-Glyphen ("33 2 11 GIJÓN" → "33211")
    if (!m) {
      const m2 = after[i].match(/^([A-Z]{1,2})?[-\s]?(\d[\d ]{2,7}\d)\s+([A-ZÄÖÜ].*)$/);
      const digits = m2 ? m2[2].replace(/ /g, '') : '';
      if (m2 && digits.length >= 4 && digits.length <= 6) m = [m2[0], m2[1], digits, m2[3]];
    }
    if (m) { plzIdx = i; plzM = m; break; }
  }
  if (plzM) {
    if (plzM[1]) {
      const one = { D: 'DE', A: 'AT', F: 'FR', I: 'IT', L: 'LU', B: 'BE', E: 'ES', P: 'PT' };
      r.kaeuferland = plzM[1].length === 1 ? (one[plzM[1]] || plzM[1]) : plzM[1];
    }
    r.kaeuferplz   = plzM[2];
    r.kaeuferstadt = plzM[3].trim();
    // Straße = Zeile direkt über der PLZ-Zeile (Fensteradresse). Ist das ein Postfach
    // („CS 10106", „BP 12", „Postfach 1234") und steht eine Straße davor, gilt die
    // Straße; Postfach und weitere Zeilen dazwischen werden Adresszusatz (BT-163).
    if (plzIdx > 0) {
      const POSTFACH = /^(?:CS|BP|TSA|Postfach|PF|P\.?\s?O\.?\s*Box|Case postale|Casella postale|Apartado)\s*\d+/i;
      const zwischen = after.slice(0, plzIdx).filter(l => !/:\s*\S/.test(l));
      let iStr = zwischen.length - 1;
      if (iStr > 0 && POSTFACH.test(zwischen[iStr])) iStr--;
      r.kaeuferstrasse = zwischen[iStr] || after[plzIdx - 1];
      const zusatz = zwischen.filter((l, i) => i !== iStr);
      if (zusatz.length) r.kaeuferzusatz = zusatz.join(', ');
    }
  } else {
    // UK-Format: alphanumerische PLZ, oft "STADT/COUNTY, DN16 1BP" (keine numerische PLZ)
    const ukIdx = after.findIndex(l => /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/.test(l));
    if (ukIdx >= 0) {
      const l  = after[ukIdx];
      const pc = l.match(/\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/)[1];
      r.kaeuferplz   = pc.replace(/\s+/g, ' ').trim();
      r.kaeuferstadt = l.replace(pc, '').replace(/[,\s]+$/, '').split(',').pop().trim() || l.split(',')[0].trim();
      if (ukIdx > 0) r.kaeuferstrasse = after[ukIdx - 1].replace(/,\s*$/, '');
    }
  }

  // Land aus reiner Großbuchstaben-Zeile ("LUXEMBURG", "ITALIEN", "TSCHECHISCHE REPUBLIK").
  // Die LETZTE passende Zeile nehmen — das Land steht am Ende des Adressblocks
  // (sonst würde z. B. "BHILAI STEEL PLANT" als Land interpretiert).
  if (!r.kaeuferland) {
    const cls = after.filter(l => /^[A-ZÄÖÜ][A-ZÄÖÜ\s]{3,30}$/.test(l) && !/\d/.test(l) && l !== r.kaeuferstadt);
    if (cls.length) r.kaeuferland = _countryCode(cls[cls.length - 1].trim());
  }

  // Fallback Straße: erste sinnvolle Zeile nach dem Namen
  if (!r.kaeuferstrasse) {
    const skipLine = /^(Administrative|Office|Department|Attn|Purchasing|Accounts|c\/o|P\.?O\.?\s*Box|PF\s|Abt\.)/i;
    r.kaeuferstrasse = after.find(l =>
      !skipLine.test(l) && l !== r.kaeuferstadt && !/^\d{4,6}\s/.test(l) &&
      !/^[A-ZÄÖÜ][A-ZÄÖÜ\s]{3,30}$/.test(l)
    ) || '';
  }

  return r;
}

/* ══════════════════════════════════════════════════════
   Lieferanschrift (Shipping Address, BG-13 DELIVER TO)
   WGC deutsch:  "Versandanschrift: NAME" + Folgezeilen
   WGC englisch: "Shipping address: NAME" + Folgezeilen
   SHB:          "Lieferanschrift : NAME" + Folgezeilen
══════════════════════════════════════════════════════ */
function _extractShipTo(fullText) {
  const r = {};
  const lines = fullText.split('\n').map(l => l.trim());

  const labelRe = /^(?:Lieferanschrift|Versandanschrift|Lieferadresse|Shipping\s+address|Delivery\s*address)\s*:?\s*(.*)$/i;
  const li = lines.findIndex(l => labelRe.test(l));
  if (li < 0) return r;

  // Blockzeilen einsammeln: Label-Rest + Folgezeilen bis Terminator/PLZ-Zeile
  const stopRe = /^(?:Blatt\s|Seite\s|Wir\s+erbitten|IBAN|BIC\b|Bank\b|Konto|SHB\s+Stahl|Rechnungs?-?\s*Nr|Hinweis|Zahlung|Payment|Pricing|Mode\s+of|General\s+Notes|Versandart|Lieferbedingung|\*{3,}|_{5,})/i;
  const block = [];
  const first = lines[li].match(labelRe)[1].trim();
  if (first) block.push(first);

  let plzM = null, plzIdx = -1, vatLand = '';
  for (let k = li + 1; k < Math.min(li + 8, lines.length); k++) {
    const l = lines[k];
    if (!l || stopRe.test(l)) break;
    // USt-IdNr. des Empfängers in der Anschrift ("FR70508029824"): keine Adresszeile, gibt das Land
    const vat = l.match(/^([A-Z]{2})\s?[0-9A-Z]{8,12}$/);
    if (vat && /\d/.test(l)) { vatLand = vat[1] === 'EL' ? 'GR' : vat[1]; continue; }
    block.push(l);

    // PLZ-Zeile: "57250 Netphen", "DE 59269 Beckum", "LU 4823 RODANGE"
    const m = l.match(/^([A-Z]{1,2})?[-\s]?(\d{4,6})\s+([A-ZÄÖÜ][^\n]*?)(?:\s+\([A-Z]{2}\))?$/);
    if (m) {
      plzM = m; plzIdx = block.length - 1;
      // Optionale Länderzeile direkt danach ("LUXEMBURG", "ITALIEN")
      const next = lines[k + 1];
      if (next && /^[A-ZÄÖÜ][A-ZÄÖÜ\s]{3,30}$/.test(next) && !/\d/.test(next)) {
        r.lieferLand = _countryCode(next.trim());
      }
      break;
    }
  }
  if (!block.length) return r;

  if (plzM) {
    if (plzM[1]) {
      const one = { D: 'DE', A: 'AT', F: 'FR', I: 'IT', L: 'LU', B: 'BE', E: 'ES', P: 'PT' };
      r.lieferLand = plzM[1].length === 1 ? (one[plzM[1]] || plzM[1]) : plzM[1];
    }
    r.lieferPlz   = plzM[2];
    r.lieferStadt = plzM[3].trim();
    // Straße = Zeile direkt über der PLZ-Zeile, alles davor = Name(-szeilen)
    if (plzIdx >= 2) {
      r.lieferStrasse = block[plzIdx - 1];
      r.lieferName    = block.slice(0, plzIdx - 1).join(' ');
    } else if (plzIdx === 1) {
      r.lieferName = block[0];
    }
  } else {
    // Kein PLZ-Muster (z. B. Indien): Name = erste Zeile, Rest als Straße,
    // Land aus letzter Großbuchstaben-Zeile, PLZ aus "POST CODE 490001"
    r.lieferName = block[0];
    const rest = block.slice(1).filter(l => {
      if (/^[A-ZÄÖÜ][A-ZÄÖÜ\s]{3,30}$/.test(l) && !/\d/.test(l)) {
        r.lieferLand = _countryCode(l.trim());
        return false;
      }
      return true;
    });
    const pcM = rest.join(' ').match(/POST\s*CODE[:\s]*(\d{4,8})/i);
    if (pcM) r.lieferPlz = pcM[1];
    r.lieferStrasse = rest.join(', ');
  }

  if ((r.lieferName || r.lieferStrasse) && !r.lieferLand) r.lieferLand = vatLand || 'DE';
  return r;
}

/**
 * Lieferschein-/Versandavis-Nummer (BT-16, Despatch advice reference).
 * Deutsche Labels ("Lieferschein-Nr.: 2026.004785", "Lieferschein 12345") und
 * englisch ("Delivery note 3240007"). Wert: erste Nummer nach dem Label.
 */
function _extractLieferschein(fullText) {
  const m = fullText.match(/(?:Lieferschein(?:-?Nr\.?|nummer)?|Delivery\s+note|Delivery\s+No\.?)\s*[:.]?\s*([0-9][0-9.\-\/]{3,20})/i);
  return m ? { lieferscheinnummer: m[1].replace(/[.\-\/]+$/, '').trim() } : {};
}

/* ══════════════════════════════════════════════════════
   Steuerkategorie bei 0%-Positionen (UNTDID 5305)
   K  = innergemeinschaftliche Lieferung  (BT-121: VATEX-EU-IC)
   AE = Reverse Charge                    (BT-121: VATEX-EU-AE)
   G  = Ausfuhr Drittland                 (BT-121: VATEX-EU-G)
══════════════════════════════════════════════════════ */
function _detectTaxCategory(fullText, result) {
  const hasZero = (result.positionen || []).some(p => !(parseFloat(p.mwst) > 0));
  if (!hasZero) return {};

  // 1) Expliziter Hinweis im Rechnungstext
  if (/innergemeinschaftlich|innergem\.|intra-?community|Internal\s+communal|§\s*6a\s*UStG/i.test(fullText))
    return { steuerkategorie: 'K' };
  // § 4 Nr. 2 UStG (Seeschifffahrt, Luftfahrt): steuerbefreit, aber keine Ausfuhr
  if (/§\s*4\s*Nr\.?\s*2\s*U[Ss]t[Gg]/.test(fullText))
    return { steuerkategorie: 'E' };
  if (/reverse\s+charge|Steuerschuldnerschaft\s+des\s+Leistungsempf/i.test(fullText))
    return { steuerkategorie: 'AE' };
  if (/Ausfuhrlieferung|export\s+delivery/i.test(fullText))
    return { steuerkategorie: 'G' };

  // 2) Fallback über das Bestimmungsland (Lieferanschrift vor Empfänger)
  const EU = new Set(['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','GR','EL','DE',
                      'HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE']);
  const dest = result.lieferLand || result.kaeuferland;
  if (dest && !EU.has(dest))    return { steuerkategorie: 'G' };   // Drittland
  if (dest && dest !== 'DE')    return { steuerkategorie: 'K' };   // EU-Ausland
  return {};
}

/**
 * Positionen: Produktcode + "N pcs." + Einzelpreis + Gesamtpreis
 * Beschreibung aus der Folgezeile.
 * Überspringt Prepayment-Zeilen (Anzahlungen).
 * MwSt immer 0 % (innergemeinschaftliche Lieferung).
 */
function extractLineItemsEnglish(fullText) {
  const items  = [];
  const lines  = fullText.split('\n');

  // Muster: [PosNr] ProduktCode ... N pcs. Einzelpreis [%] Gesamtpreis
  // z. B. "1    31857                             1 pcs.   55.187,37     55.187,37"
  // oder  "1.1  33225                             4 pcs.   11.800,50      47.202,00"
  // PosNr optional & mehrstufig ("1", "1.1", "1,2"); %-Spalte optional
  const itemRe = /(?:^\s*(\d+(?:[.,]\d+)*)\s+)?(\d{4,6})\s[\s\S]*?(\d+)\s+pcs\.\s+([\d.]+,\d{2})(?:\s+(\d{1,2},\d{2}))?\s+([\d.]+,\d{2})/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Summen-/Anzahlungs-/Steuerzeilen überspringen
    if (/^\s*(Total|Prepayment|Tax|Note to|We confirm|We kindly|Country of|Herewith)\b/i.test(line)) continue;

    const m = line.match(itemRe);
    if (!m) continue;

    const posnr       = _normPosNr(m[1]);
    const productCode = m[2];
    const menge       = parseFloat(m[3]) || 1;
    const einzelpreis = _parseDE(m[4]);

    // %-Spalte: Richtung prüfen (Zuschlag → negativer Rabatt, Rabatt → positiv)
    let rabatt = 0;
    if (m[5]) {
      const pct   = _parseDE(m[5]);
      const total = _parseDE(m[6]);
      if (pct > 0 && pct < 100) {
        if (Math.abs(menge * einzelpreis * (1 + pct / 100) - total) <= 0.02) rabatt = -pct;
        else if (Math.abs(menge * einzelpreis * (1 - pct / 100) - total) <= 0.02) rabatt = pct;
      }
    }

    // Beschreibung: nächste Nicht-Leer-Zeile, die keine technische Detailzeile ist
    let desc = productCode;
    for (let j = i + 1; j < lines.length && j <= i + 4; j++) {
      const nl = lines[j].trim();
      if (!nl) continue;
      if (/^(Your Order|Our order|Drawing|Dimensions|Quality|Weight|Surface|No of|Prepayment|Total|\d{4,6}\s)/i.test(nl)) break;
      desc = nl;
      break;
    }

    items.push({
      posnr,
      beschreibung: `${productCode} – ${desc}`,
      menge,
      einheit:      'Stk',
      einzelpreis,
      rabatt,
      mwst:         0,  // VAT-exempt: steuerfreie innergemeinschaftliche Lieferung
    });
  }

  // Total-Prüfung: stimmt die Summe der Positionen mit dem Invoice-Total überein?
  return _validateAndFallback(items, _extractNetTotalEnglish(fullText), 0);
}

/* ══════════════════════════════════════════════════════
   Endsumme-Validierung & Fallback-Position
══════════════════════════════════════════════════════ */

/**
 * Liefert den Netto-Erwartungswert für deutsche WGC-Rechnungen.
 * Immer Endsumme als verbindlicher Gesamtbetrag (brutto oder netto).
 * Falls MwSt-Satz vorhanden, wird der Nettobetrag zurückgerechnet:
 *   net = Endsumme / (1 + MwSt/100)
 * Bei MwSt-freien Rechnungen gilt:
 *   net = Endsumme
 */
function _extractNetTotalGermanWGC(fullText) {
  // Endsumme = verbindlicher Gesamtbetrag (brutto mit MwSt oder netto ohne MwSt)
  const ends = [...fullText.matchAll(/Endsumme\s+([\d.]+,\d{2})/gi)];
  if (ends.length === 0) return null;
  const endsumme = _parseDE(ends[ends.length - 1][1]);

  // MwSt-Satz aus der Zusammenfassungszeile ermitteln
  const mwstM = fullText.match(/MWSt\.\s+[\d.,]+\s+(\d{1,2})(?:,\d+)?\s+[\d.,]+/i);
  const mwst  = mwstM ? parseFloat(mwstM[1]) : 0;

  // Nettobetrag zurückrechnen
  return mwst > 0 ? endsumme / (1 + mwst / 100) : endsumme;
}

/**
 * Liefert den Netto-Erwartungswert für SHB-Rechnungen.
 * "Nettowert : 59.000,00 €" ist der ausgewiesene Nettobetrag.
 */
function _extractNetTotalGermanSHB(fullText) {
  const m = [...fullText.matchAll(/Nettowert\s*:?\s*([\d.]+,\d{2})/gi)];
  if (m.length) return _parseDE(m[m.length - 1][1]);
  // Steuerfrei ohne Nettowert: der Rechnungsbetrag ist netto
  if (!/MwSt\.?\s*:?\s*\d/i.test(fullText)) {
    const b = fullText.match(/(?:Rechnungsbetrag|Amount\s+total)\s*:?[\s_]*([\d.]+,\d{2})/i);
    if (b) return _parseDE(b[1]);
  }
  return null;
}

/**
 * Liefert den Netto-Erwartungswert für englische WGC-Rechnungen.
 * Nimmt die ERSTE eigenständige "Total BETRAG"-Zeile
 * (vor einem etwaigen Prepayment-Abzug auf einer Folgezeile).
 */
function _extractNetTotalEnglish(fullText) {
  const m = fullText.match(/^\s*Total\s+([\d.]+,\d{2})\s*$/m);
  return m ? _parseDE(m[1]) : null;
}

/**
 * Prüft ob die Summe der extrahierten Positionen mit dem erwarteten
 * Nettobetrag übereinstimmt (Toleranz ±1,00 €).
 * Bei Abweichung: eine Sammelposition mit dem korrekten Nettobetrag.
 *
 * @param {object[]} items        - Extrahierte Positionen
 * @param {number|null} netExpected - Erwarteter Nettobetrag aus PDF
 * @param {number} mwstDoc        - MwSt-Satz für die Sammelposition
 */
function _validateAndFallback(items, netExpected, mwstDoc) {
  if (netExpected === null) return items;

  const netExtracted = items.reduce(
    (s, it) => s + it.einzelpreis * it.menge * (1 - (it.rabatt || 0) / 100), 0
  );
  // Positionen vorhanden und Summe passt → unverändert übernehmen
  if (items.length > 0 && Math.abs(netExtracted - netExpected) <= 1.0) return items;

  // Differenz zu groß → Sammelposition mit korrektem Betrag
  console.warn(
    `[parser] Positions-Summe ${netExtracted.toFixed(2)} weicht von Endsumme ` +
    `${netExpected.toFixed(2)} ab (Δ ${(netExtracted - netExpected).toFixed(2)}). ` +
    'Verwende Sammelposition.'
  );
  return [{
    beschreibung: 'Lieferung und Leistung laut Rechnung (Endsumme aus PDF)',
    menge:        1,
    einheit:      'Pausch.',
    einzelpreis:  netExpected,
    mwst:         mwstDoc,
  }];
}

/* ══════════════════════════════════════════════════════
   Helpers
══════════════════════════════════════════════════════ */
function _try(text, patterns, fn) {
  for (const p of patterns) {
    const m = text.match(p);
    if (m) { fn(m); return true; }
  }
  return false;
}

function _deDate(s) {
  const [d, mo, y] = s.split('.');
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

function _parseDE(s) {
  return parseFloat(String(s).replace(/\./g, '').replace(',', '.')) || 0;
}

/**
 * Positionsnummer normalisieren:
 *   "1,2" → "1.2", "1,2,3" → "1.2.3" (Komma-Trenner → Punkt)
 *   "0001" → "1", "0010" → "10" (führende Nullen je Ebene entfernen)
 * @returns {string} normalisierte Nummer oder '' wenn nicht vorhanden
 */
function _normPosNr(s) {
  if (!s) return '';
  return String(s).trim()
    .split(/[.,]/)
    .map(part => part.replace(/^0+(?=\d)/, ''))  // führende Nullen weg, min. 1 Ziffer
    .join('.');
}

function _unitCode(u) {
  const map = {
    Stk: 'Stk', St: 'Stk', ST: 'Stk', Anz: 'Stk', pcs: 'Stk', 'pcs.': 'Stk', pc: 'Stk', 'pc.': 'Stk',
    HUR: 'h', h: 'h', Std: 'h', Stunde: 'h',
    kg: 'kg', m: 'm', km: 'km',
    LS: 'Pausch.', Psch: 'Pausch.',
  };
  return map[u] || 'Stk';
}

/**
 * Zweistelliges Jahr → vierstellig: "24" → "2024", "99" → "1999"
 * "08.01.24" → "08.01.2024"
 */
function _fixYear(dateStr) {
  return dateStr.replace(/^(\d{2}\.\d{2}\.)(\d{2})$/, (_, dm, yy) => {
    const year = parseInt(yy, 10) + (parseInt(yy, 10) >= 50 ? 1900 : 2000);
    return dm + year;
  });
}

/**
 * Ländername (englisch/deutsch) → ISO 3166-1 Alpha-2
 */
function _countryCode(name, streng) {   // streng: unbekannter Name → ''
  const map = {
    'ITALIEN': 'IT', 'ITALY': 'IT',
    'DEUTSCHLAND': 'DE', 'GERMANY': 'DE',
    'FRANKREICH': 'FR', 'FRANCE': 'FR',
    'ÖSTERREICH': 'AT', 'AUSTRIA': 'AT',
    'SPANIEN': 'ES', 'SPAIN': 'ES',
    'NIEDERLANDE': 'NL', 'NETHERLANDS': 'NL',
    'BELGIEN': 'BE', 'BELGIUM': 'BE',
    'SCHWEIZ': 'CH', 'SWITZERLAND': 'CH',
    'GROSSBRITANNIEN': 'GB', 'UNITED KINGDOM': 'GB',
    'TSCHECHIEN': 'CZ', 'CZECH REPUBLIC': 'CZ', 'TSCHECHISCHE REPUBLIK': 'CZ',
    'POLEN': 'PL', 'POLAND': 'PL',
    'LUXEMBURG': 'LU', 'LUXEMBOURG': 'LU',
    'INDIEN': 'IN', 'INDIA': 'IN',
    'DÄNEMARK': 'DK', 'DAENEMARK': 'DK', 'DENMARK': 'DK',
    'SCHWEDEN': 'SE', 'SWEDEN': 'SE', 'SUÈDE': 'SE',
    'NORWEGEN': 'NO', 'NORWAY': 'NO',
    'FINNLAND': 'FI', 'FINLAND': 'FI',
    'PORTUGAL': 'PT',
    'IRLAND': 'IE', 'IRELAND': 'IE',
    'UNGARN': 'HU', 'HUNGARY': 'HU',
    'SLOWAKEI': 'SK', 'SLOVAKIA': 'SK',
    'SLOWENIEN': 'SI', 'SLOVENIA': 'SI',
    'RUMÄNIEN': 'RO', 'ROMANIA': 'RO',
    'BULGARIEN': 'BG', 'BULGARIA': 'BG',
    'KROATIEN': 'HR', 'CROATIA': 'HR',
    'GRIECHENLAND': 'GR', 'GREECE': 'GR',
    'TÜRKEI': 'TR', 'TURKEY': 'TR', 'TURKIYE': 'TR',
    'USA': 'US', 'UNITED STATES': 'US', 'UNITED STATES OF AMERICA': 'US',
    'CHINA': 'CN', 'JAPAN': 'JP', 'SÜDKOREA': 'KR', 'SOUTH KOREA': 'KR',
    'UKRAINE': 'UA', 'RUSSLAND': 'RU', 'RUSSIA': 'RU', 'WEISSRUSSLAND': 'BY', 'BELARUS': 'BY', 'MOLDAU': 'MD', 'MOLDOVA': 'MD',
    'SERBIEN': 'RS', 'SERBIA': 'RS', 'BOSNIEN-HERZEGOWINA': 'BA', 'BOSNIEN UND HERZEGOWINA': 'BA', 'NORDMAZEDONIEN': 'MK',
    'ALBANIEN': 'AL', 'MONTENEGRO': 'ME', 'KOSOVO': 'XK', 'ISLAND': 'IS', 'ICELAND': 'IS', 'LIECHTENSTEIN': 'LI',
    'ESTLAND': 'EE', 'ESTONIA': 'EE', 'LETTLAND': 'LV', 'LATVIA': 'LV', 'LITAUEN': 'LT', 'LITHUANIA': 'LT',
    'ZYPERN': 'CY', 'CYPRUS': 'CY', 'MALTA': 'MT', 'MONACO': 'MC',
    'KANADA': 'CA', 'CANADA': 'CA', 'MEXIKO': 'MX', 'MEXICO': 'MX', 'BRASILIEN': 'BR', 'BRAZIL': 'BR',
    'ARGENTINIEN': 'AR', 'CHILE': 'CL', 'SÜDAFRIKA': 'ZA', 'SUEDAFRIKA': 'ZA', 'SOUTH AFRICA': 'ZA',
    'ISRAEL': 'IL', 'ÄGYPTEN': 'EG', 'MAROKKO': 'MA', 'TUNESIEN': 'TN', 'SAUDI-ARABIEN': 'SA',
    'VEREINIGTE ARABISCHE EMIRATE': 'AE', 'KATAR': 'QA', 'AUSTRALIEN': 'AU', 'AUSTRALIA': 'AU', 'NEUSEELAND': 'NZ',
    'SINGAPUR': 'SG', 'SINGAPORE': 'SG', 'TAIWAN': 'TW', 'THAILAND': 'TH', 'VIETNAM': 'VN', 'MALAYSIA': 'MY',
    'INDONESIEN': 'ID', 'INDONESIA': 'ID', 'KOREA': 'KR', 'KASACHSTAN': 'KZ', 'KAZAKHSTAN': 'KZ', 'GEORGIEN': 'GE', 'ARMENIEN': 'AM',
    'GROSSBRITANNIEN UND NORDIRLAND': 'GB', 'VEREINIGTES KÖNIGREICH': 'GB', 'VEREINIGTES KOENIGREICH': 'GB', 'ENGLAND': 'GB',
    'GREAT BRITAIN': 'GB', 'UK': 'GB', 'VEREINIGTE STAATEN': 'US', 'VEREINIGTE STAATEN VON AMERIKA': 'US',
  };
  const n = name.toUpperCase().replace(/ß/g, 'SS');
  return map[n] || map[name.toUpperCase()] || (streng ? '' : n.slice(0, 2));
}
