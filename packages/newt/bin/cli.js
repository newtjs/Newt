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

const INIT_NEWT_CONFIG = {
  width: 1000,
  height: 700,
  frame: true,
  icon: 'assets/icon.png',
  entry: 'src/index.html'
};

function fail(message) {
  console.error(`[newt] ${message}`);
  process.exit(1);
}

function mergeInitPackageJson(targetDir) {
  const file = path.join(targetDir, 'package.json');
  if (!fs.existsSync(file)) return;

  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.warn(`[newt] package.json is not valid JSON; leaving it unchanged (${error.message})`);
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;

  data.main = 'main.js';
  if (!data.scripts || typeof data.scripts !== 'object' || Array.isArray(data.scripts)) {
    data.scripts = {};
  }
  data.scripts.start = 'newt .';
  if (!data.newt || typeof data.newt !== 'object' || Array.isArray(data.newt)) {
    data.newt = { ...INIT_NEWT_CONFIG };
  }

  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

async function resolveBinary() {
  const devBinary = process.env.NEWT_DEV_BINARY
    ? path.resolve(process.env.NEWT_DEV_BINARY)
    : '';
  if (devBinary) {
    if (!fs.existsSync(devBinary)) fail(`NEWT_DEV_BINARY does not exist: ${devBinary}`);
    return devBinary;
  }

  const { isRuntimeComplete, ensureRuntimeInstalled } = require('../scripts/postinstall.js');
  if (isRuntimeComplete(runtimeDir)) return runtimeBinary;

  try {
    await ensureRuntimeInstalled();
  } catch (error) {
    fail(error.message);
  }

  if (!isRuntimeComplete(runtimeDir)) {
    fail(`runtime is incomplete at ${runtimeDir}; reinstall @newtjs/newt or set NEWT_RUNTIME_DIR`);
  }
  return runtimeBinary;
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === 'init') {
    const targetDir = path.resolve(args[1] || process.cwd());
    try {
      mergeInitPackageJson(targetDir);
    } catch (error) {
      fail(`could not update package.json: ${error.message}`);
    }
  }

  const binary = await resolveBinary();

  const child = spawn(binary, args, {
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
