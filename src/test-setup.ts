// Runs before every spec file (angular.json `setupFiles`). The renderer-reload copy of
// the tabs (B18) lives in sessionStorage, which jsdom shares between tests.
beforeEach(() => sessionStorage.clear());
