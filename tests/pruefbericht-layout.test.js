// node tests/pruefbericht-layout.test.js
// js/pruefbericht.js: ein Layout für den Prüfbericht in der Mail an Lieferanten und im Monitoring.
// Gespeicherte Berichte von KoSIT und Mustang lesen, HTML maskieren, Ansicht im Monitoring.
// Braucht api/node_modules (@xmldom/xmldom) wie tests/zahlung.test.js.
const assert = require('assert');
const path = require('path');
const { DOMParser } = require(path.join(__dirname, '../api/node_modules/@xmldom/xmldom'));
const P = require('../js/pruefbericht.js');
const B = require('../js/bearbeitung.js');
const ug = require('../js/umsatzgrenze.js');
Object.assign(global, { bhZiel: B.bhZiel, bhZusammen: B.bhZusammen, bhAusFeldern: B.bhAusFeldern,
  ugLieferantFuer: ug.ugLieferantFuer, ugMitXml: ug.ugMitXml });
const M = require('../js/monitoring.js');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const hat = (s, teil, m) => { assert.ok(s.includes(teil), m + ': fehlt ' + teil); n++; };
const ohne = (s, teil, m) => { assert.ok(!s.includes(teil), m + ': unerwartet ' + teil); n++; };

// 1) KoSIT-Bericht (erfunden, Aufbau wie vom Daemon)
const kosit = `<?xml version="1.0"?><rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1">
  <rep:timestamp>2026-12-03T12:51:05.966Z</rep:timestamp>
  <rep:validationStepResult>
    <rep:message level="error" code="BR-DE-6">[BR-DE-6] Telefonnummer fehlt &amp; mehr</rep:message>
    <rep:message level="warning" code="BR-DE-17">Rechnungsart 386 nur eingeschränkt</rep:message>
    <rep:message level="information" code="X">nur Information</rep:message>
    <rep:message level="error" code="PEPPOL-EN16931-R010">Elektronische Adresse des Käufers fehlt</rep:message>
    <rep:message level="error" code="BR-DE-6">[BR-DE-6] Telefonnummer fehlt &amp; mehr</rep:message>
  </rep:validationStepResult><rep:assessment><rep:reject/></rep:assessment></rep:report>`;
let roh = P.pbRohbericht(kosit);
gleich([roh.werkzeug, roh.zeit], ['KoSIT (XRechnung/EN 16931)', '2026-12-03T12:51:05.966Z'], 'KoSIT: Werkzeug und Zeit');
gleich(roh.befunde, [
  { level: 'error', text: '[BR-DE-6] Telefonnummer fehlt & mehr' },
  { level: 'warning', text: '[BR-DE-17] Rechnungsart 386 nur eingeschränkt' },
  { level: 'formal', text: '[PEPPOL-EN16931-R010] Elektronische Adresse des Käufers fehlt' },
], 'KoSIT: Fehler, Warnung mit Code, Information fällt weg, Leitweg und Adresse nur Hinweis, doppelte einmal');

// 2) Mustang-Bericht mit veraPDF-Befund (Aufbau wie vom Dienst, Texte gekürzt)
const mustang = `<?xml version="1.0" encoding="UTF-8"?>
<validation filename="tmp.pdf" datetime="2026-12-03 12:52:10">
  <pdf>ValidationResult [flavour=3b, totalAssertions=20377, assertions=[TestAssertion [ruleId=RuleId [specification=ISO 19005-3:2012, clause=6.2.11.4.2, testNumber=2], status=failed, message=If the FontDescriptor dictionary contains a CIDSet stream, location=Location [level=CosDocument, context=root/document[0]/font[0](X+Exo-Bold)], locationContext=null, errorMessage=A CIDSet entry does not identify all glyphs]], isCompliant=false]
    <summary status="invalid"/>
  </pdf>
  <xml><messages>
    <notice type="27" location="/x" criterion="a &gt; b">Business process MUST be provided. [ID PEPPOL-EN16931-R001] from /xslt/XR_30/x.xslt)</notice>
    <error type="4" location="/y">[BR-CO-25]-Fälligkeit fehlt. [ID FX-SCH-A-000155] from /xslt/ZF_232/FACTUR-X_EN16931.xslt)</error>
  </messages><summary status="invalid"/></xml>
  <summary status="invalid"/>
</validation>`;
roh = P.pbRohbericht(mustang);
gleich([roh.werkzeug, roh.zeit], ['Mustang (ZUGFeRD/Factur-X) und veraPDF (PDF/A)', '2026-12-03T12:52:10Z'], 'Mustang: Werkzeug, Zeit als UTC');
gleich(roh.befunde, [
  { level: 'error', text: '[BR-CO-25]-Fälligkeit fehlt.' },
  { level: 'warning', text: 'Business process MUST be provided.' },
  { level: 'pdfa', text: 'Klausel 6.2.11.4.2: A CIDSet entry does not identify all glyphs' },
], 'Mustang: Fehler zuerst, Hinweis als Warnung, PDF/A aus veraPDF, ohne [ID …] und xslt');
gleich(P.pbRohbericht('<validation datetime="x"><pdf>ValidationResult [isCompliant=false]<summary status="invalid"/></pdf><xml></xml></validation>').befunde,
  [{ level: 'pdfa', text: 'Die PDF-Datei entspricht nicht PDF/A-3.' }], 'Mustang: PDF/A ungültig ohne lesbare Regel');
gleich(P.pbRohbericht('<irgendwas/>'), { werkzeug: '', zeit: '', befunde: [] }, 'unbekannter Bericht');
const imProfil = mustang.replace('<xml><messages>', '<xml><info><profile>urn:cen.eu:en16931:2017</profile></info><messages>');
gleich(P.pbRohbericht(imProfil).befunde.map(b => b.level), ['error', 'pdfa', 'formal'], 'Mustang im Profil EN 16931: Geschäftsprozess nur Hinweis');

// 3) HTML: alles maskiert, CSP nur für die Anzeige
const inhalt = P.pbInhalt(new DOMParser().parseFromString('<rsm:I xmlns:rsm="u"><ID schemeID="0088">A&lt;1</ID><L><N>x</N></L></rsm:I>', 'text/xml').documentElement);
gleich(inhalt.map(z => [z.tiefe, z.name, z.wert, z.attr]), [[0, 'I', '', []], [1, 'ID', 'A<1', [['schemeID', '0088']]], [1, 'L', '', []], [2, 'N', 'x', []]],
  'Inhalt: Tiefe, Name ohne Präfix, Wert, Attribute ohne xmlns');
const html = P.pbBerichtHtml({ nummer: '<script>1</script>', zeilen: [['Rechnungssteller', 'A & "B"'], ['Leer', '']], akzent: '#B42318',
  befunde: [{ level: 'error', text: '<img src=x onerror=1>' }, { level: 'formal', text: 'f' }, { level: 'pdfa', text: 'p' }], inhalt,
  csp: true, fuss: [{ text: 'Original', url: 'https://x.example/a?b=1&c="2"' }, 'Stand <heute>'] });
ohne(html, '<script>', 'keine Skripte aus der Nummer');
ohne(html, '<img', 'keine Elemente aus Befunden');
hat(html, 'E-Rechnung &lt;script&gt;1&lt;/script&gt;', 'Nummer maskiert');
hat(html, 'A &amp; &quot;B&quot;', 'Werte maskiert');
ohne(html, '>Leer<', 'leere Zeilen fallen weg');
hat(html, `content="default-src 'none'; style-src 'unsafe-inline'"`, 'CSP ohne Skripte');
hat(html, 'Befunde (3)', 'Anzahl Befunde');
hat(html, '>Fehler</td>', 'Art Fehler');
hat(html, '>Hinweis</td>', 'Art Hinweis');
hat(html, '>PDF/A</td>', 'Art PDF/A');
hat(html, 'href="https://x.example/a?b=1&amp;c=&quot;2&quot;" target="_blank" rel="noopener noreferrer"', 'Link maskiert');
hat(html, 'Stand &lt;heute&gt;', 'Fußtext maskiert');
hat(html, 'A&lt;1</strong> <span style="font-size:12px;color:#6B7280;">schemeID: 0088</span>', 'Inhalt mit Wert und Attribut');
const ohneCsp = P.pbBerichtHtml({ zeilen: [], akzent: '#F08300', befunde: [], leer: 'Keine Befunde.' });
ohne(ohneCsp, 'Content-Security-Policy', 'ohne csp keine CSP (Anhang der Mail wie bisher)');
hat(ohneCsp, 'Keine Befunde.', 'Text ohne Befunde');
ohne(ohneCsp, 'Inhalt der Rechnung', 'ohne Inhalt kein Abschnitt');

// 4) Ansicht im Monitoring: Angaben aus der Zeile, Ergebnis wie in der Tabelle
const zeile = { nummer: 'RE1', datum: '2026-12-01', brutto: 2310.65, waehrung: 'EUR', steller: 'Lieferant GmbH', empf: 'Werk GmbH',
  werk: 'EIS', richtung: 'Eingang', konform: 'Gelb - Warnungen', meldung: 'Warnung: [BR-DE-17] Rechnungsart 386' };
const d = M._monBerichtDaten(zeile, { werkzeug: 'KoSIT (XRechnung/EN 16931)', zeit: '2026-12-03T12:51:05Z', befunde: [] }, []);
const z = Object.fromEntries(d.zeilen);
gleich([z.Rechnungsnummer, z.Rechnungsdatum, z.Werk, z['Geprüft am'], z.Ergebnis], ['RE1', '01.12.2026', 'EIS, Eingang', '03.12.2026 13:51', 'Gültig, mit Warnungen (gelb)'],
  'Monitoring: Nummer, Datum, Werk, Zeit in deutscher Zeit, Ergebnis');
assert.ok(/2\.310,65/.test(z.Betrag), 'Betrag deutsch: ' + z.Betrag); n++;
gleich([d.akzent, d.csp, d.leer, d.fuss.length, /^Erstellt im Rechnungsmonitoring am /.test(d.fuss[0])], ['#F08300', true, 'Keine Befunde.', 1, true],
  'Monitoring: Farbe gelb, CSP, Text ohne Befunde, kein Link zum Originalbericht');
ohne(P.pbBerichtHtml(d), '<a ', 'Monitoring: keine Links im Bericht');
hat(z.Einordnung, 'BR-DE-17', 'Monitoring: Einordnung wie der Hinweis in der Tabelle');
gleich(['Gruen - KoSIT ok', 'Rot - Fehler', 'Ungeprueft'].map(k => M._monBerichtDaten(Object.assign({}, zeile, { konform: k }), { befunde: [] }, []).akzent),
  ['#047857', '#B42318', '#17509E'], 'Monitoring: Farbe grün, rot, sonst Azurblau');
hat(P.pbBerichtHtml(d), '<title>Prüfbericht RE1</title>', 'Monitoring: Titel mit Nummer');

// „Was ist zu tun“: Klartext für Lieferanten je Regel, Bestellnummer aus dem Inhalt (erfundene Werte)
{
  const tun = P.pbWasTun([
    { level: 'error', text: '[BR-DE-15] Das Element "Buyer reference" (BT-10) muss übermittelt werden.' },
    { level: 'warning', text: '[CII-SR-449] - Only one delivery to location identifier should be present' },
    { level: 'warning', text: '[CII-SR-013] - Name should not be present' },
    { level: 'formal', text: '[PEPPOL-EN16931-R010] Elektronische Adresse des Käufers fehlt' },
    { level: 'error', text: '[XX-99] unbekannte Regel' },
    { level: 'pdfa', text: 'Klausel 6.2.11.4.2: Schrift nicht eingebettet' },
  ], { bestellnummer: '4711' });
  gleich(tun.map(e => [e.titel, e.regeln]), [
    ['Käuferreferenz fehlt (BT-10)', ['BR-DE-15']],
    ['Angaben, die der Standard nicht vorsieht', ['CII-SR-449', 'CII-SR-013']],
    ['Elektronische Adresse (BT-34, BT-49)', ['PEPPOL-EN16931-R010']],
    ['PDF ist kein PDF/A-3', []],
    ['Weitere Befunde', []],
  ], 'Was ist zu tun: je Regel einmal, Unbekanntes am Ende');
  hat(tun[0].text, 'unsere Bestellnummer 4711', 'BR-DE-15 nennt die Bestellnummer');
  gleich(P.pbWasTun([{ level: 'formal', text: '[XX-1] nur Hinweis' }]), [], 'unbekannter Hinweis: nichts zu tun');
  gleich(P._pbBestellnummer([{ name: 'BuyerOrderReferencedDocument', tiefe: 2, wert: '' }, { name: 'IssuerAssignedID', tiefe: 3, wert: '4711' }]),
    '4711', 'Bestellnummer aus CII');
  gleich(P._pbBestellnummer([{ name: 'OrderReference', tiefe: 1, wert: '' }, { name: 'ID', tiefe: 2, wert: 'B-9' }]), 'B-9', 'Bestellnummer aus UBL');
  gleich(P._pbBestellnummer([{ name: 'SellerOrderReferencedDocument', tiefe: 2, wert: '' }, { name: 'IssuerAssignedID', tiefe: 3, wert: 'LA-1' }]),
    '', 'Auftragsnummer des Lieferanten zählt nicht');
  const mitTun = P.pbBerichtHtml({ zeilen: [], akzent: '#B42318', befunde: [{ level: 'error', text: '[BR-DE-15] fehlt' }],
    inhalt: [{ tiefe: 0, name: 'BuyerOrderReferencedDocument', wert: '', attr: [] }, { tiefe: 1, name: 'IssuerAssignedID', wert: '4711', attr: [] }] });
  hat(mitTun, '>Was ist zu tun</h2>', 'Bericht: Abschnitt Was ist zu tun');
  hat(mitTun, 'unsere Bestellnummer 4711', 'Bericht: Bestellnummer aus dem Inhalt');
  gleich(mitTun.indexOf('Was ist zu tun') < mitTun.indexOf('Inhalt der Rechnung'), true, 'Bericht: Was ist zu tun vor dem Inhalt');
  ohne(P.pbBerichtHtml({ zeilen: [], akzent: '#047857', befunde: [], leer: 'Keine Befunde.' }), 'Was ist zu tun', 'ohne Befunde kein Abschnitt');
}

// Mustang-Bericht: BR-DE-15 als Fehler gemeldet, im Bericht wie bei KoSIT ein Hinweis (14.12.2026)
{
  const rb = P.pbRohbericht('<validation datetime="2026-12-04 08:48:31"><xml><info><profile>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</profile></info>'
    + '<messages><error type="27">[BR-DE-15] Das Element "Buyer reference" (BT-10) muss übermittelt werden. [ID BR-DE-15] from /xslt/x.xslt)</error>'
    + '<error>[BR-CO-25] Fälligkeit [ID X] from /xslt/x.xslt)</error></messages></xml></validation>');
  gleich(rb.befunde.map(b => b.level), ['error', 'formal'], 'Mustang: BR-DE-15 Hinweis, anderer Fehler bleibt Fehler');
}

console.log(`pruefbericht-layout: ${n} Prüfungen grün`);
