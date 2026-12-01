const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createServer } = require('../scripts/dev-server.cjs');
const { startFixtures, configureFixtures } = require('./service-fixtures.cjs');

(async () => {
    const fixture = await startFixtures();
    configureFixtures(fixture);
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    const errors = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Europe/Amsterdam' });
        await context.addInitScript(() => {
            localStorage.setItem('onboarding_done', 'true');
        });
        await context.route('**/api/auth', route => route.fulfill({
            status: 200,
            json: { configured: true, user: null }
        }));
        await context.route('https://**/*', route => route.abort());

        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        page.on('pageerror', err => errors.push(err.message));

        await page.goto(base);
        // 1. Login dialog opens automatically on homepage without login and cannot be dismissed
        await page.waitForSelector('#account-popup[open].is-login-required');
        assert.equal(await page.locator('#cloud-email').isVisible(), true);
        assert.equal(await page.locator('#cloud-password').isVisible(), true);
        assert.equal(await page.locator('#cloud-auth-submit').isVisible(), true);
        assert.equal(await page.locator('#account-close').isHidden(), true);
        assert.equal(await page.locator('#cloud-return').isHidden(), true);

        // Escape does not dismiss the login dialog
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#account-popup').evaluate(el => el.open), true);

        // 2. Technical/admin AI settings are not present for unauthenticated users
        const forbidden = page.locator('#ai-provider, #ai-gemini-model, #ai-model, #gemini-free-key, #openai-personal-key, #custom-api-setup, #ollama-setup, #settings-section-user-ai, #settings-section-users');
        assert.equal(await forbidden.count(), 0);
        assert.equal(await page.locator('#home-ai-provider').isHidden(), true);

        assert.deepEqual(errors, []);
        console.log('PASS: unauthenticated-login-gate-browser checks geslaagd (loginveld niet weg te klikken, technische AI-instellingen verborgen).');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        await fixture.stop();
    }
})().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
