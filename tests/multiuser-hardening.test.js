const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const dns = require('node:dns/promises');
const https = require('node:https');

const { handler: photoSearch } = require('../netlify/functions/_shared/photo-search');
const { handler: productSearch } = require('../netlify/functions/_shared/product-search');
const { handler: aiConfig } = require('../netlify/functions/_shared/ai-config');
const { handler: aiModels } = require('../netlify/functions/_shared/ai-models');
const { endpoint } = require('../netlify/functions/_shared/lib/http');
const { handler: cloudSync } = require('../netlify/functions/_shared/cloud-sync');
const { handlePhotoAccess } = require('../netlify/functions/_shared/photos');
const photoAccess = endpoint(handlePhotoAccess);
const { handler: userManagement } = require('../netlify/functions/_shared/user-management');
const { handler: siteContent } = require('../netlify/functions/_shared/site-content');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const INVITED_ID = '33333333-3333-4333-8333-333333333333';

function withEnv(vars, fn) {
    const prev = {};
    for (const key of Object.keys(vars)) {
        prev[key] = process.env[key];
        if (vars[key] === undefined) delete process.env[key];
        else process.env[key] = vars[key];
    }
    return Promise.resolve().then(fn).finally(() => {
        for (const key of Object.keys(vars)) {
            if (prev[key] === undefined) delete process.env[key];
            else process.env[key] = prev[key];
        }
    });
}

function postEvent(body, cookie = 'kk_access=user-tok', origin = 'https://kweekkompas.netlify.app') {
    const host = new URL(origin).host;
    return {
        httpMethod: 'POST',
        headers: { host, origin, cookie, 'x-forwarded-proto': origin.startsWith('https:') ? 'https' : 'http' },
        body: JSON.stringify(body)
    };
}

test('photo-search: reserves/commits budget for regular users, refunds on failure, returns 429 on limit, bypasses for admin', async () => {
    const oldFetch = global.fetch;
    let role = 'user';
    let reserveResult = 'reserved';
    let failCommons = false;
    const budgetCalls = [];

    global.fetch = async (url, options = {}) => {
        const u = new URL(url);
        if (u.pathname === '/auth/v1/user') {
            return Response.json({ id: role === 'admin' ? ADMIN_ID : USER_ID, email: 'u@example.test', is_anonymous: false, app_metadata: { kweek_role: role } });
        }
        if (u.pathname === '/rest/v1/rpc/kweek_ai_budget') {
            const body = JSON.parse(options.body);
            budgetCalls.push(body);
            if (body.p_action === 'reserve') return Response.json({ result: reserveResult });
            return Response.json({ ok: true });
        }
        if (u.hostname === 'commons.wikimedia.org') {
            if (failCommons) return Response.json({}, { status: 503 });
            return Response.json({
                query: {
                    pages: [{
                        pageid: 10,
                        title: 'File:Herb.jpg',
                        imageinfo: [{
                            mime: 'image/jpeg',
                            thumburl: 'https://upload.wikimedia.org/herb.jpg',
                            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Herb.jpg',
                            extmetadata: {
                                Artist: { value: 'Tuinier' },
                                LicenseShortName: { value: 'CC BY 4.0' },
                                LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0/' }
                            }
                        }]
                    }]
                }
            });
        }
        throw new Error('Unexpected fetch: ' + u.href);
    };

    try {
        await withEnv({
            SUPABASE_URL: 'https://fixture.supabase.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
            SUPABASE_SECRET_KEY: 'sb_secret_fixture',
            KWEEK_LOCAL_DEV: undefined
        }, async () => {
            // 1. Successful search reserves and commits with 0 tokens
            const ok = await photoSearch(postEvent({ query: 'munt-uniek-1', source: 'commons' }));
            assert.equal(ok.statusCode, 200);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve', 'success']);
            assert.equal(budgetCalls[1].p_input, 0);
            assert.equal(budgetCalls[1].p_output, 0);

            // 2. Cache hit does not consume budget
            const cached = await photoSearch(postEvent({ query: 'munt-uniek-1', source: 'commons' }));
            assert.equal(cached.statusCode, 200);
            assert.equal(budgetCalls.length, 2);

            // 3. Failed search refunds via reject
            budgetCalls.length = 0;
            failCommons = true;
            const failed = await photoSearch(postEvent({ query: 'munt-uniek-2', source: 'commons' }));
            assert.equal(failed.statusCode, 503);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve', 'reject']);

            // 4. Limit reached returns 429
            budgetCalls.length = 0;
            failCommons = false;
            reserveResult = 'limit';
            const limited = await photoSearch(postEvent({ query: 'munt-uniek-3', source: 'commons' }));
            assert.equal(limited.statusCode, 429);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve']);

            // 5. Admin bypasses budget
            budgetCalls.length = 0;
            role = 'admin';
            const adminRes = await photoSearch(postEvent({ query: 'munt-uniek-4', source: 'commons' }));
            assert.equal(adminRes.statusCode, 200);
            assert.equal(budgetCalls.length, 0);
        });
    } finally {
        global.fetch = oldFetch;
    }
});

test('product-search: reserves/commits budget for page and Brave search, refunds on failure, returns 429 on limit', async () => {
    const oldFetch = global.fetch;
    const oldLookup = dns.lookup;
    const oldGet = https.get;
    let reserveResult = 'reserved';
    let failBrave = false;
    const budgetCalls = [];

    dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    https.get = (_url, _options, onResponse) => {
        const req = new EventEmitter();
        req.destroy = () => {};
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { 'content-type': 'text/html' };
        res.setEncoding = () => {};
        res.complete = true;
        process.nextTick(() => {
            onResponse(res);
            res.emit('data', '<p>Plantenvoeding</p>');
            res.emit('end');
        });
        return req;
    };

    global.fetch = async (url, options = {}) => {
        const u = new URL(url);
        if (u.pathname === '/auth/v1/user') {
            return Response.json({ id: USER_ID, email: 'u@example.test', is_anonymous: false, app_metadata: { kweek_role: 'user' } });
        }
        if (u.pathname === '/rest/v1/rpc/kweek_ai_budget') {
            const body = JSON.parse(options.body);
            budgetCalls.push(body);
            if (body.p_action === 'reserve') return Response.json({ result: reserveResult });
            return Response.json({ ok: true });
        }
        if (u.hostname === 'api.search.brave.com') {
            if (failBrave) return Response.json({}, { status: 503 });
            return Response.json({ web: { results: [{ title: 'Voeding', url: 'https://example.com/voeding', description: 'NPK' }] } });
        }
        throw new Error('Unexpected fetch: ' + u.href);
    };

    try {
        await withEnv({
            SUPABASE_URL: 'https://fixture.supabase.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
            SUPABASE_SECRET_KEY: 'sb_secret_fixture',
            BRAVE_SEARCH_API_KEY: 'brave-fixture',
            KWEEK_LOCAL_DEV: undefined
        }, async () => {
            const pageOk = await productSearch(postEvent({ action: 'page', url: 'https://example.com/p' }));
            assert.equal(pageOk.statusCode, 200);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve', 'success']);

            budgetCalls.length = 0;
            const searchOk = await productSearch(postEvent({ action: 'search', brand: 'Pokon', name: 'Tomaten' }));
            assert.equal(searchOk.statusCode, 200);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve', 'success']);

            budgetCalls.length = 0;
            failBrave = true;
            const searchFail = await productSearch(postEvent({ action: 'search', brand: 'Pokon', name: 'Tomaten' }));
            assert.equal(searchFail.statusCode, 502);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve', 'reject']);

            budgetCalls.length = 0;
            failBrave = false;
            reserveResult = 'limit';
            const limited = await productSearch(postEvent({ action: 'page', url: 'https://example.com/p' }));
            assert.equal(limited.statusCode, 429);
            assert.deepEqual(budgetCalls.map(c => c.p_action), ['reserve']);
        });
    } finally {
        global.fetch = oldFetch;
        dns.lookup = oldLookup;
        https.get = oldGet;
    }
});

test('ai-config and ai-models require authentication when Supabase is configured', async () => {
    const oldFetch = global.fetch;
    global.fetch = async url => {
        const u = new URL(url);
        if (u.pathname === '/auth/v1/user') {
            return Response.json({ id: USER_ID, email: 'u@example.test', is_anonymous: false, app_metadata: { kweek_role: 'user' } });
        }
        throw new Error('Unexpected fetch: ' + u.href);
    };

    try {
        await withEnv({
            SUPABASE_URL: 'https://fixture.supabase.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
            GEMINI_MODELS: 'gemini-3.5-flash-lite',
            KWEEK_LOCAL_DEV: undefined
        }, async () => {
            assert.equal((await aiConfig({ httpMethod: 'GET', headers: {} })).statusCode, 401);
            assert.equal((await aiModels({ httpMethod: 'GET', headers: {} })).statusCode, 401);

            const authHeaders = { cookie: 'kk_access=valid-tok' };
            assert.equal((await aiConfig({ httpMethod: 'GET', headers: authHeaders })).statusCode, 200);
            assert.equal((await aiModels({ httpMethod: 'GET', headers: authHeaders })).statusCode, 200);
        });
    } finally {
        global.fetch = oldFetch;
    }
});

test('cloud-sync and photo-access are disabled in production unless KWEEK_CLOUD_SYNC_ENABLED=true', async () => {
    await withEnv({
        SUPABASE_URL: 'https://fixture.supabase.test',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
        KWEEK_LOCAL_DEV: undefined,
        KWEEK_CLOUD_SYNC_ENABLED: undefined
    }, async () => {
        const syncRes = await cloudSync({ httpMethod: 'GET', headers: { cookie: 'kk_access=tok' } });
        assert.equal(syncRes.statusCode, 503);

        const photoRes = await photoAccess(postEvent({ action: 'upload' }));
        assert.equal(photoRes.statusCode, 503);
    });

    await withEnv({
        KWEEK_LOCAL_DEV: 'true',
        KWEEK_CLOUD_SYNC_ENABLED: 'false'
    }, async () => {
        const syncRes = await cloudSync({ httpMethod: 'GET', headers: { cookie: 'kk_access=tok' } });
        assert.equal(syncRes.statusCode, 503);

        const photoRes = await photoAccess(postEvent({ action: 'upload' }, 'kk_access=tok', 'http://localhost:4173'));
        assert.equal(photoRes.statusCode, 503);
    });
});

test('user-management invite returns 503 if role assignment fails', async () => {
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
        const u = new URL(url);
        const method = options.method || 'GET';
        if (u.pathname === '/auth/v1/user') {
            return Response.json({ id: ADMIN_ID, email: 'admin@example.test', is_anonymous: false, app_metadata: { kweek_role: 'admin' } });
        }
        if (u.pathname === '/auth/v1/invite' && method === 'POST') {
            return Response.json({ user: { id: INVITED_ID, email: 'nieuw@example.test' } });
        }
        if (u.pathname === `/auth/v1/admin/users/${INVITED_ID}` && method === 'PUT') {
            return Response.json({ message: 'Database error' }, { status: 500 });
        }
        throw new Error('Unexpected fetch: ' + u.href);
    };

    try {
        await withEnv({
            SUPABASE_URL: 'https://fixture.supabase.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
            SUPABASE_SECRET_KEY: 'sb_secret_fixture',
            KWEEK_LOCAL_DEV: undefined
        }, async () => {
            const res = await userManagement(postEvent({ action: 'invite', name: 'Piet', email: 'piet@example.test' }, 'kk_access=admin-tok'));
            assert.equal(res.statusCode, 503);
        });
    } finally {
        global.fetch = oldFetch;
    }
});

test('site-content: authenticated users can read, regular users cannot write, admin can save and update', async () => {
    const oldFetch = global.fetch;
    let role = 'user';
    let stored = null;

    global.fetch = async (url, options = {}) => {
        const u = new URL(url);
        const method = options.method || 'GET';
        if (u.pathname === '/auth/v1/user') {
            return Response.json({ id: role === 'admin' ? ADMIN_ID : USER_ID, email: 'u@example.test', is_anonymous: false, app_metadata: { kweek_role: role } });
        }
        if (u.pathname === '/storage/v1/object/kweekkompas-ai-config/about-content.json') {
            if (method === 'GET') {
                if (!stored) return Response.json({ statusCode: '404', error: 'not_found' }, { status: 404 });
                return new Response(stored, { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (method === 'POST' || method === 'PUT') {
                stored = typeof options.body === 'string' ? options.body : Buffer.from(options.body).toString('utf8');
                return Response.json({ Key: 'kweekkompas-ai-config/about-content.json' });
            }
        }
        throw new Error('Unexpected fetch: ' + u.href);
    };

    try {
        await withEnv({
            SUPABASE_URL: 'https://fixture.supabase.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
            SUPABASE_SECRET_KEY: 'sb_secret_fixture',
            KWEEK_LOCAL_DEV: undefined
        }, async () => {
            assert.equal((await siteContent({ httpMethod: 'GET', headers: {} })).statusCode, 401);

            const initial = await siteContent({ httpMethod: 'GET', headers: { cookie: 'kk_access=user-tok' } });
            assert.equal(initial.statusCode, 200);
            assert.equal(JSON.parse(initial.body).about, null);

            const forbidden = await siteContent(postEvent({ text: 'Hack', version: '9.9.9' }, 'kk_access=user-tok'));
            assert.equal(forbidden.statusCode, 403);

            role = 'admin';
            const saved = await siteContent(postEvent({ text: 'Alinea 1\n\nAlinea 2', version: 'Versie 2.0' }, 'kk_access=admin-tok'));
            assert.equal(saved.statusCode, 200);
            assert.deepEqual(JSON.parse(saved.body).about, { text: 'Alinea 1\n\nAlinea 2', version: 'Versie 2.0' });

            role = 'user';
            const after = await siteContent({ httpMethod: 'GET', headers: { cookie: 'kk_access=user-tok' } });
            assert.equal(after.statusCode, 200);
            assert.deepEqual(JSON.parse(after.body).about, { text: 'Alinea 1\n\nAlinea 2', version: 'Versie 2.0' });
        });
    } finally {
        global.fetch = oldFetch;
    }
});
