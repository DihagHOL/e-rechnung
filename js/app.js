/* ── State ── */
let uploadedPdfBytes = null;
let uploadedFileName = '';
let currentPage = 1;
let totalPages = 1;
let pdfDocument = null;
let rowCounter = 0;
let zoomFactor = 1.0;
const ZOOM_STEPS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];

/* ── Prüf-/Audit-Zustand (Risikominimierung) ── */
let _extractedSnapshot = null;   // ursprünglich extrahierte Daten (für Manuell-Änderungs-Diff)
let _sourcePdfText     = '';     // Textebene des Quell-PDF (für PDF↔XML-Abgleich)
let _sourceViaOcr      = false;  // Quelle war OCR (kein echter Textlayer)
// Stammdaten des Rechnungsstellers (Schlüssel wie STAMMDATEN_FELDER in parser.js) -> Formularfeld
const _STAMM_IDS = {
  verkaeufer: 'verkaeufer', verkaeufstrasse: 'verkaeufer-strasse', verkaeufplz: 'verkaeufer-plz',
  verkaeufstadt: 'verkaeufer-stadt', verkaeufland: 'verkaeufer-land', verkaeufervat: 'verkaeufer-vat',
  verkaeufersteuernr: 'verkaeufer-steuernr', iban: 'iban', bic: 'bic', handelsregister: 'verkaeufer-handelsregister',
  registernr: 'verkaeufer-registernr', geschaeftsfuehrung: 'verkaeufer-gf',
};
const _SELLER_MASTER_IDS = Object.values(_STAMM_IDS);

/* ── Init ── */
document.addEventListener('DOMContentLoaded', () => {
  setupUploadZone();
  setupPdfNav();
  addPositionRow();
  setupFormCalculations();
  setupDateDefaults();
  setupBuyerEmailToggle();
  setupRequiredFieldToggles();
  setupAnlagen();
  setupKontaktMail();
  setupZahlungsart();
  document.getElementById('gezahlt').addEventListener('input', updateTotals);
  document.getElementById('waehrung').addEventListener('change', updateTotals);
  document.getElementById('btn-add-row').addEventListener('click', addPositionRow);
  document.getElementById('btn-export-xrechnung').addEventListener('click', () => exportInvoice('xrechnung'));
  document.getElementById('btn-export-zugferd').addEventListener('click', () => exportInvoice('zugferd'));
  document.getElementById('btn-mail').addEventListener('click', () => createInvoiceMail());
  lockSellerMaster();

  // Runtime-Config laden, dann Selector + Admin-Nav initialisieren
  onAuthReady(async () => {
    await loadRuntimeAccessConfig();
    initAdminNav();
    setupGesellschaftSelector();
    _stammdatenEinsetzen(v('gesellschaft'));
  });
});

/**
 * Gesellschaft-Dropdown dynamisch nach Zugriffskonfiguration befüllen.
 * Nur die Gesellschaften anzeigen, auf die der User Zugriff hat.
 */
function setupGesellschaftSelector() {
  const sel = document.getElementById('gesellschaft');
  if (!sel) return;
  // Alle AKTIVEN DIHAG-Werke IMMER anbieten (Quelle: Registry in parser.js).
  // Frueher fest ['WGC','SHB'] -> neue Werke (z. B. ZAI) fehlten im Dropdown und
  // ihre Ausgangsrechnungen wurden faelschlich als WGC in AR_WGC abgelegt. Nicht
  // nach Ansichts-Zugriffsconfig filtern (sonst fehlt ein Werk und Rechnungen
  // landen im falschen AR_<Werk>).
  const alle = (typeof activeWerke === 'function' && activeWerke().length)
    ? activeWerke() : ['WGC', 'SHB'];
  // Werkzuweisung aus den Einstellungen: zugewiesene Benutzer wählen nur ihre Werke,
  // Admins alle. Ohne Zuweisung gibt es kein Werk und damit keinen Export.
  const werke = typeof erlaubteWerke === 'function' ? erlaubteWerke(alle) : alle;
  if (!werke.length) {
    // Konnte die Config nicht geladen werden, ist das kein fehlendes Werk
    const ladeFehler = typeof zugriffLadeFehler === 'function' && zugriffLadeFehler();
    sel.innerHTML = `<option value="">${ladeFehler ? 'Einstellungen nicht geladen' : 'Kein Werk zugewiesen'}</option>`;
    sel.disabled = true;
    if (ladeFehler && typeof showToast === 'function') showToast(zugriffLadeHinweis(), 'error');
    return;
  }
  sel.disabled = false;
  sel.innerHTML = werke.map(g => {
    const label = (typeof GESELLSCHAFT_LABELS !== 'undefined' && GESELLSCHAFT_LABELS[g.toLowerCase()]) || g;
    return `<option value="${escHTML(g)}">${escHTML(label)}</option>`;
  }).join('');
  _gesellschaftFestlegen();
  // Anderes Werk: dessen Stammdaten einsetzen (die Felder sind gesperrt)
  if (!sel.dataset.stammdaten) {
    sel.dataset.stammdaten = '1';
    sel.addEventListener('change', () => {
      const beleg = _belegWerk();
      _stammdatenEinsetzen(sel.value);
      if (beleg && sel.value && beleg !== sel.value) {
        showToast(`Der Beleg wurde als Rechnung von ${beleg} erkannt. Rechnungssteller jetzt aus den Stammdaten von ${sel.value}, `
          + 'bitte prüfen.', 'info');
      }
    });
  }
}

/** Hat die Auswahl überhaupt Werke (sonst steht dort „Kein Werk zugewiesen“)? */
function _werkeZugewiesen() {
  const sel = document.getElementById('gesellschaft');
  return !!(sel && sel.options.length && sel.options[0].value);
}

/**
 * Steht das Werk fest, ist die Gesellschaft gesperrt und zeigt den Grund: aus dem Beleg erkannt,
 * bei der manuellen Rechnung über die Vorlage gewählt oder als einziges Werk zugewiesen. Wählen
 * muss man nur, wenn der Beleg kein Werk verrät und mehrere Werke zugewiesen sind.
 * Gehört der Beleg zu einem Werk, das nicht zugewiesen ist, bleibt die Gesellschaft leer (kein Export).
 * Admins dürfen ein aus dem Beleg erkanntes Werk ändern, falls die Erkennung danebenliegt.
 */
function _gesellschaftFestlegen() {
  const sel = document.getElementById('gesellschaft');
  if (!_werkeZugewiesen()) return;
  const werke = [...sel.options].map(o => o.value);
  if (sel.selectedIndex < 0) sel.selectedIndex = 0;
  const beleg = _belegWerk();
  let grund = '', aenderbar = false;
  if (_istManuell()) {
    // Das Werk wählt man oben bei der Vorlage (vl-werk), die Gesellschaft folgt ihm
    const vl = (document.getElementById('vl-werk') || {}).value;
    if (vl && werke.includes(vl)) sel.value = vl;
    grund = 'aus der Vorlage';
  }
  else if (beleg && werke.includes(beleg)) {
    sel.value = beleg;
    grund = 'aus dem Beleg erkannt';
    aenderbar = typeof isCurrentUserAdmin === 'function' && isCurrentUserAdmin();
  }
  else if (beleg) { sel.selectedIndex = -1; grund = `Beleg von ${beleg}, dir nicht zugewiesen`; }
  else if (werke.length === 1) grund = 'dir zugewiesen';
  sel.disabled = !!grund && !aenderbar;
  sel.title = aenderbar ? 'Werk aus dem Beleg erkannt. Als Admin änderbar, falls die Erkennung danebenliegt.'
    : grund ? 'Werk steht fest: ' + grund : 'Werk im Beleg nicht erkannt, bitte wählen';
  const hinweis = document.getElementById('gesellschaft-grund');
  if (hinweis) { hinweis.textContent = aenderbar ? grund + ', als Admin änderbar' : grund ? '🔒 ' + grund : 'bitte wählen'; }
}

/* ── Pflichtfeld-Toggles für "mind. eines von zwei" ── */
function setupBuyerEmailToggle() {
  _mutualRequiredToggle('leitwegid', 'kaeufer-email-label', 'kaeufer-email', null);
}

function setupRequiredFieldToggles() {
  // Telefon und E-Mail des Ansprechpartners sind beide Pflicht (BR-DE-6, BR-DE-7), kein Toggle
  // USt-IdNr. ↔ Steuernummer (mind. eines)
  _mutualRequiredToggle('verkaeufer-vat', 'verkaeufer-steuernr-label',
                        'verkaeufer-steuernr', 'verkaeufer-vat-label');
}

/**
 * Wenn inputA einen Wert hat → * auf labelB ausblenden (und umgekehrt).
 * inputA / labelA = erstes Feld, inputB / labelB = zweites Feld.
 * labelA kann null sein (dann nur einseitig).
 */
function _mutualRequiredToggle(inputAId, labelBId, inputBId, labelAId) {
  const inputA  = document.getElementById(inputAId);
  const inputB  = document.getElementById(inputBId);
  const labelB  = document.getElementById(labelBId);
  const labelA  = labelAId ? document.getElementById(labelAId) : null;
  if (!inputA || !inputB) return;

  function update() {
    const aFilled = inputA.value.trim() !== '';
    const bFilled = inputB.value.trim() !== '';
    const markA = labelA ? labelA.querySelector('.required') : null;
    const markB = labelB ? labelB.querySelector('.required') : null;
    if (markB) markB.style.display = aFilled ? 'none' : '';
    if (markA) markA.style.display = bFilled ? 'none' : '';
  }

  inputA.addEventListener('input', update);
  inputB.addEventListener('input', update);
  update();
}

/* ── Upload Zone ── */
function setupUploadZone() {
  const zone = document.getElementById('upload-zone');
  const input = document.getElementById('pdf-input');
  const btnChange = document.getElementById('btn-change-file');

  zone.addEventListener('click', (e) => {
    if (e.target === btnChange) return;
    input.click();
  });

  btnChange.addEventListener('click', (e) => {
    e.stopPropagation();
    input.click();
  });

  input.addEventListener('change', () => {
    if (input.files[0]) handleFileUpload(input.files[0]);
  });

  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('drag-over');
  });

  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));

  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type === 'application/pdf') {
      handleFileUpload(file);
    } else {
      showToast('Bitte eine PDF-Datei hochladen.', 'error');
    }
  });
}

async function handleFileUpload(file) {
  uploadedFileName = file.name;
  const reader = new FileReader();
  reader.onload = async (e) => {
    uploadedPdfBytes = new Uint8Array(e.target.result);
    updateUploadUI(file);
    // PDF.js transferiert den ArrayBuffer zum Worker (zero-copy) → Original würde genullt.
    // Deshalb eine Kopie übergeben, damit uploadedPdfBytes für pdf-lib intakt bleibt.
    await renderPDF(uploadedPdfBytes.slice(0));
    // Auto-fill form after PDF is loaded and pdfDocument is set
    await autoFillFromPDF();
  };
  reader.readAsArrayBuffer(file);
}

/* ── Auto-Fill ── */
async function autoFillFromPDF() {
  if (!pdfDocument) return;
  _extractedSnapshot = null;   // die vorige Rechnung gilt nicht mehr (auch nicht für die Stammdatenprüfung)
  _gesellschaftFestlegen();    // Sperre der vorigen Rechnung lösen
  showLoading(true, 'Rechnungsdaten werden erkannt...');
  try {
    // 1) Text aus der PDF-Textebene sammeln
    let items   = await collectPdfItems(pdfDocument);
    const txtLen = items.reduce((n, it) => n + it.text.trim().length, 0);
    let viaOcr  = false;

    // 2) Kaum Text vorhanden → gescanntes PDF → OCR-Texterkennung
    if (txtLen < 40) {
      if (typeof ocrCollectItems !== 'function') {
        _stammdatenEinsetzen(v('gesellschaft'));
        showLoading(false);
        showToast('Gescanntes PDF erkannt, die Texterkennung ist nicht verfügbar. Bitte die Felder von Hand ausfüllen.', 'info');
        return;
      }
      showLoading(true, 'Gescanntes PDF, Texterkennung (OCR) läuft…');
      items = await ocrCollectItems(pdfDocument, prog => {
        const pct = prog.status === 'recognizing' ? ` ${Math.round(prog.progress * 100)} %` : '';
        showLoading(true, `Texterkennung (OCR) – Seite ${prog.page}/${prog.total}${pct}`);
      });
      viaOcr = true;
    }

    // 3) Aus den Items (PDF oder OCR) Rechnungsdaten extrahieren
    const data  = extractInvoiceDataFromItems(items);

    // Prüf-/Audit-Grundlage sichern: Ausgangsstand + Quelltext für spätere Kontrollen
    _extractedSnapshot = JSON.parse(JSON.stringify(data));
    _sourcePdfText     = items.map(it => (it && it.text) ? it.text : '').join(' ');
    _sourceViaOcr      = viaOcr;

    const count = fillFormFromExtracted(data);
    _gesellschaftFestlegen();
    if (!data.gesellschaft) _stammdatenEinsetzen(v('gesellschaft'));
    await _kontaktNachschlagen(data);
    await _kundenMailVorschlagen(data);
    showLoading(false);
    if (!data.gesellschaft && v('gesellschaft')) {
      showToast(`Werk im Beleg nicht erkannt. Rechnungssteller aus den Stammdaten von ${v('gesellschaft')}, bitte prüfen.`, 'info');
    }
    if (data.gesellschaft && !v('gesellschaft') && _werkeZugewiesen()) {
      showToast(`Der Beleg ist eine Rechnung von ${data.gesellschaft}. Dieses Werk ist dir nicht zugewiesen, deshalb ist kein Export möglich.`, 'error');
    }
    if (data.proforma) {
      showToast('Proformarechnung: Das ist keine Rechnung im Sinne von § 14 UStG, dafür gibt es keine E-Rechnungspflicht. '
        + 'Sie geht wie bisher als PDF.', 'info');
    }
    if (data.summeNichtGelesen) {
      showToast('Die Endsumme der Rechnung (Nettobetrag, MwSt., Rechnungsbetrag) war nicht lesbar. '
        + 'Bitte MwSt-Satz und Gesamtbetrag mit dem Original vergleichen.', 'error');
    }
    const umfang = _umfang(data.gesellschaft, data.kaeuferland);
    if (umfang === 'ausland') {
      showToast(`Kunde im Ausland (${data.kaeuferland}): Für ${data.gesellschaft} gibt es dafür keine E-Rechnungspflicht, `
        + 'die Rechnung geht wie bisher als PDF.', 'info');
    } else if (umfang === 'unterschrift') {
      showToast(`Kunde im Drittland (${data.kaeuferland}): Bitte das unterschriebene Original unter „Anlagen“ beifügen, `
        + 'sonst fehlt die Unterschrift zu den Präferenzangaben.', 'info');
    }
    if (count > 0) {
      showAutofillBanner(count);
      showToast(
        `${count} Felder automatisch erkannt${viaOcr ? ' (per OCR)' : ''}. Bitte prüfen und ergänzen.`,
        'success'
      );
    } else {
      showToast('Keine Daten automatisch erkannt, bitte von Hand ausfüllen.', 'info');
    }
  } catch (err) {
    showLoading(false);
    console.error('Parser error:', err);
    showToast('Automatische Erkennung fehlgeschlagen: ' + err.message, 'error');
  }
}

/**
 * Ansprechpartner zum Zeichen auf dem Beleg (MEG „Unsere Zeichen“): Name und Mail aus dem
 * Firmenverzeichnis, gesucht unter der Maildomäne des Werks (js/kontakt.js). Ohne eindeutigen
 * Treffer bleiben Zeichen und Zentrale stehen, ein Hinweis bittet ums Prüfen.
 */
async function _kontaktNachschlagen(data) {
  const zeichen = data && data.kontaktZeichen;
  const reg = zeichen && data.gesellschaft && typeof _COMPANY_REGISTRY !== 'undefined' ? _COMPANY_REGISTRY[data.gesellschaft] : null;
  const domain = reg ? String(reg.verkaeuferemail || '').split('@')[1] || '' : '';
  const feldName = document.getElementById('verkaeufer-kontakt');
  const feldMail = document.getElementById('verkaeufer-email');
  if (!domain || !feldName || !feldMail || typeof kontaktAusVerzeichnis !== 'function') return;
  const beleg = _extractedSnapshot;
  const vorher = [feldName.value, feldMail.value];
  let k;
  try {
    k = await kontaktAusVerzeichnis(zeichen, domain);
  } catch (e) {
    console.warn('Ansprechpartner nicht nachgeschlagen:', e);
    showToast(`Ansprechpartner „${zeichen}“ ließ sich nicht im Verzeichnis nachschlagen (${e.message}). Name und E-Mail bitte prüfen.`, 'info');
    return;
  }
  // Inzwischen anderer Beleg geladen oder von Hand geändert: nichts überschreiben
  if (beleg !== _extractedSnapshot || feldName.value !== vorher[0] || feldMail.value !== vorher[1]) return;
  if (!k.name) {
    showToast(k.treffer
      ? `Zu „${zeichen}“ gibt es ${k.treffer} Konten im Verzeichnis. Ansprechpartner und E-Mail bitte selbst eintragen.`
      : `„${zeichen}“ ist im Verzeichnis nicht zu finden. Ansprechpartner und E-Mail bitte prüfen.`, 'info');
    return;
  }
  for (const [el, wert] of [[feldName, k.name], [feldMail, k.mail]]) {
    el.value = wert;
    el.classList.add('autofilled');
  }
  if (beleg) { beleg.verkaeufkontakt = k.name; beleg.verkaeuferemail = k.mail; }
}

function fillFormFromExtracted(data) {
  let count = 0;
  // Werte einer vorher geladenen Rechnung dürfen nicht stehen bleiben (z. B. Bezug einer Storno)
  _anlagen = [];
  _anlagenZeigen();
  ['bestellnummer', 'lieferscheinnummer', 'kundennummer', 'lieferantennummer', 'vorrechnungsnummer',
    'vorrechnungsdatum', 'steuerbetrag-original', 'kaeufer-email', 'kaeufer-email-cc', 'gezahlt', 'kaeufer-zusatz'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.value = ''; el.classList.remove('autofilled'); }
  });
  const rechnungsart = document.getElementById('rechnungsart');
  if (rechnungsart) rechnungsart.value = data.rechnungsart || '380';
  const waehrung = document.getElementById('waehrung');
  if (waehrung) {
    const w = /^[A-Z]{3}$/.test(data.waehrung || '') ? data.waehrung : 'EUR';
    if (![...waehrung.options].some(o => o.value === w)) waehrung.add(new Option(w, w));
    waehrung.value = w;
  }
  const map = {
    'verkaeufer':          data.verkaeufer,
    'verkaeufer-strasse':  data.verkaeufstrasse,
    'verkaeufer-plz':      data.verkaeufplz,
    'verkaeufer-stadt':    data.verkaeufstadt,
    'verkaeufer-land':     data.verkaeufland,
    'verkaeufer-vat':      data.verkaeufervat,
    'verkaeufer-steuernr': data.verkaeufersteuernr,
    'verkaeufer-kontakt':  data.verkaeufkontakt,
    'verkaeufer-tel':      data.verkaeuftel,
    'verkaeufer-email':    data.verkaeuferemail,
    'iban':                data.iban,
    'bic':                 data.bic,
    'verkaeufer-handelsregister': data.handelsregister,
    'verkaeufer-registernr':      data.registernr,
    'verkaeufer-gf':              data.geschaeftsfuehrung,
    'kaeufer':             data.kaeufer,
    'kaeufer-strasse':     data.kaeuferstrasse,
    'kaeufer-zusatz':      data.kaeuferzusatz,
    'kaeufer-plz':         data.kaeuferplz,
    'kaeufer-stadt':       data.kaeuferstadt,
    'kaeufer-land':        data.kaeuferland,
    'leitwegid':           data.leitwegid,
    'kaeufer-email':       data.kaeufermail,
    'kaeufer-vat':         data.kaeufervat,
    'liefer-name':         data.lieferName,
    'liefer-strasse':      data.lieferStrasse,
    'liefer-plz':          data.lieferPlz,
    'liefer-stadt':        data.lieferStadt,
    'liefer-land':         data.lieferLand,
    'gesellschaft':        data.gesellschaft,   // erkanntes Werk vorwählen → Ablage in AR_<Werk>
    'steuerkategorie':     data.steuerkategorie,
    'befreiungsgrund':     data.befreiungsgrund,
    'rechnungsart':        data.rechnungsart,
    'rechnungsnummer':     data.rechnungsnummer,
    'rechnungsdatum':      data.rechnungsdatum,
    'lieferdatum':         data.lieferdatum,
    'faelligkeitsdatum':   data.faelligkeitsdatum,
    'zahlungsreferenz':    data.zahlungsreferenz || data.rechnungsnummer,
    'zahlungsart':         ['58', '59', '97'].includes(data.zahlungsart) ? data.zahlungsart : '',
    'mandatsreferenz':     data.mandatsreferenz,
    'glaeubiger-id':       data.glaeubigerId,
    'kunde-iban':          data.kundeIban,
    'notiz':               data.notiz,
    'bestellnummer':       data.bestellnummer,
    'lieferscheinnummer':  data.lieferscheinnummer,
    'kundennummer':        data.kundennummer,
    'lieferantennummer':   data.lieferantennummer,
    'vorrechnungsnummer':  data.vorrechnungsnummer,
    'vorrechnungsdatum':   data.vorrechnungsdatum,
    'steuerbetrag-original': data.steuerbetrag != null ? String(data.steuerbetrag) : '',
    'gezahlt':             data.gezahlt ? String(data.gezahlt) : '',
  };

  // Felder der vorigen Rechnung leeren, die der neue Beleg nicht liefert (Lieferanschrift,
  // Leitweg-ID, Lieferdatum, Befreiungsgrund, Hinweis …). Auswahlfelder gehen auf ihre
  // Vorgabe zurück; das Werk bleibt stehen, wenn es nicht erkannt wurde.
  for (const id of Object.keys(map)) {
    if (id === 'gesellschaft') continue;
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.tagName === 'SELECT') {
      const vorgabe = [...el.options].find(o => o.defaultSelected) || el.options[0];
      if (vorgabe) el.value = vorgabe.value;
    } else {
      el.value = '';
    }
    el.classList.remove('autofilled');
  }

  for (const [id, val] of Object.entries(map)) {
    if (val) {
      const el = document.getElementById(id);
      if (el) {
        el.value = val;
        el.classList.add('autofilled');
        el.addEventListener('input', () => el.classList.remove('autofilled'), { once: true });
        count++;
      }
    }
  }

  document.getElementById('positions-body').innerHTML = '';
  rowCounter = 0;
  if (data.positionen && data.positionen.length > 0) {
    data.positionen.forEach(p => addPositionRow(p));
    count += data.positionen.length;
  } else {
    addPositionRow();
  }
  renumberRows();

  zahlungsartAnzeigen();
  updateTotals();
  lockSellerMaster();   // #1: Verkäufer-Stammdaten gegen versehentliche/böswillige Änderung sperren
  return count;
}

/** Währungszeichen hinter Beträgen: € oder der Code (GBP, CZK …) */
function _wz() {
  const w = v('waehrung') || 'EUR';
  return w === 'EUR' ? ' €' : ' ' + w;
}

const _EU_LAENDER = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'GR', 'EL', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);

/**
 * Bei Werken mit _nurInland (EIS, EWA) nach dem Land des Kunden:
 *   'inland'        Deutschland, ohne Rückfrage
 *   'ausland'       EU-Ausland, bei Werken ohne Unterschriftsregel auch Drittland: Hinweis und Nachfrage
 *   'unterschrift'  Drittland bei Werken mit _drittlandUnterschrift (EIS): unterschriebenes Original als Anlage
 * Für alle anderen Werke immer 'inland' (keine Hinweise, keine Nachfrage).
 */
function _umfang(werk, land) {
  if (typeof werkNurInland !== 'function' || !werkNurInland(werk)) return 'inland';
  const l = String(land || 'DE').toUpperCase();
  if (l === 'DE') return 'inland';
  if (_EU_LAENDER.has(l)) return 'ausland';
  return typeof werkDrittlandUnterschrift === 'function' && werkDrittlandUnterschrift(werk) ? 'unterschrift' : 'ausland';
}

/**
 * EIS: Trägt jemand den Ansprechpartner selbst ein (Beleg ohne „Ihr Kontakt"),
 * folgt die Mail dem Schema vorname.nachname@dihag-gienanth.com. Eine von Hand
 * geänderte Mail bleibt stehen.
 */
/** Lastschrift-Felder nur bei Zahlungsart SEPA-Lastschrift zeigen. */
function zahlungsartAnzeigen() {
  const felder = document.getElementById('lastschrift-felder');
  if (felder) felder.hidden = v('zahlungsart') !== '59';
}

function setupZahlungsart() {
  const sel = document.getElementById('zahlungsart');
  if (sel) sel.addEventListener('change', zahlungsartAnzeigen);
  zahlungsartAnzeigen();
}

function setupKontaktMail() {
  const kontakt = document.getElementById('verkaeufer-kontakt');
  const mail = document.getElementById('verkaeufer-email');
  if (!kontakt || !mail) return;
  let abgeleitet = '';
  kontakt.addEventListener('input', () => {
    if (v('gesellschaft') !== 'EIS' || typeof _eisKontaktMail !== 'function') return;
    if (mail.value.trim() && mail.value.trim() !== abgeleitet) return;
    abgeleitet = _eisKontaktMail(kontakt.value);
    mail.value = abgeleitet;
  });
}

/* ── Anlagen (BG-24) ── */
let _anlagen = [];   // [{ name, mime, bytes, base64, beschreibung }]

function setupAnlagen() {
  const feld = document.getElementById('anlage-datei');
  if (!feld) return;
  feld.addEventListener('change', async () => {
    const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
    for (const f of [...feld.files]) {
      const mime = MIME[(f.name.split('.').pop() || '').toLowerCase()];
      if (!mime) { showToast(`${f.name}: nur PDF, PNG oder JPG sind als Anlage erlaubt.`, 'error'); continue; }
      if (f.size > 10 * 1024 * 1024) { showToast(`${f.name} ist größer als 10 MB und zu groß für eine E-Rechnung.`, 'error'); continue; }
      const bytes = new Uint8Array(await f.arrayBuffer());
      try { await _anlagePruefen({ mime, bytes }); } catch (e) {
        console.warn('Anlage nicht lesbar:', f.name, e);
        showToast(`${f.name} lässt sich nicht öffnen (kennwortgeschützt oder beschädigt). Bitte ohne Kennwort speichern und neu wählen.`, 'error');
        continue;
      }
      const drittland = _umfang(v('gesellschaft'), v('kaeufer-land')) === 'unterschrift';
      _anlagen.push({ name: f.name, mime, bytes, base64: _base64(bytes),
        beschreibung: drittland ? 'Unterschriebene Rechnung (Präferenzangaben)' : 'Anlage zur Rechnung' });
    }
    feld.value = '';
    _anlagenZeigen();
  });
}

function _anlagenZeigen() {
  const liste = document.getElementById('anlagen-liste');
  if (!liste) return;
  liste.innerHTML = _anlagen.map((a, i) => `<li>
      <span class="anl-name" title="${escHTML(a.name)}">📎 ${escHTML(a.name)} (${Math.max(1, Math.round(a.bytes.length / 1024))} KB)</span>
      <input type="text" value="${escHTML(a.beschreibung)}" data-anl="${i}" aria-label="Beschreibung der Anlage">
      <button type="button" data-anl-weg="${i}" title="Anlage entfernen">✕</button>
    </li>`).join('');
  liste.querySelectorAll('[data-anl]').forEach(el => el.addEventListener('input', () => {
    _anlagen[+el.dataset.anl].beschreibung = el.value;
  }));
  liste.querySelectorAll('[data-anl-weg]').forEach(el => el.addEventListener('click', () => {
    _anlagen.splice(+el.dataset.anlWeg, 1);
    _anlagenZeigen();
  }));
}

/* Anlagen als Seiten im ZUGFeRD-PDF (Denis, 17.12.2026)
   Eine eingebettete Datei zeigt nur Acrobat in der Leiste mit der Büroklammer, Browser und
   Mailvorschau meist gar nicht. Deshalb steht jede Anlage auch als Seite hinter der Rechnung.
   PDF-Seiten kommen unverändert hinein. Als Bild kommen sie, wenn die Anlage sonst die
   PDF/A-Prüfung nicht besteht oder wenn sie groß ist und als Bild kleiner wird (Mailgröße). */
const ANLAGE_DPI = 150;
const ANLAGE_GROSS = 1024 * 1024;
const _anlageBilder = new WeakMap();   // bytes der Anlage -> Promise der gezeichneten Seiten

function _anlagePdfLaden(bytes) {
  // pdf.js übernimmt den Puffer, deshalb eine Kopie. Die Decoder für gescannte PDFs (JBIG2,
  // Fax, JPEG 2000) liegen als eigene Dateien bei, ohne sie bliebe der Scan leer.
  return pdfjsLib.getDocument({ data: bytes.slice(),
    wasmUrl: new URL(`js/vendor/pdfjs-wasm-${pdfjsLib.version}/`, document.baseURI).href });
}

function _anlageBitmap(a) {
  return createImageBitmap(new Blob([a.bytes], { type: a.mime }), { imageOrientation: 'from-image' });   // Handyfotos aufrecht
}

/** Wirft, wenn sich die Datei nicht öffnen lässt. */
async function _anlagePruefen(a) {
  if (a.mime !== 'application/pdf') { (await _anlageBitmap(a)).close(); return; }
  const auftrag = _anlagePdfLaden(a.bytes);
  try { await auftrag.promise; } finally { auftrag.destroy(); }
}

/** Leere weiße Zeichenfläche (JPEG kennt keine Durchsicht). */
function _anlageFlaeche(breite, hoehe) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(breite));
  canvas.height = Math.max(1, Math.round(hoehe));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

async function _anlageJpeg(canvas) {
  const blob = await new Promise(fertig => canvas.toBlob(fertig, 'image/jpeg', 0.85));
  if (!blob) throw new Error('Seite ließ sich nicht zeichnen');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Foto oder Bild: auf eine A4-Seite eingepasst, Querformat bei breiten Bildern. */
async function _bildAlsSeiten(a) {
  const bild = await _anlageBitmap(a);
  const faktor = Math.min(1, 2000 / Math.max(bild.width, bild.height));
  const { canvas, ctx } = _anlageFlaeche(bild.width * faktor, bild.height * faktor);
  ctx.drawImage(bild, 0, 0, canvas.width, canvas.height);
  const quer = bild.width > bild.height;
  const [breite, hoehe] = quer ? [841.89, 595.28] : [595.28, 841.89];
  const rand = 36;
  // Kleine Bilder nicht aufblasen: höchstens 96 Bildpunkte je Zoll
  const s = Math.min((breite - 2 * rand) / bild.width, (hoehe - 2 * rand) / bild.height, 0.75);
  const w = bild.width * s, h = bild.height * s;
  bild.close();
  return [{ bytes: await _anlageJpeg(canvas), breite, hoehe, x: (breite - w) / 2, y: hoehe - rand - h, w, h }];
}

async function _pdfAlsSeiten(a) {
  const auftrag = _anlagePdfLaden(a.bytes);
  try {
    const doc = await auftrag.promise;
    const seiten = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const seite = await doc.getPage(i);
      const { width, height } = seite.getViewport({ scale: 1 });
      const viewport = seite.getViewport({ scale: Math.min(ANLAGE_DPI / 72, 4000 / Math.max(width, height)) });
      const { canvas, ctx } = _anlageFlaeche(viewport.width, viewport.height);
      // intent print: zeichnet auch, wenn das Fenster gerade im Hintergrund liegt
      await seite.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
      seiten.push({ bytes: await _anlageJpeg(canvas), breite: width, hoehe: height, x: 0, y: 0, w: width, h: height });
    }
    return seiten;
  } finally { auftrag.destroy(); }
}

/** Seiten der Anlagen für embedXMLIntoPDF (js/zugferd.js), in der Reihenfolge der Liste. */
async function _anlagenSeiten(anlagen, nurBilder) {
  const liste = [];
  for (const a of anlagen) {
    const istPdf = a.mime === 'application/pdf';
    if (istPdf && !nurBilder && a.bytes.length <= ANLAGE_GROSS) { liste.push({ pdf: a.bytes }); continue; }
    if (!_anlageBilder.has(a.bytes)) _anlageBilder.set(a.bytes, istPdf ? _pdfAlsSeiten(a) : _bildAlsSeiten(a));
    let bilder;
    try { bilder = await _anlageBilder.get(a.bytes); } catch (e) {
      _anlageBilder.delete(a.bytes);
      throw new Error(`Anlage ${a.name} lässt sich nicht anzeigen (${(e && e.message) || e})`);
    }
    const groesse = bilder.reduce((summe, b) => summe + b.bytes.length, 0);
    liste.push(istPdf && !nurBilder && groesse >= a.bytes.length ? { pdf: a.bytes } : { bilder });
  }
  return liste;
}

function _base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* ── Rechnungsadresse je Kunde (BT-49): vorschlagen und merken, js/kundenmail.js ── */
let _kundenMails = null;

async function _kundenMailsLaden() {
  if (_kundenMails) return _kundenMails;
  try { _kundenMails = (typeof spLoadKundenMails === 'function' && await spLoadKundenMails()) || null; }
  catch (e) { console.warn('Kunden-Rechnungsadressen nicht lesbar:', e.message || e); }
  if (!_kundenMails || !Array.isArray(_kundenMails.eintraege)) _kundenMails = { version: 1, eintraege: [] };
  return _kundenMails;
}

async function _kundenMailVorschlagen(data) {
  const el = document.getElementById('kaeufer-email');
  const hinweis = document.getElementById('kaeufer-email-hinweis');
  if (typeof kundenMailFinden !== 'function') return;
  // Auch wenn die Adresse aus dem PDF kommt: Export und Mail gleichen sie mit dem Register ab
  const k = await _kundenMailsLaden();
  if (!el || v('leitwegid')) return;
  const e = kundenMailFinden(k.eintraege, {
    gesellschaft: v('gesellschaft') || data.gesellschaft, kundennummer: data.kundennummer,
    kaeufervat: data.kaeufervat, kaeufer: data.kaeufer,
  });
  // Kopie (Cc) des Kunden: nur zur gemerkten Adresse, nie zu einer anderen aus dem PDF
  const feldCc = document.getElementById('kaeufer-email-cc');
  const gleicheAdresse = e && kundenMailListe(el.value).join(';').toLowerCase() === kundenMailListe(e.mail).join(';').toLowerCase();
  if (feldCc && e && e.cc && !feldCc.value.trim() && (!el.value.trim() || gleicheAdresse)) feldCc.value = e.cc;
  if (el.value.trim()) return;
  if (!e) {
    if (hinweis) hinweis.textContent = 'Für diesen Kunden ist noch keine Rechnungsadresse gemerkt. Bitte das Rechnungspostfach des Kunden eintragen, die App merkt es sich beim Export.';
    return;
  }
  el.value = e.mail;
  el.classList.add('autofilled');
  el.addEventListener('input', () => el.classList.remove('autofilled'), { once: true });
  if (hinweis) hinweis.textContent = `Gemerkte Rechnungsadresse für ${e.name || e.kundennummer || 'diesen Kunden'}. Bitte prüfen.`;
}

async function _kundenMailMerken(data) {
  try {
    if (typeof kundenMailUebernehmen !== 'function' || typeof spSaveKundenMails !== 'function') return;
    const k = await _kundenMailsLaden();
    const user = (typeof getAuthUser === 'function' && getAuthUser()) || {};
    const neu = kundenMailUebernehmen(k.eintraege, data, user.username || '');
    if (!neu) return;
    k.eintraege = neu;
    await spSaveKundenMails(k);
  } catch (e) {
    console.warn('Rechnungsadresse nicht gemerkt:', e.message || e);
  }
}

/* ── #1: Stammdaten des Rechnungsstellers sperren ──
 * Denis, 11.11.2026: komplett gesperrt, ohne Entsperren. Die Felder füllt nur der Konverter aus der
 * Registry (bei einem erkannten Beleg des Werks IBAN und BIC laut Beleg). Das verhindert etwa eine falsche
 * IBAN. Export und Mail prüfen die Werte zusätzlich gegen die Registry (_stammdatenGeprueft). */
function lockSellerMaster() {
  _SELLER_MASTER_IDS.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.readOnly = true;
    el.classList.add('locked');
    el.title = 'Stammdaten des Werks, gesperrt. Ändern lassen sie sich nur über die IT.';
  });
}

/** Werk, von dem der hochgeladene Beleg stammt (Konverter), sonst ''. */
function _belegWerk() {
  return (!_istManuell() && _extractedSnapshot && _extractedSnapshot.gesellschaft) || '';
}

function _istManuell() {
  return typeof vlIstManuell === 'function' && vlIstManuell();
}

/** Rechnungssteller aus den Stammdaten des Werks einsetzen (vom Beleg, wenn er von diesem Werk ist). */
function _stammdatenEinsetzen(werk) {
  const s = typeof stammdatenFuerWerk === 'function'
    ? stammdatenFuerWerk(werk, _istManuell() ? null : _extractedSnapshot, _istManuell()) : null;
  if (!s) return;
  for (const [k, id] of Object.entries(_STAMM_IDS)) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.value = s[k] || '';
    el.classList.remove('autofilled', 'field-error', 'error');
    el.dispatchEvent(new Event('input'));
  }
  lockSellerMaster();
}

/** Stammdaten gegen die Registry des gewählten Werks: Weicht etwas ab, gibt es keinen Export und keine Mail. */
function _stammdatenGeprueft(data) {
  if (typeof stammdatenAbweichungen !== 'function') return true;
  const ab = stammdatenAbweichungen(data.gesellschaft, data, _istManuell() ? null : _extractedSnapshot, _istManuell());
  if (!ab.length) return true;
  showToast(`Die Stammdaten des Rechnungsstellers passen nicht zu ${data.gesellschaft} (${ab.join(', ')}). `
    + 'Sie lassen sich hier nicht ändern. Bitte das Werk neu wählen oder die Seite neu laden.', 'error');
  return false;
}

function showAutofillBanner(count) {
  const banner = document.getElementById('autofill-banner');
  if (!banner) return;
  document.getElementById('autofill-count').textContent = count;
  banner.style.display = 'flex';
}

function updateUploadUI(file) {
  const zone = document.getElementById('upload-zone');
  zone.classList.add('has-file');
  document.getElementById('file-name-display').textContent = file.name;
  document.getElementById('file-size-display').textContent = formatFileSize(file.size);
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/* ── PDF Viewer ── */
async function renderPDF(pdfBytes) {
  try {
    const loadingTask = pdfjsLib.getDocument({ data: pdfBytes });
    pdfDocument = await loadingTask.promise;
    totalPages = pdfDocument.numPages;
    currentPage = 1;
    zoomFactor = 1.0;   // Zoom bei neuer PDF zurücksetzen
    document.getElementById('pdf-canvas').dataset.seite = '';   // neue Datei: Ansicht oben beginnen
    updatePageNav();
    await renderPage(currentPage);
  } catch (err) {
    showToast('PDF konnte nicht geladen werden: ' + err.message, 'error');
  }
}

/**
 * Seite zeichnen. Mit `anker` (Bildschirmpunkt, beim Zoomen) bleibt die Stelle unter dem
 * Punkt stehen, sonst die Mitte des sichtbaren Ausschnitts. Neue Seite: Ansicht nach oben.
 */
async function renderPage(pageNum, anker) {
  if (!pdfDocument) return;
  const page = await pdfDocument.getPage(pageNum);
  const wrapper = document.getElementById('pdf-canvas-wrapper');
  const canvas = document.getElementById('pdf-canvas');
  const ctx = canvas.getContext('2d');

  const neueSeite = canvas.dataset.seite !== String(pageNum);
  const vorher = canvas.getBoundingClientRect();
  const rahmen = wrapper.getBoundingClientRect();
  const px = anker ? anker.x : rahmen.left + wrapper.clientWidth / 2;
  const py = anker ? anker.y : rahmen.top + wrapper.clientHeight / 2;
  const relX = vorher.width ? (px - vorher.left) / vorher.width : 0.5;
  const relY = vorher.height ? (py - vorher.top) / vorher.height : 0;

  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const viewportRaw = page.getViewport({ scale: 1 });
  const maxWidth = wrapper.clientWidth - 32;

  // Fit-to-width × Zoom-Faktor × DPR
  const cssScale = (maxWidth / viewportRaw.width) * zoomFactor;
  const viewport = page.getViewport({ scale: cssScale * dpr });

  canvas.width  = viewport.width;
  canvas.height = viewport.height;
  canvas.style.width   = (viewport.width  / dpr) + 'px';
  canvas.style.height  = (viewport.height / dpr) + 'px';
  canvas.style.display = 'block';
  canvas.dataset.seite = String(pageNum);
  document.getElementById('pdf-placeholder').style.display = 'none';

  if (neueSeite || !vorher.width) {
    wrapper.scrollTop = 0;
  } else {
    const nachher = canvas.getBoundingClientRect();
    wrapper.scrollLeft += nachher.left + relX * nachher.width - px;
    wrapper.scrollTop += nachher.top + relY * nachher.height - py;
  }
  wrapper.classList.toggle('verschiebbar',
    wrapper.scrollWidth > wrapper.clientWidth + 1 || wrapper.scrollHeight > wrapper.clientHeight + 1);

  await page.render({ canvasContext: ctx, viewport }).promise;
  _updateZoomUI();
}

/* ── Zoom ── */
function _updateZoomUI() {
  const pct = Math.round(zoomFactor * 100);
  const el = document.getElementById('zoom-level');
  if (el) el.textContent = pct + '%';
  const btnOut = document.getElementById('btn-zoom-out');
  const btnIn  = document.getElementById('btn-zoom-in');
  const btnFit = document.getElementById('btn-zoom-fit');
  if (btnOut) btnOut.disabled = !pdfDocument || zoomFactor <= ZOOM_STEPS[0];
  if (btnIn)  btnIn.disabled  = !pdfDocument || zoomFactor >= ZOOM_STEPS[ZOOM_STEPS.length - 1];
  if (btnFit) btnFit.disabled = !pdfDocument;
}

function zoomIn(anker) {
  if (!pdfDocument) return;
  const next = ZOOM_STEPS.find(z => z > zoomFactor + 0.01);
  if (next) { zoomFactor = next; renderPage(currentPage, anker); }
}

function zoomOut(anker) {
  if (!pdfDocument) return;
  const prev = [...ZOOM_STEPS].reverse().find(z => z < zoomFactor - 0.01);
  if (prev !== undefined) { zoomFactor = prev; renderPage(currentPage, anker); }
}

function zoomReset() {
  if (!pdfDocument) return;
  zoomFactor = 1.0;
  renderPage(currentPage);
}

function setupPdfNav() {
  document.getElementById('btn-prev-page').addEventListener('click', async () => {
    if (currentPage > 1) { currentPage--; updatePageNav(); await renderPage(currentPage); }
  });
  document.getElementById('btn-next-page').addEventListener('click', async () => {
    if (currentPage < totalPages) { currentPage++; updatePageNav(); await renderPage(currentPage); }
  });

  // Zoom-Buttons
  document.getElementById('btn-zoom-in') .addEventListener('click', () => zoomIn());
  document.getElementById('btn-zoom-out').addEventListener('click', () => zoomOut());
  document.getElementById('btn-zoom-fit').addEventListener('click', zoomReset);

  // Ctrl+Scroll zum Zoomen im PDF-Panel, um die Stelle unter der Maus
  const rahmen = document.getElementById('pdf-canvas-wrapper');
  rahmen.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const anker = { x: e.clientX, y: e.clientY };
    e.deltaY < 0 ? zoomIn(anker) : zoomOut(anker);
  }, { passive: false });

  // Vergrößerte Seite mit gedrückter Maustaste verschieben
  let zug = null;
  rahmen.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !rahmen.classList.contains('verschiebbar') || e.target.id !== 'pdf-canvas') return;
    zug = { x: e.clientX, y: e.clientY, links: rahmen.scrollLeft, oben: rahmen.scrollTop };
    try { rahmen.setPointerCapture(e.pointerId); } catch (_) { /* ohne Capture weiter */ }
    rahmen.classList.add('zieht');
    e.preventDefault();
  });
  rahmen.addEventListener('pointermove', e => {
    if (!zug) return;
    rahmen.scrollLeft = zug.links - (e.clientX - zug.x);
    rahmen.scrollTop = zug.oben - (e.clientY - zug.y);
  });
  const zugEnde = () => { zug = null; rahmen.classList.remove('zieht'); };
  rahmen.addEventListener('pointerup', zugEnde);
  rahmen.addEventListener('pointercancel', zugEnde);

  // Tastenkürzel: Strg+Plus / Strg+Minus / Strg+0
  document.addEventListener('keydown', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.key === '+' || e.key === '=' || e.key === 'Add') { e.preventDefault(); zoomIn(); }
    else if (e.key === '-' || e.key === '_' || e.key === 'Subtract') { e.preventDefault(); zoomOut(); }
    else if (e.key === '0') { e.preventDefault(); zoomReset(); }
  });
}

function updatePageNav() {
  document.getElementById('page-info').textContent = `Seite ${currentPage} / ${totalPages}`;
  document.getElementById('btn-prev-page').disabled = currentPage <= 1;
  document.getElementById('btn-next-page').disabled = currentPage >= totalPages;
}

/* ── Positions (Line Items) ── */
function addPositionRow(data = {}) {
  rowCounter++;
  const tbody = document.getElementById('positions-body');
  const tr = document.createElement('tr');
  tr.dataset.row = rowCounter;

  tr.className = 'pos-row';
  tr.innerHTML = `
    <td style="width:68px;"><input type="text" class="pos-nr" placeholder="${tbody.querySelectorAll('tr.pos-row').length + 1}" value="${escHTML(data.posnr || '')}" title="Positionsnummer (z. B. 1, 1.1, 1.2.1)"></td>
    <td style="min-width:200px;"><input type="text" class="pos-beschreibung" placeholder="Leistungsbeschreibung" value="${escHTML(data.beschreibung || '')}">
      <button type="button" class="pos-details-toggle" title="Positionsbeschreibung, Hinweis (z. B. Bestellung, Lieferschein) und Bestellposition"></button></td>
    <td style="width:80px;"><input type="number" class="pos-menge" placeholder="1" min="0" step="0.001" value="${escHTML(data.menge || 1)}"></td>
    <td style="width:90px;">
      <select class="pos-einheit">
        ${['Stk','h','Tag','Monat','m','m²','m³','kg','l','km','kWh','MWh','Pausch.'].map(u =>
          `<option value="${u}" ${u === (data.einheit || 'Stk') ? 'selected' : ''}>${u}</option>`
        ).join('')}
      </select>
    </td>
    <td style="width:110px;"><input type="number" class="pos-einzelpreis" placeholder="0,00" min="0" step="any" value="${escHTML(data.einzelpreis || '')}"></td>
    <td style="width:80px;"><input type="number" class="pos-rabatt" placeholder="0" step="0.01" value="${escHTML(data.rabatt || '')}" title="Positiv = Rabatt, negativ = Zuschlag"></td>
    <td style="width:90px;">
      <select class="pos-mwst">
        <option value="19" ${(data.mwst == 19 || !data.mwst) ? 'selected' : ''}>19 %</option>
        <option value="7" ${data.mwst == 7 ? 'selected' : ''}>7 %</option>
        <option value="0" ${data.mwst == 0 ? 'selected' : ''}>0 %</option>
      </select>
    </td>
    <td class="td-readonly" style="width:110px;" data-total>–</td>
    <td class="td-actions"><button class="btn-remove-row" title="Zeile entfernen">✕</button></td>`;

  tbody.appendChild(tr);

  // Detailbereich der Position (BT-154 Beschreibung, BT-127 Hinweis, BT-132 Bestellposition)
  const det = document.createElement('tr');
  det.className = 'pos-details-row';
  det.hidden = true;
  det.innerHTML = `<td></td><td colspan="8"><div class="pos-details-grid">
      <label>Positionsbeschreibung (BT-154)<textarea class="pos-details" rows="3" placeholder="z. B. Zeichnung, Guss-Nr., Arbeitsgang">${escHTML(data.details || '')}</textarea></label>
      <label>Positionshinweis (BT-127)<textarea class="pos-notiz" rows="3" placeholder="z. B. Bestellung vom …, Komm., Lieferschein">${escHTML(data.positionsnotiz || '')}</textarea></label>
      <div class="pos-details-spalte">
        <label>Bestellposition (BT-132)<input type="text" class="pos-bestellpos" value="${escHTML(data.bestellposition || '')}" placeholder="z. B. 20"></label>
        <label>Leistung am / von (BT-134)<input type="date" class="pos-von" value="${escHTML(data.leistungVon || '')}"></label>
        <label>Leistung bis (BT-135)<input type="date" class="pos-bis" value="${escHTML(data.leistungBis || '')}"></label>
      </div>
    </div></td>`;
  tbody.appendChild(det);
  const knopf = tr.querySelector('.pos-details-toggle');
  const knopfText = () => {
    const voll = ['.pos-details', '.pos-notiz', '.pos-bestellpos', '.pos-von', '.pos-bis'].some(c => det.querySelector(c).value.trim());
    knopf.textContent = (det.hidden ? '▸ ' : '▾ ') + 'Details' + (voll ? ' ✓' : '');
  };
  knopf.addEventListener('click', () => { det.hidden = !det.hidden; knopfText(); });
  det.querySelectorAll('textarea, input').forEach(el => el.addEventListener('input', knopfText));
  knopfText();

  tr.querySelector('.btn-remove-row').addEventListener('click', () => {
    if (tbody.querySelectorAll('tr.pos-row').length > 1) {
      det.remove();
      tr.remove();
      renumberRows();
      updateTotals();
    } else {
      showToast('Mindestens eine Position erforderlich.', 'info');
    }
  });

  ['pos-menge', 'pos-einzelpreis', 'pos-rabatt', 'pos-mwst'].forEach(cls => {
    tr.querySelector('.' + cls).addEventListener('input', updateTotals);
    tr.querySelector('.' + cls).addEventListener('change', updateTotals);
  });

  updateTotals();
}

function renumberRows() {
  // Nur den Platzhalter (fortlaufende Nr.) aktualisieren — den erkannten
  // Positionsnummern-Wert nicht überschreiben.
  document.querySelectorAll('#positions-body tr.pos-row').forEach((tr, i) => {
    const nr = tr.querySelector('.pos-nr');
    if (nr) nr.placeholder = i + 1;
  });
}

function collectPositionen() {
  return Array.from(document.querySelectorAll('#positions-body tr.pos-row')).map((tr, i) => ({
    posnr: tr.querySelector('.pos-nr').value.trim() || String(i + 1),
    beschreibung: tr.querySelector('.pos-beschreibung').value.trim(),
    details: (tr.nextElementSibling && tr.nextElementSibling.querySelector('.pos-details') || { value: '' }).value.trim(),
    positionsnotiz: (tr.nextElementSibling && tr.nextElementSibling.querySelector('.pos-notiz') || { value: '' }).value.trim(),
    bestellposition: (tr.nextElementSibling && tr.nextElementSibling.querySelector('.pos-bestellpos') || { value: '' }).value.trim(),
    leistungVon: (tr.nextElementSibling && tr.nextElementSibling.querySelector('.pos-von') || { value: '' }).value,   // BT-134
    leistungBis: (tr.nextElementSibling && tr.nextElementSibling.querySelector('.pos-bis') || { value: '' }).value,   // BT-135
    menge: parseFloat(tr.querySelector('.pos-menge').value) || 0,
    einheit: tr.querySelector('.pos-einheit').value,
    einzelpreis: parseFloat(tr.querySelector('.pos-einzelpreis').value) || 0,
    rabatt: parseFloat(tr.querySelector('.pos-rabatt').value) || 0,
    mwst: parseFloat(tr.querySelector('.pos-mwst').value),
  }));
}

function updateTotals() {
  document.querySelectorAll('#positions-body tr.pos-row').forEach(tr => {
    const menge  = parseFloat(tr.querySelector('.pos-menge').value) || 0;
    const preis  = parseFloat(tr.querySelector('.pos-einzelpreis').value) || 0;
    const rabatt = parseFloat(tr.querySelector('.pos-rabatt').value) || 0;
    const net = menge * preis * (1 - rabatt / 100);
    const cell = tr.querySelector('[data-total]');
    cell.textContent = net !== 0 ? formatDE(net) + _wz() : '–';
  });

  const positionen = collectPositionen();
  const { netTotal, vatTotal, grossTotal, vatGroups, steuerLautOriginal } = calcTotals(positionen, v('steuerbetrag-original'));

  document.getElementById('total-netto').textContent = formatDE(netTotal) + _wz();

  const vatContainer = document.getElementById('total-vat-container');
  vatContainer.innerHTML = '';
  Object.values(vatGroups).sort((a, b) => b.rate - a.rate).forEach(g => {
    const row = document.createElement('div');
    row.className = 'totals-row';
    row.innerHTML = `<span>MwSt. ${g.rate.toFixed(0)} %${steuerLautOriginal ? ' <small title="Betrag aus dem Original übernommen, das ERP rundet anders">(laut Original)</small>' : ''}</span><span class="amount">${formatDE(g.amount)}${_wz()}</span>`;
    vatContainer.appendChild(row);
  });

  document.getElementById('total-brutto').textContent = formatDE(grossTotal) + _wz();
  const gezahlt = parseFloat(v('gezahlt')) || 0;
  document.getElementById('total-gezahlt-zeile').hidden = !gezahlt;
  document.getElementById('total-zahlbetrag-zeile').hidden = !gezahlt;
  document.getElementById('total-gezahlt').textContent = '−' + formatDE(gezahlt) + _wz();
  document.getElementById('total-zahlbetrag').textContent = formatDE(grossTotal - gezahlt) + _wz();
}

/* ── Form Setup ── */
function setupFormCalculations() {
  document.querySelectorAll('.pos-menge, .pos-einzelpreis, .pos-rabatt, .pos-mwst').forEach(el => {
    el.addEventListener('input', updateTotals);
  });
}

function setupDateDefaults() {
  const today = new Date().toISOString().slice(0, 10);
  document.getElementById('rechnungsdatum').value = today;

  const due = new Date();
  due.setDate(due.getDate() + 30);
  document.getElementById('faelligkeitsdatum').value = due.toISOString().slice(0, 10);
}

/* ── Form Data Collection ── */
function collectFormData() {
  return {
    // Verkäufer
    verkaeufer:        v('verkaeufer'),
    verkaeufstrasse:   v('verkaeufer-strasse'),
    verkaeufplz:       v('verkaeufer-plz'),
    verkaeufstadt:     v('verkaeufer-stadt'),
    verkaeufland:      v('verkaeufer-land') || 'DE',
    verkaeufervat:     v('verkaeufer-vat'),
    verkaeufersteuernr: v('verkaeufer-steuernr'),
    verkaeufkontakt:   v('verkaeufer-kontakt'),
    verkaeuftel:       v('verkaeufer-tel'),
    verkaeuferemail:   v('verkaeufer-email'),
    iban:              v('iban'),
    bic:               v('bic'),
    // Registerangaben (BT-30 / BT-33)
    handelsregister:   v('verkaeufer-handelsregister'),
    registernr:        v('verkaeufer-registernr'),
    geschaeftsfuehrung: v('verkaeufer-gf'),
    // Käufer
    kaeufer:           v('kaeufer'),
    kaeuferstrasse:    v('kaeufer-strasse'),
    kaeuferplz:        v('kaeufer-plz'),
    kaeuferstadt:      v('kaeufer-stadt'),
    kaeuferland:       v('kaeufer-land') || 'DE',
    leitwegid:         v('leitwegid'),
    kaeufermail:       v('kaeufer-email'),
    kaeufermailCc:     v('kaeufer-email-cc'),
    kaeufervat:        v('kaeufer-vat'),
    // Lieferanschrift (optional, BG-13)
    lieferName:        v('liefer-name'),
    lieferStrasse:     v('liefer-strasse'),
    lieferPlz:         v('liefer-plz'),
    lieferStadt:       v('liefer-stadt'),
    lieferLand:        v('liefer-land'),
    // Rechnung
    rechnungsart:      v('rechnungsart') || '380',   // BT-3 Belegart
    rechnungsnummer:   v('rechnungsnummer'),
    rechnungsdatum:    v('rechnungsdatum'),
    lieferdatum:       v('lieferdatum'),
    faelligkeitsdatum: v('faelligkeitsdatum'),
    zahlungsreferenz:  v('zahlungsreferenz'),
    zahlungsart:       v('zahlungsart'),         // BT-81: 58 Überweisung, 59 Lastschrift, 97 Verrechnung
    mandatsreferenz:   v('mandatsreferenz'),     // BT-89
    glaeubigerId:      v('glaeubiger-id'),       // BT-90
    kundeIban:         v('kunde-iban'),          // BT-91
    notiz:             v('notiz'),
    bestellnummer:     v('bestellnummer'),       // BT-13
    lieferscheinnummer: v('lieferscheinnummer'), // BT-16
    kundennummer:      v('kundennummer'),        // BT-46
    lieferantennummer: v('lieferantennummer'),   // BT-29
    vorrechnungsnummer: v('vorrechnungsnummer'), // BT-25
    vorrechnungsdatum: v('vorrechnungsdatum'),   // BT-26
    abrZeitraumStart:  v('abr-start'),           // BG-14 Leistungszeitraum (BT-73)
    abrZeitraumEnde:   v('abr-ende'),            // BT-74
    vertragsnummer:    v('vertragsnummer'),      // BT-12
    steuerbetrag:      v('steuerbetrag-original'),   // MwSt laut Original (BT-110)
    gezahlt:           parseFloat(v('gezahlt')) || 0,  // BT-113
    waehrung:          v('waehrung') || 'EUR',         // BT-5
    kaeuferzusatz:     v('kaeufer-zusatz'),            // BT-163
    anlagen:           _anlagen.map(a => ({ ...a })),  // BG-24
    gesellschaft:      v('gesellschaft') || 'WGC',
    // Steuerbefreiung (bei 0%-Positionen): UNTDID 5305 + BT-120
    steuerkategorie:   v('steuerkategorie') || 'Z',
    befreiungsgrund:   v('befreiungsgrund'),
    // Positionen
    positionen:        collectPositionen(),
  };
}

/** Kategorie O mit mindestens einer 0-%-Position: USt-IdNr. bleiben dann aus dem XML (BR-O-02). */
function hasZeroRateO(data) {
  return data.steuerkategorie === 'O' && (data.positionen || []).some(p => !(parseFloat(p.mwst) > 0));
}

function v(id) {
  const el = document.getElementById(id);
  return el ? el.value.trim() : '';
}

/* ── Validation ── */
/**
 * BR-CO-25: Ist ein Betrag zu zahlen, braucht die Rechnung ein Fälligkeitsdatum (BT-9) oder eine
 * Zahlungsbedingung (BT-20). Gleiche Regel wie der Generator (js/xrechnung.js): Die Bedingung steht
 * im Hinweis als Zeile „Zahlungsbedingung: …“, eine Lastschrift mit Mandat genügt auch.
 */
function _zahlungszielFehlt(data) {
  const text = data.zahlungsbedingung || ((String(data.notiz || '').match(/^Zahlungsbedingung\s*:\s*(.+)$/m) || [])[1] || '').trim();
  const lastschrift = String(data.zahlungsart || '') === '59' && !!data.mandatsreferenz;
  return !data.faelligkeitsdatum && !text && !lastschrift;
}

function validateForm(data) {
  const errors = [];

  // Rechnungssteller
  if (!data.verkaeufer)       errors.push('Rechnungssteller: Name');
  if (!data.verkaeufstrasse)  errors.push('Rechnungssteller: Straße & Hausnummer');
  if (!data.verkaeufplz)      errors.push('Rechnungssteller: PLZ');
  if (!data.verkaeufstadt)    errors.push('Rechnungssteller: Ort');
  if (!data.verkaeufervat && !data.verkaeufersteuernr)
    errors.push('Rechnungssteller: USt-IdNr. oder Steuernummer');
  // BR-DE-5: Ansprechpartner Pflicht
  if (!data.verkaeufkontakt)  errors.push('Rechnungssteller: Ansprechpartner');
  // BR-DE-6 und BR-DE-7: Telefon UND E-Mail des Ansprechpartners
  if (!data.verkaeuftel)      errors.push('Rechnungssteller: Telefon');
  if (!data.verkaeuferemail)  errors.push('Rechnungssteller: E-Mail Kontakt');

  // Rechnungsempfänger
  if (!data.kaeufer)          errors.push('Rechnungsempfänger: Name');
  if (!data.kaeuferstrasse)   errors.push('Rechnungsempfänger: Straße & Hausnummer');
  if (!data.kaeuferplz)       errors.push('Rechnungsempfänger: PLZ');
  if (!data.kaeuferstadt)     errors.push('Rechnungsempfänger: Ort');
  // PEPPOL-R010: BT-49 — Leitweg-ID oder E-Mail
  if (!data.leitwegid && !data.kaeufermail)
    errors.push('Rechnungsempfänger: Leitweg-ID oder E-Mail (elektronische Adresse)');
  if (typeof kundenMailGueltig === 'function') {
    if (data.kaeufermail && !kundenMailGueltig(data.kaeufermail)) errors.push('Rechnungsempfänger: E-Mail ist keine gültige Adresse');
    if (data.kaeufermailCc && !kundenMailGueltig(data.kaeufermailCc)) errors.push('Rechnungsempfänger: Kopie (Cc) ist keine gültige Adresse');
    if (data.verkaeuferemail && !kundenMailGueltig(data.verkaeuferemail)) errors.push('Rechnungssteller: E-Mail ist keine gültige Adresse');
  }

  // Rechnungsdaten
  if (!data.rechnungsnummer)  errors.push('Rechnungsnummer');
  if (!data.rechnungsdatum)   errors.push('Rechnungsdatum');
  // Ohne Fälligkeit und Zahlungsbedingung lehnt KoSIT die Rechnung ab (BR-CO-25). Bleibt nichts zu zahlen
  // (alles schon gezahlt, BT-113), gilt die Regel nicht.
  if (_zahlungszielFehlt(data) && typeof calcTotals === 'function'
      && calcTotals(data.positionen, data.steuerbetrag).grossTotal - (parseFloat(data.gezahlt) || 0) > 0.005) {
    errors.push('Fälligkeitsdatum oder Zahlungsbedingung (EN 16931, BR-CO-25)');
  }

  // Positionen
  if (data.positionen.length === 0) errors.push('Mindestens eine Position');
  if (data.positionen.some(p => !p.beschreibung)) errors.push('Beschreibung für alle Positionen');
  // Vorlagen bringen Positionen ohne Menge mit (z. B. Material nach Entnahmeschein): ausfüllen oder löschen
  if (typeof vlIstManuell === 'function' && vlIstManuell() && data.positionen.some(p => !parseFloat(p.menge)))
    errors.push('Menge für alle Positionen (nicht benötigte Positionen löschen)');

  // Nicht steuerbar (O) schließt Positionen mit Umsatzsteuer aus (BR-O-11 bis BR-O-14)
  if (hasZeroRateO(data) && data.positionen.some(p => parseFloat(p.mwst) > 0))
    errors.push('Nicht steuerbar (O): alle Positionen mit 0 % MwSt.');
  if (data.abrZeitraumStart && data.abrZeitraumEnde && data.abrZeitraumEnde < data.abrZeitraumStart)
    errors.push('Leistungszeitraum: „bis“ liegt vor „von“');
  data.positionen.forEach((p, i) => {
    if (p.leistungVon && p.leistungBis && p.leistungBis < p.leistungVon)
      errors.push(`Position ${p.posnr || i + 1}: Leistung „bis“ liegt vor „von“`);
  });

  // SEPA-Lastschrift: Konto des Kunden, Mandat und Gläubiger-ID (BR-DE-25, BR-DE-30, BR-DE-31)
  if (data.zahlungsart === '59') {
    if (!data.kundeIban)       errors.push('Lastschrift: IBAN des Kunden');
    if (!data.mandatsreferenz) errors.push('Lastschrift: Mandatsreferenz');
    if (!data.glaeubigerId)    errors.push('Lastschrift: Gläubiger-ID');
  }

  // Innergemeinschaftliche Lieferung (K): EN-16931-Pflichten BR-IC-2/3/11
  const hasZeroRate = data.positionen.some(p => parseFloat(p.mwst) === 0);
  if (hasZeroRate && data.steuerkategorie === 'K') {
    if (!data.verkaeufervat) errors.push('USt-IdNr. Rechnungssteller (Pflicht bei innergemeinschaftl. Lieferung)');
    if (!data.kaeufervat)    errors.push('USt-IdNr. Empfänger (Pflicht bei innergemeinschaftl. Lieferung)');
    if (!data.lieferdatum)   errors.push('Lieferdatum (Pflicht bei innergemeinschaftl. Lieferung)');
  }

  return errors;
}

/* ── Export ── */
async function exportInvoice(format) {
  if (!_werkZugewiesen()) return;
  const data = collectFormData();
  if (!_stammdatenGeprueft(data)) return;
  const errors = validateForm(data);

  if (errors.length > 0) {
    showToast('Pflichtfelder fehlen: ' + errors.slice(0, 3).join(', ') + (errors.length > 3 ? ' ...' : ''), 'error');
    highlightErrors(data);
    return;
  }

  // Reihenfolge wie im Prozess (BPMN „Prüfen und erzeugen“): harte Fehler, dann Warnungen,
  // dann die Rückfragen, zuletzt der Nummernkreis. Export und Mail prüfen gleich (_vorDemErstellen).
  // (Punkt 7 der UStAE/GoBD-Einordnung: Auslandskreditor ohne Leitweg als XRechnung ist
  //  zulässig, konkludente Zustimmung, keine Rückfrage nötig. Daher kein Sonder-Check hier.)
  await _anmeldungAuffrischen();   // gleich nach dem Klick, sonst blockt der Browser das Fenster
  const totals = await _vorDemErstellen(data);
  if (!totals) return;
  return _exportErstellen(data, format, totals);
}

/**
 * Abgelaufene Anmeldung vor dem Erzeugen im Fenster erneuern. Sonst leitet erst die Ablage zur
 * Anmeldung um, die Seite lädt neu und alle Eingaben sind weg. „Mail erstellen“ meldet sich über
 * das Mail-Recht ohnehin so an.
 */
async function _anmeldungAuffrischen() {
  try { await acquireTokenPopupSafe(SP.scopes); }
  catch (e) { console.warn('Anmeldung nicht erneuert:', e); }
}

/**
 * Prüfungen vor Export und Mail, für beide Wege gleich: #2/#3/#4 Plausibilität und Abgleich mit
 * dem Original (harte Fehler, dann Warnungen), danach Ausland, Adressen und Nummernkreis.
 * Gibt die Summen zurück oder null (abgebrochen).
 */
async function _vorDemErstellen(data) {
  const totals = calcTotals(data.positionen, data.steuerbetrag);
  if (!_preflightChecks(data, totals)) return null;
  if (!_ausgangRueckfragen(data)) return null;
  // Manuelle Rechnung: Rechnungsnummer schon im Monitoring vergeben? (js/vorlagen.js)
  if (typeof vorlagenVorExport === 'function' && !(await vorlagenVorExport(data))) return null;
  return totals;
}

/** Ohne zugewiesenes Werk kein Export und keine Mail (sonst landete alles in AR_WGC). */
function _werkZugewiesen() {
  const sel = document.getElementById('gesellschaft');
  if (sel && sel.value) return true;
  const beleg = _belegWerk();
  if (beleg && _werkeZugewiesen()) {
    showToast(`Der Beleg ist eine Rechnung von ${beleg}. Dieses Werk ist dir nicht zugewiesen. Bitte die IT, dich zuzuordnen.`, 'error');
    return false;
  }
  if (typeof zugriffLadeFehler === 'function' && zugriffLadeFehler()) showToast(zugriffLadeHinweis(), 'error');
  else showToast('Dir ist kein Werk zugewiesen. Bitte die IT, dich in den Einstellungen einem Werk zuzuordnen.', 'error');
  return false;
}

/**
 * Rückfragen vor Export und Mail: Kunde im Ausland (EIS, EWA, LEG), Drittland ohne
 * unterschriebenes Original (EIS), Rechnungsadresse der eigenen Firma. false = abbrechen.
 */
function _ausgangRueckfragen(data) {
  // Werke wie EIS und EWA: Pflicht ist die E-Rechnung nur im Inland (§ 14 UStG). Ins Ausland
  // geht wie bisher das PDF; bei EIS geht Drittland nur mit dem unterschriebenen Original.
  const umfang = _umfang(data.gesellschaft, data.kaeuferland);
  if (umfang === 'ausland'
    && !window.confirm(`Der Kunde hat eine Anschrift im Ausland (${data.kaeuferland}). Für ${data.gesellschaft} geht die Rechnung `
      + 'dorthin wie bisher als PDF. Trotzdem als E-Rechnung erzeugen?')) {
    return false;
  }
  if (umfang === 'unterschrift' && !(data.anlagen || []).length
    && !window.confirm(`Drittlandrechnung ohne Anlage: Das unterschriebene Original mit den Präferenzangaben fehlt. `
      + 'Trotzdem fortfahren?')) {
    document.getElementById('anlage-datei').focus();
    return false;
  }

  // Rechnungsadresse des Kunden darf nicht die eigene sein (z. B. die Adresse dessen,
  // der die Rechnung erstellt): dann käme die E-Rechnung nie beim Kunden an.
  const _ich = ((typeof getAuthUser === 'function' && getAuthUser()) || {}).username || '';
  const zurueck = () => { document.getElementById('kaeufer-email').focus(); return false; };
  if (!data.leitwegid && typeof kundenMailIstEigen === 'function'
    && (kundenMailIstEigen(data.kaeufermail, data.verkaeuferemail) || kundenMailImKonzern(data.kaeufermail, data.kaeufer)
      || (_ich && data.kaeufermail.trim().toLowerCase() === _ich.toLowerCase()))) {
    if (!window.confirm(`Die Rechnungsadresse des Kunden (${data.kaeufermail}) gehört zur eigenen Firma. `
      + 'Eingetragen werden sollte das Rechnungspostfach des Kunden. Trotzdem fortfahren?')) return zurueck();
  }

  // Gegen die gemerkten Adressen: Eine Adresse aus dem ERP kann zu einem anderen Kunden gehören
  const ab = _kundenMails && typeof kundenMailAbweichung === 'function' ? kundenMailAbweichung(_kundenMails.eintraege, data) : null;
  if (ab && !window.confirm(ab.art === 'gemerkt'
    ? `Für ${data.kaeufer} ist ${ab.eintrag.mail} als Rechnungsadresse gemerkt, auf dieser Rechnung steht ${data.kaeufermail}. Trotzdem ${data.kaeufermail} verwenden?`
    : `${data.kaeufermail} ist als Rechnungsadresse von ${ab.eintrag.name} gemerkt, diese Rechnung geht an ${data.kaeufer}. Trotzdem verwenden?`)) return zurueck();
  return true;
}

async function _exportErstellen(data, format, totals) {
  showLoading(true, format === 'zugferd' ? 'ZUGFeRD PDF wird erstellt...' : 'XRechnung XML wird erstellt...');

  try {
    const xml = buildXML(data, format);

    // USt-IdNr-Bestätigung (falls zur aktuellen Empfänger-USt-IdNr geprüft) an
    // Export (ZUGFeRD-Anhang) und Monitoring anhängen.
    const ust = (typeof window.matchingVatCheck === 'function') ? window.matchingVatCheck(data.kaeufervat) : null;

    // #5: Selbstverifikation — erzeugtes XML zurücklesen und gegen Anzeige prüfen
    const rt = _verifyEmbeddedXml(xml, data, totals);
    if (rt.length) {
      showLoading(false);
      showToast('Selbstprüfung fehlgeschlagen, die XML weicht von den angezeigten Werten ab: ' + rt.join(', '), 'error');
      return;
    }

    let pdfBytes = null;

    if (format === 'zugferd') {
      // Liegt genau diese Fassung schon im Monitoring, gibt es wieder die abgelegte Datei
      const abgelegt = _zuletztAbgelegt.fassung === _fassung('zugferd', xml, data) && _zuletztAbgelegt.pdfBytes;
      try {
        pdfBytes = abgelegt || await _buildZugferdPdf(data, totals, xml, ust);   // #6: eigenes PDF, im Notfall aus den Daten
      } catch (e) {
        showLoading(false);
        showToast('ZUGFeRD-Erstellung fehlgeschlagen: ' + e.message, 'error');
        return;
      }
    }

    await _ablegenUndHerunterladen(data, totals, xml, pdfBytes, format, ust);
  } catch (err) {
    showLoading(false);
    console.error(err);
    showToast('Fehler beim Erstellen: ' + err.message, 'error');
  }
}

/**
 * Erst ablegen (GoBD), dann herunterladen: Ohne Ablage gibt es keine Datei, so geht keine
 * Rechnung ohne Archiv raus. Gilt für den Export und für „Erneut ablegen“ in der Meldung.
 */
async function _ablegenUndHerunterladen(data, totals, xml, pdfBytes, format, ust) {
  const fehler = await _imMonitoringAblegen(data, totals, xml, pdfBytes, format, ust);
  if (fehler) {
    showToast(`Nicht im Monitoring gespeichert (${fehler.message}). Die Datei gibt es erst, wenn die Rechnung `
      + 'abgelegt ist.', 'error',
      { text: 'Erneut ablegen', klick: () => _ablegenUndHerunterladen(data, totals, xml, pdfBytes, format, ust) });
    return;
  }
  const safeNr = sanitizeFilename(data.rechnungsnummer);
  if (format === 'zugferd') downloadBlob(pdfBytes, `${safeNr}_zugferd.pdf`, 'application/pdf');
  else downloadText(xml, `${safeNr}_xrechnung.xml`);
}

// Zuletzt abgelegte Rechnung: Mail nach Export legt dieselbe Fassung nicht noch einmal ab und
// verschickt genau die abgelegte Datei (sonst bekäme der Kunde eine andere Datei als das Archiv).
let _zuletztAbgelegt = { fassung: '', pdfBytes: null };

/** Bei ZUGFeRD nennt das XML von der Anlage nur den Namen, deshalb zählt ihr Inhalt extra. */
function _fassung(format, xml, data) {
  return [format, xml].concat(format === 'zugferd' ? (data.anlagen || []).map(a => a.base64) : []).join('|');
}

/**
 * Rechnung im Monitoring ablegen (AR_<Werk>), dazu lesbares PDF und Prüfpfad. Läuft vor dem
 * Download und vor der Mail. Verlauf, Nummernkreis und gemerkte Rechnungsadresse folgen erst,
 * wenn die Ablage gelungen ist.
 * @returns {Promise<Error|null>} null = abgelegt (oder schon abgelegt), sonst der Fehler.
 *          Die Meldung dazu macht der Aufrufer, weil Export und Mail verschieden weitergehen.
 */
async function _imMonitoringAblegen(data, totals, xml, pdfBytes, format, ust) {
  const { netTotal, vatTotal, grossTotal } = totals;
  const safeNr = sanitizeFilename(data.rechnungsnummer);
  const fassung = _fassung(format, xml, data);
  if (fassung === _zuletztAbgelegt.fassung) return null;
  // Für reine XRechnung zusätzlich ein lesbares PDF rendern → wird im Monitoring
  // als "_lesbar.pdf" mit abgelegt und verlinkt. Bei ZUGFeRD ist das PDF selbst
  // bereits lesbar (kein zusätzliches nötig).
  let lesbarPdf = null;
  if (format !== 'zugferd') {
    try { lesbarPdf = await _renderReadablePdf(data, totals); }
    catch (e) { console.warn('Lesbares PDF nicht erzeugt:', e); }
  }

  // #7: Prüfpfad (Hash, manuelle Änderungen, Prüfer)
  const audit = await _buildAudit(data);

  // Monitoring-Upload (Bibliothek AR_<Werk> auf der Rechnungsmonitoring-Site)
  showLoading(true, 'Wird ins Monitoring gespeichert...');
  try {
    await spSaveToMonitoring({
      invoiceData: { ...data, netTotal, vatTotal, grossTotal, originalPdfName: uploadedFileName, audit, ustPruefung: ust, lesbarPdfBytes: lesbarPdf },
      xml,
      pdfBytes,
      format,
    });
    showLoading(false);
    _zuletztAbgelegt = { fassung, pdfBytes };
    // Manuelle Rechnung: Nummernkreis fortschreiben (js/vorlagen.js), Fehler nur melden
    if (typeof vorlagenNummerVerbraucht === 'function') {
      vorlagenNummerVerbraucht(data).catch(e => console.warn('Nummernkreis nicht gespeichert:', e));
    }
    // Lokaler Verlauf (localStorage): nur Abgelegtes, er bietet die Datei wieder zum Download an
    saveToHistory({
      rechnungsnummer: data.rechnungsnummer,
      rechnungsdatum: data.rechnungsdatum,
      verkaeufer: data.verkaeufer,
      kaeufer: data.kaeufer,
      netTotal, vatTotal, grossTotal,
      formate: format === 'zugferd' ? ['ZUGFeRD'] : ['XRechnung'],
      xml,
      zugferdPdf: pdfBytes ? bytesToBase64(pdfBytes) : null,
      originalPdfName: uploadedFileName,
      audit,
    });
    _kundenMailMerken(data);
    showToast(
      format === 'zugferd'
        ? `ZUGFeRD PDF erstellt und im Monitoring gespeichert. (${safeNr})`
        : `XRechnung XML erstellt und im Monitoring gespeichert. (${safeNr})`,
      'success'
    );
    return null;
  } catch (spErr) {
    showLoading(false);
    console.warn('Monitoring save failed:', spErr);
    return spErr instanceof Error ? spErr : new Error(String(spErr));
  }
}

/* ── Mail erstellen ── */
async function createInvoiceMail() {
  if (!_werkZugewiesen()) return;
  const data = collectFormData();
  if (!_stammdatenGeprueft(data)) return;
  const errors = validateForm(data);
  if (errors.length > 0) {
    showToast('Pflichtfelder fehlen: ' + errors.slice(0, 3).join(', ') + (errors.length > 3 ? ' ...' : ''), 'error');
    highlightErrors(data);
    return;
  }

  // Mail-Token möglichst früh holen (frische Nutzer-Geste fürs Consent-Popup).
  // Schlägt fehl, wenn Mail.ReadWrite nicht freigegeben → später .eml-Fallback.
  let mailToken = null;
  try {
    mailToken = await acquireTokenPopupSafe(['https://graph.microsoft.com/Mail.ReadWrite']);
  } catch (e) {
    console.warn('Mail.ReadWrite nicht verfügbar — .eml-Fallback:', e);
  }

  // Gleiche Prüfungen in gleicher Reihenfolge wie beim Export
  const totals = await _vorDemErstellen(data);
  if (!totals) return;

  // Outlook-Tab jetzt öffnen, solange der Klick noch gilt. Nach dem Anlegen des Entwurfs
  // (mehrere Sekunden später) blockt der Browser das neue Fenster als Popup.
  const outlook = mailToken ? _outlookTabVorbereiten() : null;

  showLoading(true, 'ZUGFeRD wird erstellt …');

  try {
    const xml = buildXML(data, 'zugferd');

    // #5: Selbstverifikation
    const rt = _verifyEmbeddedXml(xml, data, totals);
    if (rt.length) {
      _outlookTabSchliessen(outlook);
      showLoading(false);
      showToast('Selbstprüfung fehlgeschlagen, die XML weicht von den angezeigten Werten ab: ' + rt.join(', '), 'error');
      return;
    }

    const { grossTotal } = totals;
    const safeNr = sanitizeFilename(data.rechnungsnummer);

    // USt-IdNr.-Bestätigung wie beim Export ins PDF. Liegt genau diese Fassung schon im Monitoring
    // (Export vorher), geht genau die abgelegte Datei an den Kunden.
    const ust = (typeof window.matchingVatCheck === 'function') ? window.matchingVatCheck(data.kaeufervat) : null;
    const schonAbgelegt = _zuletztAbgelegt.fassung === _fassung('zugferd', xml, data) && _zuletztAbgelegt.pdfBytes;
    const pdfBytes = schonAbgelegt ? _zuletztAbgelegt.pdfBytes : await _buildZugferdPdf(data, totals, xml, ust);   // #6
    const attachments = [{ filename: `${safeNr}_zugferd.pdf`, mime: 'application/pdf', base64: bytesToBase64(pdfBytes) }];

    // Erst ablegen (GoBD), dann die Mail (BPMN „Rechnungsausgang“). Scheitert die Ablage, keine Mail.
    const fehler = await _imMonitoringAblegen(data, totals, xml, pdfBytes, 'zugferd', ust);
    if (fehler) {
      _outlookTabSchliessen(outlook);
      showToast(`Nicht im Monitoring gespeichert (${fehler.message}). Die Mail entsteht erst, wenn die Rechnung `
        + 'abgelegt ist.', 'error', { text: 'Erneut versuchen', klick: () => createInvoiceMail() });
      return;
    }
    showLoading(true, 'Mail wird erstellt …');
    await _kundenMailsLaden();   // für die Betreffvorgabe des Kunden

    const { subject, body } = _mailSubjectBody(data, grossTotal, true);

    // 1) Direkt in Outlook als Entwurf anlegen (Microsoft Graph, kein Download)
    if (mailToken) {
      showLoading(true, 'Entwurf wird in Outlook erstellt …');
      try {
        const draft = await _createOutlookDraft(mailToken, data, subject, body, attachments);
        if (typeof _absenderUnterschriftSetzen === 'function') await _absenderUnterschriftSetzen(mailToken, draft, data, grossTotal);
        showLoading(false);
        const offen = draft.webLink ? _outlookTabZeigen(outlook, draft.webLink) : (_outlookTabSchliessen(outlook), false);
        const text = `E-Mail-Entwurf in Outlook erstellt (Ordner „Entwürfe"). Weitere Dateien, etwa Lieferdokumente, lassen sich dort anhängen.`
          + (data.kaeufermail ? '' : ' Bitte Empfänger ergänzen.');
        if (offen || !draft.webLink) showToast(text, 'success');
        else showToast(text + ' Der Browser hat das Outlook-Fenster blockiert.', 'warn',
          { text: 'In Outlook öffnen', klick: () => window.open(draft.webLink, '_blank', 'noopener') });
        return;
      } catch (gErr) {
        console.warn('Outlook-Direktanlage fehlgeschlagen — .eml-Fallback:', gErr);
        // weiter zum .eml-Fallback
      }
    }
    _outlookTabSchliessen(outlook);

    // 2) Fallback: .eml-Datei (öffnet sich per Doppelklick in Outlook)
    const eml = _buildInvoiceEml(data, subject, body, attachments);
    downloadBlob(new TextEncoder().encode(eml), `${safeNr}_mail.eml`, 'message/rfc822');
    showLoading(false);
    showToast(
      mailToken
        ? 'Der Entwurf ließ sich nicht direkt in Outlook anlegen. Stattdessen ist eine .eml-Datei entstanden, per Doppelklick öffnet sie sich in Outlook.'
        : 'E-Mail-Vorlage als .eml erstellt (mit Anhang). Per Doppelklick öffnet sie sich in Outlook.',
      'info'
    );
  } catch (err) {
    _outlookTabSchliessen(outlook);
    showLoading(false);
    console.error(err);
    showToast('Fehler beim Erstellen der Mail: ' + err.message, 'error');
  }
}

/**
 * Leeren Tab für Outlook öffnen, solange der Klick noch als Nutzeraktion gilt. Der Tab
 * zeigt „wird erstellt“ und bekommt später die Adresse des Entwurfs. null, wenn der
 * Browser ihn blockt. Ohne Rückgriff auf diese Seite (opener), weil dort Outlook lädt.
 */
function _outlookTabVorbereiten() {
  try {
    const tab = window.open('', '_blank');
    if (!tab) return null;
    tab.opener = null;
    tab.document.title = 'Outlook-Entwurf wird erstellt …';
    tab.document.body.style.font = '15px Exo, system-ui, sans-serif';
    tab.document.body.style.margin = '40px';
    tab.document.body.textContent = 'Der Rechnungsentwurf wird erstellt. Outlook öffnet sich hier gleich.';
    return tab;
  } catch (e) {
    return null;
  }
}

/** Den vorbereiteten Tab auf den Entwurf lenken, sonst einen neuen öffnen. true = Outlook ist offen. */
function _outlookTabZeigen(tab, link) {
  if (tab && !tab.closed) {
    try { tab.location.replace(link); return true; } catch (e) { /* weiter mit neuem Fenster */ }
  }
  return !!window.open(link, '_blank', 'noopener');
}

function _outlookTabSchliessen(tab) {
  try { if (tab && !tab.closed) tab.close(); } catch (e) { /* bereits zu */ }
}

/** Empfänger der Rechnungsmail: alle Adressen aus dem Feld (in der E-Rechnung steht nur die erste). */
function _mailEmpfaenger(data) {
  return typeof kundenMailListe === 'function' ? kundenMailListe(data.kaeufermail) : (data.kaeufermail ? [data.kaeufermail] : []);
}

/** Kopie der Rechnungsmail (Cc): weitere Empfänger des Kunden, nur für die Mail, nicht in der E-Rechnung. */
function _mailEmpfaengerCc(data) {
  return typeof kundenMailListe === 'function' ? kundenMailListe(data.kaeufermailCc) : [];
}

/**
 * Unterschrift mit den Angaben des Absenders (Werke mit Registry _mailAbsender, EIS): Name und Adresse stehen
 * im Entwurf als Absender, den Graph beim Anlegen einträgt. Misslingt das Lesen oder Schreiben, bleibt die
 * Unterschrift mit dem Ansprechpartner der Rechnung stehen.
 */
async function _absenderUnterschriftSetzen(token, draft, data, grossTotal) {
  try {
    if (!draft || !draft.id || typeof werkMailAbsenderUnterschrift !== 'function') return;
    const adresse = 'https://graph.microsoft.com/v1.0/me/messages/' + encodeURIComponent(draft.id);
    let absender = draft.from || draft.sender;
    if (!absender || !(absender.emailAddress || {}).address) {
      const lesen = await fetch(adresse + '?$select=from,sender', { headers: { 'Authorization': 'Bearer ' + token } });
      if (lesen.ok) { const j = await lesen.json(); absender = j.from || j.sender; }
    }
    const von = (absender || {}).emailAddress || {};
    const zeilen = werkMailAbsenderUnterschrift(data.gesellschaft, von.name, von.address);
    if (!zeilen.length) return;
    const { body } = _mailSubjectBody(data, grossTotal, true, zeilen);
    const resp = await fetch(adresse, {
      method:  'PATCH',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ body: { contentType: 'Text', content: body } }),
    });
    if (!resp.ok) console.warn('Unterschrift des Absenders nicht gesetzt:', resp.status);
  } catch (e) {
    console.warn('Unterschrift des Absenders nicht gesetzt:', e);
  }
}

/** Erstellt einen Outlook-Entwurf mit Anhang direkt im Postfach (Graph). */
async function _createOutlookDraft(token, data, subject, body, attachments) {
  // Werke mit eigenem Rechnungspostfach (EWA: invoicing@): Absender ist das Postfach.
  // Senden klappt nur mit „Senden als" oder „Senden im Auftrag von" auf das Postfach.
  const postfach = typeof werkVersandPostfach === 'function' ? werkVersandPostfach(data.gesellschaft) : '';
  const message = {
    ...(postfach ? { from: { emailAddress: { address: postfach } } } : {}),
    subject,
    body: { contentType: 'Text', content: body },
    toRecipients: _mailEmpfaenger(data).map(address => ({ emailAddress: { address, name: data.kaeufer || undefined } })),
    ccRecipients: _mailEmpfaengerCc(data).map(address => ({ emailAddress: { address } })),
    attachments: attachments.map(a => ({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name:         a.filename,
      contentType:  a.mime,
      contentBytes: a.base64,
    })),
  };
  const resp = await fetch('https://graph.microsoft.com/v1.0/me/messages', {
    method:  'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body:    JSON.stringify(message),
  });
  if (!resp.ok) {
    const msg = await resp.text();
    throw new Error(`Graph ${resp.status}: ${msg.slice(0, 200)}`);
  }
  return resp.json();
}

/** Betreff + Textvorlage für die Rechnungsmail. */
function _mailSubjectBody(data, grossTotal, useZugferd, absenderZeilen) {
  const datum  = data.rechnungsdatum ? new Date(data.rechnungsdatum).toLocaleDateString('de-DE') : '';
  const betrag = (grossTotal || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatLabel = useZugferd ? 'ZUGFeRD (PDF mit eingebettetem XML)' : 'XRechnung (XML)';

  // Betreffvorgabe des Kunden aus der Kundenliste (js/kundenmail.js), sonst der übliche Betreff
  const vorgabe = _kundenMails && typeof kundenBetreff === 'function' ? kundenBetreff(_kundenMails.eintraege, data) : '';
  const subject = vorgabe || `Rechnung ${data.rechnungsnummer} – ${data.verkaeufer}`;
  // Werke mit eigenem Gruß (Registry _mailGruss, z. B. ZAI): Team statt Ansprechpartner,
  // darunter das Versandpostfach des Werks, ohne eines die Kontakt-Mail aus der Rechnung.
  const gruss = typeof werkMailGruss === 'function' ? werkMailGruss(data.gesellschaft) : [];
  const grussMail = (typeof werkVersandPostfach === 'function' && werkVersandPostfach(data.gesellschaft)) || data.verkaeuferemail;
  const formel = typeof werkMailGrussformel === 'function' ? werkMailGrussformel(data.gesellschaft) : 'Mit freundlichen Grüßen';
  const unterschrift = (absenderZeilen && absenderZeilen.length) ? absenderZeilen.join('\n')
    : gruss.length
    ? gruss.join('\n') + (grussMail ? '\n' + grussMail : '')
    : `${data.verkaeufkontakt || ''}\n${data.verkaeufer}${data.verkaeuftel ? '\nTel.: ' + data.verkaeuftel : ''}${data.verkaeuferemail ? '\n' + data.verkaeuferemail : ''}`;
  const body =
`Sehr geehrte Damen und Herren,

anbei erhalten Sie unsere Rechnung ${data.rechnungsnummer}${datum ? ' vom ' + datum : ''} über ${betrag}${data.waehrung && data.waehrung !== 'EUR' ? ' ' + data.waehrung : ' €'}.

Die Rechnung liegt als ${formatLabel} gemäß EN 16931 bei.

${formel}
${unterschrift}`;

  return { subject, body };
}

/**
 * Baut eine RFC822-.eml-Datei. "X-Unsent: 1" sorgt dafür, dass Outlook
 * die Datei als bearbeitbaren Entwurf (mit Anhang) öffnet statt als Eingang.
 */
function _buildInvoiceEml(data, subject, body, attachments) {
  const b    = 'BND_' + Date.now().toString(36);
  const wrap = s => s.replace(/.{1,76}/g, '$&\r\n').trimEnd();

  const lines = [];
  // Kein From: → Outlook nutzt das Standardkonto des Benutzers
  lines.push(`To: ${_mailEmpfaenger(data).map(m => _emlAddr(data.kaeufer, m)).join(', ')}`);
  if (_mailEmpfaengerCc(data).length) lines.push(`Cc: ${_mailEmpfaengerCc(data).join(', ')}`);
  lines.push(`Subject: =?UTF-8?B?${_utf8ToBase64(subject)}?=`);
  lines.push('X-Unsent: 1');
  lines.push('MIME-Version: 1.0');
  lines.push(`Content-Type: multipart/mixed; boundary="${b}"`);
  lines.push('');
  // Textteil
  lines.push(`--${b}`);
  lines.push('Content-Type: text/plain; charset="utf-8"');
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('');
  lines.push(wrap(_utf8ToBase64(body.replace(/\n/g, '\r\n'))));
  // Anhänge
  // Dateiname und Typ stehen in Kopfzeilen: Anführungszeichen und Zeilenumbrüche würden sie aufbrechen
  const kopfWert = s => Array.from(String(s || ''), c => (c === '"' || c.charCodeAt(0) === 92 || c.charCodeAt(0) < 32 ? '_' : c)).join('');
  for (const att of attachments) {
    lines.push(`--${b}`);
    lines.push(`Content-Type: ${kopfWert(att.mime)}; name="${kopfWert(att.filename)}"`);
    lines.push('Content-Transfer-Encoding: base64');
    lines.push(`Content-Disposition: attachment; filename="${kopfWert(att.filename)}"`);
    lines.push('');
    lines.push(wrap(att.base64));
  }
  lines.push(`--${b}--`);
  return lines.join('\r\n');
}

/** Adressfeld "Name <mail>" – Anzeigename bei Sonderzeichen RFC2047-kodiert. */
function _emlAddr(name, email) {
  if (!name) return email;
  const ascii = /^[\x20-\x7E]*$/.test(name);
  const disp  = ascii ? `"${name.replace(/"/g, '')}"` : `=?UTF-8?B?${_utf8ToBase64(name)}?=`;
  return `${disp} <${email}>`;
}

/** UTF-8-sicheres Base64 (für Umlaute in Betreff/Adressen/XML). */
function _utf8ToBase64(str) {
  return btoa(unescape(encodeURIComponent(str)));
}

function highlightErrors(data) {
  const fields = ['verkaeufer', 'verkaeufer-kontakt', 'kaeufer', 'rechnungsnummer', 'rechnungsdatum'];
  if (_zahlungszielFehlt(data)) fields.push('faelligkeitsdatum');
  fields.forEach(id => {
    const el = document.getElementById(id);
    if (el && !el.value.trim()) {
      el.classList.add('error');
      el.addEventListener('input', () => el.classList.remove('error'), { once: true });
    }
  });
}

/* ══════════════════════════════════════════════════════════════════════
   Risikominimierung: Prüfungen, Selbstverifikation, Render-Modus, Audit
══════════════════════════════════════════════════════════════════════ */

/**
 * #2/#3/#4: Vor-Export-Prüfungen.
 * Harte Fehler (ungültige IBAN, unplausible Summe) blocken den Export.
 * Weiche Warnungen (USt-IdNr.-Format, Wert nicht im Quell-PDF) fragen per
 * Bestätigungsdialog nach. Gibt true zurück, wenn fortgefahren werden darf.
 */
function _preflightChecks(data, totals) {
  const hard = [];
  if (data.iban && typeof ibanChecksumValid === 'function' && !ibanChecksumValid(data.iban)) {
    hard.push('IBAN ungültig (Prüfziffer stimmt nicht): ' + data.iban);
  }
  if (data.zahlungsart === '59' && data.kundeIban && typeof ibanChecksumValid === 'function' && !ibanChecksumValid(data.kundeIban)) {
    hard.push('IBAN des Kunden ungültig (Prüfziffer stimmt nicht): ' + data.kundeIban);
  }
  if (!Number.isFinite(totals.grossTotal) || totals.grossTotal <= 0) {
    hard.push('Gesamtbetrag nicht plausibel (0 € oder nicht berechenbar)');
  }
  // Interne Summenkonsistenz (Netto + MwSt = Brutto)
  if (Math.abs((totals.netTotal + totals.vatTotal) - totals.grossTotal) > 0.02) {
    hard.push('Summen inkonsistent (Netto + MwSt ≠ Brutto)');
  }
  if (hard.length) {
    showToast('Prüfung fehlgeschlagen: ' + hard.join(' · '), 'error');
    return false;
  }
  if (_extractedSnapshot && _extractedSnapshot.proforma
    && !window.confirm('Der Beleg ist eine Proformarechnung. Sie ist keine Rechnung im Sinne von § 14 UStG und geht '
      + 'üblicherweise als PDF. Trotzdem als E-Rechnung erzeugen?')) {
    return false;
  }

  const soft = [];
  // Ohne Endsumme des Originals fehlt auch der MwSt-Satz, die Positionen stünden auf 0 %
  if (_extractedSnapshot && _extractedSnapshot.summeNichtGelesen) {
    soft.push('Endsumme des Originals nicht gelesen: MwSt-Satz und Gesamtbetrag bitte mit dem PDF vergleichen');
  }
  if (typeof vatIdLooksValid === 'function') {
    if (data.verkaeufervat && !vatIdLooksValid(data.verkaeufervat))
      soft.push('USt-IdNr. Rechnungssteller: Format ungewöhnlich (' + data.verkaeufervat + ')');
    if (data.kaeufervat && !vatIdLooksValid(data.kaeufervat))
      soft.push('USt-IdNr. Empfänger: Format ungewöhnlich (' + data.kaeufervat + ')');
  }
  if (typeof crossCheckSource === 'function') {
    const missing = crossCheckSource(data, totals, _sourcePdfText, _extractedSnapshot);
    if (missing && missing.length) {
      soft.push('Nicht im hochgeladenen PDF gefunden: ' + missing.join('; ')
        + (_sourceViaOcr ? ' (Quelle war OCR – Textlage evtl. ungenau)' : ''));
    }
  }
  if (soft.length) {
    const proceed = window.confirm(
      '⚠ Warnungen der Rechnungsprüfung:\n\n• ' + soft.join('\n• ') +
      '\n\nDas kann auf abweichende PDF/XML-Daten hindeuten.\nTrotzdem fortfahren und exportieren?'
    );
    if (!proceed) return false;
  }
  return true;
}

/**
 * #5: Selbstverifikation. Liest das erzeugte XML zurück und vergleicht die
 * Schlüsselwerte mit den angezeigten Formulardaten ("was drin ist = was du
 * gesehen hast"). Gibt Liste der Abweichungen zurück (leer = ok).
 */
function _verifyEmbeddedXml(xml, data, totals) {
  if (typeof parseInvoiceXML !== 'function') return [];   // xmlinvoice.js nicht geladen → überspringen
  let back;
  try { back = parseInvoiceXML(xml); }
  catch (e) { return ['XML nicht lesbar (' + e.message + ')']; }
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const diffs = [];
  if (data.rechnungsnummer && norm(back.rechnungsnummer) !== norm(data.rechnungsnummer)) diffs.push('Rechnungsnummer');
  const ueberweisung = !['59', '97'].includes(data.zahlungsart);
  if (ueberweisung && data.iban && norm(back.iban) !== norm(data.iban)) diffs.push('IBAN');
  if (data.zahlungsart === '59' && norm(back.kundeIban) !== norm(data.kundeIban)) diffs.push('IBAN des Kunden');
  if (data.kaeufervat && !hasZeroRateO(data) && norm(back.kaeufervat) !== norm(data.kaeufervat)) diffs.push('USt-IdNr. Empfänger');
  if (totals && Math.abs((back.grossTotal || 0) - (totals.grossTotal || 0)) > 0.01) diffs.push('Gesamtbetrag');
  return diffs;
}

/**
 * #6: ZUGFeRD-PDF bauen. Standard ist das eigene PDF: Original + XML, als PDF/A-3b geprüft.
 * Aus den Rechnungsdaten entsteht es nur, wenn es kein Original gibt (manuelle Rechnung, Formular
 * ohne Upload), wenn die Option gewählt ist oder wenn sich das Original nicht umwandeln lässt.
 */
async function _buildZugferdPdf(data, totals, xml, ust) {
  // USt-IdNr-Bestätigung als zusätzlichen Anhang ins ZUGFeRD-PDF (PDF/A-3).
  const extras = [];
  if (ust && typeof window.vatBerichtText === 'function') {
    extras.push({
      bytes: new TextEncoder().encode(window.vatBerichtText(ust)),
      filename: 'USt-IdNr-Bestaetigung.txt',
      mimeType: 'text/plain',
      description: 'Qualifizierte USt-IdNr-Bestätigung (' + (ust.quelle || '') + ')',
    });
  }
  // Anlagen: als Datei am PDF (das XML nennt sie) und als Seiten hinter der Rechnung
  const anlagen = data.anlagen || [];
  const dateien = extras.concat(anlagen.map(a => ({ bytes: a.bytes, filename: a.name, mimeType: a.mime, description: a.beschreibung || a.name })));
  const einbetten = async (basis, nurBilder) => {
    const seiten = anlagen.length ? await _anlagenSeiten(anlagen, nurBilder) : [];
    const pdf = await embedXMLIntoPDF(basis, xml, 'zugferd', dateien, seiten);
    // Der Prüfdienst nimmt 15 MB. Größere prüfen ohne die angehängten Dateien, die Seiten sind dieselben.
    const pruefen = async () => _pdfaPruefen(anlagen.length && pdf.length > 14.5 * 1024 * 1024
      ? await embedXMLIntoPDF(basis, xml, 'zugferd', extras, seiten) : pdf);
    return { pdf, pruefen };
  };
  const versuch = async (basis, nurBilder) => {
    try {
      const { pdf, pruefen } = await einbetten(basis, nurBilder);
      return { pdf, p: await pruefen() };
    } catch (e) {
      return { pdf: null, p: { konform: 'umwandlung', grund: (e && e.message) || String(e) } };
    }
  };
  const ausDaten = async nurBilder => {
    if (typeof buildInvoicePdf !== 'function') throw new Error('PDF-Renderer nicht geladen (xml2pdf.js).');
    const basis = await buildInvoicePdf(_pdfDaten(data, totals));
    // Das PDF aus den Daten ist PDF/A, eine angehängte fremde PDF vielleicht nicht
    if (!nurBilder && anlagen.some(a => a.mime === 'application/pdf')) {
      const e = await versuch(basis, false);
      if (e.p.konform === 'ok') return e.pdf;
    }
    return (await einbetten(basis, true)).pdf;
  };
  if (!uploadedPdfBytes || (document.getElementById('opt-render-pdf') || {}).checked) return ausDaten();

  // Original aus dem ERP: PDF/A-3b hängt am ERP-PDF. Fertige Datei mit veraPDF prüfen
  // (/api/pdfa). Lässt es sich nicht umwandeln oder prüfen, aus den Rechnungsdaten erzeugen,
  // damit beim Empfänger kein Formatfehler entsteht.
  let { pdf, p } = await versuch(uploadedPdfBytes, false);
  // Liegt es an einer Anlage, kommt nur sie als Bild. Die Rechnung behält ihr Layout.
  if (anlagen.length && (p.konform === 'fehler' || p.konform === 'umwandlung')) ({ pdf, p } = await versuch(uploadedPdfBytes, true));
  if (p.konform === 'ok') return pdf;
  const notfall = await ausDaten(true);
  // Regel nennen (z. B. 6.2.11.4.1), damit sich der Grund ohne Entwicklerwerkzeuge nachvollziehen lässt
  const regeln = [...new Set((p.meldungen || []).map(m => (String((m && (m.klausel || m.clause)) || m).match(/\d+(?:\.\d+)+/) || [])[0]).filter(Boolean))];
  console.warn('PDF/A-Prüfung des Originals:', p.konform, p.grund || '', p.meldungen || []);
  if (typeof showToast === 'function') {
    const grund = p.konform === 'fehler'
      ? 'Das Original-PDF ist kein gültiges PDF/A-3' + (regeln.length ? ` (veraPDF-Regel ${regeln.slice(0, 3).join(', ')})` : '')
      : p.konform === 'umwandlung'
        ? `Das Original-PDF ließ sich nicht umwandeln (${p.grund})`
        : 'Die PDF/A-Prüfung war nicht erreichbar' + (p.grund ? ` (${p.grund})` : '');
    showToast(grund + '. Die E-Rechnung wurde deshalb aus den Rechnungsdaten erzeugt, im Standardlayout.', 'warn');
  }
  return notfall;
}

/**
 * Fertiges ZUGFeRD-PDF mit veraPDF prüfen (Prüfdienst /api/pdfa).
 * @returns {Promise<{konform:'ok'|'fehler'|'ungeprueft', meldungen?:Array}>}
 */
async function _pdfaPruefen(bytes) {
  const host = typeof getAppConfig === 'function' ? getAppConfig().apiHost : '';
  if (!host) return { konform: 'ungeprueft', grund: 'Adresse des Prüfdienstes fehlt' };
  const abbruch = typeof AbortController === 'function' ? new AbortController() : null;
  const uhr = abbruch ? setTimeout(() => abbruch.abort(), 60000) : null;
  try {
    const resp = await fetch(host + '/api/pdfa', {
      method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: bytes,
      signal: abbruch ? abbruch.signal : undefined,
    });
    if (!resp.ok) return { konform: 'ungeprueft', grund: `Prüfdienst ${resp.status}` };
    const j = await resp.json();
    return j && (j.konform === 'ok' || j.konform === 'fehler') ? j : { konform: 'ungeprueft' };
  } catch (e) {
    return { konform: 'ungeprueft', grund: (e && e.message) || String(e) };
  } finally {
    if (uhr) clearTimeout(uhr);
  }
}

/** Daten für den PDF-Renderer (js/xml2pdf.js): Summen und Zeilenbeträge dazu. */
function _pdfDaten(data, totals) {
  return {
    ...data,
    netTotal: totals.netTotal, vatTotal: totals.vatTotal, grossTotal: totals.grossTotal,
    // Manuelle Rechnung (js/vorlagen.js): eigene Fußzeile statt „Konvertiert aus …“
    fusszeile: (typeof vorlagenFusszeile === 'function' && vorlagenFusszeile()) || data.fusszeile || '',
    positionen: (data.positionen || []).map(p => ({
      ...p,
      gesamt: (parseFloat(p.menge) || 0) * (parseFloat(p.einzelpreis) || 0) * (1 - (parseFloat(p.rabatt) || 0) / 100),
    })),
  };
}

/**
 * Lesbares PDF/A aus den Rechnungsdaten rendern (ohne eingebettetes XML) –
 * für die XRechnung-Ablage im Monitoring, damit dort auch eine PDF verlinkt ist.
 */
async function _renderReadablePdf(data, totals) {
  if (typeof buildInvoicePdf !== 'function') return null;
  let pdf = await buildInvoicePdf(_pdfDaten(data, totals));
  if (typeof makeReadablePdfA3 === 'function') {
    try { pdf = await makeReadablePdfA3(pdf); } catch (e) { console.warn('PDF/A-Finalisierung übersprungen:', e.message); }
  }
  return pdf;
}

/** #7: SHA-256 des Quell-PDF (Hex) für den Prüfpfad. */
async function _sha256Hex(bytes) {
  if (!bytes || !(crypto && crypto.subtle)) return '';
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** #7: Diff kritischer Felder zwischen extrahiertem Stand und finalem Formular. */
function _manualChanges(data) {
  const snap = _extractedSnapshot;
  if (!snap) return [];
  const fields = [
    ['iban', 'IBAN'], ['bic', 'BIC'], ['verkaeufer', 'Rechnungssteller'],
    ['verkaeufervat', 'USt-IdNr. Steller'], ['verkaeufersteuernr', 'Steuernummer'],
    ['registernr', 'Registernr.'], ['kaeufer', 'Empfänger'],
    ['kaeufervat', 'USt-IdNr. Empfänger'], ['rechnungsnummer', 'Rechnungsnummer'],
  ];
  const out = [];
  for (const [k, label] of fields) {
    const a = String(snap[k] || '').trim();
    const b = String(data[k] || '').trim();
    if (a !== b && (a || b)) out.push({ feld: label, von: a, zu: b });
  }
  return out;
}

/** #7: Prüfpfad-Objekt zusammenstellen (Hash, manuelle Änderungen, Prüfer). */
async function _buildAudit(data) {
  let hash = '';
  try { if (uploadedPdfBytes) hash = await _sha256Hex(uploadedPdfBytes); } catch (e) { /* egal */ }
  const user = (typeof getAuthUser === 'function' && getAuthUser()) ? getAuthUser() : null;
  const changes = _manualChanges(data);
  return {
    quellPdfName:        uploadedFileName || '',
    quellPdfHash:        hash,
    quellViaOcr:         !!_sourceViaOcr,
    stammdatenEntsperrt: false,   // seit 11.11.2026 nicht mehr möglich, Spalte bleibt für ältere Einträge
    manuelleAenderungen: changes,
    geprueftVon:         user ? (user.username || user.name || '') : '',
    geprueftAm:          new Date().toISOString(),
  };
}

/* ── UI Helpers ── */
function showLoading(visible, msg = 'Verarbeitung...') {
  const overlay = document.getElementById('loading-overlay');
  const text = document.getElementById('loading-text');
  if (text) text.textContent = msg;
  overlay.style.display = visible ? 'flex' : 'none';
}

/** Meldung unten rechts. aktion = { text, klick } fügt einen Knopf an, die Meldung bleibt dann länger stehen. */
/**
 * Meldung unten rechts. type: success, info, warn oder error. Fehler bleiben stehen, bis man sie
 * wegklickt. Die anderen bleiben je nach Länge stehen (toastDauer), mit Knopf mindestens 15 s.
 */
function showToast(message, type = 'info', aktion) {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  if (type === 'error' || type === 'warn') toast.setAttribute('role', 'alert');
  const icons = { success: '✅', error: '❌', info: 'ℹ️', warn: '⚠️' };
  // Meldungen enthalten oft Fehlertexte von außen: nur als Text einsetzen
  const icon = document.createElement('span'); icon.className = 'toast-icon'; icon.textContent = icons[type] || 'ℹ️';
  const text = document.createElement('span'); text.textContent = message;
  toast.append(icon, text);
  if (aktion && aktion.text && typeof aktion.klick === 'function') {
    const knopf = document.createElement('button');
    knopf.type = 'button';
    knopf.className = 'btn btn-secondary btn-sm toast-aktion';
    knopf.textContent = aktion.text;
    knopf.addEventListener('click', () => { aktion.klick(); toast.remove(); });
    toast.append(knopf);
  }
  const zu = document.createElement('button');
  zu.type = 'button';
  zu.className = 'toast-zu';
  zu.setAttribute('aria-label', 'Meldung schließen');
  zu.textContent = '✕';
  zu.addEventListener('click', () => toast.remove());
  toast.append(zu);
  container.appendChild(toast);
  const dauer = toastDauer(message, type, !!aktion);
  if (!dauer) return;
  setTimeout(() => {
    toast.classList.add('fade-out');
    toast.addEventListener('animationend', () => toast.remove());
  }, dauer);
}

/** Anzeigedauer in ms: 0 = bleibt (Fehler). Sonst 4 s plus 1 s je angefangene 60 Zeichen. */
function toastDauer(message, type, mitKnopf) {
  if (type === 'error') return 0;
  const nachLaenge = 4000 + Math.ceil(String(message || '').length / 60) * 1000;
  return Math.max(nachLaenge, mitKnopf ? 15000 : 4000);
}

function formatDE(n) {
  return parseFloat(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escHTML(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
