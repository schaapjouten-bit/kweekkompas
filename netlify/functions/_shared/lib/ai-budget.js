const crypto = require('node:crypto');
const { createClient } = require('./supabase-client.mjs');
const { env, HttpError } = require('./http');
async function action(name, params = {}) {
    const secret = env('SUPABASE_SECRET_KEY')?.trim(), url = env('SUPABASE_URL')?.trim();
    if (!secret || !url) throw new HttpError(503, 'AI-gebruik kan momenteel niet worden gecontroleerd.');
    const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    let result;
    try { result = await db.rpc('kweek_ai_budget', { p_action: name, ...params }); }
    catch { throw new HttpError(503, 'AI-gebruik kan momenteel niet worden gecontroleerd.'); }
    if (result.error || !result.data || typeof result.data !== 'object') throw new HttpError(503, 'AI-gebruik kan momenteel niet worden gecontroleerd.');
    return result.data;
}
async function consumeUserBudget(session, run) {
    if (!session?.user || session.user.app_metadata?.kweek_role === 'admin') return run();
    if (env('KWEEK_LOCAL_DEV') === 'true' && !env('SUPABASE_SECRET_KEY')?.trim()) return run();
    const requestId = crypto.randomUUID();
    const args = { p_user: session.user.id, p_request: requestId };
    const reservation = await action('reserve', args);
    if (reservation.result === 'limit') throw new HttpError(429, 'Je maandbudget is op. Volgende maand kun je weer aanvragen doen.');
    if (reservation.result !== 'reserved') throw new HttpError(503, 'Gebruik kan momenteel niet worden gecontroleerd.');
    try {
        const result = await run();
        await action('success', { ...args, p_input: 0, p_output: 0 });
        return result;
    } catch (error) {
        await action('reject', args).catch(() => {});
        throw error;
    }
}
module.exports = { action, consumeUserBudget };
