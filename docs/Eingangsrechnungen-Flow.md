# Eingangsrechnungen – geprüft in die Werk-Listen

Eingehende Rechnungen kommen **pro Werk über eine eigene E-Mail-Adresse** rein
(z. B. `rechnung-wgc@…`, `rechnung-shb@…`). Damit ist die **Trennung nach Werk schon
gegeben** – das Werk steht beim Eingang fest, es muss nicht erst aus der Rechnung
erraten werden. Jede Rechnung wird beim Eingang **geprüft und klassifiziert** und
landet direkt in der Eingangsliste ihres Werks `ERAR_<Werk>`.

```
E-Mail an rechnung-WGC@…  ─┐
E-Mail an rechnung-SHB@…  ─┤   Werk ist HIER schon bekannt (Postfach / Adresse)
                           ▼
   Power Automate ruft  POST /api/intake?werk=<Werk>
        • klassifiziert: zugferd | xrechnung-xml | pdf-ohne-xml
        • validiert:     KoSIT (+ vollständiger Bericht) + veraPDF
        • Gegenprobe:    Werk aus dem Empfänger (werkMismatch = mögliche Fehlleitung)
        • liefert:       Kopfdaten, XML, lesbares PDF/A (base64), KoSIT-Bericht
                           ▼
   direkt in ERAR_<Werk>  — Original + XML + lesbares PDF + KoSIT-Bericht + Spalten
```

Die Käufer-Erkennung (`src/werk.js`) ist damit **nicht** mehr der Router, sondern nur
noch die **Absicherung**: Passt der Rechnungsempfänger nicht zum Postfach-Werk, meldet
die API `werkMismatch = true` → im Flow als Prüf-Hinweis kennzeichnen.

> **Zentrale `Rechnungseingang`-Bibliothek ist damit optional** – nur noch als
> Auffangkorb sinnvoll (z. B. eine allgemeine Rechnungs-Adresse, die keinem Werk
> zugeordnet ist). Wer sie nicht braucht: Provisioning mit `-OhneEingangsstufe`.

---

## Voraussetzungen (einmalig)

1. **Provisionierung** (legt die neuen Spalten `Klassifizierung`, `LesbarPdfUrl`,
   `KoSITBerichtUrl` an, **indiziert `Created`** — nötig fürs Neueste-zuerst-Laden im
   Monitoring jenseits von 5.000 Items/Bibliothek; `Rechnungseingang` nur, wenn gewünscht):
   ```powershell
   .\provision-rechnungsmonitoring.ps1 `
       -SiteUrl https://dihag.sharepoint.com/sites/Rechnungsmonitoring `
       -ClientId <ClientId der PnP-App>
   # ohne den zentralen Auffangkorb:  ... -OhneEingangsstufe
   ```

2. **API neu deployen**, damit `/api/intake` live ist:
   ```bash
   cd api && npm run sync && func azure functionapp publish <function-app>
   ```
   App-Einstellungen `KOSIT_DAEMON_URL` und `VERAPDF_URL` sind bereits gesetzt.

3. **Funktions-Key** für `/api/intake` (Portal → Function App → App keys). Nur als
   `?code=<KEY>` in der Flow-URL, nicht im Klartext teilen.

---

## `/api/intake` – Vertrag

`POST /api/intake?code=<KEY>&werk=<Werk>` · Body = die rohe Datei (ZUGFeRD-PDF,
XRechnung-XML oder normales PDF). `werk` = das Kürzel aus dem Postfach (optional;
fehlt es, wird das Werk aus dem Empfänger abgeleitet). Antwort = JSON:

| Feld | Bedeutung |
|------|-----------|
| `klassifizierung` | `zugferd` \| `xrechnung-xml` \| `pdf-ohne-xml` |
| `werk` | das maßgebliche Werk (Postfach-Hinweis `?werk=`, sonst erkannt) |
| `werkErkannt` | aus dem Rechnungs**empfänger** abgeleitet (Gegenprobe) |
| `werkMismatch` | `true`, wenn `?werk=` ≠ `werkErkannt` → mögliche Fehlleitung |
| `konform` / `konformLabel` | KoSIT-Urteil `gruen`/`gelb`/`rot` bzw. `Ungeprueft` |
| `accepted`, `errorCount`, `warningCount`, `meldungen[]` | KoSIT-Details |
| `meldungenText` | alle KoSIT-Befunde als **fertiger Text** (kein Array-Join im Flow nötig) |
| `hinweis` | **Ein-Satz-Klartext**, *warum* nicht konform (häufigste Ursache zuerst) → in `ValidierungsMeldung` schreiben. Höchstens **255 Zeichen**, passt also auch in eine Spalte „Eine Textzeile“. Längere Hinweise kürzt die API am Satzende und hängt „…“ an. |
| `hinweisLang` | derselbe Hinweis ungekürzt, für Spalten mit mehreren Textzeilen |
| `profilFallback` | gesetzt, wenn gegen **EN16931** statt XRechnung geprüft (Factur-X/ZUGFeRD BASIC/EXTENDED) |
| `bericht` | **vollständiger KoSIT-Prüfbericht** (String) → archivieren |
| `pdfa` | veraPDF-Ergebnis der PDF/A-Hülle (nur bei PDF-Eingang) |
| `daten` | `nummer, datum, faelligkeit, steller, stellerVat, empfaenger, netto, mwst, brutto, waehrung, leitwegid, bestellnummer, lieferscheinnummer, …`. Nennt die XML bereits gezahlte Beträge (BT-113, etwa eine Schlussrechnung nach Abschlägen), sind `netto`, `mwst` und `brutto` seit 10.12.2026 die Restbeträge: `brutto` ist der fällige Betrag (BT-115), die Steuer anteilig. Die Gesamtbeträge stehen in `gesamtNetto`, `gesamtMwst`, `gesamtBrutto`, dazu `gezahlt` und ein Hinweis („Abschläge abgezogen: …“). Der Abgleich mit dem Sichtbild akzeptiert Rest- oder Gesamtbeträge (`api/src/restbetrag.js`). |
| `dateibasis` | **dublettensicherer Dateiname‑Baustein** `<Nummer>_<StellerVat>` (bereinigt). Als Dateiname verwenden → gleiche Nummer verschiedener Lieferanten kollidiert nicht; existiert die Datei schon = echte Dublette. |
| `xml` | extrahierte (ZUGFeRD) bzw. empfangene E-Rechnungs-XML; `null` bei `pdf-ohne-xml` |
| `lesbarPdfBase64` | das aus der XML gerenderte, lesbare PDF/A (base64). Immer bei `xrechnung-xml`. Bei ZUGFeRD mit Formatmangel als Ersatz-PDF (`konvertiertesPdf: true`), bei ZUGFeRD mit Warnungen (gelb) als Ansicht der bindenden XML für die Prüfung unter Vorbehalt (`konvertiertesPdf: false`). Sonst `null`, das Original-PDF ist dann die lesbare Fassung. |

> **Factur-X/ZUGFeRD-Profil-Fallback:** BASIC (`#compliant#`) und EXTENDED
> (`#conformant#`) sind keine XRechnung – die KoSIT-XRechnung-Konfig kennt dafür kein
> Szenario. Die API schreibt solche Profil-IDs **vorab** auf reines
> `urn:cen.eu:en16931:2017` um und prüft **einmal** gegen EN16931 (`profilFallback`
> gesetzt); ohne den Fix käme sonst „Dokumenttyp unbekannt". **MINIMUM/BASIC-WL**
> (ohne Positionsdaten) werden nicht umgeschrieben und im `hinweis` als „keine
> vollständige E-Rechnung" benannt.

Schneller Test (PowerShell):
```powershell
curl.exe -s -X POST "https://<function-app>.azurewebsites.net/api/intake?code=<KEY>&werk=WGC" `
  --data-binary "@C:\pfad\zur\rechnung.pdf" | ConvertFrom-Json |
  Format-List klassifizierung,werk,werkErkannt,werkMismatch,konform
```

---

## Power-Automate-Flow (pro Werk)

Je Werk ein Flow (das Werk-Kürzel ist im Flow fest), oder **ein** Flow, der das Werk
aus der Empfänger-Adresse ableitet. Ablauf:

1. **Trigger** *Wenn eine neue E-Mail eintrifft (V3)* auf dem Werks-Postfach
   (Shared Mailbox), Filter: **hat Anlagen** = ja, nur `.pdf`/`.xml`.

2. **Für jede Anlage** (`Apply to each` über `Anlagen`):

   a. **HTTP – POST an `/api/intake`**
      - URI `https://<function-app>.azurewebsites.net/api/intake?code=<KEY>&werk=WGC`
        (`WGC` = das Werk dieses Postfachs; bei einem gemeinsamen Flow dynamisch aus
        der Empfängeradresse)
      - Header `Content-Type: application/octet-stream`
      - Body = **Anlageninhalt**
      - **Kein** „Chunked"/`transferMode` (Azure Functions kann das nicht → sonst 400).

   b. **Dateiname festlegen, nichts überschreiben.** `dateibasis` = `<Nummer>_<StellerVat>`
      (bereinigt), damit kollidieren zwei Lieferanten mit derselben Nummer nicht. Bei einer
      PDF ohne E-Rechnung ist `dateibasis` leer, dann gilt der Name des Anhangs. Kommt
      dieselbe Rechnung ein zweites Mal (oder zwei Lieferanten schicken „Rechnung.pdf“), ist
      der Name schon belegt, und *Datei erstellen* würde die alte Datei ersetzen. Deshalb vier
      Schritte vor dem Ablegen:

      | Schritt | Aktion | Inhalt |
      |---|---|---|
      | `stamm` | Verfassen | `if(empty(coalesce(body('HTTP')?['dateibasis'],'')), substring(items('Für_jede_Anlage')?['name'], 0, lastIndexOf(items('Für_jede_Anlage')?['name'], '.')), body('HTTP')?['dateibasis'])` |
      | `endung` | Verfassen | `if(empty(coalesce(body('HTTP')?['dateibasis'],'')), last(split(items('Für_jede_Anlage')?['name'], '.')), if(equals(body('HTTP')?['quelle'],'PDF'),'pdf','xml'))` |
      | `Vorhandene_Datei` | SharePoint: *Dateien abrufen (nur Eigenschaften)*, Bibliothek `ERAR_<Werk>`, Anzahl `1` | Filterabfrage: `FileLeafRef eq '@{replace(concat(outputs('stamm'), '.', outputs('endung')), '''', '''''')}'` |
      | `basis` | Verfassen | `if(empty(body('Vorhandene_Datei')?['value']), outputs('stamm'), concat(outputs('stamm'), '_', formatDateTime(utcNow(), 'yyyyMMddHHmmss')))` |

      In `E-R-Rechnung_WGC` heißen die Schritte `HTTP_1` und `Auf_alle_anwenden_2` statt `HTTP` und
      `Für_jede_Anlage`.

      Alle Dateien der Rechnung (Schritte c und d) heißen danach `@{outputs('basis')}…`, auch die
      Sidecars, sonst ersetzt das lesbare PDF der zweiten Rechnung das der ersten. Das
      Monitoring erkennt den Zeitstempel, zeigt die Nummer ohne ihn und kennzeichnet beide
      Einträge als Dublette, mit Inhaltsvergleich (gleiche Datei oder anderer Inhalt).

   c. **Original in `ERAR_<Werk>` ablegen** – *Datei erstellen*
      - Ordnerpfad: `ERAR_WGC` (bzw. `concat('ERAR_', <werk>)` beim gemeinsamen Flow)
      - Dateiname: `@{outputs('basis')}.@{outputs('endung')}`
      - Dateiinhalt: Anlageninhalt → merkt sich die **ItemId** für Schritt e.

   d. **Sidecars** in dieselbe `ERAR_<Werk>` (nur wenn vorhanden; Basis = derselbe Name wie in c):
      - **XML:** `body('HTTP')?['xml']` → `@{outputs('basis')}.xml`
      - **Lesbares PDF:** `base64ToBinary(body('HTTP')?['lesbarPdfBase64'])` → `@{outputs('basis')}_lesbar.pdf`
      - **KoSIT-Bericht:** `body('HTTP')?['bericht']` → `@{outputs('basis')}_KoSIT-Bericht.xml`

   e. **Dateieigenschaften aktualisieren** (am in c erstellten Element):
      | Spalte | Wert |
      |--------|------|
      | `Title` | `body('HTTP')?['daten']?['nummer']` |
      | `Klassifizierung` | Mapping aus `klassifizierung` (zugferd→ZUGFeRD (PDF+XML), xrechnung-xml→XRechnung (XML), pdf-ohne-xml→PDF ohne E-Rechnung) |
      | `Format` | zugferd→ZUGFeRD · xrechnung-xml→XRechnung · pdf-ohne-xml→PDF |
      | `Richtung` | `Eingang` |
      | `Gesellschaft` | `body('HTTP')?['werk']` |
      | `Rechnungssteller` / `Rechnungsempfaenger` | `daten.steller` / `daten.empfaenger` |
      | `RechnungsstellerUStID` | `daten.stellerVat` (USt-IdNr. des Lieferanten, BT-31). **Nicht** `daten.steller`, das ist der Name. |
      | `Rechnungsdatum` / `Faelligkeitsdatum` | `daten.datum` / `daten.faelligkeit` |
      | `Netto-/MwSt-/Bruttobetrag`, `Waehrung` | aus `daten` |
      | `Bestellnummer` / `Lieferscheinnummer` / `Kaeuferreferenz` | `daten.bestellnummer` / `…lieferscheinnummer` / `…leitwegid` |
      | `Konformitaet` | `body('HTTP')?['konformLabel']` |
      | `ValidierungsMeldung` | `body('HTTP')?['hinweis']` (fertiger Klartext-Satz, höchstens 255 Zeichen). **Nicht** `join(meldungen)`, das ergäbe „[object Object]". Ist die Spalte mehrzeilig, geht auch `hinweisLang` (ungekürzt) oder `meldungenText` (alle Befunde). |
      | `PDFAStatus` | aus `pdfa.konform`: ok→`PDF/A-3b ok` · fehler→`PDF/A Fehler` · xml→`n/a (nur XML)` · sonst `Ungeprueft` |
      | `KoSITBerichtUrl` / `LesbarPdfUrl` | WebUrl der Sidecars aus Schritt d |
      | `Verarbeitungsstatus` | `if(equals(body('HTTP')?['konform'],'rot'),'Fehler','Validiert')`. War der Prüfdienst nicht erreichbar (`pruefungOffen`), steht hier ebenfalls „Validiert“, aber `Buchung` ist „unter_vorbehalt“ und `ValidierungsMeldung` beginnt mit „Prüfung nicht gelaufen“. Das Monitoring zählt die Rechnung dann unter „Fehler / rot“. |

   > **Dubletten kennzeichnet das Monitoring** (`monitoring.js`, `_monMarkDupes`): gleiche
   > Rechnungsnummer beim selben Lieferanten = „⚠ Dublette“ und KPI-Kachel, dazu der
   > Vergleich der Prüfsummen. Der Flow sorgt mit Schritt b nur dafür, dass beide Dateien
   > erhalten bleiben.
   >
   > **Title bei XML-Dateien:** SharePoint setzt den Title einer `.xml`-Datei selbst auf den
   > Dateinamen, die Nummer aus Schritt e hält dort nicht. Das Monitoring nimmt dann den Title
   > des Original- oder lesbaren PDFs oder leitet die Nummer aus dem Dateinamen ab. Wer die
   > Nummer bei XRechnungen sicher im Feld haben will, setzt in den Eigenschaften des
   > lesbaren PDFs zusätzlich `Title` = `body('HTTP')?['daten']?['nummer']`.

   f. **Fehlleitung prüfen** – Bedingung `body('HTTP')?['werkMismatch']` = `true`:
      → `Fehlermeldung` = „Empfänger (@{body('HTTP')?['werkErkannt']}) ≠ Postfach-Werk
      – bitte Zuordnung prüfen" und ggf. `Verarbeitungsstatus = Fehler`. Die Datei
      bleibt im Werk, wird aber im Dashboard als Fehler sichtbar.

### Wiederholung beim Ablegen (seit 22.12.2026)

SharePoint lehnt „Datei erstellen“ oder „Dateieigenschaften aktualisieren“ selten mit HTTP 400 ab
(„Bitte versuchen Sie es erneut“, „Die Datei wurde … bearbeitet“, „Kann Datei nicht öffnen“). Die
eingebaute Wiederholung von Power Automate greift nur bei 408, 429 und 5xx. Am 21.12.2026 lagen so
zwei Rechnungen ohne Daten im Monitoring, eine fehlte ganz. Seitdem hat jeder dieser Schritte `X` in
allen Eingangs-Flows und im MEG-Ausgang vier Begleiter:

| Schritt | läuft nach | tut |
|---|---|---|
| `X_Pause_1` | `X` gescheitert oder Zeitablauf | wartet 20 Sekunden |
| `X_Versuch_2` | `X_Pause_1` | dasselbe wie `X` |
| `X_Pause_2` | `X_Versuch_2` gescheitert oder Zeitablauf | wartet 1 Minute |
| `X_Versuch_3` | `X_Pause_2` | dasselbe wie `X` |
| `X_ok` | `X_Versuch_3` erfolgreich oder übersprungen, dazu die alten Vorgänger von `X` | `coalesce` der Ausgaben, der erste erfolgreiche Versuch |

Die Folgeschritte hängen an `X_ok` und lesen `outputs('X_ok')?['ItemId']` statt
`outputs('X')?['body/ItemId']`. Scheitern alle drei Versuche, wird `X_ok` übersprungen und der Lauf
endet als Fehler wie vorher. Beide Schritte lassen sich gefahrlos wiederholen, die Datei wird unter
demselben Namen überschrieben. Bei einem Fehler in den Daten hilft die Wiederholung nicht. Am
21.12.2026 war das ein Fälligkeitsdatum 0001-01-01, seitdem liest `js/xmlinvoice.js` ein Datum vor
1900 als fehlend. Wer einen dieser Flows im Designer ändert, legt neue Ablageschritte nach demselben
Muster an.

---

## S/MIME-signierte Mails (seit 11.11.2026)

Bei einer S/MIME-signierten Mail liefert der Outlook-Auslöser nur einen Anhang `smime.p7m`. Die
PDFs und XMLs stecken darin. Bis zum 11.11.2026 fand die Anhangschleife deshalb nichts und legte
nichts ab, ohne Fehler. Allein von September bis Anfang November waren das rund 90 Mails in sechs
Postfächern. Nachgeholt wurden sie nicht, die Mails liegen weiter in den Postfächern.

Seitdem steht vor der Anhangschleife jedes Eingangs-Flows:

1. `SMIME_Anhaenge`: Variable `Anhaenge` mit den Anhängen aus dem Auslöser.
2. `SMIME_filtern`: Anhänge mit `.p7m`, `multipart/signed` oder `pkcs7-mime`.
3. `SMIME_pruefen`: Gibt es welche, schickt `SMIME_auspacken` die Anhänge an `/api/smime`, und
   `SMIME_uebernehmen` ersetzt `Anhaenge` durch das Ergebnis.
4. Die Anhangschleife läuft über `variables('Anhaenge')`.

`/api/smime` (`api/src/smime.js`) packt beide Formen aus: `multipart/signed` (Signatur getrennt,
der Normalfall) und `application/pkcs7-mime` mit signed-data (Signatur umschließt den Inhalt). Die
Signatur prüft es nicht. Eine verschlüsselte Mail lässt sich ohne Schlüssel nicht öffnen: Der
Aufruf antwortet mit 422, und der Lauf endet sichtbar als Fehler. Bei DSO packt `/api/postfach`
die Mail schon beim Abholen aus.

## Behandlung der drei Fälle

| Eingang | XML | Lesbares PDF | KoSIT | veraPDF | Klassifizierung |
|--------|-----|--------------|-------|---------|-----------------|
| **ZUGFeRD-PDF** | aus PDF extrahiert (Sidecar) | Original-PDF, zusätzlich aus der XML gerendert bei Formatmangel oder gelb | ja (+ Bericht) | ja (PDF/A-3b) | ZUGFeRD (PDF+XML) |
| **XRechnung-XML** | die empfangene XML | gerendert aus XML (`lesbarPdfBase64`) | ja (+ Bericht) | – | XRechnung (XML) |
| **Normales PDF** | – | Original-PDF | – (`Ungeprueft`) | ja (nur PDF/A-Info) | PDF ohne E-Rechnung |

**Normales PDF:** wird erkannt, gekennzeichnet und archiviert, aber **nicht**
automatisch in eine XRechnung umgewandelt (zuverlässige Auto-Konvertierung beliebiger
Lieferanten-Layouts ist nicht seriös leistbar). Bei Bedarf manuell in der E-Rechnung-App
umwandeln. Eine automatische OCR-Konvertierung wäre ein eigener, größerer Ausbau. Die
Kopfdaten liest der Prüfdienst trotzdem aus (Lieferant, USt-IdNr., Nummer, Datum, Fälligkeit,
Netto, Brutto), bei Scans über den OCR-Dienst (`OCR_URL`, [`ocr-service/`](../ocr-service/README.md)).
Der Flow schreibt sie wie bei einer E-Rechnung aus `daten` in die Spalten, er braucht dafür
keine eigenen Schritte. `datenQuelle` sagt, woher sie stammen (`pdf-text` oder `ocr`).

Was sich aus dem Text sicher lesen lässt, liefert der Prüfdienst trotzdem in `daten`:
Lieferant (`steller`), USt-IdNr. (`stellerVat`), Rechnungsnummer und -datum
(`datenQuelle = 'pdf-text'`, Logik in `js/lieferant.js`). Unsichere Felder bleiben `null`,
der Flow schreibt sie also wie bisher leer. Den Betrag aus dem Text gibt es nur im
`hinweis`, weil ein falsch gelesener Kleinbetrag im Monitoring die 800k-Einschätzung
ausblenden würde. `dateibasis` bleibt leer, der Dateiname kommt weiter aus dem Anhang.
`kleinunternehmer = true`, wenn die Rechnung auf § 19 UStG verweist.

Für Kreditor-Mails aus dem Werks-Postfach schreibt jeder Eingangs-Flow zusätzlich den
Absender der Rechnungsmail in die Spalte `AbsenderMail` (Reply-To, sonst Absender: `if(empty(triggerOutputs()?['body/replyTo']), triggerOutputs()?['body/from'], triggerOutputs()?['body/replyTo'])`),
siehe [Kreditor-Mail-Flow.md](Kreditor-Mail-Flow.md).

## Die Flows je Werk: was sich unterscheidet

Bis zur Ablage in `ERAR_<Werk>` laufen alle Flows gleich. Danach übergeben sie
unterschiedlich an die Buchhaltung:

| | WGC, SHB | ZAI, HOL, LEG, EWA |
|---|---|---|
| Flow | `E-R-Rechnung_WGC (nur Monitoring)`, `E-R-Rechnung_SHB (nur Monitoring)` (seit 05.11.2026; davor `E-R-Rechnung_WGC` und `E-R-Rechnung_SHB` mit der alten Liste, ausgeschaltet) | `E-R-Rechnung_ZAI`, `_HOL`, `_LEG`, `_EWA` |
| Postfach | Rechnungspostfach des Werks | je Werk ein eigenes Rechnungspostfach (Adressen nicht im Repo, siehe Flow) |
| Schleifenschutz am Anfang | nicht nötig | Betreff enthält „[ARCHIV]“ = eigene Archiv-Mail: nur in den Ordner `ArchiviertUndGeprueft` (Posteingang) verschieben, nicht verarbeiten |
| Übergabe | keine, die Rechnung liegt mit Prüfergebnis in `ERAR_<Werk>` und erscheint im Monitoring. Bis 05.11.2026: Eintrag in der Eingangsrechnungsliste auf `gruppe_wgc` bzw. `gruppe_shb` mit Anlagen | Archiv-Mail aus dem eigenen Postfach an sich selbst, **je E-Rechnung eine** mit genau einer Datei: der lesbaren PDF aus der XML, sofern der Prüfdienst eine erzeugt (XRechnung, ZUGFeRD mit Formatmangel oder gelb), sonst dem ZUGFeRD-PDF. Weitere PDFs der Eingangsmail kommen seit 19.11.2026 nicht mit. Ohne E-Rechnung schicken HOL, LEG und EWA eine Archiv-Mail mit allen PDFs der Mail, ZAI je PDF eine (vom Admin-Konto). Betreff „[ARCHIV] Rechnung <Nr> — <Lieferant>“ |
| Buchhaltung arbeitet in | dem Monitoring (Bearbeiten, Einschätzung, Genehmigung) | dem Postfachordner `ArchiviertUndGeprueft` (WebVerify: eine Archiv-Mail = ein Vorgang) |

Aufbau in ZAI, HOL, LEG und EWA: oben `Archiv_pruefen` (bei ZAI `Bedingung_4`) mit dem
Verschieben im Ja-Zweig und der Schleife über die Anlagen im Nein-Zweig. Die Archiv-Mail
geht auch bei roten Rechnungen raus, die Originalmail bleibt im Posteingang. Die Ordner-Id
von `ArchiviertUndGeprueft` ist je Postfach eine andere.

**Eine Mail = ein Vorgang, E-Rechnungen getrennt (HOL, LEG, EWA, seit 02.11.2026).** Bis
dahin schickte die Schleife je Anhang eine eigene Archiv-Mail. WebVerify machte daraus je
PDF einen eigenen Vorgang, eine Reisekostenabrechnung mit elf Belegen also elf Vorgänge.
Jetzt gilt: jede E-Rechnung (ZUGFeRD, XRechnung) ein Vorgang, normale PDFs bleiben bei der
Mail.

1. Oben die Variable `ArchivAnhaenge` (Array).
2. `Auf_alle_anwenden_2` läuft **nacheinander** (Parallelität 1). So bleibt die Reihenfolge
   der Mail erhalten, und zwei Anhänge mit gleichem Namen kommen sich bei
   `Vorhandene_Datei` nicht in die Quere.
3. In der Schleife, nach `Bedingung_1`: `Archiv_Anhang_merken` merkt die Datei (`Name`,
   `ContentBytes`: lesbares PDF als `<basis>_lesbar.pdf`, sonst das Original als
   `<basis>.<endung>`; ein lesbares PDF liefert der Prüfdienst bei XRechnung, bei ZUGFeRD mit
   Formatmangel und bei ZUGFeRD gelb, siehe „Lesbare PDF oder Original im Archiv“ unten), dazu `eRechnung` (Klassifizierung zugferd oder xrechnung-xml),
   `nr` (Rechnungsnummer, sonst `basis`), `mitNr` und `titel` „<Nr> — <Lieferant>“.
4. `Dateieigenschaften_aktualisieren` schreibt zusätzlich `MailVorgang` =
   `workflow()?['run']?['name']`. Damit fasst das Monitoring nach derselben Regel zusammen
   (siehe [Rechnungsmonitoring.md](Rechnungsmonitoring.md)).
5. Nach der Schleife (auch wenn ein Anhang gescheitert ist): `Archiv_Sonstige` und
   `Archiv_Sonstige_Dateien` sammeln die normalen PDFs, `Archiv_ERechnungen` die
   E-Rechnungen, `Archiv_Nummern_eindeutig` ihre Nummern ohne Doppelte. Die beiden
   Select-Schritte `Archiv_Sonstige_Dateien` und `Archiv_Rechnung_Dateien` setzen
   `ContentBytes` = `base64ToBinary(item()?['ContentBytes'])`. In der Variable steht die
   Datei als Base64-Text. Geht dieser Text ohne Umwandlung an Outlook, kodiert der Schritt ihn
   ein zweites Mal, und in der Archiv-Mail liegt statt des PDFs Text, den kein Programm
   öffnet (so vom 02.11. 16:05 bis 03.11. 11:05 UTC, 49 Archiv-Mails neu gesendet).
6. `Archiv_je_Rechnung` (nacheinander): je Nummer eine `Archiv_Rechnung_Mail` mit einer Datei
   dieser Nummer (`Archiv_Rechnung_Anhaenge` = `take(body('Archiv_Rechnung_Dateien'), 1)`). Bis zum
   19.11.2026 bekam die erste zusätzlich die normalen PDFs.
7. `Archiv_Sonstige_pruefen`: Gibt es keine E-Rechnung, geht eine `Archiv_Mail_senden` mit
   allen normalen PDFs. Betreff mit der ersten gefundenen Nummer, ohne Nummer
   „ohne Nr — <Betreff der Eingangsmail>“. Bei mehreren Dateien steht „(N Dateien)“ dahinter.
8. Scheitert eine Archiv-Mail (zum Beispiel zu groß für Exchange), schickt die Schleife
   `…_einzeln` je Datei eine Mail wie früher. Lieber getrennte Vorgänge als keine.
9. `Anhang_gescheitert`: War ein Anhang nicht zu verarbeiten oder ist eine Archiv-Mail ganz
   gescheitert, endet der Lauf mit `Terminate` als Fehler, nachdem das Übrige archiviert
   ist. Der Fehler bleibt also im Verlauf sichtbar.

**Keine Anlagen bei E-Rechnungen (alle Werke mit Archiv-Mail, seit 19.11.2026).** Maßgeblich ist
die E-Rechnung, ins Archiv kommt je E-Rechnung genau eine Datei (welche, steht im nächsten Absatz). Bis dahin
bekam die erste E-Rechnung einer Mail die normalen PDFs der Eingangsmail mit, bei ZAI ging jede PDF
als eigene Archiv-Mail raus. Schickte ein Lieferant neben der XRechnung eine PDF-Kopie derselben
Rechnung, lagen im Archiv zwei Fassungen, bei ZAI sogar zwei Vorgänge. Von September bis zum
19.11.2026 betraf das 24 Mails in HOL, LEG, EWA und ZAI und drei bei DSO. Jetzt gilt:

- Je E-Rechnung eine Archiv-Mail mit genau einer Datei. Liegt dieselbe Rechnung als ZUGFeRD-PDF
  und als XML in der Mail, zählt die erste.
- Weitere PDFs (Kopie der Rechnung, Leistungsnachweis, Brief) kommen nicht ins Archiv. Sie bleiben
  in der Eingangsmail und stehen im Monitoring als Anlage an der Rechnung. Der Text der Archiv-Mail
  nennt ihre Zahl.
- Ohne E-Rechnung in der Mail bleibt es wie bisher.

**DSO nimmt die weiteren Belege mit (Denis, 26.11.2026).** Bei DSO hängen die übrigen PDFs der
Eingangsmail an der Archiv-Mail der ersten E-Rechnung, mit `[Anhang]` vor dem ursprünglichen
Dateinamen (`[Anhang]Lieferschein.pdf`). Das gilt für alle weiteren PDFs, auch für eine PDF-Kopie
derselben Rechnung. Die E-Rechnung selbst behält ihren Namen. Mails ohne E-Rechnung bleiben ohne
Kennzeichnung. Ist die Mail zu groß für Exchange, geht je Datei eine eigene Mail raus, auch für die
Anhänge. Andere Dateiarten (Excel, Word) holt der Abholdienst bei DSO nicht.

**Lesbare PDF oder Original im Archiv (Denis, 20.11.2026).** Bei einer E-Rechnung gilt die XML
(UStAE 14.4 Abs. 3), nicht das Bild der PDF. Ins Archiv kommt deshalb die aus der XML erzeugte
lesbare PDF, sobald etwas nicht ganz sauber ist:

| E-Rechnung | Datei in der Archiv-Mail |
|---|---|
| XRechnung (nur XML) | lesbare PDF aus der XML |
| ZUGFeRD mit Formatmangel (kein gültiges PDF/A-3) | lesbare PDF aus der XML, als technisch konvertiert gekennzeichnet |
| ZUGFeRD gelb (gültig, mit Warnungen), seit 12.11.2026 | lesbare PDF aus der XML |
| ZUGFeRD grün ohne Mangel | das Original-PDF des Lieferanten |

Das Original liegt in jedem Fall unverändert in `ERAR_<Werk>`, die lesbare PDF ersetzt es nur in
der Archiv-Mail. Gelbe ZUGFeRD-Rechnungen vor dem 12.11.2026 gingen noch als Original ins Archiv
(etwa 4EBIT R211100 vom 03.11.2026), seitdem als lesbare PDF (bis 19.11.2026 rund 30 in HOL, LEG,
EWA, ZAI und DSO).

Dieselbe Änderung steckt in DSO und EIS, die den Aufbau von HOL übernommen haben
([Postfach-ueber-Graph.md](Postfach-ueber-Graph.md)). **ZAI** schickt ohne E-Rechnung weiter je PDF
eine Archiv-Mail, vom Admin-Konto. Damit der Flow weiß, ob die Mail eine E-Rechnung enthält, sendet
er seit dem 19.11.2026 erst nach der Schleife: Variable `ArchivAnhaenge`, Schleife nacheinander,
`Archiv_Anhang_merken` mit Betreff, Name, Inhalt, `eRechnung` und `nr`. Danach `Archiv_je_Rechnung`
(eine Mail je E-Rechnung) bzw. `Archiv_je_Datei` (nur ohne E-Rechnung) und am Ende
`Anhang_gescheitert` wie oben.

Die Spalte `MailVorgang` muss in `ERAR_<Werk>` vorhanden sein, bevor der Flow sie
schreibt (Provisioning legt sie an).

Die Liste auf `gruppe_wgc` wird durch das Monitoring abgelöst: Varialnummer, Kontierung und
Genehmigung pflegt die Buchhaltung dann an der Rechnung in `ERAR_WGC`, siehe
[Genehmigung-im-Monitoring.md](Genehmigung-im-Monitoring.md).

---

## Dubletten & Nummernkollisionen

Eine Rechnungsnummer ist **nur beim selben Aussteller** eindeutig — zwei Lieferanten
können dieselbe Nummer vergeben. Der Schlüssel ist daher **Nummer + Aussteller**, nie
die Nummer allein.

**Erkennung passiert automatisch im Monitoring** (`monitoring.js`, `_monMarkDupes`) —
**kein Flow-Schritt nötig**:

- **Echte Dublette** = gleiche Rechnungsnummer **und** gleicher Aussteller (im selben
  Werk/Richtung) → jede betroffene Zeile bekommt ein **„⚠ Dublette"-Badge**, dazu eine
  **KPI-Kachel „Dubletten"**. Der Sachbearbeiter sieht die Doppelerfassung sofort und
  entscheidet. Nichts wird automatisch gelöscht oder überschrieben.
- **Gleiche Nummer, verschiedene Lieferanten** ist **keine** Dublette: der Aussteller
  ist Teil des Schlüssels → wird nicht markiert.

Ergänzend liefert `/api/intake` den kollisionssicheren Dateinamen **`dateibasis`**
(`<Nummer>_<StellerVat>`): als Dateiname verwendet, überschreiben sich verschiedene
Lieferanten mit gleicher Nummer beim Ablegen nicht. Kommt dieselbe Rechnung zweimal, hängt
der Flow einen Zeitstempel an (Schritt b), so bleiben beide Dateien als getrennte Einträge
sichtbar. Das Monitoring vergleicht ihren Inhalt über die Prüfsumme der Dateien: **gleiche
Datei** oder **anderer Inhalt**.

> **Ausgang (AR) ist nicht betroffen:** dort ist der Aussteller immer das Werk selbst,
> die Nummern sind pro Werk eindeutig und der Dateiname trägt zusätzlich das Datum.

---

## Was landet wo

- **`ERAR_<Werk>`**: geprüfte Eingangsrechnung mit Original, XML, lesbarem PDF und
  KoSIT-Bericht + gesetzten Metadaten. Das ist die Eingangsliste des Werks **und**
  Teil des Monitorings (das Dashboard aggregiert alle `ERAR_/AR_`; Aufbau, KPIs,
  Klartext-Hinweis und Dublettenerkennung: [`Rechnungsmonitoring.md`](Rechnungsmonitoring.md)).
- **`Rechnungseingang`** (optional): nur, falls es eine werk-neutrale Sammel-Adresse
  gibt – dann greift die Käufer-Erkennung als Router. Sonst nicht nötig.
