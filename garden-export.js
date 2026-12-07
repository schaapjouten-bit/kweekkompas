/* Admin-only static garden exporter (zero dependencies). */
(function (root) {
    'use strict';

    const SECRET_KEY = /^(api[_-]?key|.*[_-]api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|session|authSession|credentials|service[_-]?role[_-]?key)$/i;
    const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif|avif);base64,([a-z0-9+/]+={0,2})$/i;
    const HTTP_URL_RE = /^https?:\/\//i;

    const SEED_FIELDS = [
        'id',
        'naam',
        'scientificName',
        'wetenschappelijkeNaam',
        'scientific_name',
        'latinName',
        'type',
        'status',
        'standplaats',
        'water',
        'zaaitijd',
        'sowingMonths',
        'sowing_months',
        'months',
        'oogsttijd',
        'harvestMonths',
        'buitenteeltNL',
        'buitenteeltVoorwaarden',
        'kasGeschikt',
        'plantafstand',
        'tuinlevenWaarde',
        'code',
        'purchaseYear',
        'shopLink',
        'ervaringScore',
        'tags',
        'voeding',
        'beschrijving',
        'ervaringen',
        'isFavorite',
        'fase_gezaaid',
        'fase_groeit',
        'fase_geoogst',
        'detailHeaderImageCrop',
        'featuredImageUrl',
        'image',
        'imageUrl',
        'images',
        'group',
        'seedGroup'
    ];

    const crcTable = (() => {
        const table = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let k = 0; k < 8; k++) {
                c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            }
            table[i] = c >>> 0;
        }
        return table;
    })();

    function crc32(bytes) {
        let crc = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) {
            crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
        }
        return (crc ^ 0xffffffff) >>> 0;
    }

    const encoder = new TextEncoder();
    const toBytes = data => (data instanceof Uint8Array ? data : encoder.encode(String(data ?? '')));

    function dosDateTime(date = new Date()) {
        const year = Math.max(1980, date.getFullYear());
        const dosTime = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
        const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
        return { dosTime, dosDate };
    }

    function buildZip(entries) {
        const now = dosDateTime();
        const localParts = [];
        const centralParts = [];
        let offset = 0;

        for (const entry of entries) {
            const nameBytes = encoder.encode(String(entry.name || '').replace(/^\/+/, ''));
            const contentBytes = toBytes(entry.data);
            const crc = crc32(contentBytes);
            const size = contentBytes.length;

            const localHeader = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(localHeader.buffer);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true);
            lv.setUint16(8, 0, true);
            lv.setUint16(10, now.dosTime, true);
            lv.setUint16(12, now.dosDate, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, size, true);
            lv.setUint32(22, size, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            localHeader.set(nameBytes, 30);

            localParts.push(localHeader, contentBytes);

            const centralHeader = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(centralHeader.buffer);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, now.dosTime, true);
            cv.setUint16(14, now.dosDate, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, size, true);
            cv.setUint32(24, size, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);
            centralHeader.set(nameBytes, 46);

            centralParts.push(centralHeader);
            offset += localHeader.length + contentBytes.length;
        }

        const centralOffset = offset;
        let centralSize = 0;
        for (const part of centralParts) centralSize += part.length;

        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, centralOffset, true);
        ev.setUint16(20, 0, true);

        const totalLength = centralOffset + centralSize + eocd.length;
        const output = new Uint8Array(totalLength);
        let cursor = 0;
        for (const part of localParts) {
            output.set(part, cursor);
            cursor += part.length;
        }
        for (const part of centralParts) {
            output.set(part, cursor);
            cursor += part.length;
        }
        output.set(eocd, cursor);
        return output;
    }

    function decodeBase64(base64) {
        if (typeof Buffer === 'function') {
            return new Uint8Array(Buffer.from(base64, 'base64'));
        }
        const binary = root.atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function stripSecrets(value) {
        if (Array.isArray(value)) return value.map(stripSecrets);
        if (value && typeof value === 'object') {
            const out = {};
            for (const [key, item] of Object.entries(value)) {
                if (!SECRET_KEY.test(key)) out[key] = stripSecrets(item);
            }
            return out;
        }
        return value;
    }

    function sanitizeExternalUrl(value) {
        if (typeof value !== 'string') return '';
        const trimmed = value.trim();
        if (!trimmed || !HTTP_URL_RE.test(trimmed)) return '';
        try {
            const parsed = new URL(trimmed);
            return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
        } catch {
            return '';
        }
    }

    function makeUniqueSlug(name, index, used) {
        const base = String(name || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || `plant-${index + 1}`;
        let candidate = base;
        let counter = 2;
        while (used.has(candidate)) {
            candidate = `${base}-${counter++}`;
        }
        used.add(candidate);
        return candidate;
    }

    function prepareExportData(seeds, options = {}) {
        const list = Array.isArray(seeds) ? seeds : [];
        const title = String(options.title || 'Mijn Kweekkompas Tuin').trim() || 'Mijn Kweekkompas Tuin';
        const exportedAt = options.exportedAt || new Date().toISOString();

        const photoMap = new Map();
        const photoFiles = [];
        const usedSlugs = new Set();

        const resolveImageSlot = value => {
            if (typeof value !== 'string' || !value.trim()) return '';
            const trimmed = value.trim();
            const match = DATA_IMAGE_RE.exec(trimmed);
            if (match) {
                const existing = photoMap.get(trimmed);
                if (existing) return existing;
                const rawExt = match[1].toLowerCase();
                const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
                const bytes = decodeBase64(match[2]);
                const filename = `photos/photo-${photoFiles.length + 1}.${ext}`;
                photoMap.set(trimmed, filename);
                photoFiles.push({ name: filename, data: bytes });
                return filename;
            }
            return sanitizeExternalUrl(trimmed);
        };

        const cleanedSeeds = list.map((rawSeed, index) => {
            const source = stripSecrets(rawSeed && typeof rawSeed === 'object' ? rawSeed : {});
            const item = {};
            for (const key of SEED_FIELDS) {
                if (Object.hasOwn(source, key)) item[key] = source[key];
            }
            item.slug = makeUniqueSlug(item.naam, index, usedSlugs);

            if (typeof item.shopLink === 'string') {
                const safeShop = sanitizeExternalUrl(item.shopLink);
                if (safeShop) item.shopLink = safeShop;
                else delete item.shopLink;
            }

            for (const key of ['featuredImageUrl', 'image', 'imageUrl']) {
                if (typeof item[key] === 'string') {
                    const resolved = resolveImageSlot(item[key]);
                    if (resolved) item[key] = resolved;
                    else delete item[key];
                }
            }

            if (Array.isArray(item.images)) {
                item.images = item.images
                    .map(img => {
                        if (!img || typeof img !== 'object') return null;
                        const copy = { ...img };
                        let resolvedUrl = '';
                        for (const key of ['url', 'imageUrl', 'image', 'src']) {
                            if (typeof copy[key] === 'string' && !resolvedUrl) {
                                resolvedUrl = resolveImageSlot(copy[key]);
                            }
                        }
                        if (!resolvedUrl) return null;
                        copy.url = resolvedUrl;
                        delete copy.imageUrl;
                        delete copy.image;
                        delete copy.src;
                        if (typeof copy.creditUrl === 'string') {
                            const safeCredit = sanitizeExternalUrl(copy.creditUrl);
                            if (safeCredit) copy.creditUrl = safeCredit;
                            else delete copy.creditUrl;
                        }
                        return copy;
                    })
                    .filter(Boolean);
            }

            return item;
        });

        return {
            data: {
                title,
                exportedAt,
                seedCount: cleanedSeeds.length,
                seeds: cleanedSeeds
            },
            photoFiles
        };
    }

    function staticRobotsTxt() {
        return 'User-agent: *\nDisallow: /\n';
    }

    function staticIndexHtml(title) {
        const escapedTitle = String(title || 'Mijn Kweekkompas Tuin')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        return `<!DOCTYPE html>
<html lang="nl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapedTitle}</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <div class="garden-shell">
    <header class="garden-header">
      <div class="garden-header-inner">
        <div class="garden-brand">
          <span class="garden-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9"/>
              <path d="m14.8 9.2-1.7 4.9-4.9 1.7 1.7-4.9 4.9-1.7Z"/>
            </svg>
          </span>
          <div>
            <h1 id="garden-title">${escapedTitle}</h1>
            <p id="garden-subtitle" class="garden-subtitle">Zadenoverzicht laden…</p>
          </div>
        </div>
      </div>
    </header>

    <main class="garden-main">
      <section id="view-overview" class="view">
        <div class="toolbar">
          <div class="search-wrap">
            <input id="search-input" type="search" placeholder="Zoek op naam, botanische naam, tag of notitie…" autocomplete="off" aria-label="Zoek in zaden">
          </div>
          <div class="chip-row" role="group" aria-label="Snelfilters">
            <button type="button" class="chip active" data-quick="all" aria-pressed="true">Alles</button>
            <button type="button" class="chip" data-quick="favorites" aria-pressed="false" hidden>Favorieten</button>
            <button type="button" class="chip" data-quick="season" aria-pressed="false">Deze maand zaaien</button>
          </div>
          <div class="filter-row">
            <label class="filter-field">
              <span>Type</span>
              <select id="filter-type"><option value="">Alle types</option></select>
            </label>
            <label class="filter-field">
              <span>Standplaats</span>
              <select id="filter-standplaats"><option value="">Alle standplaatsen</option></select>
            </label>
            <label class="filter-field">
              <span>Status</span>
              <select id="filter-status"><option value="">Alle statussen</option></select>
            </label>
            <button id="btn-reset-filters" type="button" class="btn-secondary" hidden>Filters wissen</button>
          </div>
          <p id="overview-count" class="overview-count" role="status"></p>
        </div>

        <div id="seed-grid" class="seed-grid"></div>
        <p id="empty-state" class="empty-state" hidden>Geen zaden gevonden voor deze filters.</p>
      </section>

      <section id="view-detail" class="view" hidden>
        <div class="detail-nav-bar">
          <button id="btn-back-overview" type="button" class="btn-nav">← Overzicht</button>
          <div class="detail-pager" role="group" aria-label="Planten bladeren">
            <button id="btn-prev-plant" type="button" class="btn-nav" aria-label="Vorige plant">← Vorige</button>
            <span id="detail-counter" class="detail-counter"></span>
            <button id="btn-next-plant" type="button" class="btn-nav" aria-label="Volgende plant">Volgende →</button>
          </div>
        </div>
        <div id="detail-body" class="detail-body"></div>
      </section>
    </main>

    <footer class="garden-footer">
      <p>Statische tuinpagina · alleen-lezen</p>
    </footer>
  </div>

  <div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="Fotogalerij" hidden tabindex="-1">
    <button id="lightbox-close" type="button" class="lightbox-btn lightbox-close" aria-label="Sluit foto">×</button>
    <button id="lightbox-prev" type="button" class="lightbox-btn lightbox-prev" aria-label="Vorige foto">‹</button>
    <div class="lightbox-stage">
      <img id="lightbox-img" class="lightbox-img" src="" alt="Vergrote foto">
      <div id="lightbox-caption" class="lightbox-caption"></div>
    </div>
    <button id="lightbox-next" type="button" class="lightbox-btn lightbox-next" aria-label="Volgende foto">›</button>
  </div>

  <script src="viewer.js"></script>
</body>
</html>
`;
    }

    function staticStylesCss() {
        return `:root {
  --bg: #f6f7f2;
  --surface: #ffffff;
  --surface-soft: #eef2ea;
  --text: #183c2d;
  --text-muted: #556b5d;
  --primary: #2f6f4e;
  --primary-soft: #e3efe7;
  --accent: #c97a2b;
  --border: #d7e0d6;
  --shadow: 0 6px 22px rgba(24, 60, 45, 0.08);
  --radius: 16px;
}

*, *::before, *::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}

.garden-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.garden-header {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.garden-header-inner {
  max-width: 1120px;
  margin: 0 auto;
  padding: 18px 20px;
}

.garden-brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.garden-brand-mark {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: var(--primary-soft);
  color: var(--primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.garden-header h1 {
  margin: 0;
  font-size: 1.35rem;
  line-height: 1.2;
}

.garden-subtitle {
  margin: 2px 0 0;
  font-size: 0.875rem;
  color: var(--text-muted);
}

.garden-main {
  flex: 1;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 20px;
}

.toolbar {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px;
  margin-bottom: 20px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.search-wrap input {
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  font: inherit;
  color: var(--text);
  background: var(--bg);
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  border-radius: 999px;
  padding: 6px 14px;
  font: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
}

.chip.active {
  background: var(--primary);
  border-color: var(--primary);
  color: #ffffff;
}

.filter-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
  align-items: end;
}

.filter-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text-muted);
}

.filter-field select {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  font: inherit;
  color: var(--text);
  background: var(--bg);
}

.btn-secondary, .btn-nav {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  border-radius: 10px;
  padding: 8px 14px;
  font: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-nav:hover:not(:disabled), .btn-secondary:hover:not(:disabled) {
  background: var(--surface-soft);
}

.btn-nav:disabled {
  opacity: 0.45;
  cursor: default;
}

.overview-count {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-muted);
}

.seed-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 16px;
}

.seed-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  box-shadow: var(--shadow);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  text-align: left;
  padding: 0;
  font: inherit;
  color: inherit;
  transition: transform 0.14s ease, box-shadow 0.14s ease;
}

.seed-card:hover {
  transform: translateY(-2px);
}

.seed-card-media {
  aspect-ratio: 4 / 3;
  background: var(--surface-soft);
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.seed-card-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.seed-card-placeholder {
  color: var(--text-muted);
  font-size: 0.875rem;
}

.seed-card-body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}

.seed-card-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 700;
  line-height: 1.25;
}

.seed-card-sci {
  margin: 0;
  font-size: 0.8125rem;
  font-style: italic;
  color: var(--text-muted);
}

.seed-card-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: auto;
  padding-top: 6px;
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
  background: var(--primary-soft);
  color: var(--primary);
}

.badge.status {
  background: var(--surface-soft);
  color: var(--text);
}

.badge.difficult {
  background: #fbead8;
  color: #8b4513;
}

.seed-card-meta {
  font-size: 0.8125rem;
  color: var(--text-muted);
}

.empty-state {
  text-align: center;
  color: var(--text-muted);
  padding: 40px 16px;
}

.detail-nav-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: rgba(246, 247, 242, 0.94);
  backdrop-filter: blur(8px);
  padding: 10px 0 14px;
  margin-bottom: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.detail-pager {
  display: flex;
  align-items: center;
  gap: 8px;
}

.detail-counter {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--text-muted);
  min-width: 52px;
  text-align: center;
}

.detail-body {
  display: grid;
  grid-template-columns: minmax(280px, 380px) minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}

@media (max-width: 820px) {
  .detail-body {
    grid-template-columns: 1fr;
  }
}

.detail-summary, .detail-info {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.detail-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px;
  box-shadow: var(--shadow);
}

.detail-heading h2 {
  margin: 0;
  font-size: 1.65rem;
  line-height: 1.2;
}

.detail-sci {
  margin: 4px 0 0;
  font-style: italic;
  color: var(--text-muted);
}

.detail-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.detail-hero {
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--surface-soft);
  aspect-ratio: 4 / 3;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
}

.detail-hero img.detail-hero-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  position: relative;
  z-index: 1;
}

.detail-hero img.detail-hero-backdrop {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: blur(18px) brightness(0.9);
  transform: scale(1.1);
  opacity: 0.6;
}

.photo-credit {
  font-size: 0.75rem;
  color: var(--text-muted);
  margin-top: 6px;
}

.photo-credit a {
  color: var(--primary);
}

.status-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.status-pill {
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 0.8125rem;
  font-weight: 600;
  background: var(--primary-soft);
  color: var(--primary);
}

.status-pill.fav {
  background: #fdf2d6;
  color: #8a5a00;
}

.rating-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--text-muted);
}

.stars {
  color: var(--accent);
  letter-spacing: 2px;
  font-size: 1rem;
}

.tags-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tag-chip {
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--surface-soft);
  font-size: 0.8125rem;
  font-weight: 600;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 14px;
}

.detail-item {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px;
}

.detail-item.full {
  grid-column: 1 / -1;
}

.detail-item strong {
  display: block;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--text-muted);
  margin-bottom: 4px;
}

.detail-item a {
  color: var(--primary);
  font-weight: 600;
  text-decoration: none;
}

.month-bar {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 4px;
  margin-top: 8px;
}

@media (max-width: 520px) {
  .month-bar {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
}

.month-bubble {
  text-align: center;
  font-size: 0.72rem;
  font-weight: 600;
  padding: 5px 2px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-muted);
}

.month-bubble.active {
  background: var(--primary);
  border-color: var(--primary);
  color: #ffffff;
}

.copy-block h3, .section-title {
  margin: 0 0 8px;
  font-size: 1rem;
}

.copy-block p {
  margin: 0;
  white-space: pre-wrap;
  font-size: 0.92rem;
}

.recipe-links {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.recipe-link {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  text-decoration: none;
  font-weight: 600;
  font-size: 0.9rem;
}

.recipe-link:hover {
  background: var(--primary-soft);
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
  gap: 8px;
}

.gallery-thumb {
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  padding: 0;
  background: var(--surface-soft);
  aspect-ratio: 1 / 1;
  cursor: pointer;
}

.gallery-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(15, 25, 20, 0.92);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.lightbox[hidden] {
  display: none;
}

.lightbox-stage {
  max-width: min(92vw, 1000px);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.lightbox-img {
  max-width: 100%;
  max-height: 78vh;
  border-radius: 10px;
  object-fit: contain;
}

.lightbox-caption {
  color: #eef2ea;
  font-size: 0.875rem;
  text-align: center;
}

.lightbox-caption a {
  color: #b7e4c7;
}

.lightbox-btn {
  position: fixed;
  border: none;
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  width: 44px;
  height: 44px;
  border-radius: 999px;
  font-size: 1.6rem;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.lightbox-btn:hover {
  background: rgba(255, 255, 255, 0.25);
}

.lightbox-close {
  top: 16px;
  right: 16px;
}

.lightbox-prev {
  left: 16px;
  top: 50%;
  transform: translateY(-50%);
}

.lightbox-next {
  right: 16px;
  top: 50%;
  transform: translateY(-50%);
}

.garden-footer {
  text-align: center;
  padding: 18px;
  font-size: 0.8125rem;
  color: var(--text-muted);
}
`;
    }

    function staticViewerJs() {
        return `(function () {
  'use strict';

  const MONTHS = ['Jan', 'Feb', 'Mrt', 'Apr', 'Mei', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
  const MONTH_MAP = {
    jan: 0, januari: 0, feb: 1, februari: 1, mrt: 2, maart: 2, mar: 2,
    apr: 3, april: 3, mei: 4, may: 4, jun: 5, juni: 5, jul: 6, juli: 6,
    aug: 7, augustus: 7, sep: 8, sept: 8, september: 8, okt: 9, oktober: 9, oct: 9,
    nov: 10, november: 10, dec: 11, december: 11
  };
  const RECIPES = {
    tomaat: ['Pasta saus', 'Bruschetta', 'Tomatensoep', 'Caprese salade'],
    courgette: ['Pannenkoekjes', 'Gevulde courgette', 'Courgette soep', 'Ratatouille'],
    radijs: ['Salade', 'Ingelegde radijsjes', 'Gebakken radijs'],
    spinazie: ['Pasta pesto', 'Spinazie a la creme', 'Quiche met spinazie'],
    sla: ['Groene salade', 'Stamppot sla', 'Salade nicoise'],
    paprika: ['Gevulde paprika', 'Ratatouille', 'Paprika soep'],
    peper: ['Chilisaus', 'Peperolie', 'Salsa', 'Sambal'],
    komkommer: ['Komkommersalade', 'Tzatziki', 'Pickles'],
    aardbei: ['Jam', 'Smoothie', 'Zomerse bowl'],
    basilicum: ['Pesto', 'Caprese', 'Kruidenolie'],
    munt: ['Muntthee', 'Mocktail', 'Tabbouleh'],
    wortel: ['Worteltaart', 'Ovenwortels', 'Wortelsoep'],
    biet: ['Salade met geitenkaas', 'Geroosterde biet', 'Bietenhummus'],
    broccoli: ['Broccoli ovenschotel', 'Broccolisoep', 'Wokgerecht'],
    boerenkool: ['Stamppot', 'Boerenkoolchips', 'Boerenkool pesto'],
    pompoen: ['Pompoensoep', 'Geroosterde pompoen', 'Risotto met pompoen']
  };

  let allSeeds = [];
  let filteredSeeds = [];
  let activeSlug = null;
  let quickFilter = 'all';
  let lightboxImages = [];
  let lightboxIndex = 0;

  const $ = id => document.getElementById(id);
  const text = v => (v === null || v === undefined ? '' : String(v));
  const el = (tag, cls, txt) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt !== undefined) node.textContent = text(txt);
    return node;
  };

  function safeUrl(value) {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('photos/')) return trimmed;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function parseMonths(raw) {
    const set = new Set();
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(/[,;/\s]+/)
        : [];
    for (const entry of list) {
      if (typeof entry === 'number' && entry >= 0 && entry <= 11) {
        set.add(entry);
      } else if (typeof entry === 'string') {
        const clean = entry.trim().toLowerCase();
        if (!clean) continue;
        if (Object.hasOwn(MONTH_MAP, clean)) set.add(MONTH_MAP[clean]);
        else if (/^\\d+$/.test(clean)) {
          const n = Number(clean);
          if (n >= 1 && n <= 12) set.add(n - 1);
        }
      }
    }
    return set;
  }

  function getSowingMonths(seed) {
    return parseMonths(seed.zaaitijd ?? seed.sowingMonths ?? seed.sowing_months ?? seed.months);
  }

  function formatMonths(set) {
    if (!set.size) return 'Niet ingevuld';
    return [...set].sort((a, b) => a - b).map(i => MONTHS[i]).join(', ');
  }

  function getSeedImages(seed) {
    const list = Array.isArray(seed.images) ? [...seed.images] : [];
    const primary = seed.featuredImageUrl || seed.image || seed.imageUrl;
    if (primary && !list.some(item => item && item.url === primary)) {
      list.unshift({ url: primary });
    }
    return list
      .map(item => (item && typeof item === 'object' ? { ...item, url: safeUrl(item.url) } : null))
      .filter(item => item && item.url);
  }

  function getHeroImage(seed) {
    return safeUrl(seed.featuredImageUrl || seed.image || seed.imageUrl || (seed.images && seed.images[0] && seed.images[0].url));
  }

  function populateSelect(select, values, emptyLabel) {
    select.replaceChildren(el('option', '', emptyLabel));
    select.firstChild.value = '';
    for (const value of [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'nl'))) {
      const opt = el('option', '', value);
      opt.value = value;
      select.appendChild(opt);
    }
  }

  function applyFilters() {
    const q = $('search-input').value.trim().toLowerCase();
    const typeVal = $('filter-type').value;
    const standVal = $('filter-standplaats').value;
    const statusVal = $('filter-status').value;
    const currentMonth = new Date().getMonth();

    filteredSeeds = allSeeds.filter(seed => {
      if (quickFilter === 'favorites' && !seed.isFavorite) return false;
      if (quickFilter === 'season' && !getSowingMonths(seed).has(currentMonth)) return false;
      if (typeVal && text(seed.type) !== typeVal) return false;
      if (standVal && text(seed.standplaats) !== standVal) return false;
      if (statusVal && text(seed.status) !== statusVal) return false;
      if (q) {
        const hay = [
          seed.naam,
          seed.scientificName,
          seed.wetenschappelijkeNaam,
          seed.latinName,
          seed.beschrijving,
          seed.ervaringen,
          Array.isArray(seed.tags) ? seed.tags.join(' ') : ''
        ].map(text).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const isFiltered = Boolean(q || typeVal || standVal || statusVal || quickFilter !== 'all');
    $('btn-reset-filters').hidden = !isFiltered;
    $('overview-count').textContent = \`\${filteredSeeds.length} van \${allSeeds.length} zaden\`;
    renderGrid();
  }

  function renderGrid() {
    const grid = $('seed-grid');
    grid.replaceChildren();
    $('empty-state').hidden = filteredSeeds.length > 0;

    for (const seed of filteredSeeds) {
      const card = el('button', 'seed-card');
      card.type = 'button';
      card.addEventListener('click', () => openDetail(seed.slug));

      const media = el('div', 'seed-card-media');
      const hero = getHeroImage(seed);
      if (hero) {
        const img = el('img');
        img.src = hero;
        img.alt = text(seed.naam);
        img.loading = 'lazy';
        media.appendChild(img);
      } else {
        media.appendChild(el('span', 'seed-card-placeholder', 'Geen foto'));
      }

      const body = el('div', 'seed-card-body');
      body.appendChild(el('h2', 'seed-card-title', seed.naam || 'Naam niet ingevuld'));
      const sci = text(seed.scientificName || seed.wetenschappelijkeNaam || seed.scientific_name || seed.latinName).trim();
      if (sci) body.appendChild(el('p', 'seed-card-sci', sci));

      const metaParts = [seed.standplaats, seed.water ? text(seed.water).split(' (')[0] : ''].filter(Boolean);
      if (metaParts.length) body.appendChild(el('div', 'seed-card-meta', metaParts.join(' · ')));

      const badges = el('div', 'seed-card-badges');
      if (seed.type) badges.appendChild(el('span', 'badge', seed.type));
      if (seed.status) badges.appendChild(el('span', 'badge status', seed.status));
      if (badges.children.length) body.appendChild(badges);

      card.append(media, body);
      grid.appendChild(card);
    }
  }

  function appendCredit(container, image) {
    if (!image) return;
    const creditText = text(image.credit || image.author || image.photographer).trim();
    const creditUrl = safeUrl(image.creditUrl);
    if (!creditText && !creditUrl) return;
    const wrap = el('div', 'photo-credit');
    wrap.append('Foto: ');
    if (creditUrl) {
      const link = el('a', '', creditText || 'Bron');
      link.href = creditUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      wrap.appendChild(link);
    } else {
      wrap.append(creditText);
    }
    container.appendChild(wrap);
  }

  function applyCrop(img, crop) {
    if (!crop || typeof crop !== 'object') return;
    const fit = crop.fit === 'contain' ? 'contain' : 'cover';
    img.style.objectFit = fit;
    if (typeof crop.x === 'number' && typeof crop.y === 'number') {
      img.style.objectPosition = \`\${crop.x}% \${crop.y}%\`;
    }
    if (typeof crop.zoom === 'number' && crop.zoom !== 1) {
      img.style.transform = \`scale(\${crop.zoom})\`;
    }
  }

  function openLightbox(images, index) {
    lightboxImages = images;
    lightboxIndex = Math.max(0, Math.min(index || 0, images.length - 1));
    renderLightbox();
    $('lightbox').hidden = false;
    $('lightbox').focus({ preventScroll: true });
  }

  function closeLightbox() {
    $('lightbox').hidden = true;
  }

  function renderLightbox() {
    const item = lightboxImages[lightboxIndex];
    if (!item) return;
    const img = $('lightbox-img');
    img.src = item.url;
    img.alt = item.caption || \`Foto \${lightboxIndex + 1} van \${lightboxImages.length}\`;
    const caption = $('lightbox-caption');
    caption.replaceChildren();
    const label = [item.caption, \`\${lightboxIndex + 1} / \${lightboxImages.length}\`].filter(Boolean).join(' · ');
    caption.append(label);
    appendCredit(caption, item);
    const multi = lightboxImages.length > 1;
    $('lightbox-prev').hidden = !multi;
    $('lightbox-next').hidden = !multi;
  }

  function openDetail(slug, updateHash = true) {
    const list = filteredSeeds.some(s => s.slug === slug) ? filteredSeeds : allSeeds;
    const idx = list.findIndex(s => s.slug === slug);
    if (idx === -1) return;
    const seed = list[idx];
    activeSlug = seed.slug;

    if (updateHash && location.hash !== \`#\${seed.slug}\`) {
      history.replaceState(null, '', \`#\${seed.slug}\`);
    }

    $('view-overview').hidden = true;
    $('view-detail').hidden = false;
    $('detail-counter').textContent = \`\${idx + 1} / \${list.length}\`;
    $('btn-prev-plant').disabled = list.length < 2;
    $('btn-next-plant').disabled = list.length < 2;
    window.scrollTo({ top: 0, behavior: 'smooth' });

    const body = $('detail-body');
    body.replaceChildren();

    const summary = el('div', 'detail-summary');
    const info = el('div', 'detail-info');

    const headCard = el('div', 'detail-card detail-heading');
    headCard.appendChild(el('h2', '', seed.naam || 'Naam niet ingevuld'));
    const sci = text(seed.scientificName || seed.wetenschappelijkeNaam || seed.scientific_name || seed.latinName).trim();
    if (sci) headCard.appendChild(el('p', 'detail-sci', sci));

    const badges = el('div', 'detail-badges');
    const tags = Array.isArray(seed.tags) ? seed.tags.filter(t => typeof t === 'string') : [];
    if (tags.some(t => t.toLowerCase().includes('lastige kiemer'))) {
      badges.appendChild(el('span', 'badge difficult', 'Lastige kiemer'));
    }
    if (seed.type) badges.appendChild(el('span', 'badge', seed.type));
    badges.appendChild(el('span', 'badge status', seed.status || 'Status niet ingevuld'));
    headCard.appendChild(badges);
    summary.appendChild(headCard);

    const heroUrl = getHeroImage(seed);
    const heroWrap = el('div', 'detail-hero');
    if (heroUrl) {
      const crop = seed.detailHeaderImageCrop;
      if (crop && (crop.fit === 'contain' || crop.zoom < 1)) {
        const bg = el('img', 'detail-hero-backdrop');
        bg.src = heroUrl;
        bg.alt = '';
        heroWrap.appendChild(bg);
      }
      const heroImg = el('img', 'detail-hero-img');
      heroImg.src = heroUrl;
      heroImg.alt = text(seed.naam);
      if (crop) applyCrop(heroImg, crop);
      heroWrap.appendChild(heroImg);
    } else {
      heroWrap.appendChild(el('span', 'seed-card-placeholder', 'Geen foto toegevoegd'));
    }
    summary.appendChild(heroWrap);

    const allImages = getSeedImages(seed);
    const heroCredit = allImages.find(i => i.url === heroUrl);
    if (heroCredit) appendCredit(summary, heroCredit);

    const activePills = [];
    if (seed.fase_gezaaid) activePills.push(['Gezaaid', false]);
    if (seed.fase_groeit) activePills.push(['Groeit', false]);
    if (seed.fase_geoogst) activePills.push(['Geoogst', false]);
    if (seed.isFavorite) activePills.push(['★ Favoriet', true]);
    if (activePills.length) {
      const pillRow = el('div', 'status-pills');
      for (const [label, isFav] of activePills) {
        pillRow.appendChild(el('span', \`status-pill\${isFav ? ' fav' : ''}\`, label));
      }
      summary.appendChild(pillRow);
    }

    if (Number(seed.ervaringScore) > 0) {
      const score = Math.max(0, Math.min(5, Number.parseInt(seed.ervaringScore, 10) || 0));
      const ratingCard = el('div', 'detail-card rating-row');
      ratingCard.appendChild(el('span', '', 'Mijn ervaring:'));
      ratingCard.appendChild(el('span', 'stars', '★'.repeat(score) + '☆'.repeat(5 - score)));
      summary.appendChild(ratingCard);
    }

    if (tags.length) {
      const tagsCard = el('div', 'detail-card');
      tagsCard.appendChild(el('h3', 'section-title', 'Kenmerken'));
      const listEl = el('div', 'tags-list');
      tags.forEach(t => listEl.appendChild(el('span', 'tag-chip', t)));
      tagsCard.appendChild(listEl);
      summary.appendChild(tagsCard);
    }

    if (allImages.length) {
      const galCard = el('div', 'detail-card');
      galCard.appendChild(el('h3', 'section-title', 'Fotogalerij'));
      const galGrid = el('div', 'gallery-grid');
      allImages.forEach((image, imgIdx) => {
        const btn = el('button', 'gallery-thumb');
        btn.type = 'button';
        btn.setAttribute('aria-label', \`Open foto \${imgIdx + 1}\`);
        const img = el('img');
        img.src = image.url;
        img.alt = image.caption || \`Foto \${imgIdx + 1}\`;
        img.loading = 'lazy';
        btn.appendChild(img);
        btn.addEventListener('click', () => openLightbox(allImages, imgIdx));
        galGrid.appendChild(btn);
      });
      galCard.appendChild(galGrid);
      allImages.forEach(image => appendCredit(galCard, image));
      summary.appendChild(galCard);
    }

    const gridCard = el('div', 'detail-card');
    const grid = el('div', 'detail-grid');
    const addField = (label, value, full = false) => {
      const box = el('div', \`detail-item\${full ? ' full' : ''}\`);
      box.appendChild(el('strong', '', label));
      box.appendChild(el('span', '', value || 'Niet ingevuld'));
      grid.appendChild(box);
      return box;
    };

    addField('Standplaats', text(seed.standplaats));
    addField('Waterbehoefte', seed.water ? text(seed.water).split(' (')[0] : '');

    const sowingSet = getSowingMonths(seed);
    const sowingBox = addField('Wanneer zaaien?', formatMonths(sowingSet), true);
    if (sowingSet.size) {
      const bar = el('div', 'month-bar');
      MONTHS.forEach((m, i) => {
        bar.appendChild(el('div', \`month-bubble\${sowingSet.has(i) ? ' active' : ''}\`, m));
      });
      sowingBox.appendChild(bar);
    }

    addField('Wanneer oogsten?', formatMonths(parseMonths(seed.oogsttijd ?? seed.harvestMonths)));
    addField('Huidige status', text(seed.status));
    const buitenteelt = text(seed.buitenteeltNL);
    const buitentext = buitenteelt.toLowerCase() === 'onder voorwaarden' && seed.buitenteeltVoorwaarden
      ? \`\${buitenteelt} — \${seed.buitenteeltVoorwaarden}\`
      : buitenteelt;
    addField('Buitenteelt in Nederland', buitentext);
    addField('Geschikt voor de kas', text(seed.kasGeschikt));
    addField('Plantafstand', text(seed.plantafstand));
    addField('Waarde voor het tuinleven', text(seed.tuinlevenWaarde), true);
    if (seed.code) addField('Code / Locatie', text(seed.code));
    if (seed.purchaseYear) addField('Gekocht', text(seed.purchaseYear));
    const shopUrl = safeUrl(seed.shopLink);
    if (shopUrl) {
      const shopBox = el('div', 'detail-item');
      shopBox.appendChild(el('strong', '', 'Webshop'));
      const a = el('a', '', 'Bekijk product');
      a.href = shopUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      shopBox.appendChild(a);
      grid.appendChild(shopBox);
    }
    gridCard.appendChild(grid);
    info.appendChild(gridCard);

    const copyCard = el('div', 'detail-card copy-block');
    const addCopy = (heading, value, fallback) => {
      const sec = el('div');
      sec.style.marginBottom = '14px';
      sec.appendChild(el('h3', '', heading));
      sec.appendChild(el('p', '', value || fallback));
      copyCard.appendChild(sec);
    };
    addCopy('Voeding', seed.voeding, 'Nog geen voedingsadvies toegevoegd.');
    addCopy('Informatie', seed.beschrijving, 'Geen informatie toegevoegd.');
    addCopy('Eigen notities', seed.ervaringen, 'Geen notities toegevoegd.');
    copyCard.lastChild.style.marginBottom = '0';
    info.appendChild(copyCard);

    const edible = tags.some(t => t.toLowerCase().includes('eetbaar')) || ['Groente', 'Fruit', 'Kruid'].includes(seed.type);
    if (edible) {
      const lower = text(seed.naam).toLowerCase();
      let recipes = ['Simpele bereiding', 'Salade', 'Oven gerecht'];
      for (const [k, vals] of Object.entries(RECIPES)) {
        if (lower.includes(k)) { recipes = vals.slice(0, 3); break; }
      }
      const recCard = el('div', 'detail-card');
      recCard.appendChild(el('h3', 'section-title', 'Receptideeën'));
      const recList = el('div', 'recipe-links');
      for (const recipe of recipes) {
        const a = el('a', 'recipe-link');
        a.href = \`https://www.google.com/search?q=\${encodeURIComponent(\`\${text(seed.naam) || 'plant'} \${recipe} recept\`)}\`;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.append(el('span', '', recipe), el('span', '', '↗'));
        recList.appendChild(a);
      }
      recCard.appendChild(recList);
      info.appendChild(recCard);
    }

    body.append(summary, info);
  }

  function showOverview() {
    activeSlug = null;
    $('view-detail').hidden = true;
    $('view-overview').hidden = false;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  function stepDetail(delta) {
    if (!activeSlug) return;
    const list = filteredSeeds.some(s => s.slug === activeSlug) ? filteredSeeds : allSeeds;
    if (list.length < 2) return;
    const idx = list.findIndex(s => s.slug === activeSlug);
    const nextIdx = (idx + delta + list.length) % list.length;
    openDetail(list[nextIdx].slug);
  }

  function handleHash() {
    const slug = location.hash.replace(/^#/, '');
    if (slug && allSeeds.some(s => s.slug === slug)) {
      openDetail(slug, false);
    } else if (!slug && activeSlug) {
      showOverview();
    }
  }

  async function init() {
    try {
      const res = await fetch('./data.json', { cache: 'no-store' });
      const data = await res.json();
      allSeeds = Array.isArray(data.seeds) ? data.seeds : [];
      $('garden-title').textContent = data.title || 'Mijn Kweekkompas Tuin';
      document.title = $('garden-title').textContent;
      $('garden-subtitle').textContent = \`\${allSeeds.length} zaden in deze tuin\`;

      const hasFavs = allSeeds.some(s => s.isFavorite);
      const favBtn = document.querySelector('[data-quick="favorites"]');
      if (favBtn) favBtn.hidden = !hasFavs;

      populateSelect($('filter-type'), allSeeds.map(s => s.type), 'Alle types');
      populateSelect($('filter-standplaats'), allSeeds.map(s => s.standplaats), 'Alle standplaatsen');
      populateSelect($('filter-status'), allSeeds.map(s => s.status), 'Alle statussen');

      $('search-input').addEventListener('input', applyFilters);
      $('filter-type').addEventListener('change', applyFilters);
      $('filter-standplaats').addEventListener('change', applyFilters);
      $('filter-status').addEventListener('change', applyFilters);

      document.querySelectorAll('[data-quick]').forEach(btn => {
        btn.addEventListener('click', () => {
          quickFilter = btn.dataset.quick;
          document.querySelectorAll('[data-quick]').forEach(b => {
            const active = b === btn;
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          applyFilters();
        });
      });

      $('btn-reset-filters').addEventListener('click', () => {
        $('search-input').value = '';
        $('filter-type').value = '';
        $('filter-standplaats').value = '';
        $('filter-status').value = '';
        quickFilter = 'all';
        document.querySelectorAll('[data-quick]').forEach(b => {
          const active = b.dataset.quick === 'all';
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        applyFilters();
      });

      $('btn-back-overview').addEventListener('click', showOverview);
      $('btn-prev-plant').addEventListener('click', () => stepDetail(-1));
      $('btn-next-plant').addEventListener('click', () => stepDetail(1));

      $('lightbox-close').addEventListener('click', closeLightbox);
      $('lightbox-prev').addEventListener('click', () => {
        lightboxIndex = (lightboxIndex - 1 + lightboxImages.length) % lightboxImages.length;
        renderLightbox();
      });
      $('lightbox-next').addEventListener('click', () => {
        lightboxIndex = (lightboxIndex + 1) % lightboxImages.length;
        renderLightbox();
      });
      $('lightbox').addEventListener('click', e => {
        if (e.target.id === 'lightbox') closeLightbox();
      });

      document.addEventListener('keydown', e => {
        const lbOpen = !$('lightbox').hidden;
        if (lbOpen) {
          if (e.key === 'Escape') closeLightbox();
          else if (e.key === 'ArrowLeft') $('lightbox-prev').click();
          else if (e.key === 'ArrowRight') $('lightbox-next').click();
          return;
        }
        if (activeSlug) {
          if (e.key === 'Escape') showOverview();
          else if (e.key === 'ArrowLeft') stepDetail(-1);
          else if (e.key === 'ArrowRight') stepDetail(1);
        }
      });

      let touchX = null;
      $('view-detail').addEventListener('touchstart', e => {
        if (e.touches.length === 1) touchX = e.touches[0].clientX;
      }, { passive: true });
      $('view-detail').addEventListener('touchend', e => {
        if (touchX === null || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchX;
        touchX = null;
        if (Math.abs(dx) > 60) stepDetail(dx > 0 ? -1 : 1);
      }, { passive: true });

      applyFilters();
      window.addEventListener('hashchange', handleHash);
      handleHash();
    } catch {
      $('garden-subtitle').textContent = 'De tuingegevens konden niet worden geladen.';
    }
  }

  init();
})();
`;
    }

    function createStaticGardenZip(seeds, options = {}) {
        const prepared = prepareExportData(seeds, options);
        const entries = [
            { name: 'robots.txt', data: staticRobotsTxt() },
            { name: 'index.html', data: staticIndexHtml(prepared.data.title) },
            { name: 'styles.css', data: staticStylesCss() },
            { name: 'viewer.js', data: staticViewerJs() },
            { name: 'data.json', data: JSON.stringify(prepared.data, null, 2) },
            ...prepared.photoFiles
        ];
        const bytes = buildZip(entries);
        const dateStamp = (options.exportedAt ? new Date(options.exportedAt) : new Date()).toISOString().slice(0, 10);
        return {
            bytes,
            filename: `kweekkompas-tuin-${dateStamp}.zip`,
            seedCount: prepared.data.seedCount,
            photoCount: prepared.photoFiles.length,
            entries: entries.map(e => e.name)
        };
    }

    function downloadStaticGardenZip(seeds, options = {}) {
        const result = createStaticGardenZip(seeds, options);
        const blob = new root.Blob([result.bytes], { type: 'application/zip' });
        const url = root.URL.createObjectURL(blob);
        const link = root.document.createElement('a');
        link.href = url;
        link.download = result.filename;
        link.style.display = 'none';
        root.document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => root.URL.revokeObjectURL(url), 1000);
        return {
            filename: result.filename,
            seedCount: result.seedCount,
            photoCount: result.photoCount,
            byteLength: result.bytes.length
        };
    }

    const api = {
        buildZip,
        prepareExportData,
        createStaticGardenZip,
        downloadStaticGardenZip
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.KweekGardenExport = api;
})(typeof window === 'object' ? window : globalThis);
