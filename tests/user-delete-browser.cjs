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

    let users = [
        { id: '11111111-1111-4111-8111-111111111111', email: 'test1@example.test', name: 'Test Een', active: true, limit: 500, used: 3, remaining: 497, inputTokens: 100, outputTokens: 50 },
        { id: '22222222-2222-4222-8222-222222222222', email: 'test2@example.test', name: 'Test Twee', active: true, limit: 500, used: 0, remaining: 500, inputTokens: 0, outputTokens: 0 }
    ];
    let failNextDelete = true;
    const deleteCalls = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Europe/Amsterdam' });
        await context.addInitScript(() => {
            localStorage.setItem('onboarding_done', 'true');
            sessionStorage.setItem('kweekkompas_account_choice', 'cloud');
        });

        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== base && url.origin !== fixture.base) return route.abort();
            if (url.pathname === '/api/auth') {
                return route.fulfill({
                    json: {
                        authenticated: true,
                        user: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'admin@example.test', role: 'admin', name: 'Beheerder' }
                    }
                });
            }
            if (url.pathname === '/api/ai-config') {
                return route.fulfill({ json: { defaultProvider: 'ollama', providers: { ollama: { label: 'Ollama', configured: true, model: 'llama3:latest' } } } });
            }
            if (url.pathname === '/api/central-ai-config') {
                return route.fulfill({ json: { configured: true } });
            }
            if (url.pathname === '/api/ai-budget') {
                return route.fulfill({
                    json: { defaultLimit: 500, totalRequests: 3, totalInputTokens: 100, totalOutputTokens: 50, users }
                });
            }
            if (url.pathname === '/api/user-management') {
                const payload = route.request().postDataJSON();
                deleteCalls.push(payload);
                if (failNextDelete) {
                    failNextDelete = false;
                    return route.fulfill({ status: 503, json: { error: 'Tijdelijke serverfout bij verwijderen.' } });
                }
                users = users.filter(u => u.id !== payload.userId);
                return route.fulfill({ json: { ok: true, deletedUserId: payload.userId } });
            }
            return route.continue();
        });

        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        page.on('pageerror', err => errors.push(err.message));

        await page.goto(base);
        await page.waitForFunction(() => window.openSettingsSection);
        await page.evaluate(() => window.openSettingsSection('users'));
        await page.waitForSelector('#ai-budget-users .user-management-card', { state: 'attached' });
        assert.equal(await page.locator('.user-list-details').evaluate(el => el.open), false);
        await page.locator('.user-list-details > summary').click();
        assert.equal(await page.locator('#ai-budget-users .user-management-card').count(), 2);

        // 1. Click 'Account verwijderen' inside 'Account beheren' -> check modal content -> click 'Annuleren'
        const firstCard = page.locator('#ai-budget-users .user-management-card', { hasText: 'test1@example.test' });
        assert.equal(await firstCard.locator('.user-management-more').evaluate(el => el.open), false);
        await firstCard.locator('.user-management-more summary').click();
        await firstCard.locator('.user-delete-button').click();
        await page.waitForSelector('.user-delete-dialog[open]');

        const dialogText = await page.locator('.user-delete-dialog').innerText();
        assert.match(dialogText, /test1@example\.test/);
        assert.match(dialogText, /cloudtuin/i);
        assert.match(dialogText, /cloudfoto/i);
        assert.equal(await page.locator('.user-delete-dialog button', { hasText: 'Annuleren' }).count(), 1);
        assert.equal(await page.locator('.user-delete-dialog button', { hasText: 'Definitief verwijderen' }).count(), 1);

        await page.locator('.user-delete-dialog button', { hasText: 'Annuleren' }).click();
        await page.waitForFunction(() => !document.querySelector('.user-delete-dialog'));
        assert.equal(deleteCalls.length, 0);
        assert.equal(await page.locator('#ai-budget-users .user-management-card').count(), 2);

        // 2. Click 'Definitief verwijderen' when server fails -> card stays in list!
        await firstCard.locator('.user-delete-button').click();
        await page.waitForSelector('.user-delete-dialog[open]');
        await page.locator('.user-delete-dialog .user-delete-confirm').click();
        await page.waitForFunction(() => document.querySelector('.user-delete-dialog .service-status')?.textContent.includes('Tijdelijke serverfout'));
        assert.equal(await page.locator('#ai-budget-users .user-management-card').count(), 2);

        // 3. Click 'Definitief verwijderen' when server succeeds -> dialog closes and card is removed
        await page.locator('.user-delete-dialog .user-delete-confirm').click();
        await page.waitForFunction(() => document.querySelectorAll('#ai-budget-users .user-management-card').length === 1);
        assert.equal(await page.locator('.user-delete-dialog').count(), 0);
        assert.equal(await page.locator('#ai-budget-users .user-management-card', { hasText: 'test2@example.test' }).count(), 1);
        assert.deepEqual(deleteCalls.at(-1), { action: 'delete', userId: '11111111-1111-4111-8111-111111111111' });

        assert.deepEqual(errors, []);
        console.log('PASS: user-delete-browser checks geslaagd (annuleren, foutbehoud, definitief verwijderen).');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        await fixture.stop();
    }
})().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
