'use strict';

sputnik.factory('faviconsService', function ($rootScope) {
    
    var Q = require('q');
    
    function deleteFaviconIfHas(feed) {
        if (feed && feed.favicon) {
            feed.favicon = undefined;
        }
    }
    
    function updateOne(feed) {
        var deferred = Q.defer();
        
        if (!feed || (!feed.siteUrl && !feed.url) || (feed.url && feed.url.indexOf('sample://') === 0)) {
            deferred.resolve();
            return deferred.promise;
        }
        
        jQuery.ajax({
            url: '/api/favicon',
            type: 'POST',
            contentType: 'application/json',
            data: JSON.stringify({
                siteUrl: feed.siteUrl || feed.url,
                feedUrl: feed.url
            }),
            dataType: 'json'
        }).done(function (res) {
            if (res && res.faviconUrl) {
                feed.favicon = res.faviconUrl;
                $rootScope.$broadcast('faviconUpdated');
            } else {
                deleteFaviconIfHas(feed);
            }
            deferred.resolve();
        }).fail(function () {
            deferred.resolve();
        });
        
        return deferred.promise;
    }
    
    function updateMany(feeds) {
        feeds = feeds.concat();
        
        function next() {
            if (feeds.length > 0) {
                updateOne(feeds.pop()).then(next);
            }
        }
        
        next();
    }
    
    return {
        updateOne: updateOne,
        updateMany: updateMany,
        deleteFaviconIfHas: deleteFaviconIfHas
    };
    
});