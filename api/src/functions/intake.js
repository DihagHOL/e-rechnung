'use strict';
/**
 * HTTP-Trigger: Eingangsrechnung -> Klassifizierung + Validierung + Werk + Daten
 * ============================================================================
 *   GET  /api/intake              -> JSON-Info (Health)
 *   POST /api/intake?werk=<Kuerzel> -> Body = ZUGFeRD-PDF | XRechnung-XML | normales PDF
 *                                    Antwort = JSON-Umschlag (siehe unten)
 *        &absender=<Mailadresse>     optional: Absender der Rechnungsmail (Reply-To, sonst From).
 *                                    Ohne ihn ist alles Eingang und mail.an bleibt null.
 *
 * ZWECK: Eingangsstufe. Eine Datei rein, ein JSON raus, das Power Automate alles
 * liefert, um die Rechnung geprueft in ERAR_<Werk> abzulegen. Das Werk ist bei
 * Eingang meist schon durch das Postfach bekannt -> ?werk= uebergeben; ohne
 * Hinweis wird es aus dem Empfaenger abgeleitet.
 *
 * Antwort:
 *   {
 *     klassifizierung: 'zugferd' | 'xrechnung-xml' | 'pdf-ohne-xml',
 *     quelle:          'PDF' | 'XML',
 *     werk:            Ablage-Werk (Ausgang: aus Verkaeufer; Eingang: ?werk=/Empfaenger),
 *     werkErkannt:     aus dem RechnungsEMPFÄNGER abgeleitet (Eingang-Gegenprobe),
 *     werkAusVerkaeufer: aus dem AUSSTELLER abgeleitet (Ausgang-Erkennung),
 *     richtung:        'Eingang' | 'Ausgang' (Ausgang nur: Werk des Postfachs = Aussteller und
 *                      ?absender= ist eine interne Adresse),
 *     zielbibliothek:  'ERAR_<Werk>' (Eingang) | 'AR_<Werk>' (Ausgang) — fertig fuer den Flow,
 *     werkMismatch:    true, wenn Eingang und ?werk= != werkErkannt (moegliche Fehlleitung),
 *     konform:         'gruen'|'gelb'|'rot'|'ungeprueft',
 *     hinweis:         Klartext, hoechstens 255 Zeichen (passt in "Eine Textzeile"),
 *     hinweisLang:     derselbe Hinweis ungekuerzt (fuer Spalten mit mehreren Zeilen),
 *     konformLabel, accepted, errorCount, warningCount, meldungen[],
 *     bericht:         <roher KoSIT-Pruefbericht als String>  (Archiv/GoBD),
 *     berichtHtml?:    <HTML-Darstellung, falls eingebettet>,
 *     pdfa:            { konform, ... } | null  (veraPDF, nur bei PDF-Eingang),
 *     pdfXmlAbgleich:  { status: 'ok'|'abweichung'|'nicht-pruefbar', materiell, hinweis } | null
 *                      (nur ZUGFeRD; XML bindend -> nur MATERIELLE Abweichung = Rueckfrage),
 *     buchung:         'automatik' | 'unter_vorbehalt' | 'manuell' | 'zurueckgewiesen',
 *     formatMangel:    true, wenn PDF/A-3 fehlt bzw. keine XML (sonstige Rechnung, P1/P2),
 *     manuellePruefung:true + manuellePruefungGrund bei Reverse-Charge/innergem./steuerfrei (P6),
 *     rueckfrageLieferant: true bei materieller PDF↔XML-Abweichung (P4),
 *     bankverbindungKlaeren: true, wenn das PDF eine andere IBAN zeigt als die XML (vor der Zahlung klären),
 *     pruefungOffen:   true, wenn der Prüfdienst nicht erreichbar war (Buchung dann unter Vorbehalt),
 *     zurueckweisung:  { grund, text } | null (harter Stopp MINIMUM/BASIC-WL, P3),
 *     kreditorAktion:  { art:'berichtigung'|'zurueckweisung'|'abweichung', grund, text, mail? } | null,
 *                      mail = { art, betreff, html, text, anhang:{name,base64}, an, anQuelle }: Mail an den
 *                      Lieferanten bei Zurückweisung und bei Abweichungen (gelb), siehe ../kreditormail.js.
 *                      an = Mailadresse aus der E-Rechnung (BT-43, sonst BT-34) oder null: dann an den
 *                      Absender der Rechnungsmail,
 *     konvertiertesPdf:true, wenn ein technisch konvertiertes Ersatz-PDF erzeugt wurde (P8),
 *     formaleHinweise: [ … ] (Leitweg/elektr. Adresse — kein USt-Pruefgrund, P5),
 *     daten:           { nummer, datum, steller, empfaenger, netto, steuerkategorie, ... } | null,
 *     datenQuelle:     'pdf-text' | 'ocr', nur bei PDF ohne E-Rechnung: daten sind gelesen, nicht bestätigt,
 *     xml:             <extrahierte/empfangene E-Rechnungs-XML> | null,
 *     lesbarPdfBase64: <XML -> gerendertes PDF/A, base64> | null (reine XML, Formatmangel, ZUGFeRD gelb),
 *   }
 *
 * authLevel "function" (per ?code=<KEY>, ohne M365) — wie /api/validate, /api/convert.
 */
const { app } = require('@azure/functions');
const { validateXml, istMinimalprofil } = require('../kosit');
const { validateMustang } = require('../mustang');
const { extractInvoiceXml } = require('../pdfxml');
const { validatePdfA } = require('../verapdf');
const { convertXmlToPdf, parseInvoiceData } = require('../converter');
const { detectWerkFromBuyer, detectWerkFromSeller, istInterneAdresse } = require('../werk');
const { normalizeBody } = require('../httpbody');
const { pdfXmlAbgleich } = require('../pdfabgleich');
const { kopfdatenAusPdf } = require('../kopfdaten');
const { restbetraege, hinweisRestbetrag } = require('../restbetrag');
const { feldGrenzen } = require('../feldlaenge');
const { kreditorMail } = require('../kreditormail');

// Standardtext fuer die Berichtigungs-Aufforderung an den Kreditor (Punkte 1/2:
// fehlendes PDF/A-3 bzw. fehlende eingebettete XML -> "sonstige Rechnung", nicht
// ablehnen, unter Vorbehalt buchen, Berichtigung anfordern).
const TEXT_BERICHTIGUNG_FORMAT =
  'Ihre Rechnung erfüllt nicht das gesetzliche E-Rechnungs-Format (PDF/A-3 fehlerhaft '
  + 'bzw. keine eingebettete XML). Wir verarbeiten sie als sonstige Rechnung unter '
  + 'Vorbehalt. Bitte übermitteln Sie eine korrigierte E-Rechnung (XRechnung oder '
  + 'ZUGFeRD/Factur-X, Profil EN16931 oder höher).';

// Zurueckweisung bei Fehlern in der Pruefung nach EN 16931 (Pruefergebnis rot).
const TEXT_ZURUECKWEISUNG_FEHLER =
  'Ihre E-Rechnung hat die Prüfung nach EN 16931 nicht bestanden und ist so keine gültige '
  + 'E-Rechnung. Wir können sie nicht verarbeiten und bitten Sie um eine korrigierte '
  + 'E-Rechnung (XRechnung oder ZUGFeRD/Factur-X, Profil EN16931 oder höher).';

// Prüfdienst nicht erreichbar: steht vorn in ValidierungsMeldung, das Monitoring zählt die Rechnung als Fehler.
const TEXT_PRUEFUNG_OFFEN = 'Prüfung nicht gelaufen (Prüfdienst nicht erreichbar). Buchungsweg unter Vorbehalt. '
  + 'Die IT muss die Prüfung neu anstoßen.';

// Hinweis bei Warnungen (Prüfergebnis gelb): Rechnung wird gebucht, Lieferant soll es künftig vermeiden.
const TEXT_HINWEIS_ABWEICHUNG =
  'Ihre E-Rechnung weist geringfügige Abweichungen auf. Wir verarbeiten sie trotzdem und bitten Sie, '
  + 'die Anforderungen an E-Rechnungen künftig einzuhalten.';

app.http('intake', {
  methods: ['GET', 'POST'],
  authLevel: 'function',
  route: 'intake',
  handler: async (request, context) => {
    if (request.method === 'GET') {
      return {
        status: 200,
        jsonBody: {
          service: 'E-Rechnung Eingangsstufe (Klassifizierung + Validierung + Werk)',
          usage: 'POST ZUGFeRD-PDF | XRechnung-XML | normales PDF (optional ?werk=<Kuerzel> '
               + 'aus dem Postfach) -> JSON { klassifizierung, richtung, zielbibliothek, werk, '
               + 'werkErkannt, werkAusVerkaeufer, werkMismatch, konform, bericht, pdfa, daten, '
               + 'xml, lesbarPdfBase64 }',
        },
      };
    }

    const raw = Buffer.from(await request.arrayBuffer());
    if (!raw.length) return problem(400, 'Leerer Request-Body. Bitte PDF oder XML senden.');

    // Body robust normalisieren (roh, base64 oder Power-Automate-{$content}-Wrapper).
    const norm = normalizeBody(raw);
    if (!norm) {
      return problem(400, 'Body ist weder ein PDF (%PDF-) noch XML (<…>), '
        + 'auch nicht als base64 oder Power-Automate-Hülle erkennbar.');
    }
    const buf = norm.buf;
    const isPdf = norm.isPdf;

    // Werk ist bei Eingang i. d. R. schon durch das Postfach / die E-Mail-Adresse
    // bekannt -> als ?werk=<Kuerzel> uebergeben. Dann dient die Kaeufer-Erkennung
    // nur noch als Gegenprobe (werkMismatch). Ohne Hinweis wird das Werk aus dem
    // Empfaenger abgeleitet.
    const werkHinweis = String(request.query.get('werk') || request.query.get('gesellschaft') || '')
      .toUpperCase().trim();
    // Absender der Rechnungsmail (vom Flow, optional): entscheidet mit, ob eine Rechnung
    // eines DIHAG-Werks Ausgang ist, und an wen die Lieferanten-Mail gehen darf.
    const absender = String(request.query.get('absender') || '').trim().toLowerCase().slice(0, 200);

    const res = {
      klassifizierung: null,
      quelle: isPdf ? 'PDF' : 'XML',
      werk: werkHinweis,
      werkErkannt: '',
      werkAusVerkaeufer: '',
      werkMismatch: false,
      richtung: '',
      zielbibliothek: '',
      konform: 'ungeprueft',
      konformLabel: 'Ungeprueft',
      accepted: null,
      errorCount: 0,
      warningCount: 0,
      meldungen: [],
      meldungenText: '',
      hinweis: '',
      pruefwerkzeug: '',
      bericht: null,
      pdfa: null,
      daten: null,
      dateibasis: '',
      // Buchungs-/Prozesssteuerung (UStAE/GoBD):
      buchung: 'automatik',        // 'automatik' | 'unter_vorbehalt' | 'manuell' | 'zurueckgewiesen'
      formatMangel: false,         // PDF/A-3 fehlt bzw. keine XML -> sonstige Rechnung (P1/P2)
      manuellePruefung: false,     // Reverse-Charge/innergem./steuerfrei -> Vier-Augen (P6)
      manuellePruefungGrund: '',
      rueckfrageLieferant: false,  // materielle PDF↔XML-Abweichung (P4)
      kreditorAktion: null,        // { art:'berichtigung'|'zurueckweisung'|'abweichung', grund, text, mail? }
      zurueckweisung: null,        // harter Stopp MINIMUM/BASIC-WL (P3)
      konvertiertesPdf: false,     // technisch konvertiertes Ersatz-PDF erzeugt (P8)
      pdfXmlAbgleich: null,
      xml: null,
      lesbarPdfBase64: null,
    };

    // 1) Klassifizieren + XML gewinnen
    let xml = null;
    let embeddedUnsupported = false;   // eingebettete XML vorhanden, aber Fremdformat (openTRANS/BMEcat)
    if (isPdf) {
      try { xml = await extractInvoiceXml(buf); }
      catch (e) { xml = null; if (e && e.code === 'EMBEDDED_NOT_EINVOICE') embeddedUnsupported = true; }
      res.klassifizierung = xml ? 'zugferd' : 'pdf-ohne-xml';
    } else {
      xml = buf.toString('utf8');
      res.klassifizierung = 'xrechnung-xml';
    }

    // 2) PDF/A-Huelle jeder eingehenden PDF pruefen (veraPDF), sofern konfiguriert.
    if (isPdf) {
      try { const p = await validatePdfA(buf); if (p) res.pdfa = p; }
      catch (e) { res.pdfa = { konform: 'ungeprueft', error: msg(e) }; }
    }

    // 3) Reine PDF ohne E-Rechnung: KEIN Ablehnungsgrund (Punkt 2). Als "sonstige
    //    Rechnung" werten, unter Vorbehalt buchen, Berichtigung anfordern. Ohne
    //    strukturierte Daten ist die Richtung nicht sicher bestimmbar -> Eingang.
    if (!xml) {
      res.konformLabel = 'Sonstige Rechnung (keine E-Rechnung)';
      res.formatMangel = true;
      res.buchung = 'unter_vorbehalt';
      res.kreditorAktion = {
        art: 'berichtigung',
        grund: embeddedUnsupported ? 'fremdformat-xml' : 'keine-xml',
        text: TEXT_BERICHTIGUNG_FORMAT,
      };
      // Reihenfolge nach Wichtigkeit: wird der Hinweis auf 255 Zeichen gekürzt
      // (feldGrenzen), fällt der Betrag zuerst weg.
      // Nur sagen, was feststeht: Gebucht ist noch nichts, und ob der Lieferant eine E-Rechnung
      // schicken muss, klaert die Einschaetzung im Monitoring (BPMN „Sonstige Rechnung einschaetzen“).
      const vorbehalt = ' Buchungsweg unter Vorbehalt, Einschätzung im Monitoring offen'
        + ' (UStAE 14.1 Abs. 2, 15.2a Abs. 1a).';
      res.hinweis = embeddedUnsupported
        ? 'Eingebettete XML ist keine E-Rechnung nach EN 16931 (z. B. openTRANS/BMEcat).'
        : 'Keine E-Rechnungs-XML eingebettet.';
      // Lieferant, Kopfdaten und Beträge aus dem PDF (Vorschlag), bei Scans per Texterkennung.
      // Felder, die nicht sicher lesbar sind, bleiben null, damit der Flow sie leer laesst.
      // dateibasis bleibt leer: der Dateiname kommt weiter aus dem Anhang. Ein gelesener
      // Kleinbetrag blendet im Monitoring nichts aus, das bestätigt die Buchhaltung (ugKleinbetrag).
      const k = isPdf ? await kopfdatenAusPdf(buf, { absender, werk: werkHinweis }).catch(() => null) : null;
      if (k) {
        res.daten = Object.assign(_leereDaten(), {
          nummer: k.nummer, datum: k.datum, faelligkeit: k.faelligkeit, steller: k.steller, stellerVat: k.stellerVat,
          netto: k.netto, brutto: k.brutto, waehrung: k.waehrung,
        });
        res.datenQuelle = k.quelle;
        res.kleinunternehmer = k.kleinunternehmer;
        res.hinweis += (k.kleinunternehmer ? ' Verweis auf § 19 UStG (Kleinunternehmer), keine E-Rechnungspflicht.' : '')
          + vorbehalt
          + (k.quelle === 'ocr' ? ' Kopfdaten per Texterkennung aus dem Scan, bitte prüfen.' : ' Kopfdaten aus dem PDF-Text, bitte prüfen.');
      } else {
        res.hinweis += vorbehalt;
      }
      res.richtung = 'Eingang';
      res.zielbibliothek = werkHinweis ? `ERAR_${werkHinweis}` : '';
      return { status: 200, jsonBody: feldGrenzen(res) };
    }

    res.xml = xml;

    // 4) Validierung inkl. vollstaendigem Bericht (Archiv/GoBD).
    //    ZUGFeRD/Factur-X -> Mustang (prueft das TATSAECHLICHE Profil, EXTENDED
    //    inklusive; kein EN16931-Fehlalarm). Reine XRechnung-XML -> KoSIT.
    const zugferd = res.klassifizierung === 'zugferd';
    try {
      const v = zugferd
        ? await validateMustang(buf, { withReport: true, minimalprofil: istMinimalprofil(xml) })
        : await validateXml(xml, { withReport: true });
      res.konform = v.konform;
      res.konformLabel = v.konformLabel;
      res.accepted = v.accepted;
      res.errorCount = v.errorCount;
      res.warningCount = v.warningCount;
      res.meldungen = v.meldungen;
      res.meldungenText = v.meldungenText || '';
      res.hinweis = v.hinweis || '';
      res.bericht = v.bericht || null;
      res.pruefwerkzeug = zugferd ? 'Mustang (ZUGFeRD-Profil)' : 'KoSIT (XRechnung/EN16931)';
      if (v.berichtHtml) res.berichtHtml = v.berichtHtml;
      if (v.profilFallback) res.profilFallback = v.profilFallback;
      if (v.formaleHinweise && v.formaleHinweise.length) res.formaleHinweise = v.formaleHinweise;

      // Punkt 3: MINIMUM/BASIC-WL = harter Stopp -> automatische Zurueckweisung.
      if (v.zurueckweisung) {
        res.zurueckweisung = v.zurueckweisung;
        res.kreditorAktion = { art: 'zurueckweisung', grund: v.zurueckweisung.grund, text: v.zurueckweisung.text };
        res.buchung = 'zurueckgewiesen';
      }
      // Fehler in der Pruefung (rot, z. B. Summen passen nicht): keine gueltige E-Rechnung,
      // nicht buchen, korrigierte E-Rechnung anfordern. Gelb (nur Warnungen): gueltig, aber
      // unter Vorbehalt, damit jemand draufschaut. Bis 10/2026 blieben beide auf Automatik.
      // Rein formale Fehler (Leitweg) machen KoSIT schon gruen, sie landen nicht hier.
      if (res.konform === 'rot' && !res.zurueckweisung) {
        res.zurueckweisung = { grund: 'pruefung-rot', text: TEXT_ZURUECKWEISUNG_FEHLER };
        res.kreditorAktion = { art: 'zurueckweisung', grund: 'pruefung-rot', text: TEXT_ZURUECKWEISUNG_FEHLER };
        res.buchung = 'zurueckgewiesen';
      } else if (res.konform === 'gelb' && res.buchung === 'automatik') {
        res.buchung = 'unter_vorbehalt';
      }
      // Punkt 1: PDF/A-3 fehlt -> KEIN Ablehnungsgrund. Sonstige Rechnung, unter
      // Vorbehalt buchen, Berichtigung anfordern (konform bleibt das XML-Urteil).
      if (v.pdfaMangel && !res.zurueckweisung) {
        res.formatMangel = true;
        if (res.buchung === 'automatik') res.buchung = 'unter_vorbehalt';
        res.kreditorAktion = res.kreditorAktion
          || { art: 'berichtigung', grund: 'kein-pdfa3', text: TEXT_BERICHTIGUNG_FORMAT };
        res.hinweis = [res.hinweis,
          'PDF/A-3 fehlerhaft, zählt als sonstige Rechnung. Buchungsweg unter Vorbehalt, Einschätzung im Monitoring offen.']
          .filter(Boolean).join(' | ');
      }
      // Gelb ohne Formatmangel: gültig und gebucht, der Lieferant bekommt einen Hinweis auf die Abweichungen.
      if (res.konform === 'gelb' && !res.kreditorAktion) {
        res.kreditorAktion = { art: 'abweichung', grund: 'pruefung-gelb', text: TEXT_HINWEIS_ABWEICHUNG };
      }
    } catch (e) {
      // Pruefdienst nicht erreichbar (Kaltstart, Zeitlimit, Stoerung): nicht auf Automatik lassen.
      // Ohne Pruefung ist nichts ueber die Rechnung bekannt, also unter Vorbehalt und neu pruefen.
      context.error('Validierung fehlgeschlagen:', e);
      res.konform = 'ungeprueft';
      res.validierungsFehler = msg(e);
      res.pruefungOffen = true;
      if (res.buchung === 'automatik') res.buchung = 'unter_vorbehalt';
      res.hinweis = [TEXT_PRUEFUNG_OFFEN, res.hinweis].filter(Boolean).join(' | ');
    }

    // 5) Kopfdaten + Werk-Gegenprobe aus dem Empfaenger.
    try {
      const d = parseInvoiceData(xml);
      res.daten = mapDaten(d);
      // Bereits gezahlte Beträge (Schlussrechnung nach Abschlägen): Spalten zeigen den Rest
      const rest = restbetraege(d);
      if (rest) res.hinweis = [res.hinweis, hinweisRestbetrag(d, rest)].filter(Boolean).join(' | ');
      // Kollisions-/dublettensicherer Dateiname-Baustein: <Nummer>_<StellerVat>.
      // Zwei Lieferanten koennen dieselbe Rechnungsnummer vergeben -> erst mit der
      // Aussteller-USt-IdNr. (BT-31) wird der Schluessel eindeutig. Existiert die
      // Datei mit diesem Namen bereits in ERAR_<Werk>, ist es eine echte Dublette.
      res.dateibasis = _dateibasis(res.daten);
      res.werkErkannt = detectWerkFromBuyer(res.daten);         // kaeuferbasiert (Eingang)
      res.werkAusVerkaeufer = detectWerkFromSeller(res.daten);  // ausstellerbasiert (Ausgang)

      // Richtung: Ausgang nur, wenn das Werk des Postfachs selbst der VERKAEUFER ist (eigene
      // Rechnung als Kopie im Eingang) UND die Mail von einer internen Adresse kam. Den
      // Verkaeufer kann jeder in seine Rechnung schreiben; extern eingegangen bleibt es
      // Eingang mit Hinweis. Rechnungen anderer DIHAG-Werke (Konzernrechnungen) sind Eingang.
      const eigenesWerk = !!res.werkAusVerkaeufer && (!werkHinweis || res.werkAusVerkaeufer === werkHinweis);
      res.richtung = eigenesWerk && istInterneAdresse(absender) ? 'Ausgang' : 'Eingang';
      if (eigenesWerk && res.richtung === 'Eingang') {
        res.hinweis = [res.hinweis, `Aussteller ist ${res.werkAusVerkaeufer} selbst, die Mail kam aber nicht von einer internen Adresse. Bitte prüfen.`]
          .filter(Boolean).join(' | ');
      }

      // Ablage-Werk + fertige Zielbibliothek (AR_<Werk> = Ausgang | ERAR_<Werk> =
      // Eingang) — der Flow schreibt damit ohne eigene Logik in die richtige Bibliothek.
      const werkAblage = res.richtung === 'Ausgang'
        ? (res.werkAusVerkaeufer || werkHinweis)
        : (werkHinweis || res.werkErkannt);
      if (werkAblage) res.werk = werkAblage;
      res.zielbibliothek = werkAblage
        ? `${res.richtung === 'Ausgang' ? 'AR' : 'ERAR'}_${werkAblage}`
        : '';

      // Gegenprobe nur fuer Eingang sinnvoll (Postfach-Werk vs. Empfaenger-Werk).
      res.werkMismatch = !!(res.richtung === 'Eingang' && werkHinweis
        && res.werkErkannt && werkHinweis !== res.werkErkannt);

      // Punkt 6: Reverse-Charge / innergemeinschaftliche Lieferung / steuerfrei
      // (§4 Nr. 1-7) -> ZWINGEND manuelle Pruefung (Vier-Augen), keine Automatik-
      // buchung (Vorsteuerrisiko, GoBD-Kontrollverfahren). Standard-Inlandsumsatz
      // (S = 19/7 %) und "ohne USt-Ausweis" (Z) bleiben in der Automatik.
      // Nur im Eingang: Bei eigenen Ausgangsrechnungen gibt es keinen Vorsteuerabzug zu sichern.
      const kat = String(res.daten.steuerkategorie || '').toUpperCase();
      if (res.richtung === 'Eingang' && ['AE', 'K', 'G', 'E', 'O'].includes(kat)) {
        res.manuellePruefung = true;
        if (res.buchung !== 'zurueckgewiesen') res.buchung = 'manuell';
        res.manuellePruefungGrund = {
          AE: 'Reverse-Charge (§13b UStG)',
          K:  'Innergemeinschaftliche Lieferung',
          G:  'Ausfuhrlieferung (Drittland)',
          E:  'Steuerbefreit (§4 UStG)',
          O:  'Nicht steuerbar',
        }[kat] || 'Steuerbefreiung/Sonderfall';
        res.hinweis = [res.hinweis, `${res.manuellePruefungGrund}: Vier-Augen-Prüfung erforderlich.`]
          .filter(Boolean).join(' | ');
      }
    } catch (e) {
      res.datenFehler = msg(e);
    }

    // Punkt 4: PDF↔XML-Abgleich (nur ZUGFeRD). Die XML ist umsatzsteuerlich bindend
    // (UStAE 14.4 Abs. 3) -> NICHT abwerten, immer aus der XML buchen. Bei echter
    // Abweichung (Nummer, Steuer, Brutto, Empfaenger, Datum, IBAN; siehe pdfabgleich.js)
    // Rueckfrage setzen.
    if (res.klassifizierung === 'zugferd') {
      try {
        const ab = await pdfXmlAbgleich(buf, res.daten || {});
        res.pdfXmlAbgleich = ab;
        if (ab.status === 'abweichung' && ab.materiell) {
          res.rueckfrageLieferant = true;
          // Andere IBAN im Bild: vor der Zahlung beim Lieferanten klaeren (pdfabgleich.js)
          if (ab.bankverbindung) res.bankverbindungKlaeren = true;
          // Grund der Rueckfrage zuerst: Auf 255 Zeichen gekuerzt (feldGrenzen) fallen sonst
          // genau diese Saetze weg, und im Monitoring steht eine Rueckfrage ohne Grund.
          res.hinweis = [ab.hinweis, res.hinweis].filter(Boolean).join(' | ');
        } else if (ab.status === 'nicht-pruefbar' && ab.hinweis) {
          res.hinweis = [res.hinweis, ab.hinweis].filter(Boolean).join(' | ');
        }
      } catch (e) {
        res.pdfXmlAbgleich = { status: 'nicht-pruefbar', pruefbar: false, materiell: false, fehler: msg(e), hinweis: '' };
      }
    }

    // 6) Lesbares/technisch konvertiertes PDF/A rendern (Punkt 8):
    //    - reine XRechnung-XML: immer (es gibt kein lesbares Original)
    //    - ZUGFeRD mit PDF/A-3-Mangel: Ersatz-PDF aus der XML erzeugen. Das Original
    //      bleibt ZUSAETZLICH erhalten (der Flow ersetzt es NICHT); das Ersatz-PDF
    //      wird als "technisch konvertiert" gekennzeichnet (GoBD Rz. 135).
    //    - ZUGFeRD mit Warnungen (gelb, unter Vorbehalt): Ansicht der bindenden XML fuer
    //      die Pruefung. Das Original ist in Ordnung, das PDF ersetzt es nicht und ist
    //      deshalb nicht "technisch konvertiert" (seit 12.11.2026).
    const ersatzPdf = res.klassifizierung === 'xrechnung-xml' || res.formatMangel;
    const ansichtPdf = res.klassifizierung === 'zugferd' && res.konform === 'gelb';
    if (ersatzPdf || ansichtPdf) {
      try {
        const { pdf } = await convertXmlToPdf(xml);
        res.lesbarPdfBase64 = Buffer.from(pdf).toString('base64');
        res.konvertiertesPdf = ersatzPdf;
      } catch (e) {
        res.renderFehler = msg(e);
      }
    }

    // Fertige Mail an den Lieferanten (Zurückweisung, Abweichungen), erst hier: Richtung und Daten stehen fest
    if (res.kreditorAktion) {
      const mail = kreditorMail(res, { absender });
      if (mail) res.kreditorAktion.mail = mail;
    }

    return { status: 200, jsonBody: feldGrenzen(res) };
  },
});

/** Alle Felder von mapDaten, aber null statt Standardwert (sonstige Rechnung). */
function _leereDaten() {
  const d = mapDaten({});
  for (const k of Object.keys(d)) d[k] = null;
  return d;
}

/** Geparste Rechnungsdaten -> flaches Feld-Set fuer die SharePoint-Spalten. */
function mapDaten(d) {
  d = d || {};
  // Mit bereits gezahlten Beträgen (BT-113) sind Netto, MwSt und Brutto die Restbeträge,
  // Brutto = fälliger Betrag (BT-115), wie im Sichtbild und bei der Zahlung (api/src/restbetrag.js).
  const rest = restbetraege(d);
  return {
    nummer:             d.rechnungsnummer   || '',
    datum:              d.rechnungsdatum    || '',
    faelligkeit:        d.faelligkeitsdatum || '',
    art:                d.rechnungsart      || '',
    syntax:             d.syntax            || '',
    steller:            d.verkaeufer        || '',
    stellerVat:         d.verkaeufervat     || '',
    stellerMail:        _mailAusRechnung(d.verkaeuferemail),   // BT-43, sonst BT-34 (nur echte Mailadresse)
    empfaenger:         d.kaeufer           || '',
    empfaengerVat:      d.kaeufervat        || '',
    empfaengerOrt:      d.kaeuferstadt      || '',
    empfaengerLand:     d.kaeuferland       || '',
    leitwegid:          d.leitwegid         || '',
    bestellnummer:      d.bestellnummer     || '',
    lieferscheinnummer: d.lieferscheinnummer|| '',
    zahlungsreferenz:   d.zahlungsreferenz  || '',
    iban:               String(d.iban || '').replace(/\s+/g, '').toUpperCase(),   // BT-84, für den Abgleich mit dem Sichtbild
    netto:              rest ? rest.netto  : Number(d.netTotal   || 0),
    mwst:               rest ? rest.mwst   : Number(d.vatTotal   || 0),
    brutto:             rest ? rest.brutto : Number(d.grossTotal || 0),
    // Gesamtbeträge laut XML und bereits gezahlt, für den Abgleich mit dem Sichtbild
    gesamtNetto:        Number(d.netTotal   || 0),
    gesamtMwst:         Number(d.vatTotal   || 0),
    gesamtBrutto:       Number(d.grossTotal || 0),
    gezahlt:            Number(d.gezahlt    || 0),
    waehrung:           d.waehrung          || 'EUR',
    steuerkategorie:    d.steuerkategorie   || '',   // UNTDID 5305 (S/Z/AE/K/G/E/O) -> Punkt 6
  };
}

/** Mailadresse aus der Rechnung: „mailto:“ weg, nur wenn es wirklich eine Adresse ist (BT-34 kann eine GLN sein). */
function _mailAusRechnung(v) {
  const m = String(v || '').trim().replace(/^mailto:/i, '');
  return /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/.test(m) ? m : '';
}

/**
 * Dublettensicherer Dateiname-Baustein: "<Nummer>_<Lieferantenkennung>".
 * Lieferant = USt-IdNr. des Ausstellers (BT-31, weltweit eindeutig), sonst ein
 * Namens-Slug. Der Lieferant steht BEWUSST HINTEN: eine USt-IdNr. beginnt mit
 * Buchstaben, so kürzt die Monitoring-Datums-Strip-Regel (_\d{6,8}$) eine rein
 * numerische Rechnungsnummer nicht faelschlich weg. Ergebnis ist zugleich der
 * Dedup-Schluessel: gleiche Datei im ERAR_<Werk> = echte Dublette.
 */
function _dateibasis(d) {
  if (!d) return '';
  const clean = (s, max) => String(s || '')
    .replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\s/g, '_').slice(0, max);
  const nummer = clean(d.nummer, 40);
  let steller = String(d.stellerVat || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!steller) steller = clean(d.steller, 24).replace(/[^A-Za-z0-9_]/g, '');
  return [nummer, steller].filter(Boolean).join('_');
}

function msg(e) { return e && e.message ? e.message : String(e); }

function problem(status, message) {
  return {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    jsonBody: { error: message },
  };
}
