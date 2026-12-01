const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createServer } = require('../scripts/dev-server.cjs');
const { startFixtures } = require('./service-fixtures.cjs');

const outputDir = path.resolve(__dirname, '../scratch/seed-toolbar');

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
    fs.mkdirSync(outputDir, { recursive: true });
    const errors = [];

    const testSeeds = [
        { id: '101', naam: 'Amerikaanse amberboom', type: 'Boom', standplaats: 'Zon', status: 'Voorraad' },
        { id: '102', naam: 'Italiaanse cipres', type: 'Boom', standplaats: 'Zon', status: 'Voorraad' },
        { id: '103', naam: 'Mimosaboom', type: 'Boom', standplaats: 'Zon', status: 'Voorraad' },
        { id: '104', naam: 'Zonnebloem Teddy Bear', type: 'Bloem', standplaats: 'Zon', status: 'Voorraad', seedGroup: 'zonnebloemen' },
        { id: '105', naam: 'Tomaat Moneymaker', type: 'Groente', standplaats: 'Kas', status: 'Voorraad', seedGroup: 'tomaten' },
        { id: '106', naam: 'Komkommer Marketmore', type: 'Groente', standplaats: 'Zon', status: 'Voorraad', seedGroup: 'komkommer-augurk' },
        { id: '107', naam: 'Augurk Vorgebirgstraube', type: 'Groente', standplaats: 'Zon', status: 'Voorraad', seedGroup: 'komkommer-augurk' },
        { id: '108', naam: 'Reuzenzonnebloem', type: 'Sierplant', standplaats: 'Zon', status: 'Voorraad', seedGroup: 'zonnebloemen' }
    ];

    try {
        // Desktop 1440x900
        const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Europe/Amsterdam' });
        await desktopCtx.addInitScript(() => {
            localStorage.setItem('onboarding_done', 'true');
            sessionStorage.setItem('kweekkompas_account_choice', 'local');
        });
        const page = await desktopCtx.newPage();
        page.setDefaultTimeout(10000);
        page.on('pageerror', err => errors.push(err.message));

        await page.goto(base);
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(seeds => window.KweekLocalData.restore({ backupVersion: 1, seeds }), testSeeds);
        await page.reload();
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(() => window.switchView('list'));
        await page.waitForSelector('#seed-grid .seed-card');

        // 1. Check category and group options
        const catOptions = await page.locator('#category-filters option').evaluateAll(opts => opts.map(o => ({ value: o.value, label: o.textContent.trim() })));
        assert.deepEqual(catOptions[0], { value: 'Alles', label: 'Alle zaden' });
        assert(catOptions.some(o => o.value === 'Boom' && o.label === 'Boom'));
        assert(catOptions.some(o => o.value === 'Sierplant'));

        const groupOptions = await page.locator('#seed-group-filters option').evaluateAll(opts => opts.map(o => ({ value: o.value, label: o.textContent.trim() })));
        assert.deepEqual(groupOptions[0], { value: '', label: 'Alle groepen' });
        assert(groupOptions.some(o => o.value === 'zonnebloemen' && o.label === 'Zonnebloemen'));
        assert(groupOptions.some(o => o.value === 'tomaten' && o.label === 'Tomaten'));
        assert(groupOptions.some(o => o.value === 'komkommer-augurk' && o.label === 'Komkommer & augurk'));

        // 2. Default sort: Laatst toegevoegd (newest first: 108..101)
        assert.equal(await page.inputValue('#seed-sort-select'), 'latest');
        const cardNames = () => page.locator('#seed-grid .seed-card h3').evaluateAll(els => els.map(e => e.textContent.trim()));
        assert.equal((await cardNames())[0], 'Reuzenzonnebloem');

        // 3. Filter by Category = Boom, check screenshot on desktop
        await page.selectOption('#category-filters', 'Boom');
        assert.deepEqual(await cardNames(), ['Mimosaboom', 'Italiaanse cipres', 'Amerikaanse amberboom']);

        // Sort Naam A-Z and Naam Z-A on current selection
        await page.selectOption('#seed-sort-select', 'name-asc');
        assert.deepEqual(await cardNames(), ['Amerikaanse amberboom', 'Italiaanse cipres', 'Mimosaboom']);
        await page.selectOption('#seed-sort-select', 'name-desc');
        assert.deepEqual(await cardNames(), ['Mimosaboom', 'Italiaanse cipres', 'Amerikaanse amberboom']);

        await page.selectOption('#seed-sort-select', 'latest');
        await page.screenshot({ path: path.join(outputDir, 'desktop-1440.png') });

        // 4. Filter by Group only (Reset Category to Alles, Group = zonnebloemen)
        await page.selectOption('#category-filters', 'Alles');
        await page.selectOption('#seed-group-filters', 'zonnebloemen');
        assert.deepEqual((await cardNames()).sort(), ['Reuzenzonnebloem', 'Zonnebloem Teddy Bear']);

        // 5. Filter by Category + Group together (Category = Sierplant + Group = zonnebloemen)
        await page.selectOption('#category-filters', 'Sierplant');
        assert.deepEqual(await cardNames(), ['Reuzenzonnebloem']);

        // Reset filters
        await page.selectOption('#category-filters', 'Alles');
        await page.selectOption('#seed-group-filters', '');

        // 6. Desktop single-row geometry & no overflow
        const desktopGeom = await page.evaluate(() => {
            const ids = ['#category-filters', '#seed-group-filters', '#seed-sort-select', '#btn-review-seed-groups', '#btn-add-zaden-top'];
            const rects = ids.map(sel => {
                const r = document.querySelector(sel).getBoundingClientRect();
                return { sel, top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
            });
            const rowRect = document.querySelector('.seed-filter-row').getBoundingClientRect();
            const tops = rects.map(r => r.top);
            return {
                rects,
                maxTopDiff: Math.max(...tops) - Math.min(...tops),
                rowHeight: Math.round(rowRect.height),
                overflow: document.documentElement.scrollWidth > window.innerWidth
            };
        });
        assert.equal(desktopGeom.overflow, false, 'Geen horizontale overflow op desktop');
        assert(desktopGeom.maxTopDiff <= 4, `Alle 5 bedieningselementen op 1 rij (maxTopDiff=${desktopGeom.maxTopDiff})`);

        // 7. Action buttons: Groepen indelen & + Zaad toevoegen
        await page.click('#btn-review-seed-groups');
        await page.waitForSelector('#seed-group-review[open]');
        await page.click('#seed-group-cancel');
        await page.click('#btn-add-zaden-top');
        await page.waitForSelector('#view-add:not(.hidden)');
        await page.click('#btn-cancel-seed-draft');
        await page.waitForSelector('#view-list:not(.hidden)');

        await desktopCtx.close();

        // Mobile 390x844
        const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/Amsterdam' });
        await mobileCtx.addInitScript(() => {
            localStorage.setItem('onboarding_done', 'true');
            sessionStorage.setItem('kweekkompas_account_choice', 'local');
        });
        const mPage = await mobileCtx.newPage();
        mPage.setDefaultTimeout(10000);
        mPage.on('pageerror', err => errors.push(err.message));

        await mPage.goto(base);
        await mPage.waitForFunction(() => window.KweekLocalData);
        await mPage.evaluate(seeds => window.KweekLocalData.restore({ backupVersion: 1, seeds }), testSeeds);
        await mPage.reload();
        await mPage.waitForFunction(() => window.KweekLocalData);
        await mPage.evaluate(() => window.switchView('list'));
        await mPage.waitForSelector('#seed-grid .seed-card');

        const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        assert.equal(mobileOverflow, false, 'Geen horizontale overflow op mobiel');

        const mobileRects = await mPage.evaluate(() => {
            const ids = ['#category-filters', '#seed-group-filters', '#seed-sort-select', '#btn-review-seed-groups', '#btn-add-zaden-top'];
            return ids.map(sel => {
                const r = document.querySelector(sel).getBoundingClientRect();
                return { sel, top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right) };
            });
        });
        assert(mobileRects.every(r => r.right <= 390), 'Alle mobiele bedieningselementen passen binnen 390px');
        await mPage.locator('#view-list .seed-list-shell').screenshot({ path: path.join(outputDir, 'mobile-390.png') });
        await mobileCtx.close();

        assert.deepEqual(errors, []);
        console.log('PASS: seed-toolbar-browser checks geslaagd (desktop 1 rij, mobiel responsief, filteren, sorteren, beide acties).');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        await fixture.stop();
    }
})().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
