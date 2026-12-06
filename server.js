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
            await parseFeedBuffer(buf);
            return res.json({ feedUrl: targetUrl });
        } catch (parseErr) {
            const foundUrl = findFeedUrlInHtml(buf.toString('utf8'), targetUrl);
            if (!foundUrl) {
                return res.status(400).json({ code: 'noFeed' });
            }
            const feedBuf = await fetchUrlBuffer(foundUrl, 15000);
            try {
                await parseFeedBuffer(feedBuf);
                return res.json({ feedUrl: foundUrl });
            } catch (e2) {
                return res.status(400).json({ code: 'noFeed' });
            }
        }
    } catch (err) {
        return res.status(400).json({ code: err.code || 'noFeed' });
    }
});

app.post('/api/favicon', async (req, res) => {
    const { siteUrl, feedUrl } = req.body || {};
    if (!siteUrl || !feedUrl) {
        return res.json({ faviconUrl: null });
    }

    async function tryGetIcon(iconUrl) {
        const buf = await fetchUrlBuffer(iconUrl, 10000);
        const imageType = discoverImageType(buf);
        if (!imageType) {
            throw new Error('Not an image');
        }
        return { buf, imageType };
    }

    try {
        const siteBuf = await fetchUrlBuffer(siteUrl, 10000);
        const htmlFaviconUrl = findFaviconInHtml(siteUrl, siteBuf.toString('utf8'));
        let iconResult = null;

        if (htmlFaviconUrl) {
            try {
                iconResult = await tryGetIcon(htmlFaviconUrl);
            } catch (e) {
                iconResult = null;
            }
        }

        if (!iconResult) {
            try {
                const originIco = new URL('/favicon.ico', siteUrl).href;
                iconResult = await tryGetIcon(originIco);
            } catch (e) {
                iconResult = null;
            }
        }

        if (!iconResult) {
            return res.json({ faviconUrl: null });
        }

        const filename = crypto.createHash('md5').update(feedUrl).digest('hex') + '.' + iconResult.imageType;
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

app.post('/api/articles/digest', (req, res) => {
    const { feedUrl, articles } = req.body || {};
    if (!feedUrl || !Array.isArray(articles) || articles.length === 0) {
        return res.status(400).json({ error: 'No articles to digest' });
    }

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

    for (const incoming of articles) {
        const guid = getGuid(incoming);
        const existing = existingActiveByGuid.get(guid);

        if (existing) {
            handledGuids.add(guid);
            if (existing.title !== incoming.title || existing.content !== incoming.description) {
                existing.title = incoming.title;
                existing.content = incoming.description || '';
            }
        } else {
            const pubTime = incoming.pubDate ? new Date(incoming.pubDate).getTime() : Date.now();
            const art = {
                _id: generateId(),
                feedUrl: feedUrl,
                link: incoming.link,
                guid: guid,
                title: incoming.title,
                content: incoming.description || '',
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

    scheduleSave();
    res.json({ ok: true });
});

app.post('/api/articles/query', (req, res) => {
    let { feedUrls, from, to, options } = req.body || {};
    if (!Array.isArray(feedUrls)) {
        feedUrls = feedUrls ? [feedUrls] : [];
    }
    const urlSet = new Set(feedUrls);
    const tagId = options && options.tagId;

    const docs = store.articles.filter((doc) => {
        if (!urlSet.has(doc.feedUrl)) {
            return false;
        }
        if (tagId && (!Array.isArray(doc.tags) || !doc.tags.includes(tagId))) {
            return false;
        }
        return true;
    });

    docs.sort((a, b) => b.pubTime - a.pubTime);

    let unreadBefore = 0;
    let unreadAfter = 0;
    let countMode = 'before';
    for (let i = 0; i < docs.length; i += 1) {
        if (i === from) {
            countMode = 'gap';
        }
        if (i === to) {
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
        articles: docs.slice(from, to),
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

app.post('/api/articles/mark-all-read', (req, res) => {
    const feedUrls = Array.isArray(req.body && req.body.feedUrls) ? req.body.feedUrls : [];
    const urlSet = new Set(feedUrls);
    for (const doc of store.articles) {
        if (urlSet.has(doc.feedUrl) && !doc.isRead) {
            doc.isRead = true;
        }
    }
    scheduleSave();
    res.json({ ok: true });
});

app.get('/api/articles/unread-count', (req, res) => {
    const feedUrl = req.query.feedUrl;
    let count = 0;
    for (const doc of store.articles) {
        if (doc.feedUrl === feedUrl && !doc.isRead) {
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

app.post('/api/articles/remove-older-than', (req, res) => {
    const { time, leaveTagged } = req.body || {};
    const beforeLen = store.articles.length;
    store.articles = store.articles.filter((doc) => {
        const shouldRemove = doc.isAbandoned && doc.pubTime < time &&
            (!leaveTagged || !Array.isArray(doc.tags) || doc.tags.length === 0);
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
            name: name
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
