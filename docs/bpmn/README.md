# Prozessmodelle (BPMN 2.0)

Die Prozesse der E-Rechnung als BPMN 2.0 im Hausschema des RMS: drei Hauptprozesse und
acht Unterprozesse, die per Aufrufaktivität (⊞) eingebunden sind.

**Führend sind die Modelle im RMS** (rms.dihag.de, Reiter Prozesse, Ablage KONZERN).
`prozess.html` liest sie live von dort, sobald das angemeldete Konto Zugriff auf die
ISMS-Bibliothek hat. Wer im RMS ein Modell ändert, ändert es damit auch auf der
E-Rechnungs-Seite, und weil die Unterprozesse eingebunden statt kopiert sind, auch in
jedem Hauptprozess, der sie nutzt. Ohne Zugriff zeigt die Seite die Kopie aus diesem
Ordner und sagt das dazu. „im RMS öffnen“ führt über `?modell=<Kennung>` direkt in die
Ansicht des Modells.

| Datei | Modell im RMS | Bindet ein |
|-------|---------------|------------|
| `01-rechnungseingang.bpmn` | E-Rechnung Rechnungseingang | Eingangsprüfung, Nebendateien ablegen, Sonstige Rechnung einschätzen, Eingangsrechnung freigeben |
| `01a-eingangspruefung.bpmn` | E-Rechnung Eingangsprüfung | |
| `01b-nebendateien.bpmn` | E-Rechnung Nebendateien ablegen | |
| `01c-einschaetzung.bpmn` | E-Rechnung Sonstige Rechnung einschätzen | |
| `01d-freigabe.bpmn` | E-Rechnung Eingangsrechnung freigeben | |
| `02-rechnungsausgang.bpmn` | E-Rechnung Rechnungsausgang | Erkennen und erfassen, Prüfen und erzeugen |
| `02a-erkennen-und-erfassen.bpmn` | E-Rechnung Erkennen und erfassen | |
| `02b-pruefen-und-erzeugen.bpmn` | E-Rechnung Prüfen und erzeugen | |
| `03-zahlungsausgang-mc-converter.bpmn` | Zahlungsausgang (MC-Converter) | Zahldatei umstellen, Preflight |
| `03a-umstellen.bpmn` | Zahldatei auf pain.001.001.09 umstellen | |
| `03b-preflight.bpmn` | Zahldatei-Preflight | |

`modelle.json` ist die Liste, aus der `prozess.html` liest: Datei, Prozess-Kennung,
Datei-Kennung im RMS (`itemId`) und die Bibliothek (`driveId`). `rms-ids.json` hält die
Kennungen nach dem Import fest.

## Hausschema

Alle elf Modelle bestehen die Prüfung des RMS (`prozessSchemaPruefen`) ohne Befund:
ein Auslöser, benannte Ergebnisse, nur 👤 Mensch, ⚙ Automatik oder ✋ Handgriff, jeder
Knoten in einer Bahn, beschriftete Entscheidungen, nichts hängt lose, Aufgaben enden auf
einem Verb, Unterprozesse als ⊞ mit Marker `[[rms:modell=<Kennung>]]`. Externe Partner
(Lieferant, Kunde, Bank) sind geschlossene Pools. Alle Modelle nennen die Richtlinie 119
(Aufbewahrungsfristen und -pflichten), damit ist auch R9 erfüllt.

## Farben

| Farbe | Beteiligter |
|-------|-------------|
| Blau | Werks-Postfach und Power Automate |
| Violett | Prüfdienst (Azure) |
| Türkis | SharePoint und Monitoring |
| Orange | Menschen: Buchhaltung, Vertrieb, Treasury |
| Dunkelblau | Browser-Apps (Konverter, MC-Converter) |
| Grau | ERP, MultiCash, Versand; hell: extern (Lieferant, Kunde, Bank) |

Ergebnisfarben: grün = Start und gutes Ende, gelb = Entscheidung, hellgelb = Vorbehalt oder
Prüfung, rot = Fehler oder Zurückweisung, hellgrau = geplant oder außerhalb dieses Tools.

## Ändern

Im Alltag im RMS: Modell öffnen, bearbeiten, speichern. Die E-Rechnungs-Seite zeigt den
neuen Stand beim nächsten Laden.

Für größere Umbauten gibt es den Generator `scripts/bpmn/generate-bpmn.js` (Knoten im
Raster, Flüsse, Notizen). Er schreibt die elf Dateien und `modelle.json` neu und setzt die
Marker aus `rms-ids.json`:

```bash
node scripts/bpmn/generate-bpmn.js
```

Danach müssen die Dateien wieder ins RMS (gleicher Name in Prozesse/KONZERN ergibt eine neue
Version derselben Datei, die Kennungen bleiben). Vorsicht: Das überschreibt Änderungen, die
seit dem letzten Import im RMS gemacht wurden. Deshalb vorher die aktuelle Fassung lesen und
mit der letzten eigenen Version vergleichen (Elemente, Positionen, Dokumentation). Was im RMS
gepflegt wird, kommt mit hinüber: Status, Prozesseigner, Priorität, Reifegrad und Kennzahlen
(`[[rms:pm=…]]`, `[[rms:kpi=…]]`), Richtlinien und Anlagen. Das RMS schreibt diese Angaben
beim Speichern im Editor in die Dokumentation der Kollaboration, der Import in die des
Prozesses. Beides muss erhalten bleiben (`procXmlDokuNeu` für den Prozess, die
Kollaborations-Doku unverändert übernehmen).

Letzte Änderung: 01.12.2026 im RMS, hier übernommen (Prüfsumme gleich): Rechnungsausgang ohne den Zweig „Versand über EDIzone“, denn EDIzone wird nicht genutzt. Die Faktura geht direkt in den Konverter. Generator und `prozess.html` angepasst.

Davor: Übernahme 26.11.2026 (RMS seit 20.11. unverändert, RMS-Angaben übernommen): Rechnungsausgang v0.13
(ohne Ablage keine Datei und keine Mail, Herunterladen erst danach), Prüfen und erzeugen v0.9 (endet mit der erzeugten E-Rechnung).
Am selben Tag Rechnungseingang v0.17 (DSO hängt die weiteren PDFs mit „[Anhang]“ an die Archiv-Mail).

Davor: 20.11.2026 (RMS seit 17.11. unverändert, RMS-Angaben übernommen): Rechnungseingang v0.16 (keine Anlagen bei E-Rechnungen, DSO mit Archiv-Mail, welche Datei ins Archiv geht), Sonstige Rechnung einschätzen v0.3 (Lieferant und gelesene Daten prüfen, korrigieren), Rechnungsausgang v0.12 (Rechnungsadresse und Betreff aus der Kundenliste).

Davor: 17.11.2026, Nachtrag Versandstart Lieferanten-Mails 1.1.2027: Rechnungseingang v0.15, Sonstige Rechnung einschätzen v0.2.

Davor: 17.11.2026 abends (RMS seit 11.11. unverändert, RMS-Angaben übernommen): Rechnungseingang v0.14 (S/MIME, Archiv-Mail als Regel, Dublette und Mahnung, andere IBAN vor der Zahlung, Vier-Augen mit zwei Personen, Rückfrage und Zurückweisung markieren), Eingangsprüfung v0.9 (Abgleich mit Empfänger, Ort, Datum, IBAN, Prüfdienst nicht erreichbar, lesbares PDF bei gelb), Nebendateien v0.6, Eingangsrechnung freigeben v0.4 (offene Punkte vor der Anforderung), Rechnungsausgang v0.11 (keine Mail ohne Ablage), Prüfen und erzeugen v0.8 (Reihenfolge und Rückfragen), Zahlungsausgang v0.6 (Download bei rot nur nach Rückfrage).

Davor: 11.11.2026, Rechnungsausgang v0.10, Erkennen und erfassen v0.7, Prüfen und erzeugen v0.7
(Stammdaten komplett gesperrt, harte Prüfung gegen das Werk, Notiz zum ZUGFeRD-PDF aus dem eigenen Original).

Davor: 05.11.2026 abends, Rechnungseingang v0.13 (ohne Fehler-Mail) und Eingangsprüfung
v0.8 (Kopfdaten und Beträge aus dem PDF, Scans per OCR-Dienst). Davor Rechnungseingang v0.12 (Notiz zum Status), mittags
Rechnungseingang (v0.11, WGC und SHB ohne alte Eingangsrechnungsliste) und Eingangsrechnung freigeben (v0.3, WGC und SHB im Monitoring).
Vormittags: v0.10 und v0.2 (Entscheidung „Wo wird genehmigt?“, ohne Abfrage je Werk).

Davor: 04.11.2026. Rechnungseingang, Eingangsprüfung, Rechnungsausgang, Erkennen und
erfassen, Prüfen und erzeugen als neue Version, Einschätzung und Freigabe neu (Kennungen in
`rms-ids.json`). Die Prozessmanagement-Angaben aus dem RMS (Eigner, POC, Kriterien, IST-Vergleich)
sind übernommen. Die Graph-Kennung einer Datei ist `01` plus Base32 aus dem Präfix der Bibliothek
und der SharePoint-Kennung (UniqueId, Bytes in Windows-Reihenfolge).

Davor: 07.10.2026 (Rechnungseingang, Eingangsprüfung, Preflight). Vorher hatte
„Admin DIHAG“ am Eingang und an der Eingangsprüfung nur die Prozessmanagement-Angaben ergänzt,
die sind übernommen.
