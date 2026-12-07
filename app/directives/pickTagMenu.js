'use strict';

sputnik.directive('pickTagMenu', function ($rootScope) {
    return {
        restrict: 'E',
        replace: true,
        templateUrl: './views/directives/pickTagMenu.html',
        scope: true,
        link: function ($scope, $element) {
            
            var article = $scope.showPickTagMenuData.article;
            var clickedElement = $scope.showPickTagMenuData.clickedElement;
            
            function hide() {
                document.removeEventListener('click', hide, false);
                $scope.$emit('hidePickTagMenu');
            }
            
            process.nextTick(function () {
                document.addEventListener('click', hide, false);
            });
            
            // prevent clicks inside this menu to close the menu itself
            $element.click(function (evt) {
                evt.stopPropagation();
            });
            
            $scope.toggleTag = function (tagId) {
                article.toggleTag(tagId)
                .then(hide);
            };
            
            $scope.addNewTag = function () {
                if (!$scope.newTagName || $scope.newTagName === '') {
                    return;
                }
                article.addNewTag($scope.newTagName)
                .then(function () {
                    $scope.newTagName = '';
                    hide();
                });
            };
            
            $scope.articleHasTag = function (tag) {
                for (var i = 0; i < article.tags.length; i += 1) {
                    if (article.tags[i]._id === tag._id) {
                        return true;
                    }
                }
                return false;
            };
            
            
            // calculate position relative to clicked button
            setTimeout(function () {
                if (clickedElement && clickedElement.getBoundingClientRect) {
                    var rect = clickedElement.getBoundingClientRect();
                    var menuW = $element.outerWidth() || 220;
                    var menuH = $element.outerHeight() || 180;
                    var winW = window.innerWidth || 1000;
                    var winH = window.innerHeight || 700;
                    var left = Math.min(rect.left, winW - menuW - 12);
                    var top = (rect.bottom + menuH + 12 <= winH)
                        ? (rect.bottom + 6)
                        : Math.max(8, rect.top - menuH - 6);
                    $element.css({
                        position: 'fixed',
                        left: Math.max(8, left) + 'px',
                        top: top + 'px',
                        zIndex: 120
                    });
                }
            }, 1);
            
        }
    };
});