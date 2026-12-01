const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createServer } = require('../scripts/dev-server.cjs');
const { startFixtures } = require('./service-fixtures.cjs');

const outputDir = path.resolve(__dirname, '../scratch/wishlist-redesign');

function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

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

    const initialWishlist = [
        { id: 'w1', name: 'Slazaden', type: 'seed', link: '', note: '', image: '' },
        { id: 'w2', name: 'Rode chilipeper', type: 'seed', link: '', note: '', image: 'assets/starters/tomaat.png' },
        { id: 'w3', name: 'Compost', type: 'item', link: 'https://example.test/compost', note: '6 × 40 liter', image: 'assets/starters/courgette.png' },
        { id: 'w4', name: 'Aubergine Bianca sfumata di rosa', type: 'seed', link: '', note: '', image: 'assets/starters/basilicum.png' }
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
        await page.evaluate(wishlist => window.KweekLocalData.restore({ backupVersion: 1, seeds: [], wishlist }), initialWishlist);
        await page.reload();
        await page.waitForFunction(() => window.KweekLocalData);
        await page.evaluate(() => window.switchView('wishlist'));
        await page.waitForSelector('#wishlist-items .wish-item-card');

        // Search input removed
        assert.equal(await page.locator('#wishlist-search-input').count(), 0);

        // Hero block check
        assert.equal(await page.locator('#wishlist-new-heading').innerText(), 'Nieuwe wens');
        assert.equal(await page.locator('#wishlist-quick-input').getAttribute('placeholder'), 'Naam van een zaad of tuinspul');
        assert.equal((await page.locator('#btn-add-wish-quick').innerText()).trim(), '+ Toevoegen');

        const desktopLayout = await page.evaluate(() => {
            const inputRect = document.getElementById('wishlist-quick-input').getBoundingClientRect();
            const btnRect = document.getElementById('btn-add-wish-quick').getBoundingClientRect();
            const svgRect = document.querySelector('.wishlist-botanical-art').getBoundingClientRect();
            const cards = Array.from(document.querySelectorAll('#wishlist-items .wish-item-card')).map(c => c.getBoundingClientRect());
            const imgRect = document.querySelector('#wishlist-items .wish-img-box').getBoundingClientRect();
            return {
                inputRect: { left: inputRect.left, right: inputRect.right, top: inputRect.top, bottom: inputRect.bottom },
                btnRect: { left: btnRect.left, right: btnRect.right, top: btnRect.top, bottom: btnRect.bottom },
                svgRect: { left: svgRect.left, right: svgRect.right, top: svgRect.top, bottom: svgRect.bottom },
                cardsPerFirstRow: cards.filter(c => Math.abs(c.top - cards[0].top) <= 4).length,
                imgWidth: Math.round(imgRect.width),
                imgHeight: Math.round(imgRect.height),
                overflow: document.documentElement.scrollWidth > window.innerWidth
            };
        });
        assert.equal(desktopLayout.overflow, false, 'Geen horizontale overflow op desktop');
        assert.equal(desktopLayout.cardsPerFirstRow, 2, 'Twee kaarten per rij op desktop');
        assert.equal(desktopLayout.imgWidth, desktopLayout.imgHeight, 'Thumbnail is vierkant');
        assert(desktopLayout.imgWidth >= 110, 'Thumbnail is ruim');
        assert.equal(rectsOverlap(desktopLayout.inputRect, desktopLayout.svgRect), false, 'SVG overlapt invoerveld niet op desktop');
        assert.equal(rectsOverlap(desktopLayout.btnRect, desktopLayout.svgRect), false, 'SVG overlapt knop niet op desktop');

        await page.screenshot({ path: path.join(outputDir, 'desktop-1440.png') });

        // Test adding via quick input
        await page.fill('#wishlist-quick-input', 'Gieter 10L');
        await page.click('#btn-add-wish-quick');
        assert.equal(await page.locator('#wishlist-items .wish-item-card').count(), 5);

        // Test filters: Alles, Zaden, Spullen
        await page.click('[data-wish-filter="seed"]');
        assert.equal(await page.locator('[data-wish-filter="seed"]').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#wishlist-items .wish-item-card').count(), 3);

        await page.click('[data-wish-filter="item"]');
        assert.equal(await page.locator('[data-wish-filter="item"]').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#wishlist-items .wish-item-card').count(), 2);

        await page.click('[data-wish-filter="all"]');
        assert.equal(await page.locator('#wishlist-items .wish-item-card').count(), 5);

        // Test card actions: Bewerken opens modal, Bekijk online exists on Compost, Naar zaden converts seed, Delete removes item
        const compostCard = page.locator('#wishlist-items .wish-item-card', { hasText: 'Compost' });
        assert.equal(await compostCard.locator('button', { hasText: 'Bekijk online' }).count(), 1);
        await compostCard.locator('button', { hasText: 'Bewerken' }).click();
        await page.waitForSelector('#wishlist-detail-modal:not(.hidden)');
        await page.click('#btn-cancel-wish-draft');
        await page.waitForFunction(() => document.getElementById('wishlist-detail-modal').classList.contains('hidden'));

        // Convert Slazaden to seed
        const slaCard = page.locator('#wishlist-items .wish-item-card', { hasText: 'Slazaden' });
        await slaCard.locator('.btn-convert-seed').click();
        await page.waitForFunction(() => document.querySelectorAll('#wishlist-items .wish-item-card').length === 4);

        // Delete Gieter 10L
        page.once('dialog', d => d.accept());
        const gieterCard = page.locator('#wishlist-items .wish-item-card', { hasText: 'Gieter 10L' });
        await gieterCard.locator('.wish-card-delete').click();
        await page.waitForFunction(() => document.querySelectorAll('#wishlist-items .wish-item-card').length === 3);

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
        await mPage.evaluate(wishlist => window.KweekLocalData.restore({ backupVersion: 1, seeds: [], wishlist }), initialWishlist);
        await mPage.reload();
        await mPage.waitForFunction(() => window.KweekLocalData);
        await mPage.evaluate(() => window.switchView('wishlist'));
        await mPage.waitForSelector('#wishlist-items .wish-item-card');

        const mobileLayout = await mPage.evaluate(() => {
            const inputRect = document.getElementById('wishlist-quick-input').getBoundingClientRect();
            const btnRect = document.getElementById('btn-add-wish-quick').getBoundingClientRect();
            const svgRect = document.querySelector('.wishlist-botanical-art').getBoundingClientRect();
            const cards = Array.from(document.querySelectorAll('#wishlist-items .wish-item-card')).map(c => c.getBoundingClientRect());
            return {
                inputRect: { left: inputRect.left, right: inputRect.right, top: inputRect.top, bottom: inputRect.bottom },
                btnRect: { left: btnRect.left, right: btnRect.right, top: btnRect.top, bottom: btnRect.bottom },
                svgRect: { left: svgRect.left, right: svgRect.right, top: svgRect.top, bottom: svgRect.bottom },
                cardsPerFirstRow: cards.filter(c => Math.abs(c.top - cards[0].top) <= 4).length,
                overflow: document.documentElement.scrollWidth > window.innerWidth
            };
        });
        assert.equal(mobileLayout.overflow, false, 'Geen horizontale overflow op mobiel');
        assert.equal(mobileLayout.cardsPerFirstRow, 1, 'Eén kaart per rij op mobiel');
        assert.equal(rectsOverlap(mobileLayout.inputRect, mobileLayout.svgRect), false, 'SVG overlapt invoerveld niet op mobiel');
        assert.equal(rectsOverlap(mobileLayout.btnRect, mobileLayout.svgRect), false, 'SVG overlapt knop niet op mobiel');

        await mPage.screenshot({ path: path.join(outputDir, 'mobile-390.png') });
        await mobileCtx.close();

        assert.deepEqual(errors, []);
        console.log('PASS: wishlist-redesign-browser checks geslaagd (desktop 2-col, mobiel 1-col, toevoegen, filteren, kaartacties).');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        await fixture.stop();
    }
})().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
