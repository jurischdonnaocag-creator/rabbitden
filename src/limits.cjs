'use strict';
// The only place that defines import limits; download, parsing and messages all use it.
module.exports = Object.freeze({ MAX_BYTES: 4 * 1024 * 1024, MAX_NODES: 2000, MAX_RULES: 2000, MAX_REDIRECTS: 3, DOWNLOAD_TIMEOUT_MS: 20000 });
