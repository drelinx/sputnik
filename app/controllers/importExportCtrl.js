'use strict';

function ImportExportCtrl($scope, $location, feedsService) {
    
    $scope.state = 'waitingForUser';
    
    $scope.exportVisible = (feedsService.feeds.length > 0);
    
    $scope.openImportDialog = function () {
        angular.element('#selectedOpmlPath').trigger('click');
    };
    
    angular.element('#selectedOpmlPath').change(function () {
        var inputEl = this;
        var file = inputEl.files && inputEl.files[0];
        if (!file) {
            return;
        }
        var reader = new FileReader();
        reader.onload = function (evt) {
            var opmlFileContent = evt.target.result;
            inputEl.value = '';
            $scope.$apply(function () {
                if (feedsService.isValidOpml(opmlFileContent)) {
                    feedsService.importOpml(opmlFileContent);
                    $location.path('/');
                } else {
                    $scope.state = 'importFileInvalid';
                }
            });
        };
        reader.readAsText(file, 'utf-8');
    });
    
    $scope.openExportDialog = function () {
        var opmlData = feedsService.exportOpml();
        var blob = new Blob([opmlData], { type: 'application/xml;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'sputnik-feeds.opml.xml';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 1000);
        $scope.state = 'exportDone';
    };
    
}