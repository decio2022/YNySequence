// Web Worker that runs the YNySequence analyzer off the main thread, so the
// walk can run at full speed (hundreds of thousands of steps per second)
// without freezing the page.  It reuses the page's own expand() from
// script.js: no expansion logic is duplicated.

// script.js touches `window` at top level (onload/onpopstate/onerror), so give
// it a minimal shim before importing it into the worker scope.
self.window = self;
self.document = { getElementById: function () { return null; } };

importScripts("script.js", "analyzer.js", "analyzer-runner.js");

// script.js installs window.onerror = alert(...); alert does not exist in a
// worker, so clear the handler.
self.onerror = null;

var engine = self.YNyAnalyzer.makeEngine(self.expand);
var runner = self.YNyRunner.makeRunner(engine, function (msg) {
  self.postMessage(msg);
});

self.onmessage = function (e) {
  runner.handle(e.data);
};
