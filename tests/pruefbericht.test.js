// node tests/pruefbericht.test.js
// Auswertung der Prüfberichte (KoSIT-Daemon und Mustang) und Hinweistexte
const assert = require('assert');
const { parseReport } = require('../api/src/kosit.js');
const { parseMustangReport } = require('../api/src/mustang.js');
const { hinweisWarnungen } = require('../api/src/hinweis.js');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const wahr = (b, m) => { assert.ok(b, m); n++; };
const msg = (lvl, code, text) => `<rep:message id="x" level="${lvl}" xpathLocation="/Invoice" code="${code}">${text}</rep:message>`;

// 1) KoSIT: abgelehnt mit 2 Warnungen und 3 Fehlern
let r = parseReport('<rep:report>' + msg('warning', 'UBL-CR-157', '[UBL-CR-157]-A UBL invoice should not include Department')
  + msg('warning', 'UBL-CR-220', '[UBL-CR-220]-A UBL invoice should not include Department')
  + [1, 2, 3].map(() => msg('error', 'PEPPOL-EN16931-R008', 'Document MUST not contain empty elements.')).join('')
  + '<rep:reject/></rep:report>', true);
gleich(r.konform, 'rot', 'abgelehnt');
gleich(r.errorCount, 3, 'nur echte Fehler');
gleich(r.warningCount, 2, 'Warnungen bleiben Warnungen');
wahr(/leere XML-Elemente/.test(r.hinweis), 'Hinweis zu R008: ' + r.hinweis);

// 2) KoSIT: angenommen mit Warnung -> gelb mit Hinweis, information zählt nicht
r = parseReport('<rep:report>' + msg('warning', 'BR-DE-21', 'Spezifikationskennung &amp; Profil')
  + msg('information', 'INFO-1', 'nur Info') + '<rep:accept/></rep:report>');
gleich(r.konform, 'gelb', 'gelb statt grün');
gleich(r.warningCount, 1, 'information nicht gezählt');
gleich(r.hinweis, 'Nur Warnungen, die Rechnung ist gültig: [BR-DE-21] Spezifikationskennung & Profil', 'Hinweis gelb');

// 3) KoSIT: unbekannter Fehler -> erster Fehler als Text, Warnung steuert die Regel nicht
r = parseReport('<rep:report>' + msg('warning', 'BR-CO-10', 'Summen-Warnung') + msg('error', 'BR-DE-99', 'Etwas Neues fehlt')
  + '<rep:reject/></rep:report>', true);
gleich(r.hinweis, 'Fehler laut Prüfbericht: [BR-DE-99] Etwas Neues fehlt', 'unbekannte Regel');

// 4) KoSIT: nur formale Leitweg-Regel -> grün mit Hinweis
r = parseReport('<rep:report>' + msg('error', 'BR-DE-15', 'Leitweg fehlt') + '<rep:reject/></rep:report>', true);
gleich(r.konform, 'gruen', 'formal ist kein Prüfgrund');
wahr(/formale XRechnung-Regeln/.test(r.hinweis), 'Hinweis formal');

// 5) KoSIT: alter SVRL-Weg funktioniert weiter
r = parseReport('<svrl:failed-assert flag="warning"><svrl:text>[BR-DE-21] SVRL-Warnung</svrl:text></svrl:failed-assert>');
gleich(r.konform, 'gelb', 'SVRL-Warnung');

// 5a) KoSIT: kein Prüfszenario. Der Bericht zeigt den Rechnungsinhalt, eine Position wie
//     „Walze GGG-70“ ist kein Befund. Fehler stehen nur in der Tabelle tbl-errors.
const inhalt = '<table class="document"><tr class="row"><td class="pos">0014</td><td><div class="val">Walze GGG-70, bearbeitet</div></td></tr></table>';
r = parseReport('<rep:report><rep:noScenarioMatched/><rep:assessment><rep:reject><rep:explanation>' + inhalt
  + '</rep:explanation></rep:reject></rep:assessment></rep:report>');
gleich(r.meldungen.length, 1, 'nur der Szenario-Befund');
wahr(/keinem zulässigen E-Rechnungs-Dokumenttyp/.test(r.meldungen[0].text) && !/GGG/.test(r.hinweis), 'kein Rechnungsinhalt als Fehler: ' + r.hinweis);
r = parseReport('<rep:report><rep:reject/>' + inhalt + '<table class="tbl-errors"><tr><td>BR-CO-15</td><td>Summe falsch</td></tr></table></rep:report>');
gleich(r.meldungen.map(x => x.text), ['BR-CO-15 Summe falsch'], 'Fehlertabelle ja, Inhaltstabelle nein');

// 6) Mustang: nur Warnungen -> gelb mit Hinweis
const must = w => `<validation><xml><summary status="valid"/><messages>${w}</messages></xml></validation>`;
r = parseMustangReport(must('<notice type="1">[BR-DE-21] Kennung</notice><notice>[BR-DE-21] Kennung</notice><warning>Zweite</warning>'), {});
gleich(r.konform, 'gelb', 'Mustang gelb');
gleich(r.hinweis, 'Nur Warnungen, die Rechnung ist gültig: [BR-DE-21] Kennung (und 1 weitere)', 'Mustang Hinweis');
r = parseMustangReport(must(''), {});
gleich([r.konform, r.hinweis], ['gruen', ''], 'Mustang grün ohne Hinweis');

// 6b) Mustang im Profil EN 16931 (ZUGFeRD ins Ausland): BR-DE-21 und Geschäftsprozess sind kein Mangel (07.12.2026)
const mustP = (profil, w) => `<validation><xml><info><profile>${profil}</profile></info><summary status="valid"/><messages>${w}</messages></xml></validation>`;
const BP = '<notice type="27">Business process MUST be provided. [ID PEPPOL-EN16931-R001] from /xslt/XR_30/XRechnung-CII-validation.xslt)</notice>';
const DE21 = '<notice type="27">[BR-DE-21] Das Element "Specification identifier" (BT-24) soll ... [ID BR-DE-21] from /xslt/XR_30/XRechnung-CII-validation.xslt)</notice>';
r = parseMustangReport(mustP('urn:cen.eu:en16931:2017', BP + DE21), {});
gleich([r.konform, r.warningCount, r.meldungen, r.hinweis, r.formaleHinweise.length], ['gruen', 0, [], '', 2], 'EN 16931: nur BR-DE-21 und Geschäftsprozess -> grün, als formale Hinweise');
r = parseMustangReport(mustP('urn:cen.eu:en16931:2017', DE21 + '<notice>[BR-DE-17] Rechnungsart 386 [ID BR-DE-17] from /xslt/x.xslt)</notice>'), {});
gleich([r.konform, r.meldungen.map(x => x.text)], ['gelb', ['[BR-DE-17] Rechnungsart 386']], 'EN 16931: andere Warnung bleibt gelb');
r = parseMustangReport(mustP('urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0', DE21), {});
gleich(r.konform, 'gelb', 'Profil XRechnung: BR-DE-21 bleibt Warnung');
r = parseMustangReport(mustP('urn:cen.eu:en16931:2017', '<error>[BR-CO-25] Fälligkeit [ID X] from /xslt/x.xslt)</error>' + DE21), {});
gleich([r.konform, r.formaleHinweise.length], ['rot', 1], 'EN 16931: Fehler bleibt rot');
// Wie im KoSIT-Pfad: Käuferreferenz (BR-DE-15), elektronische Adresse, Geschäftsprozess sind kein USt-Prüfgrund (14.12.2026)
const xr = (w, status = 'invalid') => `<validation><xml><info><profile>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</profile></info><summary status="${status}"/><messages>${w}</messages></xml></validation>`;
const DE15 = '<error type="27">[BR-DE-15] Das Element "Buyer reference" (BT-10) muss übermittelt werden. [ID BR-DE-15] from /xslt/XR_30/XRechnung-CII-validation.xslt)</error>';
r = parseMustangReport(xr(DE15), {});
gleich([r.konform, r.errorCount, r.meldungen, r.formaleHinweise.length, /Nur formale XRechnung-Regeln/.test(r.hinweis)], ['gruen', 0, [], 1, true],
  'XRechnung: nur BR-DE-15 -> grün, formaler Hinweis');
r = parseMustangReport(xr(DE15 + '<error>[PEPPOL-EN16931-R010] Buyer electronic address [ID PEPPOL-EN16931-R010] from /xslt/x.xslt)</error>'
  + '<notice>[BR-DE-17] Rechnungsart [ID BR-DE-17] from /xslt/x.xslt)</notice>'), {});
gleich([r.konform, r.formaleHinweise.length, r.meldungen.map(x => x.level)], ['gelb', 2, ['warning']], 'XRechnung: formale Fehler und eine Warnung -> gelb');
r = parseMustangReport(xr(DE15 + '<error>[BR-CO-25] Fälligkeit [ID X] from /xslt/x.xslt)</error>'), {});
gleich([r.konform, r.errorCount, r.meldungen.map(x => x.text)], ['rot', 1, ['[BR-CO-25] Fälligkeit']], 'XRechnung: echter Fehler bleibt rot, BR-DE-15 nicht in den Meldungen');
r = parseMustangReport(xr(''), {});
gleich(r.konform, 'rot', 'invalid ohne greifbaren Fehler bleibt rot');

// 7) Hinweistext
gleich(hinweisWarnungen([]), 'Nur Warnungen, die Rechnung ist gültig.', 'ohne Text');
wahr(hinweisWarnungen(['x'.repeat(300)]).length < 220, 'lange Warnung gekürzt');

console.log(`pruefbericht: ${n} Prüfungen grün`);
