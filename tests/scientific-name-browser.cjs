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
    const requests = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Europe/Amsterdam' });
        await context.addInitScript(() => {
            localStorage.setItem('onboarding_done', 'true');
            sessionStorage.setItem('kweekkompas_account_choice', 'local');
        });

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
                requests.push(payload);
                if (payload.scientificNameOnly === true) {
                    if (payload.name.includes('Onzeker')) {
                        return route.fulfill({ json: { scientificName: '', certain: false } });
                    }
                    if (payload.name.includes('Basilicum')) {
                        return route.fulfill({ json: { scientificName: 'Ocimum basilicum', certain: true } });
                    }
                    return route.fulfill({ json: { scientificName: 'Solanum lycopersicum', certain: true } });
                }
                return route.fulfill({
                    json: {
                        name: payload.name,
                        type: 'Groente',
                        standplaats: 'Zon',
                        waterbehoefte: 'Gemiddeld',
                        outdoor_nl: 'geschikt',
                        outdoor_nl_note: '',
                        greenhouse_suitable: 'ja',
                        sow_months: ['maart', 'april'],
                        harvest_months: ['juli', 'augustus'],
                        spacing: '45 cm',
                        garden_wildlife_value: 'Bijen bezoeken de bloemen.',
                        notes: 'Teeltinformatie.',
                        nutrition: 'Bij aanplant: Compost.\nTijdens groei: Volg etiket.\nWanneer/hoe vaak: Volg etiket.\nLet op: Niet overbemesten.',
                        tags: ['Eetbaar'],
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
            id: 'existing-no-sci',
            naam: 'Basilicum Genovese',
            type: 'Kruid',
            standplaats: 'Zon',
            water: 'Gemiddeld',
            status: 'Voorraad',
            zaaitijd: 'Mrt, Apr',
            oogsttijd: 'Jul, Aug',
            beschrijving: 'Bestaande teeltinfo.',
            voeding: 'Bestaande voeding.',
            tags: ['Eetbaar']
        };
        await page.evaluate(seed => window.KweekLocalData.restore({ backupVersion: 1, seeds: [seed] }), existingSeed);
        await page.reload();
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(() => window.switchView('list'));

        // 1. Bestaand zaad zonder wetenschappelijke naam: ondertitel ontbreekt op detailpagina
        await page.click('#seed-card-existing-no-sci');
        await page.waitForSelector('#view-detail:not(.hidden)');
        assert.equal(await page.locator('#view-detail .detail-scientific-name').count(), 0);

        // Open Bewerken: 'Vul info aan met AI' en 'Opnieuw' slaan wetenschappelijke naam over
        await page.click('#btn-detail-edit');
        await page.waitForSelector('#view-add:not(.hidden)');
        await page.click('#btn-auto-fill-info');
        await page.waitForFunction(() => document.getElementById('plantafstand').value === '45 cm');
        assert.equal(await page.inputValue('#scientific-name'), '');
        await page.click('#btn-reset-ai-fields');
        await page.waitForFunction(count => count >= 2, requests.length);
        assert.equal(await page.inputValue('#scientific-name'), '');

        // Klik 'Vraag AI': vult alleen de botanische naam in
        await page.click('#btn-ask-scientific-name');
        await page.waitForFunction(() => document.getElementById('scientific-name').value === 'Ocimum basilicum');
        assert.equal(requests[requests.length - 1].scientificNameOnly, true);

        // Opslaan, herladen en detailpagina controleren
        await page.click('#btn-submit-form');
        await page.waitForSelector('#view-list:not(.hidden)');
        assert.equal(await page.locator('#seed-card-existing-no-sci .detail-scientific-name').count(), 0);
        assert.equal((await page.locator('#seed-card-existing-no-sci').innerText()).includes('Ocimum basilicum'), false);

        await page.reload();
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(() => window.switchView('list'));
        await page.click('#seed-card-existing-no-sci');
        await page.waitForSelector('#view-detail:not(.hidden)');
        assert.equal(await page.locator('#view-detail .detail-scientific-name').innerText(), 'Ocimum basilicum');

        // Controleer volgorde (direct onder h1 en boven badges) en styling (italic serif, links uitgelijnd)
        const layoutInfo = await page.evaluate(() => {
            const heading = document.querySelector('#view-detail .detail-heading');
            const children = Array.from(heading.children).map(el => el.className || el.tagName);
            const sci = heading.querySelector('.detail-scientific-name');
            const style = getComputedStyle(sci);
            const h1Rect = heading.querySelector('h1').getBoundingClientRect();
            const sciRect = sci.getBoundingClientRect();
            return {
                children,
                fontStyle: style.fontStyle,
                fontFamily: style.fontFamily,
                textAlign: style.textAlign,
                leftDiff: Math.abs(h1Rect.left - sciRect.left)
            };
        });
        assert.deepEqual(layoutInfo.children, ['H1', 'detail-scientific-name', 'detail-heading-badges']);
        assert.equal(layoutInfo.fontStyle, 'italic');
        assert.match(layoutInfo.fontFamily.toLowerCase(), /georgia|times|serif/);
        assert.equal(layoutInfo.textAlign, 'left');
        assert(layoutInfo.leftDiff <= 1, 'Links uitgelijnd met titel');

        // 2. Nieuw zaad: 'Vraag AI' vult in, gebruiker kan aanpassen, 'Vul info aan met AI' en 'Opnieuw' overschrijven niet, en onzeker antwoord behoudt invoer
        await page.evaluate(() => window.openAddForm());
        await page.waitForSelector('#view-add:not(.hidden)');
        await page.fill('#naam', 'Tomaat Moneymaker');
        await page.click('#btn-ask-scientific-name');
        await page.waitForFunction(() => document.getElementById('scientific-name').value === 'Solanum lycopersicum');

        await page.fill('#scientific-name', 'Solanum lycopersicum eigen');
        await page.click('#btn-auto-fill-info');
        await page.waitForFunction(() => document.getElementById('plantafstand').value === '45 cm');
        assert.equal(await page.inputValue('#scientific-name'), 'Solanum lycopersicum eigen');

        await page.click('#btn-reset-ai-fields');
        await page.waitForFunction(() => !document.getElementById('btn-reset-ai-fields').disabled);
        assert.equal(await page.inputValue('#scientific-name'), 'Solanum lycopersicum eigen');

        // Onzekere plantnaam: laat huidige invoer staan en toont korte melding
        await page.fill('#naam', 'Onzeker gewas');
        await page.click('#btn-ask-scientific-name');
        await page.waitForSelector('#scientific-name-status:not(.hidden)');
        assert.equal(await page.inputValue('#scientific-name'), 'Solanum lycopersicum eigen');
        assert.match(await page.locator('#scientific-name-status').innerText(), /onzeker/i);

        // Opslaan nieuw zaad en tonen op detailpagina
        await page.fill('#naam', 'Tomaat Moneymaker');
        await page.click('#btn-submit-form');
        await page.waitForSelector('#view-list:not(.hidden)');
        await page.locator('.seed-card', { hasText: 'Tomaat Moneymaker' }).click();
        await page.waitForSelector('#view-detail:not(.hidden)');
        assert.equal(await page.locator('#view-detail .detail-scientific-name').innerText(), 'Solanum lycopersicum eigen');

        assert.deepEqual(errors, []);
        console.log('PASS: scientific-name-browser checks geslaagd.');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        await fixture.stop();
    }
})().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
