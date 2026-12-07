const { createClient } = require('./lib/supabase-client.mjs');
const { endpoint, readBody, reply, HttpError, env } = require('./lib/http');
const { configured, authenticate } = require('./lib/supabase');

const BUCKET = 'kweekkompas-ai-config';
const PATH = 'about-content.json';

function storage() {
    const secret = env('SUPABASE_SECRET_KEY')?.trim();
    const url = env('SUPABASE_URL')?.trim();
    if (!url || !secret) return null;
    return createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }).storage.from(BUCKET);
}

function normalizeAbout(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    const version = typeof data.version === 'string' ? data.version.trim() : '';
    if (!text || text.length > 4000 || !version || version.length > 40) return null;
    return { text, version };
}

exports.handler = endpoint(async event => {
    if (event.httpMethod === 'GET') {
        const session = configured() ? await authenticate(event) : { cookies: [] };
        const bucket = storage();
        if (!bucket) return reply(200, { about: null }, session.cookies);
        const { data, error } = await bucket.download(PATH);
        if (error) {
            if (Number(error.status || error.statusCode) === 404 || error.code === 'NoSuchKey') {
                return reply(200, { about: null }, session.cookies);
            }
            throw new HttpError(503, 'Over KweekKompas kon niet worden opgehaald.');
        }
        try {
            const parsed = JSON.parse(await data.text());
            return reply(200, { about: normalizeAbout(parsed) }, session.cookies);
        } catch {
            return reply(200, { about: null }, session.cookies);
        }
    }

    if (event.httpMethod !== 'POST') throw new HttpError(405, 'Gebruik GET of POST.');
    const session = await authenticate(event);
    if (session.user.app_metadata?.kweek_role !== 'admin') {
        throw new HttpError(403, 'Alleen de beheerder kan deze tekst aanpassen.');
    }
    const bucket = storage();
    if (!bucket) throw new HttpError(503, 'Opslag voor Over KweekKompas is nog niet ingesteld.');

    const body = readBody(event);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const version = typeof body.version === 'string' ? body.version.trim() : '';
    if (!text || text.length > 4000) throw new HttpError(400, 'Vul een geldige tekst in (maximaal 4000 tekens).');
    if (!version || version.length > 40) throw new HttpError(400, 'Vul een geldige versienaam in (maximaal 40 tekens).');

    const payload = { text, version, updatedAt: new Date().toISOString() };
    const { error } = await bucket.upload(PATH, Buffer.from(JSON.stringify(payload)), {
        upsert: true,
        contentType: 'application/json',
        cacheControl: '0'
    });
    if (error) throw new HttpError(503, 'De tekst kon niet worden opgeslagen.');
    return reply(200, { ok: true, about: { text, version } }, session.cookies);
});
