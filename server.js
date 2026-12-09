'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const express = require('express');
const cheerio = require('cheerio');
const iconv = require('iconv-lite');
const FeedParser = require('feedparser');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';

const app = express();
app.use(express.json({ limit: '25mb' }));

// Ensure runtime data directories exist
const dataDir = path.join(__dirname, 'data');
const faviconsDir = path.join(dataDir, 'favicons');
const articlesDbFile = path.join(dataDir, 'articles.json');
fs.mkdirSync(faviconsDir, { recursive: true });

//---------------------------------------------------------
// In-memory + JSON-backed Articles & Tags Store
//---------------------------------------------------------

let store = {
    articles: [],
    tags: []
};

if (fs.existsSync(articlesDbFile)) {
    try {
        const parsed = JSON.parse(fs.readFileSync(articlesDbFile, 'utf8'));
        if (Array.isArray(parsed.articles) && Array.isArray(parsed.tags)) {
            store = parsed;
        }
    } catch (err) {
        console.warn('Could not load existing articles.json, starting fresh:', err.message);
    }
}

let saveTimer = null;
function scheduleSave() {
    if (saveTimer) {
        clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(() => {
        fs.writeFile(articlesDbFile, JSON.stringify(store), 'utf8', (err) => {
            if (err) {
                console.warn('Failed to persist articles.json:', err.message);
            }
        });
    }, 150);
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function purgeExpiredTrash() {
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    const before = store.articles.length;
    store.articles = store.articles.filter((doc) => {
        if (doc.isDeleted && typeof doc.deletedAt === 'number' && doc.deletedAt <= cutoff) {
            return false;
        }
        return true;
    });
    if (store.articles.length !== before) {
        scheduleSave();
    }
}

purgeExpiredTrash();
setInterval(purgeExpiredTrash, 60 * 60 * 1000);

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

//---------------------------------------------------------
// Network & RSS/Atom Helpers
//---------------------------------------------------------

function normalizeFetchError(err) {
    const code = (err && (err.code || (err.cause && err.cause.code))) || '';
    if (err && err.name === 'TimeoutError') {
        return 'ETIMEDOUT';
    }
    if (err && err.name === 'AbortError') {
        return 'ETIMEDOUT';
    }
    if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN') {
        return code;
    }
    return 'unknownError';
}

async function fetchUrlBuffer(targetUrl, timeoutMs) {
    let parsedUrl;
    try {
        parsedUrl = new URL(targetUrl);
    } catch (e) {
        const err = new Error('Invalid URL');
        err.code = 'ENOTFOUND';
        throw err;
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        const err = new Error('Unsupported protocol');
        err.code = 'unknownError';
        throw err;
    }

    const timeout = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 20000;
    let response;
    try {
        response = await fetch(parsedUrl.href, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(timeout),
            headers: {
                'User-Agent': 'Sputnik News Reader',
                'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*'
            }
        });
    } catch (err) {
        const wrapped = new Error(err.message || 'Network error');
        wrapped.code = normalizeFetchError(err);
        throw wrapped;
    }

    if (response.status === 404) {
        const err = new Error('Not found');
        err.code = '404';
        throw err;
    }
    if (!response.ok) {
        const err = new Error('HTTP ' + response.status);
        err.code = 'unknownError';
        throw err;
    }

    const arrayBuf = await response.arrayBuffer();
    return Buffer.from(arrayBuf);
}

function normalizeEncoding(bodyBuf) {
    let body = bodyBuf.toString('utf8');
    let encoding;

    const xmlDeclaration = body.match(/^<\?xml .*\?>/);
    if (xmlDeclaration) {
        const encodingDeclaration = xmlDeclaration[0].match(/encoding=("|')([^"']+)("|')/);
        if (encodingDeclaration) {
            encoding = encodingDeclaration[2];
        }
    }

    if (encoding && encoding.toLowerCase() !== 'utf-8' && encoding.toLowerCase() !== 'utf8') {
        try {
            body = iconv.decode(bodyBuf, encoding);
        } catch (err) {
            // Leave UTF-8 if encoding unsupported
        }
    }

    return body;
}

function parseFeedBuffer(bodyBuf) {
    return new Promise((resolve, reject) => {
        const body = normalizeEncoding(bodyBuf);
        let meta = {};
        const articles = [];
        let settled = false;

        const stream = Readable.from([body]);
        const parser = new FeedParser();

        stream.on('error', (err) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        });

        parser.on('error', (err) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        });

        parser.on('meta', (m) => {
            meta = {
                title: m.title,
                link: m.link
            };
        });

        parser.on('readable', function () {
            let item;
            while ((item = this.read())) {
                articles.push({
                    guid: item.guid,
                    link: item.link,
                    title: item.title,
                    description: item.description || item.summary || '',
                    pubDate: item.pubDate ? item.pubDate.toISOString() : null,
                    enclosures: Array.isArray(item.enclosures)
                        ? item.enclosures.map((enc) => ({ url: enc.url, type: enc.type }))
                        : []
                });
            }
        });

        parser.on('end', () => {
            if (!settled) {
                settled = true;
                resolve({ meta, articles });
            }
        });

        stream.pipe(parser);
    });
}

function findFeedUrlInHtml(html, baseUrl) {
    const $ = cheerio.load(html);
    let href = $('link[type="application/rss+xml"]').attr('href');
    if (!href) {
        href = $('link[type="application/atom+xml"]').attr('href');
    }
    if (!href) {
        href = $('link[rel="alternate"][type*="rss"]').attr('href') ||
               $('link[rel="alternate"][type*="atom"]').attr('href');
    }
    if (href) {
        try {
            return new URL(href, baseUrl).href;
        } catch (e) {
            return null;
        }
    }
    return null;
}

function findFaviconInHtml(siteUrl, html) {
    const $ = cheerio.load(html);
    let href = $('link[rel="icon"]').attr('href') ||
               $('link[rel="shortcut icon"]').attr('href') ||
               $('link[rel="Shortcut Icon"]').attr('href');
    if (href) {
        try {
            return new URL(href, siteUrl).href;
        } catch (e) {
            return null;
        }
    }
    return null;
}

function discoverImageType(buf) {
    if (!buf || buf.length < 5) {
        return false;
    }
    if (buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1) {
        return 'ico';
    }
    if (buf.slice(1, 4).toString() === 'PNG') {
        return 'png';
    }
    if (buf.slice(0, 3).toString() === 'GIF') {
        return 'gif';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
        return 'jpg';
    }
    const head = buf.slice(0, 128).toString('utf8').trim().toLowerCase();
    if (head.includes('<svg')) {
        return 'svg';
    }
    return false;
}

//---------------------------------------------------------
// Vendor & Static Routes
//---------------------------------------------------------

app.get('/bower_components/jquery/jquery.min.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'jquery', 'dist', 'jquery.min.js'));
});
app.get('/bower_components/angular/angular.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'angular', 'angular.js'));
});
app.get('/bower_components/angular-sanitize/angular-sanitize.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'angular-sanitize', 'angular-sanitize.js'));
});
app.get('/bower_components/angular-route/angular-route.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'angular-route', 'angular-route.js'));
});
app.get('/bower_components/angular-animate/angular-animate.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'angular-animate', 'angular-animate.js'));
});
app.get('/bower_components/q/q.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'q', 'q.js'));
});

app.use('/favicons', express.static(faviconsDir));
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));
app.use(express.static(path.join(__dirname, 'app')));

//---------------------------------------------------------
// API Routes: Feed Fetching, Parsing, Scouting & Favicons
//---------------------------------------------------------

app.post('/api/net/fetch', async (req, res) => {
    const { url, timeout } = req.body || {};
    if (!url || typeof url !== 'string') {
        return res.status(400).json({ code: 'unknownError' });
    }
    try {
        const buf = await fetchUrlBuffer(url, timeout);
        res.json({ base64: buf.toString('base64') });
    } catch (err) {
        res.status(502).json({ code: err.code || 'unknownError' });
    }
});

app.post('/api/feed/parse', async (req, res) => {
    const { base64 } = req.body || {};
    if (!base64 || typeof base64 !== 'string') {
        return res.status(400).json({ error: 'Missing feed buffer' });
    }
    try {
        const buf = Buffer.from(base64, 'base64');
        const result = await parseFeedBuffer(buf);
        res.json(result);
    } catch (err) {
        res.status(422).json({ error: err.message || 'Parse error' });
    }
});

app.post('/api/feed/scout', async (req, res) => {
    let targetUrl = (req.body && req.body.url) ? String(req.body.url).trim() : '';
    if (!targetUrl) {
        return res.status(400).json({ code: 'noFeed' });
    }
    if (!targetUrl.match(/^https?:\/\//i)) {
        targetUrl = 'http://' + targetUrl;
    }

    try {
        const buf = await fetchUrlBuffer(targetUrl, 15000);
        try {
            const parsed = await parseFeedBuffer(buf);
            return res.json({
                feedUrl: targetUrl,
                title: (parsed && parsed.meta && parsed.meta.title) ? String(parsed.meta.title).trim() : '',
                siteUrl: (parsed && parsed.meta && parsed.meta.link) ? String(parsed.meta.link).trim() : ''
            });
        } catch (parseErr) {
            const foundUrl = findFeedUrlInHtml(buf.toString('utf8'), targetUrl);
            if (!foundUrl) {
                return res.status(400).json({ code: 'noFeed' });
            }
            const feedBuf = await fetchUrlBuffer(foundUrl, 15000);
            try {
                const parsed = await parseFeedBuffer(feedBuf);
                return res.json({
                    feedUrl: foundUrl,
                    title: (parsed && parsed.meta && parsed.meta.title) ? String(parsed.meta.title).trim() : '',
                    siteUrl: (parsed && parsed.meta && parsed.meta.link) ? String(parsed.meta.link).trim() : ''
                });
            } catch (e2) {
                return res.status(400).json({ code: 'noFeed' });
            }
        }
    } catch (err) {
        return res.status(400).json({ code: err.code || 'noFeed' });
    }
});

app.post('/api/feed/health', async (req, res) => {
    const rawUrl = (req.body && req.body.url) ? String(req.body.url).trim() : '';
    const checkedAt = Date.now();
    if (!rawUrl) {
        return res.status(400).json({ error: 'Feed URL required' });
    }
    if (rawUrl.indexOf('sample://') === 0) {
        return res.json({
            url: rawUrl,
            status: 'offline',
            code: 'offline',
            label: 'Offline edition',
            detail: 'Built-in sample feed (local)',
            checkedAt
        });
    }

    let buf;
    try {
        buf = await fetchUrlBuffer(rawUrl, 12000);
    } catch (err) {
        const code = err.code || 'unknownError';
        let label = 'Error';
        let detail = err.message || 'Failed to reach feed';
        if (code === '404') {
            label = '404 Not Found';
            detail = 'Server returned HTTP 404';
        } else if (code === 'ETIMEDOUT') {
            label = 'Timed out';
            detail = 'Feed server did not respond in time';
        } else if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN') {
            label = 'Offline / Unreachable';
            detail = 'Could not reach host (' + code + ')';
        } else if (err.message && err.message.indexOf('HTTP ') === 0) {
            label = err.message;
            detail = 'Server returned ' + err.message;
        }
        return res.json({
            url: rawUrl,
            status: 'dead',
            code,
            label,
            detail,
            checkedAt
        });
    }

    try {
        const parsed = await parseFeedBuffer(buf);
        const articles = Array.isArray(parsed && parsed.articles) ? parsed.articles : [];
        let latestPubTime = null;
        for (const art of articles) {
            if (art && art.pubDate) {
                const t = new Date(art.pubDate).getTime();
                if (Number.isFinite(t) && (latestPubTime === null || t > latestPubTime)) {
                    latestPubTime = t;
                }
            }
        }
        const ninetyDaysAgo = checkedAt - (90 * 24 * 60 * 60 * 1000);
        if (articles.length === 0 || (latestPubTime !== null && latestPubTime < ninetyDaysAgo)) {
            return res.json({
                url: rawUrl,
                status: 'dormant',
                code: 'dormant',
                label: 'Dormant',
                detail: articles.length === 0 ? 'Feed reachable, 0 items' : 'Reachable, no posts in 90+ days',
                itemCount: articles.length,
                latestPubTime,
                checkedAt
            });
        }
        return res.json({
            url: rawUrl,
            status: 'healthy',
            code: '200',
            label: 'Healthy',
            detail: articles.length + ' items reachable',
            itemCount: articles.length,
            latestPubTime,
            checkedAt
        });
    } catch (parseErr) {
        return res.json({
            url: rawUrl,
            status: 'dead',
            code: 'parseError',
            label: 'Invalid feed',
            detail: 'URL responded, but XML is not valid RSS/Atom',
            checkedAt
        });
    }
});

app.post('/api/favicon', async (req, res) => {
    const { siteUrl, feedUrl } = req.body || {};
    const targetUrl = siteUrl || feedUrl;
    if (!targetUrl || String(targetUrl).startsWith('sample://')) {
        return res.json({ faviconUrl: null });
    }

    let hostname = '';
    try {
        const parsed = new URL(targetUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return res.json({ faviconUrl: null });
        }
        hostname = parsed.hostname;
    } catch (e) {
        return res.json({ faviconUrl: null });
    }

    async function tryGetIcon(iconUrl) {
        const buf = await fetchUrlBuffer(iconUrl, 8000);
        const imageType = discoverImageType(buf);
        if (!imageType) {
            throw new Error('Not an image');
        }
        return { buf, imageType };
    }

    try {
        let iconResult = null;

        // Prefer DuckDuckGo favicon service first
        if (hostname) {
            try {
                const ddgUrl = 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(hostname) + '.ico';
                iconResult = await tryGetIcon(ddgUrl);
            } catch (e) {
                iconResult = null;
            }
        }

        // Fallback to HTML <link rel="icon"> and /favicon.ico on the site
        if (!iconResult && siteUrl && !String(siteUrl).startsWith('sample://')) {
            try {
                const siteBuf = await fetchUrlBuffer(siteUrl, 10000);
                const htmlFaviconUrl = findFaviconInHtml(siteUrl, siteBuf.toString('utf8'));
                if (htmlFaviconUrl) {
                    try {
                        iconResult = await tryGetIcon(htmlFaviconUrl);
                    } catch (e) {
                        iconResult = null;
                    }
                }
            } catch (e) {
                iconResult = null;
            }
        }

        if (!iconResult && hostname) {
            try {
                const baseSite = siteUrl || ('https://' + hostname);
                const originIco = new URL('/favicon.ico', baseSite).href;
                iconResult = await tryGetIcon(originIco);
            } catch (e) {
                iconResult = null;
            }
        }

        if (!iconResult) {
            return res.json({ faviconUrl: null });
        }

        const key = feedUrl || targetUrl;
        const filename = crypto.createHash('md5').update(key).digest('hex') + '.' + iconResult.imageType;
        const filePath = path.join(faviconsDir, filename);
        fs.writeFileSync(filePath, iconResult.buf);
        res.json({ faviconUrl: '/favicons/' + filename });
    } catch (err) {
        res.json({ faviconUrl: null });
    }
});

app.get('/api/check-updates', (req, res) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'app', 'package.json'), 'utf8'));
    res.json({ version: pkg.version });
});

//---------------------------------------------------------
// API Routes: Articles & Tags Storage
//---------------------------------------------------------

function resolveAbsoluteHttpUrl(rawUrl, baseUrl) {
    if (!rawUrl) {
        return null;
    }
    const trimmed = String(rawUrl).trim();
    if (!trimmed || /^javascript:/i.test(trimmed) || /^data:/i.test(trimmed)) {
        return null;
    }
    try {
        const resolved = new URL(trimmed, baseUrl);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
            return resolved.href;
        }
    } catch (e) {
        return null;
    }
    return null;
}

function escapeHtmlAttr(val) {
    return String(val || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function extractFullArticleHtml(htmlStr, pageUrl, includeMainImage) {
    const $ = cheerio.load(htmlStr);

    let mainImageUrl = resolveAbsoluteHttpUrl(
        $('meta[property="og:image"]').attr('content') ||
        $('meta[name="twitter:image"]').attr('content') ||
        $('meta[property="twitter:image"]').attr('content') ||
        $('link[rel="image_src"]').attr('href'),
        pageUrl
    );

    $('script, style, noscript, iframe, svg, form, button, input, select, textarea, nav, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], .comments, #comments, .sidebar, .related, .share, .social-share, .newsletter, .advertisement').remove();

    const candidates = [
        'article',
        '[itemprop="articleBody"]',
        'main',
        '[role="main"]',
        '.post-content',
        '.entry-content',
        '.article-content',
        '.article-body',
        '.story-body',
        '#article-body',
        '#content'
    ];

    let $root = null;
    for (const sel of candidates) {
        const el = $(sel).first();
        if (el.length && el.text().replace(/\s+/g, ' ').trim().length >= 120) {
            $root = el;
            break;
        }
    }
    if (!$root || !$root.length) {
        $root = $('body').first();
    }
    if (!$root || !$root.length) {
        return null;
    }

    $root.find('*').each((_, elem) => {
        const $el = $(elem);
        const attribs = elem.attribs || {};
        for (const attrName of Object.keys(attribs)) {
            if (/^on/i.test(attrName)) {
                $el.removeAttr(attrName);
            }
        }
        if (elem.tagName === 'a') {
            const absHref = resolveAbsoluteHttpUrl($el.attr('href'), pageUrl);
            if (absHref) {
                $el.attr('href', absHref);
            } else {
                $el.removeAttr('href');
            }
        }
        if (elem.tagName === 'img') {
            const rawSrc = $el.attr('src') || $el.attr('data-src') || $el.attr('data-original');
            const absSrc = resolveAbsoluteHttpUrl(rawSrc, pageUrl);
            if (absSrc) {
                $el.attr('src', absSrc);
                if (!mainImageUrl) {
                    mainImageUrl = absSrc;
                }
            } else {
                $el.remove();
            }
        }
    });

    const plainText = $root.text().replace(/\s+/g, ' ').trim();
    if (plainText.length < 80) {
        return {
            html: null,
            mainImageUrl
        };
    }

    let bodyHtml = ($root.html() || '').trim();
    if (includeMainImage && mainImageUrl && !bodyHtml.includes(mainImageUrl)) {
        bodyHtml = '<p><img src="' + escapeHtmlAttr(mainImageUrl) + '" alt="" /></p>' + bodyHtml;
    }

    return {
        html: bodyHtml,
        mainImageUrl
    };
}

async function resolveArticleContentForEntry(incoming, entryContentMode) {
    const baseHtml = incoming.description || '';
    if (entryContentMode !== 'full-body' && entryContentMode !== 'full-body-image') {
        return baseHtml;
    }
    const includeMainImage = entryContentMode === 'full-body-image';
    const link = incoming.link ? resolveAbsoluteHttpUrl(incoming.link, incoming.link) : null;
    if (!link) {
        return baseHtml;
    }
    try {
        const buf = await fetchUrlBuffer(link, 8000);
        const extracted = extractFullArticleHtml(buf.toString('utf8'), link, includeMainImage);
        if (extracted && extracted.html) {
            return extracted.html;
        }
        if (includeMainImage && extracted && extracted.mainImageUrl && !/<img\b/i.test(baseHtml)) {
            return '<p><img src="' + escapeHtmlAttr(extracted.mainImageUrl) + '" alt="" /></p>' + baseHtml;
        }
    } catch (e) {
        // Fallback silently to feed description if target site blocks or times out
    }
    return baseHtml;
}

app.post('/api/articles/digest', async (req, res) => {
    const { feedUrl, articles, maxEntries, entryContentMode } = req.body || {};
    if (!feedUrl || !Array.isArray(articles) || articles.length === 0) {
        return res.status(400).json({ error: 'No articles to digest' });
    }

    const cap = (typeof maxEntries === 'number' && Number.isFinite(maxEntries) && maxEntries >= 1)
        ? Math.min(1000, Math.floor(maxEntries))
        : null;
    const contentMode = (entryContentMode === 'full-body' || entryContentMode === 'full-body-image')
        ? entryContentMode
        : 'feed';

    const getGuid = (art) => art.guid || art.link;
    const newGuids = new Set(articles.map(getGuid));

    // Mark active articles for this feed that are no longer in XML as abandoned
    const existingActiveByGuid = new Map();
    for (const doc of store.articles) {
        if ((doc.feedUrl === feedUrl && !doc.isAbandoned) || newGuids.has(doc.guid)) {
            existingActiveByGuid.set(doc.guid, doc);
        }
    }

    const handledGuids = new Set();

    // If capped, prioritize newest articles for full-body fetching
    let incomingList = articles.slice();
    if (cap !== null && incomingList.length > cap) {
        incomingList.sort((a, b) => {
            const ta = a.pubDate ? new Date(a.pubDate).getTime() : 0;
            const tb = b.pubDate ? new Date(b.pubDate).getTime() : 0;
            return tb - ta;
        });
        incomingList = incomingList.slice(0, cap);
    }

    const newIncoming = incomingList.filter((inc) => !existingActiveByGuid.has(getGuid(inc)));
    const resolvedContentByGuid = new Map();

    if (contentMode !== 'feed' && newIncoming.length > 0) {
        const concurrency = 4;
        let cursor = 0;
        const workers = Array.from({ length: Math.min(concurrency, newIncoming.length) }, async () => {
            while (cursor < newIncoming.length) {
                const item = newIncoming[cursor];
                cursor += 1;
                const guid = getGuid(item);
                const html = await resolveArticleContentForEntry(item, contentMode);
                resolvedContentByGuid.set(guid, html);
            }
        });
        await Promise.all(workers);
    }

    for (const incoming of incomingList) {
        const guid = getGuid(incoming);
        const existing = existingActiveByGuid.get(guid);

        if (existing) {
            handledGuids.add(guid);
            if (contentMode === 'feed' && (existing.title !== incoming.title || existing.content !== incoming.description)) {
                existing.title = incoming.title;
                existing.content = incoming.description || '';
            } else if (existing.title !== incoming.title) {
                existing.title = incoming.title;
            }
        } else {
            const pubTime = incoming.pubDate ? new Date(incoming.pubDate).getTime() : Date.now();
            const contentHtml = resolvedContentByGuid.has(guid)
                ? resolvedContentByGuid.get(guid)
                : (incoming.description || '');
            const art = {
                _id: generateId(),
                feedUrl: feedUrl,
                link: incoming.link,
                guid: guid,
                title: incoming.title,
                content: contentHtml,
                pubTime: Number.isFinite(pubTime) ? pubTime : Date.now(),
                isRead: false,
                isAbandoned: false
            };

            if (Array.isArray(incoming.enclosures) && incoming.enclosures.length > 0) {
                const enclosures = [];
                for (const enc of incoming.enclosures) {
                    if (enc.url && enc.type === 'audio/mpeg') {
                        enclosures.push({ url: enc.url, type: enc.type });
                    }
                }
                if (enclosures.length > 0) {
                    art.enclosures = enclosures;
                }
            }

            store.articles.push(art);
        }
    }

    for (const [guid, doc] of existingActiveByGuid.entries()) {
        if (!handledGuids.has(guid) && doc.feedUrl === feedUrl && !doc.isAbandoned) {
            doc.isAbandoned = true;
        }
    }

    if (cap !== null) {
        pruneArticlesForFeed(feedUrl, cap);
    }

    scheduleSave();
    res.json({ ok: true });
});

function pruneArticlesForFeed(feedUrl, cap) {
    if (!feedUrl || typeof cap !== 'number' || !Number.isFinite(cap) || cap < 1) {
        return 0;
    }
    const clampedCap = Math.min(1000, Math.floor(cap));
    const activeFeedDocs = store.articles
        .filter((doc) => doc.feedUrl === feedUrl && !doc.isDeleted)
        .sort((a, b) => (b.pubTime || 0) - (a.pubTime || 0));

    if (activeFeedDocs.length <= clampedCap) {
        return 0;
    }
    let remaining = activeFeedDocs.length;
    const dropIds = new Set();
    for (let i = activeFeedDocs.length - 1; i >= 0 && remaining > clampedCap; i -= 1) {
        const doc = activeFeedDocs[i];
        const isPinned = Boolean(doc.isSaved) || (Array.isArray(doc.tags) && doc.tags.length > 0);
        if (!isPinned) {
            dropIds.add(doc._id);
            remaining -= 1;
        }
    }
    if (dropIds.size > 0) {
        store.articles = store.articles.filter((doc) => !dropIds.has(doc._id));
    }
    return dropIds.size;
}

app.post('/api/articles/query', (req, res) => {
    purgeExpiredTrash();
    let { feedUrls, from, to, options } = req.body || {};
    if (!Array.isArray(feedUrls)) {
        feedUrls = feedUrls ? [feedUrls] : [];
    }
    const urlSet = new Set(feedUrls);
    const opts = options || {};
    const tagId = opts.tagId;
    const onlyUnread = Boolean(opts.onlyUnread);
    const onlySaved = Boolean(opts.onlySaved);
    const onlyTagged = Boolean(opts.onlyTagged);
    const onlyDeleted = Boolean(opts.onlyDeleted);
    const sinceTime = typeof opts.sinceTime === 'number' ? opts.sinceTime : null;
    const untilTime = typeof opts.untilTime === 'number' ? opts.untilTime : null;
    const search = opts.search ? String(opts.search).trim().toLowerCase() : '';

    const docs = store.articles.filter((doc) => {
        if (onlyDeleted) {
            if (!doc.isDeleted) {
                return false;
            }
        } else {
            if (doc.isDeleted) {
                return false;
            }
        }
        if (urlSet.size > 0 && !opts.allFeeds && !urlSet.has(doc.feedUrl)) {
            return false;
        }
        if (urlSet.size === 0 && !opts.allFeeds) {
            return false;
        }
        if (tagId && (!Array.isArray(doc.tags) || !doc.tags.includes(tagId))) {
            return false;
        }
        if (onlyUnread && doc.isRead) {
            return false;
        }
        if (onlySaved && !doc.isSaved) {
            return false;
        }
        if (onlyTagged && (!Array.isArray(doc.tags) || doc.tags.length === 0)) {
            return false;
        }
        if (sinceTime !== null && doc.pubTime < sinceTime) {
            return false;
        }
        if (untilTime !== null && doc.pubTime > untilTime) {
            return false;
        }
        if (search) {
            const hay = ((doc.title || '') + ' ' + (doc.content || '').replace(/<[^>]+>/g, ' ') + ' ' + (doc.note || '') + ' ' + (doc.feedUrl || '')).toLowerCase();
            if (!hay.includes(search)) {
                return false;
            }
        }
        return true;
    });

    if (onlyDeleted) {
        docs.sort((a, b) => (b.deletedAt || b.pubTime) - (a.deletedAt || a.pubTime));
    } else {
        docs.sort((a, b) => b.pubTime - a.pubTime);
    }

    const sliceFrom = typeof from === 'number' ? from : 0;
    const sliceTo = typeof to === 'number' ? to : docs.length;

    let unreadBefore = 0;
    let unreadAfter = 0;
    let countMode = 'before';
    for (let i = 0; i < docs.length; i += 1) {
        if (i === sliceFrom) {
            countMode = 'gap';
        }
        if (i === sliceTo) {
            countMode = 'after';
        }
        if (countMode === 'before' && !docs[i].isRead) {
            unreadBefore += 1;
        }
        if (countMode === 'after' && !docs[i].isRead) {
            unreadAfter += 1;
        }
    }

    res.json({
        articles: docs.slice(sliceFrom, sliceTo),
        numAll: docs.length,
        unreadBefore,
        unreadAfter
    });
});

app.post('/api/articles/read-state', (req, res) => {
    const { guid, isRead } = req.body || {};
    for (const doc of store.articles) {
        if (doc.guid === guid) {
            doc.isRead = Boolean(isRead);
        }
    }
    scheduleSave();
    res.json({ ok: true });
});

app.post('/api/articles/save-state', (req, res) => {
    const { guid, isSaved } = req.body || {};
    let updated = null;
    for (const doc of store.articles) {
        if (doc.guid === guid) {
            doc.isSaved = Boolean(isSaved);
            doc.savedAt = doc.isSaved ? Date.now() : null;
            updated = doc;
        }
    }
    scheduleSave();
    res.json({ ok: true, article: updated });
});

app.post('/api/articles/note', (req, res) => {
    const { guid, note } = req.body || {};
    const cleanNote = note ? String(note).trim() : '';
    let updated = null;
    for (const doc of store.articles) {
        if (doc.guid === guid) {
            if (cleanNote) {
                doc.note = cleanNote;
            } else {
                delete doc.note;
            }
            updated = doc;
        }
    }
    scheduleSave();
    res.json({ ok: true, article: updated });
});

app.get('/api/articles/stats', (req, res) => {
    purgeExpiredTrash();
    const sinceTime = Date.now() - (30 * 60 * 60 * 1000);
    const byFeed = {};
    let totalArticles = 0;
    let totalUnread = 0;
    let totalSaved = 0;
    let totalTagged = 0;
    let totalDeleted = 0;
    let todayCount = 0;

    for (const doc of store.articles) {
        if (doc.isDeleted) {
            totalDeleted += 1;
            continue;
        }
        totalArticles += 1;
        if (!byFeed[doc.feedUrl]) {
            byFeed[doc.feedUrl] = { total: 0, unread: 0 };
        }
        byFeed[doc.feedUrl].total += 1;
        if (!doc.isRead) {
            totalUnread += 1;
            byFeed[doc.feedUrl].unread += 1;
        }
        if (doc.isSaved) {
            totalSaved += 1;
        }
        if (Array.isArray(doc.tags) && doc.tags.length > 0) {
            totalTagged += 1;
        }
        if (doc.pubTime >= sinceTime) {
            todayCount += 1;
        }
    }

    res.json({
        byFeed,
        totalArticles,
        totalUnread,
        totalSaved,
        totalTagged,
        totalDeleted,
        todayCount
    });
});

app.get('/api/articles/detailed-stats', (req, res) => {
    purgeExpiredTrash();
    const now = Date.now();
    const cut24h = now - (24 * 60 * 60 * 1000);
    const cut7d = now - (7 * 24 * 60 * 60 * 1000);
    const cut30d = now - (30 * 24 * 60 * 60 * 1000);

    const byFeed = {};
    const byTagId = {};
    let totalArticles = 0;
    let totalRead = 0;
    let totalUnread = 0;
    let totalSaved = 0;
    let totalNotes = 0;
    let totalTaggedArticles = 0;
    let totalWithImages = 0;
    let totalAudio = 0;
    let totalAbandoned = 0;
    let totalDeleted = 0;
    let totalWords = 0;
    let unreadWords = 0;
    let last24h = 0;
    let last7d = 0;
    let last30d = 0;
    let oldestPubTime = null;
    let newestPubTime = null;

    for (const doc of store.articles) {
        if (doc.isDeleted) {
            totalDeleted += 1;
            continue;
        }
        totalArticles += 1;
        const pubTime = Number(doc.pubTime) || 0;
        if (pubTime > 0) {
            if (oldestPubTime === null || pubTime < oldestPubTime) {
                oldestPubTime = pubTime;
            }
            if (newestPubTime === null || pubTime > newestPubTime) {
                newestPubTime = pubTime;
            }
        }
        if (pubTime >= cut24h) last24h += 1;
        if (pubTime >= cut7d) last7d += 1;
        if (pubTime >= cut30d) last30d += 1;

        const plain = String(doc.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const words = plain ? plain.split(/\s+/).length : 0;
        const hasImage = /<img[^>]+src=["'][^"']+["']/i.test(String(doc.content || ''));
        const hasAudio = Array.isArray(doc.enclosures) && doc.enclosures.some((e) => e && e.url && e.type === 'audio/mpeg');
        const hasNote = Boolean(doc.note && String(doc.note).trim());
        const docTags = Array.isArray(doc.tags) ? doc.tags : [];

        totalWords += words;
        if (doc.isRead) {
            totalRead += 1;
        } else {
            totalUnread += 1;
            unreadWords += words;
        }
        if (doc.isSaved) totalSaved += 1;
        if (hasNote) totalNotes += 1;
        if (docTags.length > 0) totalTaggedArticles += 1;
        if (hasImage) totalWithImages += 1;
        if (hasAudio) totalAudio += 1;
        if (doc.isAbandoned) totalAbandoned += 1;

        for (const tid of docTags) {
            byTagId[tid] = (byTagId[tid] || 0) + 1;
        }

        if (!byFeed[doc.feedUrl]) {
            byFeed[doc.feedUrl] = {
                total: 0,
                read: 0,
                unread: 0,
                saved: 0,
                notes: 0,
                tagged: 0,
                withImages: 0,
                last7d: 0,
                totalWords: 0,
                latestPubTime: null,
                oldestPubTime: null
            };
        }
        const f = byFeed[doc.feedUrl];
        f.total += 1;
        if (doc.isRead) f.read += 1;
        else f.unread += 1;
        if (doc.isSaved) f.saved += 1;
        if (hasNote) f.notes += 1;
        if (docTags.length > 0) f.tagged += 1;
        if (hasImage) f.withImages += 1;
        if (pubTime >= cut7d) f.last7d += 1;
        f.totalWords += words;
        if (pubTime > 0) {
            if (f.latestPubTime === null || pubTime > f.latestPubTime) f.latestPubTime = pubTime;
            if (f.oldestPubTime === null || pubTime < f.oldestPubTime) f.oldestPubTime = pubTime;
        }
    }

    let dbSize = 0;
    if (fs.existsSync(articlesDbFile)) {
        dbSize = fs.statSync(articlesDbFile).size;
    } else {
        dbSize = Buffer.byteLength(JSON.stringify(store), 'utf8');
    }

    // 14-day daily publication cadence (oldest -> today)
    const dayMs = 24 * 60 * 60 * 1000;
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const todayStartMs = todayStart.getTime();
    const dailyVolume14d = [];
    for (let i = 13; i >= 0; i -= 1) {
        const start = todayStartMs - (i * dayMs);
        const end = start + dayMs;
        const d = new Date(start);
        const label = (d.getMonth() + 1) + '/' + d.getDate();
        let count = 0;
        for (const doc of store.articles) {
            if (!doc.isDeleted && doc.pubTime >= start && doc.pubTime < end) {
                count += 1;
            }
        }
        dailyVolume14d.push({ label, count, start });
    }

    res.json({
        totalArticles,
        totalRead,
        totalUnread,
        totalSaved,
        totalNotes,
        totalTaggedArticles,
        totalWithImages,
        totalAudio,
        totalAbandoned,
        totalDeleted,
        totalTags: store.tags.length,
        totalWords,
        unreadWords,
        avgWordsPerArticle: totalArticles > 0 ? Math.round(totalWords / totalArticles) : 0,
        last24h,
        last7d,
        last30d,
        oldestPubTime,
        newestPubTime,
        dbSize,
        byFeed,
        byTagId,
        dailyVolume14d
    });
});

app.post('/api/articles/delete', (req, res) => {
    const { guid, isDeleted } = req.body || {};
    const deletedFlag = isDeleted !== false;
    let updated = null;
    for (const doc of store.articles) {
        if (doc.guid === guid) {
            doc.isDeleted = deletedFlag;
            doc.deletedAt = deletedFlag ? Date.now() : null;
            updated = doc;
        }
    }
    scheduleSave();
    res.json({ ok: true, article: updated });
});

app.post('/api/articles/delete-forever', (req, res) => {
    const { guid } = req.body || {};
    store.articles = store.articles.filter((doc) => doc.guid !== guid);
    scheduleSave();
    res.json({ ok: true });
});

app.post('/api/articles/empty-trash', (req, res) => {
    const before = store.articles.length;
    store.articles = store.articles.filter((doc) => !doc.isDeleted);
    const numRemoved = before - store.articles.length;
    if (numRemoved > 0) {
        scheduleSave();
    }
    res.json({ ok: true, numRemoved });
});

app.post('/api/articles/clean', (req, res) => {
    const feedUrls = Array.isArray(req.body && req.body.feedUrls) ? req.body.feedUrls : [];
    const olderThanTime = (req.body && typeof req.body.olderThanTime === 'number') ? req.body.olderThanTime : null;
    const urlSet = new Set(feedUrls);
    const now = Date.now();
    let cleanedCount = 0;
    for (const doc of store.articles) {
        if (!doc.isDeleted && urlSet.has(doc.feedUrl)) {
            if (olderThanTime === null || doc.pubTime < olderThanTime) {
                doc.isDeleted = true;
                doc.deletedAt = now;
                cleanedCount += 1;
            }
        }
    }
    if (cleanedCount > 0) {
        scheduleSave();
    }
    res.json({ ok: true, cleanedCount });
});

app.post('/api/articles/mark-all-read', (req, res) => {
    const feedUrls = Array.isArray(req.body && req.body.feedUrls) ? req.body.feedUrls : [];
    const olderThanTime = (req.body && typeof req.body.olderThanTime === 'number') ? req.body.olderThanTime : null;
    const urlSet = new Set(feedUrls);
    const markedGuids = [];
    for (const doc of store.articles) {
        if (!doc.isDeleted && urlSet.has(doc.feedUrl) && !doc.isRead) {
            if (olderThanTime === null || doc.pubTime < olderThanTime) {
                doc.isRead = true;
                if (doc.guid) {
                    markedGuids.push(doc.guid);
                }
            }
        }
    }
    if (markedGuids.length > 0) {
        scheduleSave();
    }
    res.json({ ok: true, updatedCount: markedGuids.length, markedGuids });
});

app.post('/api/articles/mark-guids-unread', (req, res) => {
    const guids = Array.isArray(req.body && req.body.guids) ? req.body.guids : [];
    const guidSet = new Set(guids);
    let restoredCount = 0;
    const affectedFeedUrls = new Set();
    for (const doc of store.articles) {
        if (!doc.isDeleted && guidSet.has(doc.guid) && doc.isRead) {
            doc.isRead = false;
            restoredCount += 1;
            if (doc.feedUrl) {
                affectedFeedUrls.add(doc.feedUrl);
            }
        }
    }
    if (restoredCount > 0) {
        scheduleSave();
    }
    res.json({ ok: true, restoredCount, feedUrls: Array.from(affectedFeedUrls) });
});

app.get('/api/articles/unread-count', (req, res) => {
    const feedUrl = req.query.feedUrl;
    let count = 0;
    for (const doc of store.articles) {
        if (doc.feedUrl === feedUrl && !doc.isRead && !doc.isDeleted) {
            count += 1;
        }
    }
    res.json({ count });
});

app.post('/api/articles/remove-for-feed', (req, res) => {
    const { feedUrl } = req.body || {};
    store.articles = store.articles.filter((doc) => doc.feedUrl !== feedUrl);
    scheduleSave();
    res.json({ ok: true });
});

app.post('/api/articles/prune', (req, res) => {
    const { feedUrl, maxEntries } = req.body || {};
    if (!feedUrl || typeof maxEntries !== 'number') {
        return res.status(400).json({ error: 'feedUrl and maxEntries required' });
    }
    const prunedCount = pruneArticlesForFeed(feedUrl, maxEntries);
    if (prunedCount > 0) {
        scheduleSave();
    }
    res.json({ ok: true, prunedCount });
});

app.post('/api/articles/update-feed-url', (req, res) => {
    const { oldUrl, newUrl } = req.body || {};
    if (!oldUrl || !newUrl) {
        return res.status(400).json({ error: 'oldUrl and newUrl required' });
    }
    let updatedCount = 0;
    if (oldUrl !== newUrl) {
        for (const doc of store.articles) {
            if (doc.feedUrl === oldUrl) {
                doc.feedUrl = newUrl;
                updatedCount += 1;
            }
        }
        if (updatedCount > 0) {
            scheduleSave();
        }
    }
    res.json({ ok: true, updatedCount });
});

app.post('/api/articles/remove-older-than', (req, res) => {
    const { time, leaveTagged, leaveSaved } = req.body || {};
    const keepSaved = leaveSaved === undefined ? true : Boolean(leaveSaved);
    const beforeLen = store.articles.length;
    store.articles = store.articles.filter((doc) => {
        const shouldRemove = !doc.isDeleted && doc.isAbandoned && doc.pubTime < time &&
            (!leaveTagged || !Array.isArray(doc.tags) || doc.tags.length === 0) &&
            (!keepSaved || !doc.isSaved);
        return !shouldRemove;
    });
    const numRemoved = beforeLen - store.articles.length;
    if (numRemoved > 0) {
        scheduleSave();
    }
    res.json({ numRemoved });
});

app.get('/api/articles/db-size', (req, res) => {
    let size = 0;
    if (fs.existsSync(articlesDbFile)) {
        size = fs.statSync(articlesDbFile).size;
    } else {
        size = Buffer.byteLength(JSON.stringify(store), 'utf8');
    }
    res.json({ size });
});

app.get('/api/articles/export-all', (req, res) => {
    res.json({
        articles: store.articles,
        tags: store.tags
    });
});

app.post('/api/workspace/restore', (req, res) => {
    const { articles, tags } = req.body || {};
    if (!Array.isArray(articles) || !Array.isArray(tags)) {
        return res.status(400).json({ error: 'Invalid workspace payload' });
    }
    store = {
        articles: articles,
        tags: tags
    };
    scheduleSave();
    res.json({ ok: true });
});

app.post('/api/workspace/seed-sample', (req, res) => {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const sampleTags = [
        { _id: 'sample-tag-radio', type: 'tag', name: 'Telemetry', colorIndex: 0 },
        { _id: 'sample-tag-design', type: 'tag', name: 'Typography', colorIndex: 1 },
        { _id: 'sample-tag-systems', type: 'tag', name: 'Local-First', colorIndex: 2 }
    ];
    const sampleFeeds = [
        { url: 'sample://apogeereview.example.org/rss.xml', siteUrl: 'https://apogeereview.example.org', title: 'Apogee Review', category: 'Science & Space', paused: false, lastChecked: now },
        { url: 'sample://highlatitude.example.org/feed.xml', siteUrl: 'https://highlatitude.example.org', title: 'High Latitude Notes', category: 'Science & Space', paused: false, lastChecked: now },
        { url: 'sample://colophongrid.example.org/rss.xml', siteUrl: 'https://colophongrid.example.org', title: 'Colophon & Grid', category: 'Design & Type', paused: false, lastChecked: now },
        { url: 'sample://formwerk.example.org/feed.xml', siteUrl: 'https://formwerk.example.org', title: 'Formwerk Studio', category: 'Design & Type', paused: false, lastChecked: now },
        { url: 'sample://quietsystems.example.org/rss.xml', siteUrl: 'https://quietsystems.example.org', title: 'Quiet Systems', category: 'Engineering', paused: false, lastChecked: now },
        { url: 'sample://bytewise.example.org/feed.xml', siteUrl: 'https://bytewise.example.org', title: 'Bytewise Journal', category: 'Engineering', paused: false, lastChecked: now }
    ];
    const sampleArticles = [
        {
            _id: generateId(),
            feedUrl: 'sample://apogeereview.example.org/rss.xml',
            link: 'https://apogeereview.example.org/quiet-band',
            guid: 'sample-apogee-1',
            title: 'Listening to the Quiet Band: How High-Desert Arrays Still Track Deep-Space Signals',
            content: '<p>Seven decades after the first orbital radio beep crossed the night sky, modern interferometers trade brute transmitter power for mathematical patience and cold aluminum.</p><p>Across arid plateaus far from terrestrial interference, cryogenic receivers listen at microkelvin thresholds for whispers emitted billions of kilometers away. Every pulse is timestamped by hydrogen masers and correlated across continents.</p><blockquote>Patience in signal processing means waiting longer so noise cancels itself out while the carrier quietly emerges.</blockquote><p>What remains remarkable is how much of this instrumentation still relies on deterministic timing buses and carefully shielded analog front-ends.</p>',
            pubTime: now - 2 * hour,
            isRead: false,
            isAbandoned: false,
            isSaved: true,
            savedAt: now - hour,
            tags: ['sample-tag-radio'],
            note: 'Great overview of hydrogen maser timing and cryogenic receiver front-ends.'
        },
        {
            _id: generateId(),
            feedUrl: 'sample://colophongrid.example.org/rss.xml',
            link: 'https://colophongrid.example.org/optical-sizing',
            guid: 'sample-colophon-1',
            title: 'Optical Sizing and the Return of Honest Reading Measures on the Web',
            content: '<p>Why letterpress punchcutters never scaled a single outline from footnote to headline—and how variable axes bring optical discipline back to long-form digital reading.</p><p>When a reader sits with a twelve-minute essay, line measure, vertical rhythm, and contrast ratio determine fatigue far earlier than decorative chrome ever could.</p>',
            pubTime: now - 4 * hour,
            isRead: false,
            isAbandoned: false,
            isSaved: false,
            tags: ['sample-tag-design']
        },
        {
            _id: generateId(),
            feedUrl: 'sample://quietsystems.example.org/rss.xml',
            link: 'https://quietsystems.example.org/local-first-reading',
            guid: 'sample-quiet-1',
            title: 'Local-First Readers and the Quiet Economics of Small Servers',
            content: '<p>Moving reading state, search indexes, and bookmarks closer to the reader shrinks server complexity while making every keyboard shortcut instantaneous.</p><p>By treating OPML subscriptions and Markdown digests as plain portable files, users retain full custody of their reading archive across decades.</p>',
            pubTime: now - 6 * hour,
            isRead: false,
            isAbandoned: false,
            isSaved: true,
            savedAt: now - 2 * hour,
            tags: ['sample-tag-systems'],
            note: 'Remember to test OPML 2.0 round-trip export.'
        },
        {
            _id: generateId(),
            feedUrl: 'sample://formwerk.example.org/feed.xml',
            link: 'https://formwerk.example.org/single-purpose-instruments',
            guid: 'sample-formwerk-1',
            title: 'One Vermilion Dial: Designing Single-Purpose Instruments After a Decade of Glass',
            content: '<p>Why industrial studios are returning to knurled aluminum, physical detents, and focused task tools that never beg for attention.</p><p>A clear boundary between navigation and reading lets the eye settle immediately on what matters.</p>',
            pubTime: now - 9 * hour,
            isRead: false,
            isAbandoned: false,
            isSaved: false,
            tags: ['sample-tag-design']
        },
        {
            _id: generateId(),
            feedUrl: 'sample://highlatitude.example.org/feed.xml',
            link: 'https://highlatitude.example.org/polar-observatory',
            guid: 'sample-highlat-1',
            title: 'Winter Calibration Logs from the 78th Parallel Observatory',
            content: '<p>Field engineers document three months of auroral radio backscatter measurements during polar night, relying on low-power serial telemetry and local disk buffers.</p>',
            pubTime: now - 27 * hour,
            isRead: true,
            isAbandoned: false,
            isSaved: false,
            tags: ['sample-tag-radio']
        },
        {
            _id: generateId(),
            feedUrl: 'sample://bytewise.example.org/feed.xml',
            link: 'https://bytewise.example.org/portable-archives',
            guid: 'sample-bytewise-1',
            title: 'Why Plain XML and Markdown Outlive Every Cloud Reader',
            content: '<p>Formats built from human-readable text survive platform shifts effortlessly. Ten years later, an OPML outline from 2013 still imports cleanly.</p>',
            pubTime: now - 36 * hour,
            isRead: false,
            isAbandoned: false,
            isSaved: true,
            savedAt: now - 5 * hour,
            tags: ['sample-tag-systems']
        }
    ];

    store = {
        articles: sampleArticles,
        tags: sampleTags
    };
    scheduleSave();
    res.json({
        categories: ['Science & Space', 'Design & Type', 'Engineering'],
        feeds: sampleFeeds
    });
});

const TAG_PALETTE_SIZE = 10;

function pickNextTagColorIndex(existingTags) {
    const counts = new Array(TAG_PALETTE_SIZE).fill(0);
    for (const t of existingTags) {
        if (typeof t.colorIndex === 'number' && t.colorIndex >= 0) {
            counts[t.colorIndex % TAG_PALETTE_SIZE] += 1;
        }
    }
    let bestIdx = 0;
    for (let i = 1; i < TAG_PALETTE_SIZE; i += 1) {
        if (counts[i] < counts[bestIdx]) {
            bestIdx = i;
        }
    }
    return bestIdx;
}

// Tags
app.get('/api/tags', (req, res) => {
    const sorted = store.tags.slice().sort((a, b) => a.name.localeCompare(b.name));
    res.json(sorted);
});

app.post('/api/tags', (req, res) => {
    const name = req.body && req.body.name;
    if (!name) {
        return res.status(400).json({ error: 'Tag name required' });
    }
    let existing = store.tags.find((t) => t.name === name);
    if (!existing) {
        existing = {
            _id: generateId(),
            type: 'tag',
            name: name,
            colorIndex: pickNextTagColorIndex(store.tags)
        };
        store.tags.push(existing);
        scheduleSave();
    }
    res.json(existing);
});

app.put('/api/tags/:id', (req, res) => {
    const { id } = req.params;
    const { name } = req.body || {};
    const tag = store.tags.find((t) => t._id === id);
    if (tag && name) {
        tag.name = name;
        scheduleSave();
    }
    res.json({ ok: true });
});

app.delete('/api/tags/:id', (req, res) => {
    const { id } = req.params;
    for (const doc of store.articles) {
        if (Array.isArray(doc.tags)) {
            doc.tags = doc.tags.filter((tid) => tid !== id);
            if (doc.tags.length === 0) {
                delete doc.tags;
            }
        }
    }
    store.tags = store.tags.filter((t) => t._id !== id);
    scheduleSave();
    res.json({ ok: true });
});

app.post('/api/articles/tag', (req, res) => {
    const { guid, tagId } = req.body || {};
    const doc = store.articles.find((a) => a.guid === guid);
    if (doc) {
        if (!Array.isArray(doc.tags)) {
            doc.tags = [];
        }
        if (!doc.tags.includes(tagId)) {
            doc.tags.push(tagId);
        }
        scheduleSave();
    }
    res.json(doc || null);
});

app.post('/api/articles/untag', (req, res) => {
    const { guid, tagId } = req.body || {};
    const doc = store.articles.find((a) => a.guid === guid);
    if (doc && Array.isArray(doc.tags)) {
        doc.tags = doc.tags.filter((tid) => tid !== tagId);
        if (doc.tags.length === 0) {
            delete doc.tags;
        }
        scheduleSave();
    }
    res.json(doc || null);
});

app.listen(PORT, HOST, () => {
    console.log(`Sputnik running at http://${HOST}:${PORT}`);
});
