'use strict';







const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.resolve(__dirname, '..');
const source = path.resolve(packageRoot, '..', '..', 'app');
const destination = path.join(packageRoot, 'app');

if (!fs.existsSync(path.join(source, 'application.ini'))) {
  process.stderr.write('[newt] sync-app: no repo app/ tree found, skipping\n');
  process.exit(0);
}

fs.rmSync(destination, { recursive: true, force: true });
fs.cpSync(source, destination, {
  recursive: true,
  filter: (src) => !src.endsWith('.bak')
});
process.stderr.write('[newt] sync-app: packages/newt/app synchronized from app/\n');
