'use strict';

sputnik.directive('articleContent', function ($sanitize, config) {
    var cheerio = require('cheerio');
    
    function processHtml(content, articleUrl) {
        var dom = cheerio.load(String(content || ''));
        
        function flashPatch(i, elem) {
            var patchStr = '<div class="flash-patch"><a href="' + (articleUrl || '#') + '">Here should be a <strong>video</strong> (probably),<br/>click to see it in the browser.</a></div>';
            dom(elem).replaceWith(patchStr);
        }
        
        dom('object').each(flashPatch);
        dom('iframe').each(flashPatch);
        
        return dom.html();
    }
    
    return {
        restrict: 'E',
        scope: {
            article: '='
        },
        link: function ($scope, $element) {
            function renderBody(art) {
                if (!art) {
                    $element.html('');
                    return;
                }
                var html = processHtml(art.content || '', art.link);
                try {
                    html = $sanitize(html);
                } catch (err) {
                    html = 'Oops. Sorry, this article can\'t be displayed. <a href="' + (art.link || '#') + '">See it in the browser.</a>';
                }
                $element.html(html);
                
                var scrollEl = document.querySelector('.js-reader-scroll');
                if (scrollEl) {
                    scrollEl.scrollTop = 0;
                }
            }
            
            $scope.$watch('article', renderBody);
            $scope.$watch(function () { return config.streamThumbnails; }, function () {
                renderBody($scope.article);
            });
        }
    };
});