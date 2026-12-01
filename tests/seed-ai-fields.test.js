const test = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../ai-contract');

test('seed-info contract includes the four new fields and clean regenerate prompt', () => {
    const fillBuilt = contract.build('seed-info', {
        name: 'Tomaat Moneymaker',
        existingFields: { type: 'Groente', notes: 'Bestaande teeltinfo' }
    });
    assert.match(fillBuilt.system, /outdoor_nl/);
    assert.match(fillBuilt.system, /greenhouse_suitable/);
    assert.match(fillBuilt.system, /spacing/);
    assert.match(fillBuilt.system, /garden_wildlife_value/);
    assert.match(fillBuilt.prompt, /Bestaande velden:/);

    const regenBuilt = contract.build('seed-info', {
        name: 'Tomaat Moneymaker',
        regenerate: true,
        existingFields: { type: 'Groente', notes: 'Oude info' }
    });
    assert.match(regenBuilt.prompt, /Genereer alle AI-velden opnieuw/);
    assert.equal(regenBuilt.prompt.includes('Oude info'), false);
});

test('seed-info validate normalizes new fields while staying backwards compatible', () => {
    const legacy = contract.validate('seed-info', {
        notes: 'Teeltinfo',
        sow_months: ['maart'],
        harvest_months: ['juli']
    });
    assert.equal(legacy.notes, 'Teeltinfo');

    const conditional = contract.validate('seed-info', {
        notes: 'Teeltinfo',
        sow_months: ['maart'],
        harvest_months: ['juli'],
        outdoor_nl: 'Onder voorwaarden: warme, beschutte plek en uitplanten na half mei',
        greenhouse_suitable: 'JA',
        spacing: ' 50-60 cm; rijafstand 80 cm ',
        garden_wildlife_value: ' Onbekend '
    });
    assert.equal(conditional.outdoor_nl, 'onder voorwaarden');
    assert.equal(conditional.outdoor_nl_note, 'warme, beschutte plek en uitplanten na half mei');
    assert.equal(conditional.greenhouse_suitable, 'ja');
    assert.equal(conditional.spacing, '50-60 cm; rijafstand 80 cm');
    assert.equal(conditional.garden_wildlife_value, 'onbekend');

    const clearedNote = contract.validate('seed-info', {
        notes: 'Teeltinfo',
        sow_months: ['april'],
        harvest_months: ['augustus'],
        outdoor_nl: 'geschikt',
        outdoor_nl_note: 'Niet meer nodig',
        greenhouse_suitable: 'alleen voor opkweek',
        spacing: '30 cm',
        garden_wildlife_value: 'Bijen halen nectar uit de gele bloemen.'
    });
    assert.equal(clearedNote.outdoor_nl, 'geschikt');
    assert.equal(clearedNote.outdoor_nl_note, '');
    assert.equal(clearedNote.greenhouse_suitable, 'alleen voor opkweek');
    assert.equal(clearedNote.garden_wildlife_value, 'Bijen halen nectar uit de gele bloemen.');
});

test('seed-info scientificNameOnly builds dedicated prompt and normalizes certainty', () => {
    const built = contract.build('seed-info', { name: 'Tomaat Moneymaker', scientificNameOnly: true });
    assert.match(built.system, /botanische.*naam/i);
    assert.equal(built.prompt, '{"plant":"Tomaat Moneymaker"}');

    const certain = contract.validate('seed-info', { scientificName: ' "Solanum lycopersicum." ', certain: true }, { scientificNameOnly: true });
    assert.deepEqual(certain, { scientificName: 'Solanum lycopersicum', certain: true });

    const uncertain = contract.validate('seed-info', { scientificName: '', certain: false }, { scientificNameOnly: true });
    assert.deepEqual(uncertain, { scientificName: '', certain: false });

    const unknownWord = contract.validate('seed-info', { scientificName: 'Onbekend', certain: true }, { scientificNameOnly: true });
    assert.deepEqual(unknownWord, { scientificName: '', certain: false });
});
