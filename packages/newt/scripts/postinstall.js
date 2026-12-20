'use strict';
















const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');

const packageRoot = path.resolve(__dirname, '..');
const packagedConfig = path.join(packageRoot, 'runtime.json');
const repoConfig = path.join(packageRoot, '..', '..', 'runtime.json');
const configPath = fs.existsSync(packagedConfig) ? packagedConfig : repoConfig;
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const runtimeDir = process.env.NEWT_RUNTIME_DIR
  ? path.resolve(process.env.NEWT_RUNTIME_DIR)
  : path.join(packageRoot, 'runtime');

const INACTIVITY_MS = 60000;

function releaseUrl(repo, tag, asset) {
  return `https://github.com/${repo}/releases/download/${tag}/${asset}`;
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1);
}

async function download(url, destination, label, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let timer = null;
    let output = null;
    try {
      const controller = new AbortController();
      const arm = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => controller.abort(new Error('inactivity timeout')), INACTIVITY_MS);
      };

      arm();
      const response = await fetch(url, { signal: controller.signal });
      arm();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const total = Number(response.headers.get('content-length') || 0);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      output = fs.createWriteStream(destination);

      let received = 0;
      let lastReported = -1;
      if (response.body) {
        for await (const chunk of response.body) {
          arm();
          if (!output.write(chunk)) await once(output, 'drain');
          received += chunk.length;
          if (total) {
            const mb = Math.floor(received / (1024 * 1024));
            if (mb !== lastReported) {
              lastReported = mb;
              process.stdout.write(
                `\r[newt] Downloading ${label}: ${formatMB(received)} MB / ${formatMB(total)} MB`
              );
            }
          }
        }
      }
      clearTimeout(timer);
      if (total) {
        process.stdout.write(
          `\r[newt] Downloading ${label}: ${formatMB(received)} MB / ${formatMB(total)} MB\n`
        );
      } else {
        process.stdout.write(`\r[newt] Downloading ${label}: ${formatMB(received)} MB\n`);
      }
      await new Promise((resolve, reject) => {
        output.on('error', reject);
        output.end(resolve);
      });
      return;
    } catch (error) {
      if (timer) clearTimeout(timer);
      if (output) output.destroy();
      if (attempt === attempts) throw new Error(`could not download ${label}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

function extract(archive, destination) {
  fs.mkdirSync(destination, { recursive: true });
  const result = spawnSync('tar', [
    '-xzf', archive, '-C', destination, '--strip-components=1'
  ], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`failed to extract ${path.basename(archive)}`);
}

function validateGecko(dir) {
  const needed = ['bin/firefox', 'bin/node', 'bin/libxul.so'];
  return needed.every((name) => {
    const file = path.join(dir, name);
    try { return fs.statSync(file).isFile(); } catch (e) { return false; }
  });
}

const RUNTIME_FILES = [
  'bin/newt',
  'app/application.ini',
  'packages/newt/index.js',
  'packages/@newtjs/newt/index.js',
  'vendor/newt-runtime/bin/firefox',
  'vendor/newt-runtime/bin/node',
  'vendor/newt-runtime/bin/libxul.so'
];

function missingRuntimeFiles(root) {
  return RUNTIME_FILES.filter((name) => {
    const file = path.join(root, name);
    try { return !fs.statSync(file).isFile(); } catch (e) { return true; }
  });
}

function isRuntimeComplete(root) {
  return missingRuntimeFiles(root).length === 0;
}

function validateRuntime(root) {
  const missing = missingRuntimeFiles(root);
  if (missing.length) {
    throw new Error(`runtime is incomplete; missing: ${missing.join(', ')} (root: ${root})`);
  }
  return true;
}

function copyDir(source, destination) {
  if (!fs.existsSync(source)) return;
  fs.cpSync(source, destination, { recursive: true, force: true });
}

async function installGecko() {
  const target = path.join(runtimeDir, 'vendor', 'newt-runtime');
  if (validateGecko(target)) return;

  const gecko = config.gecko;
  if (!gecko.tag || !gecko.asset || !gecko.sha256) {
    throw new Error('runtime.json does not pin a Gecko tag, asset and SHA256');
  }

  const tmp = path.join(
    runtimeDir,
    `.install-${process.pid}-${Date.now()}`
  );
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const archive = process.env.NEWT_GECKO_ARCHIVE
      ? path.resolve(process.env.NEWT_GECKO_ARCHIVE)
      : path.join(tmp, gecko.asset);
    if (!process.env.NEWT_GECKO_ARCHIVE) {
      await download(
        releaseUrl(gecko.repo, gecko.tag, gecko.asset),
        archive,
        'Gecko runtime'
      );
    }

    const actual = sha256(archive);
    if (actual !== gecko.sha256) {
      throw new Error(
        `Gecko SHA256 mismatch: expected ${gecko.sha256}, got ${actual}`
      );
    }

    const unpacked = path.join(tmp, 'gecko');
    extract(archive, unpacked);
    if (!validateGecko(unpacked)) {
      throw new Error('Gecko archive is missing firefox, node or libxul.so');
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(unpacked, target);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function installCoreAndShell() {
  const binaryTarget = path.join(runtimeDir, 'bin', 'newt');
  if (!fs.existsSync(binaryTarget)) {
    const source = process.env.NEWT_CORE_BINARY
      ? path.resolve(process.env.NEWT_CORE_BINARY)
      : path.join(packageRoot, 'bin', 'newt-linux-x64');
    if (!fs.existsSync(source)) {
      throw new Error(
        'compatible native core is missing; set NEWT_CORE_BINARY to a built 1.0.0 launcher'
      );
    }
    fs.mkdirSync(path.dirname(binaryTarget), { recursive: true });
    fs.copyFileSync(source, binaryTarget);
    fs.chmodSync(binaryTarget, 0o755);
  }

  copyDir(path.join(packageRoot, 'app'), path.join(runtimeDir, 'app'));

  const apiTarget = path.join(runtimeDir, 'packages', 'newt');
  fs.mkdirSync(apiTarget, { recursive: true });
  // Wrapper: re-export @newtjs/newt so require('newt') and require('@newtjs/newt') share the same module instance
  fs.writeFileSync(
    path.join(apiTarget, 'index.js'),
    "// Wrapper: re-export @newtjs/newt so require('newt') and require('@newtjs/newt') resolve to the same instance\nmodule.exports = require('@newtjs/newt');\n"
  );
  for (const name of ['index.d.ts', 'package.json',
                      'runtime.json', 'LICENSE', 'NOTICE', 'GUIDE.md']) {
    const source = path.join(packageRoot, name);
    if (fs.existsSync(source)) {
      fs.copyFileSync(source, path.join(apiTarget, name));
    }
  }


  const scopedDir = path.join(runtimeDir, 'packages', '@newtjs', 'newt');
  fs.mkdirSync(scopedDir, { recursive: true });
  for (const name of ['index.js', 'index.d.ts', 'package.json',
                      'runtime.json', 'LICENSE', 'NOTICE', 'GUIDE.md']) {
    const source = path.join(packageRoot, name);
    if (fs.existsSync(source)) {
      fs.copyFileSync(source, path.join(scopedDir, name));
    }
  }
}

async function ensureRuntimeInstalled() {
  if (process.env.NEWT_SKIP_DOWNLOAD === '1') {
    console.warn('[newt] NEWT_SKIP_DOWNLOAD is set; using the existing runtime as-is');
    return false;
  }
  try {
    await installGecko();
    installCoreAndShell();
    validateRuntime(runtimeDir);
    return true;
  } catch (error) {
    throw new Error(`[newt] runtime installation failed: ${error.message}`);
  }
}

module.exports = {
  ensureRuntimeInstalled,
  isRuntimeComplete,
  validateRuntime,
  runtimeDir,
  config
};

if (require.main === module) {
  ensureRuntimeInstalled().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
