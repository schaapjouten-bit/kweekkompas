const { endpoint, reply, HttpError } = require('./lib/http');
const { configured, authenticate } = require('./lib/supabase');
const { getGeminiModels } = require('./lib/gemini-models');
exports.handler = endpoint(async event => {
    if (event.httpMethod !== 'GET') throw new HttpError(405, 'Gebruik GET.');
    const session = configured() ? await authenticate(event) : { cookies: [] };
    return reply(200, await getGeminiModels(), session.cookies);
});
