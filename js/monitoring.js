/**
 * Rechnungsmonitoring
 * ===================
 * Liest ALLE Rechnungsbibliotheken (ERAR_<Werk> = Eingang, AR_<Werk> = Ausgang)
 * einer eigenen SharePoint-Site aus, gleichzeitig und nur mit den gebrauchten Spalten (die
 * letzten Monate, Älteres auf Klick), aggregiert die
 * Positionen und zeigt KPI-Kacheln + filterbare Tabelle (200 Zeilen je Seite).
 * Nutzt die vorhandene Auth/Graph-Infrastruktur
 * (auth.js, sharepoint.js: acquireToken, SP, _get).
 *
 * Provisionierung der Bibliotheken: scripts/provision-rechnungsmonitoring.ps1
 */

const MON = {
  // MUSS zur provisionierten Site passen (Format: host:/sites/<Name>).
  siteHost: 'dihag.sharepoint.com:/sites/Rechnungsmonitoring',
  libRe: /^(ERAR|AR)_(.+)$/i,   // ERAR_WGC, AR_SHB, ...
  intakeRe: /^Rechnungseingang$/i, // zentrale Eingangsstufe (werkuebergreifend)
  ladeMonate: 6,                 // so weit zurück lädt die Seite beim Öffnen, „Ältere laden“ holt je so viel mehr
  tabelleSeite: 200,             // so viele Zeilen zeichnet die Tabelle auf einmal
  seite: 500,                    // Einträge je Abruf bei Graph
  gleichzeitig: 6,               // so viele Graph-Abrufe laufen höchstens auf einmal (_monGet)
  fensterMax: 12,                // eine große Bibliothek wird in höchstens so vielen Zeitfenstern gleichzeitig gelesen
  zeichnenMs: 300,               // während des Ladens höchstens so oft neu zeichnen
};

/*
 * Spalten, die _monMap und die Bearbeitung (BH_FELDER, nur Eingang) lesen. Nur diese holt das
 * Monitoring. Ohne Auswahl liefert Graph alle Spalten samt Systemspalten, ein Vielfaches an
 * Daten. Lehnt Graph die Auswahl für eine Bibliothek ab, geht es dort ohne weiter (_monOhneAuswahl).
 * Wer _monMap um eine Spalte erweitert, muss sie hier eintragen.
 */
const MON_FELDER = ['FileLeafRef', 'Title', 'Created', 'Richtung', 'Gesellschaft', 'Rechnungssteller', 'RechnungsstellerUStID',
  'Rechnungsempfaenger', 'OriginalPdfName', 'Rechnungsdatum', 'Eingangszeitpunkt', 'Faelligkeitsdatum', 'AbsenderMail',
  'MailVorgang', 'Rechnungsart', 'Bruttobetrag', 'Nettobetrag', 'Bestellnummer', 'Waehrung', 'Format', 'Verarbeitungsstatus',
  'Konformitaet', 'Fehlermeldung', 'ValidierungsMeldung', '_ComplianceTag', 'GoBDArchiviert', 'Buchung', 'Formatmangel',
  'ManuellePruefung', 'ManuellePruefungGrund', 'Rueckfrage', 'KonvertiertesPdf', 'KreditorAktion'];
const _monOhneAuswahl = new Set();   // Bibliotheken, bei denen Graph die Feldauswahl abgelehnt hat

/** Feldauswahl für Graph ($expand), je nach Richtung der Bibliothek. */
function _monFelderAuswahl(lib) {
  if (_monOhneAuswahl.has(lib.id)) return 'fields';
  const bh = lib.richtung !== 'Ausgang' && typeof BH_FELDER === 'object'
    ? Object.values(BH_FELDER).concat(typeof bhZusatz === 'function' ? Object.values(bhZusatz(lib.werk)) : []) : [];
  // Versandweg der Ausgangsrechnung (ERPQuelle, z. B. „Versendet über OPTI (RGU) an …“), nur in AR_<Werk>
  const aus = lib.richtung === 'Ausgang' ? ['ERPQuelle'] : [];
  return `fields($select=${Array.from(new Set(MON_FELDER.concat(bh, aus))).join(',')})`;
}

let _monRecords = [];
let _monRows = [];     // aktuell angezeigte Zeilen (Index fuer Buttons in der Tabelle)
let _monZeigen = MON.tabelleSeite;  // gezeichnete Zeilen, waechst mit „Weitere anzeigen“
let _monAnsicht = '';               // Filter + Sortierung beim letzten Zeichnen
let _monLadeLauf = 0;               // laufender Ladevorgang (ein neuer bricht den alten ab)
let _monLaedt = false;
let _monAufruf = null;               // Argumente des letzten loadMonitoring (für „Aktualisieren“)
let _monSiteId = '';                 // Monitoring-Site (Versionsverlauf)
const _monSpaltenTitel = new Map();  // Liste -> Promise<Map(interner Name -> Anzeigename)>
let _monLibs = [];                  // geladene Bibliotheken (für die Werk-Auswahl)
let _monDateien = [];               // alle geladenen Dateien (neu zusammenfassen nach Einstellungen)
let _monAb = '';                    // geladen sind Dateien ab diesem Tag (JJJJ-MM-TT), Älteres erst auf Klick
const _monWeiter = new Map();       // Bibliothek -> Adresse der nächsten Seite, wenn dort noch Älteres liegt
let _monStand = null;               // Angaben für die Zeile unter dem Titel
const _monOffen = new Set();        // aufgeklappte Zeilen (Schlüssel: Werk|Richtung|Datei)
let _monBeobachter = null;          // lädt beim Scrollen die nächste Seite der Tabelle
let _monDichte = 'kompakt';         // kompakt | gross (im Browser gemerkt)
let _monAnsichtWerk = '';           // Werk, dessen Reihenfolge und Breiten die Tabelle gerade nutzt
let _monGriffZeit = 0;              // Ende des letzten Ziehens (danach kein Sortier-Klick)
const _monFilter = { werk: '', richtung: '', klass: '', konform: '', buchung: '', status: '', bstatus: '', genehmigt: '', datumArt: '', from: '', to: '', q: '', flag: '' };
// Neueste Vorgänge oben: nach Erstelldatum der Datei, -1 = absteigend
let _monSort = { key: 'erstellt', dir: -1 };

/* ── Laden ──────────────────────────────────────────────────────────── */

async function loadMonitoring(accessList, optionen) {
  _monAufruf = { accessList, optionen };
  const sub = document.getElementById('mon-subtitle');
  if (sub) sub.textContent = 'Rechnungsbibliotheken werden geladen…';

  try {
    const token = await acquireToken(SP.scopes);
    if (!token) return; // Redirect zu Microsoft läuft

    // Site auflösen
    let site;
    try {
      site = await _get(`${SP.graphBase}/sites/${MON.siteHost}`, token);
    } catch (e) {
      return _monShowSetup('Monitoring-Site nicht gefunden',
        `Erwartet: ${MON.siteHost}. Site im Admin-Center anlegen und `
        + `scripts/provision-rechnungsmonitoring.ps1 ausführen.`);
    }
    const siteId = site.id;
    _monSiteId = siteId;

    // Bibliotheken der Site ermitteln
    const listsRes = await _get(
      `${SP.graphBase}/sites/${siteId}/lists?$select=id,name,displayName,list&$top=200`, token);

    // Was der Benutzer je Werk sehen darf (Rolle FIBU oder Vertrieb, js/access.js), null = alles
    const richtungen = optionen && 'richtungen' in optionen ? optionen.richtungen
      : (accessList && accessList.length ? Object.fromEntries(accessList.map(w => [String(w).toLowerCase(), ['Eingang', 'Ausgang']])) : null);
    const libs = (listsRes.value || [])
      .map(l => {
        const nm = l.name || l.displayName || '';
        const m = MON.libRe.exec(nm);
        if (m) {
          return {
            id: l.id, name: nm,
            richtung: m[1].toUpperCase() === 'ERAR' ? 'Eingang' : 'Ausgang',
            werk: m[2].toUpperCase(),
          };
        }
        // Zentrale Eingangsstufe: Werk noch nicht bekannt (wird beim Einsortieren gesetzt).
        if (MON.intakeRe.test(nm)) {
          return { id: l.id, name: nm, richtung: 'Eingang', werk: '', intake: true };
        }
        return null;
      })
      .filter(Boolean)
      .filter(l => _monLibErlaubt(l, richtungen));

    if (!libs.length) {
      return _monShowSetup('Keine Rechnungsbibliotheken vorhanden',
        'Auf der Site wurden keine Bibliotheken ERAR_<Werk> / AR_<Werk> gefunden '
        + '(bzw. keine, auf die Sie Zugriff haben). Provisionierungsskript ausführen.');
    }

    // Einschätzungen zur 800k-Umsatzgrenze (js/umsatzgrenze.js), Mailaufträge (Liste KreditorMails)
    // und die Vorgaben der Bearbeitung (js/bearbeitung.js) sind klein. Sie laden gleichzeitig mit den
    // Bibliotheken, gezeichnet wird aber erst, wenn sie da sind: Die Zeilen zeigen dann gleich Badges
    // und Lieferantennamen. Fehler sind nicht fatal. Register und Mailaufträge gehören zum Eingang:
    // Wer nur den Ausgang sieht (Vertrieb), lädt sie nicht und bekommt auch keinen Hinweis, dass das
    // Register fehlt.
    const nurAusgang = !!richtungen && !Object.values(richtungen).some(r => r.includes('Eingang'));
    if (nurAusgang && typeof _ug !== 'undefined') { _ug.fehler = ''; _ug.mails = {}; _ug.mailListId = null; }
    const vorab = Promise.all([
      !nurAusgang && typeof ugLaden === 'function' ? ugLaden(siteId, token) : null,
      !nurAusgang && typeof ugMailsLaden === 'function' ? ugMailsLaden(siteId, token, listsRes.value || []) : null,
      typeof bhLaden === 'function' ? bhLaden(siteId, token) : null,
    ].map(p => Promise.resolve(p).catch(e => console.warn('Monitoring: Vorab-Daten nicht geladen:', e))));
    _monLibs = libs;
    // Zugewiesenes Werk vorwählen (Einstellungen), sonst „Alle Werke“
    const standardWerk = String((optionen && optionen.standardWerk) || '').toUpperCase();
    if (standardWerk && libs.some(l => l.werk === standardWerk)) _monFilter.werk = standardWerk;

    // Bibliotheken gleichzeitig laden (höchstens MON.gleichzeitig Abrufe auf einmal), das gewählte
    // Werk zuerst. Die Tabelle füllt sich schon während des Ladens. Eine Bibliothek mit Fehler hält
    // die anderen nicht auf.
    const lauf = ++_monLadeLauf;
    const recs = [];
    _monDateien = recs;
    _monAb = _monVorMonaten(new Date(), MON.ladeMonate);
    _monWeiter.clear();
    _monRecords = [];
    _monLaedt = true;
    _monVorabFertig = false;
    _monBuildFilterOptions(libs);
    const setup = document.getElementById('mon-setup');
    if (setup) setup.style.display = 'none';
    document.getElementById('mon-body').style.display = '';
    _monApply();
    vorab.then(() => {
      if (lauf !== _monLadeLauf) return;
      _monVorabFertig = true;
      _monUpdateBald(recs, lauf);
    });

    const fehlerLibs = await _monLibsLaden(libs, token, lauf);
    await vorab;
    if (lauf !== _monLadeLauf) return;
    _monVorabFertig = true;
    _monZeichnenAbbrechen();
    _monLaedt = false;
    if (fehlerLibs.length === libs.length) {
      return _monShowSetup('Fehler beim Laden',
        `Keine Bibliothek ließ sich lesen (${fehlerLibs.join(', ')}). Details in der Browser-Konsole.`);
    }
    _monUpdate(recs);
    _monStand = { libs: libs.length - fehlerLibs.length, nurAusgang, fehlerLibs, zeit: new Date(), teil: null };
    _monStandZeigen();
    // Inhalt der Dubletten vergleichen (Prüfsummen nachladen), nicht fatal
    _monDublettenInhalt(lauf, token).catch(e => console.warn('Monitoring: Dubletten-Vergleich:', e));
  } catch (e) {
    _monLaedt = false;
    _monShowSetup('Fehler beim Laden', e.message || String(e));
  }
}

/**
 * Bibliotheken gleichzeitig laden, liefert die Namen derer mit Fehler (in der Reihenfolge von
 * libs). Das gewählte Werk kommt zuerst dran, wie viele Abrufe gleichzeitig laufen, regelt
 * _monGet. Die Dateien kommen nach recs. Mit sofort = true wird höchstens alle MON.zeichnenMs
 * gezeichnet, mit sofort = false (Aktualisieren eines Werks) bleiben die alten Zeilen stehen,
 * bis alles da ist. Am Ende stehen die Dateien geordnet wie früher (_monSortiert).
 */
async function _monLibsLaden(libs, token, lauf, recs = _monDateien, sofort = true) {
  const sub = document.getElementById('mon-subtitle');
  const fehlerLibs = [];
  let fertig = 0;
  const zeile = () => {
    if (sub && lauf === _monLadeLauf) sub.textContent = `Lade ${libs.length} Bibliothek(en), ${fertig} fertig · ${recs.length} Datei(en) bisher…`;
  };
  zeile();
  const werk = _monFilter.werk;
  const zuerst = l => !!werk && l.werk === werk;
  const reihe = libs.filter(zuerst).concat(libs.filter(l => !zuerst(l)));
  await Promise.all(reihe.map(async lib => {
    try {
      await _monFetchLib(_monSiteId, lib, token, seite => {
        if (lauf !== _monLadeLauf) return false;   // neuer Ladevorgang -> diesen abbrechen
        recs.push(...seite);
        if (sofort) _monUpdateBald(recs, lauf);
        zeile();
        return true;
      }, _monAb);
    } catch (e) {
      fehlerLibs.push(lib.name);
      console.warn('Monitoring: Bibliothek nicht geladen:', lib.name, e);
    }
    fertig++;
    zeile();
  }));
  if (lauf !== _monLadeLauf) return fehlerLibs;
  const geordnet = _monSortiert(recs);
  recs.length = 0;
  for (const d of geordnet) recs.push(d);
  return libs.filter(l => fehlerLibs.includes(l.name)).map(l => l.name);
}

/** Dateien in der Reihenfolge wie früher beim Laden nacheinander: nach Bibliothek, darin die neuesten zuerst. */
function _monSortiert(recs) {
  const pos = new Map(_monLibs.map((l, i) => [l.id, i]));
  const rang = d => (pos.has(d.listId) ? pos.get(d.listId) : _monLibs.length);
  return recs.slice().sort((a, b) => rang(a) - rang(b)
    || (a.erstellt < b.erstellt ? 1 : a.erstellt > b.erstellt ? -1 : 0)
    || (Number(b.itemId) || 0) - (Number(a.itemId) || 0));
}

// Während des Ladens nicht nach jeder Seite neu zeichnen (das fasst jedes Mal alle Dateien neu
// zusammen), sondern höchstens alle MON.zeichnenMs. Vor den Vorab-Daten wird nicht gezeichnet.
let _monZeichnenTimer = null;
let _monVorabFertig = true;
function _monUpdateBald(recs, lauf) {
  if (_monZeichnenTimer) return;
  _monZeichnenTimer = setTimeout(() => {
    _monZeichnenTimer = null;
    if (lauf !== _monLadeLauf || !_monVorabFertig) return;
    _monUpdate(_monSortiert(recs));
  }, MON.zeichnenMs);
}

function _monZeichnenAbbrechen() {
  if (_monZeichnenTimer) clearTimeout(_monZeichnenTimer);
  _monZeichnenTimer = null;
}

/** Tag „monate“ Monate vor dem Datum als JJJJ-MM-TT. */
function _monVorMonaten(datum, monate) {
  const d = new Date(datum);
  d.setMonth(d.getMonth() - monate);
  return d.toISOString().slice(0, 10);
}

/** Zeile unter dem Titel nach dem Laden. */
function _monStandZeigen() {
  const sub = document.getElementById('mon-subtitle');
  const s = _monStand;
  if (sub && s) {
    const einstFehler = typeof _bh !== 'undefined' && _bh.einstFehler;
    const registerFehler = typeof _ug !== 'undefined' && _ug.fehler;
    sub.textContent =
      `${_monRecords.length} Rechnung(en) (${_monDateien.length} Datei(en)) aus ${s.libs} Bibliothek(en) · Stand ${(s.zeit || new Date()).toLocaleString('de-DE')}`
      + (s.teil ? `, ${s.teil.werk} neu geladen ${s.teil.zeit.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : '')
      + (_monWeiter.size ? ` · geladen ab ${_monDate(_monAb)}, Dubletten nur in diesem Zeitraum` : '')
      + (_monGoLiveProbe ? ` · Probeansicht mit Go-live ${_monDate(_monGoLiveProbe)}, nur Anzeige` : '')
      + (s.nurAusgang ? ' · Rolle Vertrieb: nur Ausgangsrechnungen' : '')
      + (s.fehlerLibs.length ? ` · nicht geladen: ${s.fehlerLibs.join(', ')}` : '')
      + (einstFehler ? ` · Spalten-Einstellungen nicht lesbar (${einstFehler}), es gelten die Standardspalten` : '')
      + (registerFehler ? ` · Lieferantenregister nicht lesbar (${registerFehler}), Bestätigen und Merken gehen nicht` : '');
  }
  const knopf = document.getElementById('mon-aeltere');
  if (knopf) {
    knopf.hidden = !_monWeiter.size;
    knopf.disabled = _monLaedt;
    knopf.title = `Rechnungen vor dem ${_monDate(_monAb)} laden, weitere ${MON.ladeMonate} Monate`;
  }
}

/** Knopf „Ältere laden“: die nächsten Monate holen, dort weiter, wo das Laden aufgehört hat. */
async function _monAeltereLaden() {
  if (_monLaedt || !_monWeiter.size) return;
  const token = await acquireToken(SP.scopes);
  if (!token) return;
  const lauf = ++_monLadeLauf;
  _monAb = _monVorMonaten(_monAb + 'T12:00:00Z', MON.ladeMonate);
  _monLaedt = true;
  _monStandZeigen();
  const fehlerLibs = await _monLibsLaden(_monLibs.filter(l => _monWeiter.has(l.id)), token, lauf);
  if (lauf !== _monLadeLauf) return;
  _monZeichnenAbbrechen();
  _monLaedt = false;
  _monUpdate(_monDateien);
  if (_monStand) _monStand.fehlerLibs = fehlerLibs;
  _monStandZeigen();
  _monDublettenInhalt(lauf, token).catch(e => console.warn('Monitoring: Dubletten-Vergleich:', e));
}

/**
 * Welche Bibliotheken lädt „Aktualisieren“ neu? Mit gewähltem Werk nur dessen Bibliotheken
 * (bei gewählter Richtung nur diese) und die Eingangsstufe, in der noch nicht einsortierte
 * Rechnungen aller Werke liegen. null heißt alles neu laden (Alle Werke).
 */
function _monLibsZumAktualisieren(libs, f) {
  if (!f.werk) return null;
  const richtung = _monRichtungBasis(f.richtung);
  const auswahl = libs.filter(l => (l.intake
    ? richtung !== 'Ausgang'
    : l.werk === f.werk && (!richtung || l.richtung === richtung)));
  return auswahl.some(l => !l.intake) ? auswahl : null;
}

/**
 * Dateien der neu geladenen Bibliotheken (ids) gegen die neuen tauschen. Bei einer
 * Bibliothek mit Fehler (fehlerIds) bleiben die alten Dateien. Reihenfolge wie beim
 * ersten Laden: nach Bibliothek, darin wie geliefert.
 */
function _monDateienTauschen(alt, neu, ids, fehlerIds, libs) {
  const pos = new Map(libs.map((l, i) => [l.id, i]));
  const rang = d => (pos.has(d.listId) ? pos.get(d.listId) : libs.length);
  return alt.filter(d => !ids.has(d.listId) || fehlerIds.has(d.listId))
    .concat(neu.filter(d => !fehlerIds.has(d.listId)))
    .sort((a, b) => rang(a) - rang(b));
}

/**
 * Knopf „Aktualisieren“: Mit gewähltem Werk nur dessen Rechnungen neu laden, die anderen
 * Werke bleiben stehen. Geladen wird derselbe Zeitraum wie bisher (auch nach „Ältere
 * laden“). Bei „Alle Werke“ oder solange das erste Laden läuft, wird alles neu geladen.
 */
async function _monAktualisieren() {
  if (!_monAufruf) return;
  const libs = _monLaedt || !_monStand ? null : _monLibsZumAktualisieren(_monLibs, _monFilter);
  if (!libs) {
    return loadMonitoring(_monAufruf.accessList, Object.assign({}, _monAufruf.optionen, { standardWerk: '' }));
  }
  const token = await acquireToken(SP.scopes);
  if (!token) return;
  const knopf = document.getElementById('mon-aktualisieren');
  const werk = _monFilter.werk;
  const lauf = ++_monLadeLauf;
  const ids = new Set(libs.map(l => l.id));
  const weiterVorher = new Map(libs.filter(l => _monWeiter.has(l.id)).map(l => [l.id, _monWeiter.get(l.id)]));
  libs.forEach(l => _monWeiter.delete(l.id));   // von der neuesten Rechnung an laden
  _monLaedt = true;
  if (knopf) knopf.disabled = true;
  _monStandZeigen();
  try {
    // Lieferantenregister und Mailaufträge sind klein und ändern sich durch andere Benutzer
    // und den Versand-Flow. Sie gehören zum Eingang und laden gleichzeitig mit den Bibliotheken.
    const mitEingang = libs.some(l => l.richtung === 'Eingang') && !_monStand.nurAusgang;
    const vorab = Promise.all([
      mitEingang && typeof ugLaden === 'function' ? ugLaden(_monSiteId, token) : null,
      mitEingang && typeof ugMailsLaden === 'function' && typeof _ug !== 'undefined'
        ? ugMailsLaden(_monSiteId, token, _ug.mailListId ? [{ id: _ug.mailListId, name: UG.mailListe }] : []) : null,
    ]);
    vorab.catch(() => {});   // ein Fehler kommt unten beim await an
    const neu = [];
    const fehlerLibs = await _monLibsLaden(libs, token, lauf, neu, false);
    await vorab;
    if (lauf !== _monLadeLauf) return;
    const fehlerIds = new Set(libs.filter(l => fehlerLibs.includes(l.name)).map(l => l.id));
    for (const [id, url] of weiterVorher) if (fehlerIds.has(id)) _monWeiter.set(id, url);
    _monDateien = _monDateienTauschen(_monDateien, neu, ids, fehlerIds, _monLibs);
    _monLaedt = false;
    _monUpdate(_monDateien);
    const s = _monStand;
    s.fehlerLibs = s.fehlerLibs.filter(name => !libs.some(l => l.name === name)).concat(fehlerLibs);
    s.libs = _monLibs.length - s.fehlerLibs.length;
    s.teil = { werk, zeit: new Date() };
    _monStandZeigen();
    _monDublettenInhalt(lauf, token).catch(e => console.warn('Monitoring: Dubletten-Vergleich:', e));
  } catch (e) {
    // Alte Zeilen bleiben, „Ältere laden“ macht dort weiter, wo es vorher stand
    for (const [id, url] of weiterVorher) if (!_monWeiter.has(id)) _monWeiter.set(id, url);
    console.warn('Monitoring: Aktualisieren:', e);
  } finally {
    if (lauf === _monLadeLauf) { _monLaedt = false; _monStandZeigen(); }
    if (knopf) knopf.disabled = false;
  }
}

/**
 * Darf die Bibliothek geladen werden? richtungen: null = alles (Admin), sonst je Werk die
 * erlaubten Richtungen, z. B. { shb: ['Ausgang'] } für den Vertrieb. Die zentrale
 * Eingangsstufe ist werkübergreifend und nur für den, der irgendwo Eingangsrechnungen sieht.
 * Das steuert nur die Oberfläche, lesen darf man, was SharePoint erlaubt.
 */
function _monLibErlaubt(lib, richtungen) {
  if (!richtungen) return true;
  if (lib.intake) return Object.values(richtungen).some(r => r.includes('Eingang'));
  return (richtungen[String(lib.werk || '').toLowerCase()] || []).includes(lib.richtung);
}

// Geladene Dateien zu Rechnungen zusammenfassen und neu zeichnen. Läuft nach jeder
// Seite: XML + PDF + KoSIT-Bericht derselben Rechnung werden EINE Zeile, echte
// Dubletten (Nummer + Aussteller) gekennzeichnet.
function _monUpdate(recs) {
  _monRecords = _monGroup(recs);
  _monMarkDupes(_monRecords);
  // Filter immer aus den neuen Zeilen füllen. Vor dem 18.12.2026 geschah das nur bei Zwischenständen:
  // Wer nur ein Werk lädt (SCH), war vorher fertig, und „Status“ blieb ausgeblendet.
  _monBuildFilterOptions(_monLibs);
  _monSyncControls();
  _monApply();
}

// Höchstens MON.gleichzeitig Graph-Abrufe auf einmal. Wer warten muss, bekommt den Platz direkt
// vom fertigen Abruf übergeben (so läuft nie einer zu viel).
let _monAktiv = 0;
const _monWartend = [];
async function _monPlatz() {
  if (_monAktiv < MON.gleichzeitig) { _monAktiv++; return; }
  await new Promise(res => _monWartend.push(res));
}
function _monPlatzFrei() {
  const naechster = _monWartend.shift();
  if (naechster) naechster(); else _monAktiv--;
}

// Graph-GET mit Wiederholung bei Drosselung (429) oder kurzzeitig nicht verfügbar
// (503): wartet Retry-After ab, sonst 2, 4, 8, 16 Sekunden. Der Prefer-Kopf erlaubt
// Filter auf Created auch, wo die Spalte (noch) keinen Index hat.
async function _monGet(url, token) {
  await _monPlatz();
  try {
    for (let versuch = 0; ; versuch++) {
      const resp = await fetch(url, {
        headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json',
          'Prefer': 'HonorNonIndexedQueriesWarningMayFailRandomly' },
      });
      if (resp.ok) return resp.json();
      if ((resp.status === 429 || resp.status === 503) && versuch < 4) {
        const s = Number(resp.headers.get('Retry-After'));
        const warten = (s > 0 ? Math.min(s, 60) : 2 ** (versuch + 1)) * 1000;
        await new Promise(res => setTimeout(res, warten));
        continue;
      }
      const msg = await resp.text();
      throw new Error(`Graph GET (${resp.status}): ${msg.slice(0, 300)}`);
    }
  } finally {
    _monPlatzFrei();
  }
}

// Eine Bibliothek abrufen, NEUESTE ZUERST (fields/Created desc): so stehen die aktuellen
// Rechnungen vorn, statt in der Graph-Default-Reihenfolge (ID aufsteigend = älteste zuerst).
// $orderby verlangt jenseits von 5000 Items eine indizierte Created-Spalte (Provisioning:
// provision-rechnungsmonitoring.ps1). Wird die Sortierung abgelehnt (noch nicht indiziert),
// wird ungeordnet alles geladen. Lehnt Graph die Feldauswahl ab, geht es ohne weiter.
//
// Ist die erste Seite voll und reicht noch nicht bis zum Tag „ab“, liest der Abruf den Rest des
// Zeitraums in Zeitfenstern gleichzeitig (_monFenster) statt Seite für Seite nacheinander. Geht
// das nicht, geht es Seite für Seite weiter. Reicht eine Seite vor den Tag „ab“, endet der Abruf,
// und _monWeiter merkt sich, wo „Ältere laden“ weitermacht: die nächste Seite oder eine Abfrage
// ab dem Tag „ab“ abwärts. Ein zweiter Aufruf macht dort weiter. Jede Seite geht sofort an
// onSeite(datensaetze). Gibt onSeite false zurück, endet der Abruf (neuer Ladevorgang gestartet).
async function _monFetchLib(siteId, lib, token, onSeite, ab) {
  const basis = () => `${SP.graphBase}/sites/${siteId}/lists/${lib.id}/items?$select=id,webUrl,createdDateTime`
    + `&$expand=${_monFelderAuswahl(lib)}&$top=${MON.seite}`;
  const sortiert = () => `${basis()}&$orderby=fields/Created desc`;
  const fortsetzung = _monWeiter.get(lib.id) || '';
  _monWeiter.delete(lib.id);
  const gesehen = new Set();
  // Einträge einer Antwort als Datensätze, jeder Eintrag nur einmal (Fenster und Seiten können sich überlappen)
  const datensaetze = page => {
    const seite = [];
    for (const it of (page.value || [])) {
      if (gesehen.has(it.id)) continue;
      gesehen.add(it.id);
      const f = it.fields || {};
      if (!f.FileLeafRef && !f.Title) continue;             // Ordner / Leerzeilen überspringen
      seite.push(_monMap(it, f, lib));
    }
    return seite;
  };
  const aeltester = page => {
    const v = page.value || [];
    return v.length ? String(v[v.length - 1].createdDateTime || (v[v.length - 1].fields || {}).Created || '') : '';
  };

  let ordered = true;
  let page;
  if (fortsetzung) {
    try {
      page = await _monGet(fortsetzung, token);
    } catch (e) {
      _monWeiter.set(lib.id, fortsetzung);   // beim nächsten Klick dort weiter
      throw e;
    }
  } else {
    try {
      page = await _monGet(sortiert(), token);
    } catch (e) {
      page = null;
    }
    if (!page && !_monOhneAuswahl.has(lib.id)) {
      _monOhneAuswahl.add(lib.id);   // vielleicht nur die Feldauswahl: ohne sie noch einmal sortiert
      try { page = await _monGet(sortiert(), token); } catch (e) { page = null; }
    }
    if (!page) {
      ordered = false;               // Sortierung nicht möglich (unindiziert): ungeordnet alles
      page = await _monGet(basis(), token);
    }
  }

  let url = page['@odata.nextLink'] || null;
  if (onSeite(datensaetze(page)) === false) return;
  let alt = aeltester(page);
  const voll = (page.value || []).length >= MON.seite * 0.9;
  if (url && ordered && ab && alt && alt >= ab && voll) {
    const ergebnis = await _monFenster(lib, token, basis, ab, alt, page, datensaetze, onSeite);
    if (ergebnis === 'abbruch') return;
    if (ergebnis === 'fertig') {
      await _monAelteresMerken(siteId, lib, token, sortiert, ab);
      return;
    }
    // Fenster gingen nicht: Seite für Seite weiter, schon Gelesenes zählt nicht doppelt
  }
  while (url) {
    if (ordered && ab && alt && alt < ab) { _monWeiter.set(lib.id, url); return; }
    try {
      page = await _monGet(url, token);
    } catch (e) {
      if (ordered) _monWeiter.set(lib.id, url);   // beim nächsten Klick dort weiter
      throw e;
    }
    if (onSeite(datensaetze(page)) === false) return;
    alt = aeltester(page) || alt;
    url = page['@odata.nextLink'] || null;
  }
}

/**
 * Den Rest des Zeitraums (vom Tag „ab“ bis zum ältesten Eintrag der ersten Seite) in Zeitfenstern
 * gleichzeitig lesen. Die Zahl der Fenster schätzt sich aus der ersten Seite: So viele Einträge,
 * wie sie in ihrer Zeitspanne hatte, erwartet der Abruf im Rest je gleich langer Spanne, höchstens
 * MON.fensterMax Fenster. Liefert 'fertig', 'abbruch' (neuer Ladevorgang) oder 'fehler'.
 * Gemessen im RMS (16.11.2026): 8.161 Einträge nacheinander 42 s, in acht Fenstern 7 s.
 */
async function _monFenster(lib, token, basis, ab, bis, erste, datensaetze, onSeite) {
  const von = Date.parse(ab + 'T00:00:00Z');
  const ende = Date.parse(bis) + 1000;   // die Sekunde des ältesten Eintrags gehört noch dazu
  const v = erste.value || [];
  const spanne = Date.parse(v[0].createdDateTime) - Date.parse(v[v.length - 1].createdDateTime);
  if (!(ende > von) || isNaN(spanne)) return 'fehler';
  const erwartet = v.length * (ende - von) / Math.max(spanne, 3600000);
  const n = Math.max(1, Math.min(MON.fensterMax, Math.ceil(erwartet / MON.seite)));
  const grenze = i => new Date(von + (ende - von) * i / n).toISOString();
  const ABBRUCH = {};
  try {
    await Promise.all(Array.from({ length: n }, async (_, i) => {
      let url = `${basis()}&$filter=fields/Created ge '${grenze(i)}' and fields/Created lt '${grenze(i + 1)}'`;
      while (url) {
        const page = await _monGet(url, token);
        if (onSeite(datensaetze(page)) === false) throw ABBRUCH;
        url = page['@odata.nextLink'] || null;
      }
    }));
  } catch (e) {
    if (e === ABBRUCH) return 'abbruch';
    console.warn('Monitoring: Zeitfenster nicht lesbar, weiter Seite für Seite:', lib.name, e);
    return 'fehler';
  }
  return 'fertig';
}

/** Gibt es in der Bibliothek Älteres als den Tag „ab“? Dann merkt sich „Ältere laden“ die Abfrage dafür. */
async function _monAelteresMerken(siteId, lib, token, sortiert, ab) {
  const aelter = `${sortiert()}&$filter=fields/Created lt '${ab}T00:00:00Z'`;
  try {
    const probe = await _monGet(`${SP.graphBase}/sites/${siteId}/lists/${lib.id}/items?$select=id`
      + `&$expand=fields($select=Created)&$filter=fields/Created lt '${ab}T00:00:00Z'&$top=1`, token);
    if ((probe.value || []).length) _monWeiter.set(lib.id, aelter);
  } catch (e) {
    _monWeiter.set(lib.id, aelter);   // unklar: Knopf lieber zeigen
  }
}

function _monMap(it, f, lib) {
  const num = v => (typeof v === 'number' ? v : (v == null || v === '' ? null : parseFloat(v)));

  // Dateiname zerlegen: Endung + Sidecar-Typ (KoSIT-Bericht / lesbares PDF) erkennen,
  // damit XML, PDF und Bericht derselben Rechnung zusammengefasst werden können.
  const file = String(f.FileLeafRef || '');
  const ext  = (file.match(/\.(pdf|xml)$/i) || ['', ''])[1].toLowerCase();
  let stem   = file.replace(/\.(pdf|xml)$/i, '');
  let sidecar = '';
  if (/_kosit-?bericht$/i.test(stem)) { sidecar = 'kosit';  stem = stem.replace(/_kosit-?bericht$/i, ''); }
  else if (/_lesbar$/i.test(stem))    { sidecar = 'lesbar'; stem = stem.replace(/_lesbar$/i, ''); }

  // baseKey = Dateiname ohne Endung/Sidecar/Datum -> Gruppierungsschlüssel.
  // (Title ist im Flow oft leer ODER der ganze Dateiname -> zum Gruppieren untauglich.)
  // Das Datum „_JJJJMMTT“ hängt nur der Konverter im Ausgang an. Im Eingang sind Ziffern am
  // Ende Scanner- oder Rechnungsnummern („Scan_004711“, „Scan_004712“) und bleiben stehen,
  // sonst würden zwei Rechnungen zu einer Zeile.
  const ausgang = (lib.richtung || f.Richtung || '') === 'Ausgang';
  const baseKey = ausgang ? stem.replace(/_\d{6,8}$/, '') : stem;
  const titleClean = (f.Title && String(f.Title).trim()) || '';
  // Spalte RechnungsstellerUStID trug bis zur Flow-Korrektur den Namen: nur echte USt-IdNr. nehmen
  const ustidRoh = /^[A-Z]{2}[0-9A-Z]{8,12}$/.test(String(f.RechnungsstellerUStID || '').replace(/\s+/g, ''))
    ? String(f.RechnungsstellerUStID).replace(/\s+/g, '') : '';
  // Im Eingang eines Werks ist seine eigene USt-IdNr. die des Empfängers, nie die des Lieferanten.
  // Der Prüfdienst las sie bis 19.11.2026 bei DSO („KD-UST-Id-Nr.“), davor bei LEG und EWA. Die
  // Nummer einer anderen Konzerngesellschaft bleibt: Sie liefert dann wirklich (Umlage der Holding).
  const werkDerDatei = (lib.werk || f.Gesellschaft || '').toString();
  const ustid = !ausgang && typeof vatDesWerks === 'function' && ustidRoh && ustidRoh === vatDesWerks(werkDerDatei) ? '' : ustidRoh;
  // Anzeige-Nr.: echter Title, sonst aus dem Dateinamen. Bei XML-Dateien setzt SharePoint
  // den Title selbst auf den Dateinamen, der zählt nicht.
  const titelEcht = _monTitelEcht(titleClean, stem, baseKey) ? titleClean : '';
  const nummer = titelEcht || _monNummerAusDatei(baseKey, ustidRoh, f.Rechnungssteller);
  return {
    file, ext, sidecar, baseKey,
    genAnlage: typeof bhAnlageAusName === 'function' ? bhAnlageAusName(file) : null,
    nummerAusDatei: !titelEcht,
    // Mahnung statt Rechnung (Dateiname, Title oder Name des Anhangs): kein Buchen, keine Einschätzung
    mahnung: (lib.richtung || f.Richtung || '') === 'Eingang' && _monIstMahnung(file, titleClean, f.OriginalPdfName),
    // Eingang der Datei in SharePoint (UTC); neueste Vorgänge stehen oben
    erstellt: (it.createdDateTime || f.Created || '').toString(),
    // Werk aus dem Bibliotheksnamen (AR_SHB -> SHB) = maessgeblich; das Feld
    // Gesellschaft kann leer/falsch sein und wird nur als Fallback genutzt.
    // Eingangsstufe: Werk erst nach Erkennung (Gesellschaft) bekannt, sonst "(Eingang)".
    werk:     (lib.werk || f.Gesellschaft || (lib.intake ? '(Eingang)' : '')).toString(),
    intake:   !!lib.intake,
    richtung: (lib.richtung || f.Richtung || '').toString(),
    nummer,
    // Für den Abruf der Datei (800k-Dialog liest den Lieferanten aus dem PDF)
    listId:   lib.id,
    itemId:   it.id,
    ustid,
    datumAusRechnung: !!f.Rechnungsdatum,
    // Absender der Rechnungsmail (Eingangs-Flow) = Empfänger einer Kreditor-Mail
    absenderMail: (f.AbsenderMail || '').toString().trim(),
    // Versand der Ausgangsrechnung, vom Flow (AR_MEG: „Versendet über OPTI (RGU) an … am …“)
    versand: (f.ERPQuelle || '').toString().trim(),
    // Name des Anhangs, bevor der Flow die Datei nach Rechnungsnummer umbenannt hat
    originalName: (f.OriginalPdfName || '').toString().trim(),
    // Kennung der Eingangsmail (Flow-Lauf): alle Anhänge einer Mail tragen dieselbe
    mailVorgang: (f.MailVorgang || '').toString().trim(),
    art:      (f.Rechnungsart || '').toString(),
    steller:  (f.Rechnungssteller || '').toString(),
    empf:     (f.Rechnungsempfaenger || '').toString(),
    brutto:   num(f.Bruttobetrag),
    netto:    num(f.Nettobetrag),
    bestellnr: (f.Bestellnummer || '').toString(),
    waehrung: (f.Waehrung || 'EUR').toString(),
    waehrungFeld: (f.Waehrung || '').toString(),   // leer = Spalte nicht gesetzt (Kopfdaten fürs lesbare PDF)
    titel:    titleClean,
    // SharePoint liefert Datumsspalten als UTC (27.10. 00:00 Uhr = 2026-10-26T23:00:00Z),
    // deshalb auf den Kalendertag in Deutschland umrechnen
    datum:    _monTag(f.Rechnungsdatum || f.Eingangszeitpunkt || it.createdDateTime || ''),
    faelligkeit: _monTag(f.Faelligkeitsdatum || ''),
    format:   (f.Format || '').toString(),
    status:   (f.Verarbeitungsstatus || '').toString(),
    konform:  (f.Konformitaet || '').toString(),
    // Der WGC-Flow schreibt ohne Fehler einen Zeilenumbruch, das ist keine Meldung
    fehler:   (f.Fehlermeldung || '').toString().trim(),
    // KoSIT-Meldungen: entweder der fertige Klartext-Hinweis (API-Feld "hinweis")
    // oder der rohe meldungenText mit BR-Codes — _monHinweis macht daraus einen Satz.
    meldung:  (f.ValidierungsMeldung || '').toString(),
    // GoBD-Aufbewahrung: maßgeblich ist der TATSÄCHLICHE Purview-Aufbewahrungstag
    // (_ComplianceTag, den Graph als OData__ComplianceTag liefert) — ein nicht-leerer
    // Tag heißt: ein gesperrtes Aufbewahrungslabel liegt an. Fällt der Tag nicht durch
    // (tenantabhängig), greift die vom Flow gespiegelte Boolean-Spalte GoBDArchiviert.
    complianceTag: (f['OData__ComplianceTag'] || f._ComplianceTag || '').toString().trim(),
    gobd:     (f.GoBDArchiviert === true || f.GoBDArchiviert === 1
               || String(f.GoBDArchiviert).toLowerCase() === 'true'),
    // Prüfschritt-/Buchungssteuerung (UStAE/GoBD; /api/intake -> Flow -> SharePoint):
    buchung:               _monBuchungText(f.Buchung),
    formatmangel:          _monBool(f.Formatmangel),
    manuellePruefung:      _monBool(f.ManuellePruefung),
    manuellePruefungGrund: (f.ManuellePruefungGrund || '').toString(),
    rueckfrage:            _monBool(f.Rueckfrage),
    konvertiert:           _monBool(f.KonvertiertesPdf),
    kreditorAktion:        (f.KreditorAktion || '').toString(),
    // Bearbeitung durch die Buchhaltung (js/bearbeitung.js): Varialnummer, Kontierung,
    // Genehmigung usw.; ersetzt die Eingangsrechnungsliste auf gruppe_wgc
    bh:       typeof bhAusFeldern === 'function' ? bhAusFeldern(f) : null,
    url:      (it.webUrl || '').toString(),
  };
}

/** Robust auf Boolean lesen (SharePoint liefert true/1/"true"/"1"). */
function _monBool(v) {
  return v === true || v === 1 || String(v).toLowerCase() === 'true' || String(v) === '1';
}

/** Ist der Title eine Rechnungsnummer und nicht nur der Dateiname (mit oder ohne Endung)? */
/** Sieht eine Eingangsdatei nach Mahnung oder Zahlungserinnerung aus (Dateiname, Title, Anhangname)? */
const MON_MAHNUNG = /mahn(ung|stufe|schreiben)|zahlungs-?\s?erinnerung|(^|[^a-zäöü])erinnerung|payment reminder|dunning|(^|[^a-z])reminder/i;
function _monIstMahnung(...texte) {
  return texte.some(t => MON_MAHNUNG.test(String(t || '')));
}

/**
 * Markierung von Hand anwenden: „Mahnung“ macht die Zeile zur Mahnung, „Information“ und
 * „Zahlungsavis“ zur Information (auch wenn der Name nach Mahnung aussah, r.avis für die Anzeige),
 * ohne Markierung gilt die Erkennung am Namen.
 */
function _monMarkierungAnwenden(r) {
  const m = r.markierung || '';
  r.avis = m === 'Zahlungsavis';
  r.info = m === 'Information' || r.avis;
  r.mahnung = m === 'Mahnung' || (!r.info && !!r.mahnungAuto);
}

/** Keine Rechnung (Mahnung oder Information): kein Buchen, keine Einschätzung, keine Dublette. */
function _monKeineRechnung(r) {
  return !!r && (!!r.mahnung || !!r.info);
}

function _monTitelEcht(titel, stem, baseKey) {
  const t = String(titel || '').trim();
  if (!t || /\.(pdf|xml)$/i.test(t) || /_kosit-?bericht$|_lesbar$/i.test(t)) return false;
  const k = t.toLowerCase();
  if (k === String(stem || '').toLowerCase()) return false;
  // Ausgang „4260554_20261106.pdf“ mit Title 4260554: Das Datum gehört nicht zur Nummer, der Title ist echt
  return /_\d{6,8}$/.test(String(stem || '')) || k !== String(baseKey || '').toLowerCase();
}

/**
 * Rechnungsnummer aus dem Dateinamen, wenn kein Title da ist. Der Eingangs-Flow benennt
 * Dateien „<Nummer>_<USt-IdNr. oder Lieferant>“ (dateibasis aus /api/intake), bei einer
 * schon vorhandenen Datei mit Zeitstempel „_JJJJMMTThhmmss“ dahinter. Beides gehört nicht
 * zur Nummer.
 */
function _monNummerAusDatei(baseKey, ustid, steller) {
  const s = String(baseKey || '').replace(/_\d{14}$/, '');
  const vat = String(ustid || '').toUpperCase();
  if (vat && s.toUpperCase() === vat) return '';          // ohne Nummer nur die USt-IdNr.
  const m = /^(.+)_([A-Z]{2}[0-9A-Z]{8,12})$/.exec(s);
  if (m && (m[2] === vat || /\d{8}/.test(m[2]))) return m[1];
  // Lieferant als Kürzel, so wie /api/intake es bildet (_dateibasis)
  const kurz = String(steller || '').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\s/g, '_').slice(0, 24).replace(/[^A-Za-z0-9_]/g, '');
  if (kurz && s.length > kurz.length + 1 && s.endsWith('_' + kurz)) return s.slice(0, -kurz.length - 1);
  return s;
}

/* ── Zusammenfassen: XML + PDF + KoSIT-Bericht einer Rechnung = 1 Zeile ── */

function _monGroup(recs) {
  // Eigene Anlagen zur Genehmigung sind keine Rechnungen: erst am Ende an ihre Rechnung hängen
  const eigene = recs.filter(r => r.genAnlage);
  if (eigene.length) recs = recs.filter(r => !r.genAnlage);
  const groups = new Map();
  for (const r of recs) {
    const key = [r.werk, r.richtung, (r.baseKey || r.file || '').toLowerCase()].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const out = [];
  for (const arr of groups.values()) {
    const primaries = arr.filter(r => !r.sidecar);
    // Kopie: das Zusammenfassen läuft beim Laden nach jeder Seite erneut und darf die
    // Dateien selbst nicht verändern, sonst gewinnt beim nächsten Mal eine andere.
    const best = _monBestPrimary(primaries.length ? primaries : arr);
    const primary = Object.assign({}, best);

    // Verknüpfte Dateien der Rechnung (die anderen Repräsentationen + Bericht).
    primary.dateien = [];
    for (const r of arr) {
      if (r === best || !r.url) continue;
      const label = r.sidecar === 'kosit' ? 'KoSIT-Bericht'
                  : r.sidecar === 'lesbar' ? 'Lesbares PDF'
                  : (r.ext ? r.ext.toUpperCase() : 'Datei');
      primary.dateien.push({ label, url: r.url, listId: r.listId, itemId: r.itemId, ext: r.ext });
    }
    // Metadaten aus Geschwisterdateien auffüllen, falls die Primärzeile sie nicht hat.
    for (const key of ['steller', 'empf', 'format', 'status', 'konform', 'fehler', 'meldung', 'faelligkeit']) {
      if (!primary[key]) { const s = arr.find(r => r[key]); if (s) primary[key] = s[key]; }
    }
    if (primary.brutto == null) { const s = arr.find(r => r.brutto != null); if (s) primary.brutto = s.brutto; }
    if (primary.netto == null) { const s = arr.find(r => r.netto != null); if (s) primary.netto = s.netto; }
    if (!primary.bestellnr) { const s = arr.find(r => r.bestellnr); if (s) primary.bestellnr = s.bestellnr; }
    // GoBD-archiviert, sobald IRGENDEINE Datei der Rechnung unter Aufbewahrung liegt
    // (Tag) bzw. der Flow es gesetzt hat; Tag-Wert für den Tooltip merken.
    primary.gobdArchiviert = arr.some(r => r.complianceTag || r.gobd);
    primary.complianceTag = (arr.find(r => r.complianceTag) || {}).complianceTag || '';
    // Prüfschritt-Flags: gesetzt, sobald IRGENDEINE Datei der Rechnung sie trägt.
    primary.formatmangel     = arr.some(r => r.formatmangel);
    primary.manuellePruefung = arr.some(r => r.manuellePruefung);
    primary.rueckfrage       = arr.some(r => r.rueckfrage);
    primary.konvertiert      = arr.some(r => r.konvertiert);
    for (const k of ['buchung', 'manuellePruefungGrund', 'kreditorAktion', 'ustid', 'absenderMail', 'versand', 'mailVorgang', 'originalName']) {
      if (!primary[k]) { const s = arr.find(r => r[k]); if (s) primary[k] = s[k]; }
    }
    // Ausgangsrechnungen: Das gespeicherte Prüfergebnis bleibt, wie es ist. Bis 12/2026 wurde
    // hier alles außer rot auf grün gesetzt. Dadurch zeigte das Monitoring eine Rechnung mit
    // Warnungen (gelb) als grün und Rechnungen ohne Prüfung (nur SHB hat einen Flow, der den
    // Prüfdienst aufruft und den KoSIT-Bericht ablegt) ebenfalls als grün.
    if ((primary.richtung || '').toLowerCase().startsWith('aus')) {
      primary.gobdArchiviert = true;
    }
    // Bis 10/2026 blieb die Buchung bei gelb und rot auf Automatik. Angezeigt wird die
    // heutige Regel des Prüfdienstes: gelb = Unter Vorbehalt, rot = Zurückgewiesen.
    if (/^automatik$/i.test(primary.buchung || '') && (primary.richtung || '') === 'Eingang') {
      if (/^gel/i.test(primary.konform || '')) { primary.buchungAlt = primary.buchung; primary.buchung = 'Unter Vorbehalt'; }
      else if (/^rot/i.test(primary.konform || '')) { primary.buchungAlt = primary.buchung; primary.buchung = 'Zurückgewiesen'; }
      // Prüfdienst war nicht erreichbar: ohne Prüfung nicht auf Automatik (seit 17.11.2026 auch im Prüfdienst)
      else if (_monPruefungOffen(primary)) { primary.buchungAlt = primary.buchung; primary.buchung = 'Unter Vorbehalt'; }
    }
    // Der Flow schreibt bei nicht gelaufener Prüfung „Validiert“ (alles außer rot). Das stimmt nicht.
    if (_monPruefungOffen(primary) && /^validiert$/i.test(primary.status || '')) primary.status = 'Nicht geprüft';
    // "öffnen" muss immer eine Datei treffen: hat die Primärzeile keine URL,
    // die erste verfügbare Geschwisterdatei nehmen.
    if (!primary.url) { const s = arr.find(r => r.url); if (s) primary.url = s.url; }
    // Bearbeitung: eine Datei je Eingangsrechnung trägt die Felder der Buchhaltung.
    if (typeof bhZiel === 'function' && !primary.intake && primary.richtung === 'Eingang'
        && (typeof bhBearbeitenAn !== 'function' || bhBearbeitenAn(primary.werk))) {
      primary.bhQuelle = bhZiel(arr);
      primary.bh = bhZusammen(arr, primary.bhQuelle);
    } else {
      primary.bh = null;
    }
    // Mahnung oder Information von Hand (alle Werke außer SCH, SHB, WGC): steht im
    // Bearbeitungsstatus. Ohne Bearbeiten setzt ihn der Knopf „Status“ an derselben Datei.
    primary.mahnungAuto = !!primary.mahnung;
    primary.markierung = '';
    if (typeof bhMarkierenAn === 'function' && typeof bhZiel === 'function' && !primary.intake
        && primary.richtung === 'Eingang' && bhMarkierenAn(primary.werk)) {
      if (!primary.bh) primary.markQuelle = bhZiel(arr);
      const st = primary.bh ? primary.bh.bstatus : bhZusammen(arr, primary.markQuelle).bstatus;
      primary.markierung = bhMarkierung(st);
    }
    _monMarkierungAnwenden(primary);
    // Rechnungsnummer: Title der Zieldatei (dort speichert „Bearbeiten“ eine Korrektur),
    // sonst der Original-Datei oder einer anderen Datei, sonst aus dem Dateinamen
    const mitTitel = [primary.bhQuelle, best].concat(arr).find(r => r && !r.nummerAusDatei && r.nummer);
    primary.nummer = mitTitel ? mitTitel.nummer : _monNummerAusDatei(primary.baseKey, primary.ustid, primary.steller);
    primary.nummerAusDatei = !mitTitel;
    // Erstellt am: die erste Datei der Rechnung
    primary.erstellt = arr.map(r => r.erstellt).filter(Boolean).sort()[0] || '';
    out.push(primary);
  }
  return _monBeilegen(_monMailVorgaenge(out), eigene);
}

/** Eigene Anlagen zur Genehmigung (js/bearbeitung.js) an die Rechnung hängen, deren Datei sie nennen. */
function _monBeilegen(zeilen, eigene) {
  if (!eigene.length) return zeilen;
  const zu = new Map();
  const key = (listId, itemId) => listId + '|' + itemId;
  for (const r of zeilen) {
    for (const d of [r, r.bhQuelle].concat(r.dateien || [])) {
      if (d && d.itemId && !d.anlage && !zu.has(key(d.listId, d.itemId))) zu.set(key(d.listId, d.itemId), r);
    }
  }
  for (const e of eigene) {
    const r = zu.get(key(e.listId, e.genAnlage.itemId));
    if (!r) continue;                                  // die Rechnung ist noch nicht geladen („Ältere laden“)
    r.anlagen = (r.anlagen || []).concat(e.genAnlage.name);
    r.dateien.push({ label: 'Anlage: ' + e.genAnlage.name, url: e.url, listId: e.listId, itemId: e.itemId, ext: e.ext, anlage: true, eigene: true });
  }
  return zeilen;
}

/** Gerade hochgeladene Datei in die geladenen Daten aufnehmen, damit sie ohne Neuladen an der Rechnung steht. */
function _monDateiNachtragen(listId, it, name) {
  const lib = _monLibs.find(l => l.id === listId);
  if (lib) _monDateien.push(_monMap(it, { FileLeafRef: name, Created: it.createdDateTime }, lib));
}

/* ── Eine Eingangsmail = ein Vorgang ──────────────────────────────────
   Der Eingangs-Flow legt jeden Anhang einzeln ab und schreibt die Kennung der Mail in
   MailVorgang. E-Rechnungen (ZUGFeRD, XRechnung) bleiben je Rechnung eine Zeile, PDF und
   XML derselben Rechnung zählen einmal. Ein normales PDF, das eindeutig eine eigene
   Rechnung ist (_monEigeneRechnung), bekommt ebenfalls eine Zeile. Alle anderen PDFs
   (Leistungsnachweis, Lieferschein, Belege) kommen als Anlagen an die erste Rechnung der
   Mail. Gibt es keine, ist die ganze Mail eine Zeile, vorne das erste PDF mit
   Rechnungsnummer, sonst das erste. Die Archiv-Mail der Flows nimmt seit 19.11.2026 je
   E-Rechnung genau eine Datei ohne die Anlagen: die lesbare PDF aus der XML (XRechnung,
   ZUGFeRD mit Formatmangel oder gelb), sonst das ZUGFeRD-PDF. DSO hängt seit 26.11.2026 die weiteren
   PDFs mit „[Anhang]“ im Namen an. */

// Auch mit gelesener Nummer keine Rechnung: Lieferscheine und Co. tragen eigene Nummern
const MON_KEINE_RECHNUNG = /pro-?forma|mahnung|zahlungserinnerung|lieferschein|lieferavis|bestellung|auftrag|angebot|kontoauszug|schreiben|bericht|nachweis|anlage|anhang|kopie|duplikat|statement|(?:^|[^a-z])(?:agb|cmr)(?:[^a-z]|$)/i;
// „Rechnung“ im Dateinamen. Abkürzungen nur in Großbuchstaben: „RE 123“, nicht „Re: Anfrage“
const MON_RECHNUNG_IM_NAMEN = /rechnung|invoice|gutschrift|abschlag/i;
const MON_RECHNUNG_KURZ = /(?:^|[^A-Za-zÄÖÜäöüß])(?:S?RG|RE|REG|GS)(?:[^A-Za-zÄÖÜäöüß]|$)/;

function _monDateiname(g) {
  return [g.originalName, g.file].filter(Boolean).join(' ').replace(/\.(pdf|xml)\b/gi, ' ');
}

/** Alle Ziffern ohne führende Nullen: „0092658542“ und „RE 92658542“ ergeben dasselbe. */
function _monZiffern(s) {
  return String(s || '').replace(/\D/g, '').replace(/^0+/, '');
}

/**
 * Rechnungsnummer als Ziffern, ab vier Stellen, sonst leer. Eine gelesene Nummer zählt ganz
 * („2026-294“), aus dem Dateinamen nur die längste Folge („RG WGC 261024885“).
 */
function _monNummerKern(g) {
  const quelle = g.nummer || _monDateiname(g);
  const folgen = String(quelle).match(/\d{4,}/g) || [];
  const kern = !g.nummerAusDatei && g.nummer ? _monZiffern(g.nummer)
    : _monZiffern(folgen.sort((x, y) => y.length - x.length)[0]);
  return kern.length >= 4 ? kern : '';
}

/**
 * Ist das PDF eindeutig eine eigene Rechnung? Im Zweifel nein, dann bleibt es Anlage.
 * Der Name sagt Rechnung und es gibt eine Nummer oder einen Betrag, oder Nummer, Betrag
 * und Datum sind alle vorhanden. Eine gelesene Nummer allein reicht nicht.
 */
function _monEigeneRechnung(g) {
  const name = _monDateiname(g);
  // Von Hand markiert (Mahnung, Information): bleibt eine eigene Zeile, damit man es sieht und zurücknehmen kann
  if (g.markierung) return true;
  if (g.mahnung || MON_KEINE_RECHNUNG.test(name)) return false;
  const kern = _monNummerKern(g);
  if ((MON_RECHNUNG_IM_NAMEN.test(name) || MON_RECHNUNG_KURZ.test(name)) && (kern || g.brutto != null)) return true;
  return !!kern && g.brutto != null && !!g.datum;
}

/**
 * Ist das PDF g dieselbe Rechnung wie x (E-Rechnung oder schon erkannte Rechnung der Mail)?
 * Die Nummer der einen steht bei der anderen. Sonst entscheidet der Betrag, aber nur, wenn
 * Nummern fehlen oder g die PDF-Ansicht einer E-Rechnung ohne gelesene Nummer ist. Gleiche
 * Beträge mit verschiedenen Nummern sind getrennte Rechnungen.
 */
function _monGleicheRechnung(x, g) {
  const kernX = _monNummerKern(x), kernG = _monNummerKern(g);
  const steht = (kern, r) => !!kern && [r.nummer, r.originalName, r.file].some(t => _monZiffern(t).includes(kern));
  if (steht(kernX, g) || steht(kernG, x)) return true;
  const gleicherBetrag = x.brutto != null && g.brutto != null && Math.abs(x.brutto - g.brutto) < 0.01;
  const ansicht = /^(xrechnung|zugferd)/i.test(x.format || '') && g.nummerAusDatei;
  return gleicherBetrag && (ansicht || !kernX || !kernG);
}

function _monMailVorgaenge(gruppen) {
  const jeMail = new Map();
  const out = [];
  for (const g of gruppen) {
    if (!g.mailVorgang) { out.push(g); continue; }
    const key = [g.werk, g.richtung, g.mailVorgang].join('|');
    if (!jeMail.has(key)) jeMail.set(key, []);
    jeMail.get(key).push(g);
  }
  for (const arr of jeMail.values()) out.push(..._monMailZusammen(arr));
  return out;
}

function _monMailZusammen(arr) {
  if (arr.length < 2) return arr;
  // Reihenfolge der Anhänge: der Flow legt sie nacheinander ab
  const sortiert = arr.slice().sort((a, b) => String(a.erstellt).localeCompare(String(b.erstellt))
    || String(a.file).localeCompare(String(b.file)));
  const lieferant = r => r.ustid || String(r.steller || '').toLowerCase().replace(/\s+/g, ' ').trim();
  // Bei XML setzt SharePoint den Title selbst auf den Dateinamen, die Nummer steht dann
  // nur im Dateinamen. Für E-Rechnungen zählt sie trotzdem.
  const istERechnung = g => !!g.nummer && /^(xrechnung|zugferd)/i.test(g.format || '');
  const rechnungen = [], anlagen = [];
  for (const g of sortiert) {
    if (!istERechnung(g)) { anlagen.push(g); continue; }
    const gleich = rechnungen.find(x => x.nummer.toLowerCase() === g.nummer.toLowerCase() && lieferant(x) === lieferant(g));
    if (!gleich) { rechnungen.push(g); continue; }
    // zweite Datei derselben Rechnung
    if (g.url) gleich.dateien.push({ label: g.ext ? g.ext.toUpperCase() : 'Datei', url: g.url, listId: g.listId, itemId: g.itemId, ext: g.ext });
    gleich.dateien.push(...g.dateien);
    for (const k of ['steller', 'empf', 'format', 'konform', 'faelligkeit', 'bestellnr', 'ustid']) if (!gleich[k] && g[k]) gleich[k] = g[k];
    if (gleich.brutto == null) gleich.brutto = g.brutto;
    if (gleich.netto == null) gleich.netto = g.netto;
    gleich.gobdArchiviert = gleich.gobdArchiviert || g.gobdArchiviert;
  }
  for (const g of anlagen.slice()) {
    if (!_monEigeneRechnung(g) || rechnungen.some(x => _monGleicheRechnung(x, g))) continue;
    rechnungen.push(g);
    anlagen.splice(anlagen.indexOf(g), 1);
  }
  if (!rechnungen.length) {
    const mitNummer = anlagen.findIndex(g => g.nummer && !g.nummerAusDatei);
    rechnungen.push(anlagen.splice(Math.max(mitNummer, 0), 1)[0]);
  }
  const haupt = rechnungen[0];
  haupt.anlagen = anlagen.map(a => a.originalName || a.file);
  for (const a of anlagen) {
    const name = a.originalName || a.file;
    if (a.url) haupt.dateien.push({ label: 'Anlage: ' + name, url: a.url, listId: a.listId, itemId: a.itemId, ext: a.ext, anlage: true });
    for (const d of a.dateien) haupt.dateien.push(Object.assign({}, d, { label: 'Anlage: ' + name + ' (' + d.label + ')', anlage: true }));
  }
  haupt.erstellt = sortiert.map(r => r.erstellt).filter(Boolean).sort()[0] || haupt.erstellt;
  // Mehrere Rechnungen in einer Mail: jede Zeile nennt die anderen
  if (rechnungen.length > 1) for (const r of rechnungen) r.mailRechnungen = rechnungen.filter(x => x !== r).map(x => x.nummer).filter(Boolean);
  return rechnungen;
}

// Beste Primärzeile: die mit den meisten Metadaten; bei Gleichstand PDF vor XML.
function _monBestPrimary(arr) {
  const score = r => (r.steller ? 2 : 0) + (r.empf ? 2 : 0) + (r.brutto != null ? 1 : 0)
                   + (r.format ? 1 : 0) + (r.konform ? 1 : 0) + (r.ext === 'pdf' ? 0.5 : 0);
  return arr.slice().sort((a, b) => score(b) - score(a))[0];
}

/**
 * Lieferant einer Zeile für den Dublettenvergleich: USt-IdNr., Eintrag im Lieferanten-
 * register und Name (normalisiert). Ausgang: der Kunde.
 */
function _monLieferantKennung(r) {
  const reg = r.richtung === 'Eingang' && typeof ugLieferantFuer === 'function' ? ugLieferantFuer(r) : null;
  const name = r.richtung === 'Eingang' ? (_monPartner(r) || r.steller) : r.empf;
  return { vat: r.richtung === 'Eingang' ? (r.ustid || (reg && reg.vat) || '') : '', reg: reg ? reg.key : '',
    name: String(name || '').toLowerCase().replace(/[^a-z0-9äöüß]+/g, ' ').trim() };
}

/** Derselbe Lieferant? Zwei verschiedene USt-IdNr. sind immer verschiedene Lieferanten. */
function _monGleicherLieferant(a, b) {
  if (a.vat && b.vat) return a.vat === b.vat;
  return !!(a.reg && a.reg === b.reg) || !!(a.name && a.name === b.name);
}

// Wörter, die im Namen eines Anhangs nichts über die Rechnung sagen
const MON_DUBLETTE_FUELLWORT = new Set(['v', 'vom', 'from', 'dated', 'date', 'datum', 'nr', 'no', 'nummer', 'number',
  're', 'rg', 'kopie', 'copy', 'duplikat', 'duplicate']);

// Datumsmuster für _monDublettenNummer: TT.MM.JJJJ (auch mit / oder -, Jahr zwei- oder
// vierstellig) und JJJJ-MM-TT. Nur als eigenständiger Teil, nicht mitten in „10.11.12.13“.
// Einmal gebaut, die Dublettenprüfung läuft nach jeder geladenen Seite über alle Zeilen.
let _monDatumRe = null;
function _monDatumMuster() {
  if (!_monDatumRe) {
    const tag = '(?:0?[1-9]|[12][0-9]|3[01])', monat = '(?:0?[1-9]|1[0-2])';
    const vor = '(?<![0-9]|[0-9][./-])', nach = '(?![0-9]|[./-][0-9])';
    _monDatumRe = [
      new RegExp(`${vor}${tag}([./-])${monat}\\1(?:[0-9]{4}|[0-9]{2})${nach}`, 'g'),
      new RegExp(`${vor}[0-9]{4}-${monat}-${tag}${nach}`, 'g'),
    ];
  }
  return _monDatumRe;
}

/**
 * Rechnungsnummer für den Dublettenvergleich. Ohne Title ist die Nummer oft der Name des
 * Anhangs: „Proformarechnung 9900012345 v. 11.11.2026“ und „Proformarechnung 9900012345“
 * sind dieselbe Rechnung. Datum, „v.“, „Kopie“ und das Wort Rechnung fallen weg, Vorsilben
 * wie Proforma, Storno oder Abschlags bleiben. Führende Nullen zählen nicht. Bleibt keine
 * Ziffer übrig, gilt der ganze Text wie bisher.
 */
function _monDublettenNummer(nummer) {
  const ganz = String(nummer || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const [datum, iso] = _monDatumMuster();
  const rest = ganz
    .replace(datum, ' ')
    .replace(iso, ' ')
    .replace(/pro[ _-]?forma/g, 'proforma')
    .replace(/rechnung(?:en|s)?|invoice/g, ' ')
    .split(/[^a-z0-9äöüß]+/)
    .filter(w => w && !MON_DUBLETTE_FUELLWORT.has(w))
    .map(w => (/^[0-9]+$/.test(w) ? w.replace(/^0+(?=.)/, '') : w))
    .join(' ');
  return /[0-9]/.test(rest) ? rest : ganz;
}

// Dubletten kennzeichnen: dieselbe Rechnungsnummer beim SELBEN Lieferanten im selben
// Werk und in derselben Richtung, verteilt auf mehrere Einträge. Gleiche Nummer bei
// VERSCHIEDENEN Lieferanten ist keine Dublette. Nichts wird gelöscht oder überschrieben.
// Die Nummer vergleicht _monDublettenNummer (ohne Datum, „Kopie“ und Co. im Anhangnamen).
// Den Inhalt vergleicht die Prüfsumme der Originaldateien (_monDublettenInhalt): gleich =
// dieselbe Datei ist mehrfach eingegangen, verschieden = bitte prüfen.
// Setzt r.dublette, r.dubletteArt ('gleich' | 'anders' | '') und r.dubletteInfo.
function _monMarkDupes(records) {
  const groups = new Map();
  for (const r of records) {
    r.dublette = false; r.dubletteArt = ''; r.dubletteInfo = '';
    if (_monKeineRechnung(r)) continue;   // Mahnung trägt meist die Nummer der Rechnung, ist aber keine zweite
    const nr = _monDublettenNummer(r.nummer);
    if (!nr) continue;
    // Ohne Ziffer ist es keine Rechnungsnummer, sondern ein Dateiname wie „TEXT“ oder
    // „Wolff&Müller Quarzsande Rechnung“. Verschiedene Rechnungen desselben Lieferanten
    // wären sonst eine Dublette (EWA, MEG und LEG im November 2026, 15 Zeilen).
    if (!/[0-9]/.test(nr)) continue;
    const kennung = _monLieferantKennung(r);
    if (!kennung.vat && !kennung.reg && !kennung.name) continue;   // ohne Lieferant nicht bewertbar
    const key = [r.werk, r.richtung, nr].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ r, kennung });
  }
  for (const arr of groups.values()) {
    if (arr.length < 2) continue;
    const frei = arr.slice();
    while (frei.length) {
      const erster = frei.shift();
      const gruppe = [erster];
      for (let wuchs = true; wuchs;) {
        wuchs = false;
        for (let i = frei.length - 1; i >= 0; i--) {
          if (gruppe.some(g => _monGleicherLieferant(g.kennung, frei[i].kennung))) { gruppe.push(frei.splice(i, 1)[0]); wuchs = true; }
        }
      }
      if (gruppe.length < 2) continue;
      const hashes = gruppe.map(g => g.r.hash || '');
      const art = hashes.every(Boolean) ? (new Set(hashes).size === 1 ? 'gleich' : 'anders') : '';
      // Eine geprüfte Datei hat die Buchhaltung als die richtige entschieden: bei ihr keine Markierung mehr.
      // Die weiteren Exemplare bleiben markiert, damit sie nicht noch einmal gebucht werden.
      const geprueft = gruppe.filter(g => typeof _monPruefStand === 'function' && _monPruefStand(g.r).fertig);
      const hinweis = geprueft.length ? ' Eine Datei dieser Rechnung ist schon geprüft, diese hier ist ein weiteres Exemplar.' : '';
      for (const { r } of gruppe) {
        if (geprueft.some(g => g.r === r)) continue;
        const name = _monPartner(r) || r.steller || r.empf || '';
        const von = name ? ` von „${name}“` : '';
        r.dublette = true;
        r.dubletteArt = art;
        r.dubletteInfo = (art === 'gleich'
          ? `${gruppe.length}× dieselbe Datei: Rechnung „${r.nummer}“${von} ist mehrfach eingegangen.`
          : art === 'anders'
            ? `${gruppe.length}× Rechnungsnummer „${r.nummer}“${von}, die Dateien unterscheiden sich. Bitte prüfen: Kopie, Korrektur oder neue Rechnung?`
            : `${gruppe.length}× Rechnungsnummer „${r.nummer}“${von}. Mögliche Doppelerfassung, bitte prüfen.`) + hinweis;
      }
    }
  }
}

/**
 * Inhalt der Dubletten vergleichen: Prüfsumme (quickXorHash), die SharePoint je Datei
 * führt, für die Originaldateien der Dubletten nachladen. Danach neu kennzeichnen.
 * Höchstens 120 Abrufe je Laden, ein neuer Ladevorgang bricht ab.
 */
async function _monDublettenInhalt(lauf, token) {
  const offen = _monRecords.filter(r => r.dublette && !r.hash && r.listId && r.itemId).slice(0, 120);
  const dateien = new Map(_monDateien.map(d => [d.listId + '|' + d.itemId, d]));
  let neu = 0;
  // Gleichzeitig, _monGet begrenzt die Zahl der Abrufe
  await Promise.all(offen.map(async r => {
    if (lauf !== _monLadeLauf) return;
    const datei = dateien.get(r.listId + '|' + r.itemId);
    if (!datei || datei.hash) return;
    try {
      const di = await _monGet(`${SP.graphBase}/sites/${_monSiteId}/lists/${r.listId}/items/${r.itemId}/driveItem?$select=id,size,file`, token);
      const h = di && di.file && di.file.hashes;
      datei.hash = (h && (h.quickXorHash || h.sha256Hash || h.sha1Hash)) || '';
      if (datei.hash) neu++;
    } catch (e) {
      console.warn('Monitoring: Prüfsumme nicht lesbar:', r.file, e);
    }
  }));
  if (neu && lauf === _monLadeLauf) _monUpdate(_monDateien);
}

/* ── Filter & Rendering ─────────────────────────────────────────────── */

function _monBuildFilterOptions(libs) {
  const uniq = arr => Array.from(new Set(arr.filter(Boolean))).sort((a, b) => a.localeCompare(b, 'de'));
  _fillSelect('mon-f-werk',    uniq(libs.map(l => l.werk)),              'Alle Werke');
  _fillSelect('mon-f-klass',   uniq(_monRecords.map(r => _monKlass(r))), 'Alle Typen');
  _monAuswahlStand.delete('mon-f-buchung');          // bekommt unten zwei feste Werte angehängt
  _fillSelect('mon-f-buchung', uniq(_monRecords.map(r => r.buchung)),    'Alle Buchung');
  const buchung = document.getElementById('mon-f-buchung');
  if (buchung) buchung.insertAdjacentHTML('beforeend', '<option value="__klein">Kleinbetrag (bis 250 € brutto)</option>'
    + '<option value="__ausland">Lieferant im Ausland (bestätigt)</option>');
  _fillSelect('mon-f-status',  uniq(_monRecords.map(r => r.status)),     'Alle Verarbeitung');
  _monStatusFilterFuellen();
  // Filter der Bearbeitung nur zeigen, wenn ein Werk sie nutzt
  const bh = _monRecords.some(r => r.bh);
  ['mon-f-bstatus', 'mon-f-genehmigt'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = bh ? '' : 'none'; });
}

/**
 * Auswahl der Filter „Status“ und „Genehmigt“: alle Werte, die der Dialog „Bearbeiten“ im Werk anbietet,
 * dazu abweichende Werte, die schon an Rechnungen stehen. Bis 18.12.2026 standen hier nur vorhandene
 * Werte, bei SCH im Testbetrieb also fast keine. Ohne Eintrag gilt eine Rechnung als „Offen“.
 */
function _monStatusAuswahl(recs, werk) {
  const r = recs.filter(x => x.bh && (!werk || x.werk === werk));
  const werke = Array.from(new Set(r.map(x => x.werk)));
  const mit = (vorgabe, da) => {
    const fest = Array.from(new Set(vorgabe));
    return fest.concat(Array.from(new Set(da.filter(Boolean))).filter(v => !fest.includes(v)).sort((a, b) => a.localeCompare(b, 'de')));
  };
  return {
    status: mit(typeof bhStatusWerte === 'function' ? werke.flatMap(w => bhStatusWerte(w)) : [], r.map(x => x.bh.bstatus || 'Offen')),
    genehmigt: mit(typeof BH_GENEHMIGT !== 'undefined' && werke.length ? BH_GENEHMIGT : [], r.map(x => x.bh.genehmigt)),
  };
}

let _monStatusWerk = null;          // Werk, für das die beiden Filter gefüllt sind
function _monStatusFilterFuellen() {
  const f = _monFilter;
  _monStatusWerk = f.werk;
  const a = _monStatusAuswahl(_monRecords, f.werk);
  // Ein gesetzter Filter bleibt sichtbar, auch wenn das gewählte Werk den Wert nicht kennt
  if (f.bstatus && !a.status.includes(f.bstatus)) a.status.push(f.bstatus);
  if (f.genehmigt && !a.genehmigt.includes(f.genehmigt)) a.genehmigt.push(f.genehmigt);
  _fillSelect('mon-f-bstatus', a.status, 'Alle Status');
  _fillSelect('mon-f-genehmigt', a.genehmigt, 'Alle Genehmigt');
  [['mon-f-bstatus', f.bstatus], ['mon-f-genehmigt', f.genehmigt]].forEach(([id, v]) => { const el = document.getElementById(id); if (el) el.value = v; });
}

const _monAuswahlStand = new Map();
function _fillSelect(id, values, allLabel) {
  const el = document.getElementById(id);
  if (!el) return;
  const html = `<option value="">${allLabel}</option>`
    + values.map(v => `<option value="${_esc(v)}">${_esc(v)}</option>`).join('');
  if (_monAuswahlStand.get(id) === html) return;     // unverändert: eine offene Liste nicht zuklappen
  _monAuswahlStand.set(id, html);
  el.innerHTML = html;
}

function _monApply() {
  const f = _monFilter;
  const q = f.q.trim().toLowerCase();
  if (_monStatusWerk !== f.werk) _monStatusFilterFuellen();
  // Basis = alle Filter AUSSER dem Schnellfilter (flag). So zeigen die Kacheln die
  // Zahlen im aktuellen Filter-Umfang, ohne dass ein aktiver Schnellfilter sich
  // selbst auf 0 kürzt. Die Tabelle wird zusätzlich per flag eingeengt.
  const base = _monRecords.filter(r => _monMatchBase(r, f, q));
  const rows = f.flag ? base.filter(r => _monMatchFlag(r, f.flag)) : base;
  // Neue Filter oder Sortierung: wieder mit der ersten Seite der Tabelle beginnen.
  // Nachladen und Speichern im Dialog lassen „Weitere anzeigen“ stehen.
  const ansicht = JSON.stringify([f, _monSort]);
  if (ansicht !== _monAnsicht) {
    _monAnsicht = ansicht;
    _monZeigen = MON.tabelleSeite;
    const wrap = document.getElementById('mon-wrap');
    if (wrap) wrap.scrollTop = 0;
  }
  _monSortRows(rows);
  _monRenderKpis(base);
  _monRenderTable(rows);
  _monRenderChips();
  _monMarkSortHeaders();
}

function _monMatchBase(r, f, q) {
  // Von/Bis gilt für das Rechnungsdatum oder das Erstelldatum (Auswahl daneben)
  const d = f.datumArt === 'erstellt' ? _monTag(r.erstellt).slice(0, 10) : (r.datum || '').slice(0, 10);
  return (!f.werk     || r.werk === f.werk)
      && _monPasstRichtung(r, f.richtung)
      && (!f.klass    || _monKlass(r) === f.klass)
      && (!f.konform  || (r.konform || '').toLowerCase().startsWith(f.konform))
      && (!f.buchung  || (f.buchung === '__klein' ? _monKlein(r)
                          : f.buchung === '__ausland' ? typeof ugAusland === 'function' && !!ugAusland(r) : r.buchung === f.buchung))
      && (!f.status   || r.status === f.status)
      && (!f.bstatus  || (r.bh && (r.bh.bstatus || 'Offen')) === f.bstatus)
      && (!f.genehmigt || (r.bh && r.bh.genehmigt) === f.genehmigt)
      && (!f.from     || (d && d >= f.from))
      && (!f.to       || (d && d <= f.to))
      && (!q || (r.nummer + ' ' + _monPartner(r) + ' ' + r.steller + ' ' + r.empf + ' ' + (r.ustid || '') + ' ' + (r.absenderMail || '') + ' ' + (r.anlagen || []).join(' ')
                 + (r.bh ? ' ' + r.bh.varial + ' ' + r.bh.kontierung + ' ' + r.bh.notiz + ' ' + r.bh.bestellnr
                   + ' ' + r.bh.kreditorennr + ' ' + r.bh.gpName : ''))
                 .toLowerCase().includes(q));
}

/** Bearbeiten und 800k-Einschätzung über einen Knopf (Werke mit Bearbeiten im Monitoring)? */
function _monGemeinsam(r) {
  return typeof bhMitEinschaetzung === 'function' && typeof bhGemeinsamOeffnen === 'function' && bhMitEinschaetzung(r);
}

/* ── Go-live ────────────────────────────────────────────────────────── */
// Schnitt am Tag, ab dem Mails an Lieferanten gehen (UG.versandAb): Was vorher eingegangen ist,
// steht grau unter einer Trennlinie, bleibt bearbeitbar und zählt nicht mehr in den Kacheln.
// Was davon noch offen ist, zeigt eine eigene Kachel. Vor dem Tag ändert sich nichts.
// monitoring.html?golive=JJJJ-MM-TT zeigt die Ansicht mit einem anderen Tag, nur zur Ansicht.
let _monGoLiveProbe = typeof location !== 'undefined' ? _monGoLiveAusAdresse(location.search) : '';

function _monGoLiveAusAdresse(suche) {
  const tag = new URLSearchParams(suche || '').get('golive') || '';
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(tag) ? tag : '';
}

/** Tag des Go-lives (JJJJ-MM-TT), '' solange er noch nicht erreicht ist. */
function _monGoLive(heute) {
  if (_monGoLiveProbe) return _monGoLiveProbe;
  return typeof UG !== 'undefined' && ugVersandAktiv(heute) ? UG.versandAb : '';
}

/** Vor dem Go-live eingegangen? Es zählt der Tag des Eingangs in Deutschland, nicht das Rechnungsdatum. */
function _monVorGoLive(r, ab = _monGoLive()) {
  return !!ab && r.richtung === 'Eingang' && !!r.erstellt && _monTag(r.erstellt).slice(0, 10) < ab;
}

/**
 * Zeile, über der die Trennlinie steht, -1 = keine. Nur bei Sortierung nach „Erstellt am“:
 * Neueste zuerst = erste Zeile vor dem Go-live, Älteste zuerst = erste Zeile seit dem Go-live.
 */
function _monSchnitt(rows, sort, ab = _monGoLive()) {
  if (!ab || sort.key !== 'erstellt' || !rows.some(r => r.richtung === 'Eingang')) return -1;
  return rows.findIndex(r => !!r.erstellt && (_monTag(r.erstellt).slice(0, 10) < ab) === (sort.dir < 0));
}

// Diese Kacheln beginnen mit dem Go-live bei null
const MON_AB_GOLIVE = ['fehler', 'dublette', 'manuell', 'rueckfrage', 'zurueck', 'umsatz'];
// Daran ist vor dem Go-live noch etwas zu tun (lässt sich erledigen und verschwindet dann)
const MON_ALT_OFFEN = ['manuell', 'rueckfrage', 'zurueck', 'umsatz'];

function _monMatchFlag(r, flag) {
  if (flag === 'altoffen') {
    return _monVorGoLive(r) && ((!_monKeineRechnung(r) && _monPruefungOffen(r)) || MON_ALT_OFFEN.some(x => _monFlagTrifft(r, x)));
  }
  return !(MON_AB_GOLIVE.includes(flag) && _monVorGoLive(r)) && _monFlagTrifft(r, flag);
}

function _monFlagTrifft(r, flag) {
  switch (flag) {
    case 'fehler':     return !_monKeineRechnung(r) && (r.status === 'Fehler' || /^rot/i.test(r.konform || '') || !!r.fehler || _monPruefungOffen(r));
    case 'dublette':   return !!r.dublette;
    // Warteschlangen der Buchhaltung (BPMN Rechnungseingang): nur, was noch offen ist
    case 'manuell':    return _monVierAugen(r) && !_monPruefStand(r).fertig;
    case 'rueckfrage': return !_monKeineRechnung(r) && !!r.rueckfrage && !_monErledigt(r, 'rueckfrage');
    case 'mahnung':    return !!r.mahnung;
    case 'info':       return !!r.info;
    case 'zurueck':    return !_monKeineRechnung(r) && /zur(?:ü|ue)ckgew/i.test(r.buchung || '') && !_monErledigt(r, 'zurueckweisung');
    case 'umsatz':     return typeof ugBraucht === 'function' && ugBraucht(r) && !ugFuer(r)
                              && ugPhase(r.datum) !== 'pflicht';
    case 'genehmigung': return typeof bhInGenehmigung === 'function' && bhInGenehmigung(r.bh)
      && !(typeof bhOhneGenehmigung === 'function' && bhOhneGenehmigung(r));
    default:           return true;
  }
}

function _monSortRows(rows) {
  const { key, dir } = _monSort;
  rows.sort((a, b) => {
    const va = _monSortVal(a, key), vb = _monSortVal(b, key);
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
    return String(va).localeCompare(String(vb), 'de') * dir;
  });
}

function _monSortVal(r, key) {
  switch (key) {
    case 'datum':    return (r.datum || '').slice(0, 10);
    case 'erstellt': return r.erstellt || '';
    case 'werk':     return r.werk || '';
    case 'richtung': return r.richtung || '';
    case 'nummer':   return (r.nummer || '').toLowerCase();
    case 'partner':  return _monPartner(r).toLowerCase();
    case 'brutto':   return r.brutto == null ? -Infinity : r.brutto;
    case 'netto':    return r.netto == null ? -Infinity : r.netto;
    case 'informiert': return typeof ugInformiert === 'function' ? ugInformiert(r) : '';
    case 'varial':   return (r.bh && r.bh.varial) || '';
    case 'kreditorennr': return (r.bh && r.bh.kreditorennr) || '';
    case 'gpname':   return ((r.bh && r.bh.gpName) || '').toLowerCase();
    case 'zahlungzum': return (r.bh && r.bh.zahlungZum) || '';
    case 'bestellnr': return ((r.bh && r.bh.bestellnr) || r.bestellnr || '').toLowerCase();
    case 'bstatus':  return (r.bh && (r.bh.bstatus || 'Offen')) || '';
    case 'genehmigt': return (r.bh && r.bh.genehmigt) || '';
    case 'faellig':  return (r.faelligkeit || '').slice(0, 10);
    case 'klass':    return _monKlass(r) || '';
    case 'geprueft': return (_monGeprueftMoeglich(r) && (ugGeprueft(r) || {}).am) || '';
    case 'status':   return r.status || '';
    case 'buchung':  return r.buchung || '';
    case 'konform':  return r.konform || '';
    default:         return '';
  }
}

function _monRenderKpis(rows) {
  const total = rows.length;
  const eingang = rows.filter(r => r.richtung === 'Eingang').length;
  const ausgang = rows.filter(r => r.richtung === 'Ausgang').length;
  const fehler = rows.filter(r => _monMatchFlag(r, 'fehler')).length;
  const dubletten = rows.filter(r => _monMatchFlag(r, 'dublette')).length;
  // Prüfschritt-Warteschlangen (UStAE/GoBD): manuelle Prüfung, Rückfrage, Zurückweisung.
  const manuell    = rows.filter(r => _monMatchFlag(r, 'manuell')).length;
  const rueckfrage = rows.filter(r => _monMatchFlag(r, 'rueckfrage')).length;
  const mahnungen  = rows.filter(r => r.mahnung).length;
  const infos      = rows.filter(r => r.info).length;
  const zurueck    = rows.filter(r => _monMatchFlag(r, 'zurueck')).length;
  // Sonstige Rechnungen ohne Einschaetzung zur 800k-Umsatzgrenze (js/umsatzgrenze.js).
  const umsatz     = rows.filter(r => _monMatchFlag(r, 'umsatz')).length;
  const sammel = document.getElementById('mon-800k');
  if (sammel) {
    sammel.hidden = !umsatz;
    sammel.textContent = `800k je Lieferant (${umsatz})`;
  }
  const genehmigung = rows.filter(r => _monMatchFlag(r, 'genehmigung')).length;

  // Klassifizierung (ZUGFeRD / XRechnung / PDF ohne E-Rechnung) als Übersichtsfelder.
  const klassCounts = {};
  rows.forEach(r => { const k = _monKlass(r); if (k) klassCounts[k] = (klassCounts[k] || 0) + 1; });
  const KLASS_ORDER = ['XRechnung', 'ZUGFeRD', 'PDF ohne E-Rechnung'];
  const klassKeys = KLASS_ORDER.filter(k => klassCounts[k])
    .concat(Object.keys(klassCounts).filter(k => !KLASS_ORDER.includes(k)));

  // id kodiert den Filter: '' = Alles zeigen (Reset), r:<Richtung>, flag:<Schnellfilter>, k:<Typ>.
  const tiles = [
    { id: '',                label: 'Rechnungen gesamt',     val: total,      cls: '' },
    { id: 'r:Eingang',       label: 'Eingang',               val: eingang,    cls: 'in' },
    { id: 'r:Ausgang',       label: 'Ausgang',               val: ausgang,    cls: 'out' },
    { id: 'flag:fehler',     label: 'Fehler / rot',          val: fehler,     cls: 'bad' },
    { id: 'flag:dublette',   label: 'Dubletten',             val: dubletten,  cls: dubletten ? 'bad' : '' },
    { id: 'flag:manuell',    label: 'Vier-Augen offen',      val: manuell,    cls: manuell ? 'warn' : '' },
    { id: 'flag:rueckfrage', label: 'Rückfrage offen',       val: rueckfrage, cls: rueckfrage ? 'bad' : '' },
    { id: 'flag:zurueck',    label: 'Zurückweisung offen',   val: zurueck,    cls: zurueck ? 'bad' : '' },
    { id: 'flag:umsatz',     label: '800k-Einschätzung offen', val: umsatz,   cls: umsatz ? 'warn' : '' },
    ...(_monRecords.some(r => _monVorGoLive(r)) ? [{ id: 'flag:altoffen', label: 'Vor Go-live noch offen',
      val: rows.filter(r => _monMatchFlag(r, 'altoffen')).length, cls: 'alt' }] : []),
    ...(_monRecords.some(r => r.mahnung) ? [{ id: 'flag:mahnung', label: 'Mahnungen (keine Rechnung)', val: mahnungen, cls: '' }] : []),
    ...(_monRecords.some(r => r.info) ? [{ id: 'flag:info', label: 'Informationen und Avise (keine Rechnung)', val: infos, cls: '' }] : []),
    ...(_monRecords.some(r => r.bh) ? [{ id: 'flag:genehmigung', label: 'In Genehmigung', val: genehmigung, cls: genehmigung ? 'warn' : '' }] : []),
    ...klassKeys.map(k => ({ id: 'k:' + k, label: k, val: klassCounts[k], cls: 'klass' })),
  ];
  document.getElementById('mon-kpis').innerHTML = tiles.map(t => {
    const active = _monTileActive(t.id) ? ' active' : '';
    return `<div class="mon-tile ${t.cls}${active}" data-tile="${_esc(t.id)}" role="button" tabindex="0" title="Klicken zum Filtern">`
      + `<div class="mon-tile-val">${_esc(String(t.val))}</div>`
      + `<div class="mon-tile-label">${_esc(t.label)}</div></div>`;
  }).join('');
}

function _monTileActive(id) {
  const f = _monFilter;
  if (id.startsWith('r:'))    return f.richtung === id.slice(2);
  if (id.startsWith('flag:')) return f.flag === id.slice(5);
  if (id.startsWith('k:'))    return f.klass === id.slice(2);
  return false;
}

function _monTileClick(id) {
  const f = _monFilter;
  if (id === '') { _monResetFilters(); return; }
  if (id.startsWith('r:'))         { const v = id.slice(2); f.richtung = f.richtung === v ? '' : v; }
  else if (id.startsWith('flag:')) { const v = id.slice(5); f.flag = f.flag === v ? '' : v; }
  else if (id.startsWith('k:'))    { const v = id.slice(2); f.klass = f.klass === v ? '' : v; }
  _monSyncControls();
  _monApply();
}

/* ── Spalten ────────────────────────────────────────────────────────── */
// Welche Spalten ein Werk zeigt, legt ein Admin unter „Spalten“ fest (gespeichert in
// Monitoring/monitoring-einstellungen.json, js/bearbeitung.js). Ohne Festlegung gilt
// MON_STANDARD. Spalten mit bh: true gibt es nur, wenn das Werk die Bearbeitung nutzt.
const MON_SPALTEN = [
  { id: 'datum',       titel: 'Datum',                sort: 'datum',      breite: 10 },
  { id: 'erstellt',    titel: 'Erstellt am',          sort: 'erstellt',   breite: 12 },
  { id: 'werk',        titel: 'Werk',                 sort: 'werk',       breite: 5 },
  { id: 'richtung',    titel: 'Richtung',             sort: 'richtung',   breite: 7 },
  { id: 'nummer',      titel: 'Rechnungsnr.',         sort: 'nummer',     breite: 10 },
  { id: 'partner',     titel: 'Steller / Empfänger',  sort: 'partner',    breite: 15 },
  { id: 'netto',       titel: 'Netto',                sort: 'netto',      breite: 8 },
  { id: 'brutto',      titel: 'Brutto',               sort: 'brutto',     breite: 8 },
  { id: 'faellig',     titel: 'Fällig am',            sort: 'faellig',    breite: 8 },
  { id: 'geprueft',    titel: 'Geprüft',              sort: 'geprueft',   breite: 10 },
  { id: 'klass',       titel: 'Klassifizierung',      sort: 'klass',      breite: 9 },
  { id: 'status',      titel: 'Verarbeitung',         sort: 'status',     breite: 8 },
  { id: 'buchung',     titel: 'Buchung',              sort: 'buchung',    breite: 11 },
  { id: 'informiert',  titel: 'Lieferant informiert', sort: 'informiert', breite: 8 },
  { id: 'konform',     titel: 'Konform.',             sort: 'konform',    breite: 13 },
  { id: 'fehler',      titel: 'Fehler',                                   breite: 8 },
  { id: 'bestellnr',   titel: 'Bestellnummer',        sort: 'bestellnr',  breite: 9 },
  { id: 'varial',      titel: 'Varialnummer',         sort: 'varial',     breite: 9, bh: true },
  { id: 'kontierung',  titel: 'Kontierung',                               breite: 12, bh: true },
  { id: 'kreditorennr', titel: 'Kreditorennr.',       sort: 'kreditorennr', breite: 8, bh: true },
  { id: 'gpname',      titel: 'GP-Name',              sort: 'gpname',     breite: 10, bh: true },
  { id: 'zahlungzum',  titel: 'Zahlung zum',          sort: 'zahlungzum', breite: 8, bh: true },
  { id: 'bstatus',     titel: 'Status',               sort: 'bstatus',    breite: 9, bh: true },
  { id: 'genehmigung', titel: 'Genehmigung',          sort: 'genehmigt',  breite: 11, bh: true },
  { id: 'notiz',       titel: 'Notiz',                                    breite: 12, bh: true },
  { id: 'links',       titel: '',  name: 'Bearbeiten und Dateien (PDF, XML, Bericht)', breite: 15, fest: true },
];
// Standard-Reihenfolge; „Bearbeiten“ und die Dateien stehen vorn
const MON_STANDARD = ['links', 'datum', 'erstellt', 'werk', 'richtung', 'nummer', 'partner', 'bstatus', 'netto', 'faellig', 'geprueft', 'klass',
  'status', 'buchung', 'genehmigung', 'informiert', 'konform', 'fehler', 'varial'];

/** Spalten-IDs eines Werks in seiner Reihenfolge ('links' ist immer dabei, sonst vorn). */
/** Hat der Admin für das Werk Spalten festgelegt? */
function _monSpaltenEingestellt(werk) {
  const e = typeof bhWerkEinst === 'function' ? bhWerkEinst(werk) : {};
  return Array.isArray(e.spalten) && e.spalten.length > 0;
}

/**
 * Werk, dessen Spalten Werke ohne eigene Einstellung übernehmen: das eingestellte Werk mit
 * den meisten Rechnungen ('' = keins eingestellt, dann gilt der Standard).
 */
function _monSpaltenVorlage() {
  const werke = Object.keys((typeof _bh !== 'undefined' && _bh.einst && _bh.einst.werke) || {}).filter(_monSpaltenEingestellt);
  if (werke.length < 2) return werke[0] || '';
  const anzahl = new Map();
  _monRecords.forEach(r => anzahl.set(r.werk, (anzahl.get(r.werk) || 0) + 1));
  return werke.sort((a, b) => (anzahl.get(b) || 0) - (anzahl.get(a) || 0) || a.localeCompare(b))[0];
}

/** Spalten eines Werks: eigene Einstellung, sonst die der Vorlage, sonst Standard. */
function _monSpaltenIds(werk) {
  if (_monSpaltenEingestellt(werk)) return _monMitNeuenSpalten(bhWerkEinst(werk));
  const vorlage = _monSpaltenVorlage();
  return vorlage ? _monMitNeuenSpalten(bhWerkEinst(vorlage)) : MON_STANDARD;
}

// Spalten, die nach dem Speichern einer Werkseinstellung dazugekommen sind (Spalte: seit).
// Sie erscheinen dort hinter ihrem Vorgänger aus dem Standard, bis der Admin die Spalten
// des Werks neu speichert. Danach gilt seine Auswahl (spaltenAm).
const MON_NEUE_SPALTEN = { erstellt: '2026-10-29', geprueft: '2026-11-03' };

function _monMitNeuenSpalten(einst) {
  const ids = (einst.spalten || []).slice();
  const stand = String(einst.spaltenAm || '');
  for (const [id, seit] of Object.entries(MON_NEUE_SPALTEN)) {
    if (ids.includes(id) || stand >= seit) continue;
    const vorher = MON_STANDARD.slice(0, MON_STANDARD.indexOf(id)).reverse().find(x => ids.includes(x));
    ids.splice(vorher ? ids.indexOf(vorher) + 1 : ids.length, 0, id);
  }
  return ids;
}

function _monWerkSpaltenListe(werk) {
  const ids = _monSpaltenIds(werk);
  const bh = typeof bhBearbeitenAn !== 'function' || bhBearbeitenAn(werk);
  const liste = ids.filter((id, i) => {
    const sp = MON_SPALTEN.find(x => x.id === id);
    return sp && (!sp.bh || bh) && ids.indexOf(id) === i;
  });
  return liste.includes('links') ? liste : ['links'].concat(liste);
}

function _monWerkSpalten(werk) {
  return new Set(_monWerkSpaltenListe(werk));
}

/**
 * Spalten der Tabelle in ihrer Reihenfolge: das gefilterte Werk, sonst alle Werke
 * zusammen. Maßgeblich ist die Reihenfolge des Werks mit den meisten Rechnungen,
 * Spalten der anderen Werke kommen hinter ihren Vorgänger.
 */
function _monSichtbareSpalten() {
  const anzahl = new Map();
  _monRecords.forEach(r => anzahl.set(r.werk, (anzahl.get(r.werk) || 0) + 1));
  const werke = _monFilter.werk ? [_monFilter.werk] : Array.from(anzahl.keys());
  if (!werke.length) werke.push('');
  werke.sort((a, b) => (anzahl.get(b) || 0) - (anzahl.get(a) || 0));
  _monAnsichtWerk = werke[0];
  const ids = [];
  werke.forEach(w => {
    const liste = _monWerkSpaltenListe(w);
    liste.forEach((id, i) => {
      if (ids.includes(id)) return;
      const vorher = liste.slice(0, i).reverse().find(x => ids.includes(x));
      if (vorher) ids.splice(ids.indexOf(vorher) + 1, 0, id); else ids.unshift(id);
    });
  });
  // Nur Ausgangsrechnungen in der Ansicht: „Geprüft“ gibt es dort nicht
  const nurAusgang = _monFilter.richtung === 'Ausgang' || (_monRecords.length > 0 && _monRecords.every(r => r.richtung === 'Ausgang'));
  return ids.filter(id => !(nurAusgang && id === 'geprueft')).map(id => MON_SPALTEN.find(sp => sp.id === id)).filter(Boolean);
}

// Spaltenbreiten in Pixeln (Einheit 12 px). Ist der Bereich breiter, verteilt der Browser
// den Rest anteilig; ist er schmaler, scrollt die Tabelle waagerecht.
const MON_EINHEIT = 12;

// Eigene Breiten (per Ziehen, nur in diesem Browser): { <Werk>: { <Spalte>: px } }
function _monEigeneBreiten() {
  try { return JSON.parse(localStorage.getItem('mon-breiten') || '{}') || {}; } catch (e) { return {}; }
}
function _monEigeneBreitenSpeichern(alle) {
  try { localStorage.setItem('mon-breiten', JSON.stringify(alle)); } catch (e) { /* ohne Speicher */ }
}
// Wann die eigenen Breiten eines Werks zuletzt gezogen wurden: { <Werk>: ISO-Zeit }
function _monEigeneBreitenAm() {
  try { return JSON.parse(localStorage.getItem('mon-breiten-am') || '{}') || {}; } catch (e) { return {}; }
}

/**
 * Eigene Breiten, die noch gelten. Speichert ein Admin Standardbreiten, gelten sie für
 * alle: eigene Breiten von davor fallen weg (auch ältere ohne Zeitstempel). Wer danach
 * zieht, behält seine Breiten bis zum nächsten Standard.
 */
function _monEigeneAktiv(w) {
  const eigene = _monEigeneBreiten()[w] || {};
  const std = (typeof bhWerkEinst === 'function' && bhWerkEinst(w)) || {};
  if (!std.breiten || !Object.keys(std.breiten).length) return eigene;
  const am = _monEigeneBreitenAm()[w] || '';
  return am && am > (std.breitenStand || '') ? eigene : {};
}

/**
 * Breite einer Spalte: eigene, sonst Standard des Werks (vom Admin), sonst der Standard
 * eines anderen Werks (ohne Werkfilter zeigt die Tabelle Spalten mehrerer Werke), sonst Vorgabe.
 */
function _monBreite(sp) {
  const w = _monAnsichtWerk || '';
  const eigen = _monEigeneAktiv(w)[sp.id];
  if (eigen) return eigen;
  const std = (typeof bhWerkEinst === 'function' && bhWerkEinst(w).breiten) || {};
  if (std[sp.id]) return std[sp.id];
  const werke = (typeof _bh !== 'undefined' && _bh.einst && _bh.einst.werke) || {};
  const andere = Object.values(werke).find(e => e && e.breiten && e.breiten[sp.id]);
  return andere ? andere.breiten[sp.id] : sp.breite * MON_EINHEIT;
}

/**
 * Breiten, wie die Tabelle sie gerade zeigt, über die übergebenen legen. Spalten in
 * Vorgabebreite fallen heraus, damit eine spätere Änderung der Vorgabe wirkt.
 */
function _monBreitenWieAngezeigt(basis) {
  const breiten = Object.assign({}, basis);
  document.querySelectorAll('#mon-cols col[data-sp]').forEach(c => {
    const sp = MON_SPALTEN.find(x => x.id === c.dataset.sp);
    const px = Math.round(parseFloat(c.style.width) || 0);
    if (!sp || !px) return;
    if (px === sp.breite * MON_EINHEIT) delete breiten[sp.id]; else breiten[sp.id] = px;
  });
  return breiten;
}

function _monTabBreiteSetzen() {
  const summe = Array.from(document.querySelectorAll('#mon-cols col[data-sp]'))
    .reduce((a, c) => a + (parseFloat(c.style.width) || 0), 0);
  const tab = document.querySelector('table.mon-table');
  if (tab) tab.style.minWidth = summe + 'px';
}

// Die letzte, leere Spalte nimmt den restlichen Platz auf. So ändert Ziehen nur die
// gezogene Spalte und verteilt nichts auf die anderen.
function _monRenderKopf(spalten) {
  document.getElementById('mon-cols').innerHTML = spalten
    .map(sp => `<col data-sp="${sp.id}" style="width:${_monBreite(sp)}px">`).join('') + '<col>';
  const griff = sp => `<span class="mon-griff" data-griff="${sp.id}" title="Breite ändern: ziehen. Doppelklick: Standardbreite"></span>`;
  document.getElementById('mon-kopf').innerHTML = spalten.map(sp => sp.sort
    ? `<th data-sort="${sp.sort}">${_esc(sp.titel)}<span class="sort-ind"></span>${griff(sp)}</th>`
    : `<th>${_esc(sp.titel)}${griff(sp)}</th>`).join('') + '<th class="mon-fueller"></th>';
  _monTabBreiteSetzen();
  const zurueck = document.getElementById('mon-breiten-zurueck');
  if (zurueck) zurueck.hidden = !Object.keys(_monEigeneAktiv(_monAnsichtWerk || '')).length;
}

function _monGeld(v, r) {
  return v == null ? '' : v.toLocaleString('de-DE', { style: 'currency', currency: r.waehrung || 'EUR' });
}

/** Betrag für die Tabelle: aus dem PDF gelesene Werte grau. */
function _monBetragZelle(v, r) {
  const text = _esc(_monGeld(v, r));
  return text && _monGelesen(r) ? `<span class="mon-gelesen" title="Aus der Rechnung gelesen, nicht bestätigt">${text}</span>` : text;
}

function _monKlein(r) {
  return typeof ugKleinbetrag === 'function' ? ugKleinbetrag(r) || ugKleinVermutet(r) : (r.brutto != null && Math.abs(r.brutto) <= 250);
}

/** Kleinbeträge dürfen immer sonstige Rechnung sein (§ 33 UStDV), dort ist das Format kein Mangel. */
function _monFormatmangel(r) {
  return !!r.formatmangel && !_monKlein(r);
}

/** „Geprüft“ gibt es nur im Eingang. */
function _monGeprueftMoeglich(r) {
  return r.richtung !== 'Ausgang' && typeof ugGeprueft === 'function';
}

/** Kürzel aus dem Namen („Erika Muster“ → EM, aus einer Mailadresse der Teil vor dem @). */
function _monKuerzel(name) {
  const teile = String(name || '').split('@')[0].split(/[\s._-]+/).filter(Boolean);
  if (!teile.length) return '';
  return (teile.length === 1 ? teile[0].slice(0, 2) : teile[0][0] + teile[teile.length - 1][0]).toUpperCase();
}

/**
 * „Als geprüft markieren“ bzw. zurücknehmen (mit Rückfrage), danach die Tabelle neu zeichnen.
 * zweite: zweite Prüfung im Vier-Augen-Prinzip, nur durch eine andere Person als die erste.
 */
async function _monGeprueftUmschalten(r, knopf, zweite) {
  const erste = ugGeprueft(r);
  const zweit = typeof ugZweitpruefung === 'function' ? ugZweitpruefung(r) : null;
  const g = zweite ? zweit : erste;
  if (g && !window.confirm(`${zweite ? 'Zweite Prüfung' : 'Markierung „Geprüft“'} (${g.vonName || g.von}, ${_monDate(g.am)}) zurücknehmen?`)) return;
  if (!g && zweite) {
    if (!erste) return;
    if (_monGleichePerson(erste)) { window.alert('Die zweite Prüfung muss eine andere Person machen als die erste.'); return; }
  }
  if (g && !zweite && zweit) { window.alert('Bitte zuerst die zweite Prüfung zurücknehmen.'); return; }
  knopf.disabled = true;
  try {
    await ugRechnungSetzen(r, zweite ? 'geprueft2' : 'geprueft', g ? null : {});
  } catch (e) {
    window.alert(e.message || String(e));
  }
  _monMarkDupes(_monRecords);   // die geprüfte Datei verliert die Dublette-Markierung
  _monApply();
}

/** Rückfrage gestellt bzw. Zurückweisung gesendet markieren oder zurücknehmen. */
async function _monErledigtUmschalten(r, art, knopf) {
  const e = typeof ugErledigt === 'function' ? ugErledigt(r, art) : null;
  const text = _monErledigtText(r, art);
  if (e && !window.confirm(`Markierung „${text}“ (${e.vonName || e.von}, ${_monDate(e.am)}) zurücknehmen?`)) return;
  if (!e && art === 'rueckfrage' && _monBankKlaeren(r) && !window.confirm('Hat der Lieferant die Bankverbindung über eine bekannte '
    + 'Telefonnummer bestätigt, nicht über Angaben aus der Rechnung oder der Mail?')) return;
  knopf.disabled = true;
  try {
    await ugRechnungSetzen(r, UG_ERLEDIGT[art], e ? null : {});
  } catch (err) {
    window.alert(err.message || String(err));
  }
  _monApply();
}

/* ── Prüfschritte nach dem Prozess „Rechnungseingang“ (BPMN) ───────────── */

/** Buchungsweg einheitlich anzeigen (Flow und ältere Einträge schreiben ihn verschieden). */
const MON_BUCHUNG = { automatik: 'Automatik', unter_vorbehalt: 'Unter Vorbehalt', 'unter vorbehalt': 'Unter Vorbehalt',
  manuell: 'Manuell', zurueckgewiesen: 'Zurückgewiesen', 'zurückgewiesen': 'Zurückgewiesen' };
function _monBuchungText(v) {
  const s = String(v == null ? '' : v).trim();
  return MON_BUCHUNG[s.toLowerCase()] || s;
}

/** Text des Prüfdienstes, wenn er nicht erreichbar war (api/src/functions/intake.js). */
const MON_PRUEFUNG_OFFEN = 'Prüfung nicht gelaufen (Prüfdienst nicht erreichbar). Buchungsweg unter Vorbehalt. Die IT muss die Prüfung neu anstoßen.';

/** Ausgangsrechnung ohne Prüfung durch den Prüfdienst: kein KoSIT-Bericht in der Bibliothek. */
const MON_AUSGANG_UNGEPRUEFT = 'Keine Prüfung durch den Prüfdienst, kein KoSIT-Bericht. Der Konverter hat die Rechnung nur selbst beim Export geprüft.';

/** Eingangs-E-Rechnung, deren Prüfung nicht gelaufen ist (Prüfdienst nicht erreichbar)? */
function _monPruefungOffen(r) {
  if (!r || r.richtung === 'Ausgang') return false;
  if (/^Prüfung nicht gelaufen/.test(String(r.meldung || ''))) return true;
  const k = _monKlass(r);
  return /^ungepr/i.test(r.konform || '') && (k === 'ZUGFeRD' || k === 'XRechnung');
}

/** Andere IBAN im PDF als in der XML (neuer und alter Hinweistext des Abgleichs). */
const MON_BANK = /^Bankverbindung vor der Zahlung klären|^Materielle Abweichung Sichtbild[^|]*\bIBAN\b/;
function _monBankKlaeren(r) {
  return !!(r && r.rueckfrage) && String(r.meldung || '').split(' | ').some(t => MON_BANK.test(t.trim()));
}

/**
 * Richtungsfilter: Der Eingang lässt sich nach der Spalte „Geprüft“ teilen. Geprüft heißt fertig
 * geprüft, mit Vier-Augen-Prinzip also erst nach der zweiten Prüfung („1 von 2“ ist nicht geprüft).
 */
const MON_RICHTUNG_PRUEF = { 'Eingang geprüft': true, 'Eingang nicht geprüft': false };

/** Eingang oder Ausgang hinter einem Wert des Richtungsfilters. */
function _monRichtungBasis(wert) {
  return Object.prototype.hasOwnProperty.call(MON_RICHTUNG_PRUEF, wert) ? 'Eingang' : (wert || '');
}

/** Passt die Zeile zum Richtungsfilter (leer = alle)? */
function _monPasstRichtung(r, wert) {
  if (!wert) return true;
  if (r.richtung !== _monRichtungBasis(wert)) return false;
  if (!Object.prototype.hasOwnProperty.call(MON_RICHTUNG_PRUEF, wert)) return true;
  // Von Hand als Mahnung oder Information markiert = angesehen und erledigt
  return (!!r.markierung || _monPruefStand(r).fertig) === MON_RICHTUNG_PRUEF[wert];
}

/** Vier-Augen-Prüfung nötig (Reverse-Charge, innergemeinschaftlich, steuerfrei)? */
function _monVierAugen(r) {
  return !!r && r.richtung !== 'Ausgang' && !_monKeineRechnung(r) && (!!r.manuellePruefung || /manuell/i.test(r.buchung || ''));
}

/** Stand der Prüfung aus dem Lieferantenregister: { erste, zweite, fertig }. */
function _monPruefStand(r) {
  const erste = typeof ugGeprueft === 'function' ? ugGeprueft(r) : null;
  const zweite = erste && typeof ugZweitpruefung === 'function' ? ugZweitpruefung(r) : null;
  return { erste, zweite, fertig: !!erste && (!_monVierAugen(r) || !!zweite) };
}

/** Angemeldete Person (Anmeldename). */
function _monIch() {
  return (((typeof getAuthUser === 'function' && getAuthUser()) || {}).username || '').toLowerCase();
}

/** Hat die angemeldete Person diese Markierung gesetzt? */
function _monGleichePerson(m) {
  const ich = _monIch();
  return !!ich && !!m && String(m.von || '').toLowerCase() === ich;
}

/**
 * Rückfrage gestellt bzw. Zurückweisung gesendet? { am, von, vonName } oder null. Eine
 * Zurückweisung, die der Flow aus dem Werks-Postfach verschickt hat, zählt auch.
 */
function _monErledigt(r, art) {
  const e = typeof ugErledigt === 'function' ? ugErledigt(r, art) : null;
  if (e) return e;
  if (art === 'zurueckweisung' && typeof ugMailsFuer === 'function') {
    const m = ugMailsFuer(r).find(x => x.art === 'Zurueckweisung' && x.status === 'Gesendet');
    if (m) return { am: m.gesendetAm || m.am, von: '', vonName: 'Mail aus dem Werks-Postfach', perMail: true };
  }
  return null;
}

/** Beschriftung der Erledigt-Markierung. */
function _monErledigtText(r, art) {
  if (art === 'zurueckweisung') return 'Zurückweisung gesendet';
  return _monBankKlaeren(r) ? 'IBAN bestätigt' : 'Rückfrage gestellt';
}

/** Knöpfe „Rückfrage gestellt“ / „IBAN bestätigt“ / „Zurückweisung gesendet“ in der Spalte Buchung. */
function _monErledigtZelle(r, idx) {
  if (!r || r.richtung === 'Ausgang' || _monKeineRechnung(r) || typeof ugRechnungSetzen !== 'function') return '';
  const arten = [];
  if (r.rueckfrage) arten.push('rueckfrage');
  if (/zur(?:ü|ue)ckgew/i.test(r.buchung || '')) arten.push('zurueckweisung');
  return arten.map(art => {
    const e = _monErledigt(r, art);
    const text = _monErledigtText(r, art);
    if (e && e.perMail) return `<div class="mon-erledigt mon-erledigt-ok" title="${_esc(`Vom Flow gesendet am ${_monDate(e.am)}`)}">✓ ${_esc(text)}</div>`;
    if (e) {
      return `<button type="button" class="mon-erledigt mon-erledigt-ok" data-erledigt="${art}" data-idx="${idx}"`
        + ` title="${_esc(`${text}: ${e.vonName || e.von} am ${_monZeit(e.am)}. Klicken nimmt die Markierung zurück.`)}">`
        + `✓ ${_esc(text)} · ${_esc(_monKuerzel(e.vonName || e.von))}</button>`;
    }
    const tipp = art === 'zurueckweisung' ? 'Markieren, wenn die Zurückweisung an den Lieferanten gegangen ist'
      : _monBankKlaeren(r) ? 'Erst markieren, wenn der Lieferant die Bankverbindung über eine bekannte Telefonnummer bestätigt hat'
        : 'Markieren, wenn die Rückfrage an den Lieferanten gestellt ist';
    return `<button type="button" class="mon-erledigt" data-erledigt="${art}" data-idx="${idx}" title="${_esc(tipp)}">${_esc(text)}</button>`;
  }).join('');
}

// Eine Zelle der Tabelle
function _monZelle(id, r, idx) {
  const bh = r.bh;
  switch (id) {
    case 'datum':    return `<td style="white-space:nowrap;">${_esc(_monDate(r.datum))}</td>`;
    case 'erstellt': {
      // Datum und Uhrzeit getrennt: Ist die Spalte schmal, rutscht die Uhrzeit in die nächste Zeile
      const [tag, zeit] = _monZeit(r.erstellt).split(' ');
      return `<td><span class="mon-tag">${_esc(tag || '')}</span>${zeit ? ` <span class="mon-uhr">${_esc(zeit)}</span>` : ''}</td>`;
    }
    case 'werk':     return `<td><span class="pill pill-werk">${_esc(r.werk)}</span></td>`;
    case 'richtung': return `<td><span class="pill ${r.richtung === 'Eingang' ? 'pill-in' : 'pill-out'}">${_esc(r.richtung)}</span></td>`;
    case 'nummer': {
      const nr = r.nummerAusDatei
        ? `<span title="Kein Rechnungsnummer-Feld gesetzt, aus dem Dateinamen gelesen">${_esc(r.nummer)}</span>` : _esc(r.nummer);
      const art = { gleich: ' · gleiche Datei', anders: ' · anderer Inhalt' }[r.dubletteArt] || '';
      return `<td>${nr}${r.dublette
        ? `<div class="mon-dupe" title="${_esc(r.dubletteInfo || '')}">⚠ Dublette${art}</div>`
        : ''}</td>`;
    }
    case 'partner':  return `<td>${_monPartnerCell(r)}</td>`;
    case 'netto':    return `<td style="text-align:right;white-space:nowrap;" title="${_esc(_monGeld(r.netto, r))}">${_monBetragZelle(r.netto, r)}</td>`;
    case 'brutto':   return `<td style="text-align:right;white-space:nowrap;" title="${_esc(_monGeld(r.brutto, r))}">${_monBetragZelle(r.brutto, r)}</td>`;
    case 'faellig': {
      // Überfällig: nur wo die Buchung im Monitoring läuft (Bearbeitungsstatus), die anderen Werke buchen im SAP
      const faellig = _monDate(r.faelligkeit);
      const fDate = String(r.faelligkeit || '').slice(0, 10);
      const overdue = /^\d{4}-\d{2}-\d{2}$/.test(fDate) && fDate < _monTodayIso()
                      && !!r.bh && !/^(gebucht|keine rg|kopie)/i.test(r.bh.bstatus || '') && r.bh.genehmigt !== 'bezahlt';
      return `<td>${faellig
        ? `<span class="${_monGelesen(r) ? 'mon-gelesen' : ''}" style="white-space:nowrap;${overdue ? 'color:#b40000;font-weight:600;' : ''}"${_monGelesen(r) ? ' title="Aus der Rechnung gelesen, nicht bestätigt"' : ''}>${_esc(faellig)}${overdue ? ' ⚠' : ''}</span>`
        : '<span style="color:#9ca3af;">–</span>'}</td>`;
    }
    case 'geprueft': {
      // Markierung im Lieferantenregister (js/umsatzgrenze.js): ein Klick setzt sie, ein Klick auf ✓ nimmt sie zurück.
      // Reverse-Charge, innergemeinschaftlich, steuerfrei: zwei Prüfungen von verschiedenen Personen (Vier-Augen).
      if (r.markierung && r.richtung !== 'Ausgang') return `<td><span class="mon-geprueft-wer" title="Von Hand als ${_esc(r.markierung)} markiert, keine Rechnung">Keine Rechnung</span></td>`;
      if (!_monGeprueftMoeglich(r)) return '<td></td>';
      const { erste: g, zweite: g2 } = _monPruefStand(r);
      const vier = _monVierAugen(r);
      const wer = x => _esc([_monKuerzel(x.vonName || x.von), _monDate(x.am)].filter(Boolean).join(' · '));
      if (!g) {
        return `<td><button type="button" class="ug-btn" data-geprueft="${idx}" title="${vier
          ? 'Erste von zwei Prüfungen (Vier-Augen-Prinzip), mit Name und Datum' : 'Rechnung als geprüft markieren, mit Name und Datum'}">Als geprüft markieren</button>`
          + `${vier ? '<div class="mon-geprueft-wer">Vier-Augen: 0 von 2</div>' : ''}</td>`;
      }
      if (!vier) {
        return `<td><button type="button" class="mon-geprueft" data-geprueft="${idx}" title="${_esc(`Geprüft von ${g.vonName || g.von} am ${_monZeit(g.am)}. Klicken nimmt die Markierung zurück.`)}">✓ Geprüft</button>`
          + `<div class="mon-geprueft-wer">${wer(g)}</div></td>`;
      }
      if (!g2) {
        const selbst = _monGleichePerson(g);
        return `<td><button type="button" class="mon-geprueft mon-geprueft-halb" data-geprueft="${idx}" title="${_esc(`Erste Prüfung von ${g.vonName || g.von} am ${_monZeit(g.am)}. Klicken nimmt sie zurück.`)}">✓ 1 von 2</button>`
          + `<div class="mon-geprueft-wer">${wer(g)}</div>`
          + `<button type="button" class="ug-btn" data-geprueft2="${idx}"${selbst ? ' disabled' : ''} title="${selbst
            ? 'Die zweite Prüfung muss eine andere Person machen.' : 'Zweite Prüfung (Vier-Augen-Prinzip), mit Name und Datum'}">Zweitprüfung</button>`
          // Grund sichtbar, nicht nur beim Darüberfahren: an einem gemeinsamen Rechner ist oft noch die erste Person angemeldet
          + `${selbst ? `<div class="mon-geprueft-wer">Angemeldet als ${_esc(_monKuerzel(g.vonName || g.von))}, andere Person nötig</div>` : ''}</td>`;
      }
      return `<td><button type="button" class="mon-geprueft" data-geprueft2="${idx}" title="${_esc(`Geprüft von ${g.vonName || g.von} und ${g2.vonName || g2.von}. Klicken nimmt die zweite Prüfung zurück.`)}">✓ Geprüft 2 von 2</button>`
        + `<div class="mon-geprueft-wer">${wer(g)}<br>${wer(g2)}</div></td>`;
    }
    case 'klass':    return `<td>${_esc(_monKlass(r))}</td>`;
    case 'status': {
      // Kein GoBD-Abzeichen mehr: alles, was gespeichert wird, liegt unter Aufbewahrung.
      // Der Stand steht in der Detailansicht unter „Aufbewahrung“.
      return `<td>${r.status ? `<span class="pill pill-status">${_esc(r.status)}</span>` : ''}</td>`;
    }
    case 'buchung': {
      if (_monKeineRechnung(r)) {
        const tipp = (r.info ? (r.avis ? 'Zahlungsavis' : 'Information') + ', keine Rechnung.' : 'Mahnung oder Zahlungserinnerung, keine Rechnung.')
          + ' Nicht buchen, keine 800k-Einschätzung.' + (r.markierung ? ' Von Hand markiert.' : ' Am Namen erkannt.');
        return `<td>${r.buchung ? `<span class="pill pill-status">${_esc(r.buchung)}</span>` : ''}`
          + `<div><span class="bh-pill ${r.info ? 'bh-neutral' : 'bh-wartet'}" title="${_esc(tipp)}">${r.info ? (r.avis ? 'Zahlungsavis' : 'Information') : 'Mahnung'}</span></div></td>`;
      }
      // Buchungssteuerung + Prüfschritt-Flags (UStAE/GoBD) + 800k-Einschätzung
      const flags = [];
      if (_monFormatmangel(r)) flags.push(['Formatmangel', '#8a5a00', '#fff3d6']);
      if (r.manuellePruefung) flags.push([r.manuellePruefungGrund ? 'Manuell · ' + r.manuellePruefungGrund : 'Manuell', '#8a3b00', '#ffe6cc']);
      if (r.rueckfrage)       flags.push([_monBankKlaeren(r) ? 'IBAN vor Zahlung klären' : 'Rückfrage', '#b40000', '#ffe0e0']);
      if (_monPruefungOffen(r)) flags.push(['Prüfung nicht gelaufen', '#b40000', '#ffe0e0']);
      if (r.konvertiert)      flags.push(['techn. konvertiert', '#334155', '#e2e8f0']);
      const badges = flags.map(([t, c, bgc]) =>
        `<div title="${_esc(t)}" style="display:inline-block;margin:3px 3px 0 0;font-size:11px;font-weight:600;color:${c};background:${bgc};border-radius:3px;padding:1px 6px;">${_esc(t.length > 28 ? t.slice(0, 26) + '…' : t)}</div>`).join('');
      // Mit Bearbeiten im Monitoring öffnet „Bearbeiten“ auch die Einschätzung, hier steht nur der Stand
      const ug = typeof ugZelle === 'function' ? ugZelle(r, idx, _monGemeinsam(r)) : '';
      const tipBuchung = r.buchungAlt ? ` title="Gespeichert ist ${_esc(r.buchungAlt)}. Nach dem Prüfergebnis gilt ${_esc(r.buchung)}."` : '';
      const erledigt = _monErledigtZelle(r, idx);
      return `<td>${(r.buchung ? `<span class="pill pill-status"${tipBuchung}>${_esc(r.buchung)}</span>` : '')
        + (badges ? `<div>${badges}</div>` : '') + (erledigt ? `<div>${erledigt}</div>` : '') + (ug ? `<div>${ug}</div>` : '') || '–'}</td>`;
    }
    case 'informiert': {
      const v = typeof ugInformiert === 'function' ? ugInformiert(r) : '';
      const cls = { Ja: 'bh-ja', Nein: 'bh-wartet', Automatik: 'bh-neutral' }[v] || '';
      const tip = { Ja: 'Lieferant per Mail informiert (Details in der aufgeklappten Zeile)', Nein: 'Eingeschätzt, Lieferant nicht informiert',
        Automatik: 'Lieferant war schon eingeschätzt, keine Einschätzung an dieser Rechnung nötig' }[v] || '';
      return `<td>${v ? `<span class="bh-pill ${cls}" title="${_esc(tip)}">${_esc(v)}</span>` : ''}</td>`;
    }
    case 'konform': {
      const hinweis = _monHinweisZelle(r);
      return `<td>${_monKonPill(r)}${hinweis
        ? `<div class="mon-hint" title="${_esc(_monHinweis(r))}">${_esc(hinweis)}</div>`
        : ''}</td>`;
    }
    case 'fehler':   return `<td class="mon-err" title="${_esc(r.fehler)}">${_esc(r.fehler.slice(0, 60))}</td>`;
    case 'bestellnr': return `<td>${_esc((bh && bh.bestellnr) || r.bestellnr || '')}</td>`;
    case 'varial':   return `<td>${_esc(bh ? bh.varial : '')}</td>`;
    case 'kontierung': return `<td class="mon-mehrzeilig">${_esc(bh ? bh.kontierung : '')}</td>`;
    case 'kreditorennr': return `<td>${_esc(bh ? bh.kreditorennr : '')}</td>`;
    case 'gpname':   return `<td>${_esc(bh ? bh.gpName : '')}</td>`;
    case 'zahlungzum': return `<td>${_esc(bh && bh.zahlungZum ? _monDate(bh.zahlungZum) : '')}</td>`;
    case 'bstatus':  return `<td>${bh && typeof bhStatusZelle === 'function' ? bhStatusZelle(bh) : ''}</td>`;
    case 'genehmigung': return `<td>${typeof bhZelle === 'function' ? bhZelle(r) : ''}</td>`;
    case 'notiz':    return `<td class="mon-mehrzeilig">${_esc(bh ? bh.notiz : '')}</td>`;
    case 'links': {
      const kurz = { 'KoSIT-Bericht': 'Bericht', 'Lesbares PDF': 'Lesbar' };
      // Bericht: Klick zeigt den Prüfbericht (_monBerichtOeffnen). Die gespeicherte Datei des
      // Prüfwerkzeugs bleibt im Archiv und wird nicht verlinkt (Denis, 03.12.2026).
      const chip = (url, text, tip, bericht) => bericht
        ? `<a class="mon-datei" href="#" role="button" title="${_esc(tip)}" data-bericht="${idx}">${_esc(text)}</a>`
        : `<a class="mon-datei" href="${_esc(url)}" target="_blank" rel="noopener" title="${_esc(tip)}">${_esc(text)}</a>`;
      // Anlagen aus derselben Mail: eine einzelne als Link, mehrere als Zähler (Liste in den Details)
      const anl = r.anlagen || [];
      const ersteAnlage = (r.dateien || []).find(d => d.anlage);
      const anlChip = anl.length === 1 && ersteAnlage ? chip(ersteAnlage.url, 'Anlage', ersteAnlage.label + ' öffnen')
        : anl.length ? `<span class="mon-datei" style="cursor:pointer" title="${_esc(anl.join('\n'))}">${anl.length} Anlagen</span>` : '';
      const dateien = [r.url ? chip(r.url, r.ext ? r.ext.toUpperCase() : 'Datei', 'Original öffnen') : '']
        .concat((r.dateien || []).filter(d => !d.anlage).map(d => d.label === 'KoSIT-Bericht'
          ? chip(d.url, 'Bericht', 'Prüfbericht öffnen', true) : chip(d.url, kurz[d.label] || d.label, d.label + ' öffnen')))
        .concat(anlChip).join('');
      const bhTipp = (_monGemeinsam(r) ? '800k-Einschätzung, ' : '')
        + (typeof bhOhneGenehmigung === 'function' && bhOhneGenehmigung(r) ? 'Varialnummer, Kontierung, Notiz' : 'Varialnummer, Kontierung, Genehmigung');
      return `<td>${bh ? `<button type="button" class="bh-btn" data-bh="${idx}" title="${bhTipp}">Bearbeiten</button>` : _monMarkKnopf(r, idx)}${_monDatenKnopf(r, idx)}${dateien}</td>`;
    }
    default: return '<td></td>';
  }
}

function _monRenderTable(rows) {
  // Sortierung erfolgt zentral in _monSortRows (vor dem Rendern). Gezeichnet werden
  // nur die ersten _monZeigen Zeilen, der Index bleibt der in _monRows.
  _monRows = rows;
  const spalten = _monSichtbareSpalten();
  _monRenderKopf(spalten);
  const jeWerk = new Map();
  const sicht = rows.slice(0, _monZeigen);
  const goLive = _monGoLive();
  const schnitt = _monSchnitt(sicht, _monSort, goLive);
  const body = sicht.map((r, idx) => {
    if (!jeWerk.has(r.werk)) jeWerk.set(r.werk, _monWerkSpalten(r.werk));
    const ids = jeWerk.get(r.werk);
    const offen = _monOffen.has(_monKey(r));
    const zellen = spalten.map(sp => ids.has(sp.id) ? _monZelle(sp.id, r, idx) : '<td></td>');
    const alt = _monVorGoLive(r, goLive);
    if (alt) {
      const i = Math.max(spalten.findIndex(sp => sp.id === 'erstellt' && ids.has(sp.id)), spalten.findIndex(sp => sp.id === 'datum' && ids.has(sp.id) && !ids.has('erstellt')));
      if (i >= 0) zellen[i] = zellen[i].replace(/<[/]td>$/, '<div class="mon-vorlive">vor Go-live</div></td>');
    }
    if (zellen.length) zellen[0] = zellen[0].replace(/^<td([^>]*)>/, '<td$1><span class="mon-auf" aria-hidden="true"></span>');
    return (idx === schnitt ? _monSchnittZeile(goLive, spalten.length + 1) : '')
      + `<tr class="mon-zeile${idx % 2 ? ' z' : ''}${alt ? ' alt' : ''}${offen ? ' offen' : ''}" data-zeile="${idx}" tabindex="0" aria-expanded="${offen}">`
      + zellen.join('') + '<td class="mon-fueller"></td></tr>'
      + (offen ? _monDetailZeile(r, idx, spalten.length + 1) : '');
  }).join('');

  const rest = rows.length - sicht.length;
  const mehr = rest > 0
    ? `<tr><td colspan="${spalten.length + 1}" class="mon-mehr"><button type="button" data-mehr>Weitere ${Math.min(rest, MON.tabelleSeite)} anzeigen</button>`
      + `<span>noch ${rest} Treffer</span></td></tr>`
    : '';
  const leer = _monLaedt ? 'Rechnungen werden geladen…' : 'Keine Treffer für die aktuellen Filter.'
    + (_monWeiter.size ? ` Geladen sind Rechnungen ab ${_monDate(_monAb)}, Älteres holt „Ältere laden“.` : '');
  document.getElementById('mon-tbody').innerHTML = (body + mehr)
    || `<tr><td colspan="${spalten.length + 1}" style="text-align:center;color:var(--gray-500);padding:28px;">${leer}</td></tr>`;
  document.getElementById('mon-count').textContent =
    (rest > 0 ? `${sicht.length} von ${rows.length} Treffern angezeigt (${_monRecords.length} gesamt)`
              : `${rows.length} von ${_monRecords.length} angezeigt`)
    + (_monLaedt ? ' · lädt…' : '');
  _monNachTabelle(sicht);
}

function _monSchnittZeile(goLive, breite) {
  const text = _monSort.dir < 0 ? 'Ab hier Eingang vor dem Go-live: grau, weiter bearbeitbar, keine automatischen Mails'
    : 'Ab hier Eingang seit dem Go-live';
  return `<tr class="mon-schnitt"><td colspan="${breite}"><div><strong>Go-live ${_esc(_monDate(goLive))}</strong>${_esc(text)}</div></td></tr>`;
}

/* ── Ansicht: Details, Dichte, Vollbild, Scrollen ───────────────────── */

function _monKey(r) {
  return [r.werk, r.richtung, r.baseKey || r.file || r.nummer].join('|');
}

// Nach jedem Zeichnen: Breite für die Details, Knopf „Alle aufklappen“, Nachladen beim Scrollen
function _monNachTabelle(sicht) {
  const wrap = document.getElementById('mon-wrap');
  if (wrap) wrap.style.setProperty('--mon-wrap-breite', wrap.clientWidth + 'px');
  _monScrollObenAbgleichen();
  const alle = document.getElementById('mon-alle-auf');
  if (alle) {
    const alleOffen = sicht.length > 0 && sicht.every(r => _monOffen.has(_monKey(r)));
    alle.textContent = alleOffen ? 'Alle zuklappen' : 'Alle aufklappen';
    alle.disabled = !sicht.length;
  }
  if (_monBeobachter) _monBeobachter.disconnect();
  const mehr = document.querySelector('#mon-tbody [data-mehr]');
  if (mehr && wrap && 'IntersectionObserver' in window) {
    _monBeobachter = new IntersectionObserver(eintraege => {
      if (!eintraege.some(e => e.isIntersecting)) return;
      _monBeobachter.disconnect();
      _monZeigen += MON.tabelleSeite;
      _monRenderTable(_monRows);
    }, { root: wrap, rootMargin: '400px 0px' });
    _monBeobachter.observe(mehr);
  }
}

// Zweite waagerechte Bildlaufleiste über der Tabelle, läuft mit der unteren mit
function _monScrollObenAbgleichen() {
  const wrap = document.getElementById('mon-wrap');
  const oben = document.getElementById('mon-scroll-oben');
  if (!wrap || !oben) return;
  const breiter = wrap.scrollWidth > wrap.clientWidth + 1;
  oben.hidden = !breiter;
  if (!breiter) return;
  oben.style.width = wrap.clientWidth + 'px';
  oben.firstElementChild.style.width = wrap.scrollWidth + 'px';
  oben.scrollLeft = wrap.scrollLeft;
}

function _monDetailZeile(r, idx, spaltenAnzahl) {
  return `<tr class="mon-detail" data-detail="${idx}"><td colspan="${spaltenAnzahl}">${_monDetail(r, idx)}</td></tr>`;
}

// Alle Angaben zu einer Rechnung, auch aus Spalten, die gerade nicht angezeigt werden
function _monDetail(r, idx) {
  const block = (titel, paare) => {
    const inhalt = paare.filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => `<dt>${_esc(k)}</dt><dd>${v}</dd>`).join('');
    return inhalt ? `<section><h4>${_esc(titel)}</h4><dl>${inhalt}</dl></section>` : '';
  };
  const t = v => (v == null || v === '' ? '' : _esc(v));
  const p = _monPartnerSicher(r);
  const flags = [_monFormatmangel(r) && 'Formatmangel', r.manuellePruefung && ('Manuelle Prüfung' + (r.manuellePruefungGrund ? ': ' + r.manuellePruefungGrund : '')),
    r.rueckfrage && (_monBankKlaeren(r) ? 'Bankverbindung vor der Zahlung klären' : 'Rückfrage beim Lieferanten'),
    _monPruefungOffen(r) && 'Prüfung nicht gelaufen', r.konvertiert && 'technisch konvertiertes PDF', r.dublette && r.dubletteInfo].filter(Boolean);
  const stand = _monGeprueftMoeglich(r) ? _monPruefStand(r) : null;
  const erledigt = art => { const x = _monErledigt(r, art); return x ? `${_monErledigtText(r, art)}: ${x.vonName || x.von || ''} am ${_monDate(x.am)}` : ''; };
  const sonstige = typeof ugSonstige === 'function' && ugSonstige(r);
  const e = sonstige && typeof ugFuer === 'function' ? ugFuer(r) : null;
  const mails = sonstige && typeof ugMailsFuer === 'function' ? ugMailsFuer(r).slice(0, 3).map(m => _ugMailStand(m)) : [];
  const wer = x => `${x.vonName || x.von || ''} am ${_monDate(x.am)}`;
  const klein = sonstige && typeof ugKleinBestaetigt === 'function' ? ugKleinBestaetigt(r) : null;
  const ausland = sonstige && typeof ugAusland === 'function' ? ugAusland(r) : null;
  const geprueft = _monGeprueftMoeglich(r) ? ugGeprueft(r) : null;
  const b = r.bh;
  const dateien = [r.url ? `<a href="${_esc(r.url)}" target="_blank" rel="noopener">${r.ext ? 'Original (' + _esc(r.ext.toUpperCase()) + ')' : 'Original'} ↗</a>` : '']
    .concat((r.dateien || []).map(d => d.label === 'KoSIT-Bericht'
      ? `<a href="#" role="button" data-bericht="${idx}">Prüfbericht ↗</a>`
      : `<a href="${_esc(d.url)}" target="_blank" rel="noopener">${_esc(d.label)} ↗</a>`))
    .filter(Boolean).join('<br>');
  const aktionen = (b ? `<button type="button" class="bh-btn" data-bh="${idx}">Bearbeiten</button>` : _monMarkKnopf(r, idx))
    + _monDatenKnopf(r, idx)
    + (sonstige && typeof ugZelle === 'function' ? ugZelle(r, idx, _monGemeinsam(r)) : '')
    + _monErledigtZelle(r, idx);
  const daten = typeof rdGeprueft === 'function' ? rdGeprueft(r) : null;
  const datenText = daten ? `${wer(daten)}${daten.felder && daten.felder.length
    ? ', korrigiert: ' + daten.felder.map(k => (typeof RD_NAMEN !== 'undefined' && RD_NAMEN[k]) || k).join(', ') : ', nichts geändert'}`
    : _monGelesen(r) ? 'aus der PDF gelesen, noch nicht geprüft' : '';
  return `<div class="mon-det">`
    + block('Rechnung', [['Nummer', t(r.nummer) + (r.nummerAusDatei && r.nummer ? ' (aus dem Dateinamen)' : '')], ['Datum', t(_monDate(r.datum))],
        ['Erstellt am', t(_monZeit(r.erstellt)) + (_monVorGoLive(r) ? ' (vor dem Go-live)' : '')], ['Fällig am', t(_monDate(r.faelligkeit))],
        ['Werk', t(r.werk)], ['Richtung', t(r.richtung)], ['Typ', t(_monKlass(r))], ['Rechnungsart', r.info ? (r.avis ? 'Zahlungsavis' : 'Information') + ' (keine Rechnung)' : r.mahnung ? 'Mahnung (keine Rechnung)' : t(_monRechnungsart(r.art))],
        ['In derselben Mail', r.mailRechnungen ? t('Rechnung ' + r.mailRechnungen.join(', ')) : ''],
        ['Rechnungsdaten', t(datenText)]])
    + block(r.richtung === 'Eingang' ? 'Lieferant' : 'Kunde', [
        ['Name', p.name ? t(p.name) + t(_monPartnerQuelle(r, p)) : ''],
        ['Rechnungsmail von', t(r.absenderMail)], ['USt-IdNr.', t(r.ustid)],
        ['Versand', r.richtung === 'Ausgang' ? t(r.versand) : '']])
    + block('Beträge', [['Netto', t(_monGeld(r.netto, r))], ['Brutto', t(_monGeld(r.brutto, r))], ['Bestellnummer', t((b && b.bestellnr) || r.bestellnr)]])
    + block('Prüfung', [['Ergebnis', t(r.konform) + (r.richtung === 'Ausgang' && /^ungepr/i.test(r.konform || '') ? ' (' + MON_AUSGANG_UNGEPRUEFT + ')' : '')], ['Hinweis', t(_monHinweis(r))], ['Status', t(r.status)],
        ['Buchung', t(r.buchung) + (r.buchungAlt ? ` (gespeichert: ${t(r.buchungAlt)})` : '')], ['Prüfschritte', t(flags.join('\n'))],
        ['Fehler', t(r.fehler)], ['Als geprüft markiert', geprueft ? t(wer(geprueft)) : ''],
        ['Zweite Prüfung', stand && _monVierAugen(r) ? (stand.zweite ? t(wer(stand.zweite)) : 'noch offen (Vier-Augen-Prinzip)') : ''],
        ['Rückfrage', r.rueckfrage ? t(erledigt('rueckfrage') || 'noch offen') : ''],
        ['Zurückweisung', /zur(?:ü|ue)ckgew/i.test(r.buchung || '') ? t(erledigt('zurueckweisung') || 'noch nicht gesendet') : ''],
        ['Aufbewahrung', t(r.complianceTag)],
        ['Mails', !sonstige && typeof ugMailsFuer === 'function' ? t(ugMailsFuer(r).slice(0, 3)
          .map(m => ({ Zurueckweisung: 'Zurückweisung: ', Abweichung: 'Hinweis auf Abweichungen: ' }[m.art] || '') + _ugMailStand(m))
          .join(String.fromCharCode(10))) : '']])
    + (sonstige ? block('800.000 €', [
        ['Ausnahme', t(klein ? 'Kleinbetrag bestätigt von ' + wer(klein)
          : ausland ? `Lieferant ohne Sitz in Deutschland${ausland.landName ? ' (' + ausland.landName + ')' : ''}, bestätigt von ${wer(ausland)}` : '')],
        ['Einschätzung', e ? t(`${(typeof _UG_LABEL !== 'undefined' && _UG_LABEL[e.vermutung]) || e.vermutung}, ${e.vonName || e.von || ''} am ${_monDate(e.am)}`) : klein || ausland ? 'nicht nötig' : 'noch offen'],
        ['Lieferant informiert', t(typeof ugInformiert === 'function' ? ugInformiert(r) : '')], ['Mails', t(mails.join('\n'))]]) : '')
    + (b ? block('Bearbeitung', [['Varialnummer', t(b.varial)], ['Kontierung', t(b.kontierung)], ['Status', b.bstatus ? t(b.bstatus) : 'Offen (automatisch)'],
        ...(b.kreditorennr || b.gpName || b.zahlungZum ? [['Kreditorennummer', t(b.kreditorennr)], ['GP-Name', t(b.gpName)],
          ['Zahlung zum', t(b.zahlungZum ? _monDate(b.zahlungZum) : '')]] : []),
        ['Genehmigung', typeof bhOhneGenehmigung === 'function' && bhOhneGenehmigung(r) ? 'entfällt (zurückgewiesen)'
          : t([typeof bhGenehmigungsStand === 'function' ? bhGenehmigungsStand(b) : '', b.genehmigt && 'Genehmigt: ' + b.genehmigt,
          b.kommentar && 'Kommentar: ' + b.kommentar].filter(Boolean).join('\n'))],
        ['GF gesehen', b.gfGesehen ? 'Ja' : ''], ['Notiz', t(b.notiz)]]) : '')
    + (dateien ? `<section><h4>Dateien</h4><div>${dateien}</div>${r.originalName && r.originalName !== r.file
        ? `<p class="mon-det-klein">${r.richtung === 'Eingang' ? 'Dateiname beim Eingang' : 'Name der Quelldatei'}: ${_esc(r.originalName)}</p>` : ''}</section>` : '')
    + (r.listId && r.itemId ? `<section class="mon-ver"><h4>Versionsverlauf</h4>
        <button type="button" class="mon-reset" data-versionen="${idx}">Versionsverlauf anzeigen</button>
        <div class="mon-ver-liste"></div></section>` : '')
    + (aktionen ? `<div class="mon-det-aktionen">${aktionen}</div>` : '')
    + `</div>`;
}

/* ── Versionsverlauf einer Datei ───────────────────────────────────── */

// Felder, die SharePoint selbst pflegt: nicht als Änderung zeigen
const MON_VER_OHNE = /^(@|_|id$|Created|Modified|Author|Editor|ContentType|Edit$|LinkTitle|LinkFilename|DocIcon|ItemChildCount|FolderChildCount|AppAuthor|AppEditor|FileSizeDisplay|File_x0020_Size|SMTotal|ParentVersionString|ParentLeafName|ComplianceAssetId|Attachments)/;

function _monSpaltenTitelLaden(listId, token) {
  if (!_monSpaltenTitel.has(listId)) {
    _monSpaltenTitel.set(listId,
      _monGet(`${SP.graphBase}/sites/${_monSiteId}/lists/${listId}/columns?$select=name,displayName,hidden`, token)
        .then(d => new Map((d.value || []).filter(c => !c.hidden).map(c => [c.name, c.displayName])))
        .catch(() => new Map()));
  }
  return _monSpaltenTitel.get(listId);
}

/** Feldwert einer Version lesbar machen. */
function _monVerWert(v) {
  if (v == null || v === '') return '–';
  if (typeof v === 'boolean') return v ? 'Ja' : 'Nein';
  if (Array.isArray(v)) return v.map(_monVerWert).join(', ');
  if (typeof v === 'object') return String(v.LookupValue || v.displayName || v.Email || JSON.stringify(v));
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*Z$/.test(s)) {
    const zeit = new Date(s).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
    return _monDate(s) + (zeit === '00:00' ? '' : ' ' + zeit);
  }
  return s;
}

/**
 * Versionen einer Datei als Einträge für die gemeinsame Liste. Jeder Eintrag nennt
 * Datei, Zeit, Person und die geänderten Spalten. Aufgeklappt zeigt er alle Werte
 * dieser Version und öffnet die Datei, wie sie in dieser Version war.
 */
function _monVersionenEintraege(versionen, titel, datei) {
  const alt = versionen.slice().sort((a, b) => parseFloat(a.id) - parseFloat(b.id));
  const kurz = s => (s.length > 70 ? s.slice(0, 68) + '…' : s);
  const groesse = f => f.FileSizeDisplay || f.File_x0020_Size || f.SMTotalFileStreamSize || '';
  const sichtbar = k => !MON_VER_OHNE.test(k) && titel.has(k);
  // leer, fehlend und „Nein“ gelten als gleich (SharePoint lässt leere Felder weg)
  const norm = x => (x === false || x === '' || x == null ? null : x);
  return alt.map((v, i) => {
    const f = v.fields || {};
    const vorher = i > 0 ? (alt[i - 1].fields || {}) : null;
    const aend = [];
    if (vorher) {
      if (groesse(f) && groesse(vorher) && String(groesse(f)) !== String(groesse(vorher))) aend.push('Datei ersetzt');
      Array.from(new Set(Object.keys(f).concat(Object.keys(vorher)))).filter(sichtbar).forEach(k => {
        if (JSON.stringify(norm(f[k])) !== JSON.stringify(norm(vorher[k]))) {
          aend.push(`${titel.get(k)}: ${kurz(_monVerWert(vorher[k]))} → ${kurz(_monVerWert(f[k]))}`);
        }
      });
    }
    const wer = v.lastModifiedBy ? ((v.lastModifiedBy.user || v.lastModifiedBy.application || {}).displayName || '') : '';
    const was = !vorher ? 'angelegt' : aend.length ? aend.join('; ') : 'ohne sichtbare Änderung';
    const werte = Object.keys(f).filter(sichtbar).filter(k => f[k] != null && f[k] !== '')
      .sort((x, y) => titel.get(x).localeCompare(titel.get(y), 'de'))
      .map(k => `<dt>${_esc(titel.get(k))}</dt><dd>${_esc(_monVerWert(f[k]))}</dd>`).join('');
    const neueste = i === alt.length - 1;
    return {
      zeit: v.lastModifiedDateTime || '',
      nr: parseFloat(v.id) || 0,
      html: `<details class="mon-ver-v">
      <summary><span class="mon-ver-datei">${_esc(datei.label)}</span> <b>Version ${_esc(v.id)}</b> · ${_esc(_monVerWert(v.lastModifiedDateTime))}${wer ? ' · ' + _esc(wer) : ''}
        <span class="mon-ver-was">${_esc(was)}</span></summary>
      <dl>${werte}</dl>
      <button type="button" class="mon-reset" data-ver-datei="${_esc(v.id)}" data-ver-list="${_esc(datei.listId)}"
        data-ver-item="${_esc(datei.itemId)}" data-ver-ext="${_esc(datei.ext || '')}"${neueste ? ' data-ver-neu' : ''}>Datei dieser Version öffnen</button>
    </details>`,
    };
  });
}

/**
 * Dateien einer Rechnung für den Verlauf: Original, lesbares PDF, Prüfbericht. Die
 * Bearbeitung (Varialnummer, Kontierung, Genehmigung) liegt bei XML-Rechnungen am
 * lesbaren PDF, deshalb gehören alle Dateien in einen gemeinsamen Verlauf.
 */
function _monVerlaufDateien(r) {
  const ziel = r.bhQuelle || {};
  const name = (label, d) => label + (ziel.itemId && d.itemId === ziel.itemId ? ' (Bearbeitung)' : '');
  const dateien = [{ label: name(r.ext ? r.ext.toUpperCase() : 'Original', r), listId: r.listId, itemId: r.itemId, ext: r.ext }];
  (r.dateien || []).filter(d => d.listId && d.itemId)
    .forEach(d => dateien.push({ label: name(d.label, d), listId: d.listId, itemId: d.itemId, ext: d.ext }));
  return dateien.filter((d, i, a) => a.findIndex(x => x.itemId === d.itemId && x.listId === d.listId) === i);
}

async function _monVersionenZeigen(knopf) {
  const r = _monRows[Number(knopf.getAttribute('data-versionen'))];
  const ziel = knopf.parentElement.querySelector('.mon-ver-liste');
  if (!r || !ziel) return;
  knopf.disabled = true;
  knopf.textContent = 'Wird geladen…';
  try {
    const token = await acquireToken(SP.scopes);
    // Alle Seiten holen: Graph liefert lange Verläufe in Teilen (@odata.nextLink)
    const versionenVon = async d => {
      const liste = [];
      let url = `${SP.graphBase}/sites/${_monSiteId}/lists/${d.listId}/items/${d.itemId}/versions`;
      for (let seite = 0; url && seite < 20; seite++) {
        const antwort = await _monGet(url, token);
        liste.push(...(antwort.value || []));
        url = antwort['@odata.nextLink'] || null;
      }
      return liste;
    };
    const dateien = _monVerlaufDateien(r);
    const eintraege = [];
    for (const d of dateien) {
      const [versionen, titel] = await Promise.all([versionenVon(d), _monSpaltenTitelLaden(d.listId, token)]);
      eintraege.push(..._monVersionenEintraege(versionen, titel, d));
    }
    eintraege.sort((a, b) => (a.zeit < b.zeit ? 1 : a.zeit > b.zeit ? -1 : b.nr - a.nr));
    ziel.innerHTML = eintraege.length
      ? `<p class="mon-det-klein">${eintraege.length} Version${eintraege.length === 1 ? '' : 'en'} an ${dateien.length} Datei${dateien.length === 1 ? '' : 'en'} `
        + `(${dateien.map(d => _esc(d.label)).join(', ')}), neueste oben</p>`
        + `<div class="mon-ver-rollen">${eintraege.map(e => e.html).join('')}</div>`
      : '<p class="mon-det-klein">Keine Versionen gefunden.</p>';
    knopf.textContent = 'Neu laden';
  } catch (e) {
    ziel.innerHTML = `<p class="mon-det-klein">Versionen nicht lesbar: ${_esc(e.message || String(e))}</p>`;
    knopf.textContent = 'Versionsverlauf anzeigen';
  }
  knopf.disabled = false;
}

/**
 * Datei so öffnen, wie sie in einer Version war (neueste: aktuelle Datei).
 * Die Dateien kommen von Lieferanten. Eine blob:-URL gehört zum Origin der App, deshalb
 * nie mit aktivem Typ öffnen: XML als Text (ein XHTML-script in der XML liefe sonst mit),
 * PDF im PDF-Betrachter, alles andere nur als Download. Das neue Fenster bekommt keinen
 * Zugriff auf die App (opener = null).
 */
async function _monVersionDateiOeffnen(datei, versionId, neueste) {
  const typ = _monSichererTyp(datei.ext);
  const fenster = typ ? window.open('', '_blank') : null;
  if (fenster) fenster.opener = null;
  try {
    const token = await acquireToken(SP.scopes);
    const basis = `${SP.graphBase}/sites/${_monSiteId}/lists/${datei.listId}/items/${datei.itemId}/driveItem`;
    const resp = await fetch(neueste ? `${basis}/content` : `${basis}/versions/${encodeURIComponent(versionId)}/content`,
      { headers: { 'Authorization': `Bearer ${token}` } });
    if (!resp.ok) throw new Error(`Datei (${resp.status})`);
    const blob = new Blob([await resp.blob()], { type: typ || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    if (typ) {
      if (fenster) fenster.location = url; else window.open(url, '_blank', 'noopener');
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = (datei.label || 'datei').replace(/[\\/:*?"<>|]+/g, '_') + (datei.ext ? '.' + datei.ext : '');
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    if (fenster) fenster.close();
    window.alert(`Version ${versionId} ließ sich nicht öffnen: ${e.message || e}`);
  }
}

/** Anzeigetyp für fremde Dateien im eigenen Origin: nur Typen ohne Skripte, sonst '' = Download. */
function _monSichererTyp(ext) {
  return { xml: 'text/plain;charset=utf-8', pdf: 'application/pdf' }[String(ext || '').toLowerCase()] || '';
}

/* ── Prüfbericht ───────────────────────────────────────────────────── */

// Ergebnis und Farbe des Balkens je gespeicherter Konformität (wie die Ampel in der Tabelle)
const MON_BERICHT_ERGEBNIS = [
  [/^gr/i, 'Konform (grün)', '#047857'],
  [/^gel/i, 'Gültig, mit Warnungen (gelb)', '#F08300'],
  [/^rot/i, 'Nicht konform (rot)', '#B42318'],
];

/**
 * Angaben für pbBerichtHtml (js/pruefbericht.js) aus der Zeile, dem gelesenen Bericht des
 * Prüfwerkzeugs (pbRohbericht) und dem Inhalt der Rechnung (pbInhalt). Das Ergebnis ist das
 * gespeicherte, wie in der Tabelle. Die Befunde kommen aus dem Bericht.
 */
function _monBerichtDaten(r, roh, inhalt) {
  const [, ergebnis, akzent] = MON_BERICHT_ERGEBNIS.find(([re]) => re.test(r.konform || '')) || [null, r.konform || '', '#17509E'];
  const hinweis = _monHinweis(r);
  return {
    titel: 'Prüfbericht' + (r.nummer ? ' ' + r.nummer : ''),
    nummer: r.nummer,
    zeilen: [
      ['Rechnungsnummer', r.nummer], ['Rechnungsdatum', _monDate(r.datum)], ['Betrag', _monGeld(r.brutto, r)],
      ['Rechnungssteller', r.steller], ['Rechnungsempfänger', r.empf], ['Werk', [r.werk, r.richtung].filter(Boolean).join(', ')],
      ['Prüfung', roh.werkzeug], ['Geprüft am', _monZeit(roh.zeit)], ['Ergebnis', ergebnis],
      ['Einordnung', hinweis !== ergebnis ? hinweis : ''],
    ],
    akzent,
    befunde: roh.befunde,
    leer: 'Keine Befunde.',
    inhalt,
    csp: true,
    fuss: [
      'Erstellt im Rechnungsmonitoring am ' + _monZeit(new Date().toISOString()) + ' aus dem gespeicherten Bericht und der E-Rechnung.',
    ],
  };
}

/** XML der E-Rechnung: die Datei selbst oder die in der PDF eingebettete (ZUGFeRD), sonst ''. */
async function _monRechnungsXml(r, laden) {
  const xmlDatei = r.ext === 'xml' ? r : (r.dateien || []).find(d => d.ext === 'xml' && d.label === 'XML');
  if (xmlDatei && xmlDatei.listId && xmlDatei.itemId) return (await laden(xmlDatei)).text();
  if (r.ext !== 'pdf' || !r.listId || !r.itemId || !window.pdfjsLib) return '';
  const puffer = await (await laden(r)).arrayBuffer();
  if (puffer.byteLength > 30 * 1024 * 1024) return '';
  // Aufräumen über die Ladeaufgabe: Das Dokument selbst hat in pdf.js 6 kein destroy()
  const laden2 = window.pdfjsLib.getDocument({ data: new Uint8Array(puffer), isEvalSupported: false });
  try {
    const doc = await laden2.promise;
    // pdf.js 6 liefert eine Map ohne Inhalt (der kommt über getAttachmentContent), ältere ein Objekt mit content
    const roh = await doc.getAttachments();
    const anlagen = roh instanceof Map ? [...roh].map(([id, a]) => Object.assign({ id }, a)) : Object.entries(roh || {}).map(([id, a]) => Object.assign({ id }, a));
    const xml = anlagen.find(a => /^(factur-x|zugferd-invoice|xrechnung)\.xml$/i.test(a.filename || ''))
      || anlagen.find(a => /\.xml$/i.test(a.filename || ''));
    if (!xml) return '';
    const bytes = xml.content || (typeof doc.getAttachmentContent === 'function' ? await doc.getAttachmentContent(xml.id) : null);
    return bytes ? new TextDecoder('utf-8').decode(bytes) : '';
  } finally {
    laden2.destroy();
  }
}

/**
 * Prüfbericht im Layout der Mail an Lieferanten in einem neuen Fenster. Die gespeicherten
 * Dateien werden nur gelesen, nie als HTML geöffnet: Die Seite baut die App aus maskierten
 * Texten (pbEsc), mit einer CSP ohne Skripte. Das Fenster bekommt keinen Zugriff auf die App.
 */
async function _monBerichtOeffnen(r) {
  const bericht = (r.dateien || []).find(d => d.label === 'KoSIT-Bericht' && d.listId && d.itemId);
  if (!bericht) return;
  const fenster = window.open('', '_blank');
  if (fenster) fenster.opener = null;
  try {
    const token = await acquireToken(SP.scopes);
    const laden = async d => {
      const resp = await fetch(`${SP.graphBase}/sites/${_monSiteId}/lists/${d.listId}/items/${d.itemId}/driveItem/content`,
        { headers: { 'Authorization': `Bearer ${token}` } });
      if (!resp.ok) throw new Error(`Datei (${resp.status})`);
      return resp;
    };
    const roh = pbRohbericht(await (await laden(bericht)).text());
    // Ohne Inhalt der Rechnung bleibt der Bericht vollständig, nur der letzte Abschnitt fehlt
    let inhalt = [];
    try {
      const xml = await _monRechnungsXml(r, laden);
      const doc = xml ? new DOMParser().parseFromString(xml, 'application/xml') : null;
      if (doc && !doc.getElementsByTagName('parsererror').length) inhalt = pbInhalt(doc.documentElement);
    } catch (e) { console.warn('Prüfbericht ohne Rechnungsinhalt:', e); }
    const html = pbBerichtHtml(_monBerichtDaten(r, roh, inhalt));
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    if (fenster) fenster.location = url; else window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    if (fenster) fenster.close();
    window.alert(`Der Prüfbericht ließ sich nicht öffnen: ${e.message || e}`);
  }
}

function _monZeileUmschalten(tr) {
  const idx = Number(tr.getAttribute('data-zeile'));
  const r = _monRows[idx];
  if (!r) return;
  const key = _monKey(r);
  const naechste = tr.nextElementSibling;
  if (_monOffen.has(key)) {
    _monOffen.delete(key);
    if (naechste && naechste.classList.contains('mon-detail')) naechste.remove();
  } else {
    _monOffen.add(key);
    tr.insertAdjacentHTML('afterend', _monDetailZeile(r, idx, tr.children.length));
  }
  const offen = _monOffen.has(key);
  tr.classList.toggle('offen', offen);
  tr.setAttribute('aria-expanded', String(offen));
  _monNachTabelle(_monRows.slice(0, _monZeigen));
}

function _monDichteSetzen(d) {
  _monDichte = d === 'gross' ? 'gross' : 'kompakt';
  const wrap = document.getElementById('mon-wrap');
  if (wrap) wrap.className = 'mon-table-wrap dichte-' + _monDichte;
  document.querySelectorAll('[data-dichte]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.getAttribute('data-dichte') === _monDichte)));
  try { localStorage.setItem('mon-dichte', _monDichte); } catch (e) { /* ohne Speicher */ }
}

function _monVollbild(an) {
  const bereich = document.getElementById('mon-tabelle');
  if (!bereich) return;
  const jetzt = typeof an === 'boolean' ? an : !bereich.classList.contains('vollbild');
  bereich.classList.toggle('vollbild', jetzt);
  document.body.classList.toggle('mon-vollbild-an', jetzt);
  const knopf = document.getElementById('mon-vollbild');
  if (knopf) knopf.textContent = jetzt ? '✕ Vollbild beenden' : '⛶ Vollbild';
  const wrap = document.getElementById('mon-wrap');
  if (wrap) wrap.style.setProperty('--mon-wrap-breite', wrap.clientWidth + 'px');
  _monScrollObenAbgleichen();
}

function _monAnsichtEvents() {
  let d = 'normal';
  try { d = localStorage.getItem('mon-dichte') || 'kompakt'; } catch (e) { /* ohne Speicher */ }
  _monDichteSetzen(d);
  document.querySelectorAll('[data-dichte]').forEach(b =>
    b.addEventListener('click', () => _monDichteSetzen(b.getAttribute('data-dichte'))));

  const alle = document.getElementById('mon-alle-auf');
  if (alle) alle.addEventListener('click', () => {
    const sicht = _monRows.slice(0, _monZeigen);
    const alleOffen = sicht.every(r => _monOffen.has(_monKey(r)));
    sicht.forEach(r => (alleOffen ? _monOffen.delete(_monKey(r)) : _monOffen.add(_monKey(r))));
    _monRenderTable(_monRows);
  });

  const voll = document.getElementById('mon-vollbild');
  if (voll) voll.addEventListener('click', () => _monVollbild());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.body.classList.contains('mon-vollbild-an') && !document.querySelector('dialog[open]')) {
      _monVollbild(false);
    }
  });

  const wrap = document.getElementById('mon-wrap');
  const hoch = document.getElementById('mon-nachoben');
  if (wrap && hoch) {
    wrap.addEventListener('scroll', () => { hoch.hidden = wrap.scrollTop < 400; }, { passive: true });
    hoch.addEventListener('click', () => wrap.scrollTo({ top: 0, behavior: 'smooth' }));
  }
  window.addEventListener('resize', () => {
    if (wrap) wrap.style.setProperty('--mon-wrap-breite', wrap.clientWidth + 'px');
    _monScrollObenAbgleichen();
  });

  // obere und untere Bildlaufleiste koppeln
  const oben = document.getElementById('mon-scroll-oben');
  if (wrap && oben) {
    let quelle = null;
    oben.addEventListener('scroll', () => {
      if (quelle === wrap) { quelle = null; return; }
      quelle = oben; wrap.scrollLeft = oben.scrollLeft;
    }, { passive: true });
    wrap.addEventListener('scroll', () => {
      if (quelle === oben) { quelle = null; return; }
      if (oben.scrollLeft !== wrap.scrollLeft) { quelle = wrap; oben.scrollLeft = wrap.scrollLeft; }
    }, { passive: true });
  }

  // Spaltenbreite per Ziehen am rechten Rand der Kopfzelle, Doppelklick = Standard
  const kopfBereich = document.querySelector('table.mon-table thead');
  let zug = null;
  if (kopfBereich) {
    kopfBereich.addEventListener('pointerdown', e => {
      const g = e.target.closest('[data-griff]');
      if (!g) return;
      e.preventDefault();
      const col = document.querySelector(`#mon-cols col[data-sp="${g.dataset.griff}"]`);
      if (!col) return;
      zug = { id: g.dataset.griff, col, start: e.clientX, breite: parseFloat(col.style.width) || 100, neu: 0 };
      try { g.setPointerCapture(e.pointerId); } catch (_) { /* ohne Capture weiter */ }
      document.body.classList.add('mon-zieht');
    });
    kopfBereich.addEventListener('pointermove', e => {
      if (!zug) return;
      zug.neu = Math.max(48, Math.min(900, Math.round(zug.breite + e.clientX - zug.start)));
      zug.col.style.width = zug.neu + 'px';
      _monTabBreiteSetzen();
    });
    const ende = () => {
      if (!zug) return;
      if (zug.neu) {
        const alle = _monEigeneBreiten();
        const w = _monAnsichtWerk || '';
        // Breiten von vor dem letzten Standard gelten nicht mehr: mit dieser einen neu anfangen
        alle[w] = Object.assign({}, _monEigeneAktiv(w), { [zug.id]: zug.neu });
        _monEigeneBreitenSpeichern(alle);
        const am = _monEigeneBreitenAm();
        am[w] = new Date().toISOString();
        try { localStorage.setItem('mon-breiten-am', JSON.stringify(am)); } catch (e) { /* ohne Speicher */ }
        _monGriffZeit = Date.now();
        const zurueck = document.getElementById('mon-breiten-zurueck');
        if (zurueck) zurueck.hidden = false;
      }
      zug = null;
      document.body.classList.remove('mon-zieht');
      _monScrollObenAbgleichen();
      if (wrap) wrap.style.setProperty('--mon-wrap-breite', wrap.clientWidth + 'px');
    };
    kopfBereich.addEventListener('pointerup', ende);
    kopfBereich.addEventListener('pointercancel', ende);
    kopfBereich.addEventListener('dblclick', e => {
      const g = e.target.closest('[data-griff]');
      if (!g) return;
      const alle = _monEigeneBreiten();
      const w = _monAnsichtWerk || '';
      if (alle[w]) { delete alle[w][g.dataset.griff]; _monEigeneBreitenSpeichern(alle); }
      _monGriffZeit = Date.now();
      _monRenderTable(_monRows);
    });
  }
  const breitenZurueck = document.getElementById('mon-breiten-zurueck');
  if (breitenZurueck) breitenZurueck.addEventListener('click', () => {
    const alle = _monEigeneBreiten();
    delete alle[_monAnsichtWerk || ''];
    _monEigeneBreitenSpeichern(alle);
    _monRenderTable(_monRows);
  });

  // Zeile per Tastatur auf- und zuklappen
  const tbody = document.getElementById('mon-tbody');
  if (tbody) tbody.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr.mon-zeile')) {
      e.preventDefault();
      _monZeileUmschalten(e.target);
    }
  });
}

/* ── Spalten je Werk festlegen (Admin) ──────────────────────────────── */

function _monSpaltenDialog(werk) {
  const dlg = document.getElementById('sp-dialog');
  if (!dlg || typeof bhEinstSpeichern !== 'function') return;
  const werke = Array.from(new Set(_monLibs.map(l => l.werk).filter(Boolean))).sort();
  let w = werk && werke.includes(werk) ? werk : werke[0];
  const zeichnen = () => {
    const gewaehlt = _monSpaltenIds(w);
    const vorlage = !_monSpaltenEingestellt(w) && _monSpaltenVorlage();
    const ids = gewaehlt.includes('links') ? gewaehlt : ['links'].concat(gewaehlt);
    // erst die gewählten in ihrer Reihenfolge, dahinter die übrigen
    const reihe = ids.filter(id => MON_SPALTEN.some(sp => sp.id === id))
      .concat(MON_SPALTEN.map(sp => sp.id).filter(id => !ids.includes(id)));
    const bh = bhBearbeitenAn(w);
    // Maßgeblich ist, was die Tabelle gerade zeigt (_monBreitenWieAngezeigt). Für Spalten,
    // die dort nicht zu sehen sind, gelten die eigenen Breiten des Werks, sonst die der
    // Ansicht oder eines anderen Werks (gespeichert wird je Werk der Ansicht beim Ziehen).
    const alleEigenen = _monEigeneBreiten();
    const breitenQuelle = [w, _monAnsichtWerk || ''].concat(Object.keys(alleEigenen))
      .find(k => Object.keys(_monEigeneAktiv(k)).length);
    dlg.innerHTML = `
      <form method="dialog" class="ug-form">
        <div class="ug-kopf"><h3>Spalten je Werk</h3><button type="button" class="ug-x" data-sp-zu aria-label="Schließen">✕</button></div>
        <label class="ug-lbl">Werk<select id="sp-werk">${werke.map(x => `<option${x === w ? ' selected' : ''}>${_esc(x)}</option>`).join('')}</select></label>
        <label class="bh-check"><input type="checkbox" id="sp-bh"${bh ? ' checked' : ''}> Bearbeiten-Funktion (Varialnummer, Kontierung, Genehmigung)</label>
        <p class="ug-hinweis">Haken = Spalte wird angezeigt. Reihenfolge per Ziehen am ☰ oder mit den Pfeilen.${vorlage
          ? ` ${_esc(w)} hat keine eigene Einstellung und zeigt die Spalten von ${_esc(vorlage)}.` : ''}</p>
        <ul class="sp-liste" id="sp-liste">${reihe.map(id => {
          const sp = MON_SPALTEN.find(x => x.id === id);
          return `<li class="sp-zeile${sp.bh ? ' sp-bh' : ''}" draggable="true" data-sp-li="${sp.id}">
            <span class="sp-griff" aria-hidden="true">☰</span>
            <label class="bh-check"><input type="checkbox" data-sp="${sp.id}"${ids.includes(sp.id) ? ' checked' : ''}${sp.fest ? ' checked disabled' : ''}${sp.bh && !bh ? ' disabled' : ''}> ${_esc(sp.name || sp.titel)}${sp.fest ? ' <small>(immer)</small>' : ''}</label>
            <button type="button" class="sp-pfeil" data-sp-hoch title="nach oben" aria-label="${_esc(sp.name || sp.titel)} nach oben">▲</button>
            <button type="button" class="sp-pfeil" data-sp-runter title="nach unten" aria-label="${_esc(sp.name || sp.titel)} nach unten">▼</button>
          </li>`;
        }).join('')}</ul>
        <label class="ug-lbl">Speichern für<select id="sp-umfang">
          <option value="werk">nur ${_esc(w)}</option>
          <option value="alle">alle Werke (${_esc(werke.join(', '))})</option></select></label>
        <label class="bh-check"><input type="checkbox" id="sp-breiten"> Meine Spaltenbreiten als Standard für alle übernehmen <small>(wie die Tabelle sie gerade zeigt)</small></label>
        <p class="ug-hinweis">Die Einstellungen gelten für alle, die das Monitoring nutzen. Eigene Breiten, die jemand selbst zieht, gehen vor. Ist kein Werk gefiltert, zeigt die Tabelle die Spalten aller Werke, Zellen eines Werks ohne die Spalte bleiben leer.</p>
        <p class="ug-meldung" id="sp-meldung" role="status"></p>
        <div class="ug-aktionen">
          <button type="button" class="ug-sek" data-sp-standard>Standard</button>
          <button type="button" class="ug-sek" data-sp-zu>Abbrechen</button>
          <button type="button" class="ug-prim" data-sp-speichern>Speichern</button>
        </div>
      </form>`;
    dlg.querySelector('#sp-werk').addEventListener('change', ev => { w = ev.target.value; zeichnen(); });
    dlg.querySelector('#sp-bh').addEventListener('change', ev => {
      dlg.querySelectorAll('.sp-bh input').forEach(i => { i.disabled = !ev.target.checked; });
    });
    // Reihenfolge: Pfeile und Ziehen
    const liste = dlg.querySelector('#sp-liste');
    liste.addEventListener('click', ev => {
      const li = ev.target.closest('li');
      if (!li) return;
      if (ev.target.closest('[data-sp-hoch]') && li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling);
      if (ev.target.closest('[data-sp-runter]') && li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li);
    });
    let gezogen = null;
    liste.addEventListener('dragstart', ev => {
      gezogen = ev.target.closest('li');
      if (gezogen) { gezogen.classList.add('zieht'); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', gezogen.dataset.spLi); }
    });
    liste.addEventListener('dragend', () => { if (gezogen) gezogen.classList.remove('zieht'); gezogen = null; });
    liste.addEventListener('dragover', ev => {
      if (!gezogen) return;
      ev.preventDefault();
      const ziel = ev.target.closest('li');
      if (!ziel || ziel === gezogen) return;
      const r = ziel.getBoundingClientRect();
      liste.insertBefore(gezogen, ev.clientY > r.top + r.height / 2 ? ziel.nextElementSibling : ziel);
    });
    dlg.querySelectorAll('[data-sp-zu]').forEach(x => x.addEventListener('click', () => dlg.close()));
    dlg.querySelector('[data-sp-standard]').addEventListener('click', () => {
      const ordnung = MON_STANDARD.concat(MON_SPALTEN.map(sp => sp.id).filter(id => !MON_STANDARD.includes(id)));
      ordnung.forEach(id => { const li = liste.querySelector(`[data-sp-li="${id}"]`); if (li) liste.appendChild(li); });
      dlg.querySelectorAll('[data-sp]').forEach(i => { if (!i.disabled || i.getAttribute('data-sp') !== 'links') i.checked = MON_STANDARD.includes(i.getAttribute('data-sp')); });
    });
    dlg.querySelector('[data-sp-speichern]').addEventListener('click', async () => {
      const spalten = Array.from(liste.querySelectorAll('[data-sp]'))
        .filter(i => i.checked || i.getAttribute('data-sp') === 'links').map(i => i.getAttribute('data-sp'));
      const meldung = dlg.querySelector('#sp-meldung');
      dlg.querySelectorAll('.ug-aktionen button').forEach(b => { b.disabled = true; });
      meldung.textContent = 'Wird gespeichert…';
      try {
        const teil = { spalten, bearbeiten: dlg.querySelector('#sp-bh').checked, spaltenAm: new Date().toISOString() };
        const breitenWahl = dlg.querySelector('#sp-breiten');
        if (breitenWahl && breitenWahl.checked) {
          teil.breiten = _monBreitenWieAngezeigt(Object.assign({}, bhWerkEinst(w).breiten, _monEigeneAktiv(breitenQuelle)));
          // ab jetzt gilt der Standard für alle, auch für die, die vorher selbst gezogen haben
          teil.breitenStand = new Date().toISOString();
        }
        await bhEinstSpeichern(dlg.querySelector('#sp-umfang').value === 'alle' ? werke : w, teil);
        dlg.close();
        _monUpdate(_monDateien);
      } catch (err) {
        meldung.textContent = err.message || String(err);
        meldung.className = 'ug-meldung nicht';
        dlg.querySelectorAll('.ug-aktionen button').forEach(b => { b.disabled = false; });
      }
    });
  };
  zeichnen();
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

// Geschaeftspartner der Zeile: Eingang = Steller, Ausgang = Empfaenger. Angezeigt
// wird nur, was sicher ist: der Name aus der E-Rechnung (XML) oder der Name, den die
// Buchhaltung bei der 800k-Einschaetzung bestaetigt hat (js/umsatzgrenze.js). Den
// Namen, den der Pruefdienst aus dem PDF-Text gelesen hat, zeigt die Tabelle nicht.

/** Stammen die Kopfdaten aus einer XML (ZUGFeRD, XRechnung) statt aus dem PDF-Text? */
function _monAusXml(r) {
  return ['ZUGFeRD', 'XRechnung'].includes(_monKlass(r)) || r.ext === 'xml'
    || (r.dateien || []).some(d => d.label === 'XML');
}

/**
 * Sicherer Name und seine Quelle: { name, quelle, eintrag, bestaetigt }. quelle ist 'rechnung'
 * (an dieser Rechnung eingetragen, unter „Bearbeiten“ oder bei der 800k-Einschätzung), 'xml',
 * 'register' (aus dem Lieferantenregister über USt-IdNr. oder Name erkannt) oder ''.
 * bestaetigt: Die Kreditorenbuchhaltung hat den Lieferanten geprüft und bestätigt (Siegel ✓).
 * Sonst der beim Eingang aus dem PDF gelesene Name, quelle 'gelesen': grau, nicht bestätigt.
 */
function _monPartnerSicher(r) {
  if (r.richtung !== 'Eingang') return { name: r.empf || '', quelle: 'xml' };
  const l = typeof ugLieferantFuer === 'function' ? ugLieferantFuer(r) : null;
  const bestaetigt = !!(l && l.bestaetigtAm);
  if (l && l.name && l.treffer === 'rechnung') return { name: l.name, quelle: 'rechnung', eintrag: l, bestaetigt };
  if (r.steller && _monAusXml(r)) return { name: r.steller, quelle: 'xml', eintrag: l, bestaetigt };
  if (l && l.name) return { name: l.name, quelle: 'register', eintrag: l, bestaetigt };
  return r.steller ? { name: r.steller, quelle: 'gelesen' } : { name: '', quelle: '' };
}

/**
 * Wert stammt aus dem PDF-Text oder Scan, nicht aus einer E-Rechnung, und niemand hat ihn unter
 * „Daten prüfen“ (js/rechnungsdaten.js) geprüft? Dann zeigt die Tabelle ihn grau.
 */
function _monGelesen(r) {
  return r.richtung === 'Eingang' && typeof ugMitXml === 'function' && !ugMitXml(r)
    && !(typeof rdGeprueft === 'function' && rdGeprueft(r));
}

/** Knopf „Daten prüfen“ für PDFs ohne E-Rechnung, in jedem Werk (auch ohne „Bearbeiten“). */
function _monDatenKnopf(r, idx) {
  if (typeof rdMoeglich !== 'function' || !rdMoeglich(r)) return '';
  const g = rdGeprueft(r);
  return g
    ? `<button type="button" class="bh-btn" data-rd="${idx}" title="${_esc(`Rechnungsdaten geprüft von ${g.vonName || g.von || ''} am ${_monDate(g.am)}`)}">Daten ✓</button>`
    : `<button type="button" class="bh-btn" data-rd="${idx}" title="Aus der PDF gelesene Rechnungsdaten prüfen und korrigieren">Daten prüfen</button>`;
}

/** Knopf „Status“ (Mahnung, Zahlungsavis, Information) in Werken ohne „Bearbeiten“, außer SCH, SHB und WGC. */
function _monMarkKnopf(r, idx) {
  if (!r || !r.markQuelle || typeof bhMarkierenOeffnen !== 'function') return '';
  return r.markierung
    ? `<button type="button" class="bh-btn" data-mark="${idx}" title="${_esc(`Von Hand als ${r.markierung} markiert. Klicken zum Ändern.`)}">${_esc(r.markierung)} ✎</button>`
    : `<button type="button" class="bh-btn" data-mark="${idx}" title="Als Mahnung, Zahlungsavis oder Information markieren (keine Rechnung)">Status</button>`;
}

/** Woher der Name stammt und ob er bestätigt ist, als Zusatz in Klammern ('' bei XML ohne Siegel). */
function _monPartnerQuelle(r, p) {
  if (p.quelle === 'gelesen') return ' (aus der Rechnung gelesen, nicht bestätigt)';
  const l = p.eintrag || {};
  const wer = l.bestaetigtVonName || l.bestaetigtVon || '';
  const siegel = p.bestaetigt
    ? `geprüft und bestätigt${wer ? ' von ' + wer : ''}${l.bestaetigtAm ? ' am ' + _monDate(l.bestaetigtAm) : ''}` : '';
  if (p.quelle === 'rechnung') return ` (${siegel || 'an dieser Rechnung eingetragen, noch nicht bestätigt'})`;
  if (p.quelle === 'register') {
    return ` (aus dem Lieferantenregister über ${l.treffer === 'vat' ? 'die USt-IdNr.' : l.treffer === 'absender' ? 'die Absenderadresse' : 'den Namen'}${siegel ? ', ' + siegel : ', noch nicht bestätigt'})`;
  }
  return siegel ? ` (${siegel})` : '';
}

function _monPartner(r) {
  return _monPartnerSicher(r).name;
}

function _monPartnerCell(r) {
  const p = _monPartnerSicher(r);
  const quelle = _monPartnerQuelle(r, p);
  const siegel = p.bestaetigt ? ' <span class="mon-ok" aria-label="bestätigt">✓</span>' : '';
  const name = p.quelle === 'gelesen'
    ? `<span class="mon-gelesen" title="${_esc('Lieferant' + quelle)}">${_esc(p.name)}</span>`
    : p.quelle === 'register'
    ? `<span title="${_esc('Lieferant' + quelle)}" style="font-style:italic;">${_esc(p.name)}</span>${siegel}`
    : quelle ? `<span title="${_esc('Lieferant' + quelle)}">${_esc(p.name)}</span>${siegel}` : _esc(p.name);
  // Absender der Rechnungsmail (vom Eingangs-Flow, also sicher)
  const mail = r.richtung === 'Eingang' && r.absenderMail
    ? `<div class="mon-mail" title="Absender der Rechnungsmail">✉ ${_esc(r.absenderMail)}</div>` : '';
  return (name + mail) || '<span style="color:#9ca3af;">–</span>';
}

// Klartext-Hinweis zur Konformität. Nimmt einen bereits fertigen API-Hinweis
// unverändert; enthält der gespeicherte Text noch die rohen KoSIT-Codes
// (BR-*/CII-*), wird daraus ein verständlicher Satz gemacht. Spiegelt
// _hinweisAusBefunden in api/src/kosit.js wider. Leer bei grün/ohne Meldung.
function _monHinweis(r) {
  const s = (r.meldung || '').trim();
  const k = (r.konform || '').toLowerCase();
  // Rückfrage aus dem Abgleich Bild gegen XML: dieser Grund geht vor, auch wenn die Meldung
  // dahinter KoSIT-Regelcodes enthält (die würden sonst durch einen allgemeinen Satz ersetzt)
  const abgleich = r.rueckfrage ? s.split(' | ').map(t => t.trim()).find(t => /^(Materielle Abweichung Sichtbild|Bankverbindung vor der Zahlung)/.test(t)) : '';
  // Alter Text bei anderer IBAN (bis 17.11.2026): nicht „aus der XML buchen“, sondern vor der Zahlung klären
  if (abgleich && _monBankKlaeren(r) && /^Materielle/.test(abgleich)) {
    return abgleich.replace(/ ?Gebucht wird aus der XML\.?$/, '')
      + ' Bankverbindung vor der Zahlung beim Lieferanten über eine bekannte Telefonnummer bestätigen.';
  }
  if (abgleich) return abgleich;
  if (!s && _monPruefungOffen(r)) return MON_PRUEFUNG_OFFEN;
  if (k.startsWith('gr')) return r.rueckfrage ? s : '';
  // Bis 10/2026 schrieb die Prüfung bei Warnungen (und manchen Fehlern) keinen Text.
  if (!s && k.startsWith('gel')) return 'Nur Warnungen, die Rechnung ist gültig. Details im Prüfbericht.';
  if (!s && k.startsWith('rot')) return 'Nicht konform. Details im Prüfbericht.';
  if (!s) return '';
  // Seit 10/2026 trägt jede Meldung ihre Stufe („Warnung: …“, „Fehler: …“). Warnungen sind keine
  // Fehler: Gibt es nur sie, sagt der Hinweis es wie der Prüfdienst (api/src/hinweis.js). Bei rot
  // zählen nur die Fehlertexte, sonst deutet eine Regel aus einer Warnung den Hinweis (BR-DE-21).
  const teile = s.split(' | ').map(t => t.trim());
  const warn = [...new Set(teile.filter(t => /^Warnung: /.test(t)).map(t => t.slice(9)))];
  const fehl = teile.filter(t => /^Fehler: /.test(t)).map(t => t.slice(8));
  if (k.startsWith('gel') && warn.length && !fehl.length) {
    // ZUGFeRD im Profil EN 16931 (Kunde im Ausland, ältere Rechnungen auch im Inland) trägt nicht die
    // XRechnung-Kennung und keinen Geschäftsprozess. Beides meldet der Prüfdienst immer, es ist formal.
    const formal = w => /Business process MUST|\bBR-DE-21\b/.test(w);
    const wichtig = warn.filter(w => !formal(w));
    if (!wichtig.length) return 'Nur formale Hinweise zur XRechnung-Kennung (BR-DE-21) und zum Geschäftsprozess. Bei ZUGFeRD im Profil EN 16931 üblich, die Rechnung ist gültig.';
    const erste = wichtig[0].length > 160 ? wichtig[0].slice(0, 157) + '…' : wichtig[0];
    return `Nur Warnungen, die Rechnung ist gültig: ${erste}` + (warn.length > 1 ? ` (und ${warn.length - 1} weitere)` : '');
  }
  if (!/BR-[A-Z0-9]|CII-(SR|DT)-/i.test(s)) return _monAlterText(s); // schon Klartext -> so anzeigen
  const f = fehl.length ? fehl.join(' | ') : s;
  const regeln = [
    [/BR-CO-25\b/i, 'Weder Fälligkeitsdatum noch Zahlungsbedingung angegeben (BR-CO-25). Eines von beiden fehlt in der Rechnung.'],
    [/BR-CL-18\b/i, 'Positionen ohne USt-Kategorie-Code (BT-151). Der Rechnungssteller muss je Position eine USt-Kategorie angeben.'],
    [/BR-CO-1[0-7]\b/i, 'Rechnerische Summen stimmen nicht zusammen (Netto/USt/Brutto).'],
    [/BR-[A-Z]{1,2}-0[6-9]\b/i, 'USt-Aufschlüsselung passt nicht zu den Positionssummen.'],
    [/BR-[A-Z]{1,2}-0[1-5]\b/i, 'USt-Kategorie in der Steueraufschlüsselung unvollständig.'],
    [/BR-DEC-\d/i, 'Beträge mit falscher Anzahl Nachkommastellen.'],
    [/BR-CL-\d/i, 'Ungültiger Code: Eine Code-Liste wird nicht eingehalten.'],
    [/CII-(SR|DT)-/i, 'CII-Syntaxfehler (Struktur/Datentyp nicht schemakonform).'],
    [/BR-\d|BR-[A-Z]/i, 'Verstoß gegen EN16931-Geschäftsregeln.'],
  ];
  for (const [re, text] of regeln) if (re.test(f)) return text;
  return 'Nicht konform (siehe KoSIT-Bericht).';
}

/**
 * Ältere Hinweise des Prüfdienstes (bis 17.11.2026) in der heutigen Fassung zeigen. Sie sagten
 * „gebucht“ und „Berichtigung angefordert“, obwohl beides zu dem Zeitpunkt nicht stimmt.
 */
const MON_ALTE_TEXTE = [
  [/ ?Als sonstige Rechnung unter Vorbehalt gebucht, Berichtigung angefordert/g, ' Buchungsweg unter Vorbehalt, Einschätzung im Monitoring offen'],
  [/PDF\/A-3 fehlt — als sonstige Rechnung unter Vorbehalt gebucht, Berichtigung angefordert\./g,
    'PDF/A-3 fehlerhaft, zählt als sonstige Rechnung. Buchungsweg unter Vorbehalt, Einschätzung im Monitoring offen.'],
  [/ — manuelle Pruefung \(Vier-Augen\) erforderlich\./g, ': Vier-Augen-Prüfung erforderlich.'],
  [/Bitte pruefen\./g, 'Bitte prüfen.'],
];
function _monAlterText(s) {
  return MON_ALTE_TEXTE.reduce((t, [re, neu]) => t.replace(re, neu), String(s || '')).trim();
}

// Datum kompakt einzeilig: ISO (YYYY-MM-DD…) -> TT.MM.JJJJ, sonst unverändert.
/**
 * Kalendertag (JJJJ-MM-TT) in Deutschland. Zeitpunkte mit Uhrzeit und Zeitzone
 * (SharePoint: UTC) werden umgerechnet, reine Tage bleiben, wie sie sind.
 */
// Ein Intl.DateTimeFormat anzulegen kostet rund 0,2 ms. Je Aufruf neu waren das bei 4.000 Dateien
// 0,8 Sekunden beim Laden und dasselbe bei jedem Filtern nach „Erstellt am“. Deshalb einmal anlegen
// und gelesene Zeitpunkte merken.
let _monTagFormat = null;
const _monTagGemerkt = new Map();
function _monTag(s) {
  const t = String(s || '').trim();
  const gemerkt = _monTagGemerkt.get(t);
  if (gemerkt !== undefined) return gemerkt;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/.test(t)) return t;
  const d = new Date(t);
  if (isNaN(d)) return t;
  if (!_monTagFormat) {
    _monTagFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  const tag = _monTagFormat.format(d);
  if (_monTagGemerkt.size > 200000) _monTagGemerkt.clear();
  _monTagGemerkt.set(t, tag);
  return tag;
}

function _monDate(s) {
  const d = _monTag(s).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('.') : d;
}

/** Zeitpunkt (UTC) als TT.MM.JJJJ hh:mm in deutscher Zeit, '' wenn leer. */
function _monZeit(s) {
  const t = String(s || '').trim();
  const d = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(t) ? new Date(t) : null;
  if (!d || isNaN(d)) return _monDate(t);
  return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit' }).format(d).replace(',', '');
}

// Heutiges Datum als ISO (lokal), für den Überfälligkeits-Vergleich.
function _monTodayIso() {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

// Klassifizierung aus Format/Endung ableiten (ZUGFeRD | XRechnung | PDF ohne E-Rechnung).
/**
 * Rechnungsart (BT-3, UNTDID 1001) mit Bezeichnung. Die Eingangs-Flows speichern nur den Code
 * („380“), der Konverter im Ausgang schon „380 - Rechnung“. Unbekannte Codes bleiben, wie sie sind.
 */
const MON_RECHNUNGSART = {
  '326': 'Teilrechnung', '380': 'Rechnung', '381': 'Gutschrift', '383': 'Belastungsanzeige', '384': 'Rechnungskorrektur',
  '386': 'Vorauszahlungsrechnung', '389': 'Gutschrift (Selbstfakturierung)', '325': 'Proformarechnung', '261': 'Gutschrift (Selbstfakturierung)',
  '262': 'Sammelgutschrift', '393': 'Factoring-Rechnung', '394': 'Leasingrechnung', '395': 'Konsignationsrechnung', '396': 'Factoring-Gutschrift',
  '751': 'Rechnungsinformation für die Buchhaltung', '875': 'Teilrechnung Bauleistung', '876': 'Teilschlussrechnung Bauleistung', '877': 'Schlussrechnung Bauleistung',
};
function _monRechnungsart(art) {
  const s = String(art == null ? '' : art).trim();
  return /^\d{3}$/.test(s) && MON_RECHNUNGSART[s] ? `${s} - ${MON_RECHNUNGSART[s]}` : s;
}

function _monKlass(r) {
  const f = (r.format || '').toLowerCase();
  if (f.includes('zugferd') || f.includes('factur')) return 'ZUGFeRD';
  if (f.includes('xrechnung') || f.includes('ubl') || f.includes('cii')) return 'XRechnung';
  if (f) return r.format;                    // sonstiges Format so anzeigen wie gespeichert
  if (r.ext === 'xml') return 'XRechnung';
  if (r.ext === 'pdf') return 'PDF ohne E-Rechnung';
  return '';
}

function _monKonPill(r) {
  const v = (r.konform || '').toLowerCase();
  if (v.startsWith('gr')) return `<span class="pill pill-ok">grün</span>`;
  if (v.startsWith('gel')) return `<span class="pill pill-warn">gelb</span>`;
  if (v.startsWith('rot')) return `<span class="pill pill-bad">rot</span>`;
  // Langes Prüfergebnis „Sonstige Rechnung (keine E-Rechnung)“ kurz, der volle Hinweis steht im Tooltip
  if (v.startsWith('sonst')) {
    const tip = _monHinweis(r) || 'Sonstige Rechnung: PDF ohne E-Rechnungsdaten, Buchungsweg unter Vorbehalt.';
    return `<span class="pill pill-status" title="${_esc(tip)}">keine E-Rechnung</span>`;
  }
  if (v.startsWith('ungepr')) {
    if (r.richtung === 'Ausgang') return `<span class="pill pill-status" title="${_esc(MON_AUSGANG_UNGEPRUEFT)}">ungeprüft</span>`;
    return _monPruefungOffen(r) ? `<span class="pill pill-bad" title="${_esc(MON_PRUEFUNG_OFFEN)}">ungeprüft</span>`
      : `<span class="pill pill-status" title="Die Prüfung ist nicht gelaufen">ungeprüft</span>`;
  }
  return r.konform ? `<span class="pill" title="${_esc(r.konform)}">${_esc(r.konform)}</span>` : '';
}

/**
 * Hinweis für die Tabellenzelle. Bei sonstigen Rechnungen sagt das Abzeichen schon
 * „keine E-Rechnung“ und die Buchung „Unter Vorbehalt“. In der Zelle bleiben nur
 * Besonderheiten, der ganze Text steht im Tooltip und in der Detailzeile.
 */
function _monHinweisZelle(r) {
  const hinweis = _monHinweis(r);
  if (!/^sonst/i.test(r.konform || '')) return hinweis;
  const teile = [];
  if (/openTRANS|BMEcat|keine E-Rechnung nach EN/i.test(hinweis)) teile.push('XML im Fremdformat (openTRANS/BMEcat)');
  if (/§\s*19 UStG|Kleinunternehmer/i.test(hinweis)) teile.push('Kleinunternehmer (§ 19 UStG)');
  return teile.join(', ');
}

function _monShowSetup(title, msg) {
  const body = document.getElementById('mon-body');
  if (body) body.style.display = 'none';
  const setup = document.getElementById('mon-setup');
  if (setup) {
    setup.style.display = 'block';   // .mon-setup ist im CSS ausgeblendet, '' reicht nicht
    setup.innerHTML = `<div class="mon-setup-card">
      <div style="font-size:34px;">🗂️</div>
      <h3>${_esc(title)}</h3>
      <p>${_esc(msg)}</p>
    </div>`;
  }
  const sub = document.getElementById('mon-subtitle');
  if (sub) sub.textContent = title;
}

/* ── Zugriff verweigert (analog Verlauf) ────────────────────────────── */

function monShowAccessDenied() {
  const sub = document.getElementById('mon-subtitle');
  if (sub) sub.textContent = 'Kein Zugriff';
  const body = document.getElementById('mon-body');
  if (body) body.style.display = 'none';
  _monShowSetup('Kein Zugriff auf das Rechnungsmonitoring',
    'Ihr Konto ist für keine Gesellschaft freigeschaltet. Bitte an die IT wenden.');
}

/* ── Filter-Events ──────────────────────────────────────────────────── */

/* ── Aktive Filter als Chips (einzeln wegklickbar) ──────────────────── */

function _monRenderChips() {
  const f = _monFilter;
  const KONF = { gr: 'grün', gel: 'gelb', rot: 'rot', sonst: 'keine E-Rechnung' };
  const FLAG = { offen: 'Offen', fehler: 'Fehler / rot', dublette: 'Dubletten',
                 manuell: 'Vier-Augen offen', rueckfrage: 'Rückfrage offen', zurueck: 'Zurückweisung offen',
                 umsatz: '800k-Einschätzung offen', altoffen: 'Vor Go-live noch offen', genehmigung: 'In Genehmigung', mahnung: 'Mahnungen', info: 'Informationen' };
  const deDate = s => s.split('-').reverse().join('.');
  const chips = [];
  if (f.werk)     chips.push(['werk', 'Werk: ' + f.werk]);
  if (f.richtung) chips.push(['richtung', f.richtung]);
  if (f.klass)    chips.push(['klass', 'Typ: ' + f.klass]);
  if (f.konform)  chips.push(['konform', 'Konform.: ' + (KONF[f.konform] || f.konform)]);
  if (f.buchung)  chips.push(['buchung', { __klein: 'Kleinbetrag', __ausland: 'Lieferant im Ausland' }[f.buchung] || 'Buchung: ' + f.buchung]);
  if (f.status)   chips.push(['status', 'Verarbeitung: ' + f.status]);
  if (f.bstatus)  chips.push(['bstatus', 'Status: ' + f.bstatus]);
  if (f.genehmigt) chips.push(['genehmigt', 'Genehmigt: ' + f.genehmigt]);
  const welches = f.datumArt === 'erstellt' ? 'Erstellt ' : '';
  if (f.from)     chips.push(['from', welches + 'ab ' + deDate(f.from)]);
  if (f.to)       chips.push(['to', welches + 'bis ' + deDate(f.to)]);
  if (f.q)        chips.push(['q', 'Suche: „' + f.q + '“']);
  if (f.flag)     chips.push(['flag', FLAG[f.flag] || f.flag]);
  const el = document.getElementById('mon-chips');
  if (!el) return;
  el.innerHTML = chips.map(([key, label]) =>
    `<span class="mon-chip">${_esc(label)}<button type="button" data-chip="${_esc(key)}" title="Filter entfernen" aria-label="Filter entfernen">✕</button></span>`).join('');
}

function _monResetFilters() {
  Object.assign(_monFilter, { werk: '', richtung: '', klass: '', konform: '', buchung: '', status: '', bstatus: '', genehmigt: '', datumArt: '', from: '', to: '', q: '', flag: '' });
  _monSyncControls();
  _monApply();
}

// Filterzustand zurück in die Steuerelemente schreiben (nach Kachel-/Chip-Klick).
function _monSyncControls() {
  const f = _monFilter;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('mon-f-werk', f.werk); set('mon-f-richtung', f.richtung); set('mon-f-klass', f.klass);
  set('mon-f-konform', f.konform); set('mon-f-buchung', f.buchung); set('mon-f-status', f.status);
  set('mon-f-bstatus', f.bstatus); set('mon-f-genehmigt', f.genehmigt);
  set('mon-f-datumart', f.datumArt); set('mon-f-from', f.from); set('mon-f-to', f.to); set('mon-f-q', f.q);
}

function _monMarkSortHeaders() {
  document.querySelectorAll('table.mon-table th[data-sort]').forEach(th => {
    const ind = th.querySelector('.sort-ind');
    if (th.getAttribute('data-sort') === _monSort.key) {
      th.classList.add('sorted'); if (ind) ind.textContent = _monSort.dir < 0 ? '▼' : '▲';
    } else {
      th.classList.remove('sorted'); if (ind) ind.textContent = '';
    }
  });
}

/* ── Filter-Events ──────────────────────────────────────────────────── */

function monInitFilterEvents() {
  const bind = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => { _monFilter[key] = el.value; _monApply(); });
  };
  bind('mon-f-werk', 'werk');
  bind('mon-f-richtung', 'richtung');
  bind('mon-f-klass', 'klass');
  bind('mon-f-konform', 'konform');
  bind('mon-f-buchung', 'buchung');
  bind('mon-f-status', 'status');
  bind('mon-f-bstatus', 'bstatus');
  bind('mon-f-genehmigt', 'genehmigt');
  bind('mon-f-datumart', 'datumArt');
  bind('mon-f-from', 'from');
  bind('mon-f-to', 'to');
  const q = document.getElementById('mon-f-q');
  if (q) q.addEventListener('input', () => { _monFilter.q = q.value; _monApply(); });
  const reset = document.getElementById('mon-reset');
  if (reset) reset.addEventListener('click', _monResetFilters);
  // Neu laden ohne Seitenwechsel, mit gewähltem Werk nur dieses. Filter und Sortierung bleiben.
  const neu = document.getElementById('mon-aktualisieren');
  if (neu) neu.addEventListener('click', () => _monAktualisieren());
  const aeltere = document.getElementById('mon-aeltere');
  if (aeltere) aeltere.addEventListener('click', () => _monAeltereLaden());
  const sammel = document.getElementById('mon-800k');
  if (sammel) sammel.addEventListener('click', () => {
    ugSammelOeffnen(() => _monRecords.filter(r => _monMatchBase(r, _monFilter, _monFilter.q.trim().toLowerCase()) && _monMatchFlag(r, 'umsatz')),
      () => _monApply(),
      suchtext => {
        _monFilter.q = suchtext;
        _monFilter.flag = 'umsatz';
        _monSyncControls();
        _monApply();
      });
  });
  const sammelDlg = document.getElementById('ug-sammel');
  if (sammelDlg) sammelDlg.addEventListener('click', _ugSammelKlick);

  // KPI-Kacheln als Schnellfilter (Klick + Tastatur), per Event-Delegation.
  const kpis = document.getElementById('mon-kpis');
  if (kpis) {
    kpis.addEventListener('click', e => {
      const tile = e.target.closest('[data-tile]');
      if (tile) _monTileClick(tile.getAttribute('data-tile'));
    });
    kpis.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tile = e.target.closest('[data-tile]');
      if (tile) { e.preventDefault(); _monTileClick(tile.getAttribute('data-tile')); }
    });
  }

  // Chips einzeln entfernen.
  const chips = document.getElementById('mon-chips');
  if (chips) chips.addEventListener('click', e => {
    const btn = e.target.closest('[data-chip]');
    if (!btn) return;
    _monFilter[btn.getAttribute('data-chip')] = '';
    _monSyncControls();
    _monApply();
  });

  // 800k-Einschaetzung: Button/Badge in der Buchungs-Spalte oeffnet den Dialog.
  const tbody = document.getElementById('mon-tbody');
  if (tbody) tbody.addEventListener('click', e => {
    // Nächste Seite der Tabelle zeichnen (die Daten sind schon geladen).
    if (e.target.closest('[data-mehr]')) {
      _monZeigen += MON.tabelleSeite;
      _monRenderTable(_monRows);
      return;
    }
    const bh = e.target.closest('[data-bh]');
    if (bh && typeof bhDialogOeffnen === 'function') {
      const r = _monRows[Number(bh.getAttribute('data-bh'))];
      // Nach dem Speichern neu zusammenfassen: Nummer und Lieferant können sich geändert haben (Dubletten)
      const nachBh = () => { _monRecords = _monGroup(_monDateien); _monMarkDupes(_monRecords); _monBuildFilterOptions(_monLibs); _monSyncControls(); _monApply(); };
      const nachUg = () => { _monMarkDupes(_monRecords); _monApply(); };
      if (r && _monGemeinsam(r)) bhGemeinsamOeffnen(r, { bh: nachBh, ug: nachUg });
      else if (r) bhDialogOeffnen(r, nachBh);
      return;
    }
    const mark = e.target.closest('[data-mark]');
    if (mark && typeof bhMarkierenOeffnen === 'function') {
      const r = _monRows[Number(mark.getAttribute('data-mark'))];
      // Danach neu zusammenfassen: Mahnung und Information zählen nicht als Dublette und nicht als offen
      if (r) bhMarkierenOeffnen(r, () => { _monRecords = _monGroup(_monDateien); _monMarkDupes(_monRecords); _monBuildFilterOptions(_monLibs); _monSyncControls(); _monApply(); });
      return;
    }
    const rd = e.target.closest('[data-rd]');
    if (rd && typeof rdDialogOeffnen === 'function') {
      const r = _monRows[Number(rd.getAttribute('data-rd'))];
      // Nummer, Lieferant und Beträge können sich geändert haben: neu zusammenfassen (Dubletten, Kacheln)
      if (r) rdDialogOeffnen(r, () => { _monRecords = _monGroup(_monDateien); _monMarkDupes(_monRecords); _monBuildFilterOptions(_monLibs); _monSyncControls(); _monApply(); });
      return;
    }
    const gp = e.target.closest('[data-geprueft], [data-geprueft2]');
    if (gp && typeof ugRechnungSetzen === 'function') {
      const zweite = gp.hasAttribute('data-geprueft2');
      const r = _monRows[Number(gp.getAttribute(zweite ? 'data-geprueft2' : 'data-geprueft'))];
      if (r) _monGeprueftUmschalten(r, gp, zweite);
      return;
    }
    const erl = e.target.closest('[data-erledigt]');
    if (erl && typeof ugRechnungSetzen === 'function') {
      const r = _monRows[Number(erl.getAttribute('data-idx'))];
      if (r) _monErledigtUmschalten(r, erl.getAttribute('data-erledigt'), erl);
      return;
    }
    const btn = e.target.closest('[data-ug]');
    if (btn && typeof ugDialogOeffnen === 'function') {
      const r = _monRows[Number(btn.getAttribute('data-ug'))];
      if (r) ugDialogOeffnen(r, () => { _monMarkDupes(_monRecords); _monApply(); });
      return;
    }
    const ber = e.target.closest('[data-bericht]');
    if (ber && typeof pbBerichtHtml === 'function') {
      const r = _monRows[Number(ber.getAttribute('data-bericht'))];
      if (r) { e.preventDefault(); _monBerichtOeffnen(r); }
      return;
    }
    const ver = e.target.closest('[data-versionen]');
    if (ver) { _monVersionenZeigen(ver); return; }
    const verDatei = e.target.closest('[data-ver-datei]');
    if (verDatei) {
      _monVersionDateiOeffnen({ listId: verDatei.getAttribute('data-ver-list'), itemId: verDatei.getAttribute('data-ver-item'),
        ext: verDatei.getAttribute('data-ver-ext') }, verDatei.getAttribute('data-ver-datei'), verDatei.hasAttribute('data-ver-neu'));
      return;
    }
    if (e.target.closest('a, button, input, select, textarea, label, summary')) return;
    if (String(window.getSelection ? window.getSelection() : '').trim()) return;
    const tr = e.target.closest('tr.mon-zeile');
    if (tr) _monZeileUmschalten(tr);
  });
  _monAnsichtEvents();

  // Spalten sortieren (Klick auf Kopfzeile toggelt Richtung). Die Kopfzeile wird je
  // nach Spaltenauswahl neu gezeichnet, deshalb per Delegation.
  const kopf = document.querySelector('table.mon-table thead');
  if (kopf) kopf.addEventListener('click', e => {
    if (e.target.closest('[data-griff]') || Date.now() - _monGriffZeit < 400) return;
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    const key = th.getAttribute('data-sort');
    if (_monSort.key === key) _monSort.dir = -_monSort.dir;
    else _monSort = { key, dir: ['datum', 'erstellt', 'brutto', 'netto'].includes(key) ? -1 : 1 };
    _monApply();
  });

  // Spalten je Werk festlegen (nur Admins)
  const spaltenKnopf = document.getElementById('mon-spalten');
  if (spaltenKnopf) {
    spaltenKnopf.style.display = typeof isCurrentUserAdmin === 'function' && isCurrentUserAdmin() ? '' : 'none';
    spaltenKnopf.addEventListener('click', () => _monSpaltenDialog(_monFilter.werk || _monAnsichtWerk));
  }
}

function _esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MON, _monSortiert, _monFelderAuswahl, _monOhneAuswahl, _monTag, _monRechnungsart, _monFetchLib, _monVorMonaten, _monWeiter, _monHinweis, _monFormatmangel, _monGeprueftMoeglich, _monSichtbareSpalten, _monFilter, _monMap, _monGroup, _monMailVorgaenge, _monMarkDupes, _monDublettenNummer, _monTitelEcht, _monNummerAusDatei, _monGleicherLieferant,
    _monPartnerSicher, _monStatusAuswahl, _monGoLive, _monGoLiveAusAdresse, _monVorGoLive, _monSchnitt, _monZeit, _monSortVal, _monMatchBase, _monMatchFlag, _monMitNeuenSpalten, _monLibErlaubt, _monIstMahnung,
    _monMarkierungAnwenden, _monKeineRechnung, _monPasstRichtung, _monMarkKnopf,
    _monLibsZumAktualisieren, _monDateienTauschen, _monBuchungText, _monPruefungOffen, _monBankKlaeren, _monVierAugen, _monPruefStand,
    _monErledigt, _monErledigtZelle, _monAlterText, _monZelle, _monGelesen, _monDatenKnopf, _monKonPill, _monBerichtDaten };
}
