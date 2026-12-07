/* Optional services. Local data stays under the existing app's storage/backup logic. */
(() => {
    const gardenStorage = window.KweekScope?.storage || localStorage;
    const isRegularUser = () => window.KweekScope?.role === 'user';
    const isAdmin = () => window.KweekScope?.role === 'admin';
    const isHostedAdmin = () => !isLoopback && isAdmin();
    const PREFS_KEY = 'kweekkompas_ai';
    const PROVIDER_MODELS_KEY = 'kweekkompas_ai_provider_models';
    const OPENAI_MODEL = 'gpt-5-mini';
    const LEGACY_GEMINI_KEY = 'kweekkompas_gemini_free_session';
    const USE_LEGACY_GEMINI_KEY = 'kweekkompas_gemini_personal_use_legacy';
    const PROFILE_AI_CONSENT_KEY = 'kweekkompas_ai_profile_consent';
    // Cloud sync is temporarily out of the app; keep its implementation for a later return.
    const CLOUD_SYNC_ENABLED = false;
    const GEMINI_MODEL = 'gemini-3.5-flash-lite';
    const FREE_GEMINI_UNCONFIGURED = 'Gemini – Free tier is nog niet ingesteld. De gedeelde sleutel ontbreekt.';
    const GEMINI_PERSONAL_MODELS = [
        ['gemini-4-neon', 'Gemini 4 Neon'],
        ['gemini-3.8-flash', 'Gemini 3.8 Flash – snel'],
        [GEMINI_MODEL, 'Gemini 3.5 Flash-Lite – licht']
    ];
    const OWNER_KEY = 'kweekkompas_local_owner';
    const providers = ['gemini', 'gemini-free', 'ollama', 'openai-compatible', 'chatgpt', 'openai'];
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    let config = null;
    let user = null;
    let accountVersion = 0;
    let accountSessionKnown = false;
    let accountSessionRequest = null;
    let authMode = 'login';
    let recovery = false;
    let authMessage = '';
    let accountConfigured = null;
    let accountFeedback = '';
    let ollamaInstalledModels = null;
    // Capture links once, then remove credentials before any network requests.
    let callbackPromise = Promise.resolve();
    function processAuthLink() {
    const authURL = new URL(location.href);
    const fragment = new URLSearchParams(authURL.hash.slice(1));
    const authKeys = ['access_token', 'refresh_token', 'token_hash', 'error', 'error_code', 'code'];
    const linkParams = authKeys.some(key => fragment.has(key)) ? fragment : authURL.searchParams;
    const hasAuthLink = ['access_token', 'refresh_token', 'token_hash', 'error', 'error_code', 'code'].some(key => linkParams.has(key));
    if (hasAuthLink) {
        const linkFailed = linkParams.has('error') || linkParams.has('error_code') || linkParams.has('code');
        const body = { action: 'callback', type: linkParams.get('type') || 'email', access_token: linkParams.get('access_token'), refresh_token: linkParams.get('refresh_token'), token_hash: linkParams.get('token_hash') };
        for (const key of ['access_token', 'refresh_token', 'token_hash', 'type', 'expires_in', 'expires_at', 'token_type', 'error', 'error_code', 'error_description', 'code']) authURL.searchParams.delete(key);
        if (linkParams === fragment) authURL.hash = '';
        history.replaceState(history.state, '', authURL.pathname + authURL.search + authURL.hash);
        callbackPromise = (linkFailed ? Promise.reject(new Error('Deze accountlink is verlopen of niet bruikbaar. Vraag een nieuwe mail aan.')) : request('auth', body)).then(data => {
            accountVersion++; applyAccountSession(data); auto.setAccount(recovery ? null : user?.id, true); authMode = recovery ? 'password' : 'login';
            authMessage = recovery
                ? (body.type === 'invite' ? 'Welkom bij KweekKompas! Kies hieronder je wachtwoord om in te loggen.' : 'Herstel-link verwerkt. Kies hieronder een nieuw wachtwoord.')
                : 'Je e-mailadres is bevestigd. Welkom terug bij KweekKompas. Je lokale tuin is behouden.';
        }).catch(error => { authMessage = error.message; confirmationPending = ['email', 'signup'].includes(body.type); });
        const openAccount = async () => {
            await callbackPromise;
            if (user && !recovery) window.openSettingsSection?.('account');
            else openAccountPopup(recovery ? 'password' : 'login');
        };
        if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', openAccount, { once: true });
        else openAccount();
    }
    }
    // Accountlinks blijven bruikbaar wanneer cloudsync uitgeschakeld is.
    processAuthLink();
    window.addEventListener('hashchange', processAuthLink);
    let cloud = null;
    let conflictAccount = null;
    let localStatusTimer;
    let localStatusRequest = 0;
    let busy = false;
    let prefs = {};
    let providerSaveVersion = 0;
    let configPromise = null;
    function providerModel(provider) {
        try { return JSON.parse(localStorage.getItem(PROVIDER_MODELS_KEY) || '{}')[provider] || (prefs.provider === provider ? prefs.model : ''); }
        catch { return prefs.provider === provider ? prefs.model : ''; }
    }
    function storeProviderChoice(choice) {
        let models = {};
        try { models = JSON.parse(localStorage.getItem(PROVIDER_MODELS_KEY) || '{}'); } catch { /* Start with current choice. */ }
        if (!models || typeof models !== 'object' || Array.isArray(models)) models = {};
        const previous = savedPreferences();
        if (previous) models[previous.provider] = previous.model;
        models[choice.provider] = choice.model;
        localStorage.setItem(PROVIDER_MODELS_KEY, JSON.stringify(models));
        localStorage.setItem(PREFS_KEY, JSON.stringify(choice));
    }
    function savedPreferences() {
      try {
        const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
        // Existing releases only wrote a model here when a user saved a provider.
        if (providers.includes(saved?.provider) && typeof saved.model === 'string' && saved.model.trim()) {
            return { provider: saved.provider, model: saved.model };
        }
      } catch { /* Use the session default when there is no usable saved choice. */ }
      return null;
    }
    function readPreferences() {
      const defaultProvider = user && !recovery ? 'gemini-free' : config?.defaultProvider || (isLoopback ? 'ollama' : 'gemini');
      prefs = savedPreferences() || { provider: defaultProvider, model: config?.providers?.[defaultProvider]?.model || (defaultProvider === 'ollama' ? 'gemma4:latest' : '') };
      if (prefs.provider === 'gemini' && !/^(?:models\/)?[a-zA-Z0-9][a-zA-Z0-9.-]{0,159}$/.test(prefs.model)) prefs.model = GEMINI_MODEL;
      if (prefs.provider === 'gemini-free') prefs.model = GEMINI_MODEL;
      return { ...prefs };
    }
    readPreferences();
    function applyAccountSession(data) {
        if (window.KweekScope && ((data.user?.id || 'guest') !== window.KweekScope.id || (data.user?.role || null) !== window.KweekScope.role)) {
            window.KweekScope.signal();
            location.reload();
            return;
        }
        const previousProvider = readPreferences().provider;
        const previousAccount = user?.id;
        const wasRecovering = recovery;
        user = data.user || null;
        recovery = Boolean(data.recovery);
        accountSessionKnown = true;
        if (typeof data.configured === 'boolean') accountConfigured = data.configured;
        const choice = readPreferences();
        void updateDashboardProvider();
        const panel = document.getElementById('settings-section-ai');
        const input = panel?.querySelector('#ai-provider');
        if (input && !input.disabled && !input.dataset.edited && input.value === previousProvider && choice.provider !== previousProvider) {
            input.value = choice.provider;
            panel.querySelector('#ai-model').value = choice.model;
            updateModel(panel, true);
        } else if (input?.value === 'gemini-free' && choice.provider === 'gemini-free'
            && (previousAccount !== user?.id || wasRecovering !== recovery)) {
            void checkGeminiFree(panel);
        }
    }
    function refreshAccountSession() {
        if (accountSessionRequest) return accountSessionRequest;
        if (busy) return Promise.resolve();
        const pending = (async () => {
            await callbackPromise;
            const version = accountVersion;
            const data = await request('auth');
            if (version === accountVersion) applyAccountSession(data);
        })();
        accountSessionRequest = pending;
        const clear = () => {
            if (accountSessionRequest !== pending) return;
            accountSessionRequest = null;
            if (!accountSessionKnown) void updateDashboardProvider();
        };
        void pending.then(clear, clear);
        return pending;
    }
    function loadConfig() {
        if (config) return Promise.resolve(config);
        if (!configPromise) {
            configPromise = request('ai-config').then(value => {
                config = value;
                return value;
            }).catch(error => {
                configPromise = null;
                throw error;
            });
        }
        return configPromise;
    }
    async function updateDashboardProvider() {
        readPreferences();
        const button = document.getElementById('home-ai-provider');
        if (!button) return;
        button.hidden = !isAdmin();
        if (!isAdmin()) return;
        button.onclick = () => {
            window.toggleSettingsPanel_REPAIR_V131();
            requestAnimationFrame(() => {
                const section = document.getElementById('settings-section-ai');
                const collapse = section?.closest('details.settings-collapse');
                if (collapse) collapse.open = true;
                section?.scrollIntoView({ block: 'start' }); section?.focus({ preventScroll: true });
            });
        };
        const display = () => {
            const { provider, model } = readPreferences();
            if (accountSessionRequest && !accountSessionKnown && !savedPreferences()) {
                button.textContent = 'AI laden…';
                button.setAttribute('aria-label', 'Open AI-instellingen');
                button.title = 'Sessie controleren';
                return;
            }
            const labels = { gemini: 'Gemini – via API', 'gemini-free': 'Gemini – Free tier', ollama: 'Lokale AI (Ollama)', 'openai-compatible': 'Eigen API', chatgpt: 'ChatGPT', openai: 'GPT – via API' };
            const directStatus = provider === 'ollama' && window.KweekBrowserOllama?.direct ? window.KweekBrowserOllama.status().state : null;
            const suffix = directStatus === 'reachable' ? ' · verbonden op deze computer' : directStatus === 'blocked' ? ' · verbinding controleren' : directStatus ? ' · nog niet getest' : '';
            button.textContent = `${labels[provider] || 'AI-instellingen'}${suffix} ⌄`;
            button.setAttribute('aria-label', `Open AI-instellingen${provider ? ': ' + (config?.providers?.[provider]?.label || labels[provider]) : ''}`);
            button.title = model ? `Model: ${model}` : 'Provider en model instellen';
        };
        display();
        if (!config) {
            await loadConfig().catch(() => {});
            display();
        }
    }
    async function request(route, body, { signal } = {}) {
        if (location.origin === 'https://kweekkompas.netlify.app' && (route === 'chatgpt' || body?.ai?.provider === 'chatgpt')) {
            let response;
            try {
                response = await fetch('http://127.0.0.1:4173/api/chatgpt-bridge', {
                    method: 'POST', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
                    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ route, body }), signal: AbortSignal.timeout(120000)
                });
            } catch { throw new Error('Start KweekKompas op deze pc met npm start en laat het draaien. Sta lokale-netwerktoegang toe als je browser daarom vraagt.'); }
            const data = await response.json();
            if (!response.ok) throw Object.assign(new Error(data.error || 'De lokale ChatGPT-verbinding gaf een fout.'), { status: response.status });
            return data;
        }
        const response = await fetch(`/api/${route}`, { method: body === undefined ? 'GET' : 'POST',
            credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(['cloud-sync', 'auth'].includes(route) ? { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) } : {}), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(error => {
                if (signal?.aborted) throw Object.assign(new Error('Gestopt'), { name: 'AbortError' });
                if (route === 'cloud-sync') throw new Error('Geen verbinding met de cloud. Je lokale tuin blijft volledig bewaard. Probeer later opnieuw.');
                if (route === 'auth') throw new Error(error.name === 'TimeoutError' ? 'De accountaanvraag duurt te lang. Probeer later opnieuw; je lokale tuin blijft behouden.' : 'Geen verbinding met de accountservice. Probeer later opnieuw; je lokale tuin blijft behouden.');
                throw error;
            });
        const data = await response.json().catch(() => {
            let message = 'De online dienst gaf geen geldig antwoord. Probeer het later opnieuw.';
            if (response.status === 504) message = 'De aanvraag duurde te lang. Probeer het opnieuw.';
            else if (isLoopback) message = 'Start KweekKompas met npm start zodat de backend beschikbaar is.';
            throw Object.assign(new Error(message), { status: response.status, code: 'INVALID_API_RESPONSE' });
        });
        if (!response.ok) {
            const error = new Error(data.error || `Aanvraag mislukt (${response.status}).`);
            error.status = response.status;
            error.code = data.code;
            throw error;
        }
        if (route === 'ai-config' && location.origin === 'https://kweekkompas.netlify.app') {
            data.providers ||= {};
            data.providers.chatgpt = { label: 'ChatGPT', localAvailable: true, configured: false, model: '', models: [] };
        }
        return data;
    }
    const ollamaCommandHTML = () => `<div class="ollama-command"><input aria-label="Commando om het gekozen Ollama-model te downloaden" data-ollama-model-command value="ollama pull gemma4:latest" readonly><button type="button" class="settings-secondary-button" data-ollama-copy>Kopiëren</button><span class="ollama-copy-status" role="status"></span></div>`;
    const localHelpHTML = () => `<details id="local-ai-help" class="local-ai-help"><summary>Lokale AI gebruiken</summary>
        <p>Ollama draait op je eigen computer en gebruikt geen Gemini-tegoed. Gebruik KweekKompas op dezelfde computer en laat Ollama draaien.</p>
        <ol>
            <li><a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">Download en installeer Ollama</a>.</li>
            <li>Open PowerShell of Terminal en download het model:${ollamaCommandHTML()}Wacht tot de download klaar is.</li>
            <li>Ga naar <strong>Instellingen → AI</strong>. De geïnstalleerde modellen verschijnen automatisch. Kies <strong>Lokale AI (Ollama)</strong> en je model, en klik op <strong>AI-keuze opslaan</strong>.</li>
        </ol>
        <details><summary>Online gebruiken op Windows</summary>
            <ol>
                <li>Sluit Ollama af via het systeemvak. Open via Start <strong>Omgevingsvariabelen voor uw account bewerken</strong>.</li>
                <li>Maak of bewerk de gebruikersvariabele <code>OLLAMA_ORIGINS</code> en voeg dit adres toe. Behoud eventuele andere site-adressen, gescheiden door komma’s; vervang <code>*</code> door het site-adres.
                    <div class="ollama-command"><input aria-label="KweekKompas-siteadres voor Ollama" readonly value="https://kweekkompas.netlify.app"><button type="button" class="settings-secondary-button" data-ollama-copy>Kopieer adres</button><span class="ollama-copy-status" role="status"></span></div>
                </li>
                <li>Klik op OK, start Ollama opnieuw en test de verbinding. Geef toestemming als je browser om lokale-netwerktoegang vraagt.</li>
            </ol>
        </details>
        <details><summary>Verbinding lukt niet?</summary>
            <ul>
                <li><strong>Niet bereikbaar:</strong> open Ollama via Start, of gebruik <code>ollama serve</code> in de terminal als het nog niet draait.</li>
                <li><strong>Model ontbreekt:</strong> controleer de modelnaam met <code>ollama list</code> of download het model met <code>ollama pull modelnaam</code>.</li>
                <li><strong>Online geblokkeerd:</strong> controleer de Windows-instelling hierboven en lokale-netwerktoegang in je browser. Je kunt ook de lokale app gebruiken via <code>npm start</code>.</li>
            </ul>
            <p>Vanaf je telefoon werkt deze verbinding met Ollama op je pc niet.</p>
            <a href="https://docs.ollama.com/faq" target="_blank" rel="noopener noreferrer">Meer hulp bij Ollama</a>
        </details>
    </details>`;
    function openLocalHelp() {
        if (!isAdmin()) return;
        window.openSettingsSection?.('faq');
        requestAnimationFrame(() => { const help = document.getElementById('local-ai-help'); if (help) { help.open = true; help.scrollIntoView({ block: 'start' }); help.querySelector('summary').focus(); } });
    }
    function appendOllamaHelp(container, error) {
        if (!isAdmin()) return;
        if (!/^OLLAMA_/.test(error?.code || '')) return;
        const link = document.createElement('button'); link.type = 'button'; link.className = 'ollama-help-link'; link.textContent = 'Lees de installatiehulp'; link.onclick = openLocalHelp;
        container.append(document.createTextNode(' '), link);
    }
    const cloudSettingsHTML = () => `
        <section class="settings-page-section compact-account" id="settings-section-cloud" aria-labelledby="settings-cloud-title" tabindex="-1">
<h3 id="settings-cloud-title">Account & synchronisatie</h3><p id="cloud-account-name">Je werkt lokaal</p>
<button class="settings-primary-button" id="cloud-open-account" type="button">Inloggen</button>
<label class="auto-sync-switch"><input id="cloud-auto-sync" type="checkbox" role="switch" disabled><span>Automatisch synchroniseren</span></label>
<p id="cloud-status" class="service-status" role="status" aria-live="polite">Opgeslagen op dit apparaat</p>
<p id="cloud-auto-note" class="service-note"></p>
<div id="cloud-auto-choices" class="service-actions" hidden><button class="settings-secondary-button" type="button" data-auto-choice="local">Lokale tuin gebruiken</button><button class="settings-secondary-button" id="cloud-auto-choose-remote" type="button" data-auto-choice="cloud">Cloudtuin gebruiken</button></div>
<div id="cloud-actions" class="service-actions" hidden><button class="settings-primary-button" type="button" data-cloud-action="upload">Uploaden</button><button class="settings-secondary-button" type="button" data-cloud-action="download">Cloudkopie terughalen</button><button class="settings-secondary-button" type="button" data-cloud-action="logout">Uitloggen</button></div>
<div id="cloud-conflict-actions" class="service-actions" hidden><button class="settings-secondary-button" type="button" data-cloud-action="download">Cloudkopie kiezen</button><button class="settings-secondary-button" type="button" data-cloud-action="replace">Lokale tuin naar cloud sturen</button></div>
<p id="cloud-last-sync" class="service-note"></p><p id="cloud-local-status" class="service-note"></p><div hidden><p id="cloud-error-detail"></p><p id="cloud-login-status"></p><p id="cloud-copy-size"></p></div>
</section>`;
    const accountSettingsHTML = () => `
        <section class="settings-page-section compact-account" id="settings-section-account" aria-labelledby="settings-account-title" tabindex="-1">
            <div class="settings-section-heading"><div><p class="settings-section-eyebrow">Account</p><h3 id="settings-account-title">Account</h3></div></div>
            <p id="account-session-status" class="service-status" role="status" aria-live="polite">Loginstatus controleren…</p>
            <div class="service-actions">
                <button id="account-settings-login" class="settings-primary-button" type="button" disabled>Inloggen</button>
                <button id="account-settings-logout" class="settings-secondary-button" type="button" hidden>Uitloggen</button>
            </div>
            <p id="account-settings-feedback" class="service-note" role="status" aria-live="polite"></p>
            ${isRegularUser() ? `<form id="account-change-password" class="service-form"><label class="settings-field"><span>Huidig wachtwoord</span><input id="account-current-password" type="password" autocomplete="current-password" required></label><label class="settings-field"><span>Nieuw wachtwoord</span><input id="account-new-password" type="password" autocomplete="new-password" minlength="8" required></label><button class="settings-secondary-button" type="submit">Wachtwoord wijzigen</button><p id="account-password-status" class="service-status" role="status" aria-live="polite"></p></form>` : ''}
            <p class="service-note">Je tuingegevens worden lokaal op dit apparaat bewaard.</p>
        </section>`;
    const centralAISettingsHTML = () => window.KweekScope?.role !== 'admin' ? '' : `
        <section class="settings-page-section" id="settings-section-user-ai" aria-labelledby="user-ai-title" tabindex="-1">
            <div class="settings-section-heading"><div><p class="settings-section-eyebrow">AI voor gebruikers</p><h3 id="user-ai-title">Centrale Gemini</h3></div></div>
            <p>Model: Gemini 3.5 Flash-Lite</p>
            <label class="settings-field"><span>Gemini API-sleutel</span><input id="central-ai-key" type="password" maxlength="8192" autocomplete="off" spellcheck="false"></label>
            <div class="service-actions"><button id="central-ai-save" class="settings-primary-button" type="button">Sleutel opslaan en testen</button><button id="central-ai-test" class="settings-secondary-button" type="button">Opgeslagen sleutel testen</button></div>
            <p id="central-ai-status" class="service-status" role="status" aria-live="polite">Status ophalen…</p>
            <label class="settings-field"><span>Standaard maandlimiet</span><input id="ai-budget-default" type="number" min="0" max="1000000" step="1"></label>
            <button id="ai-budget-save-default" class="settings-secondary-button" type="button">Standaardlimiet opslaan</button>
            <p id="ai-budget-total" class="service-note"></p>
        </section>`;
    const userManagementHTML = () => window.KweekScope?.role !== 'admin' ? '' : `
        <section class="settings-page-section" id="settings-section-users" aria-label="Gebruikersbeheer" tabindex="-1">
            <p class="service-note">Maak accounts aan en beheer maandlimieten.</p>
            <details class="user-create-details">
                <summary>Nieuwe gebruiker aanmaken</summary>
                <form id="user-create-form" class="service-form">
                    <label class="settings-field"><span>Naam</span><input id="user-create-name" maxlength="120" required autocomplete="off"></label>
                    <label class="settings-field"><span>E-mailadres</span><input id="user-create-email" type="email" maxlength="320" required autocomplete="off"></label>
                    <label class="settings-field"><span>Tijdelijk wachtwoord (optioneel — laat leeg voor uitnodigingsmail)</span><input id="user-create-password" type="password" minlength="8" maxlength="1024" autocomplete="new-password"></label>
                    <button id="user-create-submit" class="settings-primary-button" type="submit">Uitnodiging sturen</button>
                </form>
                <p id="user-management-status" class="service-status" role="status" aria-live="polite"></p>
            </details>
            <details class="user-list-details">
                <summary id="user-list-summary">Gebruikers</summary>
                <div id="ai-budget-users"></div>
            </details>
            <p id="ai-budget-admin-status" class="service-status" role="status" aria-live="polite"></p>
        </section>`;
    const publicGardenExportHTML = () => `
        <section class="settings-page-section" id="settings-section-public-garden" aria-labelledby="public-garden-title" tabindex="-1">
            <div class="settings-section-heading"><div><p class="settings-section-eyebrow">Online tuin</p><h3 id="public-garden-title">Statische tuin exporteren</h3></div></div>
            <p class="service-note">Download een losse, alleen-lezen website (.zip) met je zadenoverzicht, filters, volledige zadenpagina’s en fotogalerij (zonder functies en met noindex) om op een apart Netlify-account te zetten.</p>
            <label class="settings-field"><span>Paginatitel</span><input id="public-garden-title-input" type="text" maxlength="80" value="Mijn Kweekkompas Tuin" autocomplete="off"></label>
            <div class="service-actions"><button id="public-garden-export-btn" class="settings-primary-button" type="button">Download statische tuin (.zip)</button></div>
            <p id="public-garden-export-status" class="service-status" role="status"></p>
        </section>`;
    const geminiLegacyKeyHTML = () => `<label id="gemini-legacy-key-field" class="${isLoopback ? 'gemini-legacy-key-option' : 'ai-profile-consent'}" hidden><input id="gemini-use-legacy-key" type="checkbox"><span>Mijn eerder opgeslagen Gemini-sleutel gebruiken</span></label>`;
    const settingsHTML = () => !isAdmin() ? `
        <section class="settings-page-section" id="settings-section-ai" aria-labelledby="settings-ai-title" tabindex="-1">
            <h3 id="settings-ai-title">AI-advies</h3>
            <p id="ai-budget-remaining" class="service-note" role="status">${isRegularUser() ? 'AI-budget ophalen…' : 'Log in om AI-advies te gebruiken.'}</p>
            <label class="ai-profile-consent"><input id="ai-profile-consent" type="checkbox"><span>Mijn tuinprofiel gebruiken voor AI-advies</span></label>
            <p class="service-note ai-profile-note">Als je dit aanzet, worden klimaat, licht, tuinplek en ervaring meegestuurd voor advies. Je naam en foto blijven achterwege.</p>
            <p id="ai-save-status" class="service-status" role="status"></p>
        </section>
        ${accountSettingsHTML()}
        ${CLOUD_SYNC_ENABLED ? cloudSettingsHTML() : ''}` : `
        <section class="settings-page-section" id="settings-section-ai" aria-labelledby="settings-ai-title" tabindex="-1">
            <div class="settings-section-heading"><div><p class="settings-section-eyebrow">AI</p><h3 id="settings-ai-title">Provider en model</h3></div></div>
            <form id="ai-settings-form" class="service-form">
                <div class="settings-form-grid">
                    <label class="settings-field"><span>Provider</span><select id="ai-provider">
                        <option value="openai" ${isLoopback || isHostedAdmin() ? '' : 'hidden disabled'}>GPT – via API</option>
                        <option value="gemini">Gemini – via API</option>
                        <option value="gemini-free">Gemini – Free tier</option>
                        <option value="ollama">Ollama</option>
                        <option value="openai-compatible" hidden disabled>Eigen API</option>
                        <option value="" hidden disabled>Kies een beschikbare provider</option>
                    </select></label>
                    <label class="settings-field" id="ai-standard-model"><span>Model</span><select id="ai-gemini-model" aria-describedby="ai-provider-status" required></select><select id="ai-chatgpt-model" aria-describedby="chatgpt-status" hidden disabled></select><select id="ai-model" aria-describedby="ollama-status" hidden disabled required></select></label>
                </div>
                <div id="gemini-free-setup" hidden>
                    <label class="settings-field"><span>Gemini API-sleutel</span><input id="gemini-free-key" type="password" maxlength="8192" autocomplete="off" spellcheck="false" aria-describedby="gemini-free-key-status" disabled></label>
                    ${isLoopback ? geminiLegacyKeyHTML() : ''}
                    <p id="gemini-free-key-status" class="service-note" role="status"></p>
                    <p id="gemini-personal-key-link" class="service-note" hidden><a href="https://aistudio.google.com/api-keys" target="_blank" rel="noopener noreferrer">API-sleutel maken in Google AI Studio</a></p>
                </div>
                <div id="openai-personal-setup" hidden>
                    <label class="settings-field"><span>OpenAI API-sleutel</span><input id="openai-personal-key" type="password" maxlength="8192" autocomplete="off" spellcheck="false"></label>
                    <p id="openai-personal-key-status" class="service-note" role="status"></p>
                </div>
                ${isLoopback ? '' : geminiLegacyKeyHTML()}
                <div id="chatgpt-setup" hidden>
                    ${location.origin === 'https://kweekkompas.netlify.app' ? '<p class="service-note">Via je ChatGPT-abonnement op deze pc. Laat de lokale KweekKompas-app draaien met npm start. Je login blijft op je eigen computer. Sta lokale-netwerktoegang toe als je browser daarom vraagt.</p>' : ''}
                    <div id="chatgpt-entry" class="service-actions"><button id="chatgpt-login" class="settings-secondary-button" type="button">Doorgaan met ChatGPT</button></div>
                    <details id="chatgpt-management" hidden><summary>Account</summary>
                    <p id="chatgpt-account" class="service-note"></p>
                    <label id="chatgpt-accounts-field" class="settings-field" hidden><span>ChatGPT-account</span><select id="chatgpt-accounts"></select></label>
                    <div id="chatgpt-management-actions" class="service-actions"><button id="chatgpt-other-account" class="settings-secondary-button" type="button" hidden>Ander account</button><button id="chatgpt-logout" class="settings-secondary-button" type="button" hidden>Uitloggen</button><button id="chatgpt-reload" class="settings-secondary-button" type="button" hidden>Modellen vernieuwen</button></div>
                    </details>
                    <button id="chatgpt-cancel" class="settings-secondary-button" type="button" hidden>Annuleren</button>
                    <p id="chatgpt-status" class="service-status" role="status" aria-live="polite"></p>
                    <p id="chatgpt-welcome" hidden>Je gebruikt je ChatGPT-abonnement voor KweekKompas. <button id="chatgpt-acknowledge" type="button" class="settings-secondary-button">Begrepen</button></p>
                </div>
                <details id="custom-api-setup" hidden><summary>Geavanceerd</summary>
                    <label class="settings-field"><span>API-adres</span><input id="custom-api-address" type="url" maxlength="2048" placeholder="https://dienst.example/v1" autocomplete="off"></label>
                    <label class="settings-field"><span>Model</span><input id="custom-api-model" maxlength="160" autocomplete="off"></label>
                    <label class="settings-field"><span>API-sleutel</span><input id="custom-api-key" type="password" maxlength="8192" autocomplete="off" spellcheck="false" placeholder="Nieuwe sleutel (optioneel)"></label>
                    <p id="custom-api-key-status" class="service-note"></p>
                    <div class="ollama-actions"><button id="custom-api-save" class="settings-primary-button" type="button">Opslaan</button><button id="custom-api-delete" class="settings-secondary-button" type="button">Sleutel verwijderen</button><button id="custom-api-test" class="settings-secondary-button" type="button">Verbinding testen</button></div>
                    <p id="custom-api-status" class="service-status" role="status" aria-live="polite"></p>
                </details>
                <p id="ai-provider-status" class="service-status" role="status"></p>
                <button class="settings-primary-button" type="submit">AI-keuze opslaan</button>
                <p id="ai-save-status" class="service-status" role="status"></p>
                <div id="ollama-setup" hidden>
                <p><a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">Download Ollama</a></p>
                <details class="ollama-download-details"><summary>Een model downloaden via PowerShell</summary>${ollamaCommandHTML()}</details>
                <p id="ollama-status" class="service-status" role="status" aria-live="polite"></p></div>
                <p id="chatgpt-usage" class="service-note" hidden><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">ChatGPT-abonnement beheren</a></p>
            </form>
            <label class="ai-profile-consent"><input id="ai-profile-consent" type="checkbox"><span>Mijn tuinprofiel gebruiken voor AI-advies</span></label>
            <p class="service-note ai-profile-note">(Bij AI-advies worden alleen klimaat, licht, tuinplek en ervaring meegestuurd. Naam en foto niet. Deze keuze geldt alleen op dit apparaat.)</p>
        </section>
        ${centralAISettingsHTML()}
        ${userManagementHTML()}
        ${publicGardenExportHTML()}
        ${accountSettingsHTML()}
        ${CLOUD_SYNC_ENABLED ? cloudSettingsHTML() : ''}`;
    function say(id, message, panel = document) {
        const el = panel.querySelector('#' + id);
        if (id === 'cloud-status' && !['Opgeslagen op dit apparaat', 'Synchroniseren…', 'Gesynchroniseerd', 'Offline — wijzigingen wachten', 'Conflict — kies een versie'].includes(message)) {
            const detail = panel.querySelector('#cloud-error-detail'); if (detail) detail.textContent = message;
            if (el) el.textContent = busy ? 'Synchroniseren…' : hasConflict() ? 'Conflict — kies een versie' : 'Opgeslagen op dit apparaat';
        } else if (el) el.textContent = message;
    }
    const syncKey = id => `kweekkompas_sync_${id}`;
    const conflictKey = id => `kweekkompas_sync_conflict_${id}`;
    function hasConflict(id = user?.id) {
        return !!id && (conflictAccount === id || gardenStorage.getItem(conflictKey(id)) === 'true');
    }
    function lastSync(id = user?.id) {
        try { return id ? JSON.parse(gardenStorage.getItem(syncKey(id)) || 'null') : null; }
        catch { return null; }
    }
    async function fingerprint(payload) {
        const ordered = { ...payload, seeds: [...payload.seeds].sort((a, b) => String(a.id).localeCompare(String(b.id))) };
        const bytes = new TextEncoder().encode(window.KweekCloudData.stable(ordered));
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    async function recordSync(result, payload, direction, accountId, guard = () => {}, confirmedHash) {
        const saved = { revision: result.revision, hash: confirmedHash ?? await fingerprint(payload), completedAt: new Date().toISOString(), direction };
        guard();
        // This is device bookkeeping, never part of a garden backup/cloud payload.
        try {
            gardenStorage.setItem(syncKey(accountId), JSON.stringify(saved));
            gardenStorage.removeItem(conflictKey(accountId));
        } catch { throw new Error('De cloudactie is geslaagd, maar de synchronisatiestatus kon niet op dit apparaat worden bewaard. Controleer vrije opslagruimte en lees daarna de cloudstatus opnieuw.'); }
    }
    function showConflict(panel) {
        conflictAccount = user?.id;
        try { gardenStorage.setItem(conflictKey(user.id), 'true'); } catch { /* Still block in memory. */ }
        auto.pause('conflict');
        say('cloud-status', 'De cloudkopie is gewijzigd op een ander apparaat. Er is niets overschreven. Kies de cloudkopie of stuur je lokale tuin bewust naar de cloud; je lokale gegevens blijven intussen bewaard.', panel);
        renderAutoUI(panel);
    }
    async function updateLocalStatus(panel = document.getElementById('settings-panel')) {
        if (!panel?.querySelector('#cloud-local-status') || !window.KweekLocalData) return;
        const requestId = ++localStatusRequest;
        const accountId = user?.id;
        const saved = lastSync(accountId);
        say('cloud-login-status', user ? `Ingelogd als ${user.email}.` : 'Niet ingelogd · lokaal gebruik zonder account.', panel);
        say('cloud-last-sync', user && saved?.completedAt ? `Laatste synchronisatie: ${new Date(saved.completedAt).toLocaleString('nl-NL')}` : '', panel);
        try {
            const payload = await window.KweekLocalData.captureCloud();
            const currentHash = user ? await fingerprint(payload) : null;
            if (requestId !== localStatusRequest || accountId !== user?.id) return;
            localSame = !!saved?.hash && currentHash === saved.hash;
            say('cloud-local-status', '', panel);
            const status = panel.querySelector('#cloud-status');
            if (status && !busy) status.textContent = hasConflict() ? 'Conflict — kies een versie' : user && saved?.hash === currentHash ? 'Gesynchroniseerd' : 'Opgeslagen op dit apparaat';
            renderAutoUI(panel);
            const estimate = window.KweekPhotoStorage.estimate(payload, accountId);
            const size = window.KweekCloudData.bytes(estimate.payload);
            say('cloud-copy-size', `Cloudkopie zonder ingebedde foto's: ${(size / 1_000_000).toFixed(2)} MB van maximaal 3,5 MB. Foto’s vóór verwerking: ${estimate.photoCount} uniek, ${(estimate.photoBytes / 1_000_000).toFixed(2)} MB; maximaal 1 MB per foto na verwerking.${size > window.KweekCloudData.MAX_BYTES ? ' Te groot om te uploaden; je lokale tuin blijft bewaard.' : ''}`, panel);
        } catch (error) { say('cloud-copy-size', error.message, panel); say('cloud-local-status', 'Lokale wijzigingen konden niet worden gecontroleerd. Er wordt niets automatisch geüpload.', panel); }
    }
    let autoReport = null, autoChoice = false, autoRemote = false, autoRefresh = false, localSame = false;
    function renderAutoUI(panel = document.getElementById('settings-panel')) {
        if (!panel?.querySelector('#cloud-auto-sync')) return;
        const state = autoReport?.state;
        const control = panel.querySelector('#cloud-auto-sync');
        control.checked = !!state?.enabled; control.disabled = !user || recovery || !navigator.locks || !!autoReport?.fatal || !!autoReport?.busy && !state?.enabled;
        const conflict = !!user && (hasConflict() || state?.paused === 'conflict');
        const needsBasis = !!user && (autoChoice || state?.paused === 'choose' || state?.resolving || state?.enabled && ['example', 'import'].includes(state.paused));
        const mode = conflict ? 'conflict' : needsBasis ? 'basis' : 'normal';
        panel.querySelector('#settings-section-cloud').dataset.syncMode = mode;
        const manualConflict = conflict && !state?.enabled;
        panel.querySelector('#cloud-actions').hidden = !user || recovery || mode !== 'normal';
        control.closest('label').hidden = mode !== 'normal';
        panel.querySelector('#cloud-auto-choices').hidden = mode === 'normal' || manualConflict;
        panel.querySelector('#cloud-conflict-actions').hidden = !manualConflict;
        panel.querySelector('#cloud-auto-choose-remote').hidden = !(cloud ? !!cloud.payload : state?.remoteExists ?? autoRemote);
        panel.querySelectorAll('[data-auto-choice]').forEach(button => { button.disabled = !!autoReport?.busy; });
        panel.querySelector('#cloud-auto-choose-remote').disabled = !autoRemote || !!autoReport?.busy;
        const notes = { manual: 'Handmatige actie uitgevoerd. Zet de schakelaar opnieuw aan om automatisch verder te gaan.', choose: 'Kies het uitgangspunt. Er wordt nog niets vervangen.', conflict: 'Beide tuinen zijn gewijzigd. Kies bewust welke je wilt behouden.', example: 'Voorbeelden geladen. Automatisch synchroniseren is gepauzeerd; kies bewust hoe verder.', import: 'De lokale tuin is gewijzigd. Automatisch synchroniseren is gepauzeerd; kies welke tuin je wilt gebruiken.', account: 'Account gewijzigd of uitgelogd. Zet de schakelaar opnieuw aan om een uitgangspunt te kiezen.', error: 'Automatisch synchroniseren is gepauzeerd. Zet de schakelaar opnieuw aan na het oplossen van de fout.', offline: 'Pogingen tijdelijk gestopt. Bij terugkeer van de verbinding wordt opnieuw geprobeerd.' };
        say('cloud-auto-note', ((state?.enabled || autoChoice || autoReport?.fatal) ? notes[state?.paused] : '') || (!navigator.locks && user ? 'Deze browser ondersteunt geen veilige wachtrijvergrendeling. Gebruik handmatige synchronisatie.' : ''), panel);
        if (autoReport?.message && (state?.enabled || autoChoice || autoReport.fatal) && state?.paused !== 'manual') say('cloud-error-detail', autoReport.message, panel);
        const note = panel.querySelector('#cloud-auto-note');
        if (mode === 'conflict') note.textContent = 'De cloudkopie en lokale tuin verschillen. Automatische synchronisatie is gepauzeerd; kies een versie.';
        else if (mode === 'basis') note.textContent = state?.resolving ? 'Je gekozen lokale tuin wordt verwerkt. Wacht op de serverbevestiging.' : notes[state?.paused] || 'Kies eerst welke tuin het uitgangspunt wordt.';
        const syncing = busy || autoReport?.busy;
        const pending = state?.counter > state?.done;
        const status = panel.querySelector('#cloud-status');
        status.textContent = syncing ? 'Synchroniseren…' : mode === 'conflict' ? 'Conflict — kies een versie' : mode === 'basis' ? 'Uitgangspunt nodig' : state?.paused === 'offline' || state?.retries ? 'Offline — wijzigingen wachten' : pending && state?.enabled && !localSame ? 'Lokale wijzigingen wachten' : user && localSame ? 'Gesynchroniseerd' : 'Opgeslagen op dit apparaat';
    }
    const cloudLock = async fn => navigator.locks ? navigator.locks.request('kweekkompas-cloud-sync', { ifAvailable: true }, lock => lock ? fn() : false) : fn();
    const auto = window.KweekAutoSync.create({
        storage: gardenStorage, nonce: () => crypto.randomUUID(), owner: () => gardenStorage.getItem(OWNER_KEY), claim: id => gardenStorage.setItem(OWNER_KEY, id),
        visible: () => document.visibilityState === 'visible', online: () => navigator.onLine, manualBusy: () => busy, lock: cloudLock,
        canRestore: () => !document.querySelector('#view-add:not(.hidden), #wishlist-detail-modal:not(.hidden), #settings-generic-modal') && !document.activeElement?.matches('input:not([type="checkbox"]):not([type="button"]), textarea, [contenteditable="true"]'),
        capture: () => window.KweekLocalData.captureCloud(), hash: fingerprint,
        remote: async (id, signal) => { const data = await request('cloud-sync', undefined, { signal }); if (data.userId !== id) throw Object.assign(new Error('Account gewijzigd.'), { status: 409 }); cloud = data.snapshot || { revision: 0 }; return cloud; },
        equal: async (local, remote, id) => fingerprint((await window.KweekPhotoStorage.prepare(local, id)).payload).then(async hash => hash === await fingerprint(window.KweekLocalData.validateCloud(remote))),
        hydrate: async (payload, id, signal) => window.KweekLocalData.validateCloud(await window.KweekPhotoStorage.hydrate(payload, id, (route, body) => request(route, body, { signal }), () => {}, { signal })),
        safety: async () => safetyBackup({ payload: await window.KweekLocalData.capture(), owner: gardenStorage.getItem(OWNER_KEY), savedAt: new Date().toISOString() }),
        restore: async (payload, check, signal) => { await window.KweekLocalData.restoreCloud(payload, { managed: true, check, signal }); autoRefresh = true; },
        record: recordSync,
        upload: async (payload, revision, id, signal, check, beforeSnapshot) => {
            let prepared;
            try {
                window.KweekLocalData.validateCloud(payload);
                window.KweekCloudData.assertSize(window.KweekPhotoStorage.estimate(payload, id).payload);
                prepared = await window.KweekPhotoStorage.prepare(payload, id);
            } catch (error) { error.retryable = false; throw error; }
            check();
            const guarded = (route, body) => { check(); return request(route, body, { signal }); };
            const cloudPayload = await window.KweekPhotoStorage.upload(prepared, id, guarded, () => {}, { signal }); check();
            window.KweekCloudData.assertSize(cloudPayload);
            await beforeSnapshot(cloudPayload); check();
            const result = await guarded('cloud-sync', { payload: cloudPayload, revision, expectedUserId: id }); check();
            if (result.userId !== id) throw Object.assign(new Error('Account gewijzigd.'), { status: 409 });
            window.KweekScope?.confirmCloudUpload(); cloud = result; return result;
        },
        confirm: (direction, exists) => confirm(direction === 'cloud' ? 'De cloudtuin als uitgangspunt gebruiken? Dit vervangt de lokale tuin, inclusief eventuele wachtende wijzigingen. Eerst wordt een veiligheidskopie gemaakt.' : 'Deze volledige lokale tuin als uitgangspunt gebruiken en automatisch opslaan? Ook geïmporteerde planten en voorbeelden gaan dan bewust mee.' + (exists ? ' De cloudtuin wordt vervangen na revisiecontrole.' : ' Er wordt een nieuwe cloudkopie gemaakt.')),
        choice: (show, exists) => { autoChoice = show; autoRemote = exists; renderAutoUI(); },
        status: report => {
            if (autoReport?.message && !report.message && !report.busy && report.text === 'Gesynchroniseerd') say('cloud-error-detail', '');
            autoReport = report;
            if (report.state?.enabled && ['example', 'import', 'conflict'].includes(report.state.paused)) { autoChoice = true; autoRemote = true; }
            renderAutoUI();
            if (!report.busy) updateLocalStatus();
            if (!report.busy && autoRefresh) { autoRefresh = false; setTimeout(() => location.reload(), 0); }
        }
    });
    window.KweekCloudStatus = { changed: (source = 'own') => {
        if (!CLOUD_SYNC_ENABLED) return;
        localSame = false;
        if (source === 'own') { try { auto.changed(); } catch { say('cloud-error-detail', 'De wachtrij kon niet worden bewaard. Je bewerking staat wel lokaal; synchroniseer handmatig.'); } }
        clearTimeout(localStatusTimer); localStatusTimer = setTimeout(() => updateLocalStatus(), 600);
    }, external: source => {
        if (CLOUD_SYNC_ENABLED) auto.external(source);
        else window.KweekCloudStatus.changed(source);
    } };
    if (CLOUD_SYNC_ENABLED) {
        window.addEventListener('storage', event => {
            if (event.key === window.KweekAutoSync.GUARD) { auto.cancel(); auto.status(); }
            if (event.key?.startsWith(window.KweekAutoSync.PREFIX) && event.key !== window.KweekAutoSync.GUARD) {
                const state = auto.state();
                if (!state?.enabled || state.paused) auto.cancel();
                auto.status();
            }
            if (event.key === 'moestuin_wishlist' || event.key === 'userProfile' || event.key === 'moestuin_reminders' || event.key === 'moestuin_calendar') auto.status();
            clearTimeout(localStatusTimer); localStatusTimer = setTimeout(() => updateLocalStatus(), 600);
        });
        window.addEventListener('focus', () => { updateLocalStatus(); auto.tick(); });
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') auto.tick(); });
        window.addEventListener('online', async () => { if (!user) await startAccountChoice(); auto.online(); });
        window.addEventListener('pagehide', () => auto.cancel());
        window.addEventListener('pageshow', () => { updateLocalStatus(); auto.online(); });
        setInterval(() => { if (document.visibilityState === 'visible') auto.tick(); }, 60000);
    }
    function renderGeminiModel(panel) {
        const select = panel.querySelector('#ai-gemini-model');
        const isFree = panel.querySelector('#ai-provider').value === 'gemini-free';
        const selected = !isFree ? providerModel('gemini') || GEMINI_MODEL : GEMINI_MODEL;
        const models = isFree ? [[GEMINI_MODEL, 'Gemini 3.5 Flash-Lite (vast)']] : [...GEMINI_PERSONAL_MODELS];
        if (!isFree && !models.some(([value]) => value === selected)) models.push([selected, `${selected} (opgeslagen)`]);
        select.replaceChildren();
        for (const [value, label] of models) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            select.append(option);
        }
        select.value = selected;
        select.disabled = isFree || panel.querySelector('#ai-provider').value !== 'gemini';
        select.required = !isFree;
        say('ai-provider-status', '', panel);
    }
    function syncOllamaCommand(panel) {
        const model = panel.querySelector('#ai-model')?.value || 'gemma4:latest';
        document.querySelectorAll('[data-ollama-model-command]').forEach(input => { input.value = `ollama pull ${model}`; });
    }
    async function updateModel(panel, reset = false) {
        const providerInput = panel.querySelector('#ai-provider');
        const localCustom = false; // Eigen API voorlopig uit de providerkeuze.
        const customOption = providerInput.querySelector('[value="openai-compatible"]');
        customOption.hidden = customOption.disabled = !localCustom;
        const localGPT = Boolean(config?.providers?.chatgpt?.localAvailable);
        if (providerInput.value === 'chatgpt' && !localGPT) providerInput.value = '';
        if (providerInput.value === 'openai-compatible' && !localCustom) providerInput.value = '';
        const provider = providerInput.value;
        const isCustom = provider === 'openai-compatible' && localCustom;
        panel.querySelector('#custom-api-setup').hidden = !isCustom;
        panel.querySelector('#ai-standard-model').hidden = isCustom || !provider;
        const info = config?.providers?.[provider];
        const model = panel.querySelector('#ai-model');
        const select = panel.querySelector('#ai-gemini-model');
        const isFree = provider === 'gemini-free';
        const isPersonal = provider === 'gemini' && (isLoopback || isHostedAdmin());
        const isOpenAI = provider === 'openai' && (isLoopback || isHostedAdmin());
        const isGemini = provider === 'gemini' || isFree;
        const freeKey = panel.querySelector('#gemini-free-key');
        if (panel._geminiKeyProvider !== provider) {
            freeKey.value = '';
            if (isPersonal || panel._geminiKeyProvider === 'gemini') say('ai-save-status', '', panel);
        }
        panel._geminiKeyProvider = provider;
        providerInput.form.classList.toggle('gemini-personal-form', isPersonal || isOpenAI);
        panel.querySelector('#openai-personal-setup').hidden = !isOpenAI;
        const openaiKey = panel.querySelector('#openai-personal-key');
        openaiKey.disabled = !isOpenAI;
        if (!isOpenAI) { openaiKey.value = ''; openaiKey.required = false; }
        panel.querySelector('#gemini-free-setup').hidden = !isPersonal;
        freeKey.disabled = !isPersonal || Boolean(panel._geminiPersonalTesting);
        freeKey.required = false;
        const legacyField = panel.querySelector('#gemini-legacy-key-field');
        const legacyChoice = panel.querySelector('#gemini-use-legacy-key');
        legacyField.hidden = provider !== 'gemini' || (isLoopback ? !panel._geminiLegacyAvailable : !legacyGeminiKey());
        if (!isLoopback) legacyChoice.checked = !legacyField.hidden && useHostedLegacyGeminiKey();
        const isGPT = provider === 'chatgpt';
        panel.querySelector('#chatgpt-setup').hidden = !isGPT;
        panel.querySelector('#chatgpt-usage').hidden = !isGPT || !info?.configured;
        const gptModel = panel.querySelector('#ai-chatgpt-model');
        gptModel.hidden = !isGPT; gptModel.disabled = !isGPT; gptModel.required = isGPT;
        panel.querySelector('#ollama-setup').hidden = provider !== 'ollama';
        say('ollama-status', '', panel);
        const directOllama = window.KweekBrowserOllama?.direct;
        model.hidden = isGemini || isCustom || isGPT; model.disabled = isGemini || isCustom || isGPT || !provider; model.required = !isGemini && !isCustom && !isGPT && Boolean(provider);
        select.hidden = !isGemini; select.required = isGemini; select.disabled = !isGemini;
        panel.querySelector('#ai-settings-form button[type="submit"]').disabled = false;
        panel.querySelector('#ai-settings-form button[type="submit"]').hidden = isCustom;
        panel.querySelector('#ai-settings-form button[type="submit"]').textContent = isPersonal || isOpenAI ? 'Opslaan en testen' : 'AI-keuze opslaan';
        if (!provider) {
            select.hidden = true; select.disabled = true; select.required = false;
            panel.querySelector('#ai-settings-form button[type="submit"]').disabled = true;
            say('ai-provider-status', 'Deze provider is alleen beschikbaar in de lokale app. Kies hier een beschikbare provider.', panel);
            return;
        }
        if (isGPT) { say('ai-provider-status', '', panel); loadChatGPT(panel); return; }
        if (isCustom) {
            select.hidden = true; select.disabled = true; select.required = false;
            say('ai-provider-status', '', panel);
            if (reset) loadCustomAPI(panel);
            return;
        }
        if (isOpenAI) {
            const savedModel = providerModel('openai') || OPENAI_MODEL;
            model.replaceChildren(new Option('GPT-5 mini – snel', OPENAI_MODEL), new Option('GPT-6 Luna – efficiënt', 'gpt-6-luna'));
            if (![...model.options].some(option => option.value === savedModel)) model.add(new Option(`${savedModel} (opgeslagen)`, savedModel));
            model.value = savedModel;
            say('ai-provider-status', '', panel);
            if (reset) void loadOpenAIPersonal(panel);
            return;
        }
        const saved = providerModel(provider);
        if (isGemini) {
            renderGeminiModel(panel);
            if (isFree && reset) {
                void checkGeminiFree(panel);
            } else if (isPersonal && reset) {
                void loadGeminiPersonal(panel);
            }
            return;
        }
        const installedModels = provider === 'ollama' ? (info?.connection?.installedModels || []) : [];
        const ollamaIsReachable = provider === 'ollama' && (info?.connection?.state === 'reachable' || ollamaInstalledModels !== null);
        const modelNames = provider === 'ollama' && ollamaIsReachable
            ? (ollamaInstalledModels ?? installedModels)
            : [info?.model, ...(info?.models || [])];
        const availableModels = [...new Set(modelNames.filter(Boolean))];
        const preferredModel = reset ? saved || info?.model || (provider === 'ollama' ? 'gemma4:latest' : '') : model.value;
        model.replaceChildren();
        for (const name of availableModels) {
            const option = document.createElement('option'); option.value = name; option.textContent = name; model.append(option);
        }
        if (!availableModels.length && preferredModel && !ollamaIsReachable) {
            const option = document.createElement('option'); option.value = preferredModel; option.textContent = preferredModel; model.append(option);
        }
        if (provider === 'ollama' && ollamaIsReachable && !availableModels.length) {
            const option = document.createElement('option'); option.value = ''; option.textContent = 'Geen modellen gevonden'; model.append(option);
        }
        model.value = availableModels.includes(preferredModel) ? preferredModel : (availableModels[0] || '');
        model.disabled = isGemini || isCustom || isGPT || !provider || (provider === 'ollama' && ollamaIsReachable && !availableModels.length);
        syncOllamaCommand(panel);
        say('ai-provider-status', info ? (info.configured ? `${info.label}: backend ingesteld. ${info.available === false ? 'De Ollama-server is momenteel niet bereikbaar.' : 'Beschikbaarheid van het model wordt bij de aanvraag gecontroleerd.'}` : `${info.label}: backendconfiguratie ontbreekt.`) : 'Backend niet beschikbaar.', panel);
        if (provider === 'ollama') say('ai-provider-status', '', panel);
    }
    function renderChatGPT(panel, value) {
        const select = panel.querySelector('#ai-chatgpt-model');
        const current = select.value || (prefs.provider === 'chatgpt' ? prefs.model : '');
        const ready = value.connected && !value.pending;
        panel.querySelector('#chatgpt-account').textContent = value.email || '';
        panel.querySelector('#chatgpt-account').hidden = !value.email;
        panel.querySelector('#chatgpt-management').hidden = !value.connected && !value.accounts?.length;
        panel.querySelector(value.connected ? '#chatgpt-management-actions' : '#chatgpt-entry').append(panel.querySelector('#chatgpt-login'));
        panel.querySelector('#chatgpt-entry').hidden = value.connected;
        panel.querySelector('#chatgpt-login').textContent = value.connected ? 'Opnieuw inloggen' : 'Doorgaan met ChatGPT';
        panel.querySelector('#chatgpt-login').disabled = value.pending;
        panel.querySelector('#chatgpt-other-account').hidden = !value.accounts?.length;
        panel.querySelector('#chatgpt-other-account').disabled = value.pending;
        panel.querySelector('#chatgpt-logout').hidden = !value.connected;
        panel.querySelector('#chatgpt-cancel').hidden = !value.pending;
        panel.querySelector('#chatgpt-reload').hidden = !ready;
        panel.querySelector('#chatgpt-usage').hidden = !value.connected;
        panel.querySelector('#chatgpt-welcome').hidden = !value.welcome;
        const accounts = panel.querySelector('#chatgpt-accounts');
        const selected = accounts.value || value.selected;
        accounts.replaceChildren();
        for (const account of value.accounts || []) { const option = document.createElement('option'); option.value = account.id; option.textContent = account.label; accounts.append(option); }
        if ([...accounts.options].some(option => option.value === selected)) accounts.value = selected;
        panel.querySelector('#chatgpt-accounts-field').hidden = accounts.options.length < 2;
        if (value.models || !ready) {
            select.replaceChildren();
            for (const item of value.models || []) { const option = document.createElement('option'); option.value = item.id; option.textContent = item.label; select.append(option); }
            if ([...select.options].some(option => option.value === current)) select.value = current;
            else if (current && select.options.length) { const option = document.createElement('option'); option.value = ''; option.textContent = 'Kies een beschikbaar model'; option.disabled = true; select.prepend(option); select.value = ''; }
        }
        select.disabled = !ready || !select.options.length;
        panel.querySelector('#ai-settings-form button[type="submit"]').disabled = !ready || !select.value;
        say('chatgpt-status', value.pending ? 'Rond de login af in het geopende venster.' : value.connected && value.message === 'Verbonden met ChatGPT.' ? '' : value.message || '', panel);
        if (config?.providers?.chatgpt) config.providers.chatgpt.configured = value.connected;
    }
    async function loadChatGPT(panel) {
        const version = panel._chatgptVersion = (panel._chatgptVersion || 0) + 1;
        const valid = () => panel.isConnected && panel._chatgptVersion === version && panel.querySelector('#ai-provider').value === 'chatgpt';
        try {
            const value = await request('chatgpt', { action: 'status' });
            if (!valid()) return;
            renderChatGPT(panel, value);
            if (value.pending) { setTimeout(() => { if (valid()) loadChatGPT(panel); }, 1500); return; }
            if (value.connected) {
                const catalog = await request('chatgpt', { action: 'models' });
                if (valid()) { renderChatGPT(panel, catalog); if (!catalog.models.length) say('chatgpt-status', 'Er zijn geen ChatGPT-modellen beschikbaar voor dit account.', panel); }
            }
        } catch (error) { if (valid()) { panel.querySelector('#ai-chatgpt-model').disabled = true; panel.querySelector('#ai-settings-form button[type="submit"]').disabled = true; say('chatgpt-status', error.message, panel); } }
    }
    async function chatGPTAction(panel, action, newAccount = false) {
        ++panel._chatgptVersion;
        let popup;
        if (action === 'login') { popup = window.open('about:blank', '_blank', 'popup,width=620,height=760'); if (!popup) { say('chatgpt-status', 'Sta het inlogvenster toe en probeer opnieuw.', panel); return; } popup.opener = null; }
        panel.querySelectorAll('#chatgpt-setup button').forEach(button => { button.disabled = true; });
        try {
            const value = await request('chatgpt', { action, ...(newAccount ? { newAccount: true } : action === 'login' ? { accountId: panel.querySelector('#chatgpt-accounts').value || undefined } : {}) });
            if (popup && value.authorizationURL) popup.location.href = value.authorizationURL;
            if (panel.isConnected && panel.querySelector('#ai-provider').value === 'chatgpt') { renderChatGPT(panel, value); loadChatGPT(panel); }
        } catch (error) { popup?.close(); if (panel.isConnected) say('chatgpt-status', error.message, panel); }
        finally { panel.querySelectorAll('#chatgpt-setup button').forEach(button => { button.disabled = false; }); }
    }
    function legacyGeminiKey() {
        try { return sessionStorage.getItem(LEGACY_GEMINI_KEY) || ''; } catch { return ''; }
    }
    function useHostedLegacyGeminiKey() {
        try { return sessionStorage.getItem(USE_LEGACY_GEMINI_KEY) === 'true'; } catch { return false; }
    }
    function showGeminiPersonalMetadata(panel, { keyConfigured, legacyKeyAvailable, usingLegacyKey }) {
        const input = panel.querySelector('#gemini-free-key');
        input.placeholder = keyConfigured ? 'Nieuwe API-sleutel' : 'Plak je Gemini API-sleutel';
        input.required = !keyConfigured;
        say('gemini-free-key-status', keyConfigured ? 'Je sleutel is ingesteld. Laat het veld leeg om die te behouden.' : '', panel);
        panel.querySelector('#gemini-personal-key-link').hidden = keyConfigured;
        panel._geminiLegacyAvailable = legacyKeyAvailable;
        panel.querySelector('#gemini-legacy-key-field').hidden = !legacyKeyAvailable;
        panel.querySelector('#gemini-use-legacy-key').checked = Boolean(usingLegacyKey);
    }
    async function loadGeminiPersonal(panel) {
        const version = panel._geminiPersonalVersion = (panel._geminiPersonalVersion || 0) + 1;
        const current = () => panel.isConnected && panel._geminiPersonalVersion === version && panel.querySelector('#ai-provider').value === 'gemini';
        try {
            const value = isLoopback
                ? await request('gemini-personal', { action: 'get' })
                : await request('admin-personal-ai', { action: 'get' }).then(result => ({
                    keyConfigured: result.geminiConfigured,
                    legacyKeyAvailable: Boolean(legacyGeminiKey()),
                    usingLegacyKey: useHostedLegacyGeminiKey()
                }));
            if (current()) showGeminiPersonalMetadata(panel, value);
        } catch (error) {
            if (current()) say('ai-save-status', error.status ? error.message : 'De persoonlijke Gemini-instellingen zijn niet bereikbaar.', panel);
        }
    }
    async function saveGeminiPersonal(panel, providerInput, model, saveVersion) {
        if (panel._geminiPersonalTesting) return;
        panel._geminiPersonalTesting = true;
        ++panel._geminiPersonalVersion;
        const keyInput = panel.querySelector('#gemini-free-key');
        const modelInput = panel.querySelector('#ai-gemini-model');
        const legacyChoice = panel.querySelector('#gemini-use-legacy-key');
        const submit = panel.querySelector('#ai-settings-form button[type="submit"]');
        providerInput.disabled = modelInput.disabled = keyInput.disabled = legacyChoice.disabled = submit.disabled = true;
        const useHostedLegacy = !isLoopback && legacyGeminiKey() && !legacyChoice.closest('label').hidden && legacyChoice.checked && !keyInput.value.trim();
        say('ai-save-status', useHostedLegacy ? 'Instelling opslaan…' : `Verbinding met ${model} testen…`, panel);
        try {
            if (useHostedLegacy) {
                sessionStorage.setItem(USE_LEGACY_GEMINI_KEY, 'true');
                const next = { provider: 'gemini', model };
                storeProviderChoice(next); prefs = next; updateDashboardProvider();
                say('ai-save-status', 'Opgeslagen voor de tuinassistent en de zadenhulp.', panel);
                return;
            }
            const value = isLoopback
                ? await request('gemini-personal', { action: 'save-test', model, apiKey: keyInput.value, useLegacyKey: !legacyChoice.closest('label').hidden && legacyChoice.checked })
                : await request('admin-personal-ai', { action: 'save-test', provider: 'gemini', model, apiKey: keyInput.value }).then(result => ({
                    ...result,
                    legacyKeyAvailable: Boolean(legacyGeminiKey()),
                    usingLegacyKey: false
                }));
            if (!isLoopback && legacyGeminiKey()) sessionStorage.setItem(USE_LEGACY_GEMINI_KEY, 'false');
            if (saveVersion !== providerSaveVersion) return;
            if (panel.isConnected && providerInput.value === 'gemini') showGeminiPersonalMetadata(panel, value);
            const next = { provider: 'gemini', model };
            try { storeProviderChoice(next); }
            catch { say('ai-save-status', 'De verbinding werkt, maar de modelkeuze kon niet worden opgeslagen in deze browser.', panel); return; }
            prefs = next;
            updateDashboardProvider();
            say('ai-save-status', value.message, panel);
        } catch (error) {
            say('ai-save-status', error.status ? error.message : 'De persoonlijke Gemini-instellingen zijn niet bereikbaar.', panel);
        } finally {
            keyInput.value = '';
            panel._geminiPersonalTesting = false;
            providerInput.disabled = legacyChoice.disabled = false;
            if (providerInput.value === 'gemini') modelInput.disabled = keyInput.disabled = submit.disabled = false;
        }
    }
    async function loadOpenAIPersonal(panel) {
        try {
            const result = isLoopback
                ? await request('openai-personal', { action: 'get' })
                : await request('admin-personal-ai', { action: 'get' }).then(data => ({ keyConfigured: data.openaiConfigured }));
            if (!panel.isConnected || panel.querySelector('#ai-provider').value !== 'openai') return;
            const input = panel.querySelector('#openai-personal-key');
            input.placeholder = result.keyConfigured ? 'Nieuwe API-sleutel' : 'Plak je OpenAI API-sleutel';
            input.required = !result.keyConfigured;
            say('openai-personal-key-status', result.keyConfigured ? 'Je sleutel is ingesteld. Laat het veld leeg om die te behouden.' : '', panel);
        } catch (error) { if (panel.isConnected) say('ai-save-status', error.status ? error.message : 'De persoonlijke GPT-instellingen zijn niet bereikbaar.', panel); }
    }
    async function saveOpenAIPersonal(panel, providerInput, model, saveVersion) {
        const input = panel.querySelector('#openai-personal-key');
        const modelInput = panel.querySelector('#ai-model');
        const submit = panel.querySelector('#ai-settings-form button[type="submit"]');
        providerInput.disabled = modelInput.disabled = input.disabled = submit.disabled = true;
        say('ai-save-status', `Verbinding met ${model} testen…`, panel);
        try {
            const result = isLoopback
                ? await request('openai-personal', { action: 'save-test', model, apiKey: input.value })
                : await request('admin-personal-ai', { action: 'save-test', provider: 'openai', model, apiKey: input.value });
            if (saveVersion !== providerSaveVersion) return;
            const next = { provider: 'openai', model };
            storeProviderChoice(next);
            prefs = next;
            updateDashboardProvider();
            input.value = '';
            input.required = false;
            input.placeholder = 'Nieuwe API-sleutel';
            say('openai-personal-key-status', 'Je sleutel is ingesteld. Laat het veld leeg om die te behouden.', panel);
            say('ai-save-status', result.message, panel);
        } catch (error) { say('ai-save-status', error.status ? error.message : 'De lokale GPT-instellingen zijn niet bereikbaar.', panel); }
        finally { providerInput.disabled = modelInput.disabled = input.disabled = submit.disabled = false; }
    }
    async function checkGeminiFree(panel) {
        const version = panel._geminiFreeVersion = (panel._geminiFreeVersion || 0) + 1;
        const current = () => panel.isConnected && panel._geminiFreeVersion === version && panel.querySelector('#ai-provider').value === 'gemini-free';
        if (user && !recovery && config?.providers?.['gemini-free']?.configured === false) {
            say('ai-provider-status', FREE_GEMINI_UNCONFIGURED, panel);
            return;
        }
        say('ai-provider-status', 'Beschikbaarheid controleren…', panel);
        try {
            await request('gemini-free', { action: 'status' });
            if (current()) say('ai-provider-status', 'Beschikbaar voor je KweekKompas-account.', panel);
        } catch (error) {
            if (current()) say('ai-provider-status', error.status ? error.message : 'Gemini – Free tier is nu niet bereikbaar.', panel);
        }
    }
    function showCustomMetadata(panel, value) {
        panel.querySelector('#custom-api-address').value = value.address;
        panel.querySelector('#custom-api-model').value = value.model;
        panel.querySelector('#custom-api-key').value = '';
        say('custom-api-key-status', value.keyConfigured ? 'Sleutel ingesteld.' : 'Geen sleutel ingesteld.', panel);
    }
    async function loadCustomAPI(panel) {
        try {
            const value = await request('local-api', { action: 'get' });
            if (panel.querySelector('#ai-provider')?.value === 'openai-compatible' && panel.isConnected) showCustomMetadata(panel, value);
        } catch { say('custom-api-status', 'Lokale instellingen zijn niet bereikbaar.', panel); }
    }
    async function customAPIAction(panel, action) {
        const buttons = [...panel.querySelectorAll('#custom-api-setup button')];
        if (buttons.some(button => button.disabled)) return;
        buttons.forEach(button => { button.disabled = true; });
        const keyInput = panel.querySelector('#custom-api-key');
        const body = { action };
        if (action === 'save') Object.assign(body, { address: panel.querySelector('#custom-api-address').value.trim(), model: panel.querySelector('#custom-api-model').value.trim(), apiKey: keyInput.value });
        say('custom-api-status', action === 'test' ? 'Eén minimale testaanvraag uitvoeren…' : 'Instellingen verwerken…', panel);
        try {
            const value = await request('local-api', body);
            showCustomMetadata(panel, value);
            if (action === 'save') {
                const next = { provider: 'openai-compatible', model: value.model };
                localStorage.setItem(PREFS_KEY, JSON.stringify(next)); prefs = next;
                if (config) Object.assign(config.providers['openai-compatible'], { model: value.model, configured: true });
                updateDashboardProvider();
            }
            say('custom-api-status', action === 'save' ? 'Lokaal opgeslagen voor de tuinassistent en de zadenhulp.' : action === 'delete-key' ? 'Opgeslagen sleutel verwijderd.' : value.message, panel);
        } catch (error) { say('custom-api-status', error.status ? error.message : 'Lokale instellingen zijn niet bereikbaar.', panel); }
        finally { keyInput.value = ''; delete body.apiKey; buttons.forEach(button => { button.disabled = false; }); }
    }
    async function refreshOllamaModels(panel) {
        const status = panel.querySelector('#ollama-status');
        if (!status) return;
        say('ollama-status', 'Ollama en geïnstalleerde modellen controleren…', panel);
        try {
            let connection;
            if (window.KweekBrowserOllama?.direct) {
                connection = await window.KweekBrowserOllama.inspect(panel.querySelector('#ai-model').value.trim());
            } else {
                config = await request('ai-config');
                connection = config.providers?.ollama?.connection;
            }
            if (!status.isConnected || panel.querySelector('#ai-provider').value !== 'ollama') return;
            ollamaInstalledModels = connection?.state === 'reachable' ? (connection.installedModels || []) : [];
            updateModel(panel, false);
            if (connection?.state === 'reachable') {
                const models = connection.installedModels || [];
                say('ollama-status', models.length ? '' : 'Ollama is bereikbaar, maar er zijn nog geen modellen gedownload.', panel);
            } else {
                say('ollama-status', connection?.message || 'Ollama is niet bereikbaar. Start Ollama en open Instellingen → AI opnieuw.', panel);
            }
        } catch (error) {
            say('ollama-status', error.code ? error.message : 'Ollama-modellen konden niet worden opgehaald. Start Ollama en open Instellingen → AI opnieuw.', panel);
            appendOllamaHelp(panel.querySelector('#ollama-status'), error);
        }
    }
    function displayAccount(panel, configured) {
        say('cloud-account-name', user ? user.email : 'Je werkt lokaal', panel);
        panel.querySelector('#cloud-open-account').hidden = Boolean(user) && !recovery;
        panel.querySelector('#cloud-actions').hidden = !user || recovery;
        say('cloud-status', !configured ? 'Accountservice niet beschikbaar. Je tuin blijft lokaal bewaard.' : recovery ? 'Stel je nieuwe wachtwoord in via de accountpopup.' : user ? 'Cloudstatus laden…' : '', panel);
        panel.querySelector('#cloud-conflict-actions').hidden = !hasConflict() || !user || recovery;
        updateLocalStatus(panel); renderAutoUI(panel);
    }
    function renderAuthMode(panel) {
        const descriptions = {
            login: ['Inloggen', 'Gebruik je bestaande KweekKompas-account.'],
            signup: ['Account aanmaken', 'Gebruik een wachtwoord van minimaal 8 tekens.'],
            reset: ['Wachtwoord vergeten', 'Vul je e-mailadres in om een herstelmail aan te vragen.'],
            resend: ['Bevestigingsmail opnieuw sturen', 'Vul je e-mailadres in om opnieuw een bevestigingsmail aan te vragen.'],
            password: ['Nieuw wachtwoord instellen', 'Kies een nieuw wachtwoord en herhaal het hieronder.']
        };
        say('cloud-form-title', descriptions[authMode][0], panel);
        say('cloud-form-description', descriptions[authMode][1], panel);
        panel.querySelectorAll('[data-auth-mode]').forEach(button => {
            const active = button.dataset.authMode === authMode;

            button.classList.toggle('active', active);
        });
        panel.querySelector('#account-tabs').hidden = authMode === 'password';
        panel.querySelector('#account-forgot').hidden = !['login', 'signup'].includes(authMode);
        panel.querySelector('#account-resend').hidden = !confirmationPending || authMode === 'password';
        panel.querySelectorAll('[role="tab"]').forEach(button => {
            const active = button.dataset.authMode === (authMode === 'signup' ? 'signup' : 'login');
            button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
        });
        const password = panel.querySelector('#cloud-password');
        const needsPassword = ['login', 'signup', 'password'].includes(authMode);
        password.closest('label').hidden = !needsPassword; password.disabled = !needsPassword;
        password.required = needsPassword; password.minLength = authMode === 'login' ? 1 : 8;
        password.autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
        password.closest('label').querySelector('span').textContent = authMode === 'password' ? 'Nieuw wachtwoord (minimaal 8 tekens)' : authMode === 'signup' ? 'Wachtwoord (minimaal 8 tekens)' : 'Wachtwoord';
        panel.querySelector('#cloud-email').closest('label').hidden = authMode === 'password';
        panel.querySelector('#cloud-email').disabled = authMode === 'password';
        const confirm = panel.querySelector('#cloud-password-confirm');
        confirm.disabled = authMode !== 'password'; confirm.required = authMode === 'password';
        panel.querySelector('#cloud-password-confirm-field').hidden = authMode !== 'password';
        panel.querySelector('#cloud-auth-submit').textContent = { login: 'Inloggen', signup: 'Registratie verzenden', reset: 'Herstelmail sturen', resend: 'Bevestigingsmail sturen', password: 'Nieuw wachtwoord opslaan' }[authMode];
    }
    function validateAuthForm(panel) {
        const email = panel.querySelector('#cloud-email');
        const password = panel.querySelector('#cloud-password');
        const repeat = panel.querySelector('#cloud-password-confirm');
        panel.querySelectorAll('#cloud-login-form input').forEach(input => input.removeAttribute('aria-invalid'));
        const fail = (input, message) => {
            input.setAttribute('aria-invalid', 'true');
            authMessage = message;
            say('cloud-auth-status', message, panel); input.focus(); return false;
        };
        if (!email.disabled && !email.value.trim()) return fail(email, 'Vul je e-mailadres in voordat je verzendt.');
        if (!email.disabled && email.validity.typeMismatch) return fail(email, 'Vul een geldig e-mailadres in.');
        if (!password.disabled && !password.value) return fail(password, 'Vul je wachtwoord in voordat je verzendt.');
        if (!password.disabled && password.value.length < password.minLength) return fail(password, `Gebruik een wachtwoord van minimaal ${password.minLength} tekens.`);
        if (!repeat.disabled && !repeat.value) return fail(repeat, 'Herhaal je nieuwe wachtwoord.');
        if (!repeat.disabled && password.value !== repeat.value) return fail(repeat, 'De twee wachtwoorden zijn niet gelijk.');
        return true;
    }
    async function readCloud(panel) {
        cloud = null;
        const data = await request('cloud-sync');
        if (data.userId !== user?.id) throw new Error('Het account is gewijzigd. Open Instellingen opnieuw.');
        cloud = data.snapshot || { revision: 0 };
        say('cloud-status', `${cloud.revision ? `Cloudkopie versie ${cloud.revision}, bijgewerkt op ${new Date(cloud.updated_at).toLocaleString('nl-NL')}.` : 'Nog geen cloudkopie.'}`, panel);
        const saved = lastSync();
        if (!auto.state()?.enabled || auto.state()?.paused) {
            if ((saved && cloud.revision !== saved.revision) || hasConflict()) showConflict(panel);
        }
        await updateLocalStatus(panel);
    }
    async function safetyStore() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(window.KweekScope?.database('KweekKompasSafety') || 'KweekKompasSafety', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('backups');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(new Error('De veiligheidskopie is niet beschikbaar.'));
        });
    }
    async function safetyBackup(value) {
        const db = await safetyStore();
        try {
            return await new Promise((resolve, reject) => {
                const tx = db.transaction('backups', value === undefined ? 'readonly' : 'readwrite');
                const req = value === undefined ? tx.objectStore('backups').get('before-cloud-restore') : tx.objectStore('backups').put(value, 'before-cloud-restore');
                tx.oncomplete = () => resolve(req.result);
                tx.onerror = tx.onabort = () => reject(new Error('Veiligheidskopie opslaan/lezen mislukt. Lokale gegevens zijn niet vervangen.'));
            });
        } finally { db.close(); }
    }
    async function action(kind, panel) {
        if (kind === 'logout') {
            auto.pause('account'); auto.setAccount(null);
            // Aborting an active upload rejects its promise. That expected
            // cancellation must not prevent the logout request from running.
            // Photo-upload also wraps network aborts in an ordinary Error.
            // This job was explicitly cancelled; none of its failures block logout.
            await auto.idle().catch(() => {});
        }
        else if (['upload', 'download', 'replace', 'recover'].includes(kind)) { if (auto.state()?.enabled && !auto.state()?.paused) auto.pause('manual'); else auto.cancel(); await auto.idle(); }
        const result = await cloudLock(() => actionUnlocked(kind, panel));
        if (result === false) say('cloud-error-detail', 'Er loopt al een synchronisatie in een ander tabblad. Probeer straks opnieuw.', panel);
    }
    async function actionUnlocked(kind, panel) {
        if (!user && kind !== 'recover' && kind !== 'logout') {
            openAccountPopup('login', { section: 'cloud', action: kind });
            return;
        }
        if (busy) return;
        busy = true;
        panel.querySelectorAll('#settings-section-cloud button').forEach(button => { button.disabled = true; });
        try {
            if (kind === 'recover') {
                const saved = await safetyBackup();
                if (!saved) throw new Error('Er is nog geen veiligheidskopie van een cloudherstel.');
                if (!confirm('De vorige lokale tuin terugzetten? Dit vervangt je huidige lokale gegevens.')) return;
                await window.KweekLocalData.restore(saved.payload);
                if (saved.owner) gardenStorage.setItem(OWNER_KEY, saved.owner); else gardenStorage.removeItem(OWNER_KEY);
                location.reload();
            } else if (kind === 'logout') {
                accountVersion++;
                await request('auth', { action: 'logout' }); accountVersion++; applyAccountSession({ user: null }); cloud = null; conflictAccount = null; authMode = 'login'; authMessage = 'Uitgelogd. Je lokale tuin is behouden.'; displayAccount(panel, true);
            } else if (kind === 'status') await readCloud(panel);
            else if (kind === 'upload' || kind === 'replace') {
                if (kind === 'upload') await readCloud(panel);
                if (!user || !cloud) throw new Error('Lees eerst de cloudstatus.');
                const accountId = user.id;
                const saved = lastSync(accountId);
                if (kind === 'upload' && (hasConflict(accountId) || (saved && saved.revision !== cloud.revision))) { showConflict(panel); return; }
                if (kind === 'replace') {
                    if (!hasConflict(accountId)) throw new Error('Lees eerst de cloudstatus en kies bij een conflict welke tuin je wilt bewaren.');
                    await readCloud(panel); // Read before explicit destructive choice; CAS still protects this revision.
                }
                const owner = gardenStorage.getItem(OWNER_KEY);
                const warning = (['example', 'import'].includes(auto.state()?.paused) ? 'Ook geïmporteerde gegevens en voorbeelden in deze lokale tuin gaan bewust mee.\n\n' : '') + (owner && owner !== user.id ? 'Deze lokale tuin is aan een ander account gekoppeld. Kopieer deze tuin bewust naar dit account?\n\n' : '');
                const payload = window.KweekLocalData.validateCloud(await window.KweekLocalData.captureCloud());
                window.KweekCloudData.assertSize(window.KweekPhotoStorage.estimate(payload, accountId).payload);
                if (!confirm(`${warning}${kind === 'replace' ? 'Je kiest bewust je lokale tuin boven de gewijzigde cloudkopie.\n\n' : ''}De lokale tuin opslaan voor ${user.email}? ${cloud.revision ? `De bestaande cloudkopie (versie ${cloud.revision}) wordt vervangen.` : 'Je maakt een nieuwe cloudkopie.'} Planten, foto’s, favorieten, kalender, planning, verlanglijst en tuinprofiel gaan mee. Foto’s worden voor upload zo nodig verkleind naar maximaal 1600 pixels en 1 MB; lokale originelen blijven behouden. Apparaatinstellingen blijven lokaal.`)) return;
                const revision = cloud.revision;
                say('cloud-status', 'Foto’s voorbereiden voor private opslag…', panel);
                const prepared = await window.KweekPhotoStorage.prepare(payload, accountId);
                const cloudPayload = await window.KweekPhotoStorage.upload(prepared, accountId, request, message => say('cloud-status', message, panel));
                window.KweekCloudData.assertSize(cloudPayload);
                say('cloud-status', 'Foto’s beschikbaar. Cloudkopie opslaan…', panel);
                const result = await request('cloud-sync', { payload: cloudPayload, revision, expectedUserId: accountId });
                if (result.userId !== accountId || user?.id !== accountId) throw new Error('Het account is gewijzigd.');
                window.KweekScope?.confirmCloudUpload();
                gardenStorage.setItem(OWNER_KEY, accountId); cloud = result;
                await recordSync(result, payload, 'upload', accountId); await auto.manualBaseline(result, payload, 'upload', accountId);
                conflictAccount = null; panel.querySelector('#cloud-conflict-actions').hidden = true;
                say('cloud-status', `Cloudkopie versie ${result.revision} opgeslagen voor ${user.email}.`, panel);
                await updateLocalStatus(panel);
            } else if (kind === 'download') {
                if (!user) throw new Error('Log eerst in.');
                await readCloud(panel);
                if (!cloud.payload) throw new Error('Er staat nog geen tuin in de cloud.');
                const accountId = user.id;
                let selected = window.KweekLocalData.validateCloud(cloud.payload);
                if (!confirm(`De cloudtuin van ${user.email} (versie ${cloud.revision}) naar dit apparaat halen? De tuingegevens in deze kopie worden vervangen; apparaatinstellingen blijven lokaal. Eerst wordt een veiligheidskopie gemaakt.`)) return;
                const before = await window.KweekLocalData.capture();
                const beforeHash = await fingerprint(window.KweekCloudData.select(before));
                selected = window.KweekLocalData.validateCloud(await window.KweekPhotoStorage.hydrate(selected, accountId, request, message => say('cloud-status', message, panel)));
                await safetyBackup({ payload: before, owner: gardenStorage.getItem(OWNER_KEY), savedAt: new Date().toISOString() });
                if (beforeHash !== await fingerprint(await window.KweekLocalData.captureCloud())) throw new Error('De lokale tuin is intussen gewijzigd. Er is niets vervangen. Probeer het terughalen opnieuw.');
                if (user?.id !== accountId) throw new Error('Het account is gewijzigd. Er is niets vervangen.');
                await window.KweekLocalData.restoreCloud(selected);
                gardenStorage.setItem(OWNER_KEY, user.id);
                const restoredPayload = await window.KweekLocalData.captureCloud();
                await recordSync(cloud, restoredPayload, 'download', accountId); await auto.manualBaseline(cloud, restoredPayload, 'download', accountId);
                conflictAccount = null;
                location.reload();
            }
        } catch (error) {
            if (kind === 'recover') say('cloud-recover-status', error.message, panel);
            if (error.status === 409 && user) showConflict(panel);
            else say('cloud-status', error.name === 'BackupValidationError' ? 'De cloudkopie bevat ongeldige tuingegevens. Je lokale gegevens zijn niet vervangen.' : error.name === 'TypeError' ? 'Geen verbinding. De actie is niet afgerond; je lokale tuin blijft volledig behouden.' : error.message, panel);
            await updateLocalStatus(panel);
        }
        finally { busy = false; panel.querySelectorAll('#settings-section-cloud button').forEach(button => { button.disabled = false; }); updateLocalStatus(panel); }
    }
    const ACCOUNT_CHOICE = 'kweekkompas_account_choice';
    const isLoginRequired = () => !user && !recovery && accountConfigured !== false && sessionStorage.getItem(ACCOUNT_CHOICE) !== 'local';
    let confirmationPending = false;
    let accountReturn = null;
    let accountDialog = null;
    function closeAccount(returnToSettings = false) {
        if (!accountDialog?.open) return;
        accountDialog.close();
        if (returnToSettings && accountReturn) {
            const target = accountReturn;
            window.openSettingsSection?.(target.section);
            setTimeout(() => document.querySelector(target.action ? '[data-cloud-action="' + target.action + '"]' : '#settings-section-account, #cloud-open-account:not([hidden]), #settings-section-cloud')?.focus({ preventScroll: true }), 50);
        }
        accountReturn = null;
    }
    function ensureAccountPopup() {
        if (accountDialog) return accountDialog;
        const panel = document.createElement('dialog');
        panel.id = 'account-popup'; panel.setAttribute('aria-labelledby', 'account-title');
        panel.innerHTML = `<div class="account-popup-header"><h2 id="account-title">KweekKompas account</h2><button type="button" id="account-close" aria-label="Accountpopup sluiten">×</button></div>
<div id="account-choice"><p>Hoe wil je beginnen?</p><div class="account-choice-actions"><button class="settings-primary-button" type="button" data-start-mode="login">Inloggen</button><button class="account-link" type="button" id="account-local">Lokaal doorgaan</button></div></div>
<div id="account-form-area" hidden><div id="account-tabs" role="tablist" aria-label="Account"><button type="button" role="tab" aria-controls="account-form-content" data-auth-mode="login">Inloggen</button></div>
<div id="account-form-content"><h3 id="cloud-form-title">Inloggen</h3><p id="cloud-form-description" class="service-note"></p>
<form id="cloud-login-form" class="service-form" novalidate aria-labelledby="cloud-form-title" aria-describedby="cloud-auth-status"><label class="settings-field"><span>E-mailadres</span><input id="cloud-email" type="email" required autocomplete="username"></label><label class="settings-field"><span>Wachtwoord</span><input id="cloud-password" type="password" required autocomplete="current-password"></label><label class="settings-field" id="cloud-password-confirm-field" hidden><span>Herhaal nieuw wachtwoord</span><input id="cloud-password-confirm" type="password" autocomplete="new-password" disabled></label><p id="cloud-auth-status" class="service-status" role="status" aria-live="polite"></p><button class="settings-primary-button" type="submit" id="cloud-auth-submit">Inloggen</button></form></div>
<div class="account-links"><button type="button" id="account-forgot" class="account-link" data-auth-mode="reset">Wachtwoord vergeten</button><button type="button" id="account-resend" class="account-link" data-auth-mode="resend" hidden>Bevestigingsmail opnieuw sturen</button></div><button class="account-link account-return" type="button" id="cloud-return">Terug naar KweekKompas</button></div>`;
        document.body.append(panel); accountDialog = panel;
        panel.querySelector('#account-local').onclick = () => { sessionStorage.setItem(ACCOUNT_CHOICE, 'local'); closeAccount(); };
        panel.querySelector('#account-close').onclick = () => { if (!isLoginRequired()) closeAccount(true); };
        panel.addEventListener('cancel', event => { event.preventDefault(); if (!isLoginRequired()) closeAccount(true); });
        panel.querySelector('#cloud-return').onclick = () => { if (!isLoginRequired()) closeAccount(true); };
        panel.querySelectorAll('[data-start-mode]').forEach(button => button.onclick = () => openAccountPopup(button.dataset.startMode));
        panel.querySelectorAll('[data-auth-mode]').forEach(button => {
            button.onclick = () => {
                authMode = button.dataset.authMode; authMessage = ''; renderAuthMode(panel);
                panel.querySelector('#cloud-password').value = ''; panel.querySelector('#cloud-password-confirm').value = '';
                panel.querySelectorAll('input').forEach(input => input.removeAttribute('aria-invalid'));
                say('cloud-auth-status', '', panel);
            };
            if (button.getAttribute('role') === 'tab') button.onkeydown = event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault(); const tabs = [...panel.querySelectorAll('[role="tab"]')];
                if (tabs.length < 2) return;
                const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[1] : tabs.find(tab => tab !== button);
                next.click(); next.focus();
            };
        });
        panel.querySelector('#cloud-login-form').onsubmit = async event => {
            event.preventDefault();
            if (busy) return say('cloud-auth-status', 'Een aanvraag loopt nog. Wacht op de melding voordat je opnieuw verzendt.', panel);
            if (!validateAuthForm(panel)) return;
            busy = true;
            const button = event.target.querySelector('button'); button.disabled = true;
            const passwordInput = panel.querySelector('#cloud-password');
            const password = passwordInput.value; passwordInput.value = '';
            panel.querySelector('#cloud-password-confirm').value = '';
            try {
                const mode = authMode;
                accountVersion++; auto.setAccount(null);
                authMessage = 'Aanvraag wordt verstuurd…';
                say('cloud-auth-status', authMessage, panel);
                await accountSessionRequest?.catch(() => {});
                const data = await request('auth', { action: mode, email: panel.querySelector('#cloud-email').value.trim(), ...(['login', 'signup', 'password'].includes(mode) ? { password } : {}) });
                authMessage = data.message || (mode === 'password' ? 'Je nieuwe wachtwoord is opgeslagen. Je lokale tuin is behouden.' : 'Ingelogd. Je lokale tuin is behouden.');
                if (data.user) {
                    accountVersion++;
                    applyAccountSession({ ...data, recovery: false });
                    accountConfigured = true; accountFeedback = ''; auto.setAccount(user.id, true); authMode = 'login'; cloud = null; confirmationPending = false; closeAccount(true);
                }
                if (mode === 'signup' && !data.user) confirmationPending = true;
                renderAuthMode(panel);
                say('cloud-auth-status', authMessage, panel);
            } catch (error) { authMessage = error.message; if (/bevestig|confirmation/i.test(authMessage)) confirmationPending = true; renderAuthMode(panel); say('cloud-auth-status', authMessage, panel); }
            finally { busy = false; button.disabled = false; }
        };
        return panel;
    }
    function openAccountPopup(mode = 'login', target = null) {
        const panel = ensureAccountPopup();
        if (target) accountReturn = target;
        else if (document.querySelector('.settings-panel.open')) accountReturn = { section: 'account' };
        if (document.querySelector('.settings-panel.open')) window.toggleSettingsPanel_REPAIR_V131?.();
        const choice = mode === 'choice';
        const required = isLoginRequired();
        panel.classList.toggle('is-login-required', required);
        panel.querySelector('#account-close').hidden = required;
        panel.querySelector('#cloud-return').hidden = required;
        panel.querySelector('#account-choice').hidden = !choice;
        panel.querySelector('#account-form-area').hidden = choice;
        if (!choice) { authMode = recovery ? 'password' : mode; renderAuthMode(panel); say('cloud-auth-status', authMessage, panel); }
        if (!panel.open) panel.showModal();
        (choice ? panel.querySelector('[data-start-mode="login"]') : panel.querySelector(authMode === 'password' ? '#cloud-password' : '#cloud-email')).focus();
    }
    async function startAccountChoice() {
        try {
            await refreshAccountSession();
            if (CLOUD_SYNC_ENABLED) auto.setAccount(recovery ? null : user?.id);
            if (recovery) openAccountPopup('password');
            else if (!user && accountConfigured !== false && sessionStorage.getItem(ACCOUNT_CHOICE) !== 'local' && !accountDialog?.open) openAccountPopup('login');
        } catch (error) { console.warn('Accountstart:', error.message); /* Local use remains available when account service is offline. */ }
    }
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', startAccountChoice, { once: true });
    else startAccountChoice();
    function renderAccountSettings(panel) {
        const status = panel.querySelector('#account-session-status');
        const login = panel.querySelector('#account-settings-login');
        const logout = panel.querySelector('#account-settings-logout');
        if (!status || !login || !logout) return;
        status.textContent = accountConfigured === false
            ? 'De accountservice is niet ingesteld.'
            : recovery ? 'Wachtwoordherstel actief. Stel een nieuw wachtwoord in.'
            : user ? `Ingelogd als ${user.email}`
            : accountConfigured === null ? 'Loginstatus controleren…' : 'Niet ingelogd';
        login.hidden = Boolean(user) && !recovery;
        login.textContent = recovery ? 'Nieuw wachtwoord instellen' : 'Inloggen';
        login.disabled = busy || accountConfigured !== true;
        logout.hidden = !user;
        logout.disabled = busy;
        const feedback = panel.querySelector('#account-settings-feedback');
        if (feedback) feedback.textContent = accountFeedback;
    }
    async function refreshAccountSettings(panel) {
        const marker = panel.querySelector('#account-settings-login');
        const version = accountVersion;
        try {
            await refreshAccountSession();
            if (version !== accountVersion || !marker?.isConnected) return;
            accountFeedback = '';
            if (CLOUD_SYNC_ENABLED) auto.setAccount(recovery ? null : user?.id);
        } catch (error) {
            if (version !== accountVersion || !marker?.isConnected) return;
            accountFeedback = `Loginstatus kon niet worden gecontroleerd: ${error.message}`;
            // Geen verbinding is niet hetzelfde als een verlopen sessie.
        }
        renderAccountSettings(panel);
    }
    async function logoutAccount(panel) {
        if (busy || !user) return;
        busy = true;
        accountFeedback = '';
        renderAccountSettings(panel);
        const version = ++accountVersion;
        try {
            // De server wist de sessiecookies; lokale tuingegevens blijven bewaard.
            if (CLOUD_SYNC_ENABLED) {
                auto.pause('account'); auto.setAccount(null);
                await auto.idle().catch(() => {});
            }
            await accountSessionRequest?.catch(() => {});
            await request('auth', { action: 'logout' });
            if (version !== accountVersion) return;
            accountVersion++;
            applyAccountSession({ user: null }); cloud = null; conflictAccount = null;
            authMode = 'login'; accountConfigured = true;
            accountFeedback = 'Uitgelogd. Je lokale tuin is behouden.';
            if (isLoginRequired()) openAccountPopup('login');
        } catch (error) {
            accountFeedback = `Uitloggen is niet gelukt: ${error.message}`;
        } finally {
            busy = false;
            renderAccountSettings(panel);
        }
    }
    let cachedAbout = null;
    function applyAboutToPanel(panel, about) {
        if (!about || !panel?.isConnected) return;
        const body = panel.querySelector('#settings-about-body');
        const version = panel.querySelector('#settings-about-version');
        if (body && typeof about.text === 'string' && about.text.trim()) {
            const paragraphs = about.text.trim().split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
            body.replaceChildren(...paragraphs.map(line => {
                const p = document.createElement('p');
                p.textContent = line;
                return p;
            }));
        }
        if (version && typeof about.version === 'string' && about.version.trim()) {
            version.textContent = about.version.trim();
        }
    }
    function currentAboutFromPanel(panel) {
        const body = panel.querySelector('#settings-about-body');
        const version = panel.querySelector('#settings-about-version');
        const paragraphs = body ? [...body.querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean) : [];
        return { text: paragraphs.join('\n\n'), version: version?.textContent.trim() || '' };
    }
    function mountAboutSection(panel) {
        const section = panel.querySelector('#settings-section-about');
        if (!section) return;
        if (cachedAbout) applyAboutToPanel(panel, cachedAbout);
        void request('site-content').then(data => {
            if (data?.about) {
                cachedAbout = data.about;
                applyAboutToPanel(panel, cachedAbout);
            }
        }).catch(() => {});

        const adminHost = panel.querySelector('#settings-about-admin');
        if (!adminHost || !isAdmin()) return;
        adminHost.hidden = false;
        adminHost.replaceChildren();

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.id = 'about-edit-toggle';
        editBtn.className = 'settings-secondary-button';
        editBtn.textContent = 'Tekst bewerken';

        const form = document.createElement('form');
        form.id = 'about-edit-form';
        form.className = 'service-form';
        form.hidden = true;

        const textLabel = document.createElement('label');
        textLabel.className = 'settings-field';
        const textSpan = document.createElement('span');
        textSpan.textContent = 'Tekst (gebruik een lege regel tussen alinea’s)';
        const textarea = document.createElement('textarea');
        textarea.id = 'about-edit-text';
        textarea.rows = 6;
        textarea.maxLength = 4000;
        textarea.required = true;
        textLabel.append(textSpan, textarea);

        const verLabel = document.createElement('label');
        verLabel.className = 'settings-field';
        const verSpan = document.createElement('span');
        verSpan.textContent = 'Versielabel';
        const verInput = document.createElement('input');
        verInput.id = 'about-edit-version';
        verInput.type = 'text';
        verInput.maxLength = 40;
        verInput.required = true;
        verLabel.append(verSpan, verInput);

        const status = document.createElement('p');
        status.id = 'about-edit-status';
        status.className = 'service-status';
        status.setAttribute('role', 'status');

        const actions = document.createElement('div');
        actions.className = 'service-actions';
        const saveBtn = document.createElement('button');
        saveBtn.type = 'submit';
        saveBtn.className = 'settings-primary-button';
        saveBtn.textContent = 'Opslaan';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'settings-secondary-button';
        cancelBtn.textContent = 'Annuleren';
        actions.append(saveBtn, cancelBtn);

        form.append(textLabel, verLabel, status, actions);
        adminHost.append(editBtn, form);

        editBtn.onclick = () => {
            const current = cachedAbout || currentAboutFromPanel(panel);
            textarea.value = current.text;
            verInput.value = current.version;
            status.textContent = '';
            form.hidden = false;
            editBtn.hidden = true;
            textarea.focus();
        };
        cancelBtn.onclick = () => {
            form.hidden = true;
            editBtn.hidden = false;
            status.textContent = '';
        };
        form.onsubmit = async event => {
            event.preventDefault();
            saveBtn.disabled = cancelBtn.disabled = true;
            status.textContent = 'Opslaan…';
            try {
                const res = await request('site-content', { text: textarea.value.trim(), version: verInput.value.trim() });
                if (res?.about) {
                    cachedAbout = res.about;
                    applyAboutToPanel(panel, cachedAbout);
                }
                form.hidden = true;
                editBtn.hidden = false;
                status.textContent = '';
                const done = document.createElement('span');
                done.className = 'service-note';
                done.textContent = 'Opgeslagen voor alle gebruikers.';
                adminHost.querySelector('.about-saved-note')?.remove();
                done.classList.add('about-saved-note');
                adminHost.append(done);
            } catch (error) {
                status.textContent = error.message || 'Opslaan is niet gelukt.';
            } finally {
                saveBtn.disabled = cancelBtn.disabled = false;
            }
        };
    }

    function mountPublicGardenExport(panel) {
        if (!isAdmin()) return;
        const btn = panel.querySelector('#public-garden-export-btn');
        const titleInput = panel.querySelector('#public-garden-title-input');
        const status = panel.querySelector('#public-garden-export-status');
        if (!btn || !status) return;
        btn.onclick = async () => {
            btn.disabled = true;
            status.textContent = 'Tuin en foto’s inpakken…';
            try {
                if (!window.KweekLocalData?.captureCloud || !window.KweekGardenExport?.downloadStaticGardenZip) {
                    throw new Error('Exportmodule is nog niet geladen.');
                }
                const payload = await window.KweekLocalData.captureCloud();
                const seeds = Array.isArray(payload?.seeds) ? payload.seeds : [];
                if (!seeds.length) {
                    status.textContent = 'Er zijn nog geen zaden om te exporteren.';
                    return;
                }
                const title = titleInput?.value?.trim() || 'Mijn Kweekkompas Tuin';
                const result = window.KweekGardenExport.downloadStaticGardenZip(seeds, { title });
                const mb = (result.byteLength / (1024 * 1024)).toFixed(2);
                status.textContent = `Klaar: ${result.seedCount} zaden en ${result.photoCount} foto’s ingepakt (${mb} MB) — upload de .zip naar Netlify.`;
            } catch (error) {
                status.textContent = error?.message || 'Exporteren is niet gelukt.';
            } finally {
                btn.disabled = false;
            }
        };
    }

    async function mount(panel) {
        readPreferences();
        mountAboutSection(panel);
        mountPublicGardenExport(panel);
        if (!isAdmin()) {
            const changePassword = panel.querySelector('#account-change-password');
            if (changePassword) changePassword.onsubmit = async event => {
                event.preventDefault();
                const current = panel.querySelector('#account-current-password'), next = panel.querySelector('#account-new-password');
                const currentPassword = current.value, password = next.value; current.value = ''; next.value = '';
                const button = changePassword.querySelector('button'); button.disabled = true;
                try { await request('auth', { action: 'change-password', currentPassword, password }); say('account-password-status', 'Je wachtwoord is gewijzigd.', panel); }
                catch (error) { say('account-password-status', error.message, panel); }
                finally { button.disabled = false; }
            };
            if (isRegularUser()) {
                void request('ai-budget', { action: 'status' }).then(data => {
                    if (panel.isConnected) say('ai-budget-remaining', `AI-budget deze maand: ${data.remaining} van ${data.limit} aanvragen over.`, panel);
                }).catch(() => { if (panel.isConnected) say('ai-budget-remaining', 'AI-budget is tijdelijk niet beschikbaar.', panel); });
            } else {
                say('ai-budget-remaining', 'Log in om AI-advies te gebruiken.', panel);
            }
            const consent = panel.querySelector('#ai-profile-consent');
            if (consent) {
                consent.checked = gardenStorage.getItem(PROFILE_AI_CONSENT_KEY) === 'true';
                consent.onchange = () => {
                    try { gardenStorage.setItem(PROFILE_AI_CONSENT_KEY, String(consent.checked)); say('ai-save-status', 'Automatisch opgeslagen.', panel); }
                    catch { consent.checked = false; say('ai-save-status', 'Deze keuze kon niet worden opgeslagen.', panel); }
                };
            }
            const login = panel.querySelector('#account-settings-login');
            const logout = panel.querySelector('#account-settings-logout');
            if (login && logout) {
                login.onclick = () => openAccountPopup(recovery ? 'password' : 'login', { section: 'account' });
                logout.onclick = () => void logoutAccount(panel);
                renderAccountSettings(panel);
                void refreshAccountSettings(panel);
            }
            if (CLOUD_SYNC_ENABLED) {
                panel.querySelector('#cloud-auto-sync').onchange = event => { if (event.target.checked) auto.enable(); else auto.disable(); };
                panel.querySelectorAll('[data-auto-choice]').forEach(button => button.onclick = () => auto.choose(button.dataset.autoChoice));
                panel.querySelector('#cloud-open-account').onclick = () => openAccountPopup(recovery ? 'password' : 'login', { section: 'cloud' });
                panel.querySelectorAll('[data-cloud-action]').forEach(button => { button.onclick = () => action(button.dataset.cloudAction, panel); });
                auto.status();
                try {
                    await refreshAccountSession();
                    auto.setAccount(recovery ? null : user?.id);
                    displayAccount(panel, accountConfigured);
                    if (user && !recovery) await readCloud(panel);
                } catch (error) { say('cloud-status', error.message, panel); }
            }
            return;
        }
        const providerInput = panel.querySelector('#ai-provider');
        if (!providerInput) return;
        const centralKey = panel.querySelector('#central-ai-key');
        if (centralKey) {
            const limitInput = panel.querySelector('#ai-budget-default');
            const budgetStatus = panel.querySelector('#ai-budget-admin-status');
            const confirmDeleteUser = (account, onDeleted) => {
                const dialog = document.createElement('dialog');
                dialog.className = 'user-delete-dialog';
                dialog.setAttribute('aria-labelledby', 'user-delete-title');
                const titleEl = document.createElement('h3');
                titleEl.id = 'user-delete-title';
                titleEl.textContent = 'Account definitief verwijderen?';
                const emailEl = document.createElement('p');
                emailEl.className = 'user-delete-email';
                emailEl.textContent = account.email || 'Onbekend e-mailadres';
                const infoEl = document.createElement('p');
                infoEl.className = 'service-note';
                infoEl.textContent = 'Hiermee verdwijnen definitief de login, de opgeslagen cloudtuin, AI-gebruiksgegevens en geüploade cloudfoto’s van dit account.';
                const errorEl = document.createElement('p');
                errorEl.className = 'service-status';
                errorEl.setAttribute('role', 'status');
                const actions = document.createElement('div');
                actions.className = 'user-delete-actions';
                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.className = 'settings-secondary-button';
                cancelBtn.textContent = 'Annuleren';
                const confirmBtn = document.createElement('button');
                confirmBtn.type = 'button';
                confirmBtn.className = 'settings-danger-button user-delete-confirm';
                confirmBtn.textContent = 'Definitief verwijderen';
                cancelBtn.onclick = () => dialog.close();
                confirmBtn.onclick = async () => {
                    cancelBtn.disabled = confirmBtn.disabled = true;
                    errorEl.textContent = 'Account verwijderen…';
                    try {
                        await request('user-management', { action: 'delete', userId: account.id });
                        dialog.close();
                        await onDeleted();
                    } catch (error) {
                        errorEl.textContent = error.message || 'Account verwijderen is niet gelukt.';
                        cancelBtn.disabled = confirmBtn.disabled = false;
                    }
                };
                actions.append(cancelBtn, confirmBtn);
                dialog.append(titleEl, emailEl, infoEl, errorEl, actions);
                dialog.addEventListener('close', () => dialog.remove(), { once: true });
                dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
                document.body.appendChild(dialog);
                dialog.showModal();
                cancelBtn.focus();
            };
            const renderBudget = async () => {
                try {
                    const data = await request('ai-budget', { action: 'list' });
                    if (!panel.isConnected) return;
                    const fmt = value => Number(value || 0).toLocaleString('nl-NL');
                    limitInput.value = data.defaultLimit;
                    panel.querySelector('#ai-budget-total').textContent = `Deze maand: ${fmt(data.totalRequests)} aanvragen · ${fmt(data.totalInputTokens)} invoertokens · ${fmt(data.totalOutputTokens)} uitvoertokens.`;
                    const listSummary = panel.querySelector('#user-list-summary');
                    if (listSummary) listSummary.textContent = `Gebruikers (${data.users.length})`;
                    const list = panel.querySelector('#ai-budget-users'); list.replaceChildren();
                    for (const account of data.users) {
                        const row = document.createElement('div'); row.className = 'user-management-card';
                        const head = document.createElement('div'); head.className = 'user-management-head';
                        const title = document.createElement('strong'); title.textContent = `${account.name || 'Gebruiker'} (${account.email || 'geen e-mailadres'})`;
                        const badge = document.createElement('span'); badge.className = `user-status-badge ${account.active === false ? 'is-inactive' : 'is-active'}`; badge.textContent = account.active === false ? 'Inactief' : 'Actief';
                        head.append(title, badge);
                        const meta = document.createElement('p'); meta.className = 'user-management-meta service-note';
                        meta.textContent = `${fmt(account.used)} gebruikt, ${fmt(account.remaining)} over · ${fmt(account.inputTokens)} invoertokens · ${fmt(account.outputTokens)} uitvoertokens`;
                        const limitRow = document.createElement('div'); limitRow.className = 'user-management-row user-management-limit-row';
                        const input = document.createElement('input'); input.type = 'number'; input.className = 'user-limit-input'; input.min = '0'; input.max = '1000000'; input.step = '1'; input.value = account.limit; input.setAttribute('aria-label', `Maandlimiet ${account.email || 'gebruiker'}`);
                        const save = document.createElement('button'); save.type = 'button'; save.className = 'settings-secondary-button'; save.textContent = 'Limiet opslaan';
                        save.onclick = async () => { try { if (input.value.trim() === '') throw new Error('Vul een limiet in.'); await request('ai-budget', { action: 'set-limit', userId: account.id, limit: Number(input.value) }); await renderBudget(); budgetStatus.textContent = 'Maandlimiet opgeslagen.'; } catch (error) { budgetStatus.textContent = error.message; } };
                        limitRow.append(input, save);

                        const more = document.createElement('details'); more.className = 'user-management-more';
                        const summary = document.createElement('summary'); summary.textContent = 'Account beheren';
                        const moreBody = document.createElement('div'); moreBody.className = 'user-management-more-body';

                        const passwordRow = document.createElement('div'); passwordRow.className = 'user-management-row';
                        const password = document.createElement('input'); password.type = 'password'; password.minLength = 8; password.maxLength = 1024; password.autocomplete = 'new-password'; password.placeholder = 'Nieuw tijdelijk wachtwoord'; password.setAttribute('aria-label', `Nieuw wachtwoord ${account.email || 'gebruiker'}`);
                        const resetPassword = document.createElement('button'); resetPassword.type = 'button'; resetPassword.className = 'settings-secondary-button'; resetPassword.textContent = 'Wachtwoord instellen';
                        resetPassword.onclick = async () => { const value = password.value; password.value = ''; if (value.length < 8) { budgetStatus.textContent = 'Gebruik een wachtwoord van minimaal 8 tekens.'; return; } try { resetPassword.disabled = true; await request('user-management', { action: 'reset-password', userId: account.id, password: value }); budgetStatus.textContent = 'Wachtwoord ingesteld.'; } catch (error) { budgetStatus.textContent = error.message; } finally { resetPassword.disabled = false; } };
                        passwordRow.append(password, resetPassword);

                        const actionsRow = document.createElement('div'); actionsRow.className = 'user-management-row user-management-actions-row';
                        const active = document.createElement('button'); active.type = 'button'; active.className = 'settings-secondary-button'; active.textContent = account.active === false ? 'Activeren' : 'Deactiveren';
                        active.onclick = async () => { const activate = account.active === false; try { active.disabled = true; await request('user-management', { action: 'set-active', userId: account.id, active: activate }); await renderBudget(); budgetStatus.textContent = activate ? 'Gebruiker geactiveerd.' : 'Gebruiker geblokkeerd.'; } catch (error) { budgetStatus.textContent = error.message; active.disabled = false; } };
                        actionsRow.append(active);
                        if (account.role !== 'admin' && account.id !== user?.id) {
                            const deleteUser = document.createElement('button');
                            deleteUser.type = 'button';
                            deleteUser.className = 'settings-danger-button user-delete-button';
                            deleteUser.textContent = 'Account verwijderen';
                            deleteUser.onclick = () => confirmDeleteUser(account, async () => {
                                await renderBudget();
                                budgetStatus.textContent = 'Account definitief verwijderd.';
                            });
                            actionsRow.append(deleteUser);
                        }
                        moreBody.append(passwordRow, actionsRow);
                        more.append(summary, moreBody);
                        row.append(head, meta, limitRow, more); list.append(row);
                    }
                    budgetStatus.textContent = '';
                } catch (error) { if (panel.isConnected) budgetStatus.textContent = error.message; }
            };
            panel.querySelector('#ai-budget-save-default').onclick = async () => {
                try { if (limitInput.value.trim() === '') throw new Error('Vul een limiet in.'); await request('ai-budget', { action: 'set-default', limit: Number(limitInput.value) }); await renderBudget(); budgetStatus.textContent = 'Standaard maandlimiet opgeslagen.'; }
                catch (error) { budgetStatus.textContent = error.message; }
            };
            const createForm = panel.querySelector('#user-create-form');
            const createPassword = panel.querySelector('#user-create-password');
            const createSubmit = panel.querySelector('#user-create-submit');
            if (createPassword && createSubmit) {
                createPassword.addEventListener('input', () => {
                    createSubmit.textContent = createPassword.value ? 'Gebruiker aanmaken' : 'Uitnodiging sturen';
                });
            }
            createForm.onsubmit = async event => {
                event.preventDefault();
                const value = createPassword.value; createPassword.value = '';
                if (createSubmit) createSubmit.textContent = 'Uitnodiging sturen';
                if (value && value.length < 8) {
                    say('user-management-status', 'Gebruik een wachtwoord van minimaal 8 tekens of laat het veld leeg voor een uitnodigingsmail.', panel);
                    return;
                }
                const button = event.currentTarget.querySelector('button'); button.disabled = true;
                try {
                    const name = panel.querySelector('#user-create-name').value.trim();
                    const email = panel.querySelector('#user-create-email').value.trim();
                    if (value) {
                        await request('user-management', { action: 'create', name, email, password: value });
                        say('user-management-status', 'Gebruiker aangemaakt.', panel);
                    } else {
                        await request('user-management', { action: 'invite', name, email });
                        say('user-management-status', 'Uitnodigingsmail verstuurd.', panel);
                    }
                    panel.querySelector('#user-create-name').value = ''; panel.querySelector('#user-create-email').value = '';
                    await renderBudget();
                } catch (error) { say('user-management-status', error.message, panel); }
                finally { button.disabled = false; }
            };
            void renderBudget();
            const save = panel.querySelector('#central-ai-save');
            const test = panel.querySelector('#central-ai-test');
            const update = async (action, apiKey) => {
                save.disabled = test.disabled = true;
                if (action !== 'status') say('central-ai-status', 'Verbinding controleren…', panel);
                try {
                    const result = await request('central-ai-config', { action, ...(apiKey ? { apiKey } : {}) });
                    if (!panel.isConnected) return;
                    say('central-ai-status', action === 'status' ? (result.configured ? 'Sleutel opgeslagen; verbinding nog niet getest.' : 'Nog geen sleutel opgeslagen.') : 'Verbinding met Gemini geslaagd.', panel);
                } catch (error) { if (panel.isConnected) say('central-ai-status', error.message, panel); }
                finally { save.disabled = test.disabled = false; }
            };
            save.onclick = () => {
                const value = centralKey.value.trim(); centralKey.value = '';
                if (!value) { say('central-ai-status', 'Vul eerst een sleutel in.', panel); return; }
                void update('save-test', value);
            };
            test.onclick = () => { centralKey.value = ''; void update('test'); };
            void update('status');
        }
        const profileConsent = panel.querySelector('#ai-profile-consent');
        profileConsent.checked = localStorage.getItem(PROFILE_AI_CONSENT_KEY) === 'true';
        profileConsent.onchange = () => {
            try { localStorage.setItem(PROFILE_AI_CONSENT_KEY, String(profileConsent.checked)); say('ai-save-status', 'Automatisch opgeslagen.', panel); }
            catch { profileConsent.checked = false; say('ai-save-status', 'Deze keuze kon niet worden opgeslagen.', panel); }
        };
        panel.querySelector('#ai-model').onchange = () => syncOllamaCommand(panel);
        panel.querySelector('#chatgpt-login').onclick = () => chatGPTAction(panel, 'login');
        panel.querySelector('#chatgpt-other-account').onclick = () => chatGPTAction(panel, 'login', true);
        panel.querySelector('#chatgpt-logout').onclick = () => chatGPTAction(panel, 'logout');
        panel.querySelector('#chatgpt-cancel').onclick = () => chatGPTAction(panel, 'cancel');
        panel.querySelector('#chatgpt-reload').onclick = () => loadChatGPT(panel);
        panel.querySelector('#chatgpt-acknowledge').onclick = () => chatGPTAction(panel, 'acknowledge');
        panel.querySelector('#ai-chatgpt-model').onchange = () => { panel.querySelector('#ai-settings-form button[type="submit"]').disabled = !panel.querySelector('#ai-chatgpt-model').value; };
        panel.querySelector('#custom-api-save').onclick = () => customAPIAction(panel, 'save');
        panel.querySelector('#custom-api-delete').onclick = () => customAPIAction(panel, 'delete-key');
        panel.querySelector('#custom-api-test').onclick = () => customAPIAction(panel, 'test');
        providerInput.value = prefs.provider;
        panel.querySelector('#ai-model').value = prefs.model || '';
        if (config || isLoopback || providerInput.value !== 'gemini') updateModel(panel, true);
        else renderGeminiModel(panel);
        if (providerInput.value === 'ollama') void refreshOllamaModels(panel);
        providerInput.onchange = () => {
            providerInput.dataset.edited = 'true';
            updateModel(panel, true);
            if (providerInput.value === 'ollama') void refreshOllamaModels(panel);
        };
        panel.querySelector('#ai-settings-form').onsubmit = event => {
            event.preventDefault();
            const provider = providerInput.value;
            if (provider === 'openai-compatible') { customAPIAction(panel, 'save'); return; }
            if (!providers.includes(provider)) return;
            const model = provider === 'gemini-free' ? GEMINI_MODEL
                : panel.querySelector(provider === 'gemini' ? '#ai-gemini-model' : provider === 'chatgpt' ? '#ai-chatgpt-model' : '#ai-model').value.trim();
            if (provider === 'gemini' && !panel.querySelector('#ai-gemini-model').selectedOptions.length) return;
            if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/.test(model)) return say('ai-save-status', 'Vul een geldige modelnaam in.', panel);
            const saveVersion = ++providerSaveVersion;
            if (provider === 'gemini' && (isLoopback || isHostedAdmin())) { void saveGeminiPersonal(panel, providerInput, model, saveVersion); return; }
            if (provider === 'openai' && (isLoopback || isHostedAdmin())) { void saveOpenAIPersonal(panel, providerInput, model, saveVersion); return; }
            try {
                const next = { provider, model };
                if (provider === 'gemini' && !isLoopback && legacyGeminiKey()) {
                    sessionStorage.setItem(USE_LEGACY_GEMINI_KEY, String(panel.querySelector('#gemini-use-legacy-key').checked));
                }
                storeProviderChoice(next);
                prefs = next;
                updateDashboardProvider();
                say('ai-save-status', 'Opgeslagen voor de tuinassistent en de zadenhulp.', panel);
                if (provider === 'gemini-free') void checkGeminiFree(panel);
            } catch { say('ai-save-status', 'Opslaan is niet mogelijk in deze browser.', panel); }
        };
        const accountLogin = panel.querySelector('#account-settings-login');
        const accountLogout = panel.querySelector('#account-settings-logout');
        if (accountLogin && accountLogout) {
            accountLogin.onclick = () => openAccountPopup(recovery ? 'password' : 'login', { section: 'account' });
            accountLogout.onclick = () => void logoutAccount(panel);
            renderAccountSettings(panel);
            void refreshAccountSettings(panel);
        }
        let accountPromise = Promise.resolve();
        if (CLOUD_SYNC_ENABLED) {
            panel.querySelector('#cloud-auto-sync').onchange = event => { if (event.target.checked) auto.enable(); else auto.disable(); };
            panel.querySelectorAll('[data-auto-choice]').forEach(button => button.onclick = () => auto.choose(button.dataset.autoChoice));
            auto.status();
            panel.querySelector('#cloud-open-account').onclick = () => openAccountPopup(recovery ? 'password' : 'login', { section: 'cloud' });
            panel.querySelectorAll('[data-cloud-action]').forEach(button => { button.onclick = () => action(button.dataset.cloudAction, panel); });
            // Reuse the known account layout while refreshing it. Otherwise a theme
            // rerender briefly shows the local/login layout and shifts the drawer.
            if (user) displayAccount(panel, true);
            // Account status must remain usable even when another settings request stalls.
            accountPromise = (async () => {
                try {
                    const version = accountVersion;
                    await refreshAccountSession();
                    if (version !== accountVersion) return;
                    if (!providerInput.isConnected) return;
                    auto.setAccount(recovery ? null : user?.id); if (recovery) authMode = 'password'; cloud = null; displayAccount(panel, accountConfigured);
                    if (user && !recovery) { try { await readCloud(panel); } catch (error) { say('cloud-status', `Je bent ingelogd. ${error.message}`, panel); } }
                } catch (error) { say('cloud-status', error.message, panel); }
            })();
        }
        try {
            await loadConfig();
            updateDashboardProvider();
            if (!providerInput.isConnected) return;
            if (providerInput.value === 'gemini-free') { void checkGeminiFree(panel); return; }
            if (providerInput.dataset.edited || (isLoopback && providerInput.value === 'gemini')) return;
            // Backend defaults never override the device's explicit choice.
            readPreferences();
            providerInput.value = prefs.provider;
            updateModel(panel, true);
        } catch (error) { if (providerInput.isConnected && !(isLoopback && providerInput.value === 'gemini')) updateModel(panel, true); }
        await accountPromise;
    }
    const removeSafetyBackup = () => new Promise((resolve, reject) => {
        const req = indexedDB.deleteDatabase(window.KweekScope?.database('KweekKompasSafety') || 'KweekKompasSafety');
        req.onsuccess = resolve;
        req.onerror = req.onblocked = () => reject(new Error('Sluit andere KweekKompas-tabbladen om de veiligheidskopie te wissen.'));
    });
    window.addEventListener('storage', event => {
        if (event.key === PREFS_KEY || event.key === null) {
            providerSaveVersion++;
            updateDashboardProvider();
            const panel = document.querySelector('#settings-section-ai');
            const input = panel?.querySelector('#ai-provider');
            if (input) {
                input.value = prefs.provider;
                panel.querySelector('#ai-model').value = prefs.model || config?.providers?.[input.value]?.model || '';
                updateModel(panel, true);
            }
        }
    });
    document.addEventListener('click', async event => {
        if (event.target.closest('[data-ollama-help]')) openLocalHelp();
        const copy = event.target.closest('[data-ollama-copy]');
        if (!copy) return;
        const widget = copy.closest('.ollama-command'), input = widget.querySelector('input'), status = widget.querySelector('.ollama-copy-status');
        try { await navigator.clipboard.writeText(input.value); status.textContent = 'Commando gekopieerd.'; }
        catch { input.focus(); input.select(); status.textContent = 'Commando geselecteerd. Kopieer met Ctrl+C of via het selectiemenu.'; }
    });
    async function requestAI(route, body) {
        if (!savedPreferences() && !accountSessionKnown) {
            await refreshAccountSession().catch(() => {});
        }
        const choice = isRegularUser() ? { provider: 'central', model: 'gemini-3.5-flash-lite' } : readPreferences();
        const useProfile = (isRegularUser() ? gardenStorage : localStorage).getItem(PROFILE_AI_CONSENT_KEY) === 'true' &&
            (route === 'seed-info' || route === 'tuinassistent' || route === 'gemini-ai' && ['fill_seed_info', 'garden_assistant'].includes(body?.mode));
        const profile = useProfile ? window.userProfile : null;
        const shortText = value => typeof value === 'string' ? value.trim().slice(0, 120) : '';
        const gardenContext = profile ? {
            climate: shortText(profile.climate),
            light: shortText(profile.light),
            gardenType: shortText(profile.gardenType),
            gardenPlaces: Array.isArray(profile.gardenPlaces) ? profile.gardenPlaces.filter(value => typeof value === 'string').slice(0, 5).map(shortText) : [],
            experience: shortText(profile.experience)
        } : null;
        const aiBody = { ...body, ...(gardenContext ? { gardenContext } : {}), ...(isRegularUser() ? { requestId: crypto.randomUUID() } : {}) };
        try {
            if (choice.provider === 'ollama' && window.KweekBrowserOllama?.direct) {
                try { return await window.KweekBrowserOllama.generate(route, aiBody, choice.model || 'gemma4:latest'); }
                finally { updateDashboardProvider(); }
            }
            const legacyKey = choice.provider === 'gemini' && !isLoopback && useHostedLegacyGeminiKey() ? legacyGeminiKey() : '';
            const ai = legacyKey ? { ...choice, legacyKey } : choice;
            return await request(route, { ...aiBody, ai });
        }
        catch (error) {
            if (choice.provider === 'ollama') {
                if (!error.status && !error.code) error.code = 'OLLAMA_BACKEND_UNREACHABLE';
                const messages = { OLLAMA_UNREACHABLE: 'Lokale AI is niet bereikbaar. Start Ollama en controleer de verbinding.', OLLAMA_MODEL_MISSING: 'Het gekozen Ollama-model is niet gedownload.', OLLAMA_UNCONFIGURED: 'Ollama is niet ingesteld op deze backend. Gebruik de lokale app voor Ollama op je computer.', OLLAMA_BACKEND_UNREACHABLE: 'De KweekKompas-backend is niet bereikbaar. Start de lokale app.' };
                if (messages[error.code]) error.message = messages[error.code];
            }
            throw error;
        }
    }
    window.KweekServices = { settingsHTML, localHelpHTML, openLocalHelp, appendOllamaHelp, mount, removeSafetyBackup, updateDashboardProvider, requestAI };
    window.addEventListener('focus', () => { if (!busy && !savedPreferences()) void refreshAccountSession().catch(() => {}); });
})();
