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
    + '</table>' + _pbInhaltHtml(o.inhalt, o.max || PB_MAX_INHALT)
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
 * heißen hier „Hinweis“. Mustang-<notice> zählt als Warnung, außer BR-DE-21 und Geschäftsprozess im
 * Profil EN 16931 (Hinweis). PDF/A bleibt eigene Art.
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
      dazu(m[1].toLowerCase() === 'error' ? 'error' : formal ? 'formal' : 'warning', sauber(m[2]));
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
  module.exports = { PB_F, PB_SCHRIFT, PB_MAX_INHALT, pbEsc, pbInhalt, pbBerichtHtml, pbRohbericht };
}
