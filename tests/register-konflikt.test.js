// node tests/register-konflikt.test.js
// Lieferantenregister: Mehrere speichern gleichzeitig (js/umsatzgrenze.js, js/rechnungsdaten.js).
// Anlass 15.12.2026: „Daten prüfen“ brach mit 412 ab, weil zwei in derselben Sekunde speicherten
// und es nur einen neuen Versuch ohne Pause gab.
const assert = require('assert');
const ug = require('../js/umsatzgrenze.js');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

/** SharePoint im Kleinen: eine Datei mit eTag, dazu die Rechnung. fremd(n) läuft vor jedem PUT. */
function sharepoint(fremd) {
  const s = { daten: { version: 1, lieferanten: {}, rechnungen: {} }, v: 1, puts: 0, patches: 0, zugleich: 0, hoechstens: 0, status: 412 };
  const antwort = (status, j) => ({ ok: status < 300, status, json: async () => j, text: async () => JSON.stringify(j) });
  global.fetch = async (url, opt) => {
    const o = opt || {};
    if (o.method === 'PATCH') { s.patches++; return antwort(200, {}); }
    if (o.method === 'PUT') {
      s.puts++; s.zugleich++; s.hoechstens = Math.max(s.hoechstens, s.zugleich);
      await new Promise(w => setTimeout(w, 1));
      s.zugleich--;
      if (fremd && fremd(s.puts, s)) { s.daten.rechnungen['fremd' + s.puts] = { von: 'andere' }; s.v++; }
      if (o.headers['If-Match'] !== 'e' + s.v) return antwort(s.status, { error: { code: 'notAllowed', message: 'ETag does not match' } });
      s.daten = JSON.parse(Buffer.from(o.body).toString('utf8')); s.v++;
      return antwort(200, { id: 'reg', eTag: 'e' + s.v });
    }
    if (/\/content$/.test(url)) return antwort(200, JSON.parse(JSON.stringify(s.daten)));
    return antwort(200, { id: 'reg', eTag: 'e' + s.v });
  };
  Object.assign(ug._ug, { siteId: 'site', itemId: 'reg', eTag: 'e1', daten: { version: 1, lieferanten: {}, rechnungen: {} } });
  return s;
}

(async () => {
  global.SP = { graphBase: 'https://graph.test', scopes: [] };
  global.acquireToken = async () => 'token';
  global.getAuthUser = () => ({ username: 'test@dihag.com', name: 'Test' });
  ug.UG.konfliktPause = 1;
  const r = { richtung: 'Eingang', werk: 'MEG', baseKey: 'AR 1', nummer: '1', steller: 'Muster Modellbau GmbH', ustid: '', format: 'PDF', listId: 'L', itemId: '7' };
  const key = ug.ugRechnungKey(r);

  // 1) Drei Konflikte hintereinander: am Ende steht alles im Register, auch das der anderen
  let s = sharepoint(i => i <= 3);
  await ug.ugBestaetigen(r, 'Muster Modellbau GmbH', { daten: { felder: ['netto'] } });
  ok(s.puts === 4, 'nach drei Konflikten im vierten Versuch gespeichert');
  ok(s.daten.rechnungen.fremd1 && s.daten.rechnungen.fremd2 && s.daten.rechnungen.fremd3, 'Einträge der anderen bleiben');
  ok(s.daten.rechnungen[key].lieferant === ug.ugKey('Muster Modellbau GmbH') && s.daten.rechnungen[key].daten.felder[0] === 'netto'
    && s.daten.rechnungen[key].daten.vonName === 'Test' && !!s.daten.rechnungen[key].daten.am, 'bestätigt und geprüft in einem Schreibvorgang');

  // 2) Datei gerade gesperrt (423) zählt auch als Konflikt
  s = sharepoint(i => i === 1); s.status = 423;
  await ug.ugRechnungSetzen(r, 'geprueft', {});
  ok(s.puts === 2 && s.daten.rechnungen[key].geprueft, 'gesperrte Datei: neuer Versuch');

  // 3) Zwei schnelle Klicks im selben Fenster laufen nacheinander, ohne Konflikt
  s = sharepoint();
  await Promise.all([ug.ugRechnungSetzen(r, 'geprueft', {}), ug.ugRechnungSetzen(Object.assign({}, r, { baseKey: 'AR 2' }), 'geprueft', {})]);
  ok(s.puts === 2 && s.hoechstens === 1 && Object.keys(s.daten.rechnungen).length === 2, 'nacheinander, beide gespeichert');

  // 4) Dauerkonflikt: hört auf, verständliche Meldung, der nächste Klick geht wieder
  s = sharepoint(() => true);
  let fehler = '';
  try { await ug.ugRechnungSetzen(r, 'geprueft', {}); } catch (e) { fehler = e.message; }
  ok(s.puts === ug.UG.konfliktVersuche, 'begrenzte Zahl von Versuchen');
  ok(/noch einmal speichern/.test(fehler) && !/412|ETag|\{/.test(fehler), 'Meldung ohne Fehlercode: ' + fehler);
  s = sharepoint();
  await ug.ugRechnungSetzen(r, 'geprueft', {});
  ok(s.puts === 1, 'nach einem Fehler hängt die Reihe nicht');

  // 4b) Vermerk einer anderen Person, den die eigene Seite noch nicht kennt, bleibt stehen. Anlass 18.12.2026:
  // Die zweite Person klickte auf einer alten Ansicht „Als geprüft markieren“ und ersetzte die erste Prüfung.
  const person = x => { global.getAuthUser = () => ({ username: x + '@example.org', name: x }); };
  const vermerk = (x, am) => ({ am: am || '2026-12-18T08:35:39.297Z', von: x + '@example.org', vonName: x });
  const versuch = async (feld, wert) => { try { await ug.ugRechnungSetzen(r, feld, wert); return ''; } catch (e) { return e.message; } };
  const andereSchreiben = zu => (i, x) => { if (i === 1) { x.daten.rechnungen[key] = zu; } return i === 1; };
  person('Dora');
  s = sharepoint(andereSchreiben({ geprueft: vermerk('Uwe') }));
  fehler = await versuch('geprueft', {});
  ok(s.daten.rechnungen[key].geprueft.vonName === 'Uwe', 'erste Prüfung bleibt: ' + s.daten.rechnungen[key].geprueft.vonName);
  ok(/Uwe.*schon.*geprüft.*bleibt/.test(fehler), 'Meldung nennt die Person: ' + fehler);
  ok(ug.ugGeprueft(r).vonName === 'Uwe', 'die Anzeige kennt jetzt die erste Prüfung');
  ok(await versuch('geprueft2', {}) === '' && s.daten.rechnungen[key].geprueft.vonName === 'Uwe' && s.daten.rechnungen[key].geprueft2.vonName === 'Dora', 'danach zählt der Klick als zweite Prüfung');
  // Zweite Prüfung: andere Person auch nach dem neuen Stand, und nur, wenn es die erste noch gibt
  s = sharepoint(andereSchreiben({ geprueft: vermerk('Dora') })); ug._ug.daten.rechnungen[key] = { geprueft: vermerk('Uwe') };
  ok(/andere Person/.test(await versuch('geprueft2', {})) && !s.daten.rechnungen[key].geprueft2, 'erste Prüfung inzwischen von derselben Person');
  s = sharepoint(andereSchreiben({ lieferant: 'x' })); ug._ug.daten.rechnungen[key] = { geprueft: vermerk('Uwe') };
  ok(/zurückgenommen/.test(await versuch('geprueft2', {})) && !s.daten.rechnungen[key].geprueft2, 'erste Prüfung inzwischen zurückgenommen');
  // Zurücknehmen trifft nur den Vermerk, den man gesehen hat, und die erste Prüfung nicht unter der zweiten weg
  s = sharepoint(andereSchreiben({ geprueft: vermerk('Uwe', '2026-12-18T09:00:00.000Z') })); ug._ug.daten.rechnungen[key] = { geprueft: vermerk('Dora') };
  ok(/Uwe/.test(await versuch('geprueft', null)) && s.daten.rechnungen[key].geprueft, 'neuerer Vermerk bleibt');
  s = sharepoint(andereSchreiben({ geprueft: vermerk('Dora'), geprueft2: vermerk('Uwe') })); ug._ug.daten.rechnungen[key] = { geprueft: vermerk('Dora') };
  ok(/zweite Prüfung/.test(await versuch('geprueft', null)) && s.daten.rechnungen[key].geprueft, 'erste bleibt, solange es die zweite gibt');
  // Eigener Vermerk: zurücknehmen geht wie bisher, auch nach einem Konflikt
  s = sharepoint(andereSchreiben({ geprueft: vermerk('Dora') })); ug._ug.daten.rechnungen[key] = { geprueft: vermerk('Dora') };
  ok(await versuch('geprueft', null) === '' && !s.daten.rechnungen[key], 'eigenen Vermerk zurücknehmen');
  person('Test');

  // 5) Dialog „Daten prüfen“: Rechnung gespeichert, Register nicht
  Object.assign(global, { ugMitXml: ug.ugMitXml, ugRechnungKey: ug.ugRechnungKey, ugBestaetigen: ug.ugBestaetigen,
    ugRechnungSetzen: ug.ugRechnungSetzen, ugLieferantFuer: ug.ugLieferantFuer, _ug: ug._ug });
  const RD = require('../js/rechnungsdaten.js');
  const alt = RD.rdWerte(r);
  const felder = {}; for (const k of Object.keys(RD.RD_SPALTEN)) felder[k] = { value: alt[k] == null ? '' : String(alt[k]) };
  Object.assign(felder.datum, { value: '2026-12-14' });
  const meldung = { textContent: '', className: '' };
  const knoepfe = [{ disabled: false }, { disabled: false }];
  let zu = 0, gezeichnet = 0;
  const dlg = { innerHTML: '', close: () => { zu++; }, showModal() {},
    querySelector: q => (q.startsWith('#rd-') ? felder[q.slice(4)] : { addEventListener() {} }),
    querySelectorAll: q => (/ug-aktionen/.test(q) ? knoepfe : []) };
  global.document = { getElementById: id => (id === 'rd-dialog' ? dlg : id === 'rd-meldung' ? meldung : null) };
  s = sharepoint(() => true);
  RD.rdDialogOeffnen(r, () => { gezeichnet++; });
  await RD._rdSpeichern();
  ok(s.patches === 1 && zu === 0 && gezeichnet === 1, 'Dialog bleibt offen, Tabelle zeigt die gespeicherten Werte');
  ok(/an der Rechnung gespeichert.*noch nicht als geprüft.*noch einmal speichern/.test(meldung.textContent), 'Meldung: ' + meldung.textContent);
  ok(knoepfe.every(k => !k.disabled), 'Speichern geht noch einmal');
  s = sharepoint(i => i === 1);
  await RD._rdSpeichern();
  ok(zu === 1 && s.puts === 2 && s.daten.rechnungen[key].daten.felder.includes('datum'), 'zweiter Klick: geprüft, Dialog zu');

  // 6) Fehler an der Rechnung selbst: kein Hinweis, dass etwas gespeichert wäre
  const bisher = global.fetch;
  global.fetch = async (u, o) => ((o || {}).method === 'PATCH' ? { ok: false, status: 403, text: async () => '' } : bisher(u, o));
  RD.rdDialogOeffnen(Object.assign({}, r, { datum: '' }), () => {});
  await RD._rdSpeichern();
  ok(/Keine Schreibrechte/.test(meldung.textContent) && !/gespeichert,/.test(meldung.textContent), 'nichts gespeichert, nichts behauptet');

  console.log(`register-konflikt: ${n} Pruefungen gruen`);
})().catch(e => { console.error(e); process.exit(1); });
