/**
 * Bearbeitung von Eingangsrechnungen im Monitoring
 * ================================================
 * Ersetzt die Eingangsrechnungsliste auf gruppe_wgc: Die Buchhaltung pflegt
 * Varialnummer, Kontierung, Bestellnummer, Bearbeitungsstatus, Genehmigt,
 * GF gesehen und Notiz direkt an der Rechnung in ERAR_<Werk> und fordert von hier
 * die Genehmigung an.
 *
 * Genehmigung: Der Dialog setzt an der Datei GenehmigungAnfordern = Ja, dazu
 * Genehmiger, Kommentar, wer angefordert hat und an wen nach der Genehmigung die
 * Info an den Einkauf geht. Der Flow „Genehmigung <Werk>“ reagiert auf den
 * Haken, setzt ihn zurück und schreibt das Ergebnis (Genehmigt, Genehmigt von/am,
 * Genehmigungskommentar). Kein Flow-Link in der Webseite, Rechte regelt SharePoint.
 *
 * Geschrieben wird an EINE Datei je Rechnung (bhZiel): das Original-PDF, bei einer
 * XRechnung das lesbare PDF. Diese Datei bekommt der Genehmiger als Anhang.
 *
 * Die Vorgabe für die abas-Info je Werk liegt in Monitoring/monitoring-einstellungen.json
 * auf der Monitoring-Site, nicht im Code (die Seite ist öffentlich).
 *
 * Spalten: scripts/provision-rechnungsmonitoring.ps1 ($EingangFelder)
 * Flow:    docs/Genehmigung-im-Monitoring.md
 */

// Rechnungsfeld -> interner Spaltenname in ERAR_<Werk>
const BH_FELDER = {
  varial: 'Varialnummer',
  kontierung: 'Kontierung',
  bestellnr: 'Bestellnummer',
  bstatus: 'Bearbeitungsstatus',
  genehmigt: 'Genehmigt',
  genehmigungAn: 'GenehmigungAn',
  genehmigtVon: 'GenehmigtVon',
  genehmigtAm: 'GenehmigtAm',
  kommentar: 'Genehmigungskommentar',
  gfGesehen: 'GFGesehen',
  notiz: 'Notiz',
  anfordern: 'GenehmigungAnfordern',
  anfKommentar: 'AnforderungKommentar',
  angefordertVon: 'AngefordertVon',
  angefordertAm: 'AngefordertAm',
  abasInfoAn: 'AbasInfoAn',
  abasGesendet: 'AbasInfoGesendet',
};
// Zusatzfelder einzelner Werke aus deren alter Eingangsrechnungsliste. Eigene Zuordnung, damit
// das Monitoring die Spalten nur in den Bibliotheken anfragt, in denen es sie gibt.
// SG CNC (Schmiedeberg und Chemnitz) kommt aus derselben alten Liste wie SCH.
const BH_ZUSATZ_SCH = { kreditorennr: 'Kreditorennummer', gpName: 'GPName', zahlungZum: 'ZahlungZum' };
const BH_ZUSATZ = { SCH: BH_ZUSATZ_SCH, CNCSG: BH_ZUSATZ_SCH, CNCCH: BH_ZUSATZ_SCH };
const BH_DATUMSFELDER = ['zahlungZum'];
const BH_ALLE = Object.assign({}, BH_FELDER, ...Object.values(BH_ZUSATZ));
const BH_BOOL = ['gfGesehen', 'anfordern', 'abasGesendet'];
// Was die Buchhaltung im Dialog selbst ändert (der Rest kommt aus Anforderung und Flow)
const BH_MANUELL = ['varial', 'kontierung', 'bestellnr', 'bstatus', 'genehmigt', 'gfGesehen', 'notiz', 'kreditorennr', 'gpName', 'zahlungZum'];
const BH_AUSWAHL = ['bstatus', 'genehmigt'];

// Werte wie in der alten Liste (Genehmigt 1:1, Status: die seit 04/2026 genutzten)
const BH_STATUS = ['Offen', 'In Genehmigung', 'Vorkasse&BE-Obligo', 'Vorkasse erfaßt', 'Keine RG',
  'Gebucht (m. Prüfg rechn & Stammd)', 'Mahnung', 'In Klärung', 'KOPIE'];
const BH_GENEHMIGT = ['Ja', 'Nein', 'Abgelehnt', 'In Prüfung', 'Keine Rechnung', 'Vertrag', 'bezahlt', 'Verkauf', 'XML'];

// SCH, SHB und WGC arbeiten mit der Statusliste der alten Eingangsrechnungsliste. In allen
// anderen Werken markieren die Kolleginnen und Kollegen Mahnungen, Zahlungsavise und
// Informationen (keine Rechnung, Zahlungsavis seit 10.12.2026). Ohne Bearbeiten im Monitoring geht das über den Knopf „Status“, mit Bearbeiten im
// Dialog. Gespeichert wird beides in Bearbeitungsstatus (seit 23.11.2026).
const BH_STATUS_KLASSISCH = ['SCH', 'CNCSG', 'CNCCH', 'SHB', 'WGC'];
const BH_MARKIERUNG = ['Mahnung', 'Zahlungsavis', 'Information'];
// Weitere Statuswerte einzelner Werke. SCH: „KZ Fibu“ der alten Liste (gebucht, gesperrt)
const BH_STATUS_ZUSATZ = { SCH: ['Gebucht', 'Gesperrt'], CNCSG: ['Gebucht', 'Gesperrt'], CNCCH: ['Gebucht', 'Gesperrt'] };

/** Zusatzfelder eines Werks (Rechnungsfeld -> Spalte), leer = keine. */
function bhZusatz(werk) {
  return BH_ZUSATZ[String(werk || '').toUpperCase()] || {};
}

/** Datum einer Datumsspalte als JJJJ-MM-TT in Ortszeit, '' wenn leer. */
function bhTag(v) {
  const d = v ? new Date(v) : null;
  if (!d || isNaN(d)) return '';
  const zwei = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

/** Darf man im Werk Mahnungen und Informationen markieren (alle außer SCH, SHB, WGC)? */
function bhMarkierenAn(werk) {
  const w = String(werk || '').toUpperCase();
  return !!w && !BH_STATUS_KLASSISCH.includes(w);
}

/** Statuswerte im Bearbeiten-Dialog: die alte Liste, außerhalb von SCH, SHB und WGC mit „Zahlungsavis“ und „Information“. */
function bhStatusWerte(werk) {
  if (!bhMarkierenAn(werk)) return BH_STATUS.concat(BH_STATUS_ZUSATZ[String(werk || '').toUpperCase()] || []);
  const i = BH_STATUS.indexOf('Mahnung');
  return BH_STATUS.slice(0, i + 1).concat('Zahlungsavis', 'Information', BH_STATUS.slice(i + 1));
}

/** Mahnung, Zahlungsavis oder Information aus dem Bearbeitungsstatus, sonst ''. */
function bhMarkierung(bstatus) {
  return BH_MARKIERUNG.includes(bstatus) ? bstatus : '';
}

const BH_EINSTELLUNGEN = 'Monitoring/monitoring-einstellungen.json';

const _bh = { siteId: null, einst: { version: 1, werke: {} }, einstItemId: null, einstETag: null, einstFehler: '' };
let _bhAktuell = null;

function _bhBool(v) {
  return v === true || v === 1 || String(v).toLowerCase() === 'true' || String(v) === '1';
}

/** SharePoint-Felder einer Datei -> Bearbeitungsfelder (leer = '' bzw. null). */
function bhAusFeldern(f) {
  const o = {};
  for (const [k, name] of Object.entries(BH_ALLE)) {
    const v = f ? f[name] : null;
    o[k] = BH_BOOL.includes(k) ? (v == null || v === '' ? null : _bhBool(v))
      : BH_DATUMSFELDER.includes(k) ? bhTag(v) : (v == null ? '' : String(v));
  }
  return o;
}

/** Die Datei, an die geschrieben wird: Original-PDF, sonst lesbares PDF, sonst Original. */
function bhZiel(arr) {
  return arr.find(r => !r.sidecar && r.ext === 'pdf')
    || arr.find(r => r.sidecar === 'lesbar')
    || arr.find(r => !r.sidecar)
    || arr[0];
}

/** Werte der Rechnung: zuerst die Zieldatei, Lücken aus den anderen Dateien. */
function bhZusammen(arr, ziel) {
  const reihe = [ziel].concat(arr.filter(r => r !== ziel));
  const o = {};
  for (const k of Object.keys(BH_ALLE)) {
    const q = reihe.find(r => r.bh && r.bh[k] !== '' && r.bh[k] != null);
    o[k] = q ? q.bh[k] : (BH_BOOL.includes(k) ? null : '');
  }
  return o;
}

/** Eine oder mehrere Adressen (; oder ,) prüfen und als „a@x.de; b@y.de“ liefern, sonst ''. */
function bhMails(s) {
  const teile = String(s || '').split(/[;,]/).map(t => t.trim()).filter(Boolean);
  if (!teile.length || !teile.every(t => /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(t))) return '';
  return teile.join('; ');
}

/** Geänderte Felder aus dem Dialog als PATCH-Inhalt (nur was sich wirklich ändert). */
function bhAenderungen(alt, neu) {
  const out = {};
  for (const k of BH_MANUELL) {
    if (!(k in neu)) continue;
    let a = alt ? alt[k] : null;
    let n = neu[k];
    if (BH_BOOL.includes(k)) {
      if (!!a === !!n) continue;
      out[BH_ALLE[k]] = !!n;
      continue;
    }
    a = a == null ? '' : String(a);
    n = n == null ? '' : String(n).replace(/\s+$/, '');
    if (k !== 'kontierung' && k !== 'notiz') n = n.trim();
    if (a === n) continue;
    // Datum mittags in UTC, damit der Tag in jeder Zeitzone derselbe bleibt
    out[BH_ALLE[k]] = BH_DATUMSFELDER.includes(k) ? (n ? `${n}T12:00:00Z` : null)
      : (n === '' && BH_AUSWAHL.includes(k)) ? null : n;
  }
  return out;
}

/**
 * Kopfdaten der Rechnung für die Datei, an der die Bearbeitung hängt. Bei XML-Rechnungen
 * ist das das lesbare PDF, und dort fehlen Nummer, Lieferant, Beträge und Währung. Der
 * Genehmigungs-Flow liest sie aber von dieser Datei. Geschrieben wird nur, was dort fehlt.
 * @param r     Zeile der Rechnung (Werte aus allen Dateien)
 * @param ziel  Datensatz der Zieldatei (r.bhQuelle)
 */
function bhKopfdaten(r, ziel) {
  if (!r || !ziel || ziel === r || (ziel.listId === r.listId && ziel.itemId === r.itemId)) return {};
  const f = {};
  // Ein Title, der nur der Dateiname ist (nummerAusDatei), zählt als fehlend
  if (r.nummer && (!ziel.titel || ziel.nummerAusDatei) && ziel.titel !== r.nummer) f.Title = String(r.nummer).slice(0, 255);
  if (r.steller && !ziel.steller) f.Rechnungssteller = r.steller;
  if (r.netto != null && ziel.netto == null) f.Nettobetrag = r.netto;
  if (r.brutto != null && ziel.brutto == null) f.Bruttobetrag = r.brutto;
  if (r.waehrungFeld && !ziel.waehrungFeld) f.Waehrung = r.waehrungFeld;
  return f;
}

/**
 * Korrektur von Rechnungsnummer und Lieferant (falsch gelesen aus dem PDF-Text) als Felder
 * für die Zieldatei: Title und Rechnungssteller. Leere Eingaben ändern nichts. merken =
 * Lieferant im Register bestätigen: wenn er geändert ist oder der Haken gesetzt ist.
 * @param alt  { nummer, lieferant } wie im Dialog vorbelegt
 * @param neu  { nummer, lieferant, bestaetigen }
 */
function bhKopfAenderungen(alt, neu) {
  const felder = {};
  const nummer = String(neu.nummer || '').trim();
  const name = String(neu.lieferant || '').trim().replace(/\s+/g, ' ');
  if (nummer && nummer !== String(alt.nummer || '').trim()) felder.Title = nummer.slice(0, 255);
  const merken = !!name && (name !== String(alt.lieferant || '').trim() || !!neu.bestaetigen);
  if (merken) felder.Rechnungssteller = name.slice(0, 255);
  return { felder, merken, name };
}

/** Woher Rechnungsnummer und Lieferant im Dialog stammen, als kurzer Text. */
function bhKopfHinweis(r, p, kannMerken) {
  const teile = [];
  const mitXml = typeof ugMitXml === 'function' ? ugMitXml(r) : p.quelle === 'xml';
  if (r.nummerAusDatei) teile.push('Die Rechnungsnummer ist aus dem Dateinamen abgeleitet.');
  else if (!mitXml) teile.push('Die Rechnungsnummer ist aus dem PDF-Text gelesen.');
  const l = p.eintrag || {};
  const wer = l.bestaetigtVonName || l.bestaetigtVon || '';
  const siegel = p.bestaetigt
    ? ` Geprüft und bestätigt${wer ? ' von ' + wer : ''}${l.bestaetigtAm ? ' am ' + _bhDatum(l.bestaetigtAm) : ''}.` : '';
  if (p.quelle === 'xml') teile.push('Der Lieferant steht so in der E-Rechnung.' + siegel);
  else if (p.quelle === 'rechnung') teile.push('Lieferant an dieser Rechnung eingetragen.' + (siegel || ' Noch nicht bestätigt.'));
  else if (p.quelle === 'register') {
    teile.push(`Lieferant aus dem Register erkannt (über ${l.treffer === 'vat' ? 'die USt-IdNr.' : 'den Namen'}).` + (siegel || ' Noch nicht bestätigt.'));
  } else if (r.steller) teile.push('Lieferant aus dem PDF-Text gelesen, bitte prüfen.');
  else teile.push('Lieferant unbekannt, bitte eintragen.');
  if (kannMerken) teile.push('Ein geänderter Lieferant wird für die nächsten Rechnungen gemerkt.');
  return teile.join(' ');
}

/** Felder für „Genehmigung anfordern“. Der Flow reagiert auf GenehmigungAnfordern = Ja. */
function bhAnforderung(p) {
  const genehmiger = bhMails(p.genehmiger);
  if (!genehmiger) throw new Error('Bitte die Mailadresse des Genehmigers angeben.');
  let abas = '';
  if (p.abasInfo) {
    abas = bhMails(p.abasInfoAn);
    if (!abas) throw new Error('Bitte eine gültige Adresse für die Info an Einkauf angeben.');
  }
  return {
    GenehmigungAnfordern: true,
    GenehmigungAn: genehmiger,
    AnforderungKommentar: String(p.kommentar || '').trim(),
    AbasInfoAn: abas,
    AbasInfoGesendet: false,
    AngefordertVon: String(p.von || ''),
    AngefordertAm: p.jetzt || new Date().toISOString(),
    Genehmigt: 'Nein',
    GenehmigtVon: '',
    Genehmigungskommentar: '',
    Bearbeitungsstatus: 'In Genehmigung',
  };
}

/** Stand der Genehmigung als kurzer Text, '' wenn nie angefordert. */
function bhGenehmigungsStand(b) {
  if (!b) return '';
  if (b.anfordern) return `Angefordert bei ${b.genehmigungAn || '?'}, wartet auf den Flow`;
  if (b.genehmigt === 'Ja' && b.genehmigtVon) return `Genehmigt von ${b.genehmigtVon}${b.genehmigtAm ? ' am ' + _bhDatum(b.genehmigtAm) : ''}`;
  if (b.genehmigt === 'Abgelehnt') return `Abgelehnt${b.genehmigtVon ? ' von ' + b.genehmigtVon : ''}${b.genehmigtAm ? ' am ' + _bhDatum(b.genehmigtAm) : ''}`;
  if (b.genehmigt === 'Nein' && b.genehmigungAn) return `In Genehmigung bei ${b.genehmigungAn}${b.angefordertAm ? ' seit ' + _bhDatum(b.angefordertAm) : ''}`;
  return '';
}

/** Läuft gerade eine Genehmigung (angefordert oder beim Genehmiger)? */
function bhInGenehmigung(b) {
  return !!b && (!!b.anfordern || (b.genehmigt === 'Nein' && !!b.genehmigungAn));
}

/**
 * Status der Bearbeitung für die Anzeige. Ohne Eintrag gilt „Offen“. Automatisch heißt:
 * noch nie von Hand gesetzt (leer) oder „In Genehmigung“ durch „Genehmigung anfordern“.
 * Alles andere hat die Buchhaltung selbst gewählt.
 * @returns {{text:string, auto:boolean, farbe:string}|null}
 */
function bhStatus(b) {
  if (!b) return null;
  const text = b.bstatus || 'Offen';
  const auto = !b.bstatus || (b.bstatus === 'In Genehmigung' && !!b.angefordertAm);
  const farbe = /^Gebucht/.test(text) ? 'gruen'
    : /^(In Klärung|Mahnung|Gesperrt)$/.test(text) ? 'orange'
    : text === 'In Genehmigung' ? 'gelb'
    : /^Vorkasse/.test(text) ? 'blau'
    : 'grau';
  return { text, auto, farbe };
}

/**
 * Status als farbiges Abzeichen: hell = automatisch, kräftig = von Hand gesetzt. In der
 * Tabelle ohne den Zusatz in Klammern, der volle Wert steht im Tooltip.
 */
function bhStatusZelle(b) {
  const s = bhStatus(b);
  if (!s) return '';
  const tip = !s.auto ? 'Von Hand gesetzt'
    : b.bstatus ? 'Automatisch durch „Genehmigung anfordern“' : 'Automatisch: noch nicht von Hand gesetzt';
  const kurz = s.text.replace(/\s*\(.*\)\s*$/, '');
  const titel = kurz === s.text ? tip : `${s.text}. ${tip}`;
  return `<span class="bh-st bh-st-${s.farbe}${s.auto ? ' bh-st-auto' : ''}" title="${_esc(titel)}">${_esc(kurz)}</span>`;
}

/**
 * Zurückgewiesene Rechnungen werden nicht gebucht und deshalb auch nicht genehmigt:
 * kein „Genehmigung anfordern“, keine Anzeige in Spalte, Kennzahl und Details.
 */
function bhOhneGenehmigung(r) {
  return !!r && /zur(?:ü|ue)ckgew/i.test(r.buchung || '');
}

/**
 * Offene Punkte für den Bearbeiten-Dialog, nach dem Prozess „Rechnungseingang“ (BPMN):
 * Dublette und Mahnung nicht buchen, andere IBAN vor der Zahlung klären, Vier-Augen vor dem
 * Buchen. Diese Punkte haben vorher = true: Vor „Genehmigung anfordern“ und „Gebucht“ fragt der
 * Dialog nach. Eine gewöhnliche Rückfrage kommt laut Prozess erst nach der Buchung, und „nicht
 * als geprüft markiert“ ist eine Erinnerung. Beide stehen nur als Hinweis da (vorher = false).
 * Nutzt die Funktionen des Monitorings, wenn sie geladen sind.
 * @returns {{text: string, vorher: boolean}[]}
 */
function bhWarnungen(r) {
  if (!r || r.richtung === 'Ausgang') return [];
  const w = [];
  const punkt = (text, vorher) => w.push({ text, vorher });
  if (r.dublette) punkt('Dublette: ' + (r.dubletteInfo || 'gleiche Rechnungsnummer beim selben Lieferanten') + '. Nicht doppelt buchen.', true);
  if (r.mahnung) punkt('Mahnung oder Zahlungserinnerung, keine Rechnung. Nicht buchen.', true);
  if (r.info) punkt(`Als ${r.avis ? 'Zahlungsavis' : 'Information'} markiert, keine Rechnung. Nicht buchen.`, true);
  if (typeof _monPruefungOffen === 'function' && _monPruefungOffen(r)) {
    punkt('Prüfung nicht gelaufen (Prüfdienst nicht erreichbar). Die IT muss die Prüfung neu anstoßen.', true);
  }
  const offen = r.rueckfrage && !(typeof _monErledigt === 'function' && _monErledigt(r, 'rueckfrage'));
  if (offen && typeof _monBankKlaeren === 'function' && _monBankKlaeren(r)) {
    punkt('Bankverbindung vor der Zahlung klären: Die IBAN im PDF weicht von der XML ab. Beim Lieferanten über eine bekannte Telefonnummer bestätigen.', true);
  } else if (offen) {
    const grund = typeof _monHinweis === 'function' ? _monHinweis(r) : '';
    punkt('Rückfrage an den Lieferanten nach der Buchung stellen' + (grund ? ': ' + grund : '.'), false);
  }
  if (typeof _monGeprueftMoeglich === 'function' && _monGeprueftMoeglich(r) && typeof _monPruefStand === 'function') {
    const stand = _monPruefStand(r);
    if (typeof _monVierAugen === 'function' && _monVierAugen(r) && !stand.fertig) {
      punkt(`Vier-Augen-Prüfung${r.manuellePruefungGrund ? ' (' + r.manuellePruefungGrund + ')' : ''} nicht abgeschlossen, `
        + `${stand.zweite ? 2 : stand.erste ? 1 : 0} von 2 Prüfungen.`, true);
    } else if (!stand.erste) {
      punkt('Noch nicht als geprüft markiert.', false);
    }
  }
  return w;
}

function _bhDatum(iso) {
  const d = (typeof _monTag === 'function' ? _monTag(iso) : String(iso || '')).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('.') : d;
}

/* ── Einstellungen (Vorgabe abas-Info je Werk) ─────────────────────────── */

async function bhLaden(siteId, token) {
  _bh.siteId = siteId;
  _bh.einstFehler = '';
  try {
    const meta = await fetch(`${SP.graphBase}/sites/${siteId}/drive/root:/${BH_EINSTELLUNGEN}?$select=id,eTag`, {
      headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
    });
    // 404 heißt: Datei fehlt oder der Benutzer sieht die Bibliothek Dokumente nicht
    if (meta.status === 404) { _bh.einstFehler = '404'; return; }
    if (!meta.ok) throw new Error(`Einstellungen (${meta.status})`);
    const m = await meta.json();
    const inhalt = await fetch(`${SP.graphBase}/sites/${siteId}/drive/items/${m.id}/content`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!inhalt.ok) throw new Error(`Einstellungen-Inhalt (${inhalt.status})`);
    const d = await inhalt.json();
    _bh.einst = { version: 1, werke: (d && d.werke) || {} };
    _bh.einstItemId = m.id;
    _bh.einstETag = m.eTag;
  } catch (e) {
    _bh.einstFehler = e.message || String(e);
    console.warn('[Bearbeitung] Einstellungen nicht lesbar:', e.message || e);
  }
}

/**
 * Einstellungen eines Werks: { abasInfoAn, spalten: [Spalten-IDs], bearbeiten: true|false }.
 * Fehlt etwas, gilt der Standard (alle Standardspalten, Bearbeiten an).
 */
function bhWerkEinst(werk) {
  return _bh.einst.werke[String(werk || '').toUpperCase()] || {};
}

/** Ist die Bearbeitung (Knopf, Spalten, Genehmigung) für das Werk eingeschaltet? */
function bhBearbeitenAn(werk) {
  return bhWerkEinst(werk).bearbeiten !== false;
}

/** Gibt es den Genehmigungs-Flow des Werks? genehmigungsFlow: false sperrt „Genehmigung anfordern“, sonst bliebe die Anfrage liegen. */
function bhGenehmigungsFlow(werk) {
  return bhWerkEinst(werk).genehmigungsFlow !== false;
}

function bhVorgabeAbas(werk) {
  return bhWerkEinst(werk).abasInfoAn || '';
}

/** Genehmiger zur Schnellwahl im Dialog: [{ name, mail }] aus den Einstellungen des Werks. */
function bhGenehmigerWahl(werk) {
  const liste = bhWerkEinst(werk).genehmiger;
  return Array.isArray(liste) ? liste.filter(g => g && bhMails(g.mail)) : [];
}

/** Adresse an die Liste im Feld anhängen, ohne Doppelte. */
function bhMailErgaenzen(feld, mail) {
  const teile = String(feld || '').split(';').map(t => t.trim()).filter(Boolean);
  if (!teile.some(t => t.toLowerCase() === String(mail).toLowerCase())) teile.push(mail);
  return teile.join('; ');
}

/**
 * Teil der Werk-Einstellungen speichern, für ein Werk oder eine Liste von Werken in einem
 * Schritt (mit If-Match, bei Konflikt neu laden und wiederholen).
 */
async function bhEinstSpeichern(werk, teil) {
  const keys = (Array.isArray(werk) ? werk : [werk]).map(w => String(w || '').toUpperCase());
  for (let versuch = 0; versuch < 2; versuch++) {
    const token = await acquireToken(SP.scopes);
    if (!token) throw new Error('Nicht angemeldet.');
    if (versuch > 0) await bhLaden(_bh.siteId, token);
    const werke = Object.assign({}, _bh.einst.werke);
    keys.forEach(k => { werke[k] = Object.assign({}, werke[k], teil); });
    const neu = { version: 1, werke };
    const url = _bh.einstItemId
      ? `${SP.graphBase}/sites/${_bh.siteId}/drive/items/${_bh.einstItemId}/content`
      : `${SP.graphBase}/sites/${_bh.siteId}/drive/root:/${BH_EINSTELLUNGEN}:/content?@microsoft.graph.conflictBehavior=fail`;
    const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (_bh.einstItemId && _bh.einstETag) headers['If-Match'] = _bh.einstETag;
    const resp = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(neu, null, 2) });
    if (resp.ok) {
      const m = await resp.json();
      _bh.einst = neu; _bh.einstItemId = m.id; _bh.einstETag = m.eTag;
      return;
    }
    if ((resp.status === 412 || resp.status === 409) && versuch === 0) continue;
    throw new Error(`Vorgabe nicht gespeichert (${resp.status}).`);
  }
}

/* ── Schreiben an die Rechnung ─────────────────────────────────────────── */

async function bhSchreiben(r, felder) {
  const z = r.bhQuelle || r;
  const token = await acquireToken(SP.scopes);
  if (!token) throw new Error('Nicht angemeldet.');
  const resp = await fetch(`${SP.graphBase}/sites/${_bh.siteId}/lists/${z.listId}/items/${z.itemId}/fields`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(felder),
  });
  if (resp.ok) return resp.json();
  const text = await resp.text();
  if (resp.status === 401 || resp.status === 403) {
    throw new Error(`Keine Schreibrechte auf ERAR_${r.werk}. Die Buchhaltung braucht dort „Mitwirken“.`);
  }
  if (/not recognized|does not exist|nicht erkannt|existiert nicht/i.test(text)) {
    throw new Error(`In ERAR_${r.werk} fehlen die Spalten für die Bearbeitung. Bitte das Provisionierungsskript ausführen.`);
  }
  if (/record|retention|Datensatz|Aufbewahrung|locked|gesperrt/i.test(text)) {
    throw new Error('Die Aufbewahrungsbezeichnung der Datei erlaubt keine Änderung der Eigenschaften.');
  }
  throw new Error(`Speichern fehlgeschlagen (${resp.status}): ${text.slice(0, 160)}`);
}

// Gespeicherte Felder in den geladenen Daten nachziehen (Zeile und Zieldatei).
function _bhUebernehmen(r, felder) {
  const zurueck = {};
  for (const [k, name] of Object.entries(BH_ALLE)) {
    if (name in felder) zurueck[k] = BH_DATUMSFELDER.includes(k) ? bhTag(felder[name]) : felder[name];
  }
  for (const ziel of [r, r.bhQuelle]) {
    if (!ziel) continue;
    ziel.bh = Object.assign({}, ziel.bh || bhAusFeldern({}));
    for (const [k, v] of Object.entries(zurueck)) ziel.bh[k] = v == null ? (BH_BOOL.includes(k) ? null : '') : v;
  }
}

/* ── Status in Werken ohne Bearbeiten: Mahnung, Zahlungsavis, Information ── */

/**
 * Kleiner Dialog für Werke ohne Bearbeiten im Monitoring (bhMarkierenAn, heute DSO, EIS, EWA,
 * HOL, LEG, ZAI): Die Datei ist keine Rechnung, sondern eine Mahnung, ein Zahlungsavis oder
 * eine Information (Limitbestätigung, Preisinfo). Geschrieben wird Bearbeitungsstatus an der
 * Datei der Rechnung (r.markQuelle, wie bhZiel).
 */
function bhMarkierenOeffnen(r, onGespeichert) {
  const dlg = document.getElementById('bh-dialog');
  if (!dlg || !r || !r.markQuelle) return;
  const jetzt = r.markierung || '';
  const betrag = r.brutto == null ? '' : r.brutto.toLocaleString('de-DE', { style: 'currency', currency: r.waehrung || 'EUR' });
  const partner = typeof _monPartner === 'function' ? _monPartner(r) : (r.steller || '');
  const wahl = [
    ['', 'Kein Status', r.mahnungAuto ? 'Der Name sieht nach Mahnung aus, sie bleibt deshalb als Mahnung markiert.' : 'Normale Rechnung.'],
    ['Mahnung', 'Mahnung', 'Mahnung oder Zahlungserinnerung zu einer Rechnung.'],
    ['Zahlungsavis', 'Zahlungsavis', 'Zahlungsavis oder Zahlungsankündigung, keine Rechnung.'],
    ['Information', 'Information', 'Limitbestätigung, Preis- oder Lieferinfo.'],
  ];
  dlg.innerHTML = `
    <form method="dialog" class="ug-form">
      <div class="ug-kopf">
        <h3>Status ${_esc(r.nummer || '')}</h3>
        <button type="button" class="ug-x" data-bh-zu aria-label="Schließen">✕</button>
      </div>
      <p class="ug-regel">${_esc([partner, betrag, r.werk, typeof _monDate === 'function' ? _monDate(r.datum) : ''].filter(Boolean).join(' · '))}</p>
      ${wahl.map(([wert, text, tipp]) => `<label class="bh-check"><input type="radio" name="bh-mark" value="${_esc(wert)}"${wert === jetzt ? ' checked' : ''}> <strong>${_esc(text)}</strong> <small>${_esc(tipp)}</small></label>`).join('')}
      <p class="ug-hinweis">Mahnungen, Zahlungsavise und Informationen sind keine Rechnung: keine 800k-Einschätzung, keine Dublette, und sie zählen bei „Eingang nicht geprüft“ nicht mehr mit.</p>
      <p class="ug-meldung" id="bh-meldung" role="status"></p>
      <div class="ug-aktionen">
        <button type="button" class="ug-sek" data-bh-zu>Abbrechen</button>
        <button type="button" class="ug-prim" data-bh-mark-speichern>Speichern</button>
      </div>
    </form>`;
  dlg.querySelectorAll('[data-bh-zu]').forEach(x => x.addEventListener('click', () => dlg.close()));
  dlg.querySelector('[data-bh-mark-speichern]').addEventListener('click', async () => {
    const gewaehlt = dlg.querySelector('input[name="bh-mark"]:checked');
    const wert = gewaehlt ? gewaehlt.value : '';
    if (wert === jetzt) { dlg.close(); return; }
    const knopf = dlg.querySelectorAll('.ug-aktionen button');
    knopf.forEach(k => { k.disabled = true; });
    _bhMeldung('Wird gespeichert…');
    try {
      const felder = { [BH_FELDER.bstatus]: wert || null };
      await bhSchreiben({ werk: r.werk, bhQuelle: r.markQuelle }, felder);
      _bhUebernehmen({ bhQuelle: r.markQuelle }, felder);
      dlg.close();
      if (typeof onGespeichert === 'function') onGespeichert();
    } catch (e) {
      _bhMeldung(e.message || String(e), 'nicht');
      knopf.forEach(k => { k.disabled = false; });
    }
  });
  if (dlg.open) return;
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

/* ── Anzeige in der Tabelle ────────────────────────────────────────────── */

function bhZelle(r) {
  const b = r.bh;
  if (!b) return '';
  const teile = [];
  const stand = bhGenehmigungsStand(b);
  if (bhOhneGenehmigung(r)) { /* zurückgewiesen: keine Genehmigung */ }
  else if (bhInGenehmigung(b)) teile.push(['In Genehmigung', 'bh-wartet', stand]);
  else if (b.genehmigt === 'Ja') teile.push(['Genehmigt', 'bh-ja', stand]);
  else if (b.genehmigt === 'Abgelehnt') teile.push(['Abgelehnt', 'bh-nein', stand + (b.kommentar ? ': ' + b.kommentar : '')]);
  else if (b.genehmigt) teile.push([b.genehmigt, 'bh-neutral', 'Genehmigt: ' + b.genehmigt]);
  if (b.bstatus && !(b.bstatus === 'In Genehmigung' && (bhInGenehmigung(b) || bhOhneGenehmigung(r)))) teile.push([b.bstatus, 'bh-neutral', 'Bearbeitungsstatus']);
  if (b.gfGesehen) teile.push(['GF ✓', 'bh-neutral', 'GF gesehen']);
  return teile.map(([t, cls, tip]) =>
    `<div class="bh-pill ${cls}" title="${_esc(tip)}">${_esc(t.length > 26 ? t.slice(0, 24) + '…' : t)}</div>`).join('');
}

/* ── Ein Knopf für Bearbeiten und 800k-Einschätzung ─────────────────────── */
// Bei Werken mit Bearbeiten im Monitoring (heute WGC) gehören beide zu derselben Rechnung.
// Dann gibt es nur den Knopf „Bearbeiten“, und beide Dialoge tragen oben dieselben Reiter.

/** Hat die Zeile beides: Bearbeitung im Monitoring und den Einschätzungs-Dialog? */
function bhMitEinschaetzung(r) {
  return !!(r && r.bh) && typeof ugDialogMoeglich === 'function' && ugDialogMoeglich(r);
}

/** Welcher Reiter zuerst: die Einschätzung, solange sie offen ist, sonst die Bearbeitung. */
function bhStartReiter(r) {
  return typeof ugBraucht === 'function' && ugBraucht(r) && !ugFuer(r) ? 'ug' : 'bh';
}

/** Reiterleiste über beiden Dialogen (aktiv: 'ug' oder 'bh'). */
function bhReiter(aktiv, r) {
  const offen = typeof ugBraucht === 'function' && ugBraucht(r) && !ugFuer(r);
  const reiter = (id, text) => `<button type="button" role="tab" class="dlg-reiter-knopf${id === aktiv ? ' aktiv' : ''}"`
    + ` data-dlg-reiter="${id}" aria-selected="${id === aktiv}">${text}</button>`;
  return `<div class="dlg-reiter" role="tablist">${reiter('ug', '800k-Einschätzung' + (offen ? ' <span class="dlg-reiter-offen">offen</span>' : ''))}`
    + `${reiter('bh', 'Bearbeitung')}</div>`;
}

/** Öffnet den gemeinsamen Dialog. nach: { bh, ug } = Rückrufe nach dem Speichern. */
function bhGemeinsamOeffnen(r, nach, start) {
  const wechsel = { nach };
  if ((start || bhStartReiter(r)) === 'ug') ugDialogOeffnen(r, nach.ug, wechsel);
  else bhDialogOeffnen(r, nach.bh, wechsel);
}

/**
 * Reiter im offenen Dialog verdrahten. Ein Wechsel schließt ihn und öffnet den anderen,
 * mit Rückfrage, wenn jemand etwas eingegeben hat (Merker am Dialog, übersteht Neuaufbau).
 */
function bhReiterBinden(dlg, r, wechsel, aktiv) {
  const form = dlg.querySelector('form');
  const merken = () => { dlg.dataset.geaendert = '1'; };
  form.addEventListener('input', merken);
  form.addEventListener('change', merken);
  form.addEventListener('click', ev => { if (ev.target.closest('[role="radio"]')) merken(); });
  dlg.querySelectorAll('[data-dlg-reiter]').forEach(k => k.addEventListener('click', () => {
    const ziel = k.getAttribute('data-dlg-reiter');
    if (ziel === aktiv) return;
    if (dlg.dataset.geaendert && !window.confirm('Die Änderungen in diesem Reiter sind nicht gespeichert. Trotzdem wechseln?')) return;
    dlg.close();
    bhGemeinsamOeffnen(r, wechsel.nach, ziel);
  }));
}

/* ── Dialog ─────────────────────────────────────────────────────────────── */

/** wechsel: gesetzt beim gemeinsamen Öffnen mit der Einschätzung (Reiter oben). */
function bhDialogOeffnen(r, onGespeichert, wechsel) {
  const dlg = document.getElementById('bh-dialog');
  if (!dlg) return;
  dlg.dataset.geaendert = '';
  const b = Object.assign(bhAusFeldern({}), r.bh || {});
  const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
  _bhAktuell = { r, b, onGespeichert, user };
  const opt = (werte, wert) => ['<option value=""></option>']
    .concat(werte.concat(wert && !werte.includes(wert) ? [wert] : [])
      .map(v => `<option${v === wert ? ' selected' : ''}>${_esc(v)}</option>`)).join('');
  const betrag = r.brutto == null ? '' : r.brutto.toLocaleString('de-DE', { style: 'currency', currency: r.waehrung || 'EUR' });
  const partner = typeof _monPartner === 'function' ? _monPartner(r) : (r.steller || '');
  const stand = bhGenehmigungsStand(b);
  const laeuft = bhInGenehmigung(b);
  const ohneGenehmigung = bhOhneGenehmigung(r);
  const warnungen = bhWarnungen(r);
  const abasVorgabe = b.abasInfoAn || bhVorgabeAbas(r.werk);
  // Rechnungsnummer und Lieferant korrigieren (falsch gelesen aus dem PDF-Text)
  const p = typeof _monPartnerSicher === 'function' ? _monPartnerSicher(r) : { name: r.steller || '', quelle: 'xml' };
  const lieferant = p.name || r.steller || '';
  const merkenAnbieten = typeof ugBestaetigen === 'function' && !p.bestaetigt;
  const bekannte = typeof _ug !== 'undefined' ? Object.values(_ug.daten.lieferanten).map(l => l.name).filter(Boolean).sort() : [];
  _bhAktuell.lieferantVorher = lieferant;

  dlg.innerHTML = `
    <form method="dialog" class="ug-form">
      ${wechsel ? bhReiter('bh', r) : ''}
      <div class="ug-kopf">
        <h3>Rechnung ${_esc(r.nummer)}</h3>
        <button type="button" class="ug-x" data-bh-zu aria-label="Schließen">✕</button>
      </div>
      <p class="ug-regel">${_esc([partner, betrag, r.werk, typeof _monDate === 'function' ? _monDate(r.datum) : ''].filter(Boolean).join(' · '))}</p>
      ${warnungen.length ? `<div class="bh-warnungen${warnungen.some(x => x.vorher) ? '' : ' bh-nur-hinweis'}"${warnungen.some(x => x.vorher) ? ' role="alert"' : ''}>`
        + `<strong>${warnungen.some(x => x.vorher) ? 'Vor Genehmigung und Buchung offen' : 'Hinweis'}</strong><ul>${
        warnungen.map(x => `<li${x.vorher ? '' : ' class="bh-hinweis-punkt"'}>${_esc(x.text)}</li>`).join('')}</ul></div>` : ''}
      <div class="bh-raster bh-kopfdaten">
        <label class="ug-lbl">Rechnungsnummer<input id="bh-nummer" value="${_esc(r.nummer)}" autocomplete="off"></label>
        <label class="ug-lbl"><span>Lieferant${p.bestaetigt ? ' <span class="ug-siegel" title="Von der Kreditorenbuchhaltung geprüft und bestätigt">✓ Bestätigt</span>' : ''}</span><input id="bh-lieferant" list="bh-lieferanten" value="${_esc(lieferant)}" autocomplete="off"></label>
      </div>
      <datalist id="bh-lieferanten">${bekannte.map(n => `<option value="${_esc(n)}">`).join('')}</datalist>
      <p class="ug-hinweis">${_esc(bhKopfHinweis(r, p, typeof ugBestaetigen === 'function'))}</p>
      ${merkenAnbieten && lieferant ? '<label class="bh-check"><input type="checkbox" id="bh-merken"> Lieferant geprüft: bestätigen und für weitere Rechnungen merken</label>' : ''}
      <div class="bh-raster">
        <label class="ug-lbl">Varialnummer<input id="bh-varial" value="${_esc(b.varial)}" autocomplete="off"></label>
        <label class="ug-lbl">Bestellnummer<input id="bh-bestellnr" value="${_esc(b.bestellnr)}" autocomplete="off"></label>
        <label class="ug-lbl">Status<select id="bh-bstatus">${opt(bhStatusWerte(r.werk), b.bstatus || 'Offen')}</select></label>
      </div>
      ${Object.keys(bhZusatz(r.werk)).length ? `<div class="bh-raster">
        <label class="ug-lbl">Kreditorennummer<input id="bh-kreditorennr" value="${_esc(b.kreditorennr)}" autocomplete="off"></label>
        <label class="ug-lbl">GP-Name<input id="bh-gpname" value="${_esc(b.gpName)}" autocomplete="off"></label>
        <label class="ug-lbl">Zahlung zum<input type="date" id="bh-zahlungzum" value="${_esc(b.zahlungZum)}"></label>
      </div>` : ''}
      <label class="ug-lbl">Kontierung<textarea id="bh-kontierung" rows="3">${_esc(b.kontierung)}</textarea></label>
      <div class="bh-raster">
        ${ohneGenehmigung ? '' : `<label class="ug-lbl">Genehmigt<select id="bh-genehmigt">${opt(BH_GENEHMIGT, b.genehmigt)}</select></label>`}
        <label class="bh-check"><input type="checkbox" id="bh-gf"${b.gfGesehen ? ' checked' : ''}> GF gesehen</label>
      </div>
      <label class="ug-lbl">Notiz<textarea id="bh-notiz" rows="3">${_esc(b.notiz)}</textarea></label>

      ${ohneGenehmigung ? `<div class="bh-box">
        <p class="bh-stand">Die Rechnung ist zurückgewiesen. Sie wird nicht gebucht und braucht keine Genehmigung. Der Lieferant muss eine korrigierte Rechnung schicken.</p>
      </div>` : `<div class="bh-box">
        <p class="bh-stand">${stand ? _esc(stand) : 'Noch keine Genehmigung angefordert.'}</p>
        ${b.kommentar ? `<p class="bh-stand">Kommentar des Genehmigers: ${_esc(b.kommentar)}</p>` : ''}
        ${b.abasGesendet ? `<p class="bh-stand">Info an Einkauf ging an ${_esc(b.abasInfoAn)}.</p>` : ''}
        <label class="bh-check"><input type="checkbox" id="bh-anfordern"${bhGenehmigungsFlow(r.werk) ? '' : ' disabled'}> ${laeuft ? 'Genehmigung neu anfordern' : 'Genehmigung anfordern'}</label>
        ${bhGenehmigungsFlow(r.werk) ? '' : `<p class="ug-hinweis">Für ${_esc(r.werk)} noch nicht eingerichtet. Genehmigungen laufen weiter über die alte Liste.</p>`}
        <div id="bh-anf" style="display:none;">
          <div class="ug-lbl bh-such"><label for="bh-genehmiger">Genehmiger (Name oder Mail eintippen, mehrere mit ;)</label>
            <input id="bh-genehmiger" type="text" value="${_esc(laeuft ? '' : b.genehmigungAn)}" autocomplete="off" placeholder="Name oder vorname.nachname@…"
              role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="bh-genehmiger-vorschlaege">
            <ul class="bh-vorschlaege" id="bh-genehmiger-vorschlaege" role="listbox" hidden></ul></div>
          ${bhGenehmigerWahl(r.werk).length ? `<div class="bh-schnellwahl" aria-label="Genehmigergruppen">${bhGenehmigerWahl(r.werk)
            .map(g => `<button type="button" class="bh-chip" data-bh-gruppe="${_esc(g.mail)}" title="${_esc(g.mail)}">${_esc(g.name || g.mail)}</button>`).join('')}</div>` : ''}
          <label class="ug-lbl">Kommentar an den Genehmiger<textarea id="bh-anfkommentar" rows="2"></textarea></label>
          ${bhAnlagenWahl(r.werk) ? `<div class="bh-anlagen" id="bh-anlagen" role="group" aria-labelledby="bh-anlagen-titel">
            <strong id="bh-anlagen-titel">Anlagen für den Genehmiger</strong>
            <div id="bh-anlagen-liste"></div>
            <div><button type="button" class="bh-chip" id="bh-datei-dazu">+ Eigene Datei</button><input type="file" id="bh-datei" multiple hidden aria-label="Eigene Datei auswählen"></div>
            <p class="ug-hinweis" id="bh-anlagen-stand" role="status"></p></div>` : ''}
          <label class="bh-check"><input type="checkbox" id="bh-abas"${abasVorgabe ? ' checked' : ''}> Info an Einkauf</label>
          <div class="bh-raster bh-abas">
            <div class="ug-lbl bh-such"><label for="bh-abasan">Adresse (Name oder Mail)</label>
              <input id="bh-abasan" value="${_esc(abasVorgabe)}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="bh-abasan-vorschlaege">
              <ul class="bh-vorschlaege" id="bh-abasan-vorschlaege" role="listbox" hidden></ul></div>
          </div>
        </div>
      </div>`}

      <p class="ug-meldung" id="bh-meldung" role="status"></p>
      <div class="ug-aktionen">
        <button type="button" class="ug-sek" data-bh-zu>Abbrechen</button>
        <button type="button" class="ug-prim" data-bh-speichern>Speichern</button>
      </div>
    </form>`;

  // Ein geänderter Lieferant wird immer bestätigt und gemerkt
  const lf = dlg.querySelector('#bh-lieferant');
  const mk = dlg.querySelector('#bh-merken');
  if (mk) lf.addEventListener('input', () => {
    const anders = lf.value.trim() !== lieferant;
    mk.disabled = anders;
    if (anders) mk.checked = true;
  });
  const anf = dlg.querySelector('#bh-anfordern');
  if (anf) anf.addEventListener('change', () => {
    dlg.querySelector('#bh-anf').style.display = anf.checked ? '' : 'none';
    dlg.querySelector('[data-bh-speichern]').textContent = anf.checked ? 'Speichern und Genehmigung anfordern' : 'Speichern';
    if (anf.checked) dlg.querySelector('#bh-genehmiger').focus();
    // Namen und Größen erst laden, wenn jemand wirklich anfordert
    const a = _bhAktuell;
    if (anf.checked && bhAnlagenWahl(r.werk) && !a.anlagenLaden) {
      _bhAnlagenZeichnen();
      a.anlagenLaden = _bhAnlagenLaden(a).then(() => { if (_bhAktuell === a) _bhAnlagenZeichnen(); });
    }
  });
  dlg.querySelectorAll('[data-bh-gruppe]').forEach(k => k.addEventListener('click', () => {
    const feld = dlg.querySelector('#bh-genehmiger');
    const mail = k.getAttribute('data-bh-gruppe');
    feld.value = bhMailErgaenzen(feld.value, mail);
    feld.dataset.namen = JSON.stringify(Object.assign(JSON.parse(feld.dataset.namen || '{}'), { [mail.toLowerCase()]: k.textContent }));
    dlg.dataset.geaendert = '1';
    feld.focus();
  }));
  dlg.querySelectorAll('[data-bh-zu]').forEach(x => x.addEventListener('click', () => dlg.close()));
  dlg.querySelector('[data-bh-speichern]').addEventListener('click', _bhSpeichern);
  if (wechsel) bhReiterBinden(dlg, r, wechsel, 'bh');
  _bhAnlagenBinden(dlg);
  _bhPersonenFeld(dlg.querySelector('#bh-genehmiger'), dlg.querySelector('#bh-genehmiger-vorschlaege'));
  _bhPersonenFeld(dlg.querySelector('#bh-abasan'), dlg.querySelector('#bh-abasan-vorschlaege'));
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  dlg.querySelector('#bh-varial').focus();
}

/* ── Anlagen zur Genehmigung (nur Werke mit anlagenWahl, seit 18.12.2026 SCH) ── */
// Wer anfordert, wählt die Dateien der Rechnung aus und kann eigene dazulegen. Der Flow bekommt in
// GenehmigungAnlagen nur die Nummern der Dateien und liest sie aus ERAR_<Werk>. Eigene Dateien liegen
// dort als „Genehmigungsanlage_<Nummer der Rechnungsdatei>_<Name>“ und bleiben an der Rechnung.

// Grenzen der Genehmigungen in Power Automate: je Datei und Dateiendungen aus der Dataverse-Umgebung
// (maxuploadfilesize, blockedattachments, gelesen am 18.12.2026), zusammen 50 MB aus dem Connector.
// Über 5 MB zusammen schickt Microsoft die Dateien nicht in der Mail mit, nur in Teams und im Portal.
const BH_ANLAGE = { jeDatei: 25 * 1024 * 1024, gesamt: 50 * 1024 * 1024, mail: 5 * 1024 * 1024, praefix: 'Genehmigungsanlage_' };
const BH_ANLAGE_GESPERRT = new Set(('ade;adp;app;asa;ashx;asmx;asp;bas;bat;cdx;cer;chm;class;cmd;com;config;cpl;crt;csh;dll;exe;fxp;hlp;hta;htr;htw;ida;idc;idq;inf;ins;isp;its;'
  + 'jar;js;jse;ksh;lnk;mad;maf;mag;mam;maq;mar;mas;mat;mau;mav;maw;mda;mdb;mde;mdt;mdw;mdz;msc;msh;msh1;msh1xml;msh2;msh2xml;mshxml;msi;msp;mst;ops;pcd;pif;prf;prg;printer;pst;'
  + 'reg;rem;scf;scr;sct;shb;shs;shtm;shtml;soap;stm;tmp;url;vb;vbe;vbs;vsmacros;vss;vst;vsw;ws;wsc;wsf;wsh').split(';'));

/** Gibt es im Werk die Auswahl der Anlagen? Ohne Eintrag geht wie bisher nur die Rechnung mit. */
function bhAnlagenWahl(werk) {
  return bhWerkEinst(werk).anlagenWahl === true;
}

function _bhMB(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
}

/** Warum lässt sich die Datei nicht mit einer Genehmigung verschicken? '' = geht. */
function bhAnlageGrund(name, groesse) {
  const m = /[^.]\.([^.\s]+)$/.exec(String(name || '').trim());
  if (!m) return 'Datei ohne Endung';
  if (BH_ANLAGE_GESPERRT.has(m[1].toLowerCase())) return `Dateityp .${m[1].toLowerCase()} ist für Genehmigungen gesperrt`;
  if (groesse == null) return 'Größe nicht lesbar';
  if (!groesse) return 'Datei ist leer';
  if (groesse > BH_ANLAGE.jeDatei) return `größer als ${_bhMB(BH_ANLAGE.jeDatei)}`;
  return '';
}

/** Alle gewählten Dateien zusammen: { gesamt, fehler, hinweis }. */
function bhAnlagenPruefen(gewaehlt) {
  const gesamt = gewaehlt.reduce((s, x) => s + (x.groesse || 0), 0);
  return { gesamt,
    fehler: gesamt > BH_ANLAGE.gesamt ? `Die Anlagen sind zusammen ${_bhMB(gesamt)} groß. Mehr als ${_bhMB(BH_ANLAGE.gesamt)} nimmt die Genehmigung nicht an.` : '',
    hinweis: gesamt > BH_ANLAGE.mail ? `Zusammen über ${_bhMB(BH_ANLAGE.mail)}: In der Mail fehlen die Dateien dann, in Teams sind sie da.` : '' };
}

/** Dateiname ohne Zeichen, die SharePoint oder die Genehmigung ablehnen. */
function _bhDateinameOk(name) {
  const s = Array.from(String(name || '')).filter(c => c.charCodeAt(0) >= 32).join('').replace(/["*:<>?/|#%\\]/g, '_').trim();
  const i = s.lastIndexOf('.');
  return i > 0 ? s.slice(0, i).trim().slice(0, 120) + s.slice(i) : s.slice(0, 120);
}

/** Jeder Name nur einmal (die Genehmigung lehnt doppelte ab): „Beleg.pdf“, „Beleg (2).pdf“. */
function bhAnlagenNamen(namen) {
  const da = new Set();
  return namen.map(roh => {
    const name = _bhDateinameOk(roh), i = name.lastIndexOf('.');
    let neu = name;
    for (let n = 2; da.has(neu.toLowerCase()); n++) neu = i > 0 ? `${name.slice(0, i)} (${n})${name.slice(i)}` : `${name} (${n})`;
    da.add(neu.toLowerCase());
    return neu;
  });
}

/** Eigene Anlage am Dateinamen erkennen: { itemId, name } oder null. */
function bhAnlageAusName(file) {
  const m = /^Genehmigungsanlage_(\d+)_(.+)$/i.exec(String(file || ''));
  return m ? { itemId: m[1], name: m[2] } : null;
}

/** Dateien der Rechnung zur Auswahl, vorne die Rechnung selbst. Nur aus derselben Bibliothek, dort liest der Flow. */
function bhAnlagenListe(r) {
  const z = r.bhQuelle || r;
  const alle = [{ label: 'Rechnung', listId: z.listId, itemId: z.itemId, fest: true, an: true }];
  if (String(r.itemId) !== String(z.itemId)) alle.push({ label: r.ext ? r.ext.toUpperCase() : 'Datei', listId: r.listId, itemId: r.itemId });
  for (const d of r.dateien || []) alle.push({ label: d.label, listId: d.listId, itemId: d.itemId, an: !!d.eigene });
  const da = new Set();
  return alle.filter(x => x.itemId && x.listId === z.listId && !da.has(String(x.itemId)) && da.add(String(x.itemId)));
}

/** Namen und Größen nachladen. Ein Fehler sperrt nur die eine Datei, die Rechnung geht immer mit. */
async function _bhAnlagenLaden(a) {
  const token = await acquireToken(SP.scopes);
  a.anlagen = (await Promise.all(bhAnlagenListe(a.r).map(async x => {
    let d = null;
    try {
      const resp = await fetch(`${SP.graphBase}/sites/${_bh.siteId}/lists/${x.listId}/items/${x.itemId}/driveItem?$select=id,name,size`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' } });
      if (resp.ok) d = await resp.json();
    } catch (e) { /* unten: Größe nicht lesbar */ }
    const datei = (d && d.name) || '';
    const eigen = bhAnlageAusName(datei);
    // Anlagen der Mail tragen nach dem Eingang einen anderen Namen: den ursprünglichen nehmen, wenn die Endung passt
    const urspruenglich = /^Anlage: /.test(x.label || '') ? x.label.slice(8) : '';
    const endung = s => s.slice(s.lastIndexOf('.')).toLowerCase();
    const name = eigen ? eigen.name : urspruenglich && datei && endung(urspruenglich) === endung(datei) ? urspruenglich : datei || x.label;
    const grund = x.fest ? '' : bhAnlageGrund(name, d ? d.size : null);
    return Object.assign({}, x, { name, art: urspruenglich || eigen ? 'Anlage' : x.label, groesse: d ? d.size : null, grund, an: !!x.an && !grund });
  }))).concat(a.anlagen || []);
}

function _bhAnlagenZeichnen() {
  const a = _bhAktuell, liste = document.getElementById('bh-anlagen-liste'), stand = document.getElementById('bh-anlagen-stand');
  if (!liste || !stand) return;
  liste.innerHTML = (a.anlagen || []).map((x, i) => `<div class="bh-anlage${x.grund ? ' bh-anlage-nein' : ''}">
      <label class="bh-check"><input type="checkbox" data-bh-anlage="${i}"${x.an ? ' checked' : ''}${x.fest || x.grund ? ' disabled' : ''}>
        <span>${_esc(x.name)} <small>${_esc([x.datei ? 'neu' : x.art, x.groesse ? _bhMB(x.groesse) : '', x.fest ? 'geht immer mit' : x.grund].filter(Boolean).join(' · '))}</small></span></label>
      ${x.datei ? `<button type="button" class="bh-anlage-weg" data-bh-anlage-weg="${i}" aria-label="${_esc(x.name)} entfernen">✕</button>` : ''}</div>`).join('')
    || '<p class="ug-hinweis">Dateien der Rechnung werden geladen…</p>';
  const gewaehlt = (a.anlagen || []).filter(x => x.an);
  const p = bhAnlagenPruefen(gewaehlt);
  stand.textContent = p.fehler || (gewaehlt.length ? `${gewaehlt.length === 1 ? 'Nur die Rechnung geht' : gewaehlt.length + ' Dateien gehen'} an den Genehmiger, ${_bhMB(p.gesamt)}. ${p.hinweis}`.trim() : '');
  stand.className = p.fehler ? 'ug-meldung nicht' : 'ug-hinweis';
}

/** Ausgesuchte Dateien aufnehmen. Was nicht geht, bleibt mit Grund sichtbar. Hochgeladen wird erst beim Speichern. */
function _bhAnlagenDazu(dateien) {
  const a = _bhAktuell;
  for (const f of dateien) {
    const grund = bhAnlageGrund(f.name, f.size);
    a.anlagen = (a.anlagen || []).concat({ name: _bhDateinameOk(f.name), groesse: f.size, grund, an: !grund, datei: f });
  }
  _bhAnlagenZeichnen();
}

function _bhAnlagenBinden(dlg) {
  const box = dlg.querySelector('#bh-anlagen');
  if (!box) return;
  const wahl = dlg.querySelector('#bh-datei');
  dlg.querySelector('#bh-datei-dazu').addEventListener('click', () => wahl.click());
  wahl.addEventListener('change', () => { _bhAnlagenDazu(Array.from(wahl.files || [])); wahl.value = ''; });
  box.addEventListener('change', ev => {
    const i = ev.target.getAttribute && ev.target.getAttribute('data-bh-anlage');
    if (i == null) return;
    _bhAktuell.anlagen[Number(i)].an = ev.target.checked;
    _bhAnlagenZeichnen();
  });
  box.addEventListener('click', ev => {
    const weg = ev.target.closest('[data-bh-anlage-weg]');
    if (!weg) return;
    _bhAktuell.anlagen.splice(Number(weg.getAttribute('data-bh-anlage-weg')), 1);
    _bhAnlagenZeichnen();
  });
}

/** Eigene Datei zur Rechnung nach ERAR_<Werk> legen, liefert die Nummer des Listeneintrags. */
async function bhAnlageHochladen(r, datei, name) {
  const z = r.bhQuelle || r;
  const token = await acquireToken(SP.scopes);
  if (!token) throw new Error('Nicht angemeldet.');
  const kopf = { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' };
  const holen = async url => {
    const resp = await fetch(url, { headers: kopf });
    if (!resp.ok) throw new Error(`„${name}“ ließ sich nicht ablegen (${resp.status}).`);
    return resp.json();
  };
  const drive = await holen(`${SP.graphBase}/sites/${_bh.siteId}/lists/${z.listId}/drive?$select=id`);
  const ziel = `${BH_ANLAGE.praefix}${z.itemId}_${name}`;
  const resp = await fetch(`${SP.graphBase}/drives/${drive.id}/root:/${encodeURIComponent(ziel)}:/content?@microsoft.graph.conflictBehavior=rename`, {
    method: 'PUT', headers: Object.assign({}, kopf, { 'Content-Type': datei.type || 'application/octet-stream' }), body: datei });
  if (resp.status === 401 || resp.status === 403) throw new Error(`Keine Schreibrechte auf ERAR_${r.werk}. Für eigene Anlagen braucht es dort „Mitwirken“.`);
  if (!resp.ok) throw new Error(`„${name}“ ließ sich nicht hochladen (${resp.status}).`);
  const neu = await resp.json();
  const li = await holen(`${SP.graphBase}/drives/${drive.id}/items/${neu.id}/listItem?$select=id,webUrl,createdDateTime`);
  if (typeof _monDateiNachtragen === 'function') _monDateiNachtragen(z.listId, li, neu.name || ziel);
  return li.id;
}

/** Neue Dateien hochladen und die Auswahl für den Flow liefern, ohne die Rechnung: [{ id, name }] als Text. */
async function _bhAnlagenSpeichern(a) {
  const gewaehlt = (a.anlagen || []).filter(x => x.an);
  const namen = bhAnlagenNamen(gewaehlt.map(x => x.name));
  for (let i = 0; i < gewaehlt.length; i++) {
    const x = gewaehlt[i];
    if (!x.datei) continue;
    _bhMeldung(`„${x.name}“ wird hochgeladen…`);
    x.itemId = await bhAnlageHochladen(a.r, x.datei, namen[i]);
    x.art = 'Anlage';
    delete x.datei;                                    // beim nächsten Versuch nicht noch einmal hochladen
  }
  _bhMeldung('Wird gespeichert…');
  return JSON.stringify(gewaehlt.map((x, i) => ({ id: Number(x.itemId), name: namen[i], fest: !!x.fest })).filter(x => !x.fest)
    .map(x => ({ id: x.id, name: x.name })));
}

/* ── Personen vorschlagen (Genehmiger, abas-Info) ───────────────────────── */
// Vorschläge kommen aus den zuletzt gewählten Personen (Browser), den Genehmigern, die
// im Monitoring schon vorkommen, und, wenn die App das Recht User.ReadBasic.All hat,
// aus dem Firmenverzeichnis (Name, Mail, Anmeldename).

const BH_VERZEICHNIS = 'https://graph.microsoft.com/User.ReadBasic.All';
const _bhSuche = { erlaubt: null, cache: new Map(), token: null, ablauf: 0 };

function _bhZuletzt() {
  try { return JSON.parse(localStorage.getItem('bh-personen') || '[]') || []; } catch (e) { return []; }
}

function _bhZuletztMerken(personen) {
  const alt = _bhZuletzt();
  const gleich = (a, b) => a.mail.toLowerCase() === b.mail.toLowerCase();
  // bekannten Namen behalten, wenn eine Adresse diesmal ohne Namen kommt
  const frisch = personen.map(p => ({ mail: p.mail, name: p.name || ((alt.find(x => gleich(x, p)) || {}).name || '') }));
  const neu = frisch.concat(alt.filter(p => !frisch.some(x => gleich(x, p))));
  try { localStorage.setItem('bh-personen', JSON.stringify(neu.slice(0, 30))); } catch (e) { /* ohne Speicher */ }
}

/** Bekannte Personen: zuletzt gewählt, dann Genehmiger aus den geladenen Rechnungen. */
function _bhBekannte() {
  const liste = _bhZuletzt().slice();
  const recs = typeof _monRecords !== 'undefined' ? _monRecords : [];
  recs.forEach(r => String((r.bh && r.bh.genehmigungAn) || '').split(';').map(x => x.trim()).filter(Boolean)
    .forEach(mail => { if (!liste.some(p => p.mail.toLowerCase() === mail.toLowerCase())) liste.push({ name: '', mail }); }));
  return liste;
}

async function _bhVerzeichnisToken(interaktiv) {
  // Token nach erfolgreicher Freigabe eine Weile merken, sonst fragt jede Suche neu
  if (_bhSuche.token && Date.now() < _bhSuche.ablauf) return _bhSuche.token;
  let token = null;
  if (interaktiv && typeof acquireTokenPopupSafe === 'function') {
    token = await acquireTokenPopupSafe([BH_VERZEICHNIS]);
  } else if (typeof _msal !== 'undefined' && _msal && typeof _account !== 'undefined' && _account) {
    token = (await _msal.acquireTokenSilent({ scopes: [BH_VERZEICHNIS], account: _account })).accessToken;
  }
  if (token) { _bhSuche.token = token; _bhSuche.ablauf = Date.now() + 40 * 60 * 1000; }
  return token;
}

/** Firmenverzeichnis nach Name, Mail oder Anmeldename durchsuchen (höchstens 8 Treffer). */
async function bhPersonenSuchen(text, interaktiv) {
  const q = String(text || '').replace(/["\\]/g, '').trim();
  if (q.length < 2) return [];
  if (_bhSuche.cache.has(q)) return _bhSuche.cache.get(q);
  const token = await _bhVerzeichnisToken(interaktiv);
  if (!token) throw new Error('kein Token');
  const suche = encodeURIComponent(`"displayName:${q}" OR "mail:${q}" OR "userPrincipalName:${q}"`);
  const resp = await fetch(`${SP.graphBase}/users?$search=${suche}&$select=displayName,mail,userPrincipalName&$top=8&$count=true`, {
    headers: { 'Authorization': `Bearer ${token}`, 'ConsistencyLevel': 'eventual', 'Accept': 'application/json' },
  });
  if (!resp.ok) throw new Error(`Verzeichnis (${resp.status})`);
  const daten = await resp.json();
  const treffer = (daten.value || [])
    .map(u => ({ name: u.displayName || '', mail: u.mail || u.userPrincipalName || '' }))
    .filter(p => /@/.test(p.mail) && !/#EXT#/i.test(p.mail));
  _bhSuche.cache.set(q, treffer);
  return treffer;
}

/** Eingabefeld mit Vorschlagsliste: tippt man Name oder Mail, erscheinen passende Personen. */
function _bhPersonenFeld(input, liste) {
  if (!input || !liste) return;
  let treffer = [];
  let aktiv = -1;
  let lauf = 0;
  let zeitgeber = null;

  const teile = () => input.value.split(';');
  const suchtext = () => teile().pop().trim();
  const schliessen = () => { liste.hidden = true; input.setAttribute('aria-expanded', 'false'); aktiv = -1; };
  const zeigen = (eintraege, fuss, kopf) => {
    treffer = eintraege;
    aktiv = -1;
    liste.innerHTML = (kopf && eintraege.length ? `<li class="bh-vorschlag-info">${kopf}</li>` : '') + eintraege.map((p, i) => `<li role="option" id="${liste.id}-${i}" data-i="${i}">
        <strong>${_esc(p.name || p.mail)}</strong>${p.name ? `<span>${_esc(p.mail)}</span>` : ''}</li>`).join('')
      + (fuss || '');
    liste.hidden = !liste.innerHTML;
    input.setAttribute('aria-expanded', String(!liste.hidden));
  };
  const markieren = i => {
    const lis = liste.querySelectorAll('li[data-i]');
    aktiv = Math.max(-1, Math.min(lis.length - 1, i));
    lis.forEach((li, j) => li.classList.toggle('aktiv', j === aktiv));
    if (aktiv >= 0) { lis[aktiv].scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', lis[aktiv].id); }
  };
  const waehlen = p => {
    const vorne = teile().slice(0, -1).map(x => x.trim()).filter(Boolean);
    input.value = vorne.concat([p.mail]).join('; ');
    if (input.id === 'bh-genehmiger') input.value += '; ';
    input.dataset.namen = JSON.stringify(Object.assign(JSON.parse(input.dataset.namen || '{}'), { [p.mail.toLowerCase()]: p.name }));
    _bhZuletztMerken([p]);
    schliessen();
    input.focus();
  };

  const suchen = async interaktiv => {
    const q = suchtext().toLowerCase();
    const nr = ++lauf;
    const bekannt = _bhBekannte().filter(p => !q || p.mail.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)).slice(0, 6);
    if (q.length < 2) { zeigen(bekannt, '', 'Zuletzt verwendet'); return; }
    zeigen(bekannt, '<li class="bh-vorschlag-info">Suche im Firmenverzeichnis…</li>');
    let fuss = '';
    let gefunden = [];
    if (_bhSuche.erlaubt !== false || interaktiv) {
      try {
        gefunden = await bhPersonenSuchen(q, interaktiv);
        _bhSuche.erlaubt = true;
      } catch (e) {
        _bhSuche.erlaubt = false;
      }
    }
    if (nr !== lauf) return;
    if (_bhSuche.erlaubt === false) {
      fuss = '<li class="bh-vorschlag-info"><button type="button" data-verzeichnis>Im Firmenverzeichnis suchen</button>'
        + ' <small>Braucht einmal die Freigabe „Benutzer lesen“.</small></li>';
    } else if (!gefunden.length && !bekannt.length) {
      fuss = '<li class="bh-vorschlag-info">Niemand gefunden. Die Mailadresse geht auch direkt.</li>';
    }
    const alle = bekannt.concat(gefunden.filter(p => !bekannt.some(x => x.mail.toLowerCase() === p.mail.toLowerCase()))).slice(0, 8);
    zeigen(alle, fuss);
  };

  input.addEventListener('input', () => { clearTimeout(zeitgeber); zeitgeber = setTimeout(() => suchen(false), 250); });
  input.addEventListener('focus', () => suchen(false));
  input.addEventListener('blur', () => setTimeout(schliessen, 150));
  input.addEventListener('keydown', e => {
    if (liste.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); markieren(aktiv + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); markieren(aktiv - 1); }
    else if (e.key === 'Enter' && aktiv >= 0) { e.preventDefault(); waehlen(treffer[aktiv]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); schliessen(); }
  });
  // mousedown statt click, damit das Feld den Fokus nicht vorher verliert
  liste.addEventListener('mousedown', e => {
    const li = e.target.closest('li[data-i]');
    if (li) { e.preventDefault(); waehlen(treffer[Number(li.dataset.i)]); return; }
    if (e.target.closest('[data-verzeichnis]')) {
      e.preventDefault();
      suchen(true).catch(() => {});
    }
  });
}

function _bhMeldung(text, art) {
  const el = document.getElementById('bh-meldung');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'ug-meldung' + (art ? ' ' + art : '');
}

async function _bhSpeichern() {
  const a = _bhAktuell;
  const dlg = document.getElementById('bh-dialog');
  const wert = id => dlg.querySelector('#' + id).value;
  const neu = {
    varial: wert('bh-varial'), bestellnr: wert('bh-bestellnr'),
    // Vorbelegtes „Offen“ ohne Eintrag bleibt leer, damit der Status automatisch bleibt
    bstatus: !a.b.bstatus && wert('bh-bstatus') === 'Offen' ? '' : wert('bh-bstatus'),
    kontierung: wert('bh-kontierung'),
    gfGesehen: dlg.querySelector('#bh-gf').checked, notiz: wert('bh-notiz'),
  };
  // Zusatzfelder gibt es nur in Werken, die sie im Dialog zeigen
  for (const [k, id] of [['kreditorennr', 'bh-kreditorennr'], ['gpName', 'bh-gpname'], ['zahlungZum', 'bh-zahlungzum']]) {
    if (dlg.querySelector('#' + id)) neu[k] = wert(id);
  }
  // Bei zurückgewiesenen Rechnungen fehlen Genehmigt und „Genehmigung anfordern“
  if (dlg.querySelector('#bh-genehmigt')) neu.genehmigt = wert('bh-genehmigt');
  let felder = bhAenderungen(a.b, neu);
  const anfBox = dlg.querySelector('#bh-anfordern');
  const anfordern = !!(anfBox && anfBox.checked);
  try {
    if (anfordern) {
      const abas = dlg.querySelector('#bh-abas').checked;
      felder = Object.assign(felder, bhAnforderung({
        genehmiger: wert('bh-genehmiger'), kommentar: wert('bh-anfkommentar'),
        abasInfo: abas, abasInfoAn: wert('bh-abasan'), von: a.user.username || '',
      }));
      if (a.anlagenLaden) {
        const sp = dlg.querySelector('[data-bh-speichern]');
        sp.disabled = true;                            // ein Doppelklick soll nicht zweimal hochladen
        try { await a.anlagenLaden; } finally { sp.disabled = false; }
        const fehler = bhAnlagenPruefen(a.anlagen.filter(x => x.an)).fehler;
        if (fehler) throw new Error(fehler);
      }
      if (bhInGenehmigung(a.b) && !window.confirm(`Es läuft schon eine Genehmigung (${bhGenehmigungsStand(a.b)}). Trotzdem neu anfordern?`)) return;
    }
  } catch (e) {
    _bhMeldung(e.message || String(e), 'nicht');
    return;
  }
  // Offene Punkte (Dublette, Rückfrage, Prüfung): vor Genehmigung oder Buchung einmal bestätigen lassen
  const bucht = /^gebucht/i.test(neu.bstatus || '') && !/^gebucht/i.test(a.b.bstatus || '');
  const offenVorher = bhWarnungen(a.r).filter(x => x.vorher);
  if ((anfordern || bucht) && offenVorher.length && !window.confirm(`${anfordern ? 'Genehmigung anfordern' : 'Als gebucht speichern'}, `
    + 'obwohl noch etwas offen ist?\n\n' + offenVorher.map(x => '• ' + x.text).join('\n'))) return;
  // Korrigierte Rechnungsnummer und Lieferant
  const merkenBox = dlg.querySelector('#bh-merken');
  const korr = bhKopfAenderungen({ nummer: a.r.nummer, lieferant: a.lieferantVorher },
    { nummer: wert('bh-nummer'), lieferant: wert('bh-lieferant'), bestaetigen: !!(merkenBox && merkenBox.checked) });
  felder = Object.assign(felder, korr.felder);
  if (!Object.keys(felder).length) { dlg.close(); return; }
  // Fehlende Kopfdaten an die Zieldatei (lesbares PDF), damit der Flow sie findet
  const kopf = bhKopfdaten(a.r, a.r.bhQuelle);
  felder = Object.assign({}, kopf, felder);
  const vorher = Object.assign({}, a.r);

  const knopf = dlg.querySelectorAll('.ug-aktionen button');
  knopf.forEach(k => { k.disabled = true; });
  _bhMeldung('Wird gespeichert…');
  try {
    if (anfordern && a.anlagenLaden) felder.GenehmigungAnlagen = await _bhAnlagenSpeichern(a);
    await bhSchreiben(a.r, felder);
    _bhUebernehmen(a.r, felder);
    // Kopfdaten in den geladenen Daten nachziehen (Zieldatei und Zeile)
    const z = a.r.bhQuelle || a.r;
    if (felder.Title) {
      z.titel = z.nummer = a.r.nummer = felder.Title;
      z.nummerAusDatei = a.r.nummerAusDatei = false;
    }
    if (felder.Rechnungssteller) z.steller = felder.Rechnungssteller;
    if (kopf.Nettobetrag != null) z.netto = kopf.Nettobetrag;
    if (kopf.Bruttobetrag != null) z.brutto = kopf.Bruttobetrag;
    if (kopf.Waehrung) z.waehrungFeld = kopf.Waehrung;
    // Lieferant bestätigen und im Register merken (Name, USt-IdNr., Schreibweise aus dem PDF)
    if (korr.merken && typeof ugBestaetigen === 'function') {
      try {
        await ugBestaetigen(vorher, korr.name);
      } catch (e) {
        _bhMeldung(`Gespeichert, aber der Lieferant ist nicht gemerkt: ${e.message || e}`, 'nicht');
        knopf.forEach(k => { k.disabled = false; });
        if (typeof a.onGespeichert === 'function') a.onGespeichert();
        return;
      }
    }
    // Genehmiger und abas-Adresse für die nächsten Vorschläge merken (mit Namen, falls gewählt)
    if (felder.GenehmigungAnfordern) {
      const namen = Object.assign({}, JSON.parse(dlg.querySelector('#bh-genehmiger').dataset.namen || '{}'),
        JSON.parse(dlg.querySelector('#bh-abasan').dataset.namen || '{}'));
      const mails = String(felder.GenehmigungAn || '').split(';').concat([felder.AbasInfoAn || ''])
        .map(m => m.trim()).filter(Boolean);
      _bhZuletztMerken(mails.map(m => ({ name: namen[m.toLowerCase()] || '', mail: m })));
    }
    dlg.close();
    if (typeof a.onGespeichert === 'function') a.onGespeichert();
  } catch (e) {
    _bhMeldung(e.message || String(e), 'nicht');
    knopf.forEach(k => { k.disabled = false; });
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { bhWarnungen, BH_FELDER, BH_STATUS, BH_GENEHMIGT, bhAusFeldern, bhZiel, bhZusammen, bhMails,
    bhAenderungen, bhAnforderung, bhKopfdaten, bhKopfAenderungen, bhKopfHinweis, bhGenehmigungsStand, bhInGenehmigung, bhOhneGenehmigung, bhZelle, bhMitEinschaetzung, bhStartReiter, bhReiter,
    bhStatus, bhStatusZelle, bhMarkierenAn, bhStatusWerte, bhMarkierung, BH_STATUS_KLASSISCH,
    bhZusatz, bhTag, bhMailErgaenzen, bhGenehmigungsFlow,
    BH_ANLAGE, bhAnlagenWahl, bhAnlageGrund, bhAnlagenPruefen, bhAnlagenNamen, bhAnlageAusName, bhAnlagenListe };
}
