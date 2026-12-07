'use strict';

sputnik.directive('dropdown', function () {
    return {
        restrict: 'C',
        link: function ($scope, $element) {
            
            var btn = angular.element($element.children()[0]);
            
            btn.bind('click', function () {
                $element.toggleClass('dropdown--opened');
                process.nextTick(function () {
                    document.addEventListener('click', hide, false);
                });
            });
            
            function hide() {
                $element.toggleClass('dropdown--opened');
                document.removeEventListener('click', hide, false);
            }
            
            $scope.$on('$destroy', function () {
                document.removeEventListener('click', hide, false);
            });
        }
    };
});

sputnik.directive('sputnikRightClick', function ($parse) {
    return function ($scope, $element, attrs) {
        var fn = $parse(attrs.sputnikRightClick);
        $element.bind('contextmenu', function (event) {
            event.preventDefault();
            event.stopPropagation();
            $scope.$apply(function () {
                fn($scope, { $event: event });
            });
        });
    };
});