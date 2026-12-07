const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const gardenExport = require('../garden-export.js');

const ONE_PIXEL_PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function parseZipEntries(zipBytes) {
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const decoder = new TextDecoder();
    const entries = new Map();
    let offset = 0;

    while (offset + 4 <= zipBytes.length) {
        const sig = view.getUint32(offset, true);
        if (sig === 0x02014b50) break;
        assert.equal(sig, 0x04034b50, `Expected local file header at ${offset}`);
        const compressedSize = view.getUint32(offset + 18, true);
        const uncompressedSize = view.getUint32(offset + 22, true);
        assert.equal(compressedSize, uncompressedSize);
        const nameLen = view.getUint16(offset + 26, true);
        const extraLen = view.getUint16(offset + 28, true);
        const nameStart = offset + 30;
        const dataStart = nameStart + nameLen + extraLen;
        const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
        const data = zipBytes.subarray(dataStart, dataStart + uncompressedSize);
        entries.set(name, data);
        offset = dataStart + uncompressedSize;
    }

    let eocdOffset = -1;
    for (let i = zipBytes.length - 22; i >= 0; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    assert.notEqual(eocdOffset, -1, 'Expected EOCD record');
    assert.equal(view.getUint16(eocdOffset + 10, true), entries.size);
    return entries;
}

test('prepareExportData deduplicates inline photos, preserves safe URLs, strips unsafe URLs and secrets', () => {
    const seeds = [
        {
            id: 1,
            naam: 'Cherry Tomaat',
            scientificName: 'Solanum lycopersicum',
            type: 'Groente',
            status: 'Voorraad',
            standplaats: 'Zon',
            water: 'Gemiddeld',
            zaaitijd: ['Mrt', 'Apr'],
            featuredImageUrl: ONE_PIXEL_PNG,
            images: [
                { url: ONE_PIXEL_PNG, caption: 'Hoofdfoto', credit: 'Eigen foto' },
                { url: 'https://example.com/tomaat.jpg', caption: 'Extern' },
                { url: 'javascript:alert(1)' },
                { url: 'supabase-photo://kweekkompas-photos/uid/abc.png' }
            ],
            shopLink: 'https://example.com/shop',
            apiKey: 'secret-should-be-removed'
        },
        {
            id: 2,
            naam: 'Cherry Tomaat',
            type: 'Groente',
            status: 'Gezaaid',
            shopLink: 'javascript:alert(1)'
        }
    ];

    const prepared = gardenExport.prepareExportData(seeds, { title: 'Test Tuin' });
    assert.equal(prepared.data.title, 'Test Tuin');
    assert.equal(prepared.data.seedCount, 2);
    assert.equal(prepared.photoFiles.length, 1);
    assert.equal(prepared.photoFiles[0].name, 'photos/photo-1.png');

    const [first, second] = prepared.data.seeds;
    assert.equal(first.slug, 'cherry-tomaat');
    assert.equal(second.slug, 'cherry-tomaat-2');
    assert.equal(first.featuredImageUrl, 'photos/photo-1.png');
    assert.equal(first.images.length, 2);
    assert.equal(first.images[0].url, 'photos/photo-1.png');
    assert.equal(first.images[1].url, 'https://example.com/tomaat.jpg');
    assert.equal(first.apiKey, undefined);
    assert.equal(first.shopLink, 'https://example.com/shop');
    assert.equal(second.shopLink, undefined);
});

test('createStaticGardenZip builds valid zip with overview, detail viewer, robots.txt, noindex, and photos', () => {
    const result = gardenExport.createStaticGardenZip(
        [
            {
                id: 1,
                naam: 'Basilicum',
                type: 'Kruid',
                status: 'Voorraad',
                featuredImageUrl: ONE_PIXEL_PNG,
                images: [{ url: ONE_PIXEL_PNG, caption: 'Blad' }]
            }
        ],
        { title: 'Mijn Tuin', exportedAt: '2026-12-07T10:00:00.000Z' }
    );

    assert.equal(result.filename, 'kweekkompas-tuin-2026-12-07.zip');
    assert.equal(result.seedCount, 1);
    assert.equal(result.photoCount, 1);

    const entries = parseZipEntries(result.bytes);
    for (const expected of ['robots.txt', 'index.html', 'styles.css', 'viewer.js', 'data.json', 'photos/photo-1.png']) {
        assert.ok(entries.has(expected), `Missing zip entry: ${expected}`);
    }

    const decoder = new TextDecoder();
    const robots = decoder.decode(entries.get('robots.txt'));
    assert.match(robots, /User-agent:\s*\*/);
    assert.match(robots, /Disallow:\s*\//);

    const html = decoder.decode(entries.get('index.html'));
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    assert.match(html, /id="view-overview"/);
    assert.match(html, /id="view-detail"/);
    assert.match(html, /id="lightbox"/);
    assert.match(html, /id="search-input"/);
    assert.match(html, /id="filter-category"/);
    assert.match(html, /id="filter-group"/);
    assert.doesNotMatch(html, /id="filter-standplaats"/);
    assert.doesNotMatch(html, /id="filter-status"/);
    assert.doesNotMatch(html, /data-quick="favorites"|Deze maand zaaien/);

    const data = JSON.parse(decoder.decode(entries.get('data.json')));
    assert.equal(data.seedCount, 1);
    assert.equal(data.seeds[0].naam, 'Basilicum');
    assert.equal(data.seeds[0].featuredImageUrl, 'photos/photo-1.png');

    const viewerJs = decoder.decode(entries.get('viewer.js'));
    assert.doesNotThrow(() => new Function(viewerJs), 'Generated viewer.js must be valid JS');
});

test('services.js renders public garden export strictly inside admin settings branch', () => {
    const servicesSource = fs.readFileSync(path.join(__dirname, '..', 'services.js'), 'utf8');
    const settingsStart = servicesSource.indexOf('const settingsHTML = () => !isAdmin() ? `');
    const adminSplit = servicesSource.indexOf('` : `', settingsStart);
    const settingsEnd = servicesSource.indexOf('`;', adminSplit);
    const userBranch = servicesSource.slice(settingsStart, adminSplit);
    const adminBranch = servicesSource.slice(adminSplit, settingsEnd);

    assert.doesNotMatch(userBranch, /publicGardenExportHTML|settings-section-public-garden/);
    assert.match(adminBranch, /publicGardenExportHTML\(\)/);
});
