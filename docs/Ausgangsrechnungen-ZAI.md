# Ausgangsrechnungen ZAI im Konverter

Stand: 15.12.2026

Die Zaigler-Rechnungen kommen als PDF aus ALF. Der Konverter liest sie aus und erzeugt daraus XRechnung oder ZUGFeRD. Grundlage für die Anpassung waren die Rechnungsmails, die im Oktober 2026 an Kunden gingen, und der handschriftliche Abgleich von Rechnung 2026.001965 mit dem Original.

## Was aus dem PDF übernommen wird

| Im PDF | Feld im Konverter | EN 16931 |
|---|---|---|
| Beleg-Nr. | Rechnungsnummer | BT-1 |
| Beleg-Datum | Rechnungsdatum | BT-2 |
| Storno-Rechnung, „zu Belegnr. …" | Rechnungsart 381 (Gutschrift) und Bezug auf Rechnung | BT-3, BT-25 |
| Kunden-Nr. | Kunden-Nr. | BT-46 |
| Lieferanten-Nr. | Lieferanten-Nr. beim Kunden | BT-29 |
| Best.Nr. (erste im Beleg) | Bestellnummer des Kunden | BT-13 |
| Best.Nr. … Pos. 20 | Bestellposition der Rechnungsposition | BT-132 |
| Bestellung vom, Best.Nr., Komm., Auftrags/Pos.-Nr., Lieferschein-Nr., Lieferdatum | Positionshinweis | BT-127 |
| Zeichnung, Guss-Nr. und weitere Zeilen unter der Position | Positionsbeschreibung | BT-154 |
| Zahlungsbedingung | Zahlungsbedingungen | BT-20 |
| AGB-Hinweis, Leistungstag, Lieferbedingung | Hinweis zur Rechnung | BT-22 |
| MwSt.-Betrag der Summenzeile | MwSt. laut Original | BT-110 |

Seitenköpfe und die leeren Zwischensummen am Seitenende („19,00 % 0,00") werden übersprungen, mehrseitige Rechnungen kommen damit vollständig an. Bepreiste Zeilen ohne eigene Positionsnummer (zum Beispiel Erstmusterkosten) werden als Unterposition angelegt.

Aus der Summe unter „Nettobetrag MwSt. MwSt.-Betrag Rechnungsbetrag" kommt auch der Steuersatz der Positionen (`_zaiSummen` in `js/parser.js`). Stehen die vier Werte nicht genau auf einer Höhe, liefert pdf.js sie auf zwei Zeilen („19,00 % 190,00" und darunter „1.000,00 1.190,00"). Bis 13.11.2026 erkannte der Parser nur die einzeilige Form. Bei der zweizeiligen stand die Rechnung dann mit 0 % MwSt. und Brutto gleich Netto da. Jetzt zählen beide Formen, die MwSt. ist der Betrag direkt hinter dem Satz, und die Summe gilt nur, wenn Netto + MwSt. = Brutto. Findet der Parser keine Summe, meldet die App das gleich beim Einlesen und fragt vor dem Export noch einmal nach.

Im Formular stehen die neuen Kopffelder unter den Zahlungsangaben. Jede Position hat einen Knopf „Details". Er klappt Positionsbeschreibung, Positionshinweis und Bestellposition auf. Ein Haken am Knopf zeigt, dass dort etwas eingetragen ist.

## MwSt. laut Original

ALF rundet die Steuer anders als der Konverter. Bei Rechnung 2026.001965 stehen im Original 186,69 € MwSt. und 1.169,31 € brutto, gerechnet ergeben sich 186,70 € und 1.169,32 €. Der Konverter übernimmt deshalb den Steuerbetrag aus dem PDF, wenn die Rechnung genau einen Steuersatz hat und die Abweichung höchstens 5 Cent beträgt. In der Zusammenfassung steht dann „(laut Original)". Weicht der Betrag stärker ab, etwa weil jemand Positionen geändert hat, rechnet der Konverter selbst. EN 16931 lässt solche Rundungsdifferenzen zu (BR-CO-17).

Auch beim Einzelpreis rechnet ALF mit mehr Stellen, als es druckt. Der Konverter nimmt den gedruckten Preis, wenn Menge mal Preis den gedruckten Gesamtpreis ergibt. Sonst nimmt er so wenige Nachkommastellen wie nötig, damit der Gesamtpreis stimmt.

## Rechnungsadresse des Kunden

Die XRechnung braucht eine elektronische Adresse des Empfängers (BT-49), und das muss das Rechnungspostfach des Kunden sein. Seit Ende Oktober 2026 druckt ALF sie auf die letzte Seite („Rechnungsempfänger: coc.invoice@…“). Steht diese Zeile im PDF, übernimmt der Konverter die Adresse (das gilt für alle Werke). Die Mail im Kopf („E-Mail: …“) gehört zum Ansprechpartner und geht nur zum Rechnungssteller, ebenso sein „Telefon:“. Das Empfängerfeld wird beim Laden eines PDFs geleert, damit keine Adresse aus einem früheren Beleg stehen bleibt.

Fehlt die Zeile (ältere Belege), greift die gemerkte Adresse: Die App merkt sich je Werk und Kunde die Adresse, an die exportiert wurde. Beim nächsten Beleg desselben Kunden schlägt sie die Adresse vor. Wird für einen bekannten Kunden eine andere Adresse eingetragen, ersetzt sie nach dem Export die gemerkte, ohne Nachfrage. Gesucht wird nach Kunden-Nr., dann nach USt-IdNr., dann nach dem Namen. Gespeichert wird in SharePoint (Dokumente/E-Rechnung/kunden-rechnungsmail.json), nicht im Code, weil die Seite öffentlich ist.

Trägt jemand eine Adresse der eigenen Firma ein (gleiche Domain wie die Verkäufer-Mail, die eigene Anmeldung oder eine Konzernadresse bei einem Kunden außerhalb des Konzerns), fragt der Export nach. Solche Adressen merkt sich die App nicht. Kunden mit Leitweg-ID brauchen keine Mail und werden nicht gemerkt.

Export und Mail gleichen die Adresse auch dann mit den gemerkten Adressen ab, wenn sie aus dem PDF kommt: Ist für den Kunden eine andere Adresse gemerkt oder gehört die Adresse im selben Werk zu einem anderen Kunden, fragt die App nach (`kundenMailAbweichung`). Eine Adresse, die keine Mailadresse ist, lässt sich nicht exportieren. Stehen mehrere Adressen im Feld, getrennt mit Semikolon, geht die Mail an alle, in der XML steht die erste, denn BT-49 ist genau eine Adresse.

Die Rechnungsmail („Mail erstellen“) geht als Outlook-Entwurf aus dem Vertriebspostfach von ZAI (Registry `_versandPostfach`). Senden klappt nur mit „Senden als“ oder „Senden im Auftrag von“ auf dieses Postfach. Gegrüßt wird vom Team statt vom Ansprechpartner (`_mailGruss`: „Ihr Team von der“, Firma, Zentrale), darunter steht das Vertriebspostfach. Die Kontakt-Mail aus der Rechnung kommt in der Mail nicht vor. Die .eml-Datei, die ohne Outlook-Zugriff entsteht, hat keinen festen Absender.

Admins pflegen die Liste unter Einstellungen, Abschnitt „Rechnungsadressen der Kunden". Dort lassen sich Einträge suchen, anlegen und löschen. Mehrere Kunden auf einmal gehen über „Mehrere auf einmal einfügen", eine Zeile je Kunde im Format `Werk;Kunden-Nr.;Kunde;Mail;Betreff;Cc`. Betreff und Cc sind freiwillig. Der Betreff gibt den Betreff der Rechnungsmail vor (siehe [Ausgangsrechnungen-EWA.md](Ausgangsrechnungen-EWA.md), Abschnitt Kontakt und Versand). Mit Tabulator getrennte Zeilen aus Excel gehen auch, dann ist jede Spalte eine eigene, auch eine leere, und Mail und Cc dürfen mehrere Adressen mit Semikolon tragen. Die Adressen unter Cc bekommen die Rechnungsmail in Kopie (Feld „Kopie der Mail (Cc)“ im Formular, Cc im Outlook-Entwurf), in der E-Rechnung steht nur die erste Adresse unter Mail (BT-49).

## Prüfung

- Alle 13 Rechnungs-PDFs aus den Oktober-Mails (eine der 14 Mails war doppelt) liest der Parser vollständig: Nummer, Kunde, Bestellung, Lieferschein, Positionen und Nettosumme stimmen mit dem Original überein, die Storno-Rechnung 2026.002056 kommt als Gutschrift mit Bezug auf 2026.002027.
- Die daraus erzeugten XRechnungen hat der KoSIT-Validator geprüft: 13 von 13 ohne Fehler und ohne Warnung.
- Tests im Repo: `node tests/zai-ausgang.test.js` (Parser mit erfundenem Beleg, Rundung) und `node tests/kundenmail.test.js` (Rechnungsadressen).

## Grenzen

- Belege ohne die Zeile „Rechnungsempfänger:“ brauchen beim ersten Mal je Kunde die Adresse von Hand oder aus den Einstellungen.
- Ein Postfach in der Anschrift („CS 10106“, „BP 12“, „Postfach 1234“) kommt in den Adresszusatz, die Straße davor bleibt Straße.
- Die Bestellnummer im Kopf (BT-13) ist die erste Best.Nr. im Beleg. Hat eine Rechnung Positionen aus mehreren Bestellungen, stehen die übrigen im Positionshinweis der jeweiligen Position.

Die lesbare PDF-Ansicht von XML-Dateien (/api/convert und Monitoring) zeigt die neuen Felder seit dem Deploy vom 26.10.2026. Die Rechnungsadresse des Kunden steht dort im Block Rechnungsempfänger unter der Anschrift, die Mail aus dem ALF-Kopf beim Rechnungssteller.

## Rechnungen an andere Werke der Gruppe

Auf einer Rechnung von Zaigler an Gienanth, Lintorf oder Meuselwitz stehen zwei Werke im Text. Der Briefkopf und der Fuß von Zaigler sind Grafik, unten steht dagegen die Rechnungsmail des Kunden („Rechnungsempfänger: …“). Den Aussteller bestimmt der Konverter deshalb in dieser Reihenfolge (`_detectCompany` in `js/parser.js`, seit 15.12.2026):

1. das Formular, nach dem der Beleg gelesen wird (Zaigler: „Beleg-Nr.“ und dihag-zaigler),
2. der Rechnungsfuß,
3. der erste Treffer im Text.

Die gedruckte Rechnungsmail des Kunden zählt dabei nie. Das gilt für alle Werke, `tests/interne-rechnungen.test.js` prüft jedes Werk an jedes andere. Anlass war die angehängte Seite „Betriebsurlaub zum Jahreswechsel“: Durch sie stand www.dihag-zaigler.com nicht mehr im Fußbereich, und die Rechnungen an Gienanth galten als Belege von EIS.
