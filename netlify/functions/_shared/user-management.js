const { createClient } = require('./lib/supabase-client.mjs');
const { endpoint, readBody, reply, HttpError, headersOf, env } = require('./lib/http');
const { authenticate } = require('./lib/supabase');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validPassword = value => typeof value === 'string' && value.length >= 8 && value.length <= 1024;
const PHOTO_BUCKET = 'kweekkompas-photos';
function redirectURL(event) {
    const origin = headersOf(event).origin;
    if (env('KWEEK_LOCAL_DEV') === 'true' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return origin + '/';
    return 'https://kweekkompas.netlify.app/';
}

async function removeUserStorageFiles(service, userId) {
    const storage = service.storage.from(PHOTO_BUCKET);
    const paths = [];
    const queue = [userId];
    while (queue.length > 0) {
        const prefix = queue.shift();
        let offset = 0;
        while (true) {
            const { data, error } = await storage.list(prefix, { limit: 100, offset });
            if (error) {
                if (/bucket.*not found|bucket.*does not exist/i.test(error.message || '')) return;
                throw new HttpError(503, 'De cloudfoto’s van dit account konden niet worden verwijderd.');
            }
            const items = Array.isArray(data) ? data : [];
            for (const item of items) {
                if (!item?.name) continue;
                const fullPath = `${prefix}/${item.name}`;
                if (!fullPath.startsWith(`${userId}/`)) continue;
                if (item.id === null) queue.push(fullPath);
                else paths.push(fullPath);
            }
            if (items.length < 100) break;
            offset += items.length;
        }
    }
    for (let offset = 0; offset < paths.length; offset += 100) {
        const batch = paths.slice(offset, offset + 100);
        const { error } = await storage.remove(batch);
        if (error) throw new HttpError(503, 'De cloudfoto’s van dit account konden niet worden verwijderd.');
    }
}

exports.handler = endpoint(async event => {
    if (event.httpMethod !== 'POST') throw new HttpError(405, 'Gebruik POST.');
    const session = await authenticate(event);
    if (session.user.app_metadata?.kweek_role !== 'admin') throw new HttpError(403, 'Alleen de beheerder kan gebruikers beheren.');
    const secret = env('SUPABASE_SECRET_KEY')?.trim(), url = env('SUPABASE_URL')?.trim();
    if (!secret || !url) throw new HttpError(503, 'Gebruikersbeheer is nog niet ingesteld.');
    const service = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const admin = service.auth.admin;
    const body = readBody(event);
    if (body.action === 'create') {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (!name || name.length > 120 || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !validPassword(body.password)) throw new HttpError(400, 'Vul een naam, geldig e-mailadres en wachtwoord van minimaal 8 tekens in.');
        const { error } = await admin.createUser({ email, password: body.password, email_confirm: true, user_metadata: { name }, app_metadata: { kweek_role: 'user' } });
        if (error) throw new HttpError(error.status === 422 || error.status === 400 ? 400 : 503, 'Het account kon niet worden aangemaakt. Controleer de gegevens en of het e-mailadres al bestaat.');
        return reply(200, { ok: true }, session.cookies);
    }
    if (body.action === 'invite') {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (!name || name.length > 120 || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Vul een naam en geldig e-mailadres in.');
        const invited = await admin.inviteUserByEmail(email, { data: { name }, redirectTo: redirectURL(event) });
        if (invited.error) {
            if (invited.error.status === 429) throw new HttpError(429, 'Er zijn te snel achter elkaar uitnodigingen verstuurd. Wacht even en probeer opnieuw.');
            throw new HttpError(invited.error.status === 422 || invited.error.status === 400 ? 400 : 503, 'De uitnodigingsmail kon niet worden verstuurd. Controleer het e-mailadres of kijk of dit account al bestaat.');
        }
        if (invited.data?.user?.id) {
            const { error: roleError } = await admin.updateUserById(invited.data.user.id, { app_metadata: { kweek_role: 'user' } });
            if (roleError) throw new HttpError(503, 'De uitnodigingsmail is verstuurd, maar de gebruikersrol kon niet worden ingesteld.');
        }
        return reply(200, { ok: true, invited: true, message: 'Uitnodigingsmail verstuurd.' }, session.cookies);
    }
    if (!['set-active', 'reset-password', 'delete'].includes(body.action) || !uuid(body.userId)) throw new HttpError(400, 'Ongeldige gebruikersactie.');
    if (body.userId === session.user.id) {
        if (body.action === 'delete') throw new HttpError(403, 'Je kunt je eigen beheerderaccount hier niet verwijderen.');
        throw new HttpError(400, 'Ongeldige gebruikersactie.');
    }
    if (body.action === 'set-active' && typeof body.active !== 'boolean') throw new HttpError(400, 'Ongeldige accountstatus.');
    if (body.action === 'reset-password' && !validPassword(body.password)) throw new HttpError(400, 'Gebruik een wachtwoord van minimaal 8 tekens.');
    const target = await admin.getUserById(body.userId);
    if (target.error || !target.data?.user) throw new HttpError(404, 'Gebruiker niet gevonden.');
    if (target.data.user.app_metadata?.kweek_role === 'admin') {
        throw new HttpError(403, body.action === 'delete'
            ? 'Een administratoraccount kan hier niet worden verwijderd.'
            : 'Een administratoraccount kan hier niet worden gewijzigd.');
    }
    if (body.action === 'delete') {
        await removeUserStorageFiles(service, body.userId);
        const snapshotResult = await service.from('kweekkompas_snapshots').delete().eq('user_id', body.userId);
        if (snapshotResult.error) throw new HttpError(503, 'De cloudgegevens van dit account konden niet worden verwijderd.');
        const deleted = await admin.deleteUser(body.userId);
        if (deleted.error) throw new HttpError(503, 'Het account kon niet definitief worden verwijderd.');
        return reply(200, { ok: true, deletedUserId: body.userId }, session.cookies);
    }
    const revokedAt = Math.floor(Date.now() / 1000);
    const nextMeta = { ...(target.data.user.app_metadata || {}), kweek_session_not_before: revokedAt };
    const attrs = body.action === 'set-active'
        ? { ban_duration: body.active ? 'none' : '876000h', ...(body.active ? {} : { app_metadata: nextMeta }) }
        : { password: body.password, app_metadata: nextMeta };
    const result = await admin.updateUserById(body.userId, attrs);
    if (result.error) throw new HttpError(503, 'De gebruikersactie kon niet worden uitgevoerd.');
    if (body.action === 'reset-password' || (body.action === 'set-active' && !body.active)) {
        const revoked = await service.rpc('kweek_revoke_user_sessions', { p_user: body.userId });
        if (revoked.error) throw new HttpError(503, 'De gebruikersactie is uitgevoerd, maar bestaande sessies konden niet worden ingetrokken.');
    }
    return reply(200, { ok: true }, session.cookies);
});
