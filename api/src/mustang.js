'use strict';
/**
 * Mustangproject-Validierung (Client zum Mustang-Dienst, siehe mustang-service/)
 * =============================================================================
 * Validiert ZUGFeRD/Factur-X gegen das TATSAECHLICHE Profil (BASIC/EN16931/
 * EXTENDED) + PDF/A. KoSIT (XRechnung-Konfig) kann EXTENDED nicht korrekt pruefen
 * und meldet zulaessige Zusatzangaben als Fehler — dafuer gibt es diesen Dienst.
 *
 * Ergebnisform ist bewusst IDENTISCH zu kosit.js (validateXml), damit intake/
 * validate/Monitoring/Flow ohne Sonderfall funktionieren:
 *   { konform, konformLabel, accepted, errorCount, warningCount, meldungen[],
 *     meldungenText, hinweis, werkzeug, bericht? }
 */
const { hinweisWarnungen } = require('./hinweis');
const { dienstFetch } = require('./dienst');
const MUSTANG_URL = process.env.MUSTANG_URL || 'http://localhost:8090/';

// Standardtext fuer die automatische Zurueckweisung von MINIMUM/BASIC-WL (Punkt 3).
const TEXT_ZURUECKWEISUNG_MINIMAL =
  'Ihre Rechnung wurde im ZUGFeRD/Factur-X-Profil MINIMUM bzw. BASIC-WL übermittelt. '
  + 'Diese Profile gelten nach § 14 UStG nicht als elektronische Rechnung (keine vollständigen '
  + 'Positionsdaten). Bitte übermitteln Sie eine E-Rechnung im Profil EN16931 (COMFORT) oder '
  + 'höher bzw. als XRechnung.';

/**
 * @param {Buffer} buf  ZUGFeRD/Factur-X-PDF oder CII-XML (roh).
 * @param {{ withReport?: boolean, minimalprofil?: boolean }} [opts]
 *        minimalprofil=true: Quelle ist Factur-X MINIMUM/BASIC-WL -> keine
 *        vollstaendige E-Rechnung; Urteil wird nicht auf "gruen" gelassen.
 */
async function validateMustang(buf, opts = {}) {
  const resp = await dienstFetch('mustang', MUSTANG_URL, { 'Content-Type': 'application/octet-stream' }, buf);
  const report = await resp.text();
  if (resp.status !== 200 && resp.status !== 406) {
    throw new Error(`Mustang-Dienst HTTP ${resp.status}: ${report.slice(0, 200)}`);
  }
  const result = parseMustangReport(report, opts);
  if (opts.withReport) result.bericht = report;
  return result;
}

/**
 * Mustang-Report auswerten (defensiv gegen Format-Varianten der Mustang-Versionen).
 * Fehler = <error>-Elemente bzw. status="invalid"; Warnungen = <notice>/<warning>.
 */
function parseMustangReport(report, opts = {}) {
  const s = String(report || '');
  const decode = t => t
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
  // Mustang-Meldungstext endet mit "… [ID FX-SCH-…] from /xslt/….xslt)" -> abschneiden.
  const clean = t => decode(t)
    .replace(/\s*\[ID\b[\s\S]*$/i, '')
    .replace(/\s*from\s+\/xslt\/[\s\S]*$/i, '')
    .trim();

  // Kein verwertbarer Report -> als Fehler behandeln (Aufrufer setzt validierungsFehler).
  if (!/<validation|<summary|status\s*=|<error|<messages|valid/i.test(s)) {
    throw new Error('Mustang: kein verwertbarer Report (' + s.slice(0, 120) + ')');
  }

  // Verdikt NUR aus dem <xml>-Teil ableiten. Der <pdf>-Teil (PDF/A-3-Huelle) ist
  // umsatzsteuerlich KEIN Ablehnungsgrund (UStAE 14.1 Abs. 2: fehlendes PDF/A-3 ->
  // "sonstige Rechnung", Berichtigung anfordern) und wird separat als pdfaMangel
  // gemeldet, statt in die Konformitaet zu zaehlen.
  const xmlSec = (s.match(/<xml\b[\s\S]*?<\/xml>/i) || [s])[0];
  const pdfSec = (s.match(/<pdf\b[\s\S]*?<\/pdf>/i) || [''])[0];
  const pdfaMangel = /not a pdf\/a|iscompliant=false|status\s*=\s*"?invalid/i.test(pdfSec);

  const errTexts = [];
  const warnTexts = [];
  const formalTexts = [];
  let m;
  // <error …>Text</error> — nur der Meldungstext; das criterion-XPath-Attribut ignorieren.
  // Wie im KoSIT-Pfad (Punkt 5): Käuferreferenz/Leitweg (BR-DE-15), elektronische Adresse (R010/R020)
  // und Geschäftsprozess (R001) sind umsatzsteuerlich kein Prüfgrund und machen die Rechnung nicht rot
  // (Denis, 14.12.2026). Sie stehen als formaler Hinweis da.
  const NICHT_UST = /PEPPOL-EN16931-R0(01|10|20)\b|\bBR-DE-15\b/i;
  const formalErr = [];
  const errRe = /<error\b[^>]*>([\s\S]*?)<\/error>/gi;
  while ((m = errRe.exec(xmlSec))) {
    const t = clean(m[1]);
    if (!t) continue;
    if (NICHT_UST.test(decode(m[1]))) formalErr.push(t); else errTexts.push(t);
  }
  // Profil laut Bericht. Mustang prüft deutsche Rechnungen auch gegen die Regeln der XRechnung.
  // Im Profil EN 16931 (ZUGFeRD/Factur-X für Kunden im Ausland) sind BR-DE-21 (Kennung nicht die
  // der XRechnung) und PEPPOL-EN16931-R001 (Geschäftsprozess) deshalb kein Mangel der Rechnung und
  // zählen nicht als Warnung (Denis, 07.12.2026). Ohne Profilangabe bleibt es bei der Warnung.
  const profil = decode((xmlSec.match(/<profile\b[^>]*>([\s\S]*?)<\/profile>/i) || ['', ''])[1]);
  const ohneXRechnung = !!profil && !/xrechnung/i.test(profil);
  const FORMAL = /\bBR-DE-21\b|PEPPOL-EN16931-R001\b/i;
  const warnRe = /<(?:notice|warning)\b[^>]*>([\s\S]*?)<\/(?:notice|warning)>/gi;
  while ((m = warnRe.exec(xmlSec))) {
    const t = clean(m[1]);
    if (!t) continue;
    if (ohneXRechnung && FORMAL.test(decode(m[1]))) formalTexts.push(t); else warnTexts.push(t);
  }

  const errorCount = errTexts.length;      // echte Anzahl (Mustang listet je Position)
  const warningCount = warnTexts.length;
  // „invalid“ ohne greifbaren Fehler bleibt rot, sind alle Fehler formal, ist es kein Ablehnungsgrund
  const invalid = errorCount > 0 || (/status\s*=\s*"?invalid/i.test(xmlSec) && !formalErr.length);
  formalTexts.unshift(...formalErr);

  // Fuer Anzeige/Text identische Meldungen zusammenfassen (sonst 7x dieselbe Zeile).
  const uniq = arr => Array.from(new Set(arr));
  const meldungen = uniq(errTexts).map(t => ({ level: 'error', text: t.slice(0, 300) }))
    .concat(uniq(warnTexts).map(t => ({ level: 'warning', text: t.slice(0, 300) })))
    .slice(0, 50);

  let konform = invalid ? 'rot' : (warningCount ? 'gelb' : 'gruen');
  let hinweis = '';
  let zurueckweisung = null;
  if (invalid) {
    const first = uniq(errTexts)[0] || 'Dokument entspricht nicht dem deklarierten Profil.';
    hinweis = 'Profil-/Formatfehler (ZUGFeRD/Factur-X): ' + first.slice(0, 240);
  } else if (warningCount) {
    hinweis = hinweisWarnungen(warnTexts);
  }
  if (!invalid && formalErr.length) {
    hinweis = [hinweis, 'Nur formale XRechnung-Regeln verletzt (Leitweg, elektronische Adresse). '
      + 'Umsatzsteuerlich kein Prüfgrund, bei öffentlichen Auftraggebern gesondert nach ERechV prüfen.']
      .filter(Boolean).join(' ');
  }

  // MINIMUM/BASIC-WL sind KEINE E-Rechnung (UStAE 14.1 Abs. 14) -> HARTER STOPP:
  // automatische Zurueckweisung mit Standardtext, kein Ermessen im Pruefschritt.
  if (opts.minimalprofil) {
    konform = 'rot';
    hinweis = 'Profil Factur-X/ZUGFeRD MINIMUM bzw. BASIC-WL: keine E-Rechnung nach '
      + '§ 14 UStG (UStAE 14.1 Abs. 14). Automatisch zurückgewiesen.';
    zurueckweisung = { grund: 'MINIMUM/BASIC-WL', text: TEXT_ZURUECKWEISUNG_MINIMAL };
  }

  // konformLabel-Strings MUESSEN zur SharePoint-Choice-Spalte "Konformitaet" passen
  // (dieselben Werte wie beim KoSIT-Pfad); das Werkzeug steht separat in `werkzeug`.
  const label = { gruen: 'Gruen - KoSIT ok', gelb: 'Gelb - Warnungen', rot: 'Rot - Fehler' }[konform];
  return {
    konform,
    konformLabel: label,
    accepted: konform !== 'rot',
    errorCount,
    warningCount,
    meldungen,
    meldungenText: meldungen.map(x => (x.level === 'error' ? 'Fehler' : 'Warnung') + ': ' + x.text).join(' | '),
    // Leitweg, elektronische Adresse, Geschäftsprozess, im Profil EN 16931 auch BR-DE-21: kein Mangel, nur zur Info
    formaleHinweise: uniq(formalTexts).slice(0, 20),
    hinweis,
    pdfaMangel,               // PDF/A-3-Huelle fehlerhaft (separat; kein Konformitaets-K.o.)
    zurueckweisung,           // {grund,text} bei hartem Stopp (MINIMUM/BASIC-WL), sonst null
    werkzeug: 'Mustang (ZUGFeRD-Profil)',
  };
}

module.exports = { validateMustang, parseMustangReport, MUSTANG_URL };
