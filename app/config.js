'use strict';

function initSputnikConfig() {
    
    var fs = require('fs');
    var gui = require('nw.gui');
    
    function generateGuid() {
        var crypto = require('crypto');
        var rand = crypto.randomBytes(8).toString('hex');
        var now = Date.now().toString();
        return crypto.createHash('md5').update(rand + now).digest('hex');
    }
    
    var appConf = JSON.parse(fs.readFileSync('./appConfig.json'));
    
    var dataHomeFolder = appConf.dataHomeFolder;
    if (appConf.targetPlatform === 'macos') {
        dataHomeFolder = gui.App.dataPath;
    } else {
        dataHomeFolder = '../data';
    }
    
    if (!fs.existsSync(dataHomeFolder)) {
        fs.mkdirSync(dataHomeFolder);
    }
    
    var userConf = {};
    var userConfPath = dataHomeFolder + '/config.json';
    if (fs.existsSync(userConfPath)) {
        userConf = JSON.parse(fs.readFileSync(userConfPath));
    }
    
    function setUserConfProperty(key, value) {
        userConf[key] = value;
        fs.writeFile(userConfPath, JSON.stringify(userConf, null, 4), { encoding: 'utf8' });
    }
    
    // default values
    
    if (!userConf.guid && localStorage.guid) {
        // legacy from v0.9.0
        // guid was stored in localStorage
        setUserConfProperty('guid', localStorage.guid);
    }
    if (!userConf.guid) {
        setUserConfProperty('guid', generateGuid());
    }
    
    if (userConf.articlesPerPage === undefined) {
        setUserConfProperty('articlesPerPage', 30);
    }
    
    if (userConf.keepArticlesForMonths === undefined) {
        setUserConfProperty('keepArticlesForMonths', 12);
    }
    
    if (userConf.keepTaggedArticlesForever === undefined) {
        setUserConfProperty('keepTaggedArticlesForever', true);
    }
    
    if (userConf.keepSavedArticlesForever === undefined) {
        setUserConfProperty('keepSavedArticlesForever', true);
    }
    
    if (userConf.autoUpdateOnStartup === undefined) {
        setUserConfProperty('autoUpdateOnStartup', false);
    }
    if (userConf.readingSurface === undefined) {
        setUserConfProperty('readingSurface', 'paper');
    }
    if (userConf.readingTypeface === undefined) {
        setUserConfProperty('readingTypeface', 'serif');
    }
    if (userConf.readingFontSize === undefined) {
        setUserConfProperty('readingFontSize', 'm');
    }
    if (userConf.readingWidth === undefined) {
        setUserConfProperty('readingWidth', 'm');
    }
    if (userConf.openingDropCaps === undefined) {
        setUserConfProperty('openingDropCaps', false);
    }
    if (userConf.streamViewMode === undefined) {
        setUserConfProperty('streamViewMode', 'split');
    }
    if (userConf.streamExcerpts === undefined) {
        setUserConfProperty('streamExcerpts', true);
    }
    if (userConf.streamThumbnails === undefined) {
        setUserConfProperty('streamThumbnails', true);
    }
    if (userConf.collapsedCategories === undefined) {
        setUserConfProperty('collapsedCategories', {});
    }
    if (userConf.autoMarkReadOnOpen === undefined) {
        setUserConfProperty('autoMarkReadOnOpen', false);
    }
    if (userConf.uiDarkMode === undefined) {
        setUserConfProperty('uiDarkMode', false);
    }
    if (userConf.saveArticleOnTag === undefined) {
        setUserConfProperty('saveArticleOnTag', false);
    }
    if (userConf.crtScanlines === undefined) {
        setUserConfProperty('crtScanlines', false);
    }
    if (userConf.glowingTitles === undefined) {
        setUserConfProperty('glowingTitles', false);
    }
    if (userConf.readingSurface === 'custom' || userConf.readingSurface === 'blend') {
        setUserConfProperty('readingSurface', 'orange-phosphor');
    }
    
    return  {
        get version() {
            return gui.App.manifest.version;
        },
        get dataHomeFolder() {
            return dataHomeFolder;
        },
        
        get targetPlatform() {
            return appConf.targetPlatform;
        },
        get websiteUrl() {
            return appConf.websiteUrl;
        },
        get websiteUrlUpdate() {
            return appConf.websiteUrlUpdate;
        },
        get websiteUrlDonate() {
            return appConf.websiteUrlDonate;
        },
        get analyticsUrl() {
            return appConf.analyticsUrl;
        },
        get checkUpdatesUrl() {
            return appConf.checkUpdatesUrl;
        },
        
        get guid() {
            return userConf.guid;
        },
        get articlesPerPage() {
            return userConf.articlesPerPage;
        },
        set articlesPerPage(value) {
            setUserConfProperty('articlesPerPage', value);
        },
        get lastFeedsDownload() {
            return userConf.lastFeedsDownload;
        },
        set lastFeedsDownload(value) {
            setUserConfProperty('lastFeedsDownload', value);
        },
        get keepArticlesForMonths() {
            return userConf.keepArticlesForMonths;
        },
        set keepArticlesForMonths(value) {
            setUserConfProperty('keepArticlesForMonths', value);
        },
        get keepTaggedArticlesForever() {
            return userConf.keepTaggedArticlesForever;
        },
        set keepTaggedArticlesForever(value) {
            setUserConfProperty('keepTaggedArticlesForever', value);
        },
        get keepSavedArticlesForever() {
            return userConf.keepSavedArticlesForever;
        },
        set keepSavedArticlesForever(value) {
            setUserConfProperty('keepSavedArticlesForever', value);
        },
        get autoUpdateOnStartup() {
            return Boolean(userConf.autoUpdateOnStartup);
        },
        set autoUpdateOnStartup(value) {
            setUserConfProperty('autoUpdateOnStartup', Boolean(value));
        },
        get readingSurface() {
            return userConf.readingSurface;
        },
        set readingSurface(value) {
            setUserConfProperty('readingSurface', value);
        },
        get readingTypeface() {
            return userConf.readingTypeface;
        },
        set readingTypeface(value) {
            setUserConfProperty('readingTypeface', value);
        },
        get readingFontSize() {
            return userConf.readingFontSize;
        },
        set readingFontSize(value) {
            setUserConfProperty('readingFontSize', value);
        },
        get readingWidth() {
            return userConf.readingWidth;
        },
        set readingWidth(value) {
            setUserConfProperty('readingWidth', value);
        },
        get openingDropCaps() {
            return userConf.openingDropCaps;
        },
        set openingDropCaps(value) {
            setUserConfProperty('openingDropCaps', value);
        },
        get streamViewMode() {
            var m = userConf.streamViewMode;
            if (m === 'split' || m === 'magazine' || m === 'pinboard' || m === 'headlines') {
                return m;
            }
            return m === 'compact' ? 'headlines' : 'split';
        },
        set streamViewMode(value) {
            setUserConfProperty('streamViewMode', value);
        },
        get streamExcerpts() {
            return userConf.streamExcerpts;
        },
        set streamExcerpts(value) {
            setUserConfProperty('streamExcerpts', value);
        },
        get streamThumbnails() {
            return userConf.streamThumbnails;
        },
        set streamThumbnails(value) {
            setUserConfProperty('streamThumbnails', value);
        },
        get collapsedCategories() {
            return userConf.collapsedCategories || {};
        },
        set collapsedCategories(value) {
            setUserConfProperty('collapsedCategories', value || {});
        },
        get autoMarkReadOnOpen() {
            return Boolean(userConf.autoMarkReadOnOpen);
        },
        set autoMarkReadOnOpen(value) {
            setUserConfProperty('autoMarkReadOnOpen', Boolean(value));
        },
        get uiDarkMode() {
            return Boolean(userConf.uiDarkMode);
        },
        set uiDarkMode(value) {
            setUserConfProperty('uiDarkMode', Boolean(value));
        },
        get saveArticleOnTag() {
            return Boolean(userConf.saveArticleOnTag);
        },
        set saveArticleOnTag(value) {
            setUserConfProperty('saveArticleOnTag', Boolean(value));
        },
        get crtScanlines() {
            return Boolean(userConf.crtScanlines);
        },
        set crtScanlines(value) {
            setUserConfProperty('crtScanlines', Boolean(value));
        },
        get glowingTitles() {
            return Boolean(userConf.glowingTitles);
        },
        set glowingTitles(value) {
            setUserConfProperty('glowingTitles', Boolean(value));
        }
    };
}