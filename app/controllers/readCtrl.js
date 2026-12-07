'use strict';

function ReadCtrl($scope, $window, feedsService, articlesService, downloadService, config) {
    
    var Q = require('q');
    
    var pageIndex = 0;
    var articlesPerPage = config.articlesPerPage;
    var presentedArticles = [];
    $scope.unreadBeforeThisPage = 0;
    $scope.unreadAfterThisPage = 0;
    $scope.config = config;
    $scope.stats = articlesService.stats;
    $scope.smartView = 'all'; // 'today' | 'unread' | 'saved' | 'trash' | 'all' | 'category'
    $scope.onlyUnreadFilter = false;
    $scope.timeFilter = 'all'; // 'all' | 'week' | 'month'
    $scope.searchQuery = '';
    $scope.showTypographyMenu = false;
    $scope.selectedArticle = null;
    $scope.detailOpenInListMode = false;
    $scope.showNoteEditor = false;
    $scope.ui = { noteDraft: '' };
    $scope.contextMenu = null;
    $scope.magazineColumns = [[], [], []];
    
    var searchDebounceTimer = null;
    var lastMagColCount = 0;
    
    function safeApply() {
        if (!$scope.$$phase && !$scope.$root.$$phase) {
            $scope.$apply();
        }
    }
    
    function getActiveFeedUrls() {
        if ($scope.smartView === 'today' || $scope.smartView === 'unread' || $scope.smartView === 'saved' || $scope.smartView === 'trash' || $scope.smartView === 'all') {
            return feedsService.feeds.map(function (feed) {
                return feed.url;
            });
        }
        if ($scope.selectedCategory.type === 'feed') {
            return [$scope.selectedCategory.url];
        }
        return $scope.selectedCategory.feeds.map(function (feed) {
            return feed.url;
        });
    }
    
    function downloadFeeds() {
        if (feedsService.feeds.length === 0 || downloadService.isWorking) {
            return;
        }
        
        var hasLiveFeeds = feedsService.feeds.some(function (feed) {
            return !feed.paused && (!feed.url || feed.url.indexOf('sample://') !== 0);
        });
        if (!hasLiveFeeds) {
            showArticles();
            return;
        }
        
        downloadService.download()
        .then(showArticles,
        function (failMessage) {
            if (failMessage === 'No connection') {
                $scope.$emit('showNotification', "I couldn't load new articles. It looks like there is no internet connection.");
            }
            showArticles();
        },
        function (progress) {
            var ratio = Math.round(progress.completed / progress.total * 100);
            angular.element('.refreshing__progress-bar').css('width', ratio + '%');
        });
        
        $scope.state = 'refreshing';
        angular.element('.refreshing__progress-bar').css('width', '0%');
    }
    
    function showArticles() {
        var from = pageIndex * articlesPerPage;
        var to = from + articlesPerPage;
        
        var feedUrls = getActiveFeedUrls();
        
        var options = {};
        if ($scope.selectedTag) {
            options.tagId = $scope.selectedTag._id;
        }
        if ($scope.smartView === 'unread' || ($scope.onlyUnreadFilter && $scope.smartView !== 'trash')) {
            options.onlyUnread = true;
        }
        if ($scope.smartView === 'saved') {
            options.onlySaved = true;
        }
        if ($scope.smartView === 'trash') {
            options.onlyDeleted = true;
            options.allFeeds = true;
        }
        if ($scope.smartView === 'today') {
            options.sinceTime = Date.now() - (30 * 60 * 60 * 1000);
        } else if ($scope.timeFilter === 'week') {
            options.sinceTime = Date.now() - (7 * 24 * 60 * 60 * 1000);
        } else if ($scope.timeFilter === 'month') {
            options.sinceTime = Date.now() - (30 * 24 * 60 * 60 * 1000);
        }
        if ($scope.searchQuery && $scope.searchQuery.trim() !== '') {
            options.search = $scope.searchQuery.trim();
        }
        
        articlesService.getArticles(feedUrls, from, to, options)
        .then(function (result) {
            $scope.isPrevPage = (from > 0);
            $scope.isNextPage = (to < result.numAll);
            $scope.totalMatchingCount = result.numAll;
            
            $scope.unreadBeforeThisPage = result.unreadBefore;
            $scope.unreadAfterThisPage = result.unreadAfter;
            
            renderArticles(result.articles);
        });
    }
    
    function getMagazineColumnCount() {
        var w = $window.innerWidth || 1280;
        if (w >= 1020) { return 3; }
        if (w >= 680) { return 2; }
        return 1;
    }
    
    function estimatePinHeight(art) {
        var h = 95;
        if (config.streamThumbnails && art.thumbnail) {
            h += 190;
        }
        if (art.title) {
            h += Math.min(90, Math.ceil(art.title.length / 26) * 22);
        }
        if (config.streamExcerpts && art.excerpt) {
            h += Math.min(85, Math.ceil(art.excerpt.length / 38) * 18);
        }
        if (art.note || (art.tags && art.tags.length > 0)) {
            h += 28;
        }
        return h;
    }
    
    function rebuildMagazineColumns(articles) {
        var colCount = getMagazineColumnCount();
        lastMagColCount = colCount;
        var cols = [];
        var heights = [];
        var i;
        for (i = 0; i < colCount; i += 1) {
            cols.push([]);
            heights.push(0);
        }
        var list = articles || [];
        for (i = 0; i < list.length; i += 1) {
            var art = list[i];
            var targetCol = 0;
            if (i < colCount) {
                targetCol = i;
            } else {
                for (var c = 1; c < colCount; c += 1) {
                    if (heights[c] < heights[targetCol]) {
                        targetCol = c;
                    }
                }
            }
            cols[targetCol].push(art);
            heights[targetCol] += estimatePinHeight(art);
        }
        $scope.magazineColumns = cols;
    }
    
    function renderArticles(articles) {
        presentedArticles = articles || [];
        $scope.presentedArticles = presentedArticles;
        rebuildMagazineColumns(presentedArticles);
        $scope.state = 'articles';
        $scope.showNoteEditor = false;
        
        if (presentedArticles.length === 0) {
            $scope.selectedArticle = null;
            $scope.detailOpenInListMode = false;
        } else {
            var keep = null;
            if ($scope.selectedArticle) {
                for (var i = 0; i < presentedArticles.length; i += 1) {
                    if (presentedArticles[i].guid === $scope.selectedArticle.guid) {
                        keep = presentedArticles[i];
                        break;
                    }
                }
            }
            $scope.selectedArticle = keep || presentedArticles[0];
        }
        
        safeApply();
        
        var listEl = document.querySelector('.js-list-scroll');
        if (listEl) {
            listEl.scrollTop = 0;
        }
    }
    
    function markAllAsRead() {
        if ($scope.smartView === 'trash') {
            return;
        }
        var promises = [];
        presentedArticles.forEach(function (art) {
            if (!art.isRead) {
                promises.push(art.setIsRead(true));
            }
        });
        Q.all(promises)
        .then(function () {
            var feedUrls = getActiveFeedUrls();
            return articlesService.markAllAsReadInFeeds(feedUrls);
        })
        .then(function () {
            $scope.unreadBeforeThisPage = 0;
            $scope.unreadAfterThisPage = 0;
            if (!config.keepReadArticlesInList && ($scope.onlyUnreadFilter || $scope.smartView === 'unread')) {
                showArticles();
            } else {
                safeApply();
            }
        });
    }
    
    $scope.feedsTree = feedsService.tree;
    $scope.all = feedsService;
    $scope.presentedArticles = [];
    $scope.collapsedCategories = config.collapsedCategories;
    
    $scope.refresh = downloadFeeds;
    $scope.markAllAsRead = markAllAsRead;
    
    $scope.selectedCategory = $scope.all;
    $scope.selectCategory = function (cat) {
        $scope.selectedCategory = cat;
        $scope.smartView = (cat === $scope.all) ? 'all' : 'category';
        $scope.detailOpenInListMode = false;
        pageIndex = 0;
        if ($scope.state !== 'noFeeds' && $scope.state !== 'refreshing') {
            showArticles();
        }
    };
    
    $scope.selectSmartView = function (viewName) {
        $scope.smartView = viewName;
        if (viewName === 'today' || viewName === 'trash') {
            $scope.timeFilter = 'all';
        }
        $scope.selectedCategory = $scope.all;
        $scope.detailOpenInListMode = false;
        pageIndex = 0;
        if (viewName === 'trash') {
            $scope.state = 'articles';
            showArticles();
            return;
        }
        if ($scope.state !== 'noFeeds' && $scope.state !== 'refreshing') {
            showArticles();
        }
    };
    
    $scope.getHeaderTitle = function () {
        switch ($scope.smartView) {
            case 'today': return 'Today';
            case 'unread': return 'Unread';
            case 'saved': return 'Saved';
            case 'trash': return 'Recycle Bin';
            case 'all': return 'All';
            default: return $scope.selectedCategory ? $scope.selectedCategory.title : 'All';
        }
    };
    
    $scope.getHeaderUnreadCount = function () {
        if ($scope.smartView === 'trash') {
            return 0;
        }
        if ($scope.smartView === 'today' || $scope.smartView === 'unread' || $scope.smartView === 'saved' || $scope.smartView === 'all') {
            return $scope.stats.totalUnread || 0;
        }
        return $scope.selectedCategory ? ($scope.selectedCategory.unreadArticlesCount || 0) : 0;
    };
    
    $scope.setUnreadFilter = function (onlyUnread) {
        $scope.onlyUnreadFilter = Boolean(onlyUnread);
        pageIndex = 0;
        if ($scope.state !== 'noFeeds' && $scope.state !== 'refreshing') {
            showArticles();
        }
    };
    
    $scope.toggleTimeFilter = function (range) {
        if ($scope.timeFilter === range) {
            $scope.timeFilter = 'all';
        } else {
            $scope.timeFilter = range;
            if ($scope.smartView === 'today') {
                $scope.smartView = 'all';
            }
        }
        pageIndex = 0;
        if ($scope.state !== 'noFeeds' && $scope.state !== 'refreshing') {
            showArticles();
        }
    };
    
    $scope.setViewMode = function (mode) {
        config.streamViewMode = mode;
        $scope.detailOpenInListMode = false;
        if (mode === 'magazine') {
            rebuildMagazineColumns(presentedArticles);
        }
    };
    
    $scope.selectArticle = function (art, openDetail) {
        if (!art) { return; }
        $scope.selectedArticle = art;
        $scope.showNoteEditor = false;
        $scope.ui.noteDraft = art.note || '';
        if (openDetail || config.streamViewMode !== 'split') {
            $scope.detailOpenInListMode = true;
        }
    };
    
    $scope.closeDetailInListMode = function () {
        $scope.detailOpenInListMode = false;
    };
    
    $scope.stepArticle = function (delta) {
        if (!presentedArticles || presentedArticles.length === 0) {
            return;
        }
        var idx = presentedArticles.indexOf($scope.selectedArticle);
        if (idx === -1) {
            $scope.selectArticle(presentedArticles[0], $scope.detailOpenInListMode);
            return;
        }
        var nextIdx = idx + delta;
        if (nextIdx >= 0 && nextIdx < presentedArticles.length) {
            $scope.selectArticle(presentedArticles[nextIdx], $scope.detailOpenInListMode);
            scrollSelectedCardIntoView(presentedArticles[nextIdx]);
        } else if (delta > 0 && $scope.isNextPage) {
            $scope.nextPage();
        } else if (delta < 0 && $scope.isPrevPage) {
            $scope.prevPage();
        }
    };
    
    function scrollSelectedCardIntoView(art) {
        if (!art) { return; }
        setTimeout(function () {
            var el = document.getElementById('list-' + art.id);
            if (el && el.scrollIntoView) {
                el.scrollIntoView({ block: 'nearest' });
            }
        }, 0);
    }
    
    $scope.hasPrevArticle = function () {
        if (!presentedArticles || presentedArticles.length === 0) { return false; }
        var idx = presentedArticles.indexOf($scope.selectedArticle);
        return idx > 0 || $scope.isPrevPage;
    };
    
    $scope.hasNextArticle = function () {
        if (!presentedArticles || presentedArticles.length === 0) { return false; }
        var idx = presentedArticles.indexOf($scope.selectedArticle);
        return (idx >= 0 && idx < presentedArticles.length - 1) || $scope.isNextPage;
    };
    
    $scope.toggleRead = function (art, evt) {
        if (evt) { evt.stopPropagation(); }
        if (!art) { return; }
        art.setIsRead(!art.isRead).then(function () {
            if (!config.keepReadArticlesInList && ($scope.onlyUnreadFilter || $scope.smartView === 'unread') && art.isRead) {
                removeArticleFromList(art);
            }
            safeApply();
        });
    };
    
    $scope.toggleSave = function (art, evt) {
        if (evt) { evt.stopPropagation(); }
        if (!art) { return; }
        art.setIsSaved(!art.isSaved).then(function () {
            $scope.$emit('showNotification', art.isSaved ? 'Article saved.' : 'Removed from saved.');
            if ($scope.smartView === 'saved' && !art.isSaved) {
                removeArticleFromList(art);
            }
            safeApply();
        });
    };
    
    function removeArticleFromList(art) {
        var idx = presentedArticles.indexOf(art);
        if (idx === -1) { return; }
        presentedArticles.splice(idx, 1);
        rebuildMagazineColumns(presentedArticles);
        $scope.totalMatchingCount = Math.max(0, ($scope.totalMatchingCount || 1) - 1);
        if ($scope.selectedArticle === art) {
            if (presentedArticles.length > 0) {
                var nextIdx = Math.min(idx, presentedArticles.length - 1);
                $scope.selectedArticle = presentedArticles[nextIdx];
            } else {
                $scope.selectedArticle = null;
                $scope.detailOpenInListMode = false;
            }
        }
    }
    
    $scope.deleteArticle = function (art, evt) {
        if (evt) { evt.stopPropagation(); }
        if (!art) { return; }
        art.setIsDeleted(true).then(function () {
            removeArticleFromList(art);
            $scope.$emit('showNotification', 'Moved to Recycle Bin (auto-emptied in 7 days).');
            safeApply();
        });
    };
    
    $scope.restoreArticle = function (art, evt) {
        if (evt) { evt.stopPropagation(); }
        if (!art) { return; }
        art.setIsDeleted(false).then(function () {
            removeArticleFromList(art);
            $scope.$emit('showNotification', 'Article restored from Recycle Bin.');
            safeApply();
        });
    };
    
    $scope.deleteArticleForever = function (art, evt) {
        if (evt) { evt.stopPropagation(); }
        if (!art) { return; }
        art.deleteForever().then(function () {
            removeArticleFromList(art);
            $scope.$emit('showNotification', 'Article permanently deleted.');
            safeApply();
        });
    };
    
    $scope.emptyTrashNow = function () {
        articlesService.emptyTrash().then(function () {
            presentedArticles = [];
            $scope.presentedArticles = [];
            $scope.selectedArticle = null;
            $scope.detailOpenInListMode = false;
            $scope.totalMatchingCount = 0;
            $scope.$emit('showNotification', 'Recycle Bin emptied.');
            safeApply();
        });
    };
    
    $scope.toggleNoteEditor = function (art) {
        if (!art) { return; }
        $scope.ui.noteDraft = art.note || '';
        $scope.showNoteEditor = !$scope.showNoteEditor;
        if ($scope.showNoteEditor) {
            setTimeout(function () {
                var input = document.querySelector('.js-note-input');
                if (input) { input.focus(); }
            }, 0);
        }
    };
    
    $scope.saveArticleNote = function (art) {
        if (!art) { return; }
        art.saveNote($scope.ui.noteDraft).then(function () {
            $scope.showNoteEditor = false;
            $scope.$emit('showNotification', art.note ? 'Marginal note saved.' : 'Note cleared.');
            safeApply();
        });
    };
    
    $scope.clearArticleNote = function (art) {
        if (!art) { return; }
        $scope.ui.noteDraft = '';
        art.saveNote('').then(function () {
            $scope.showNoteEditor = false;
            $scope.$emit('showNotification', 'Note cleared.');
            safeApply();
        });
    };
    
    $scope.openTagMenu = function (art, evt) {
        if (!art || !evt) { return; }
        evt.stopPropagation();
        $scope.$emit('showPickTagMenu', art, evt.target);
    };
    
    $scope.copyArticleLink = function (art) {
        if (!art || !art.link) { return; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(art.link).catch(function () {});
        } else {
            var ta = document.createElement('textarea');
            ta.value = art.link;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (e) {}
            document.body.removeChild(ta);
        }
        $scope.$emit('showNotification', 'Link copied to clipboard.');
    };
    
    $scope.onSearchChange = function () {
        if (searchDebounceTimer) {
            clearTimeout(searchDebounceTimer);
        }
        searchDebounceTimer = setTimeout(function () {
            pageIndex = 0;
            if ($scope.state !== 'noFeeds' && $scope.state !== 'refreshing') {
                showArticles();
            }
        }, 160);
    };
    
    $scope.clearSearch = function () {
        $scope.searchQuery = '';
        pageIndex = 0;
        if ($scope.state !== 'noFeeds' && $scope.state !== 'refreshing') {
            showArticles();
        }
    };
    
    $scope.toggleCategoryCollapse = function (cat, evt) {
        if (evt) {
            evt.stopPropagation();
        }
        var map = angular.copy(config.collapsedCategories || {});
        map[cat.title] = !map[cat.title];
        config.collapsedCategories = map;
        $scope.collapsedCategories = map;
    };
    
    //-----------------------------------------------------
    // Folder & Feed Context Menu (Right-click on Folder or Feed)
    //-----------------------------------------------------
    
    function getContextTargetFeeds(target) {
        if (!target) { return []; }
        if (target.type === 'feed') {
            return [target];
        }
        if (target.type === 'category' && Array.isArray(target.feeds)) {
            return target.feeds;
        }
        return [];
    }
    
    $scope.openContextMenu = function (target, evt) {
        if (!target || (target.type !== 'category' && target.type !== 'feed')) {
            return;
        }
        $scope.showTypographyMenu = false;
        var winW = $window.innerWidth || 1000;
        var winH = $window.innerHeight || 700;
        var x = Math.min(evt.clientX, winW - 230);
        var y = Math.min(evt.clientY, winH - 250);
        $scope.contextMenu = {
            target: target,
            x: Math.max(8, x),
            y: Math.max(8, y)
        };
    };
    
    $scope.closeContextMenu = function () {
        $scope.contextMenu = null;
    };
    
    $scope.updateTargetNow = function (target) {
        $scope.contextMenu = null;
        var feeds = getContextTargetFeeds(target);
        if (feeds.length === 0) { return; }
        var urls = feeds.map(function (f) { return f.url; });
        var hasLive = feeds.some(function (f) {
            return !f.paused && f.url && f.url.indexOf('sample://') !== 0;
        });
        if (!hasLive) {
            $scope.$emit('showNotification', 'Updated "' + target.title + '".');
            showArticles();
            return;
        }
        $scope.$emit('showNotification', 'Updating "' + target.title + '"...');
        downloadService.downloadFeedsSubset(urls).then(function () {
            $scope.$emit('showNotification', 'Updated "' + target.title + '".');
            showArticles();
        }, function () {
            $scope.$emit('showNotification', 'Could not update some feeds in "' + target.title + '".');
            showArticles();
        });
    };
    
    $scope.cleanTargetArticles = function (target, olderThanMs) {
        $scope.contextMenu = null;
        var feeds = getContextTargetFeeds(target);
        if (feeds.length === 0) { return; }
        var urls = feeds.map(function (f) { return f.url; });
        var cutoffTime = typeof olderThanMs === 'number' ? (Date.now() - olderThanMs) : undefined;
        articlesService.cleanArticlesInFeeds(urls, cutoffTime).then(function (res) {
            var label = 'all articles';
            if (olderThanMs === 48 * 3600 * 1000) { label = 'articles older than 48h'; }
            else if (olderThanMs === 7 * 24 * 3600 * 1000) { label = 'articles older than 7d'; }
            else if (olderThanMs === 30 * 24 * 3600 * 1000) { label = 'articles older than 30d'; }
            if (res && res.cleanedCount === 0) {
                $scope.$emit('showNotification', 'No matching articles to clean in "' + target.title + '".');
            } else {
                $scope.$emit('showNotification', 'Moved ' + label + ' from "' + target.title + '" to Recycle Bin.');
            }
            showArticles();
        });
    };
    
    $scope.customSurfaceBgPalette = [
        { name: 'Warm Cream', hex: '#fbf7ee', dark: false },
        { name: 'Soft Sage', hex: '#edf3ee', dark: false },
        { name: 'Mist Blue', hex: '#edf2f7', dark: false },
        { name: 'Oatmeal', hex: '#eee5d1', dark: false },
        { name: 'Slate Charcoal', hex: '#23272e', dark: true },
        { name: 'Deep Espresso', hex: '#211c19', dark: true }
    ];
    $scope.customSurfaceFgPalette = [
        { name: 'Charcoal Ink', hex: '#1f1d1b', forDarkBg: false },
        { name: 'Warm Umber', hex: '#3c2f26', forDarkBg: false },
        { name: 'Pine Ink', hex: '#203329', forDarkBg: false },
        { name: 'Soft Silver', hex: '#d8dee9', forDarkBg: true },
        { name: 'Warm Ivory', hex: '#e8dfc8', forDarkBg: true }
    ];
    
    function hexToRgb(hex) {
        var clean = String(hex || '').replace('#', '');
        if (clean.length === 3) {
            clean = clean.charAt(0) + clean.charAt(0) + clean.charAt(1) + clean.charAt(1) + clean.charAt(2) + clean.charAt(2);
        }
        var num = parseInt(clean, 16);
        if (isNaN(num)) { return { r: 243, g: 239, b: 230 }; }
        return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
    }
    
    function mixHex(hexA, hexB, weightB) {
        var a = hexToRgb(hexA);
        var b = hexToRgb(hexB);
        var w = Math.max(0, Math.min(1, weightB));
        var r = Math.round(a.r * (1 - w) + b.r * w);
        var g = Math.round(a.g * (1 - w) + b.g * w);
        var bl = Math.round(a.b * (1 - w) + b.b * w);
        return 'rgb(' + r + ', ' + g + ', ' + bl + ')';
    }
    
    function isDarkHex(hex) {
        var c = hexToRgb(hex);
        var lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
        return lum < 0.5;
    }
    
    $scope.setCustomSurfaceBg = function (item) {
        if (!item) { return; }
        config.readingSurface = 'custom';
        config.customSurfaceBg = item.hex;
        var fgDarkBg = !isDarkHex(config.customSurfaceFg);
        if (item.dark && !fgDarkBg) {
            config.customSurfaceFg = item.hex === '#211c19' ? '#e8dfc8' : '#d8dee9';
        } else if (!item.dark && fgDarkBg) {
            config.customSurfaceFg = '#1f1d1b';
        }
    };
    
    $scope.setCustomSurfaceFg = function (item) {
        if (!item) { return; }
        config.readingSurface = 'custom';
        config.customSurfaceFg = item.hex;
        var bgIsDark = isDarkHex(config.customSurfaceBg);
        if (item.forDarkBg && !bgIsDark) {
            config.customSurfaceBg = '#23272e';
        } else if (!item.forDarkBg && bgIsDark) {
            config.customSurfaceBg = '#fbf7ee';
        }
    };
    
    $scope.getReaderSurfaceStyle = function () {
        if (config.readingSurface !== 'custom') {
            return null;
        }
        var bg = config.customSurfaceBg || '#fbf7ee';
        var fg = config.customSurfaceFg || '#1f1d1b';
        var dark = isDarkHex(bg);
        return {
            '--custom-bg': bg,
            '--custom-fg': fg,
            '--custom-card-bg': dark ? mixHex(bg, '#ffffff', 0.05) : mixHex(bg, '#ffffff', 0.55),
            '--custom-muted': mixHex(fg, bg, 0.38),
            '--custom-border': dark ? mixHex(bg, '#ffffff', 0.14) : mixHex(bg, '#000000', 0.13),
            '--custom-hover': dark ? mixHex(bg, '#ffffff', 0.08) : mixHex(bg, '#000000', 0.05),
            '--custom-selected': dark ? mixHex(bg, '#ffffff', 0.12) : mixHex(bg, fg, 0.09),
            '--custom-input-bg': dark ? mixHex(bg, '#000000', 0.18) : mixHex(bg, '#ffffff', 0.45),
            '--custom-accent': dark ? '#6ec4c0' : '#1a93a0',
            '--custom-read-fg': mixHex(fg, bg, 0.48)
        };
    };
    
    $scope.toggleTypographyMenu = function (evt) {
        if (evt) {
            evt.stopPropagation();
        }
        $scope.contextMenu = null;
        $scope.showTypographyMenu = !$scope.showTypographyMenu;
    };
    
    $scope.loadSampleLibrary = function () {
        $scope.state = 'refreshing';
        articlesService.loadSampleLibrary()
        .then(function () {
            $scope.feedsTree = feedsService.tree;
            $scope.selectedCategory = $scope.all;
            $scope.smartView = 'all';
            $scope.detailOpenInListMode = false;
            pageIndex = 0;
            showArticles();
            $scope.$emit('showNotification', 'Sample library loaded.');
        });
    };
    
    $scope.onTagSelected = function () {
        pageIndex = 0;
        showArticles();
    };
    
    $scope.prevPage = function () {
        if ($scope.isPrevPage) {
            pageIndex -= 1;
            showArticles();
        }
    };
    
    $scope.nextPage = function () {
        if ($scope.isNextPage) {
            pageIndex += 1;
            showArticles();
        }
    };
    
    $scope.$on('articleReadStateChanged', function () {
        safeApply();
    });
    
    $scope.$on('articleSaveStateChanged', function () {
        safeApply();
    });
    
    $scope.$on('articleDeleteStateChanged', function () {
        safeApply();
    });
    
    $scope.$on('articleNoteChanged', function () {
        safeApply();
    });
    
    $scope.$on('articleTagsChanged', function () {
        safeApply();
    });
    
    $scope.$on('statsUpdated', function () {
        safeApply();
    });
    
    $scope.$on('unreadArticlesRecounted', function () {
        safeApply();
    });
    
    function closePopoversOnOutsideClick(evt) {
        var changed = false;
        var target = evt.target;
        var insideTypography = false;
        var insideFolderMenu = false;
        while (target) {
            if (target.classList) {
                if (target.classList.contains('reading-prefs-popover') || target.classList.contains('js-typography-btn')) {
                    insideTypography = true;
                }
                if (target.classList.contains('folder-context-menu')) {
                    insideFolderMenu = true;
                }
            }
            target = target.parentElement;
        }
        if ($scope.showTypographyMenu && !insideTypography) {
            $scope.showTypographyMenu = false;
            changed = true;
        }
        if ($scope.contextMenu && !insideFolderMenu) {
            $scope.contextMenu = null;
            changed = true;
        }
        if (changed) {
            safeApply();
        }
    }
    document.addEventListener('click', closePopoversOnOutsideClick, false);
    
    //-----------------------------------------------------
    // Initial actions
    //-----------------------------------------------------
    
    if (feedsService.feeds.length === 0) {
        $scope.state = 'noFeeds';
    } else if (($scope.$parent.lastSignificantEvent === 'appJustStarted' && config.autoUpdateOnStartup) ||
               $scope.$parent.lastSignificantEvent === 'feedAdded' ||
               $scope.$parent.lastSignificantEvent === 'feedsImported') {
        downloadFeeds();
        $scope.$parent.lastSignificantEvent = null;
    } else {
        $scope.$parent.lastSignificantEvent = null;
        showArticles();
    }
    
    //-----------------------------------------------------
    // Tags menu
    //-----------------------------------------------------
    
    $scope.showPickTagMenuData = null;
    
    $scope.$on('showPickTagMenu', function (evt, article, clickedElement) {
        $scope.showPickTagMenuData = {
            article: article,
            clickedElement: clickedElement
        };
        safeApply();
    });
    
    $scope.$on('hidePickTagMenu', function () {
        $scope.showPickTagMenuData = null;
        safeApply();
    });
    
    //-----------------------------------------------------
    // Key bindings
    //-----------------------------------------------------
    
    function isTypingInField() {
        var tag = document.activeElement && document.activeElement.tagName
            ? document.activeElement.tagName.toLowerCase()
            : '';
        return tag === 'input' || tag === 'textarea' || tag === 'select';
    }
    
    function scrollReaderBy(delta) {
        var el = document.querySelector('.js-reader-scroll') || document.querySelector('.js-list-scroll');
        if (el) {
            el.scrollTop += delta;
        }
    }
    
    function markCurrentAsReadAndAdvance() {
        var art = $scope.selectedArticle;
        if (!art || $scope.smartView === 'trash') {
            return;
        }
        art.setIsRead(true).then(function () {
            var idx = presentedArticles.indexOf(art);
            var nextUnread = null;
            for (var i = idx + 1; i < presentedArticles.length; i += 1) {
                if (!presentedArticles[i].isRead) {
                    nextUnread = presentedArticles[i];
                    break;
                }
            }
            if (!nextUnread) {
                for (var j = 0; j < idx; j += 1) {
                    if (!presentedArticles[j].isRead) {
                        nextUnread = presentedArticles[j];
                        break;
                    }
                }
            }
            if (!config.keepReadArticlesInList && ($scope.onlyUnreadFilter || $scope.smartView === 'unread')) {
                removeArticleFromList(art);
            } else if (nextUnread) {
                $scope.selectArticle(nextUnread, $scope.detailOpenInListMode);
                scrollSelectedCardIntoView(nextUnread);
            }
            safeApply();
        });
    }
    
    function keyDownBindings(event) {
        if (event.keyCode === 191 && !isTypingInField()) { // '/'
            event.preventDefault();
            var searchEl = document.querySelector('.js-search-input');
            if (searchEl) { searchEl.focus(); }
            return;
        }
        if (event.keyCode === 27) { // Esc
            if (isTypingInField() && document.activeElement.classList.contains('js-search-input')) {
                document.activeElement.blur();
            } else if ($scope.contextMenu || $scope.showTypographyMenu || $scope.detailOpenInListMode) {
                $scope.contextMenu = null;
                $scope.showTypographyMenu = false;
                if ($scope.detailOpenInListMode && config.streamViewMode !== 'split') {
                    $scope.detailOpenInListMode = false;
                }
                safeApply();
            }
            return;
        }
        if ($scope.state !== 'articles' || isTypingInField()) {
            return;
        }
        switch (event.keyCode) {
            case 38: // up
                scrollReaderBy(-140);
                event.preventDefault();
                break;
            case 40: // down
                scrollReaderBy(140);
                event.preventDefault();
                break;
            case 32: // space
                event.preventDefault();
                break;
        }
    }
    
    function keyUpBindings(event) {
        if ($scope.state !== 'articles' || isTypingInField()) {
            return;
        }
        switch (event.keyCode) {
            case 37: // left
                if (event.ctrlKey) {
                    $scope.prevPage();
                } else {
                    $scope.stepArticle(-1);
                }
                safeApply();
                event.preventDefault();
                break;
            case 39: // right
                if (event.ctrlKey) {
                    $scope.nextPage();
                } else {
                    $scope.stepArticle(1);
                }
                safeApply();
                event.preventDefault();
                break;
            case 32: // space
                markCurrentAsReadAndAdvance();
                event.preventDefault();
                break;
            case 13: // enter
                markAllAsRead();
                event.preventDefault();
                break;
            case 83: // 's'
                if ($scope.selectedArticle) {
                    $scope.toggleSave($scope.selectedArticle);
                }
                break;
            case 78: // 'n'
                if ($scope.selectedArticle) {
                    $scope.toggleNoteEditor($scope.selectedArticle);
                    safeApply();
                }
                break;
        }
    }
    
    function handleWindowResize() {
        var newColCount = getMagazineColumnCount();
        if (newColCount !== lastMagColCount && config.streamViewMode === 'magazine') {
            rebuildMagazineColumns(presentedArticles);
            safeApply();
        }
    }
    
    document.addEventListener('keydown', keyDownBindings, false);
    document.addEventListener('keyup', keyUpBindings, false);
    $window.addEventListener('resize', handleWindowResize, false);
    
    $scope.$on('$destroy', function () {
        document.removeEventListener('keydown', keyDownBindings, false);
        document.removeEventListener('keyup', keyUpBindings, false);
        document.removeEventListener('click', closePopoversOnOutsideClick, false);
        $window.removeEventListener('resize', handleWindowResize, false);
    });
}