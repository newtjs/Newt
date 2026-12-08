'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const packagedConfig = path.join(__dirname, '..', 'runtime.json');
const repoConfig = path.join(__dirname, '..', '..', '..', 'runtime.json');
const configPath = fs.existsSync(packagedConfig) ? packagedConfig : repoConfig;
const runtimeDir = path.join(__dirname, '..', 'runtime');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

function releaseUrl(repo, tag, asset) {
  return `https://github.com/${repo}/releases/download/${tag}/${asset}`;
}

async function download(url, destination, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (response.status === 404) {
        console.warn(`[newt] release asset not published yet: ${url}`);
        return false;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, buffer);
      return true;
    } catch (error) {
      console.warn(`[newt] download attempt ${attempt} failed: ${error.message}`);
      if (attempt === attempts) return false;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  return false;
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function extract(archive, destination) {
  fs.mkdirSync(destination, { recursive: true });
  const result = spawnSync('tar', [
    '-xzf', archive,
    '-C', destination,
    '--strip-components=1'
  ], { stdio: 'inherit' });
  return result.status === 0;
}

async function installRuntime() {
  const runtime = config.gecko;
  const target = path.join(runtimeDir, 'vendor', 'newt-runtime');
  const firefox = path.join(target, 'bin', 'firefox');
  const node = path.join(target, 'bin', 'node');
  const marker = path.join(runtimeDir, '.installed-runtime-tag');

  if (fs.existsSync(firefox) && fs.existsSync(node) &&
      fs.existsSync(marker) &&
      fs.readFileSync(marker, 'utf8').trim() === runtime.tag) {
    return;
  }

  const archive = path.join(runtimeDir, runtime.asset);
  const urls = [
    releaseUrl(runtime.repo, runtime.tag, runtime.asset),
    releaseUrl(runtime.repo, runtime.tag, 'newt-gecko-linux-x64.tar.gz')
  ];
  let downloaded = false;
  for (const url of urls) {
    if (await download(url, archive)) { downloaded = true; break; }
  }
  if (!downloaded) return;

  if (runtime.sha256 && sha256(archive) !== runtime.sha256) {
    throw new Error('[newt] runtime SHA256 mismatch');
  }
  if (!extract(archive, target)) {
    throw new Error('[newt] failed to extract runtime');
  }
  fs.chmodSync(node, 0o755);
  if (fs.existsSync(firefox)) fs.chmodSync(firefox, 0o755);
  fs.writeFileSync(marker, runtime.tag);
  fs.rmSync(archive, { force: true });
}

async function installCore() {
  const core = config.core;
  const binary = path.join(runtimeDir, 'bin', 'newt');
  if (fs.existsSync(binary)) return;

  const archive = path.join(runtimeDir, core.asset);
  const url = `https://github.com/${core.repo}/releases/latest/download/${core.asset}`;
  if (!(await download(url, archive))) return;
  if (!extract(archive, runtimeDir)) {
    throw new Error('[newt] failed to extract core runtime');
  }
  const extractedBinary = path.join(runtimeDir, 'newt');
  if (fs.existsSync(extractedBinary) && !fs.existsSync(binary)) {
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.renameSync(extractedBinary, binary);
  }
  fs.chmodSync(binary, 0o755);
  fs.rmSync(archive, { force: true });
}

async function ensureRuntimeInstalled() {
  if (process.env.NEWT_SKIP_DOWNLOAD === '1') {
    console.warn('[newt] NEWT_SKIP_DOWNLOAD is set, skipping runtime download');
    return;
  }
  try {
    await installRuntime();
    await installCore();
  } catch (error) {
    console.warn(`[newt] runtime install warning: ${error.message}`);
  }
}

module.exports = { ensureRuntimeInstalled };

if (require.main === module) ensureRuntimeInstalled();
