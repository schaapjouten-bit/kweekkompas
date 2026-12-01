const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createServer } = require('../scripts/dev-server.cjs');
const { startFixtures } = require('./service-fixtures.cjs');

(async () => {
    const fixture = await startFixtures();
    Object.assign(process.env, {
        SUPABASE_URL: fixture.base,
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
        KWEEK_LOCAL_DEV: 'true'
    });
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    const errors = [];
    const aiRequests = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Europe/Amsterdam' });
        await context.addInitScript(() => {
            localStorage.setItem('onboarding_done', 'true');
            sessionStorage.setItem('kweekkompas_account_choice', 'local');
        });

        let aiCallCount = 0;
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== base && url.origin !== fixture.base) return route.abort();
            if (url.pathname === '/api/ai-config') {
                return route.fulfill({
                    json: {
                        defaultProvider: 'ollama',
                        providers: { ollama: { label: 'Ollama', configured: true, model: 'llama3:latest' } }
                    }
                });
            }
            if (url.pathname === '/api/seed-info') {
                const payload = route.request().postDataJSON();
                aiRequests.push(payload);
                aiCallCount += 1;
                if (payload.regenerate === true) {
                    return route.fulfill({
                        json: {
                            name: payload.name,
                            type: 'Groente',
                            standplaats: 'Kas',
                            waterbehoefte: 'Hoog',
                            outdoor_nl: 'ongeschikt',
                            outdoor_nl_note: '',
                            greenhouse_suitable: 'ja',
                            sow_months: ['februari', 'maart'],
                            harvest_months: ['juli', 'augustus', 'september'],
                            spacing: '50-60 cm; rijafstand 80 cm',
                            garden_wildlife_value: 'onbekend',
                            notes: 'Volledig opnieuw gegenereerde teeltinformatie.',
                            nutrition: 'Bij aanplant: Rijpe compost.\nTijdens groei: Tomatenvoeding.\nWanneer/hoe vaak: Volg het etiket.\nLet op: Gelijkmatig water geven.',
                            tags: ['Warmte nodig', 'Eetbaar'],
                            confidence: 'hoog',
                            needs_review: true
                        }
                    });
                }
                if (payload.name.includes('Moneymaker')) {
                    return route.fulfill({
                        json: {
                            name: payload.name,
                            type: 'Kruid',
                            standplaats: 'Halfschaduw',
                            waterbehoefte: 'Laag',
                            outdoor_nl: 'onder voorwaarden',
                            outdoor_nl_note: 'Warme, beschutte plek en uitplanten na half mei',
                            greenhouse_suitable: 'ja',
                            sow_months: ['januari'],
                            harvest_months: ['oktober'],
                            spacing: '45-50 cm; rijafstand 75 cm',
                            garden_wildlife_value: 'De gele bloemen leveren stuifmeel voor hommels door trillingsbestuiving.',
                            notes: 'Nieuwe tekst die niet mag overschrijven',
                            nutrition: 'Nieuwe voeding die niet mag overschrijven',
                            tags: ['Beginner'],
                            confidence: 'hoog',
                            needs_review: true
                        }
                    });
                }
                return route.fulfill({
                    json: {
                        name: payload.name,
                        type: 'Kruid',
                        standplaats: 'Zon',
                        waterbehoefte: 'Gemiddeld',
                        outdoor_nl: 'onder voorwaarden',
                        outdoor_nl_note: 'Pas na half mei buiten op een warme plek',
                        greenhouse_suitable: 'alleen voor opkweek',
                        sow_months: ['maart', 'april'],
                        harvest_months: ['juli', 'augustus'],
                        spacing: '25-30 cm',
                        garden_wildlife_value: 'Bloeiende toppen trekken veel bijen en zweefvliegen aan.',
                        notes: 'Basilicum teeltadvies.',
                        nutrition: 'Bij aanplant: Luchtige potgrond.\nTijdens groei: Matig voeden.\nWanneer/hoe vaak: Volg het etiket.\nLet op: Geen natte voeten.',
                        tags: ['Bijvriendelijk', 'Eetbaar'],
                        confidence: 'hoog',
                        needs_review: true
                    }
                });
            }
            return route.continue();
        });

        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        page.on('pageerror', err => errors.push(err.message));

        await page.goto(base);
        await page.waitForFunction(() => window.KweekLocalData);

        const existingSeed = {
            id: 'seed-existing-1',
            naam: 'Tomaat Moneymaker',
            scientificName: 'Solanum lycopersicum',
            code: 'K12',
            type: 'Groente',
            standplaats: 'Zon',
            water: 'Gemiddeld',
            status: 'Gezaaid',
            sownAt: '2026-11-30',
            zaaitijd: 'Mrt, Apr',
            oogsttijd: 'Jul, Aug',
            beschrijving: 'Eerder ingevulde teeltinformatie.',
            voeding: 'Eerder ingevulde voeding.',
            ervaringen: 'Eigen notitie blijft intact.',
            tags: ['Eetbaar'],
            images: [{ url: 'assets/starters/courgette.png', id: 'custom-1', caption: 'Eigen foto' }],
            featuredImageUrl: 'assets/starters/courgette.png',
            isFavorite: false
        };

        await page.evaluate(seed => window.KweekLocalData.restore({ backupVersion: 1, seeds: [seed] }), existingSeed);
        await page.reload();
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(() => window.switchView('list'));

        // 1. Open bestaande zaadkaart, klik Bewerken, klik 'Vul info aan met AI'
        await page.click('#seed-card-seed-existing-1');
        await page.waitForSelector('#view-detail:not(.hidden)');
        await page.click('#btn-detail-edit');
        await page.waitForSelector('#view-add:not(.hidden)');

        await page.click('#btn-auto-fill-info');
        await page.waitForFunction(count => count >= 1, aiCallCount);
        await page.waitForFunction(() => document.getElementById('plantafstand').value.includes('45-50 cm'));

        // Controleer dat de 4 nieuwe velden zijn ingevuld
        assert.equal(await page.inputValue('#buitenteelt-nl'), 'onder voorwaarden');
        assert.equal(await page.inputValue('#buitenteelt-voorwaarden'), 'Warme, beschutte plek en uitplanten na half mei');
        assert.equal(await page.inputValue('#kas-geschikt'), 'ja');
        assert.equal(await page.inputValue('#plantafstand'), '45-50 cm; rijafstand 75 cm');
        assert.equal(await page.inputValue('#tuinleven-waarde'), 'De gele bloemen leveren stuifmeel voor hommels door trillingsbestuiving.');

        // Controleer dat eerdere waarden en persoonlijke gegevens intact zijn gebleven
        assert.equal(await page.inputValue('#type'), 'Groente');
        assert.equal(await page.inputValue('#standplaats'), 'Zon');
        assert.equal(await page.inputValue('#water'), 'Gemiddeld');
        assert.equal(await page.inputValue('#beschrijving'), 'Eerder ingevulde teeltinformatie.');
        assert.equal(await page.inputValue('#voeding'), 'Eerder ingevulde voeding.');
        assert.equal(await page.inputValue('#code'), 'K12');
        assert.equal(await page.inputValue('#status'), 'Gezaaid');
        assert.equal(await page.inputValue('#sownAt'), '2026-11-30');
        assert.equal(await page.inputValue('#ervaringen'), 'Eigen notitie blijft intact.');
        const activeTagsAfterFill = await page.locator('.tag-picker-chip.active').evaluateAll(els => els.map(e => e.dataset.tag));
        assert.deepEqual(activeTagsAfterFill, ['Eetbaar']);

        // Opslaan, herladen en zaadkaart heropenen
        await page.click('#btn-submit-form');
        await page.waitForSelector('#view-list:not(.hidden)');
        await page.reload();
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(() => window.switchView('list'));
        await page.click('#seed-card-seed-existing-1');
        await page.waitForSelector('#view-detail:not(.hidden)');

        const detailText = await page.locator('#detail-page-body').innerText();
        assert.match(detailText, /Buitenteelt in Nederland/);
        assert.match(detailText, /Onder voorwaarden — Warme, beschutte plek en uitplanten na half mei/);
        assert.match(detailText, /Geschikt voor de kas/);
        assert.match(detailText, /45-50 cm; rijafstand 75 cm/);
        assert.match(detailText, /Waarde voor het tuinleven/);
        assert.match(detailText, /stuifmeel voor hommels/);
        assert.match(detailText, /Eerder ingevulde teeltinformatie\./);
        assert.match(detailText, /Eerder ingevulde voeding\./);
        assert.match(detailText, /Eigen notitie blijft intact\./);
        assert.match(detailText, /K12/);

        // 2. Test 'Opnieuw' op dezelfde kaart: regenereert AI-info maar behoudt code/fase/zaaidatum/foto's/eigen notities
        await page.click('#btn-detail-edit');
        await page.waitForSelector('#view-add:not(.hidden)');
        await page.click('#btn-reset-ai-fields');
        await page.waitForFunction(() => document.getElementById('buitenteelt-nl').value === 'ongeschikt');

        const regenReq = aiRequests[aiRequests.length - 1];
        assert.equal(regenReq.regenerate, true);
        assert.deepEqual(regenReq.existingFields, {});

        assert.equal(await page.inputValue('#standplaats'), 'Kas');
        assert.equal(await page.inputValue('#water'), 'Hoog');
        assert.equal(await page.inputValue('#buitenteelt-nl'), 'ongeschikt');
        assert.equal(await page.inputValue('#buitenteelt-voorwaarden'), '');
        assert.equal(await page.inputValue('#kas-geschikt'), 'ja');
        assert.equal(await page.inputValue('#plantafstand'), '50-60 cm; rijafstand 80 cm');
        assert.equal(await page.inputValue('#tuinleven-waarde'), 'onbekend');
        assert.equal(await page.inputValue('#beschrijving'), 'Volledig opnieuw gegenereerde teeltinformatie.');
        const activeTagsAfterRegen = (await page.locator('.tag-picker-chip.active').evaluateAll(els => els.map(e => e.dataset.tag))).sort();
        assert.deepEqual(activeTagsAfterRegen, ['Eetbaar', 'Warmte nodig']);

        // Persoonlijke gegevens en eigen foto's blijven behouden
        assert.equal(await page.inputValue('#code'), 'K12');
        assert.equal(await page.inputValue('#status'), 'Gezaaid');
        assert.equal(await page.inputValue('#sownAt'), '2026-11-30');
        assert.equal(await page.inputValue('#ervaringen'), 'Eigen notitie blijft intact.');
        const gallerySrcs = await page.locator('#unified-image-gallery img').evaluateAll(imgs => imgs.map(i => i.getAttribute('src')));
        assert.deepEqual(gallerySrcs, ['assets/starters/courgette.png']);

        await page.click('#btn-submit-form');
        await page.waitForSelector('#view-list:not(.hidden)');
        await page.click('#seed-card-seed-existing-1');
        await page.waitForSelector('#view-detail:not(.hidden)');
        const regenDetailText = await page.locator('#detail-page-body').innerText();
        assert.match(regenDetailText, /Ongeschikt/);
        assert.match(regenDetailText, /Onbekend/);
        assert.match(regenDetailText, /50-60 cm; rijafstand 80 cm/);

        // 3. Nieuw zaad toevoegen: 'Vul info aan met AI' vult alles in en 2e klik overschrijft niets
        await page.evaluate(() => window.openAddForm());
        await page.waitForSelector('#view-add:not(.hidden)');
        await page.fill('#naam', 'Basilicum Genovese');
        await page.click('#btn-auto-fill-info');
        await page.waitForFunction(() => document.getElementById('plantafstand').value === '25-30 cm');
        assert.equal(await page.inputValue('#type'), 'Kruid');
        assert.equal(await page.inputValue('#kas-geschikt'), 'alleen voor opkweek');
        assert.equal(await page.inputValue('#buitenteelt-nl'), 'onder voorwaarden');

        // Tweede klik op 'Vul info aan met AI' mag ingevulde selects/velden niet overschrijven
        await page.fill('#plantafstand', '30 cm eigen waarde');
        await page.click('#btn-auto-fill-info');
        await page.waitForFunction(count => count >= 4, aiCallCount);
        assert.equal(await page.inputValue('#plantafstand'), '30 cm eigen waarde');
        assert.equal(await page.inputValue('#type'), 'Kruid');

        // Verwijderknopje naast Bewerk op detailpagina controleren
        await page.click('#btn-submit-form');
        await page.waitForSelector('#view-list:not(.hidden)');
        await page.locator('.seed-card', { hasText: 'Basilicum Genovese' }).click();
        await page.waitForSelector('#view-detail:not(.hidden)');
        assert.equal(await page.locator('#btn-detail-delete').isVisible(), true);
        page.once('dialog', d => d.accept());
        await page.click('#btn-detail-delete');
        await page.waitForSelector('#view-list:not(.hidden)');
        assert.equal(await page.locator('.seed-card', { hasText: 'Basilicum Genovese' }).count(), 0);

        assert.deepEqual(errors, []);
        console.log('PASS: seed-ai-fill-browser checks geslaagd (aanvullen, opslaan/heropenen, opnieuw, nieuw zaad).');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        await fixture.stop();
    }
})().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
