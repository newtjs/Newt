'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..', '..');
const runtimeDir = path.join(__dirname, '..', 'runtime');
const configPath = path.join(root, 'runtime.json');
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

async function installGecko() {
  const gecko = config.gecko;
  const firefox = path.join(runtimeDir, 'vendor', 'gecko', 'bin', 'firefox');
  const marker = path.join(runtimeDir, '.installed-gecko-tag');
  if (fs.existsSync(firefox) && fs.existsSync(marker) &&
      fs.readFileSync(marker, 'utf8').trim() === gecko.tag) {
    return;
  }

  const archive = path.join(runtimeDir, `${gecko.asset}`);
  const url = releaseUrl(gecko.repo, gecko.tag, gecko.asset);
  if (!(await download(url, archive))) return;
  if (gecko.sha256 && sha256(archive) !== gecko.sha256) {
    throw new Error('[newt] Gecko runtime SHA256 mismatch');
  }
  if (!extract(archive, path.join(runtimeDir, 'vendor', 'gecko'))) {
    throw new Error('[newt] failed to extract Gecko runtime');
  }
  fs.writeFileSync(marker, gecko.tag);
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
  fs.chmodSync(binary, 0o755);
  fs.rmSync(archive, { force: true });
}

async function main() {
  if (process.env.NEWT_SKIP_DOWNLOAD === '1') {
    console.warn('[newt] NEWT_SKIP_DOWNLOAD is set, skipping runtime download');
    return;
  }
  try {
    await installGecko();
    await installCore();
  } catch (error) {
    console.warn(`[newt] postinstall warning: ${error.message}`);
  }
}

main();
