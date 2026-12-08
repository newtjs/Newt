#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..', '..');
const candidates = [
  path.join(root, 'build', 'newt'),
  path.join(__dirname, '..', 'runtime', 'bin', 'newt')
];
const binary = candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];

const child = spawn(binary, process.argv.slice(2), {
  stdio: 'inherit',
  windowsHide: false
});

let closed = false;
child.on('close', (code, signal) => {
  closed = true;
  if (code === null) {
    console.error(`${binary} exited with signal ${signal}`);
    process.exit(1);
  }
  process.exit(code);
});

child.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!closed) child.kill(signal);
  });
}
