#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const packageRoot = path.resolve(__dirname, '..');
const runtimeDir = process.env.NEWT_RUNTIME_DIR
  ? path.resolve(process.env.NEWT_RUNTIME_DIR)
  : path.join(packageRoot, 'runtime');
const runtimeBinary = path.join(runtimeDir, 'bin', 'newt');

function fail(message) {
  console.error(`[newt] ${message}`);
  process.exit(1);
}

async function main() {

  const devBinary = process.env.NEWT_DEV_BINARY
    ? path.resolve(process.env.NEWT_DEV_BINARY)
    : '';
  const binary = devBinary || runtimeBinary;

  if (!fs.existsSync(binary)) {
    if (devBinary) fail(`NEWT_DEV_BINARY does not exist: ${devBinary}`);
    try {
      const { ensureRuntimeInstalled } = require('../scripts/postinstall.js');
      await ensureRuntimeInstalled();
    } catch (error) {
      fail(error.message);
    }
  }

  if (!fs.existsSync(binary)) {
    fail(`native binary not found at ${binary}; set NEWT_RUNTIME_DIR or NEWT_DEV_BINARY`);
  }

  const child = spawn(binary, process.argv.slice(2), {
    stdio: 'inherit',
    windowsHide: false
  });

  let closed = false;
  child.on('close', (code, signal) => {
    closed = true;
    if (code === null) fail(`${binary} exited with signal ${signal}`);
    process.exit(code);
  });
  child.on('error', (error) => fail(error.message));

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (!closed) child.kill(signal);
    });
  }
}

main();
