'use strict';
// Dev runner: compile with SWC then start. `node --watch-path=src scripts/dev.js` restarts on change.
const { execSync } = require('child_process');
execSync('npx swc src -d dist --strip-leading-paths --config-file .swcrc', { stdio: 'inherit', cwd: require('path').resolve(__dirname, '..') });
require('../dist/main.js');
