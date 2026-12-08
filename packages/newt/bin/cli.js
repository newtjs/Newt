#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..', '..');
const localBinary = path.join(root, 'build', 'newt');
const runtimeBinary = path.join(__dirname, '..', 'runtime', 'bin', 'newt');
const runtimeFirefox = path.join(__dirname, '..', 'runtime', 'vendor',
                                 'newt-runtime', 'bin', 'firefox');

async function main() {
  if (!fs.existsSync(localBinary) &&
      (!fs.existsSync(runtimeBinary) || !fs.existsSync(runtimeFirefox))) {
    console.warn('[newt] runtime missing, installing it now');
    const { ensureRuntimeInstalled } = require('../scripts/postinstall.js');
    await ensureRuntimeInstalled();
  }

  const candidates = [localBinary, runtimeBinary];
  const binary = candidates.find((candidate) => fs.existsSync(candidate));
  if (!binary) {
    console.error('[newt] native binary not found; install the runtime or set NEWT_SKIP_DOWNLOAD=0');
    process.exit(1);
  }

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
}

main();
