# Markdown Magic 0.4.5 · Release candidate

## Deutsch

Mit **⌘F** kannst du jetzt nach ganzen Wörtern suchen und Groß- und Kleinschreibung berücksichtigen. Suchst du zum Beispiel nach „rot“, bleiben „rotbraun“ und „Rot“ mit beiden Filtern unverändert. Mit **⌘G** springst du vor, mit **⇧⌘G** zurück. Im Feld „Ersetzen durch“ ersetzt die Eingabetaste einen Treffer. **Esc** bringt dich zurück zum Text.

- Die Suche im Quelltext und im formatierten Text markiert nach Zeichen wie „İ“ wieder die richtige Stelle. „Alle ersetzen“ bleibt ein einzelner Rückgängig-Schritt.
- Beim Tabwechsel schließt sich die Suche. Die Gliederung überspringt Metadaten und Codebeispiele.
- Dateien mit ungültigen UTF-8-Daten oder Nullzeichen werden vor dem Bearbeiten und Überschreiben geschützt. Öffne in diesem Fall eine als UTF-8-Text gespeicherte Kopie.
- Wenn sich die Originaldatei beim Bewegen in einer anderen App ändert, behält Markdown Magic sie am bisherigen Ort. Über „Duplizieren“ kannst du deine eigenen Änderungen getrennt sichern.

## English

Use **⌘F** to match whole words, letter case or both. With both options enabled, replacing “red” leaves “redwood” and “Red” untouched. Press **⌘G** for the next match and **⇧⌘G** for the previous one. Return in the replacement field replaces one match. **Esc** returns focus to the document.

- Source and formatted editing keep search positions accurate after characters such as “İ”. Replace All takes a single undo step.
- Switching tabs closes the search bar. The outline skips metadata and code examples.
- Documents containing invalid UTF-8 or null characters are protected against editing and replacement. Open a copy saved as UTF-8 text.
- Moving a document preserves the original if another app changes it during the move. Use Duplicate to save local edits separately.
