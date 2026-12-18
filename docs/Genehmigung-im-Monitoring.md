# Eingangsrechnungen im Monitoring bearbeiten und genehmigen

Das Monitoring ersetzt die Eingangsrechnungsliste auf
[gruppe_wgc](https://dihag.sharepoint.com/sites/gruppe_wgc/Lists/Eingangsrechnung/AllItems.aspx).
Die Buchhaltung pflegt Varialnummer, Kontierung, Bestellnummer, Bearbeitungsstatus, Genehmigt,
GF gesehen und Notiz direkt an der Rechnung und fordert von dort die Genehmigung an. Die Felder
liegen als Spalten an der Rechnungsdatei in `ERAR_<Werk>`.

Code: `js/bearbeitung.js`, Spalten: `scripts/provision-rechnungsmonitoring.ps1` (`$EingangFelder`)

## Was wohin wandert

| Alte Liste | Im Monitoring | Hinweis |
|---|---|---|
| Title | Rechnungsnummer | aus der Rechnung, unter „Bearbeiten“ korrigierbar |
| Varialnummer | Varialnummer | |
| Kontierung | Kontierung | mehrzeilig |
| Bestellnummer | Bestellnummer | bei E-Rechnungen aus der XML vorbelegt |
| Genehmigt | Genehmigt | Werte wie bisher: Ja, Nein, Abgelehnt, In Prüfung, Keine Rechnung, Vertrag, bezahlt, Verkauf, XML |
| Status | Bearbeitungsstatus | Offen, In Genehmigung, Vorkasse&BE-Obligo, Vorkasse erfaßt, Keine RG, Gebucht (m. Prüfg rechn & Stammd), Mahnung, In Klärung, KOPIE; außer in SCH, SHB und WGC zusätzlich Zahlungsavis und Information |
| Genehmigung an: | Genehmigung an | Mailadresse(n) |
| Genehmigt von | Genehmigt von, Genehmigt am | schreibt der Flow |
| Genehmiger-Kommentare | Genehmigungskommentar | schreibt der Flow |
| GF gesehen | GF gesehen | |
| WL | Info abas gesendet | schreibt der Flow |
| Von | Absender der Rechnungsmail | schreibt der Eingangs-Flow |
| Anlagen | Original, XML, lesbares PDF, KoSIT-Bericht | liegen in `ERAR_WGC` |
| (neu) | Notiz | |
| E-Mail-Inhalt | keine Entsprechung | |

Die 15.704 Einträge der alten Liste werden nicht übernommen. Die Liste bleibt als Archiv
lesbar.

## So funktioniert die Genehmigung

```
Monitoring  „Speichern und Genehmigung anfordern“
  setzt an der Rechnungsdatei: GenehmigungAnfordern = Ja, Genehmigung an, Kommentar,
  Angefordert von/am, Info abas an, Genehmigt = Nein, Bearbeitungsstatus = In Genehmigung
        │
Flow „Genehmigung WGC (Monitoring)“  (Trigger: Datei in ERAR_WGC geändert, nur wenn der Haken gesetzt ist)
  Haken zurücksetzen → Genehmigung mit PDF an den Genehmiger → warten
  Ja:   Genehmigt = Ja, Genehmigt von/am, Kommentar; bei „Info abas an“ Mail mit PDF dorthin
  Nein: Genehmigt = Abgelehnt, Genehmigt von/am, Kommentar; Mail an den, der angefordert hat
  Abgebrochen (in Teams zurückgezogen): keine Ablehnung, keine Mail; ohne neue Anforderung
        wird „Genehmigung an“ geleert
```

Das macht dasselbe wie der bisherige Flow „Genehmigung WGC“. Neu ist, dass die Adresse für
die Info an Einkauf wählbar ist. Vorbelegt ist sie mit der Vorgabe des Werks aus
`Monitoring/monitoring-einstellungen.json` auf der Monitoring-Site (für WGC Hr. Lang). Im Dialog
lässt sich die Vorgabe nicht mehr ändern, eine andere Adresse gilt nur für diese Rechnung.

Geschrieben wird an eine Datei je Rechnung: das Original-PDF, bei einer XRechnung das
lesbare PDF. Diese Datei bekommt der Genehmiger als Anhang.

---

## Umstellung Schritt für Schritt

### Schritt 1: Spalten anlegen

```powershell
cd scripts
.\provision-rechnungsmonitoring.ps1 -SiteUrl https://dihag.sharepoint.com/sites/Rechnungsmonitoring -ClientId <ClientId der PnP-App> -Werke WGC,SHB,ZAI -WhatIfOnly
```

Ausgabe prüfen, dann ohne `-WhatIfOnly` ausführen. Unter „Bearbeitung (Buchhaltung)“ kommen je
`ERAR_<Werk>` 16 neue Spalten dazu. `-Werke` auf die Werke setzen, die es schon gibt.

### Schritt 2: Rechte

Die Buchhaltung WGC braucht auf `ERAR_WGC` das Recht **Mitwirken**, sonst meldet der Dialog
„Keine Schreibrechte“. Mitwirken erlaubt auch das Löschen von Dateien. Das Aufbewahrungslabel
(Datensatz) verhindert das bei gelabelten Dateien. Wer sichergehen will, legt eine
Berechtigungsstufe „Mitwirken ohne Löschen“ an.

### Schritt 3: Aufbewahrungslabel prüfen

Das GoBD-Label ist als Datensatz angelegt (siehe [GoBD-Aufbewahrung.md](GoBD-Aufbewahrung.md)).
Datensätze sperren den Inhalt, die Eigenschaften lassen sich normalerweise weiter ändern. Einmal
im Monitoring an einer gelabelten Rechnung die Varialnummer speichern. Meldet der Dialog „Die
Aufbewahrungsbezeichnung der Datei erlaubt keine Änderung der Eigenschaften“, in Microsoft
Purview unter Records Management, Einstellungen, das Bearbeiten der Eigenschaften von
Datensätzen zulassen.

### Schritt 4: Flow „Genehmigung WGC (Monitoring)“ anlegen

https://make.powerautomate.com, „Erstellen“, **„Automatisierter Cloud-Flow“**.

1. **Trigger** SharePoint **„Wenn eine Datei erstellt oder geändert wird (nur Eigenschaften)“**
   - Websiteadresse: `https://dihag.sharepoint.com/sites/Rechnungsmonitoring`
   - Bibliotheksname: `ERAR_WGC`
   - Reiter „Einstellungen“, Auslöserbedingung:
     ```
     @equals(triggerOutputs()?['body/GenehmigungAnfordern'], true)
     ```
   - „„Teilen bei“-Nachverfolgungs-ID“: `@{triggerBody()?['ID']}` (darf nicht leer sein)

   Der Flow startet nur, wenn im Monitoring „Genehmigung anfordern“ gespeichert wurde. Alle
   anderen Änderungen an der Datei lösen nichts aus.

2. SharePoint **„Dateieigenschaften aktualisieren“**, umbenennen in `Anforderung quittieren`
   - Website, Bibliothek wie im Trigger, ID: **ID** aus dem Trigger
   - „Genehmigung anfordern (Ausloeser)“: **Nein**

   Muss der erste Schritt sein. Danach löst die Datei den Flow nicht noch einmal aus.

3. SharePoint **„Dateiinhalt abrufen“**, umbenennen in `PDF`
   - Website wie oben, Dateibezeichner: **Bezeichner** aus dem Trigger

4. Genehmigungen **„Genehmigung starten und darauf warten“**, umbenennen in `Genehmigung`
   - Genehmigungstyp: „Genehmigen/Ablehnen – Erste Antwort“
   - Titel: `Eingangsrechnung ` + **Rechnungsnummer** + ` ` + **Rechnungssteller**
   - Zugewiesen an: **Genehmigung an**
   - Details:
     ```
     Kommentar: [Kommentar zur Anforderung]
     Varialnummer: [Varialnummer]
     Kontierung: [Kontierung]
     Bestellnummer: [Bestellnummer]
     Betrag: [Bruttobetrag] [Waehrung]
     ```
     (die Werte in Klammern jeweils als dynamischen Inhalt aus dem Trigger einsetzen)

     „Kommentar zur Anforderung“ ist die Spalte `AnforderungKommentar`. Nicht
     `Genehmigungskommentar` nehmen, das ist die Antwort des Genehmigers und beim Anfordern leer.
     Bei XML-Rechnungen hängt die Bearbeitung am lesbaren PDF. Nummer (Titel), Rechnungssteller,
     Beträge und Währung schreibt das Monitoring beim Speichern dorthin, wenn sie fehlen.
   - Link zum Element: **Link zum Element**, Beschreibung: `Rechnung öffnen`
   - Angefordert von (erweiterte Parameter, optional): **Genehmigung angefordert von**
   - Anlagen: Name = **Dateiname mit Erweiterung** (Trigger), Inhalt = **Dateiinhalt** (aus `PDF`)

5. **Bedingung**: links über „fx“ `outputs('Genehmigung')?['body/outcome']`, „ist gleich“,
   rechts `Approve`.

6. Zweig **„Wahr“** (genehmigt):
   1. „Dateieigenschaften aktualisieren“, umbenennen in `Genehmigt`. ID aus dem Trigger.
      - Genehmigt: **Ja**
      - Genehmigt von, über „fx“:
        ```
        first(outputs('Genehmigung')?['body/responses'])?['responder']?['displayName']
        ```
      - Genehmigt am: `utcNow()`
      - Genehmigungskommentar:
        ```
        first(outputs('Genehmigung')?['body/responses'])?['comments']
        ```
   2. **Bedingung**: links `empty(triggerOutputs()?['body/AbasInfoAn'])`, „ist gleich“, rechts
      `false`. Im Zweig „Wahr“:
      - Office 365 Outlook **„E-Mail senden (V2)“**
        - An: **Info zum Austragen im abas an**
        - Betreff: `Rechnung freigegeben: ` **Rechnungssteller** ` | ` **Rechnungsnummer**
        - Text: wer genehmigt hat, Kommentar, Kontierung, Varialnummer, Bestellnummer und der Link zur Rechnung
        - Anlagen: Name = **Dateiname mit Erweiterung**, Inhalt = **Dateiinhalt** (aus `PDF`)
      - darunter „Dateieigenschaften aktualisieren“: „Info abas gesendet (WL)“ = **Ja**

7. Zweig **„Falsch“**: noch eine **Bedingung** `Ablehnung_oder_Abbruch`, links
   `outputs('Genehmigung')?['body/outcome']`, „ist gleich“, rechts `Reject`. Ein abgebrochener
   Antrag kommt ohne Ergebnis zurück und ist keine Ablehnung (seit 12.11.2026, vorher kam dann die
   Ablehnungsmail ohne Namen). Im Zweig „Wahr“ (abgelehnt):
   1. „Dateieigenschaften aktualisieren“, umbenennen in `Abgelehnt`: Genehmigt = **Abgelehnt**,
      Genehmigt von, Genehmigt am und Genehmigungskommentar wie in 6.1.
   2. **Bedingung**: `empty(triggerOutputs()?['body/AngefordertVon'])` ist gleich `false`. Im
      Zweig „Wahr“: **„E-Mail senden (V2)“** an **Genehmigung angefordert von**, Betreff
      `Eingangsrechnung ` + **Rechnungsnummer** + ` abgelehnt`, im Text wer abgelehnt hat, der
      Kommentar und der Link.

   Im Zweig „Falsch“ (abgebrochen): „Dateieigenschaften abrufen“ (`Aktueller_Stand`), dann eine
   Bedingung `Nicht_neu_angefordert`: `string(outputs('Aktueller_Stand')?['body/AngefordertAm'])`
   ist gleich `string(outputs('Anforderung_quittieren')?['body/AngefordertAm'])`. Nur dann
   „Dateieigenschaften aktualisieren“ (`Abbruch_vermerken`) mit „Genehmigung an“ = `null`. Wurde
   die Rechnung inzwischen neu angefordert, bleibt alles stehen.

8. Bei leerem Titel (Rechnungsnummer) steht im Titel der Genehmigung und in den Betreffs der
   Dateiname ohne Endung, zum Beispiel
   `if(empty(outputs('Genehmigt')?['body/Title']), outputs('Genehmigt')?['body/{Name}'], outputs('Genehmigt')?['body/Title'])`.

9. Speichern.

Für ein weiteres Werk den Flow kopieren („Speichern unter“) und im Trigger die Bibliothek
ändern, zum Beispiel `ERAR_ZAI`.

### Schritt 5: Testen

1. Im Monitoring bei einer WGC-Rechnung „Bearbeiten“, Varialnummer und Kontierung eintragen,
   „Speichern“. Die Varialnummer steht danach unter der Rechnungsnummer.
2. Wieder „Bearbeiten“, „Genehmigung anfordern“ anhaken, als Genehmiger die **eigene** Adresse,
   Haken bei der abas-Info mit der eigenen Adresse, „Speichern und Genehmigung anfordern“.
3. An der Rechnung steht „In Genehmigung“. Nach wenigen Minuten kommt die Genehmigung
   in Teams bzw. per Mail, mit dem PDF.
4. Genehmigen. Nach dem Neuladen steht „Genehmigt“, im Dialog „Genehmigt von … am …“, und die
   abas-Info ist im Postfach.
5. Dasselbe mit Ablehnen: „Abgelehnt“ mit Kommentar, Mail an den Anfordernden.

### Schritt 6: Umschalten

Erledigt am 05.11.2026 für WGC und SHB: `E-R-Rechnung_WGC (nur Monitoring)` und
`E-R-Rechnung_SHB (nur Monitoring)` laufen, die Fassungen mit der alten Liste sind aus.
Für SHB gibt es `Genehmigung SHB (Monitoring)`. MEG läuft inzwischen auch nur im Monitoring,
SCH folgt am 04.12.2026 (Abschnitt „SCH“ unten).

1. Im Eingangs-Flow `E-R-Rechnung_WGC` die Schritte entfernen, die den Eintrag in der
   Eingangsrechnungsliste auf gruppe_wgc anlegen, die Anlagen hinzufügen und den Eintrag
   aktualisieren. Die Ablage in `ERAR_WGC` bleibt.
2. Die Buchhaltung arbeitet ab dem Stichtag nur noch im Monitoring.
3. Den alten Flow „Genehmigung WGC“ laufen lassen, bis die offenen Genehmigungen aus der alten
   Liste durch sind, dann ausschalten.
4. Die alte Liste auf „Lesen“ stellen.

---

## SCH (vorbereitet am 01.12.2026, Start 04.12.2026)

SCH hatte auf der alten Liste zwei Genehmigungsflows: einen für einzelne Personen und einen für
Gruppen mit fest eingetragenen Namen. Im Monitoring ersetzt beide `Genehmigung SCH (Monitoring)`:

- Empfänger ist, was in „Genehmigung an“ steht, eine Person oder eine M365-Gruppe. Eine Anfrage
  an die Gruppe ist **eine** Anfrage, das erste Mitglied entscheidet. Wer Mitglied ist, wird in
  Microsoft 365 gepflegt, im Flow stehen keine Namen.
- Die Gruppen bietet der Dialog als Knöpfe an. Sie stehen in
  `monitoring-einstellungen.json` beim Werk unter `genehmiger` (`name`, `mail`), nicht im Code.
- Eine Anfrage je Rechnung. Die alte Gruppenfreigabe startete je Anhang eine.
- Titel `SCH | GP-Name | Varialnummer | Rechnungsnummer`, in den Details Kommentar, Lieferant,
  GP-Name, Kreditorennummer, Varialnummer, Kontierung, Zahlung zum, Bestellnummer, Netto, Brutto.

Zusätzliche Felder aus der alten Liste, nur in `ERAR_SCH`: **Kreditorennummer**, **GP-Name**,
**Zahlung zum** (`js/bearbeitung.js`, `BH_ZUSATZ`). Statt „KZ Fibu“ hat der Status bei SCH
zusätzlich **Gebucht** und **Gesperrt**.

**Anlagen für den Genehmiger (nur SCH, seit 18.12.2026).** Wer „Genehmigung anfordern“ anhakt, sieht die
Dateien der Rechnung und wählt, was mitgeht. Die Rechnung geht immer mit. Über „+ Eigene Datei“ kommen weitere
Dateien dazu. Sie werden beim Speichern als `Genehmigungsanlage_<Nummer der Rechnungsdatei>_<Name>` in `ERAR_SCH`
abgelegt und stehen danach als Anlage an der Rechnung, nie als eigene Zeile.

- Angenommen wird nur, was eine Genehmigung in Power Automate verschickt: höchstens 25 MB je Datei, 50 MB zusammen,
  nicht leer, keine gesperrte Dateiendung (`BH_ANLAGE_GESPERRT`). Je Datei und Endungen stammen aus den Einstellungen
  der Dataverse-Umgebung (`maxuploadfilesize`, `blockedattachments`). Werden sie dort geändert, muss der Code nachziehen.
- Über 5 MB zusammen fehlen die Dateien in der Mail von Microsoft, in Teams sind sie da. Der Dialog sagt das vorher.
- Das Monitoring schreibt die Auswahl als `[{ "id": 391, "name": "Lieferschein.pdf" }]` in die Spalte
  `GenehmigungAnlagen`. Der Flow liest die Dateien über diese Nummern aus `ERAR_SCH`. Ist die Spalte leer, geht wie
  bisher nur die Rechnung mit. Lässt sich eine Anlage nicht laden, geht die Genehmigung trotzdem raus, mit Hinweis.
- Im Flow `Genehmigung SCH (Monitoring)` zwischen `PDF` und `Genehmigung`: Variable `Anlagen` mit der Rechnung, dann
  je gewählter Datei „Dateieigenschaften abrufen“ und „Dateiinhalt abrufen“ und an die Variable anfügen. Der Inhalt
  muss als `base64ToBinary(base64(…))` in die Variable, mit „Inhaltstyp ableiten“ = Nein. So kamen im Testlauf vom
  18.12.2026 PDF und XML Byte für Byte richtig an.
- Schalter: `anlagenWahl: true` beim Werk in `monitoring-einstellungen.json`. Ohne ihn bleibt der Dialog, wie er war.

CNC und CNC II teilen sich die alte Liste mit SCH. Im Monitoring heißen sie **CNCSG** (Schmiedeberg) und
**CNCCH** (Chemnitz), beide SG CNC Bearbeitungs GmbH, mit denselben Feldern und Statuswerten wie SCH
und eigenen Eingangs-Flows auf ihre Postfächer (seit 18.12.2026 im Parallelbetrieb, „Bearbeiten“ an). Genehmigt wird
über `Genehmigung CNCSG (Monitoring)` und `Genehmigung CNCCH (Monitoring)`, Kopien des Flows von SCH. Hat ein
Werk noch keinen Genehmigungs-Flow, sperrt `genehmigungsFlow: false` beim Werk in
`monitoring-einstellungen.json` das Feld „Genehmigung anfordern“. Bis zur Umschaltung bucht die alte Liste, ihre Eingangs-Flows und die
beiden alten Genehmigungsflows bleiben eingeschaltet. Offene Genehmigungen aus der alten
Liste laufen dort zu Ende.

Umschalten: `Genehmigung SCH (Monitoring)` und `E-R-Rechnung_SCH (nur Monitoring)` ein, danach
den alten Eingangs-Flow von SCH aus. Ab dann arbeitet die Buchhaltung neue SCH-Rechnungen nur im
Monitoring.

---

## Ablauf in der Buchhaltung

1. Im Monitoring die Rechnung suchen. Die Suche findet auch Varialnummer, Kontierung,
   Bestellnummer und Notiz.
2. „Bearbeiten“ in der letzten Spalte. Varialnummer, Bestellnummer, Bearbeitungsstatus,
   Kontierung, Genehmigt, GF gesehen und Notiz eintragen, „Speichern“.
   - Bei einer sonstigen Rechnung (PDF ohne E-Rechnung) hat der Dialog oben zwei Reiter:
     „800k-Einschätzung“ und „Bearbeitung“. Solange die Einschätzung offen ist, beginnt er dort
     (Reiter mit „offen“). Einen eigenen Knopf „800k einschätzen“ gibt es dann nicht, die
     Spalte „Buchung“ zeigt nur den Stand. Vor einem Reiterwechsel mit ungespeicherten
     Änderungen fragt der Dialog nach.
   - Oben stehen **Rechnungsnummer** und **Lieferant**. Hat der Prüfdienst sie falsch aus dem
     PDF-Text gelesen, hier korrigieren. Ein geänderter Lieferant wird bestätigt und im
     Lieferantenregister gemerkt, die nächste Rechnung mit derselben USt-IdNr. oder
     Schreibweise zeigt ihn dann gleich. Stimmt der gelesene Name, reicht der Haken
     „Lieferant geprüft: bestätigen und für weitere Rechnungen merken“. Bestätigte
     Lieferanten tragen das Siegel „✓ Bestätigt“, in der Tabelle ein grünes ✓. Unter dem Feld
     steht, woher Nummer und Lieferant stammen.
3. Genehmigung: „Genehmigung anfordern“ anhaken, Genehmiger eintragen (mehrere mit `;`, dann
   gilt die erste Antwort), Kommentar, bei Bedarf die Info an Einkauf, „Speichern
   und Genehmigung anfordern“.
   - Beim Tippen von Name oder Mail schlägt das Feld Personen vor: zuletzt verwendete,
     Genehmiger aus dem Monitoring und, mit Freigabe, das Firmenverzeichnis. Pfeiltasten und
     Enter wählen aus.
   - Die abas-Adresse ist mit der Vorgabe des Werks vorbelegt. Eine andere Adresse gilt nur
     für diese Rechnung, taucht aber bei den zuletzt verwendeten Vorschlägen wieder auf.
4. Die Kachel **„In Genehmigung“** zeigt alle offenen Genehmigungen. Die Filter
   „Status“ und „Genehmigt“ ersetzen die Ansichten der alten Liste.

Die Spalte **„Status“** ist der Bearbeitungsstatus und steht direkt hinter „Steller /
Empfänger“. Ohne Eintrag zeigt sie „Offen“. Hell heißt automatisch: noch nie von Hand gesetzt
oder „In Genehmigung“ durch „Genehmigung anfordern“. Kräftig heißt: von der Buchhaltung gewählt
(grün „Gebucht“, orange „In Klärung“ und „Mahnung“, gelb „In Genehmigung“, blau „Vorkasse“,
sonst grau). Gespeichert wird der Status erst, wenn ihn jemand im Dialog ändert. Die technische
Spalte des Prüfdienstes (Validiert, Fehler) heißt jetzt „Verarbeitung“.

**Mahnungen und Zahlungserinnerungen** (erkannt an Dateiname, Titel oder Name des Anhangs,
auch „Dunning“ und „Reminder“) tragen in der Spalte „Buchung“ einen gelben Hinweis „Mahnung“. Sie
sind keine Rechnung: keine 800k-Einschätzung, kein Formatmangel-Hinweis, keine Dublette zur
Rechnung mit derselben Nummer, und sie zählen nicht unter „Offen“, „Fehler“, „Vier-Augen offen“
oder „Rückfrage offen“. Die Kachel „Mahnungen (keine Rechnung)“ zeigt sie gesammelt.

**Mahnung und Information von Hand (seit 23.11.2026, alle Werke außer SCH, SHB und WGC).**
Nicht jede Mahnung verrät sich am Namen, und Zahlungsavise, Limitbestätigungen oder Preisinfos
sind auch keine Rechnung. In Werken ohne „Bearbeiten“ (heute DSO, EIS, EWA, HOL, LEG, ZAI) steht
dafür vorne in der Zeile der Knopf **„Status“** mit „Kein Status“, „Mahnung“ und „Information“.
Gesetzt zeigt der Knopf den Wert („Information ✎“). In Werken mit „Bearbeiten“ (MEG) steht
„Information“ in der Statusliste des Dialogs hinter „Mahnung“. SCH, SHB und WGC behalten die
Liste der alten Eingangsrechnungsliste, dort ändert sich nichts.

**Zahlungsavis (seit 10.12.2026).** Zahlungsavise haben einen eigenen Status „Zahlungsavis“
zwischen „Mahnung“ und „Information“, im Knopf „Status“ und in der Statusliste des Dialogs, in
denselben Werken wie „Information“. Ein Zahlungsavis zählt wie eine Information: keine Rechnung,
geht vor dem Namen, gilt als erledigt. Die Spalte „Buchung“ und die Details zeigen „Zahlungsavis“,
die Kachel heißt „Informationen und Avise (keine Rechnung)“. Die Spalte `Bearbeitungsstatus`
erlaubt in allen ERAR-Bibliotheken eigene Werte, deshalb musste an SharePoint nichts geändert werden.

Gespeichert wird in `Bearbeitungsstatus` an der Datei der Rechnung (wie `bhZiel`). Eine von Hand
markierte Mahnung oder Information gilt wie eine am Namen erkannte Mahnung als keine Rechnung.
„Information“ geht dabei vor dem Namen. Zusätzlich zählt die Markierung als erledigt: Die Zeile
fällt aus „Eingang nicht geprüft“ heraus, steht unter „Eingang geprüft“, und die Spalte „Geprüft“
zeigt „Keine Rechnung“. Die Spalte „Buchung“ zeigt „Information“ grau bzw. „Mahnung“ gelb, die
Kachel „Informationen (keine Rechnung)“ sammelt die Informationen. Eine markierte Datei bleibt
eine eigene Zeile, auch neben einer Rechnung aus derselben Mail. Im Prozessmodell steht die
Markierung noch nicht. In ERAR_EWA, _HOL, _LEG und _ZAI fehlte die Spalte `Bearbeitungsstatus`,
sie ist dort am 23.11.2026 angelegt worden (Auswahl mit eigenen Werten, nicht in der Standardansicht).

Die Rechnungsnummer lässt sich in beiden Reitern korrigieren. Auch die Nummer aus dem Reiter
„800k-Einschätzung“ (oft aus dem PDF-Text gelesen) kommt beim Speichern an die Rechnung.

Zurückgewiesene Rechnungen (Buchung „Zurückgewiesen“) werden nicht gebucht und nicht
genehmigt. Der Dialog zeigt bei ihnen weder „Genehmigt“ noch „Genehmigung anfordern“, nur einen
Hinweis, dass der Lieferant eine korrigierte Rechnung schicken muss. Varialnummer, Kontierung,
Bearbeitungsstatus, GF gesehen und Notiz bleiben. In der Spalte „Genehmigung“, in der Kachel
„In Genehmigung“ und in den Details taucht bei ihnen keine Genehmigung auf.

Läuft schon eine Genehmigung, fragt der Dialog vor einer neuen nach. Steht an einer Rechnung
länger als einige Minuten „Angefordert bei …, wartet auf den Flow“, läuft der Flow für dieses
Werk nicht. Dann die IT informieren.

„↻ Aktualisieren“ in der Leiste über der Tabelle (neben „Vollbild“) lädt die Rechnungen neu. Filter, Sortierung und das gewählte
Werk bleiben stehen. Ist ein Werk gewählt, lädt der Knopf nur dessen Bibliotheken neu (bei gewählter Richtung nur diese) und
die zentrale Eingangsstufe. Die anderen Werke bleiben, wie sie waren, bis „Alle Werke“ gewählt und aktualisiert wird. Die Zeile
unter dem Titel zeigt, wann das Werk neu geladen wurde.

### Versionsverlauf

In den Details jeder Rechnung zeigt „Versionsverlauf anzeigen“ die Versionen aller Dateien der
Rechnung in einer Liste (Original, lesbares PDF, Prüfbericht), neueste oben. Bei XML-Rechnungen
speichert die Bearbeitung Varialnummer, Kontierung und Genehmigung am lesbaren PDF, die Liste
kennzeichnet diese Datei mit „(Bearbeitung)“. Jeder Eintrag nennt Datei, Zeitpunkt, Person (bei
Flow-Schritten das Konto der Flow-Verbindung) und die Spalten, die sich geändert haben, etwa „Buchung: Automatik → Unter Vorbehalt“ oder „Datei ersetzt“.
Ein Klick auf eine Version klappt alle Werte dieser Version auf. „Datei dieser Version öffnen“
zeigt die Datei so, wie sie damals war.

Das hilft vor allem bei Rechnungen, die vor der Umstellung des Eingangs-Flows zweimal mit
derselben Rechnungsnummer und USt-IdNr. eingingen: Der Flow benannte beide gleich, die zweite
ersetzte die erste als neue Version. Die erste bleibt im Versionsverlauf erhalten und lässt
sich dort öffnen. Seit der Umstellung ([Eingangsrechnungen-Flow.md](Eingangsrechnungen-Flow.md),
Schritt b) bekommt die zweite Datei einen Zeitstempel, beide stehen als Dublette in der Tabelle.

## Personen aus dem Firmenverzeichnis vorschlagen

Für die Suche nach Name oder Mail braucht die App „DIHAG-E-Rechnung“ das delegierte Recht
**User.ReadBasic.All** (Name, Mail, Anmeldename, sonst nichts). Bis es freigegeben ist,
zeigt das Feld nur bekannte und zuletzt verwendete Personen und den Knopf „Im
Firmenverzeichnis suchen“. Der fragt per Popup nach der Zustimmung, sofern Benutzer im
Mandanten selbst zustimmen dürfen.

Einmal für alle freigeben (Admin):
1. Microsoft Entra Admin Center, „App-Registrierungen“, **DIHAG-E-Rechnung**
   (Anwendungs-ID `50389599-4d5d-4267-8fef-38ff29080669`).
2. „API-Berechtigungen“, „Berechtigung hinzufügen“, Microsoft Graph, „Delegierte
   Berechtigungen“, **User.ReadBasic.All**, „Berechtigungen hinzufügen“.
3. **„Administratorzustimmung für DIHAG erteilen“** und bestätigen.

## Spalten und Bearbeiten je Werk

Der Knopf **„Spalten“** neben „Zurücksetzen“ ist nur für Admins sichtbar
(Liste `_app.admins` in `access-config.json`, js/access.js). Dort wird je Werk festgelegt:
- **Bearbeiten-Funktion** an oder aus. Aus heißt kein „Bearbeiten“-Knopf, keine Spalten
  Varialnummer, Kontierung, Status, Genehmigung und Notiz. Das passt für Werke, die im
  SAP erfassen und dort auch genehmigen. Ihre Rechnungen gehen nach der Prüfung direkt ins SAP,
  im Monitoring ist danach nichts mehr zu tun. Im SAP genehmigen ZAI, HOL, LEG, EWA, EIS und DSO,
  im Monitoring nur WGC. Die Bearbeiten-Funktion ist deshalb nur bei WGC an (seit 05.11.2026 auch
  bei EIS und DSO aus).
- **Welche Spalten** das Werk zeigt und **in welcher Reihenfolge** (Ziehen am ☰ oder Pfeile).
  „Bearbeiten“ mit den Dateien ist immer dabei und steht im Standard vorn. Auswahl aus: Datum, Erstellt am, Werk, Richtung, Rechnungsnr., Steller /
  Empfänger, Netto, Brutto, Fällig am, Geprüft, Klassifizierung, Status, Buchung, Lieferant informiert,
  Konform., Fehler, Bestellnummer, Varialnummer, Kontierung, Status, Genehmigung, Notiz. Im Standard
  steht „Status“ direkt hinter „Steller / Empfänger“ und „Genehmigung“ direkt hinter „Buchung“
  (so auch bei WGC und SHB eingestellt), die technische Spalte heißt „Verarbeitung“.
  „Standard“ setzt die Auswahl zurück (Netto statt Brutto, mit Lieferant informiert und den
  Spalten der Bearbeitung).

Unter **„Speichern für“** gilt die Einstellung nur für das gewählte Werk oder für alle Werke
auf einmal. Mit **„Meine Spaltenbreiten als Standard für alle übernehmen“** werden die
Breiten, die die Tabelle beim Admin gerade zeigt, zum Standard für alle Benutzer. Spalten in
Vorgabebreite werden nicht gespeichert. Der neue Standard gilt auch bei denen, die vorher
selbst gezogen haben. Wer danach selbst zieht, behält seine Breiten bis zum nächsten Standard.
Hat ein Werk keinen eigenen Standard für eine Spalte (etwa in der Ansicht aller Werke), gilt
der Standard eines anderen Werks.

Ist im Filter ein Werk gewählt, zeigt die Tabelle genau dessen Spalten in dessen
Reihenfolge. Ohne Werkfilter zeigt sie die Spalten aller Werke zusammen, in der Reihenfolge
des Werks mit den meisten Rechnungen. Zellen eines Werks ohne die Spalte bleiben leer. Ein
Werk ohne eigene Einstellung zeigt die Spalten des eingestellten Werks (bei mehreren das mit den
meisten Rechnungen), der Dialog sagt das dazu. Die Auswahl gilt für alle, die das Monitoring
nutzen, und liegt in `Monitoring/monitoring-einstellungen.json` auf der Monitoring-Site. Wer
diese Datei nicht lesen darf, sieht die Standardspalten. Das Monitoring meldet das in der
Zeile unter der Überschrift („Spalten-Einstellungen nicht lesbar“). Lesen auf die Bibliothek
Dokumente reicht.

Unter „Alle Buchung“ gibt es zusätzlich **„Kleinbetrag (bis 250 € brutto)“** und
**„Lieferant im Ausland (bestätigt)“**. Der Kleinbetrag-Filter findet Rechnungen, deren
Bruttobetrag bekannt ist oder deren Kleinbetrag im 800k-Dialog bestätigt wurde. Bei
PDF-Rechnungen ohne XML fehlt der Betrag meist.

## Hinweise

- „GF gesehen“ steht in der alten Liste bei 98 % der Einträge auf Ja, vermutlich als
  Standardwert. Im Monitoring gibt es keinen Standard, der Haken wird bewusst gesetzt.
- Eine Genehmigung wartet höchstens 30 Tage, so lange darf ein Flow laufen. Danach steht die
  Rechnung weiter auf „In Genehmigung“ und muss neu angefordert werden.
- Ausgangsrechnungen und Rechnungen, die noch keinem Werk zugeordnet sind, haben keinen
  „Bearbeiten“-Knopf.
