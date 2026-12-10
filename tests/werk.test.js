// node tests/werk.test.js
// api/src/werk.js: Werk am Aussteller und am Empfänger. MEG über Firmenname und USt-IdNr. (10.12.2026).
const assert = require('assert');
const { detectWerkFromBuyer, detectWerkFromSeller } = require('../api/src/werk');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

gleich(detectWerkFromSeller({ steller: 'Meuselwitz Guss Eisengießerei GmbH', stellerVat: 'DE150528912' }), 'MEG', 'MEG als Aussteller');
gleich(detectWerkFromSeller({ steller: 'MEG', stellerVat: 'DE150528912' }), 'MEG', 'MEG an der USt-IdNr.');
gleich(detectWerkFromBuyer({ empfaenger: 'Meuselwitz Guss Eisengießerei GmbH', empfaengerOrt: 'Meuselwitz' }), 'MEG', 'MEG als Empfänger');
gleich(detectWerkFromSeller({ steller: 'Containerdienst Muster Meuselwitz GmbH', stellerVat: 'DE999999999' }), '', 'Firma aus der Stadt Meuselwitz ist nicht MEG');
gleich(detectWerkFromBuyer({ empfaenger: 'Muster Recycling GmbH', empfaengerOrt: 'Meuselwitz' }), '', 'Kunde in Meuselwitz ist nicht MEG');
gleich(detectWerkFromBuyer({ empfaenger: 'SHB Stahl- und Hartgusswerk Bösdorf GmbH', empfaengerOrt: 'Leipzig' }), 'SHB', 'SHB unverändert');

console.log(`werk: ${n} Prüfungen ok`);
