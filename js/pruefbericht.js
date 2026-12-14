/**
 * Prüfbericht im DIHAG-Layout
 * ===========================
 * Ein Layout für zwei Stellen: den Anhang der Mail an Lieferanten (api/src/kreditormail.js,
 * über api/vendor) und die Ansicht „Bericht“ im Monitoring (js/monitoring.js). Bis 12/2026
 * öffnete das Monitoring die rohe XML des Prüfwerkzeugs. Diese Datei (_KoSIT-Bericht.xml,
 * von KoSIT oder Mustang) bleibt unverändert im Archiv, der Bericht hier wird nur angezeigt.
 *
 * Reine Funktionen ohne DOM-Zugriff: pbInhalt bekommt ein schon gelesenes XML-Element
 * (Browser: DOMParser, Prüfdienst: @xmldom/xmldom).
 */

// DIHAG-Farben, Schrift ohne Webfont (Outlook)
const PB_F = { navy: '#1A2644', azur: '#17509E', text: '#424241', licht: '#99B7CD', box: '#F3F6FA', rand: '#E3E8EF', grund: '#F4F6F9', grau: '#6B7280' };
const PB_SCHRIFT = "'Segoe UI', Arial, Helvetica, sans-serif";
const PB_MAX_INHALT = 3000;     // Elemente im Rechnungsinhalt, darüber wird gekürzt

// Art eines Befunds: Bezeichnung und Farbe. Unbekannte Arten gelten als Warnung.
const PB_ARTEN = {
  error:   ['Fehler', '#B42318'],
  warning: ['Warnung', '#B45309'],
  formal:  ['Hinweis', PB_F.grau],
  pdfa:    ['PDF/A', '#B45309'],
};

/**
 * „Was ist zu tun“ für Lieferanten: je Prüfregel ein kurzer Klartext, was im Rechnungsprogramm zu
 * ändern ist. Ausgewählt nach den häufigsten Befunden im Eingang (Stand 12/2026, BR-DE-15 vorn).
 * text bekommt den Kontext ({ bestellnummer }) aus dem Rechnungsinhalt.
 */
const PB_TUN = [
  { re: /^BR-DE-15$/, titel: 'Käuferreferenz fehlt (BT-10)', text: k => 'Ihre Rechnung ist als XRechnung gekennzeichnet, '
    + 'dort ist die Käuferreferenz Pflicht (im XML „BuyerReference“). Wir sind keine Behörde und haben keine Leitweg-ID. '
    + `Tragen Sie bitte ${k.bestellnummer ? 'unsere Bestellnummer ' + k.bestellnummer : 'unsere Bestellnummer'} oder eine mit uns `
    + 'vereinbarte Referenz ein. In vielen Rechnungsprogrammen heißt das Feld „Leitweg-ID“ oder „Käuferreferenz“ und steht '
    + 'beim Kunden. Senden Sie ZUGFeRD im Profil EN 16931 (Comfort), ist das Feld nicht Pflicht.' },
  { re: /^BR-DE-21$/, titel: 'Kennung des Standards (BT-24)', text: () => 'Die Rechnung trägt die Kennung eines anderen '
    + 'Standards, zum Beispiel ZUGFeRD im Profil EN 16931. Das nehmen wir an, Sie müssen nichts ändern. Für eine XRechnung '
    + 'lautet die Kennung urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0.' },
  { re: /^BR-DE-5$/, titel: 'Ansprechpartner fehlt (BT-41)', text: () => 'Bitte hinterlegen Sie in Ihrem Rechnungsprogramm '
    + 'beim Absender einen Ansprechpartner oder eine Abteilung. Er wird dann in jeder E-Rechnung mitgeschickt.' },
  { re: /^BR-DE-(6|27)$/, titel: 'Telefonnummer des Ansprechpartners (BT-42)', text: () => 'Bitte hinterlegen Sie in Ihrem '
    + 'Rechnungsprogramm beim Absender eine Telefonnummer des Ansprechpartners mit mindestens drei Ziffern.' },
  { re: /^BR-DE-(7|28)$/, titel: 'E-Mail des Ansprechpartners (BT-43)', text: () => 'Bitte hinterlegen Sie beim Absender '
    + 'eine gültige E-Mail-Adresse des Ansprechpartners, mit genau einem @ und ohne Leerzeichen.' },
  { re: /^BR-DE-1$/, titel: 'Zahlungsangaben fehlen (BG-16)', text: () => 'Bitte schicken Sie die Zahlungsart (BT-81) und bei '
    + 'Überweisung Ihre IBAN (BT-84) in der E-Rechnung mit. Steht die Bankverbindung nur im PDF, fehlt sie in den Daten, '
    + 'aus denen wir buchen.' },
  { re: /^BR-DE-19$/, titel: 'IBAN ungültig (BT-84)', text: () => 'Die IBAN in der E-Rechnung ist ungültig. Bitte prüfen Sie '
    + 'die Bankverbindung in Ihren Stammdaten.' },
  { re: /^BR-DE-17$/, titel: 'Rechnungsart (BT-3)', text: () => 'Der Code der Rechnungsart ist in XRechnung nicht vorgesehen. '
    + 'Üblich sind 380 (Rechnung), 381 (Gutschrift), 384 (Rechnungskorrektur) und 326 (Teilrechnung).' },
  { re: /^BR-CO-26$/, titel: 'Kennung des Verkäufers fehlt', text: () => 'Bitte schicken Sie Ihre USt-IdNr. (BT-31) mit, '
    + 'ersatzweise die Handelsregisternummer (BT-30).' },
  { re: /^BR-CO-09$/, titel: 'USt-IdNr. ohne Ländercode', text: () => 'Bitte geben Sie die USt-IdNr. mit Ländercode an, '
    + 'zum Beispiel DE123456789.' },
  { re: /^BR-CO-25$/, titel: 'Fälligkeit fehlt', text: () => 'Bitte schicken Sie ein Fälligkeitsdatum (BT-9) oder die '
    + 'Zahlungsbedingungen (BT-20) mit.' },
  { re: /^(BR-CO-1[0-7]|BR-S-0[89])$/, titel: 'Summen passen nicht zusammen', text: () => 'Die Beträge in der E-Rechnung '
    + 'ergeben die genannten Summen nicht, oft wegen Rundung im Rechnungsprogramm. Bitte geben Sie die Meldung an Ihren '
    + 'Softwareanbieter und erzeugen Sie die Rechnung neu.' },
  { re: /^BR-02$/, titel: 'Rechnungsnummer fehlt (BT-1)', text: () => 'Bitte schicken Sie die Rechnungsnummer in der '
    + 'E-Rechnung mit, nicht nur im PDF.' },
  { re: /^BR-27$/, titel: 'Negativer Einzelpreis (BT-146)', text: () => 'Der Preis je Einheit darf nicht negativ sein. '
    + 'Gutschriften und Rabatte bitte als negative Menge oder als Abschlag angeben.' },
  { re: /^BR-CL-23$/, titel: 'Mengeneinheit (BT-130)', text: () => 'Die Einheit ist kein gültiger Code nach UN/ECE Rec. 20. '
    + 'Gültig sind zum Beispiel H87 (Stück), C62 (Einheit), KGM (Kilogramm), MTR (Meter), HUR (Stunde) und LS (Pauschale).' },
  { re: /^BR-AE-\d+$/, titel: 'Reverse Charge', text: () => 'Bei Steuerschuldnerschaft des Leistungsempfängers müssen Ihre '
    + 'USt-IdNr. und unsere USt-IdNr. in der E-Rechnung stehen, dazu der Befreiungsgrund.' },
  { re: /^PEPPOL-EN16931-R0(10|20)$/, titel: 'Elektronische Adresse (BT-34, BT-49)', text: () => 'In der E-Rechnung fehlt '
    + 'die E-Mail-Adresse des Verkäufers oder des Käufers. Das ist kein Mangel der Rechnung, bitte künftig mitschicken.' },
  { re: /^PEPPOL-EN16931-R001$/, titel: 'Kennung des Geschäftsprozesses (BT-23)', text: () => 'Kein Mangel der Rechnung. '
    + 'Für XRechnung lautet die Kennung urn:fdc:peppol.eu:2017:poacc:billing:01:1.0.' },
  { re: /^(CII|UBL)-SR-\d+$/, titel: 'Angaben, die der Standard nicht vorsieht', text: () => 'Das XML enthält Elemente, die '
    + 'im Profil EN 16931 nicht vorgesehen sind. Das ist eine Warnung, die Rechnung bleibt gültig. Bitte geben Sie die '
    + 'Meldung an Ihren Softwareanbieter.' },
];
const PB_TUN_PDFA = { titel: 'PDF ist kein PDF/A-3', text: () => 'ZUGFeRD verlangt ein PDF/A-3 mit eingebetteter XML. Bitte '
  + 'prüfen Sie die Exporteinstellung im Rechnungsprogramm, oder senden Sie eine reine XRechnung (XML-Datei).' };
const PB_TUN_SONST = { titel: 'Weitere Befunde', text: () => 'Die Meldung oben nennt das betroffene Feld (BT-Nummer). Bitte '
  + 'geben Sie sie an Ihren Softwareanbieter oder an die Stelle, die Ihre E-Rechnungen erzeugt.' };

/** Bestellnummer (BT-13) aus dem Rechnungsinhalt: CII BuyerOrderReferencedDocument, UBL OrderReference. */
function _pbBestellnummer(inhalt) {
  const z = inhalt || [];
  for (let i = 0; i < z.length; i++) {
    if (z[i].name !== 'BuyerOrderReferencedDocument' && z[i].name !== 'OrderReference') continue;
    for (let j = i + 1; j < z.length && z[j].tiefe > z[i].tiefe; j++) {
      if ((z[j].name === 'IssuerAssignedID' || z[j].name === 'ID') && z[j].wert) return z[j].wert;
    }
  }
  return '';
}

/**
 * „Was ist zu tun“ zu den Befunden: je Regel ein Eintrag, PDF/A einmal, Unbekanntes einmal am Ende.
 * @returns {Array<{ titel: string, regeln: string[], text: string }>}
 */
function pbWasTun(befunde, kontext = {}) {
  const liste = [], sonst = [];
  const eintrag = (vorlage, regel) => {
    let e = liste.find(x => x.vorlage === vorlage);
    if (!e) { e = { vorlage, titel: vorlage.titel, regeln: [], text: vorlage.text(kontext) }; liste.push(e); }
    if (regel && !e.regeln.includes(regel)) e.regeln.push(regel);
  };
  for (const b of befunde || []) {
    if (b.level === 'pdfa') { eintrag(PB_TUN_PDFA, ''); continue; }
    const regel = (String(b.text || '').match(/\[([A-Z]+(?:-[A-Z0-9]+)+)\]/) || ['', ''])[1];
    const vorlage = regel && PB_TUN.find(x => x.re.test(regel));
    if (vorlage) eintrag(vorlage, regel);
    else if (b.level === 'error' || b.level === 'warning') sonst.push(regel);
  }
  if (sonst.length) eintrag(PB_TUN_SONST, '');
  return liste.map(({ titel, regeln, text }) => ({ titel, regeln, text }));
}

function pbEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Rechnungsinhalt wie im KoSIT-Bericht: jedes Element mit Tiefe, Name, Wert und
 * Attributen (ohne Namensräume). Höchstens max Elemente.
 */
function pbInhalt(wurzel, max = PB_MAX_INHALT) {
  const zeilen = [];
  const lauf = (el, tiefe) => {
    if (zeilen.length >= max) return;
    const kinder = Array.from(el.childNodes || []).filter(k => k.nodeType === 1);
    const attr = Array.from(el.attributes || []).filter(a => !/^xmlns(:|$)/.test(a.name)).map(a => [a.localName || a.name, a.value]);
    zeilen.push({ tiefe, name: el.localName || el.nodeName, wert: kinder.length ? '' : String(el.textContent || '').trim(), attr });
    for (const k of kinder) lauf(k, tiefe + 1);
  };
  if (wurzel) lauf(wurzel, 0);
  return zeilen;
}

function _pbWasTunHtml(liste) {
  if (!liste.length) return '';
  const F = PB_F;
  return `<h2 style="font-size:16px;color:${F.navy};margin:26px 0 8px;">Was ist zu tun</h2>`
    + `<ol style="margin:0;padding-left:22px;">`
    + liste.map(e => `<li style="margin:0 0 10px;"><strong style="color:${F.navy};">${pbEsc(e.titel)}</strong>`
      + (e.regeln.length ? ` <span style="font-size:12px;color:${F.grau};">(${pbEsc(e.regeln.join(', '))})</span>` : '')
      + `<br>${pbEsc(e.text)}</li>`).join('')
    + '</ol>';
}

function _pbInhaltHtml(zeilen, max) {
  if (!zeilen || !zeilen.length) return '';
  const F = PB_F;
  const td = 'padding:2px 8px;border-bottom:1px solid ' + F.rand + ';vertical-align:top;';
  return `<h2 style="font-size:16px;color:${F.navy};margin:26px 0 8px;">Inhalt der Rechnung</h2>`
    + `<table style="border-collapse:collapse;width:100%;font-size:13px;">`
    + zeilen.map((z, i) => `<tr><td style="${td}width:44px;color:${F.grau};">${String(i + 1).padStart(4, '0')}</td>`
      + `<td style="${td}padding-left:${8 + z.tiefe * 16}px;">`
      + `<span style="color:${F.grau};">${pbEsc(z.name)}</span>`
      + (z.wert ? ` <strong style="color:${F.navy};">${pbEsc(z.wert)}</strong>` : '')
      + z.attr.map(([k, w]) => ` <span style="font-size:12px;color:${F.grau};">${pbEsc(k)}: ${pbEsc(w)}</span>`).join('')
      + '</td></tr>').join('')
    + (zeilen.length >= max ? `<tr><td></td><td style="${td}color:${F.grau};">(gekürzt nach ${max} Elementen)</td></tr>` : '')
    + '</table>';
}

/**
 * Der Bericht als HTML-Seite.
 * @param {object}   o
 * @param {string}   [o.nummer]   Rechnungsnummer für die Überschrift
 * @param {Array}    o.zeilen     [Bezeichnung, Wert], leere Werte fallen weg
 * @param {string}   o.akzent     Farbe des Balkens unter der Überschrift
 * @param {Array}    o.befunde    [{ level: 'error'|'warning'|'formal'|'pdfa', text }]
 * @param {Array}    [o.inhalt]   Zeilen aus pbInhalt
 * @param {number}   [o.max]      Grenze, mit der pbInhalt gelesen hat
 * @param {string}   [o.titel]    Titel der Seite (Standard „Prüfbericht“)
 * @param {boolean}  [o.csp]      Content-Security-Policy ohne Skripte (Anzeige im Browser)
 * @param {string}   [o.leer]     Text, wenn es keine Befunde gibt
 * @param {Array}    [o.fuss]     Zeilen unter dem Bericht: Text oder { text, url }
 */
function pbBerichtHtml(o) {
  const F = PB_F;
  const zeilen = (o.zeilen || []).filter(([, w]) => w);
  const befunde = o.befunde || [];
  const td = 'padding:6px 10px;border-bottom:1px solid ' + F.rand + ';vertical-align:top;';
  const csp = o.csp ? '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' : '';
  const fuss = (o.fuss || []).map(f => (f && f.url
    ? `<a href="${pbEsc(f.url)}" target="_blank" rel="noopener noreferrer" style="color:${F.azur};">${pbEsc(f.text)}</a>`
    : pbEsc(f))).filter(Boolean);
  return '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8">' + csp + `<title>${pbEsc(o.titel || 'Prüfbericht')}</title></head>`
    + `<body style="margin:0;padding:24px;font:14px/1.5 ${PB_SCHRIFT};color:${F.text};background:#fff;">`
    + `<div style="max-width:820px;margin:0 auto;">`
    + `<div style="border-bottom:4px solid ${o.akzent};padding-bottom:10px;margin-bottom:18px;">`
    + `<div style="font-size:12px;letter-spacing:.5px;text-transform:uppercase;color:${F.azur};">Prüfbericht</div>`
    + `<h1 style="margin:2px 0 0;font-size:22px;color:${F.navy};">E-Rechnung${o.nummer ? ' ' + pbEsc(o.nummer) : ''}</h1></div>`
    + `<table style="border-collapse:collapse;width:100%;margin-bottom:22px;">`
    + zeilen.map(([k, w]) => `<tr><td style="${td}width:190px;color:${F.grau};">${pbEsc(k)}</td><td style="${td}">${pbEsc(w)}</td></tr>`).join('')
    + '</table>'
    + `<h2 style="font-size:16px;color:${F.navy};margin:0 0 8px;">Befunde (${befunde.length})</h2>`
    + `<table style="border-collapse:collapse;width:100%;">`
    + `<tr><th style="${td}text-align:left;width:90px;background:${F.box};">Art</th><th style="${td}text-align:left;background:${F.box};">Meldung</th></tr>`
    + befunde.map(b => {
      const [art, farbe] = PB_ARTEN[b.level] || PB_ARTEN.warning;
      return `<tr><td style="${td}font-weight:600;color:${farbe};">${art}</td><td style="${td}">${pbEsc(b.text)}</td></tr>`;
    }).join('')
    + (!befunde.length && o.leer ? `<tr><td style="${td}"></td><td style="${td}color:${F.grau};">${pbEsc(o.leer)}</td></tr>` : '')
    + '</table>' + _pbWasTunHtml(pbWasTun(befunde, { bestellnummer: _pbBestellnummer(o.inhalt) }))
    + _pbInhaltHtml(o.inhalt, o.max || PB_MAX_INHALT)
    + (fuss.length ? `<p style="margin:26px 0 0;font-size:12px;color:${F.grau};">${fuss.join('<br>')}</p>` : '')
    + '</div></body></html>';
}

/**
 * Gespeicherten Bericht des Prüfwerkzeugs lesen (_KoSIT-Bericht.xml).
 *   KoSIT:   <rep:report>, Befunde aus <rep:message level="error|warning">, Zeit aus <rep:timestamp>
 *   Mustang: <validation datetime="…">, Befunde aus <xml><messages> (error, notice/warning)
 *            und Verstöße gegen PDF/A aus dem <pdf>-Teil (veraPDF)
 * Wie im Prüfdienst (api/src/kosit.js, api/src/mustang.js): Leitweg, elektronische Adresse und
 * Geschäftsprozess (PEPPOL-EN16931-R001/R010/R020, BR-DE-15) sind kein Fehler der Rechnung und
 * heißen hier „Hinweis“, bei KoSIT und Mustang. Mustang-<notice> zählt als Warnung, außer BR-DE-21 und
 * Geschäftsprozess im Profil EN 16931 (Hinweis). PDF/A bleibt eigene Art.
 * @returns {{ werkzeug: string, zeit: string, befunde: Array<{level:string,text:string}> }}
 *          zeit als ISO-Zeitpunkt in UTC, wenn das Werkzeug eine Zeit nennt
 */
function pbRohbericht(text) {
  const s = String(text || '');
  const ent = t => t.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const NICHT_UST = /PEPPOL-EN16931-R0(01|10|20)\b|\bBR-DE-15\b/i;
  const befunde = [];
  const dazu = (level, t) => {
    const text = String(t || '').slice(0, 300);
    if (text && !befunde.some(b => b.level === level && b.text === text)) befunde.push({ level, text });
  };
  let m;

  if (/<rep:report\b/i.test(s)) {
    const re = /<rep:message\b([^>]*)>([\s\S]*?)<\/rep:message>/gi;
    while ((m = re.exec(s))) {
      const lvl = (m[1].match(/\blevel="([^"]*)"/i) || ['', ''])[1].toLowerCase();
      if (lvl !== 'error' && lvl !== 'warning') continue;
      const code = (m[1].match(/\bcode="([^"]*)"/i) || ['', ''])[1];
      let t = ent(m[2]);
      if (code && !t.includes(code)) t = `[${code}] ${t}`;
      dazu(lvl === 'error' && NICHT_UST.test(t) ? 'formal' : lvl, t);
    }
    const zeit = ent((s.match(/<rep:timestamp\b[^>]*>([\s\S]*?)<\/rep:timestamp>/i) || ['', ''])[1]);
    return { werkzeug: 'KoSIT (XRechnung/EN 16931)', zeit, befunde: _pbSortiert(befunde) };
  }

  if (/<validation\b/i.test(s)) {
    const sauber = t => ent(t).replace(/\s*\[ID\b[\s\S]*$/i, '').replace(/\s*from\s+\/xslt\/[\s\S]*$/i, '').trim();
    const xmlTeil = (s.match(/<xml\b[\s\S]*?<\/xml>/i) || [''])[0];
    const pdfTeil = (s.match(/<pdf\b[\s\S]*?<\/pdf>/i) || [''])[0];
    // Im Profil EN 16931 (nicht XRechnung) sind BR-DE-21 und der Geschäftsprozess nur Hinweise, wie im Prüfdienst
    const profil = ent((xmlTeil.match(/<profile\b[^>]*>([\s\S]*?)<\/profile>/i) || ['', ''])[1]);
    const ohneXRechnung = !!profil && !/xrechnung/i.test(profil);
    const re = /<(error|notice|warning)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    while ((m = re.exec(xmlTeil))) {
      const formal = ohneXRechnung && m[1].toLowerCase() !== 'error' && /\bBR-DE-21\b|PEPPOL-EN16931-R001\b/i.test(ent(m[2]));
      // Fehler zu Leitweg, elektronischer Adresse und Geschäftsprozess: Hinweis wie im KoSIT-Pfad (seit 14.12.2026)
      const fehler = m[1].toLowerCase() === 'error';
      dazu(fehler && NICHT_UST.test(ent(m[2])) ? 'formal' : fehler ? 'error' : formal ? 'formal' : 'warning', sauber(m[2]));
    }
    // veraPDF: TestAssertion [ruleId=RuleId [… clause=6.2.11.4.2, testNumber=2], status=failed, message=…, errorMessage=…]
    const pa = /TestAssertion \[ruleId=RuleId \[[^\]]*?clause=([^,\]]+)[^\]]*\], status=failed, message=([\s\S]*?), location=[\s\S]*?errorMessage=([\s\S]*?)\](?=, TestAssertion|\], isCompliant|\]\s*$)/g;
    while ((m = pa.exec(pdfTeil))) dazu('pdfa', `Klausel ${m[1].trim()}: ${(m[3] && m[3] !== 'null' ? m[3] : m[2]).trim()}`);
    if (!befunde.some(b => b.level === 'pdfa') && /isCompliant=false|<summary status="invalid"/i.test(pdfTeil)) {
      dazu('pdfa', 'Die PDF-Datei entspricht nicht PDF/A-3.');
    }
    // Mustang schreibt die Zeit ohne Zone, im Dienst ist es UTC (gegen KoSIT im selben Abruf geprüft)
    const roh = (s.match(/<validation\b[^>]*\bdatetime="([^"]*)"/i) || ['', ''])[1].trim();
    const zeit = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(roh) ? roh.replace(' ', 'T') + 'Z' : roh;
    return { werkzeug: 'Mustang (ZUGFeRD/Factur-X) und veraPDF (PDF/A)', zeit, befunde: _pbSortiert(befunde) };
  }

  return { werkzeug: '', zeit: '', befunde: [] };
}

/** Fehler zuerst, dann Warnungen, PDF/A und formale Hinweise. */
function _pbSortiert(befunde) {
  const rang = { error: 0, warning: 1, pdfa: 2, formal: 3 };
  return befunde.map((b, i) => [b, i]).sort((a, b) => (rang[a[0].level] - rang[b[0].level]) || a[1] - b[1]).map(x => x[0]).slice(0, 50);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PB_F, PB_SCHRIFT, PB_MAX_INHALT, pbEsc, pbInhalt, pbBerichtHtml, pbRohbericht, pbWasTun, _pbBestellnummer };
}
