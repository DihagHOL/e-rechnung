/**
 * Umsatzgrenze 800.000 € (Übergangsregel E-Rechnung, § 27 Abs. 38 UStG)
 * =====================================================================
 * Für Leistungen 2027 dürfen nur Lieferanten, deren Gesamtumsatz im Vorjahr
 * höchstens 800.000 € betrug, noch sonstige Rechnungen (Papier/PDF) stellen.
 * Ab 2028 gilt die E-Rechnungspflicht für alle. Den Umsatz des Lieferanten
 * kennen wir nicht, also schätzt die Buchhaltung ihn im Monitoring ein:
 * „vermutlich über 800k“ oder „vermutlich bis 800k“. Je nach Einschätzung und
 * Rechnungsjahr gibt es eine Mailvorlage an den Lieferanten.
 *
 * Die Einschätzungen liegen je Lieferant in einer JSON-Datei auf der
 * Monitoring-Site (Standardbibliothek, Ordner Monitoring). Rechnungen ohne
 * Lieferantennamen (PDF ohne XML) werden über ihren Dateischlüssel zugeordnet.
 *
 * Dieselbe Datei ist das Lieferantenregister: Bei der 800k-Einschätzung und unter
 * „Bearbeiten“ merkt sie sich Name, USt-IdNr., Mailadresse und die Schreibweisen aus
 * dem PDF-Text (aliase). Spätere Rechnungen desselben Lieferanten werden darüber
 * erkannt. Geprüft und bestätigt ist ein Lieferant erst, wenn die Kreditoren-
 * buchhaltung es ausdrücklich tut (Knopf „Bestätigen“ im 800k-Dialog, „Bearbeiten“),
 * dann zeigt das Monitoring ein grünes ✓ als Siegel.
 *
 * Maßgeblich ist laut Gesetz der Leistungszeitpunkt. Das Monitoring kennt nur
 * das Rechnungsdatum und nimmt es als Näherung.
 */

const UG = {
  grenze: 800000,
  kleinbetrag: 250,
  datei: 'Monitoring/lieferanten-umsatzgrenze.json',
  // Mailaufträge an Lieferanten (Liste auf der Monitoring-Site). Der Flow
  // „Kreditor-Mail senden“ verschickt sie aus dem Postfach des Werks,
  // siehe docs/Kreditor-Mail-Flow.md.
  mailListe: 'KreditorMails',
  // Ab diesem Tag verschickt das Monitoring Mails an Lieferanten aus dem Werks-Postfach (Denis,
  // 17.11.2026: erst ab 1.1.). Vorher legt der Dialog keine Mailaufträge an, sonst gingen sie
  // beim Einschalten des Flows auf einen Schlag raus, mit dem Text von 2026.
  versandAb: '2027-01-01',
  // Werke ohne Versand aus dem Werks-Postfach, hier öffnet der Dialog die Mail in Outlook:
  // SCH und SG CNC buchen bis zur Umschaltung in der alten Liste. DSO sendet seit 22.12.2026 mit (Denis),
  // aus einem Postfach im eigenen Tenant, Antworten gehen an das DSO-Postfach (siehe docs/Kreditor-Mail-Flow.md).
  versandOhne: ['SCH', 'CNCSG', 'CNCCH'],
  // Alle Werke schreiben in dieselbe Registerdatei. Haben zwei zugleich gespeichert, versucht es
  // das Monitoring mit wachsender, zufälliger Pause (ms) neu.
  konfliktVersuche: 6,
  konfliktPause: 250,
};

/** Läuft der Versand an Lieferanten schon (UG.versandAb)? heute: JJJJ-MM-TT, sonst das aktuelle Datum. */
function ugVersandAktiv(heute) {
  const tag = heute || new Date().toISOString().slice(0, 10);
  return tag >= UG.versandAb;
}

/** Status eines Mailauftrags, der nicht beim Lieferanten angekommen ist oder ankommen wird. */
const UG_MAIL_NICHT = ['Fehler', 'Verworfen'];

/** Art des Mailauftrags je Vorlage (Spalte Art der Liste KreditorMails). */
const UG_MAIL_ART = {
  'ueber-ruecksendung': '800k Variante 1 Ruecksendung',
  'bis-akzeptanz': '800k Variante 2 Akzeptanz',
  'ueber-ankuendigen': '800k Ankuendigung 2027',
  'bis-hinweis': '800k Hinweis 2028',
  'pflicht': 'E-Rechnungspflicht 2028',
};

/** Plausible Mailadresse? */
function ugMailOk(s) {
  return /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/.test(String(s || '').trim());
}

/** Mailtext als einfaches HTML für den Flow: maskiert, Absätze und Zeilenumbrüche erhalten. */
function ugMailHtml(text) {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return String(text || '').split(_UG_NL + _UG_NL)
    .map(abs => '<p>' + esc(abs).split(_UG_NL).join('<br>') + '</p>').join('');
}

const UG_KEIN_ZUGRIFF = 'kein Zugriff auf den Ordner Dokumente/Monitoring';
const _ug = { siteId: null, itemId: null, eTag: null, daten: { version: 1, lieferanten: {}, rechnungen: {} }, geladen: false, fehler: '',
  mailListId: null, mails: {} };
const _UG_NL = String.fromCharCode(10);

/* ── Reine Logik (auch in tests/umsatzgrenze.test.js) ────────────────── */

/** Lieferantenname als Schlüssel: klein, nur Buchstaben/Ziffern, Leerraum gestaucht. */
function ugKey(name) {
  return String(name || '').toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ').trim();
}

/**
 * USt-IdNr. eines Lieferanten, ohne Leerzeichen. Mit name: Die Nummer einer eigenen Gesellschaft
 * gilt nur, wenn der Lieferant selbst eine eigene Gesellschaft ist (Holding, anderes Werk). Sonst
 * ist sie die Kunden-USt-IdNr. von der Rechnung, die der Prüfdienst bis 19.11.2026 bei DSO, LEG
 * und EWA als die des Lieferanten las, und gibt ''.
 */
function ugVat(v, name) {
  const s = String(v || '').replace(/\s+/g, '').toUpperCase();
  if (!s) return '';
  if (name !== undefined && typeof istEigeneVat === 'function' && istEigeneVat(s)
      && !(typeof istEigen === 'function' && istEigen(String(name || '')))) return '';
  return s;
}

/**
 * Schlüssel einer Rechnung im Register: Richtung, Werk und Dateiname („e|sch|rechnung“).
 * Das Werk gehört seit 11.12.2026 dazu. Vorher teilten sich gleich benannte Dateien verschiedener
 * Werke („Rechnung.pdf“) Prüfung, Lieferant und Daten. Bestand umgestellt mit einem lokalen Skript.
 */
function ugRechnungKey(r) {
  return [(r.richtung || '').slice(0, 1), r.werk || '', r.baseKey || r.file || r.nummer || ''].join('|').toLowerCase();
}

/** Mailaufträge vor dem 11.12.2026 tragen den Schlüssel ohne Werk („e|datei“). Das Werk steht in der Spalte daneben. */
function ugMailKey(key, werk) {
  const k = String(key || '').toLowerCase();
  return k.split('|').length === 2 && werk ? k.replace('|', '|' + String(werk).toLowerCase() + '|') : k;
}

/** Phase nach Rechnungsjahr: 'uebergang' (bis 2026), 'grenze' (2027), 'pflicht' (ab 2028). */
function ugPhase(datumIso, heuteIso) {
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(datumIso || '')) ? String(datumIso).slice(0, 10)
          : String(heuteIso || new Date().toISOString()).slice(0, 10);
  if (d < '2027-01-01') return 'uebergang';
  if (d < '2028-01-01') return 'grenze';
  return 'pflicht';
}

/** Bringt die Rechnung eine E-Rechnungs-XML mit (ZUGFeRD, XRechnung)? */
function ugMitXml(r) {
  return /zugferd|factur|xrechnung|ubl|cii/i.test(r.format || '') || r.ext === 'xml'
    || (r.dateien || []).some(d => d.label === 'XML');
}

/**
 * Ist die Rechnung eine sonstige Rechnung im Eingang? Der Prüfdienst setzt
 * Formatmangel bei PDF ohne XML und bei fehlendem PDF/A-3 (/api/intake, P1/P2).
 * Für die 800k-Regel zählt nur die PDF ohne E-Rechnung: Eine ZUGFeRD-Rechnung mit
 * fehlerhafter PDF/A-Hülle bringt die XML mit und braucht keine Einschätzung.
 */
function ugSonstige(r) {
  // Mahnungen und Informationen sind keine Rechnung: keine Einschätzung, kein Kleinbetrag, keine Lieferanten-Info
  return (r.richtung || '') === 'Eingang' && !!r.formatmangel && !r.mahnung && !r.info && !ugMitXml(r);
}

/** Passen die gelesenen Beträge zum üblichen Steuersatz? Dann bestätigen sie sich gegenseitig. */
function ugSummenStimmig(r) {
  if (r.brutto == null || r.netto == null || !(Math.abs(r.netto) > 0)) return false;
  const n = Math.abs(r.netto), steuer = Math.abs(r.brutto) - n;
  return [0.19, 0.07].some(q => Math.abs(steuer - n * q) <= 0.02);
}

/**
 * Kleinbetragsrechnung (§ 33 UStDV): immer als sonstige Rechnung zulässig. Der Betrag steht in
 * der E-Rechnung, oder der aus dem PDF gelesene Betrag ist durch Netto und Steuer abgesichert,
 * oder die Kreditorenbuchhaltung hat den Kleinbetrag bestätigt. Ein einzelner gelesener Betrag
 * reicht nicht: Ein Lesefehler würde sonst die 800k-Einschätzung ausblenden.
 */
function ugKleinbetrag(r) {
  const klein = r.brutto != null && Math.abs(r.brutto) <= UG.kleinbetrag && (r.waehrung || 'EUR') === 'EUR';
  return (klein && (ugMitXml(r) || ugSummenStimmig(r))) || !!ugKleinBestaetigt(r);
}

/** Laut gelesenem Betrag vermutlich ein Kleinbetrag, die Bestätigung fehlt noch. */
function ugKleinVermutet(r) {
  return !ugKleinbetrag(r) && r.brutto != null && Math.abs(r.brutto) <= UG.kleinbetrag && (r.waehrung || 'EUR') === 'EUR';
}

/** Bestätigter Kleinbetrag an der Rechnung: { betrag, am, von, vonName } oder null. */
function ugKleinBestaetigt(r) {
  const zu = _ug.daten.rechnungen[ugRechnungKey(r)];
  return (zu && zu.klein) || null;
}

/**
 * Lieferant ohne Sitz in Deutschland, im 800k-Dialog bestätigt: Für ihn gilt keine
 * E-Rechnungspflicht (§ 14 Abs. 2 UStG). { land, landName, gruende, am, von, vonName } oder null.
 */
function ugAusland(r) {
  const l = ugLieferantFuer(r);
  return (l && l.ausland) || null;
}

/** Als geprüft markiert (Spalte „Geprüft“ im Monitoring)? { am, von, vonName } oder null. */
function ugGeprueft(r) {
  const zu = _ug.daten.rechnungen[ugRechnungKey(r)];
  return (zu && zu.geprueft) || null;
}

/**
 * Zweite Prüfung im Vier-Augen-Prinzip (Reverse-Charge, innergemeinschaftlich, steuerfrei),
 * von einer anderen Person als der ersten. { am, von, vonName } oder null.
 */
function ugZweitpruefung(r) {
  const zu = _ug.daten.rechnungen[ugRechnungKey(r)];
  return (zu && zu.geprueft2) || null;
}

/** Feld im Register für „erledigt“: Rückfrage gestellt bzw. Zurückweisung gesendet. */
const UG_ERLEDIGT = { rueckfrage: 'rueckfrageGestellt', zurueckweisung: 'zurueckweisungGesendet' };

/** Rückfrage oder Zurückweisung als erledigt markiert? art 'rueckfrage' | 'zurueckweisung'. */
function ugErledigt(r, art) {
  const zu = _ug.daten.rechnungen[ugRechnungKey(r)];
  return (zu && UG_ERLEDIGT[art] && zu[UG_ERLEDIGT[art]]) || null;
}

/** Braucht die Rechnung eine Einschätzung (Button anzeigen)? */
function ugBraucht(r) {
  return ugSonstige(r) && !ugKleinbetrag(r) && !ugAusland(r);
}

/**
 * Was folgt aus Einschätzung und Phase?
 * @returns {{zulaessig:boolean, folge:string, vorlage:string}}
 */
function ugFolge(vermutung, phase) {
  if (phase === 'pflicht') {
    return { zulaessig: false, vorlage: 'pflicht',
      folge: 'Seit 2028 gilt die E-Rechnungspflicht für alle Lieferanten. Die PDF wird nicht als Eingangsrechnung akzeptiert, E-Rechnung anfordern.' };
  }
  if (phase === 'grenze') {
    return vermutung === 'ueber'
      ? { zulaessig: false, vorlage: 'ueber-ruecksendung',
          folge: 'Vorlage Variante 1, Rücksendung der Rechnung: Die PDF wird nicht als Eingangsrechnung akzeptiert. Der Lieferant soll eine E-Rechnung schicken oder seinen Umsatz schriftlich bestätigen.' }
      : { zulaessig: true, vorlage: 'bis-akzeptanz',
          folge: 'Vorlage Variante 2, Akzeptanz der Rechnung: Die Rechnung wird weiterverarbeitet. Der Lieferant soll künftig E-Rechnungen schicken, ab 2028 geht keine PDF mehr.' };
  }
  return vermutung === 'ueber'
    ? { zulaessig: true, vorlage: 'ueber-ankuendigen',
        folge: 'Bis Ende 2026 darf jeder Lieferant noch PDF-Rechnungen stellen. Der Lieferant wird auf die Pflicht ab 2027 hingewiesen.' }
    : { zulaessig: true, vorlage: 'bis-hinweis',
        folge: 'Bis Ende 2027 sind PDF-Rechnungen dieses Lieferanten zulässig. Der Lieferant wird auf 2028 hingewiesen.' };
}

/**
 * Mailvorlage an den Lieferanten. Für Rechnungen aus 2027 gelten die Vorlagen
 * der Buchhaltung (E-Rechnungsprüfung.docx): Variante 1 „Rücksendung der
 * Rechnung“ und Variante 2 „Akzeptanz der Rechnung“, wörtlich übernommen.
 * Für 2026 (Ankündigung) und ab 2028 (Pflicht für alle) gibt es Texte im
 * selben Ton.
 * @param {string} art   'ueber-ruecksendung' | 'bis-akzeptanz' | 'ueber-ankuendigen' | 'bis-hinweis' | 'pflicht'
 * @param {object} p     { nummer, datum (TT.MM.JJJJ), jahr, absender }
 * @returns {{betreff:string, text:string}}
 */
function ugVorlage(art, p) {
  const nr = p.nummer ? ' ' + p.nummer : '';
  const vom = p.datum ? ' vom ' + p.datum : '';
  const formate = 'entweder als XRechnung (XML-Datensatz) oder im ZUGFeRD-Format';
  const gruss = ['Mit freundlichen Grüßen', p.absender || ''].join(_UG_NL).trim();
  const absaetze = [];
  let betreff;

  switch (art) {
    case 'ueber-ruecksendung':      // Variante 1: Rücksendung der Rechnung
      betreff = `Ihre Rechnung${nr}${vom}: bitte als elektronische Rechnung senden`;
      absaetze.push(
        'seit dem 1. Januar 2027 besteht die Pflicht zur Ausstellung einer elektronischen Rechnung. '
          + 'Wir haben von Ihnen eine Rechnung als reines PDF-Dokument erhalten. Dies ist als Übergangslösung '
          + 'nur dann erlaubt, solange Ihre Umsätze die Schwelle von € 800.000 nicht erreichen. In Ihrem Fall '
          + 'müssen wir davon ausgehen, dass diese Voraussetzung nicht erfüllt ist.',
        'Das vorliegende PDF-Dokument können wir aus diesem Grund leider nicht als Eingangsrechnung akzeptieren. '
          + 'Wir hoffen auf Ihr Verständnis und möchten Sie bitten, uns eine elektronische Rechnung '
          + `${formate} zu übersenden.`,
        'Sollten Ihre Vorjahresumsätze die Schwelle von € 800.000 tatsächlich nicht erreichen, bitten wir um '
          + 'entsprechende schriftliche Bestätigung.');
      break;
    case 'bis-akzeptanz':           // Variante 2: Akzeptanz der Rechnung
      betreff = `Ihre Rechnung${nr}${vom}: künftig als elektronische Rechnung`;
      absaetze.push(
        'seit dem 1. Januar 2027 besteht die Pflicht zur Ausstellung einer elektronischen Rechnung. '
          + 'Wir haben von Ihnen eine Rechnung als reines PDF-Dokument erhalten. Dies ist als Übergangslösung '
          + 'erlaubt, solange Ihre Vorjahresumsätze die Schwelle von € 800.000 nicht erreichen. Wir gehen davon '
          + 'aus, dass diese Voraussetzung in Ihrem Fall erfüllt ist. Entsprechend werden wir Ihre Rechnung '
          + 'weiterverarbeiten.',
        'Wir möchten Sie jedoch bitten, uns zukünftig eine elektronische Rechnung '
          + `${formate} zu übersenden, sobald Ihnen dies möglich ist. Vorsorglich weisen wir darauf hin, `
          + 'dass wir reine PDF-Rechnungen ab dem 1. Januar 2028 nicht mehr akzeptieren dürfen.');
      break;
    case 'ueber-ankuendigen':       // 2026, vermutlich über 800.000 €
      betreff = 'Ihre Rechnungen an uns ab 1. Januar 2027 als elektronische Rechnung';
      absaetze.push(
        `vielen Dank für Ihre Rechnung${nr}${vom}, die wir wie gewohnt weiterverarbeiten.`,
        'Ab dem 1. Januar 2027 besteht die Pflicht zur Ausstellung einer elektronischen Rechnung. Reine '
          + 'PDF-Dokumente sind dann nur noch als Übergangslösung erlaubt, solange die Vorjahresumsätze die '
          + 'Schwelle von € 800.000 nicht erreichen. In Ihrem Fall müssen wir davon ausgehen, dass diese '
          + 'Voraussetzung nicht erfüllt ist.',
        `Wir möchten Sie deshalb bitten, uns ab dem 1. Januar 2027 eine elektronische Rechnung ${formate} `
          + 'zu übersenden. Sollten Ihre Vorjahresumsätze die Schwelle von € 800.000 tatsächlich nicht '
          + 'erreichen, bitten wir um entsprechende schriftliche Bestätigung.');
      break;
    case 'bis-hinweis':             // 2026, vermutlich bis 800.000 €
      betreff = 'Ihre Rechnungen an uns als elektronische Rechnung';
      absaetze.push(
        `vielen Dank für Ihre Rechnung${nr}${vom}, die wir wie gewohnt weiterverarbeiten.`,
        'Ab dem 1. Januar 2027 besteht die Pflicht zur Ausstellung einer elektronischen Rechnung. Reine '
          + 'PDF-Dokumente sind als Übergangslösung weiter erlaubt, solange Ihre Vorjahresumsätze die Schwelle '
          + 'von € 800.000 nicht erreichen. Wir gehen davon aus, dass diese Voraussetzung in Ihrem Fall erfüllt ist.',
        `Wir möchten Sie jedoch bitten, uns zukünftig eine elektronische Rechnung ${formate} zu übersenden, `
          + 'sobald Ihnen dies möglich ist. Vorsorglich weisen wir darauf hin, dass wir reine PDF-Rechnungen '
          + 'ab dem 1. Januar 2028 nicht mehr akzeptieren dürfen.');
      break;
    default:                        // 'pflicht', ab 2028
      betreff = `Ihre Rechnung${nr}${vom}: bitte als elektronische Rechnung senden`;
      absaetze.push(
        'seit dem 1. Januar 2028 besteht für alle Unternehmen die Pflicht zur Ausstellung einer elektronischen '
          + 'Rechnung. Wir haben von Ihnen eine Rechnung als reines PDF-Dokument erhalten.',
        'Das vorliegende PDF-Dokument können wir aus diesem Grund leider nicht als Eingangsrechnung akzeptieren. '
          + 'Wir hoffen auf Ihr Verständnis und möchten Sie bitten, uns eine elektronische Rechnung '
          + `${formate} zu übersenden.`,
        'Ausgenommen sind nur Kleinbetragsrechnungen bis € 250 und Rechnungen von Kleinunternehmern.');
  }

  const text = ['Sehr geehrte Damen und Herren,', ...absaetze, gruss].join(_UG_NL + _UG_NL);
  return { betreff, text };
}

/* ── Register lesen/schreiben (Monitoring-Site, Standardbibliothek) ───── */

/** Register laden. Fehlt die Datei, bleibt es leer; Fehler sind nicht fatal. */
async function ugLaden(siteId, token) {
  _ug.siteId = siteId;
  _ug.fehler = '';
  try {
    const meta = await fetch(`${SP.graphBase}/sites/${siteId}/drive/root:/${UG.datei}?$select=id,eTag`, {
      headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
    });
    if (meta.status === 404) {
      _ug.itemId = null; _ug.eTag = null; _ug.geladen = true;
      // 404 heißt auch: Der Ordner Monitoring ist für dieses Konto nicht sichtbar. Dann
      // sieht es kein Register und kann nichts merken oder bestätigen.
      const ordner = await fetch(`${SP.graphBase}/sites/${siteId}/drive/root:/Monitoring?$select=id`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
      });
      if (ordner.status === 404 || ordner.status === 403) _ug.fehler = UG_KEIN_ZUGRIFF;
      return;
    }
    if (!meta.ok) throw new Error(`Register (${meta.status})`);
    const m = await meta.json();
    const inhalt = await fetch(`${SP.graphBase}/sites/${siteId}/drive/items/${m.id}/content`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!inhalt.ok) throw new Error(`Register-Inhalt (${inhalt.status})`);
    const d = await inhalt.json();
    _ug.daten = { version: 1, lieferanten: d.lieferanten || {}, rechnungen: d.rechnungen || {} };
    _ug.itemId = m.id;
    _ug.eTag = m.eTag;
    _ug.geladen = true;
  } catch (e) {
    _ug.fehler = e.message || String(e);
    console.warn('[Umsatzgrenze] Register nicht lesbar:', _ug.fehler);
  }
}

/**
 * Lieferant einer Rechnung aus dem Register. treffer sagt, woher die Zuordnung kommt:
 * 'rechnung' (an dieser Rechnung bestätigt), 'vat' (gleiche USt-IdNr.), 'name' (gleicher
 * Name), 'alias' (Schreibweise aus dem PDF-Text, die schon einmal bestätigt wurde) oder
 * 'absender' (die Rechnungsmail kam von der Adresse, die beim Lieferanten gemerkt ist).
 * Name, Alias und Absender zählen nicht, wenn beide USt-IdNr. bekannt sind und sich
 * unterscheiden.
 */
function ugLieferantFuer(r) {
  const d = _ug.daten;
  const treffer = (key, art) => key && d.lieferanten[key] ? Object.assign({ key, treffer: art }, d.lieferanten[key]) : null;
  const zu = d.rechnungen[ugRechnungKey(r)];
  if (zu && zu.lieferant && d.lieferanten[zu.lieferant]) return treffer(zu.lieferant, 'rechnung');
  // Die Nummer des empfangenden Werks blendet schon das Monitoring aus (_monMap). Eine Konzernnummer
  // im Register zählt nur bei einem Konzernnamen, sonst ist sie eine falsch gelesene Kunden-Nummer.
  const ix = _ugIndex(d.lieferanten);
  const vat = ugVat(r.ustid);
  const regVat = k => ix.regVat.get(k);
  if (vat && ix.vat.has(vat)) return treffer(ix.vat.get(vat), 'vat');
  const name = ugKey(r.steller);
  const passt = k => !(vat && regVat(k) && regVat(k) !== vat);
  if (name && d.lieferanten[name] && passt(name)) return treffer(name, 'name');
  const k = name.length >= 5 && (ix.alias.get(name) || []).find(passt);
  if (k) return treffer(k, 'alias');
  const absender = String(r.absenderMail || '').trim().toLowerCase();
  const perMail = absender && _ugAbsenderOk(absender) && (ix.mail.get(absender) || []).find(passt);
  return perMail ? treffer(perMail, 'absender') : null;
}

/*
 * Suchindex über das Register: USt-IdNr., frühere Schreibweisen und Absender je Lieferant, jeweils
 * in der Reihenfolge des Registers (wie die frühere Suche mit find). Das Monitoring fragt je
 * Rechnung mehrmals nach dem Lieferanten. Ohne Index lief jede Frage über alle Lieferanten,
 * gemessen 211 ms für die Dubletten-Prüfung von 2.562 Rechnungen. Das Register wird bei jeder
 * Änderung als neues Objekt ersetzt (_ugSchreiben, ugLaden), deshalb gilt der Index je Objekt.
 */
const _ugIndexe = new WeakMap();
function _ugIndex(lieferanten) {
  let ix = _ugIndexe.get(lieferanten);
  if (ix) return ix;
  ix = { regVat: new Map(), vat: new Map(), alias: new Map(), mail: new Map() };
  const dazu = (map, schluessel, k) => {
    if (!map.has(schluessel)) map.set(schluessel, []);
    const liste = map.get(schluessel);
    if (liste[liste.length - 1] !== k) liste.push(k);
  };
  for (const k of Object.keys(lieferanten)) {
    const e = lieferanten[k] || {};
    const v = ugVat(e.vat, e.name);
    ix.regVat.set(k, v);
    if (v && !ix.vat.has(v)) ix.vat.set(v, k);
    for (const a of e.aliase || []) dazu(ix.alias, ugKey(a), k);
    const m = String(e.mail || '').trim().toLowerCase();
    if (m) dazu(ix.mail, m, k);
  }
  _ugIndexe.set(lieferanten, ix);
  return ix;
}

/** Einschätzung zur 800k-Grenze: der Lieferant aus dem Register, sofern er eingeschätzt ist. */
function ugFuer(r) {
  const l = ugLieferantFuer(r);
  return l && l.vermutung ? l : null;
}

/**
 * Lieferant informiert? Ja oder Nein hält die Buchhaltung bei der Einschätzung an dieser
 * Rechnung fest (Mail gesendet oder nicht). Automatik: Der Lieferant war schon
 * eingeschätzt, an dieser Rechnung war keine Einschätzung nötig. Eine Mail über den
 * Flow zählt immer als Ja, auch bei E-Rechnungen (Zurückweisung, Hinweis auf
 * Abweichungen aus dem Eingangs-Flow). Leer: noch offen, Kleinbetrag, Lieferant im Ausland
 * oder E-Rechnung ohne Mail.
 */
function ugInformiert(r) {
  const perMail = ugMailsFuer(r).some(m => !UG_MAIL_NICHT.includes(m.status));
  if (!ugSonstige(r)) return perMail ? 'Ja' : '';
  if (ugKleinbetrag(r) || ugAusland(r)) return '';
  if (perMail) return 'Ja';
  // Nur eine Einschätzung oder Bestätigung an dieser Rechnung zählt, nicht „Geprüft“ allein
  const zu = _ug.daten.rechnungen[ugRechnungKey(r)];
  if (zu && (zu.lieferant || zu.informiert)) return zu.informiert || '';
  return ugFuer(r) ? 'Automatik' : '';
}

/** Lieferantenname für den 800k-Dialog: bestätigt, aus der XML, aus dem Register, sonst aus dem PDF-Text. */
function ugLieferantName(r) {
  const l = ugLieferantFuer(r);
  if (l && l.treffer === 'rechnung') return l.name;
  if (r.steller && ugMitXml(r)) return r.steller;
  return (l && l.name) || r.steller || '';
}

/**
 * Lieferanten in einen Registereintrag übernehmen: Name und USt-IdNr. Weicht der Name aus
 * der Rechnung (PDF-Text) ab, kommt er zu den aliase, damit die nächste Rechnung mit
 * derselben Schreibweise erkannt wird. Mit opt.bestaetigen setzt die Kreditorenbuchhaltung
 * ihr Siegel (wer und wann). Alles andere bleibt, auch ein früheres Siegel.
 * @param opt  { bestaetigen: boolean, vat: USt-IdNr. aus dem Dialog, vatSetzen: die aus dem
 *              Dialog ersetzt eine gemerkte (von Hand korrigiert) }
 */
function ugLieferantMerken(alt, name, r, user, jetzt, opt) {
  const o = opt || {};
  const e = Object.assign({}, alt || {});
  e.name = String(name).trim();
  e.vat = (o.vatSetzen && ugVat(o.vat, e.name)) || ugVat(e.vat, e.name) || ugVat(o.vat, e.name) || ugVat(r.ustid, e.name) || '';
  const gelesen = String(r.steller || '').trim();
  const aliase = (e.aliase || []).filter(a => ugKey(a) !== ugKey(e.name));
  const eigen = typeof istEigen === 'function' && istEigen(gelesen);
  if (gelesen && !eigen && ugKey(gelesen) !== ugKey(e.name) && !aliase.some(a => ugKey(a) === ugKey(gelesen))) aliase.push(gelesen);
  if (aliase.length) e.aliase = aliase.slice(-10); else delete e.aliase;
  if (o.bestaetigen) {
    e.bestaetigtAm = jetzt;
    e.bestaetigtVon = user.username || '';
    e.bestaetigtVonName = user.name || user.username || '';
  }
  return e;
}

/** Pause vor dem n-ten neuen Versuch: wächst bis zum Achtfachen und streut, damit zwei nicht wieder zusammenstoßen. */
function _ugPause(n) {
  return UG.konfliktPause * Math.pow(2, Math.min(n - 1, 3)) * (0.5 + Math.random());
}

let _ugKette = Promise.resolve();

/**
 * Register schreiben: aendern(daten) baut aus dem aktuellen Stand den neuen. In diesem Fenster
 * immer nur einer nach dem anderen, sonst stoßen zwei schnelle Klicks zusammen.
 */
function _ugSchreiben(aendern) {
  const lauf = _ugKette.then(() => _ugSchreibenJetzt(aendern));
  _ugKette = lauf.catch(() => {});
  return lauf;
}

/**
 * Mit If-Match, damit niemand den Eintrag eines anderen überschreibt. Hat jemand zwischendurch
 * gespeichert (412, 409) oder speichert gerade (423): warten, neu laden, auf den neuen Stand
 * anwenden. Bis 15.12.2026 gab es nur einen neuen Versuch ohne Pause, das reichte bei fünf
 * Leuten gleichzeitig nicht.
 */
async function _ugSchreibenJetzt(aendern) {
  for (let versuch = 0; versuch < UG.konfliktVersuche; versuch++) {
    if (versuch > 0) await new Promise(weiter => setTimeout(weiter, _ugPause(versuch)));
    const token = await acquireToken(SP.scopes);
    if (!token) throw new Error('Nicht angemeldet.');
    if (versuch > 0) await ugLaden(_ug.siteId, token);
    const neu = aendern(_ug.daten);
    const body = new TextEncoder().encode(JSON.stringify(neu, null, 2));
    const url = _ug.itemId
      ? `${SP.graphBase}/sites/${_ug.siteId}/drive/items/${_ug.itemId}/content`
      : `${SP.graphBase}/sites/${_ug.siteId}/drive/root:/${UG.datei}:/content?@microsoft.graph.conflictBehavior=fail`;
    const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (_ug.itemId && _ug.eTag) headers['If-Match'] = _ug.eTag;
    const resp = await fetch(url, { method: 'PUT', headers, body });
    if (resp.ok) {
      const m = await resp.json();
      _ug.daten = neu;
      _ug.itemId = m.id;
      _ug.eTag = m.eTag;
      return neu;
    }
    if (resp.status === 412 || resp.status === 409 || resp.status === 423) continue;
    // 404: Ordner für dieses Konto nicht sichtbar
    if (resp.status === 403 || resp.status === 401 || resp.status === 404) {
      throw new Error('Keine Schreibrechte auf das Lieferantenregister (Monitoring-Site, Dokumente/Monitoring/'
        + 'lieferanten-umsatzgrenze.json). Die IT muss dort „Mitwirken“ vergeben.');
    }
    const t = await resp.text();
    throw new Error(`Speichern fehlgeschlagen (${resp.status}): ${t.slice(0, 200)}`);
  }
  throw new Error('Im Lieferantenregister speichern gerade mehrere gleichzeitig. Bitte in ein paar Sekunden noch einmal speichern.');
}

/**
 * Einschätzung speichern: Lieferant mit Einschätzung merken (der alte Stand geht in den
 * Verlauf) und die Rechnung ihm zuordnen. Mailadresse aus „An“ merken; ohne gültige
 * Eingabe bleibt die bisherige.
 */
async function ugSpeichern(r, name, vermutung, vat, nummer, informiert, mail) {
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const key = ugKey(name);
  if (!key) throw new Error('Bitte den Lieferanten angeben.');
  const am = new Date().toISOString();
  const neu = await _ugSchreiben(d => {
    const alt = d.lieferanten[key];
    const e = Object.assign(ugLieferantMerken(alt, name, r, user, am), {
      vat: ugVat(vat, name) || ugVat(alt && alt.vat, name) || ugVat(r.ustid, name) || '',
      vermutung, am,
      von: user.username || '',
      vonName: user.name || user.username || '',
      rechnung: nummer || r.nummer || '',
      mail: ugMailOk(mail) ? String(mail).trim() : ((alt && alt.mail) || ''),
      verlauf: ((alt && alt.verlauf) || []).concat(alt && alt.vermutung ? [{
        vermutung: alt.vermutung, am: alt.am, vonName: alt.vonName }] : []).slice(-10),
    });
    const zuordnung = Object.assign({}, d.rechnungen[ugRechnungKey(r)], { lieferant: key, am, von: e.von });
    if (informiert === 'Ja' || informiert === 'Nein') zuordnung.informiert = informiert;
    return { version: 1, lieferanten: Object.assign({}, d.lieferanten, { [key]: e }),
      rechnungen: Object.assign({}, d.rechnungen, { [ugRechnungKey(r)]: zuordnung }) };
  });
  return neu.lieferanten[key];
}

/**
 * Lieferant prüfen und bestätigen (Kreditorenbuchhaltung: Knopf im 800k-Dialog oder
 * „Bearbeiten“) und merken. Eine Einschätzung und die Mailadresse bleiben, die Rechnung
 * wird dem Lieferanten zugeordnet.
 * @param extra  { vat, vatSetzen, daten } USt-IdNr., falls der Dialog sie kennt; vatSetzen: von
 *               Hand korrigiert, ersetzt die gemerkte; daten { felder }: Rechnungsdaten geprüft,
 *               im selben Schreibvorgang (wer und wann kommt dazu)
 */
async function ugBestaetigen(r, name, extra) {
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const key = ugKey(name);
  if (!key) throw new Error('Bitte den Lieferanten angeben.');
  const am = new Date().toISOString();
  const neu = await _ugSchreiben(d => ({
    version: 1,
    lieferanten: Object.assign({}, d.lieferanten, { [key]: ugLieferantMerken(d.lieferanten[key], name, r, user, am,
      { bestaetigen: true, vat: extra && extra.vat, vatSetzen: !!(extra && extra.vatSetzen) }) }),
    rechnungen: Object.assign({}, d.rechnungen, { [ugRechnungKey(r)]: Object.assign({}, d.rechnungen[ugRechnungKey(r)],
      { lieferant: key, am, von: user.username || '' },
      extra && extra.daten ? { daten: Object.assign({}, extra.daten, _ugWer(am)) } : {}) }),
  }));
  return neu.lieferanten[key];
}

/** Wer und wann, für Einträge im Register. */
function _ugWer(am) {
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  return { am, von: user.username || '', vonName: user.name || user.username || '' };
}

/**
 * Passt der Klick noch zum neuesten Stand? Bis 18.12.2026 ersetzte ein Klick auf einer älteren Ansicht
 * den Vermerk einer anderen Person: Aus zwei Prüfungen im Vier-Augen-Prinzip wurde eine.
 * @param zu       Angaben an der Rechnung nach dem neuesten Stand
 * @param gesehen  der Vermerk, den die Ansicht beim Klick zeigte, oder null
 */
function _ugVermerkPruefen(zu, feld, wert, gesehen, wer) {
  if (feld === 'daten') return;                        // geänderte Felder: der letzte Stand gilt
  const da = zu[feld] || null;
  const stand = 'Die Anzeige ist jetzt auf dem neuesten Stand.';
  if (da && da.am !== (gesehen && gesehen.am)) {
    const t = new Date(da.am);
    const wann = isNaN(t) ? '' : ` am ${t.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })} Uhr`;
    throw new Error(`${da.vonName || da.von || 'Jemand'} hat diese Rechnung${wann} schon ${/^geprueft/.test(feld) ? 'geprüft' : 'bearbeitet'}. Der Vermerk bleibt stehen. ${stand}`);
  }
  if (feld === 'geprueft' && !wert && zu.geprueft2) {
    throw new Error(`Inzwischen gibt es eine zweite Prüfung. Bitte zuerst die zweite Prüfung zurücknehmen. ${stand}`);
  }
  if (feld === 'geprueft2' && wert) {
    if (!zu.geprueft) throw new Error(`Die erste Prüfung wurde inzwischen zurückgenommen. ${stand}`);
    if (String(zu.geprueft.von || '').toLowerCase() === String(wer.von || '').toLowerCase()) {
      throw new Error('Die zweite Prüfung muss eine andere Person machen als die erste.');
    }
  }
}

/**
 * Angabe an einer Rechnung setzen oder mit wert null zurücknehmen: 'klein' (Kleinbetrag
 * bestätigt, wert { betrag }), 'geprueft' und 'geprueft2' (erste und zweite Prüfung, wert {}),
 * 'rueckfrageGestellt' oder 'zurueckweisungGesendet' (wert {}). Wer und wann kommt dazu. Ein
 * Eintrag ohne Angaben fällt aus dem Register. Hat inzwischen jemand anders denselben Vermerk
 * gesetzt, bleibt er stehen und der Klick endet mit einer Meldung (_ugVermerkPruefen).
 */
async function ugRechnungSetzen(r, feld, wert) {
  const key = ugRechnungKey(r);
  const wer = _ugWer(new Date().toISOString());
  const gesehen = (_ug.daten.rechnungen[key] || {})[feld] || null;
  const neu = await _ugSchreiben(d => {
    const zu = Object.assign({}, d.rechnungen[key]);
    _ugVermerkPruefen(zu, feld, wert, gesehen, wer);
    if (wert) zu[feld] = Object.assign({}, wert, wer); else delete zu[feld];
    const rechnungen = Object.assign({}, d.rechnungen, { [key]: zu });
    if (!Object.keys(zu).length) delete rechnungen[key];
    return { version: 1, lieferanten: d.lieferanten, rechnungen };
  });
  return neu.rechnungen[key] || null;
}

/**
 * Lieferant ohne Sitz in Deutschland bestätigen (info { land, landName, gruende }) oder mit
 * info null zurücknehmen. Das gilt für alle Rechnungen des Lieferanten. Er wird gemerkt wie
 * bei der Einschätzung und die Rechnung ihm zugeordnet.
 * @param extra  { vat } USt-IdNr., falls der Dialog sie kennt
 */
async function ugAuslandSetzen(r, name, info, extra) {
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const key = ugKey(name);
  if (!key) throw new Error('Bitte den Lieferanten angeben.');
  const wer = _ugWer(new Date().toISOString());
  const rk = ugRechnungKey(r);
  const neu = await _ugSchreiben(d => {
    const e = ugLieferantMerken(d.lieferanten[key], name, r, user, wer.am, { vat: extra && extra.vat });
    if (info) {
      e.ausland = Object.assign({ land: info.land || '', landName: info.landName || '',
        gruende: (info.gruende || []).slice(0, 5) }, wer);
    } else delete e.ausland;
    return { version: 1, lieferanten: Object.assign({}, d.lieferanten, { [key]: e }),
      rechnungen: Object.assign({}, d.rechnungen, { [rk]: Object.assign({}, d.rechnungen[rk], { lieferant: key, am: wer.am, von: wer.von }) }) };
  });
  return neu.lieferanten[key];
}

/* ── 800k je Lieferant: eine Entscheidung für alle Rechnungen ─────────── */

/**
 * Offene Rechnungen nach Lieferant zusammenfassen. Gleiche USt-IdNr. = ein Lieferant, ohne
 * USt-IdNr. gleicher Name. Ein Name mit bekannter USt-IdNr. kommt zu dieser Gruppe.
 * @param {object[]} offen  Zeilen, denen die Einschätzung fehlt
 * @returns {{gruppen: object[], ohne: object[], klein: object[]}}  ohne: kein Lieferant
 *          erkennbar, klein: gelesene Beträge bis 250 €, zum Bestätigen
 */
function ugOffeneLieferanten(offen) {
  const nameZuVat = new Map();
  for (const r of offen) {
    const n = ugKey(r.steller);
    if (n && r.ustid && !nameZuVat.has(n)) nameZuVat.set(n, r.ustid);
  }
  const map = new Map();
  const ohne = [];
  for (const r of offen) {
    // Ein Lieferant aus dem Register geht vor dem gelesenen Namen
    const reg = ugLieferantFuer(r);
    const n = ugKey(r.steller);
    const vat = ugVat(reg && reg.vat, reg && reg.name) || r.ustid || nameZuVat.get(n) || '';
    const key = reg ? 'r:' + reg.key : vat || n;
    if (!key) { ohne.push(r); continue; }
    if (!map.has(key)) map.set(key, { key, vat, rechnungen: [], namen: new Map(), mails: new Set(), feste: reg ? reg.name : '' });
    const g = map.get(key);
    g.rechnungen.push(r);
    const name = String(r.steller || '').trim();
    if (name) g.namen.set(name, (g.namen.get(name) || 0) + 1);
    if (r.absenderMail) g.mails.add(String(r.absenderMail).toLowerCase().split('@').pop());
  }
  const gruppen = [...map.values()].map(g => {
    const name = [...g.namen.entries()].sort((a, b) => b[1] - a[1])[0];
    const mitBetrag = g.rechnungen.filter(r => r.brutto != null && (r.waehrung || 'EUR') === 'EUR');
    const land = g.vat && !/^DE/.test(g.vat) ? (/^CHE/.test(g.vat) ? 'CH' : g.vat.slice(0, 2)) : '';
    return { key: g.key, vat: g.vat, name: g.feste || (name ? name[0] : g.vat), rechnungen: g.rechnungen, land, mails: [...g.mails].slice(0, 2),
      summe: mitBetrag.reduce((s, r) => s + Number(r.brutto), 0), mitBetrag: mitBetrag.length };
  }).sort((a, b) => b.rechnungen.length - a.rechnungen.length || a.name.localeCompare(b.name, 'de'));
  return { gruppen, ohne, klein: offen.filter(r => ugKleinVermutet(r)) };
}

/**
 * Entscheidung für einen Lieferanten mit allen seinen offenen Rechnungen, in einem
 * Schreibvorgang. Die Rechnungen werden ihm zugeordnet, gelesene Schreibweisen gemerkt.
 * Eine Mail geht dabei nicht raus, „Lieferant informiert“ steht deshalb auf Nein.
 * @param {object} g     Gruppe aus ugOffeneLieferanten
 * @param {object} was   { vermutung: 'bis'|'ueber' } oder { ausland: { land, gruende } }
 */
async function ugSammelSetzen(g, was) {
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const key = ugKey(g.name);
  if (!key) throw new Error('Der Lieferant hat keinen Namen.');
  const wer = _ugWer(new Date().toISOString());
  const neu = await _ugSchreiben(d => {
    const alt = d.lieferanten[key];
    let e = alt;
    for (const r of g.rechnungen) e = ugLieferantMerken(e, g.name, r, user, wer.am, { vat: g.vat });
    if (was.vermutung) {
      Object.assign(e, { vermutung: was.vermutung, am: wer.am, von: wer.von, vonName: wer.vonName, rechnung: g.rechnungen[0].nummer || '',
        verlauf: ((alt && alt.verlauf) || []).concat(alt && alt.vermutung ? [{ vermutung: alt.vermutung, am: alt.am, vonName: alt.vonName }] : []).slice(-10) });
    }
    if (was.ausland) e.ausland = Object.assign({ land: was.ausland.land, landName: was.ausland.land, gruende: was.ausland.gruende }, wer);
    const rechnungen = Object.assign({}, d.rechnungen);
    for (const r of g.rechnungen) {
      const k = ugRechnungKey(r);
      rechnungen[k] = Object.assign({}, rechnungen[k], { lieferant: key, am: wer.am, von: wer.von }, was.vermutung ? { informiert: 'Nein' } : {});
    }
    return { version: 1, lieferanten: Object.assign({}, d.lieferanten, { [key]: e }), rechnungen };
  });
  return neu.lieferanten[key];
}

/** Gelesene Kleinbeträge in einem Schreibvorgang bestätigen. */
async function ugSammelKlein(rows) {
  const wer = _ugWer(new Date().toISOString());
  return _ugSchreiben(d => {
    const rechnungen = Object.assign({}, d.rechnungen);
    for (const r of rows) {
      const k = ugRechnungKey(r);
      rechnungen[k] = Object.assign({}, rechnungen[k], { klein: Object.assign({ betrag: r.brutto }, wer) });
    }
    return { version: 1, lieferanten: d.lieferanten, rechnungen };
  });
}

let _ugSammel = null;

/**
 * Dialog „800k je Lieferant“.
 * @param {function} holeOffen   liefert die offenen Zeilen des aktuellen Filters
 * @param {function} geaendert   nach dem Speichern: Tabelle neu zeichnen
 * @param {function} anzeigen    (suchtext) Zeilen in der Tabelle zeigen, der Dialog schließt
 */
function ugSammelOeffnen(holeOffen, geaendert, anzeigen) {
  const dlg = document.getElementById('ug-sammel');
  if (!dlg) return;
  _ugSammel = { holeOffen, geaendert, anzeigen, meldung: '', arbeitet: false };
  _ugSammelRender();
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

function _ugSammelRender() {
  const s = _ugSammel;
  const dlg = document.getElementById('ug-sammel');
  const offen = s.holeOffen();
  const { gruppen, ohne, klein } = ugOffeneLieferanten(offen);
  s.gruppen = gruppen;
  s.klein = klein;
  const geld = v => v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  const zeilen = gruppen.map((g, i) => {
    const hinweis = [g.vat, g.mails.join(', '), g.land ? `vermutlich Ausland (${g.land})` : ''].filter(Boolean).join(' · ');
    return `<tr>
      <td><div class="ug-s-name">${_esc(g.name)}</div>${hinweis ? `<div class="ug-s-info">${_esc(hinweis)}</div>` : ''}</td>
      <td class="ug-s-zahl">${g.rechnungen.length}</td>
      <td class="ug-s-zahl">${g.mitBetrag ? _esc(geld(g.summe)) : '<span class="ug-s-info">–</span>'}</td>
      <td class="ug-s-knoepfe">
        <button type="button" class="ug-btn" data-s="bis" data-g="${i}">bis 800k</button>
        <button type="button" class="ug-btn" data-s="ueber" data-g="${i}">über 800k</button>
        ${g.land ? `<button type="button" class="ug-btn" data-s="ausland" data-g="${i}">Ausland</button>` : ''}
        <button type="button" class="ug-s-zeigen" data-s="zeigen" data-g="${i}">Anzeigen</button>
      </td></tr>`;
  }).join('');
  dlg.innerHTML = `
    <div class="ug-form">
      <div class="ug-kopf">
        <h3>800k-Einschätzung je Lieferant</h3>
        <button type="button" class="ug-x" data-s="zu" aria-label="Schließen">✕</button>
      </div>
      <p class="ug-regel">${offen.length} Rechnung(en) im aktuellen Filter ohne Einschätzung. Eine Entscheidung gilt für alle
        Rechnungen des Lieferanten, auch für künftige. Mails gehen dabei nicht raus, die Vorlage gibt es im Dialog an der
        einzelnen Rechnung. Namen und Beträge sind aus den Rechnungen gelesen.</p>
      ${klein.length ? `<div class="ug-s-block"><span>${klein.length} Rechnung(en) laut gelesenem Betrag bis 250 € brutto.</span>
        <button type="button" class="ug-btn" data-s="klein">Alle als Kleinbetrag bestätigen</button></div>` : ''}
      <div class="ug-meldung" id="ug-s-meldung">${_esc(s.meldung)}</div>
      ${gruppen.length ? `<div class="ug-s-rahmen"><table class="ug-s-tabelle">
        <thead><tr><th>Lieferant</th><th class="ug-s-zahl">Rechnungen</th><th class="ug-s-zahl">Brutto gelesen</th><th></th></tr></thead>
        <tbody>${zeilen}</tbody></table></div>` : '<p class="ug-regel">Keine Rechnung mit erkanntem Lieferanten offen.</p>'}
      ${ohne.length ? `<p class="ug-regel">${ohne.length} Rechnung(en) ohne erkannten Lieferanten: bitte einzeln einschätzen.</p>` : ''}
    </div>`;
}

async function _ugSammelKlick(e) {
  const b = e.target.closest('[data-s]');
  const s = _ugSammel;
  if (!b || !s || s.arbeitet) return;
  const dlg = document.getElementById('ug-sammel');
  const art = b.dataset.s;
  if (art === 'zu') { dlg.close(); return; }
  const g = s.gruppen[Number(b.dataset.g)];
  if (art === 'zeigen') { dlg.close(); s.anzeigen(g.vat || g.name); return; }
  s.arbeitet = true;
  dlg.querySelectorAll('button').forEach(x => { x.disabled = true; });
  try {
    if (art === 'klein') {
      await ugSammelKlein(s.klein);
      s.meldung = s.klein.length === 1 ? 'Einen Kleinbetrag bestätigt.' : `${s.klein.length} Kleinbeträge bestätigt.`;
    } else if (art === 'ausland') {
      await ugSammelSetzen(g, { ausland: { land: g.land, gruende: ['USt-IdNr. ' + g.vat] } });
      s.meldung = `${g.name}: als Lieferant im Ausland gemerkt.`;
    } else {
      await ugSammelSetzen(g, { vermutung: art });
      s.meldung = `${g.name}: ${_UG_LABEL[art]}, ${g.rechnungen.length} Rechnung(en) erledigt.`;
    }
    s.geaendert();
  } catch (err) {
    s.meldung = err.message || String(err);
  }
  s.arbeitet = false;
  _ugSammelRender();
}

/* ── Mailaufträge (Liste KreditorMails, Versand über den Flow) ────────── */

/**
 * Liste KreditorMails finden und ihre Einträge laden. Fehlt die Liste, bleibt
 * der Versand aus dem Werks-Postfach aus und der Dialog öffnet Outlook wie bisher.
 */
async function ugMailsLaden(siteId, token, listen) {
  _ug.mailListId = null;
  _ug.mails = {};
  const l = (listen || []).find(x => x.name === UG.mailListe || x.displayName === UG.mailListe);
  if (!l) return;
  _ug.mailListId = l.id;
  try {
    let url = `${SP.graphBase}/sites/${siteId}/lists/${l.id}/items?$expand=fields($select=Title,An,Werk,Art,Status,GesendetAm,Fehlermeldung,RechnungKey,AngefordertVon,Created)&$top=500`;
    for (let seiten = 0; url && seiten < 10; seiten++) {
      const seite = await _get(url, token);
      for (const it of seite.value || []) {
        const f = it.fields || {};
        if (!f.RechnungKey) continue;
        const k = ugMailKey(f.RechnungKey, f.Werk);
        (_ug.mails[k] = _ug.mails[k] || []).push({
          betreff: f.Title || '', an: f.An || '', art: f.Art || '', status: f.Status || '',
          gesendetAm: f.GesendetAm || '', fehler: f.Fehlermeldung || '', von: f.AngefordertVon || '',
          am: f.Created || it.createdDateTime || '',
        });
      }
      url = seite['@odata.nextLink'] || null;
    }
    for (const k of Object.keys(_ug.mails)) _ug.mails[k].sort((a, b) => String(b.am).localeCompare(String(a.am)));
  } catch (e) {
    console.warn('[Umsatzgrenze] Mailaufträge nicht lesbar:', e.message || e);
  }
}

/** Mailaufträge zu einer Rechnung, neueste zuerst. */
function ugMailsFuer(r) {
  return _ug.mails[ugRechnungKey(r)] || [];
}

/** Kann der Dialog aus dem Werks-Postfach senden? (Liste vorhanden, echtes Werk) */
function ugKannSenden(r) {
  const werk = String(r.werk || '');
  return ugVersandAktiv() && !!_ug.mailListId && /^[A-Z]{2,5}$/.test(werk) && !UG.versandOhne.includes(werk);
}

/** Mailauftrag anlegen. Der Flow „Kreditor-Mail senden“ verschickt ihn und setzt den Status. */
async function ugMailBeauftragen(r, m) {
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const token = await acquireToken(SP.scopes);
  if (!token) throw new Error('Nicht angemeldet.');
  const fields = {
    Title: String(m.betreff || '').slice(0, 255),
    An: String(m.an || '').trim(),
    Werk: r.werk,
    Art: UG_MAIL_ART[m.vorlage] || m.vorlage || '',
    MailText: m.text,
    MailHtml: ugMailHtml(m.text),
    Rechnung: String(m.nummer || r.nummer || '').slice(0, 255),
    RechnungKey: ugRechnungKey(r),
    Lieferant: String(m.lieferant || '').slice(0, 255),
    RechnungUrl: r.url || '',
    Status: 'Wartet',
    AngefordertVon: user.username || '',
  };
  const resp = await fetch(`${SP.graphBase}/sites/${_ug.siteId}/lists/${_ug.mailListId}/items`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  if (!resp.ok) {
    if (resp.status === 403 || resp.status === 401) throw new Error('Keine Schreibrechte auf die Liste KreditorMails.');
    const t = await resp.text();
    throw new Error(`Mailauftrag nicht angelegt (${resp.status}): ${t.slice(0, 200)}`);
  }
  const eintrag = { betreff: fields.Title, an: fields.An, art: fields.Art, status: 'Wartet', gesendetAm: '', fehler: '',
    von: fields.AngefordertVon, am: new Date().toISOString() };
  (_ug.mails[fields.RechnungKey] = _ug.mails[fields.RechnungKey] || []).unshift(eintrag);
  return eintrag;
}

/** Kurztext zum letzten Mailauftrag einer Rechnung ('' = keiner). */
function _ugMailStand(m) {
  if (!m) return '';
  if (m.status === 'Gesendet') return `Mail an ${m.an} gesendet${m.gesendetAm ? ' am ' + _monDate(m.gesendetAm) : ''}`;
  if (m.status === 'Fehler') return `Versand an ${m.an} fehlgeschlagen${m.fehler ? ': ' + m.fehler : ''}`;
  if (m.status === 'Verworfen') return `Mail an ${m.an} verworfen, nicht versendet${m.fehler ? ' (' + m.fehler + ')' : ''}`;
  return `Mail an ${m.an} wartet auf den Versand (beauftragt am ${_monDate(m.am)})`;
}

/* ── Anzeige in der Tabelle ──────────────────────────────────────────── */

const _UG_LABEL = { ueber: 'über 800k', bis: 'bis 800k' };

/** Gibt es zu der Rechnung den Einschätzungs-Dialog? (nicht bei unbestätigtem Kleinbetrag) */
function ugDialogMoeglich(r) {
  return ugSonstige(r) && (!!ugKleinBestaetigt(r) || !ugKleinbetrag(r));
}

/**
 * HTML für die Buchungs-Spalte: Knopf oder Abzeichen der Einschätzung. nurAnzeige: nur der Stand ohne Knopf,
 * wenn „Bearbeiten“ den Dialog mit öffnet (Werke mit Bearbeiten im Monitoring).
 */
function ugZelle(r, idx, nurAnzeige) {
  if (!ugSonstige(r)) return '';
  const knopf = (cls, tip, text) => nurAnzeige
    ? `<span class="${cls}" title="${_esc(tip)}">${text}</span>`
    : `<button type="button" class="${cls}" data-ug="${idx}" title="${_esc(tip)}">${text}</button>`;
  // Bestätigte Ausnahmen öffnen den Dialog, dort lassen sie sich zurücknehmen
  const klein = ugKleinBestaetigt(r);
  if (klein) {
    const tip = `Kleinbetrag${klein.betrag != null ? ' ' + _ugBetragText(klein.betrag) + ' €' : ''} bestätigt von `
      + `${klein.vonName || klein.von} am ${_monDate(klein.am)}: als sonstige Rechnung immer zulässig`;
    return knopf('ug-badge ug-klein', tip, 'Kleinbetrag ✓');
  }
  if (ugKleinbetrag(r)) {
    return `<div title="Kleinbetragsrechnung bis 250 € brutto: als sonstige Rechnung immer zulässig" class="ug-badge ug-klein">Kleinbetrag</div>`;
  }
  const aus = ugAusland(r);
  if (aus) {
    const tip = `Lieferant ohne Sitz in Deutschland${aus.landName ? ' (' + aus.landName + ')' : ''}, bestätigt von `
      + `${aus.vonName || aus.von} am ${_monDate(aus.am)}: keine E-Rechnungspflicht`;
    return knopf('ug-badge ug-ausland', tip, 'Ausland ✓');
  }
  const e = ugFuer(r);
  const phase = ugPhase(r.datum);
  const mail = ugMailsFuer(r)[0];
  const mailBadge = mail
    ? `<div><span class="ug-badge ug-mail-${mail.status === 'Gesendet' ? 'ok' : mail.status === 'Fehler' ? 'fehler' : mail.status === 'Verworfen' ? 'verworfen' : 'wartet'}" title="${_esc(_ugMailStand(mail))}">`
      + `${mail.status === 'Gesendet' ? 'Mail gesendet' : mail.status === 'Fehler' ? 'Mail fehlgeschlagen' : mail.status === 'Verworfen' ? 'Mail verworfen' : 'Mail wartet'}</span></div>`
    : '';
  const vermutet = ugKleinVermutet(r)
    ? '<div><span class="ug-badge ug-klein" title="Gelesener Betrag bis 250 € brutto, im Dialog bestätigen">bis 250 € gelesen</span></div>' : '';
  if (!e) {
    if (nurAnzeige) {
      return `<span class="bh-pill bh-wartet" title="Noch nicht eingeschätzt. „Bearbeiten“ öffnet die Einschätzung.">`
        + `${phase === 'pflicht' ? 'E-Rechnung anfordern' : '800k offen'}</span>${vermutet}${mailBadge}`;
    }
    const label = phase === 'pflicht' ? 'E-Rechnung anfordern' : '800k einschätzen';
    return `<button type="button" class="ug-btn" data-ug="${idx}" title="Lieferant über oder bis 800.000 € Umsatz? Mit Mailvorlage">${label}</button>${vermutet}${mailBadge}`;
  }
  const folge = ugFolge(e.vermutung, phase);
  const tip = `${_UG_LABEL[e.vermutung] || e.vermutung} vermutet von ${e.vonName || e.von} am ${_monDate(e.am)}. ${folge.folge}`;
  return knopf(`ug-badge ug-${e.vermutung}${folge.zulaessig ? '' : ' ug-nicht'}`, tip,
    `${_esc(_UG_LABEL[e.vermutung] || e.vermutung)}${folge.zulaessig ? '' : ' · E-Rechnung fehlt'}`) + mailBadge;
}

/* ── Dialog ──────────────────────────────────────────────────────────── */

let _ugAktuell = null;

/** TT.MM.JJJJ -> JJJJ-MM-TT (sonst leer). */
function _ugIso(de) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(de || '').trim());
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
}

/**
 * Taugt der Absender der Rechnungsmail als Empfänger? Nicht, wenn die Mail von
 * innen kam (Scanner, weitergeleitet von Kollegen) oder nicht zustellbar ist.
 */
function _ugAbsenderOk(mail) {
  const m = String(mail || '').trim().toLowerCase();
  // noreply auch mitten in der Adresse (tuev-sued_noreply@…)
  if (!ugMailOk(m) || /(^|[._-])(no-?reply|do-?not-?reply)([._-]|@)|^(mailer-daemon|postmaster)@/.test(m)) return false;
  if (typeof istEigeneMail === 'function' && istEigeneMail(m)) return false;
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const eigen = String(user.username || '').toLowerCase().split('@')[1];
  return !(eigen && m.endsWith('@' + eigen));
}

/** Erste brauchbare Adresse aus der Spalte AbsenderMail (Reply-To kann mehrere enthalten). */
function _ugAbsenderWahl(feld) {
  return String(feld || '').split(/[;,\s]+/).find(_ugAbsenderOk) || '';
}

/**
 * wechsel: gesetzt, wenn der Dialog zusammen mit „Bearbeiten“ geöffnet wird (bhGemeinsamOeffnen).
 * Dann stehen oben die Reiter „800k-Einschätzung“ und „Bearbeitung“.
 */
function ugDialogOeffnen(r, onGespeichert, wechsel) {
  const dlg = document.getElementById('ug-dialog');
  if (!dlg) return;
  dlg.dataset.geaendert = '';
  const e = ugFuer(r);
  // gemerkter Lieferant, auch wenn er noch nicht eingeschätzt ist (bestätigt unter „Bearbeiten“)
  const l = ugLieferantFuer(r);
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  const absender = _ugAbsenderWahl(r.absenderMail);
  _ugAktuell = {
    r, onGespeichert, wechsel: wechsel || null, bisher: e,
    vermutung: e ? e.vermutung : '',
    name: ugLieferantName(r),
    nr: r.nummer || '',
    datum: _monDate(r.datum),
    vat: r.ustid || ugVat(l && l.vat, l && l.name) || '',
    phase: ugPhase(r.datum),
    absender: user.name || '',
    // Adresse: Mail an diese Rechnung, sonst beim Lieferanten gemerkt, sonst Absender der
    // Rechnungsmail, sonst aus dem PDF-Text (_ugAusRechnungLesen)
    an: ((ugMailsFuer(r)[0] || {}).an) || (l && l.mail) || absender || '',
    anQuelle: (ugMailsFuer(r)[0] || {}).an ? 'mail' : (l && l.mail) ? 'gemerkt' : absender ? 'absender' : '',
    informiert: ((_ug.daten.rechnungen[ugRechnungKey(r)] || {}).informiert) || 'Nein',
    // Bruttobetrag: bestätigt, aus der Rechnung, sonst aus dem PDF-Text (_ugAusRechnungLesen)
    betrag: _ugBetragText((ugKleinBestaetigt(r) || {}).betrag != null ? ugKleinBestaetigt(r).betrag : r.brutto),
    kannSenden: ugKannSenden(r),
    bearbeitet: {},          // Felder, die jemand selbst geändert hat, überschreibt das Lesen nicht
    gelesen: null,           // Ergebnis aus dem PDF-Text
    lesen: '',               // '' | 'laeuft' | 'fertig' | 'scan' | 'fehler'
  };
  _ugRender();
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  const nameEl = dlg.querySelector('#ug-name');
  if (!nameEl.value) nameEl.focus();
  _ugAusRechnungLesen(r);
}

function _ugRender() {
  const a = _ugAktuell;
  const dlg = document.getElementById('ug-dialog');
  const phase = a.phase;
  const jahr = Number((a.datum.match(/(\d{4})$/) || [])[1]) || new Date().getFullYear();
  const regel = {
    uebergang: `Rechnung aus ${jahr}: Bis Ende 2026 darf jeder Lieferant noch Papier oder PDF schicken. Die Einschätzung bereitet 2027 vor.`,
    grenze: 'Rechnung aus 2027: Sonstige Rechnungen sind nur zulässig, wenn der Gesamtumsatz des Lieferanten 2026 höchstens 800.000 € betrug.',
    pflicht: `Rechnung aus ${jahr}: Seit 2028 gilt die E-Rechnungspflicht für alle Lieferanten. Eine Einschätzung ist nicht mehr nötig.`,
  }[phase];
  const e = a.bisher;

  dlg.innerHTML = `
    <form method="dialog" class="ug-form">
      ${a.wechsel && typeof bhReiter === 'function' ? bhReiter('ug', a.r) : ''}
      <div class="ug-kopf">
        <h3>${phase === 'pflicht' ? 'E-Rechnung anfordern' : 'Lieferant über oder bis 800.000 € Umsatz?'}</h3>
        <button type="button" class="ug-x" data-ug-zu aria-label="Schließen">✕</button>
      </div>
      <p class="ug-regel">${_esc(regel)}</p>
      <div class="ug-felder">
        <div class="ug-feld">
          <div class="ug-feldkopf"><label for="ug-name">Lieferant</label><span id="ug-siegel"></span></div>
          <input id="ug-name" list="ug-namen" value="${_esc(a.name)}" placeholder="Name wie auf der Rechnung" autocomplete="off">
        </div>
        <label>Rechnungsnr.<input id="ug-nr" value="${_esc(a.nr)}"></label>
        <label>Datum<input id="ug-datum" value="${_esc(a.datum)}" placeholder="TT.MM.JJJJ"></label>
      </div>
      <datalist id="ug-namen">${Object.values(_ug.daten.lieferanten).map(l => `<option value="${_esc(l.name)}">`).join('')}</datalist>
      <div class="ug-felder ug-felder2">
        <label>An (Mailadresse des Lieferanten)<input id="ug-an" type="email" value="${_esc(a.an)}" placeholder="rechnung@lieferant.de" autocomplete="off"></label>
        <div class="ug-feld">
          <div class="ug-feldkopf"><label for="ug-betrag">Brutto</label><span id="ug-klein"></span></div>
          <input id="ug-betrag" value="${_esc(a.betrag)}" placeholder="0,00" inputmode="decimal" autocomplete="off">
        </div>
      </div>
      ${phase === 'pflicht' ? '' : `<label class="ug-lbl ug-inf">Lieferant informiert<select id="ug-informiert">
        ${['Nein', 'Ja'].map(v => `<option${v === a.informiert ? ' selected' : ''}>${v}</option>`).join('')}</select>
        <span class="ug-hinweis">Senden und „In Outlook öffnen“ setzen Ja. „Nur speichern“ nimmt den Wert hier, z. B. Ja nach einem Anruf.</span></label>`}
      <p class="ug-mailstand" id="ug-mailstand">${_esc(_ugMailstand(a))}</p>
      ${ugMailsFuer(a.r).length ? `<ul class="ug-mails">${ugMailsFuer(a.r).slice(0, 3).map(m => `<li class="${m.status === 'Fehler' ? 'nicht' : m.status === 'Gesendet' ? 'ok' : ''}">${_esc(_ugMailStand(m))}</li>`).join('')}</ul>` : ''}
      <p class="ug-gelesen" id="ug-gelesen" role="status"></p>
      <p class="ug-ausland" id="ug-ausland"></p>
      ${phase === 'pflicht' ? '' : `
      <div class="ug-wahl" role="radiogroup" aria-label="Einschätzung">
        <button type="button" class="ug-opt" data-ug-v="ueber" role="radio">
          <strong>Vermutlich über 800.000 €</strong>
          <span>${phase === 'grenze' ? 'Vorlage Variante 1: Rücksendung der Rechnung' : 'Größerer Lieferant, Konzern, bekannte Marke'}</span>
        </button>
        <button type="button" class="ug-opt" data-ug-v="bis" role="radio">
          <strong>Vermutlich bis 800.000 €</strong>
          <span>${phase === 'grenze' ? 'Vorlage Variante 2: Akzeptanz der Rechnung' : 'Handwerker, kleiner Händler, Einzelunternehmen'}</span>
        </button>
      </div>`}
      ${e ? `<p class="ug-bisher">Bisher: ${_esc(_UG_LABEL[e.vermutung] || e.vermutung)}, eingeschätzt von ${_esc(e.vonName || e.von)} am ${_esc(_monDate(e.am))}${e.rechnung ? ' (Rechnung ' + _esc(e.rechnung) + ')' : ''}.</p>` : ''}
      <p class="ug-folge" id="ug-folge"></p>
      <div id="ug-vorlage-wrap" style="display:none;">
        <label class="ug-lbl">Betreff<input id="ug-betreff"></label>
        <label class="ug-lbl">Mailtext<textarea id="ug-text" rows="11"></textarea></label>
      </div>
      <p class="ug-hinweis">Kleinbetragsrechnungen bis 250 € brutto und Rechnungen von Kleinunternehmern (§ 19 UStG) sind ausgenommen, dafür ist keine Mail nötig.</p>
      ${ugVersandAktiv() || UG.versandOhne.includes(a.r.werk) ? '' : `<p class="ug-hinweis ug-versandstart">Der Versand aus dem Werks-Postfach startet am ${_esc(_monDate(UG.versandAb))}. Bis dahin die Einschätzung speichern oder die Mail selbst in Outlook öffnen.</p>`}
      <p class="ug-meldung" id="ug-meldung" role="status"></p>
      <div class="ug-aktionen">
        <button type="button" class="ug-sek" data-ug-kopie disabled>Text kopieren</button>
        ${a.kannSenden
          ? `<button type="button" class="ug-sek" data-ug-mail disabled>In Outlook öffnen</button>
             ${phase === 'pflicht' ? '' : '<button type="button" class="ug-sek" data-ug-nur disabled>Nur speichern</button>'}
             <button type="button" class="ug-prim" data-ug-senden disabled>${phase === 'pflicht' ? 'Senden' : 'Speichern und senden'}</button>`
          : `${phase === 'pflicht' ? '' : '<button type="button" class="ug-sek" data-ug-nur disabled>Nur speichern</button>'}
             <button type="button" class="ug-prim" data-ug-mail disabled>${phase === 'pflicht' ? 'In Outlook öffnen' : 'Speichern und Mail öffnen'}</button>`}
      </div>
    </form>`;

  dlg.querySelectorAll('[data-ug-v]').forEach(b => b.addEventListener('click', () => {
    a.vermutung = b.getAttribute('data-ug-v');
    _ugWahlZeigen();
    _ugVorlageNeu();
  }));
  const feld = (id, key, nachher) => dlg.querySelector('#' + id).addEventListener('input', ev => {
    a[key] = ev.target.value;
    a.bearbeitet[key] = true;
    nachher();
  });
  feld('ug-name', 'name', () => {
    // Anderer Lieferant gewählt: dessen gemerkte Adresse übernehmen, solange niemand „An“ geändert hat
    const l = _ug.daten.lieferanten[ugKey(a.name)];
    if (!a.bearbeitet.an && l && l.mail && l.mail !== a.an) {
      a.an = l.mail; a.anQuelle = 'gemerkt';
      dlg.querySelector('#ug-an').value = a.an;
    }
    _ugSiegel();
    _ugAuslandZeigen();
    _ugKnoepfe();
  });
  feld('ug-nr', 'nr', _ugVorlageNeu);
  feld('ug-datum', 'datum', _ugVorlageNeu);
  feld('ug-an', 'an', _ugKnoepfe);
  feld('ug-betrag', 'betrag', _ugKleinZeigen);
  // Ein anderes Rechnungsjahr kann die Regel ändern: dann neu aufbauen
  dlg.querySelector('#ug-datum').addEventListener('change', () => {
    const iso = _ugIso(a.datum);
    if (iso && ugPhase(iso) !== a.phase) { a.phase = ugPhase(iso); _ugRender(); }
  });
  dlg.querySelector('[data-ug-zu]').addEventListener('click', () => dlg.close());
  if (a.wechsel && typeof bhReiterBinden === 'function') bhReiterBinden(dlg, a.r, a.wechsel, 'ug');
  dlg.querySelector('#ug-siegel').addEventListener('click', ev => {
    if (ev.target.closest('[data-ug-bestaetigen]')) _ugBestaetigenKlick();
  });
  dlg.querySelector('#ug-klein').addEventListener('click', ev => {
    const k = ev.target.closest('[data-ug-klein]');
    if (k) _ugKleinKlick(k.getAttribute('data-ug-klein') === 'an');
  });
  dlg.querySelector('#ug-ausland').addEventListener('click', ev => {
    const k = ev.target.closest('[data-ug-ausland]');
    if (k) _ugAuslandKlick(k.getAttribute('data-ug-ausland'));
  });
  dlg.querySelector('[data-ug-kopie]').addEventListener('click', _ugKopieren);
  const nur = dlg.querySelector('[data-ug-nur]');
  if (nur) nur.addEventListener('click', () => _ugAbschliessen('nur'));
  dlg.querySelector('[data-ug-mail]').addEventListener('click', () => _ugAbschliessen('outlook'));
  const senden = dlg.querySelector('[data-ug-senden]');
  if (senden) senden.addEventListener('click', () => _ugAbschliessen('senden'));

  _ugGelesenZeigen();
  _ugWahlZeigen();
  _ugVorlageNeu();
  _ugSiegel();
  _ugKleinZeigen();
  _ugAuslandZeigen();
}

/**
 * Neben „Lieferant“: grünes Siegel, wenn die Kreditorenbuchhaltung den Lieferanten mit
 * diesem Namen schon geprüft und bestätigt hat, sonst der Knopf „Bestätigen“.
 */
function _ugSiegel() {
  const el = document.getElementById('ug-siegel');
  const feld = document.getElementById('ug-name');
  if (!el || !feld) return;
  const name = feld.value.trim();
  const l = _ug.daten.lieferanten[ugKey(name)];
  if (l && l.bestaetigtAm) {
    const tip = `Geprüft und bestätigt von ${l.bestaetigtVonName || l.bestaetigtVon || '?'} am ${_monDate(l.bestaetigtAm)}`;
    el.innerHTML = `<span class="ug-siegel" title="${_esc(tip)}">✓ Bestätigt</span>`;
    return;
  }
  if (_ug.fehler === UG_KEIN_ZUGRIFF) {
    el.innerHTML = '<span class="ug-hinweis" title="Dieses Konto sieht den Ordner Dokumente/Monitoring nicht. Die IT muss dort „Mitwirken“ vergeben.">Bestätigen nicht möglich</span>';
    return;
  }
  el.innerHTML = ugKey(name)
    ? '<button type="button" class="ug-bestaetigen" data-ug-bestaetigen title="Name und USt-IdNr. geprüft: Lieferant bestätigen und für weitere Rechnungen merken">Bestätigen</button>'
    : '';
}

/** Ein Klick: Lieferant mit dem Namen im Feld bestätigen und merken, danach Siegel zeigen. */
async function _ugBestaetigenKlick() {
  const a = _ugAktuell;
  const dlg = document.getElementById('ug-dialog');
  const knopf = dlg.querySelector('[data-ug-bestaetigen]');
  const name = dlg.querySelector('#ug-name').value.trim();
  if (!knopf || !ugKey(name)) return;
  knopf.disabled = true;
  knopf.textContent = 'Wird bestätigt…';
  try {
    await ugBestaetigen(a.r, name, { vat: a.vat });
    _ugMeldung(`${name} ist geprüft und bestätigt.`, 'ok');
    if (typeof a.onGespeichert === 'function') a.onGespeichert();
  } catch (e) {
    _ugMeldung(e.message || String(e), 'nicht');
  }
  if (_ugAktuell === a) _ugSiegel();
}

/** Betrag als Text im deutschen Format ('' ohne Betrag). */
function _ugBetragText(v) {
  return v == null || isNaN(v) ? '' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Eingabe „1.234,56“, „120,00 €“ oder „99.5“ als Zahl (null, wenn es keine ist). */
function _ugBetragZahl(s) {
  let t = String(s || '').replace(/€|EUR|\s/gi, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return isFinite(n) ? n : null;
}

/**
 * Neben „Betrag brutto“: grünes Siegel, wenn der Kleinbetrag an dieser Rechnung bestätigt ist
 * (mit ✕ zum Zurücknehmen), sonst bei höchstens 250 € der Knopf „Kleinbetrag bestätigen“.
 */
function _ugKleinZeigen() {
  const a = _ugAktuell;
  const el = document.getElementById('ug-klein');
  if (!el || !a) return;
  const k = ugKleinBestaetigt(a.r);
  if (k) {
    const tip = `Kleinbetrag bestätigt von ${k.vonName || k.von || '?'} am ${_monDate(k.am)}`;
    el.innerHTML = `<span class="ug-siegel" title="${_esc(tip)}">✓ Kleinbetrag</span>`
      + '<button type="button" class="ug-weg" data-ug-klein="weg" title="Bestätigung als Kleinbetrag zurücknehmen" aria-label="Kleinbetrag zurücknehmen">✕</button>';
    return;
  }
  const n = _ugBetragZahl(a.betrag);
  el.innerHTML = n != null && Math.abs(n) <= UG.kleinbetrag && _ug.fehler !== UG_KEIN_ZUGRIFF
    ? '<button type="button" class="ug-bestaetigen" data-ug-klein="an" title="Betrag geprüft: Kleinbetragsrechnung bis 250 € brutto, keine Einschätzung und keine Mail nötig">Kleinbetrag bestätigen</button>'
    : '';
}

async function _ugKleinKlick(an) {
  const a = _ugAktuell;
  const knopf = document.querySelector('#ug-klein [data-ug-klein]');
  if (!an && !window.confirm('Bestätigung als Kleinbetrag zurücknehmen?')) return;
  if (knopf) knopf.disabled = true;
  try {
    await ugRechnungSetzen(a.r, 'klein', an ? { betrag: _ugBetragZahl(a.betrag) } : null);
    const nrFehler = an ? await _ugNummerMit(a) : '';
    _ugMeldung((an ? 'Als Kleinbetrag bestätigt. Für diese Rechnung ist keine Einschätzung und keine Mail nötig.'
      : 'Bestätigung als Kleinbetrag zurückgenommen.') + (nrFehler ? ` Gespeichert wurde aber ${nrFehler}.` : ''), nrFehler ? 'nicht' : 'ok');
    if (typeof a.onGespeichert === 'function') a.onGespeichert();
  } catch (e) {
    _ugMeldung(e.message || String(e), 'nicht');
  }
  if (_ugAktuell === a) { _ugKleinZeigen(); _ugGelesenZeigen(); }
}

/**
 * Lieferant im Ausland: bestätigt (mit „Zurücknehmen“), aus dem PDF erkannt (mit „Ausland
 * bestätigen“) oder nur die Frage mit dem Knopf, falls das Lesen nichts gefunden hat.
 */
function _ugAuslandZeigen() {
  const a = _ugAktuell;
  const el = document.getElementById('ug-ausland');
  if (!el || !a) return;
  const name = (document.getElementById('ug-name') || {}).value || a.name;
  const l = _ug.daten.lieferanten[ugKey(name)];
  const knopf = (wert, text, tip) => `<button type="button" class="ug-bestaetigen" data-ug-ausland="${wert}" title="${_esc(tip)}">${text}</button>`;
  if (l && l.ausland) {
    const x = l.ausland;
    const wer = `${x.landName ? ' (' + x.landName + ')' : ''}, bestätigt von ${x.vonName || x.von || '?'} am ${_monDate(x.am)}`;
    // Name passt, die Rechnung gehört aber noch nicht zu diesem Lieferanten (Name aus dem PDF gelesen)
    if (!ugAusland(a.r)) {
      el.className = 'ug-ausland warn';
      el.innerHTML = _esc(`${l.name} ist als Lieferant ohne Sitz in Deutschland gemerkt${wer}. Gehört die Rechnung zu ihm, ist keine Einschätzung und keine Mail nötig. `)
        + knopf('zuordnen', 'Rechnung zuordnen', 'Lieferant geprüft: Rechnung diesem Lieferanten zuordnen und ihn bestätigen');
      return;
    }
    el.className = 'ug-ausland ok';
    el.innerHTML = _esc(`✓ Lieferant ohne Sitz in Deutschland${wer}. Keine E-Rechnungspflicht, keine Einschätzung und keine Mail nötig. `)
      + knopf('weg', 'Zurücknehmen', 'Bestätigung „Ausland“ für diesen Lieferanten zurücknehmen');
    return;
  }
  const kannBestaetigen = !!ugKey(name) && _ug.fehler !== UG_KEIN_ZUGRIFF;
  const g = a.gelesen && a.gelesen.ausland;
  const regel = 'Ohne Sitz und ohne beteiligte Betriebsstätte in Deutschland gilt keine E-Rechnungspflicht.';
  if (g) {
    el.className = 'ug-ausland warn';
    el.innerHTML = _esc(g.sicher
      ? `Der Lieferant sitzt vermutlich nicht in Deutschland (${g.gruende.join(', ')}). ${regel} `
      : `Hinweis auf einen Lieferanten in ${g.landName} (${g.gruende.join(', ')}), dagegen spricht ${g.dagegen.join(', ')}. Bitte prüfen. ${regel} `)
      + (kannBestaetigen ? knopf('an', 'Ausland bestätigen', 'Geprüft: Lieferant ohne Sitz in Deutschland, für weitere Rechnungen merken') : '');
    return;
  }
  el.className = 'ug-ausland';
  el.innerHTML = kannBestaetigen
    ? 'Lieferant ohne Sitz in Deutschland? ' + knopf('an', 'Ausland bestätigen', 'Geprüft: Lieferant ohne Sitz in Deutschland, für weitere Rechnungen merken')
    : '';
}

/** modus: 'an' (bestätigen), 'weg' (zurücknehmen) oder 'zuordnen' (Rechnung dem gemerkten Lieferanten zuordnen). */
async function _ugAuslandKlick(modus) {
  const a = _ugAktuell;
  const name = document.getElementById('ug-name').value.trim();
  const l = _ug.daten.lieferanten[ugKey(name)];
  if (modus === 'weg' && !window.confirm(`Bestätigung „Ausland“ für ${(l && l.name) || name} zurücknehmen?`)) return;
  const g = (a.gelesen && a.gelesen.ausland) || {};
  document.querySelectorAll('#ug-ausland [data-ug-ausland]').forEach(b => { b.disabled = true; });
  try {
    if (modus === 'zuordnen') await ugBestaetigen(a.r, l.name, { vat: a.vat });
    else await ugAuslandSetzen(a.r, (l && l.name) || name, modus === 'an' ? { land: g.land, landName: g.landName, gruende: g.gruende || ['von Hand'] } : null, { vat: a.vat });
    const nrFehler = modus === 'weg' ? '' : await _ugNummerMit(a);
    _ugMeldung((modus === 'weg' ? `Bestätigung „Ausland“ für ${name} zurückgenommen.`
      : `${name} ist als Lieferant ohne Sitz in Deutschland gemerkt. Keine Einschätzung und keine Mail nötig.`)
      + (nrFehler ? ` Gespeichert wurde aber ${nrFehler}.` : ''), nrFehler ? 'nicht' : 'ok');
    if (typeof a.onGespeichert === 'function') a.onGespeichert();
  } catch (e) {
    _ugMeldung(e.message || String(e), 'nicht');
  }
  if (_ugAktuell === a) { _ugSiegel(); _ugAuslandZeigen(); }
}

/**
 * Lieferant, USt-IdNr., Nummer, Datum, Betrag und Hinweise auf einen Sitz im Ausland aus
 * dem PDF lesen (js/lieferant.js). Nur bei einem PDF, und wenn etwas fehlt oder noch keine
 * Ausnahme bestätigt ist. Was jemand schon selbst eingetragen hat, bleibt stehen.
 */
async function _ugAusRechnungLesen(r) {
  const a = _ugAktuell;
  const fehlt = !r.steller || !r.ustid || r.nummerAusDatei || !r.datumAusRechnung || r.brutto == null || !a.an
    || !(ugAusland(r) || ugKleinBestaetigt(r));
  if (!fehlt || r.ext !== 'pdf' || !r.listId || !r.itemId || !_ug.siteId
      || typeof textAusPdf !== 'function' || typeof lieferantAusText !== 'function' || !window.pdfjsLib) return;
  a.lesen = 'laeuft';
  _ugGelesenZeigen();
  try {
    const token = await acquireToken(SP.scopes);
    if (!token) throw new Error('nicht angemeldet');
    const resp = await fetch(`${SP.graphBase}/sites/${_ug.siteId}/lists/${r.listId}/items/${r.itemId}/driveItem/content`,
      { headers: { 'Authorization': `Bearer ${token}` } });
    if (!resp.ok) throw new Error(`Datei (${resp.status})`);
    const puffer = await resp.arrayBuffer();
    // Kopie übergeben: pdf.js gibt den Puffer an seinen Worker ab, die Texterkennung braucht ihn noch
    let l = lieferantAusText(await textAusPdf(puffer.slice(0)), { werk: r.werk });
    if (_ugAktuell !== a) return;                      // Dialog inzwischen zu oder andere Rechnung
    // Scan, den der Eingang schon gelesen hat: Die Werte stehen im Dialog, nicht noch einmal erkennen
    if (!l.lesbar && (r.steller || r.ustid || r.brutto != null)) {
      a.lesen = '';
      _ugGelesenZeigen();
      return;
    }
    // Scan ohne Text: Texterkennung (Tesseract wie im Konverter) über die ersten zwei Seiten
    if (!l.lesbar && typeof ocrCollectItems === 'function' && typeof Tesseract !== 'undefined' && typeof textAusItems === 'function') {
      a.lesen = 'ocr';
      a.ocrStand = '';
      _ugGelesenZeigen();
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(puffer) }).promise;
      const items = await ocrCollectItems(doc, p => {
        if (_ugAktuell !== a) return;
        a.ocrStand = `Seite ${p.page} von ${p.total}${p.status === 'recognizing text' ? ', ' + Math.round(p.progress * 100) + ' %' : ''}`;
        _ugGelesenZeigen();
      }, { maxSeiten: 2 });
      if (_ugAktuell !== a) return;
      l = Object.assign(lieferantAusText(textAusItems(items), { werk: r.werk }), { ocr: true });
    }
    a.gelesen = l;
    a.lesen = l.lesbar ? 'fertig' : 'scan';
    if (!l.lesbar) { _ugGelesenZeigen(); return; }
    const vorher = a.phase;
    if (l.name && !a.bearbeitet.name && !r.steller) a.name = l.name;
    if (l.vat && !a.vat) a.vat = l.vat;
    if (!a.an && !a.bearbeitet.an) {
      // gemerkte Adresse des gelesenen Lieferanten vor der Adresse aus dem PDF
      const gemerkt = (_ug.daten.lieferanten[ugKey(a.name)] || {}).mail;
      if (gemerkt) { a.an = gemerkt; a.anQuelle = 'gemerkt'; }
      else if (l.mail) { a.an = l.mail; a.anQuelle = 'pdf'; }
    }
    if (l.nummer && !a.bearbeitet.nr && r.nummerAusDatei) a.nr = l.nummer;
    if (l.datum && !a.bearbeitet.datum && !r.datumAusRechnung) { a.datum = _monDate(l.datum); a.phase = ugPhase(l.datum); }
    if (l.brutto != null && !a.bearbeitet.betrag && !a.betrag) a.betrag = _ugBetragText(l.brutto);
    if (l.kleinunternehmer && !a.vermutung) a.vermutung = 'bis';
    if (a.phase !== vorher) { _ugRender(); return; }
    const dlg = document.getElementById('ug-dialog');
    const setze = (id, v) => { const el = dlg.querySelector('#' + id); if (el) el.value = v; };
    setze('ug-name', a.name); setze('ug-nr', a.nr); setze('ug-datum', a.datum); setze('ug-an', a.an); setze('ug-betrag', a.betrag);
    _ugSiegel();
    _ugKleinZeigen();
    _ugAuslandZeigen();
    const stand = dlg.querySelector('#ug-mailstand');
    if (stand) stand.textContent = _ugMailstand(a);
    _ugGelesenZeigen();
    _ugWahlZeigen();
    _ugVorlageNeu();
  } catch (e) {
    if (_ugAktuell !== a) return;
    a.lesen = 'fehler';
    a.lesenFehler = e.message || String(e);
    _ugGelesenZeigen();
  }
}

function _ugGelesenZeigen() {
  const a = _ugAktuell;
  const el = document.getElementById('ug-gelesen');
  if (!el) return;
  el.className = 'ug-gelesen';
  if (a.lesen === 'laeuft') { el.textContent = 'Rechnung wird gelesen…'; return; }
  if (a.lesen === 'ocr') {
    el.textContent = `Die Rechnung ist ein Scan. Texterkennung läuft${a.ocrStand ? ' (' + a.ocrStand + ')' : ''}, das dauert einige Sekunden…`;
    return;
  }
  if (a.lesen === 'scan') { el.textContent = 'Die Rechnung ist ein Scan ohne Text. Bitte den Lieferanten selbst eintragen.'; return; }
  if (a.lesen === 'fehler') { el.textContent = `Rechnung konnte nicht gelesen werden (${a.lesenFehler}). Bitte den Lieferanten selbst eintragen.`; return; }
  const l = a.gelesen;
  if (a.lesen !== 'fertig' || !l) { el.textContent = a.vat ? `USt-IdNr. ${a.vat}` : ''; return; }
  const teile = [];
  if (l.name) teile.push(l.name);
  if (l.vat) teile.push('USt-IdNr. ' + l.vat);
  if (l.nummer) teile.push('Nr. ' + l.nummer);
  if (l.datum) teile.push('vom ' + _monDate(l.datum));
  if (l.brutto != null) teile.push('Betrag ' + l.brutto.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));
  let text = teile.length
    ? (l.ocr ? 'Per Texterkennung aus dem Scan gelesen, bitte genau prüfen: ' : 'Aus der Rechnung gelesen: ') + teile.join(', ') + '.'
    : 'In der Rechnung war kein Lieferant zu finden. Bitte selbst eintragen.';
  if (l.kleinunternehmer) {
    text += ' Die Rechnung verweist auf § 19 UStG (Kleinunternehmer): keine E-Rechnungspflicht, keine Mail nötig.';
    el.className = 'ug-gelesen ok';
  } else if (l.brutto != null && Math.abs(l.brutto) <= UG.kleinbetrag && !ugKleinBestaetigt(a.r)) {
    text += ' Stimmt der Betrag, ist es ein Kleinbetrag bis 250 €: bitte am Betrag bestätigen, dann ist keine Mail nötig.';
    el.className = 'ug-gelesen ok';
  }
  el.textContent = text;
}

function _ugWahlZeigen() {
  document.querySelectorAll('#ug-dialog [data-ug-v]').forEach(b => {
    const an = b.getAttribute('data-ug-v') === _ugAktuell.vermutung;
    b.classList.toggle('an', an);
    b.setAttribute('aria-checked', an ? 'true' : 'false');
  });
}

function _ugVorlageNeu() {
  const a = _ugAktuell;
  const dlg = document.getElementById('ug-dialog');
  const wrap = dlg.querySelector('#ug-vorlage-wrap');
  const folgeEl = dlg.querySelector('#ug-folge');
  if (a.phase !== 'pflicht' && !a.vermutung) {
    wrap.style.display = 'none';
    folgeEl.textContent = '';
    _ugKnoepfe();
    return;
  }
  const folge = ugFolge(a.vermutung, a.phase);
  folgeEl.textContent = folge.folge;
  folgeEl.className = 'ug-folge ' + (folge.zulaessig ? 'ok' : 'nicht');
  const datum = dlg.querySelector('#ug-datum').value.trim();
  const jahr = Number((datum.match(/(\d{4})$/) || [])[1]) || Number(String(a.r.datum || '').slice(0, 4)) || null;
  const v = ugVorlage(folge.vorlage, {
    nummer: dlg.querySelector('#ug-nr').value.trim(), datum, jahr, absender: a.absender,
  });
  dlg.querySelector('#ug-betreff').value = v.betreff;
  dlg.querySelector('#ug-text').value = v.text;
  wrap.style.display = '';
  _ugKnoepfe();
}

function _ugKnoepfe() {
  const a = _ugAktuell;
  const dlg = document.getElementById('ug-dialog');
  const hatName = !!ugKey(dlg.querySelector('#ug-name').value);
  const hatWahl = a.phase === 'pflicht' || !!a.vermutung;
  dlg.querySelector('[data-ug-kopie]').disabled = !hatWahl;
  const nur = dlg.querySelector('[data-ug-nur]');
  if (nur) nur.disabled = !(hatWahl && hatName);
  const nameOk = hatName || a.phase === 'pflicht';
  dlg.querySelector('[data-ug-mail]').disabled = !(hatWahl && nameOk);
  const senden = dlg.querySelector('[data-ug-senden]');
  if (senden) senden.disabled = !(hatWahl && nameOk && ugMailOk(a.an));
}

function _ugMeldung(text, art) {
  const el = document.getElementById('ug-meldung');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'ug-meldung' + (art ? ' ' + art : '');
}

async function _ugKopieren() {
  const dlg = document.getElementById('ug-dialog');
  const t = 'Betreff: ' + dlg.querySelector('#ug-betreff').value + _UG_NL + _UG_NL + dlg.querySelector('#ug-text').value;
  try { await navigator.clipboard.writeText(t); _ugMeldung('Text kopiert.', 'ok'); }
  catch (e) { _ugMeldung('Kopieren nicht möglich, bitte den Text markieren und kopieren.', 'nicht'); }
}

function _ugMailOeffnen() {
  const dlg = document.getElementById('ug-dialog');
  const crlf = String.fromCharCode(13, 10);
  const text = dlg.querySelector('#ug-text').value.split(_UG_NL).join(crlf);
  const an = ugMailOk(_ugAktuell.an) ? encodeURIComponent(_ugAktuell.an.trim()) : '';
  window.location.href = 'mailto:' + an + '?subject=' + encodeURIComponent(dlg.querySelector('#ug-betreff').value)
    + '&body=' + encodeURIComponent(text);
}

/** Woher die Adresse in „An“ stammt, als Satz für unter das Feld. */
function _ugAnHinweis(a) {
  if (a.bearbeitet.an) return '';
  if (a.anQuelle === 'gemerkt') return ' Die Adresse ist für diesen Lieferanten gemerkt, bitte prüfen.';
  if (a.anQuelle === 'absender') return ' Die Adresse ist der Absender der Rechnungsmail, bitte prüfen.';
  if (a.anQuelle === 'pdf') return a.gelesen && a.gelesen.ocr
    ? ' Die Adresse stammt aus der Texterkennung, bitte genau prüfen.' : ' Die Adresse steht in der Rechnung, bitte prüfen.';
  return '';
}

/** Satz unter „An“: über welches Postfach gesendet wird und woher die Adresse stammt. */
function _ugMailstand(a) {
  return a.kannSenden
    ? `Senden geht aus dem Rechnungspostfach des Werks ${a.r.werk}.${_ugAnHinweis(a)}`
    : 'Der Versand aus dem Werks-Postfach ist hier nicht eingerichtet. Die Mail öffnet sich in Outlook.';
}

/**
 * Rechnungsnummer aus dem Dialog an die Rechnung schreiben (Title der Datei, an der auch
 * „Bearbeiten“ speichert), wenn sie von der angezeigten abweicht. Das ist vor allem die aus
 * dem PDF-Text gelesene oder von Hand korrigierte Nummer statt der aus dem Dateinamen.
 * Gibt true zurück, wenn geschrieben wurde.
 */
async function ugNummerSpeichern(r, nummer) {
  const n = String(nummer || '').trim().slice(0, 255);
  if (!n || n === String(r.nummer || '').trim()) return false;
  const z = r.bhQuelle || r;
  if (!z.listId || !z.itemId || !_ug.siteId) return false;
  const token = await acquireToken(SP.scopes);
  if (!token) throw new Error('Nicht angemeldet.');
  const resp = await fetch(`${SP.graphBase}/sites/${_ug.siteId}/lists/${z.listId}/items/${z.itemId}/fields`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ Title: n }),
  });
  if (!resp.ok) {
    throw new Error(resp.status === 401 || resp.status === 403
      ? `die Rechnungsnummer nicht (keine Schreibrechte auf ERAR_${r.werk})`
      : `die Rechnungsnummer nicht (${resp.status})`);
  }
  // Geladene Daten nachziehen: Zeile, Zieldatei und dieselbe Datei in der Gesamtliste,
  // damit die Nummer auch nach dem nächsten Zusammenfassen stehen bleibt
  const ziele = [r, z];
  if (typeof _monDateien !== 'undefined') {
    const d = _monDateien.find(x => x.listId === z.listId && x.itemId === z.itemId);
    if (d) ziele.push(d);
  }
  ziele.forEach(x => { x.titel = n; x.nummer = n; x.nummerAusDatei = false; });
  return true;
}

/** Nummer mitspeichern, ohne den Rest scheitern zu lassen: '' oder ein Hinweis für die Meldung. */
async function _ugNummerMit(a) {
  try { await ugNummerSpeichern(a.r, a.nr); return ''; } catch (e) { return e.message || String(e); }
}

/**
 * Abschließen: 'nur' speichert die Einschätzung, 'outlook' speichert und öffnet
 * die Mail in Outlook, 'senden' speichert und legt einen Mailauftrag an, den der
 * Flow aus dem Werks-Postfach verschickt. Ab 2028 gibt es nichts zu speichern.
 */
async function _ugAbschliessen(modus) {
  const a = _ugAktuell;
  const dlg = document.getElementById('ug-dialog');
  if (modus === 'senden') {
    const an = String(a.an || '').trim();
    const frueher = ugMailsFuer(a.r).find(m => !UG_MAIL_NICHT.includes(m.status));
    const frage = (frueher ? `Für diese Rechnung gibt es schon eine Mail (${_ugMailStand(frueher)}). ` : '')
      + `Mail an ${an} aus dem Rechnungspostfach des Werks ${a.r.werk} senden?`;
    if (!window.confirm(frage)) return;
  }
  dlg.querySelectorAll('.ug-aktionen button').forEach(b => { b.disabled = true; });
  try {
    if (a.phase !== 'pflicht') {
      _ugMeldung('Wird gespeichert…');
      const sel = dlg.querySelector('#ug-informiert');
      const informiert = modus === 'nur' ? (sel ? sel.value : 'Nein') : 'Ja';
      await ugSpeichern(a.r, dlg.querySelector('#ug-name').value.trim(), a.vermutung, a.vat, a.nr, informiert, a.an);
    }
    const nrFehler = await _ugNummerMit(a);
    if (modus === 'outlook') _ugMailOeffnen();
    if (modus === 'senden') {
      _ugMeldung('Mailauftrag wird angelegt…');
      await ugMailBeauftragen(a.r, {
        an: a.an, betreff: dlg.querySelector('#ug-betreff').value, text: dlg.querySelector('#ug-text').value,
        vorlage: ugFolge(a.vermutung, a.phase).vorlage, nummer: a.nr, lieferant: dlg.querySelector('#ug-name').value.trim(),
      });
    }
    if (nrFehler) {
      _ugMeldung(`Gespeichert, aber ${nrFehler}.`, 'nicht');
      _ugKnoepfe();
      if (typeof a.onGespeichert === 'function') a.onGespeichert();
      return;
    }
    dlg.close();
    if (typeof a.onGespeichert === 'function') a.onGespeichert();
  } catch (e) {
    _ugMeldung(e.message || String(e), 'nicht');
    _ugKnoepfe();
    if (modus === 'outlook' && /Schreibrechte/.test(e.message || '')) _ugMailOeffnen();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { UG, UG_MAIL_ART, ugVat, ugVersandAktiv, ugKannSenden, _ugMailStand, ugKey, ugRechnungKey, ugMailKey, ugPhase, ugSonstige, ugKleinbetrag, ugKleinVermutet, ugSummenStimmig, ugOffeneLieferanten,
    ugSammelSetzen, ugSammelKlein, ugBraucht, ugDialogMoeglich, ugZelle, ugFolge, ugVorlage,
    ugMailOk, ugMailHtml, ugInformiert, ugSpeichern, ugBestaetigen, ugLieferantFuer, ugLieferantMerken, ugLieferantName,
    ugMitXml, ugFuer, ugLaden, ugKleinBestaetigt, ugAusland, ugGeprueft, ugRechnungSetzen, ugAuslandSetzen, ugNummerSpeichern,
    _ugBetragZahl, _ugBetragText, _ugAbsenderOk, _ugAbsenderWahl, _ug };
}
