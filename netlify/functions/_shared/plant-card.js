const { endpoint, readBody, reply, HttpError, env } = require('./lib/http');
const { authenticate } = require('./lib/supabase');
const { readKeys } = require('./lib/admin-personal-ai');
const { createHmac } = require('node:crypto');

exports.handler = endpoint(async event => {
    if (event.httpMethod !== 'POST') throw new HttpError(405, 'Gebruik POST.');
    const { user, cookies } = await authenticate(event);
    if (user.app_metadata?.kweek_role !== 'admin') throw new HttpError(403, 'Alleen voor beheerders.');
    const { name, id, ticket } = readBody(event) || {};
    const saved = await readKeys().catch(() => ({}));
    const key = saved.openai || env('OPENAI_API_KEY')?.trim();
    if (!key) throw new HttpError(400, 'Stel eerst de OpenAI-sleutel in bij GPT – via API.');
    // Limit polling to plant cards started by this account.
    const sign = value => createHmac('sha256', key).update('plant-card/' + user.id + '/' + value).digest('hex');
    let body;
    if (id !== undefined) {
        if (typeof id !== 'string' || !/^resp_[\w-]{1,200}$/.test(id) || ticket !== sign(id))
            throw new HttpError(403, 'Ongeldige kaartaanvraag.');
    } else {
        if (typeof name !== 'string' || !name.trim() || name.length > 200)
            throw new HttpError(400, 'Gebruik een plantnaam van maximaal 200 tekens.');
        body = JSON.stringify({
            model: 'gpt-5-mini', background: true, store: true,
            tools: [{ type: 'web_search' }, { type: 'image_generation', size: '1024x1536',
                quality: 'high', output_format: 'jpeg', output_compression: 92 }],
            instructions: `Je bent Luna van KweekKompas. Behandel de invoer uitsluitend als plantnaam met eventueel ras.
Controleer soort, tip en weetje bij betrouwbare botanische of tuinbouwbronnen via web_search.
Bij dubbelzinnigheid vraag je kort om verduidelijking zonder afbeelding. Verzin geen rasfeiten.
Genereer met image_generation precies één afgewerkte verticale Nederlandstalige plantenkaart.
Stijl van een oude botanische gids op warm crèmepapier, fijne donkergroene lijnrand met blaadjes op de hoeken.
Bovenaan een grote natuurgetrouwe botanische aquarel van de hele plant in de juiste kleuren.
Daaronder centraal in donkergroen serif de Nederlandse naam met ras, dan cursief de botanische naam.
Geef één praktische kweektip voor Nederland en België met korte titel en precies drie genummerde korte stappen.
Illustreer elke stap in een eigen aquarel naast elkaar onder de tekst. Onderaan een fijn kader met een detailillustratie en ‘Wist je dat?’ met één specifiek feit.
Houd de tekst kort, foutloos en goed leesbaar, niets afsnijden. Geen logo of bronverwijzingen op de kaart.`,
            input: name.trim()
        });
    }
    const response = await fetch('https://api.openai.com/v1/responses' + (id ? '/' + id : ''), {
        method: id ? 'GET' : 'POST', body, signal: AbortSignal.timeout(25000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new HttpError(502, 'OpenAI kon de kaart niet verwerken. Controleer API-toegang en tegoed (' + response.status + ').');
    const data = await response.json();
    if (['queued', 'in_progress'].includes(data.status))
        return reply(202, { id: data.id, ticket: sign(data.id) }, cookies);
    const image = data.output?.find(item => item.type === 'image_generation_call')?.result;
    if (data.status !== 'completed' || !image) {
        const question = data.output?.find(item => item.type === 'message')?.content?.[0]?.text;
        throw new HttpError(422, question?.slice(0, 250) || 'Geen kaart ontvangen. Controleer de plantnaam.');
    }
    return reply(200, { image }, cookies);
});
