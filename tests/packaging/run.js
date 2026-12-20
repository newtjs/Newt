'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PKG = path.join(ROOT, 'packages', 'newt');
const VENDOR_GECKO = path.join(ROOT, 'vendor', 'newt-runtime');
const tmpBase = fs.existsSync('/tmp/opencode') ? '/tmp/opencode' : os.tmpdir();
const TMP = fs.mkdtempSync(path.join(tmpBase, 'newt-pack-'));
const results = [];
process.on('exit', () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
});

function check(name, fn) {
  try {
    fn();
    results.push(true);
    console.log('[PKG] PASS ' + name);
  } catch (error) {
    results.push(false);
    console.log('[PKG] FAIL ' + name + ' :: ' + error.message);
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    cwd: options.cwd || ROOT,
    env: Object.assign({}, process.env, {
      MOZ_ENABLE_WAYLAND: '0',
      GDK_BACKEND: 'x11',
      NEWT_SKIP_DOWNLOAD: options.skip === undefined ? '1' : (options.skip ? '1' : '0')
    }, options.env || {}),
    timeout: options.timeout || 120000
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    output: (result.stdout || '') + (result.stderr || '')
  };
}

function must(command, args, options, label) {
  const result = run(command, args, options);
  assert.equal(result.status, 0, `${label}: ${result.output.slice(-800)}`);
  return result;
}

function findExecutable(dir) {
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (fs.statSync(full).isFile()) {
      try {
        fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch (e) {}
    }
  }
  throw new Error('no executable found in ' + dir);
}


check('packaged app shell matches app/ (no drift)', () => {
  function collect(dir, base, out) {
    for (const entry of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      const rel = base ? base + '/' + entry : entry;
      if (entry.endsWith('.bak')) continue;
      if (fs.statSync(full).isDirectory()) collect(full, rel, out);
      else out.set(rel, fs.readFileSync(full));
    }
    return out;
  }
  const source = collect(path.join(ROOT, 'app'), '', new Map());
  const packaged = collect(path.join(PKG, 'app'), '', new Map());
  assert.deepEqual([...packaged.keys()].sort(), [...source.keys()].sort(),
                   'file lists differ');
  for (const [rel, content] of source) {
    assert.ok(content.equals(packaged.get(rel)), 'content differs: ' + rel);
  }
});


check('app and packaged app enable the default download directory', () => {
  for (const base of [path.join(ROOT, 'app'), path.join(PKG, 'app')]) {
    const prefs = fs.readFileSync(path.join(base, 'defaults', 'preferences', 'prefs.js'), 'utf8');
    assert.match(prefs, /pref\("browser\.download\.useDownloadDir",\s*true\);/);
    assert.match(prefs, /pref\("browser\.download\.folderList",\s*1\);/);
  }
});

let packed;
check('npm pack --dry-run manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
  assert.equal(manifest.version, '1.0.3');
  assert.equal(manifest.homepage, 'https://newt.js.org');
  assert.equal(manifest.publishConfig && manifest.publishConfig.access, 'public');
  assert.equal(manifest.repository && manifest.repository.type, 'git');
  assert.equal(manifest.repository && manifest.repository.url,
               'git+https://github.com/newtjs/Newt.git');
  assert.equal(manifest.repository && manifest.repository.directory, 'packages/newt');
  const result = must('npm', ['pack', '--dry-run', '--json'], { cwd: PKG }, 'npm pack --dry-run');
  packed = JSON.parse(result.stdout)[0];
  assert.equal(packed.name, '@newtjs/newt');
  assert.equal(packed.version, '1.0.3');
  const files = packed.files.map((f) => f.path);
  for (const required of [
    'bin/cli.js', 'bin/newt-linux-x64', 'scripts/postinstall.js',
    'scripts/sync-app.js', 'app/application.ini', 'index.js', 'index.d.ts',
    'GUIDE.md', 'README.md', 'runtime.json', 'LICENSE', 'NOTICE'
  ]) {
    assert.ok(files.includes(required), 'missing ' + required);
  }
  assert.ok(!files.some((f) => f.endsWith('.bak')), 'contains .bak file');
  assert.ok(!files.some((f) => /(^|\/)firefox($|\/)/.test(f)), 'contains Gecko binary');
});

let tarball;
check('npm pack real tarball contents', () => {
  const dest = path.join(TMP, 'tarballs');
  fs.mkdirSync(dest, { recursive: true });
  const result = must('npm', ['pack', '--json', '--pack-destination', dest],
                      { cwd: PKG }, 'npm pack');
  const info = JSON.parse(result.stdout)[0];
  tarball = path.join(dest, info.filename);
  assert.ok(fs.existsSync(tarball));
  const list = must('tar', ['-tzf', tarball], {}, 'tar -tzf').stdout;
  const entries = list.split(/\r?\n/).filter(Boolean);
  assert.ok(entries.includes('package/bin/newt-linux-x64'));
  assert.ok(entries.includes('package/app/application.ini'));
  assert.ok(entries.includes('package/app/defaults/preferences/prefs.js'));
  for (const required of [
    'README.md', 'LICENSE', 'NOTICE', 'GUIDE.md',
    'scripts/sync-app.js', 'scripts/postinstall.js'
  ]) {
    assert.ok(entries.includes('package/' + required), 'tarball missing ' + required);
  }
  assert.ok(!entries.some((entry) => entry.endsWith('.bak')), 'contains .bak file');
  assert.ok(!entries.some((entry) => /(^|\/)firefox($|\/)/.test(entry)),
            'contains Gecko binary');
  const packedPrefs = must('tar', ['-xOzf', tarball, 'package/app/defaults/preferences/prefs.js'],
                          {}, 'tar prefs').stdout;
  assert.match(packedPrefs, /pref\("browser\.download\.useDownloadDir",\s*true\);/);
  assert.match(packedPrefs, /pref\("browser\.download\.folderList",\s*1\);/);
  const packedReadme = must('tar', ['-xOzf', tarball, 'package/README.md'],
                            {}, 'tar README').stdout;
  assert.match(packedReadme, /\[GUIDE\.md\]\(GUIDE\.md\)/);
});


check('checksum mismatch fails explicitly', () => {
  const badRoot = path.join(TMP, 'bad-runtime');
  const badArchive = path.join(TMP, 'bad.tar.gz');
  fs.writeFileSync(badArchive, 'not a gecko archive');
  const result = run('node', ['scripts/postinstall.js'], {
    cwd: PKG,
    skip: false,
    env: { NEWT_RUNTIME_DIR: badRoot, NEWT_GECKO_ARCHIVE: badArchive }
  });
  assert.notEqual(result.status, 0);
  assert.ok(/SHA256 mismatch/.test(result.output), result.output.slice(-500));
});

check('NEWT_SKIP_DOWNLOAD is a documented exception', () => {
  const skipRoot = path.join(TMP, 'skip-runtime');
  const result = run('node', ['scripts/postinstall.js'], {
    cwd: PKG,
    skip: true,
    env: { NEWT_RUNTIME_DIR: skipRoot }
  });
  assert.equal(result.status, 0, result.output.slice(-500));
  assert.ok(!fs.existsSync(path.join(skipRoot, 'bin', 'newt')));
});


const runtimeRoot = path.join(TMP, 'runtime with spaces');
check('NEWT_RUNTIME_DIR installs a complete runtime', () => {
  fs.mkdirSync(path.join(runtimeRoot, 'vendor'), { recursive: true });
  fs.symlinkSync(VENDOR_GECKO, path.join(runtimeRoot, 'vendor', 'newt-runtime'), 'dir');
  must('node', ['scripts/postinstall.js'], {
    cwd: PKG,
    skip: false,
    env: { NEWT_RUNTIME_DIR: runtimeRoot }
  }, 'postinstall');
  const validate = require(path.join(PKG, 'scripts', 'postinstall.js'));


  for (const rel of [
    'bin/newt', 'app/application.ini', 'packages/newt/index.js',
    'packages/@newtjs/newt/index.js',
    'vendor/newt-runtime/bin/firefox', 'vendor/newt-runtime/bin/node',
    'vendor/newt-runtime/bin/libxul.so'
  ]) {
    assert.ok(fs.existsSync(path.join(runtimeRoot, rel)), 'missing ' + rel);
  }
  assert.ok(validate.config.gecko.tag === 'v161.0.1-gecko');
  assert.ok(validate.config.gecko.sha256.length === 64);
});


const installDir = path.join(TMP, 'consumer install');
const appDir = path.join(installDir, 'Mi App');
check('clean npm install from tarball', () => {
  fs.mkdirSync(installDir, { recursive: true });
  fs.writeFileSync(path.join(installDir, 'package.json'),
                   JSON.stringify({ name: 'consumer', version: '1.0.0' }) + '\n');
  const result = must('npm', ['install', '--offline', '--no-audit', '--no-fund', tarball], {
    cwd: installDir,
    skip: false,
    env: { NEWT_RUNTIME_DIR: runtimeRoot, npm_config_offline: 'true' }
  }, 'npm install');
  assert.ok(fs.existsSync(path.join(installDir, 'node_modules', '@newtjs', 'newt', 'index.js')));
});

check('newt --version, --help and no-argument help', () => {
  const bin = path.join(installDir, 'node_modules', '.bin', 'newt');
  const env = { NEWT_RUNTIME_DIR: runtimeRoot };
  const version = must(bin, ['--version'], { cwd: installDir, skip: false, env }, '--version');
  assert.equal(version.stdout.trim(), '1.0.3');
  const help = must(bin, ['--help'], { cwd: installDir, skip: false, env }, '--help');
  assert.match(help.output, /Usage:/);
  assert.ok(help.output.includes('newt init [path]'), help.output);
  const noArgs = must(bin, [], { cwd: installDir, skip: false, env }, 'no-arg help');
  assert.match(noArgs.output, /Usage:/);
});

check('newt init merges an existing package.json', () => {
  const mergeDir = path.join(TMP, 'merge app');
  fs.mkdirSync(mergeDir, { recursive: true });
  fs.writeFileSync(path.join(mergeDir, 'package.json'), JSON.stringify({
    name: 'keep-me', version: '9.9.9', license: 'MIT',
    description: 'kept', dependencies: { 'left-pad': '^1.3.0' }
  }, null, 2) + '\n');
  must(path.join(installDir, 'node_modules', '.bin', 'newt'), ['init', mergeDir], {
    cwd: installDir, skip: false,
    env: { NEWT_RUNTIME_DIR: runtimeRoot }
  }, 'newt init merge');
  const pkg = JSON.parse(fs.readFileSync(path.join(mergeDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'keep-me');
  assert.equal(pkg.version, '9.9.9');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.description, 'kept');
  assert.deepEqual(pkg.dependencies, { 'left-pad': '^1.3.0' });
  assert.equal(pkg.main, 'main.js');
  assert.equal(pkg.scripts.start, 'newt .');
  assert.equal(pkg.newt.width, 1000);
  assert.equal(pkg.newt.entry, 'src/index.html');
  assert.ok(fs.existsSync(path.join(mergeDir, 'main.js')));
});

check('cli self-heal validates the full runtime', () => {
  const brokenRoot = path.join(TMP, 'broken-runtime');
  for (const rel of [
    'bin/newt', 'app/application.ini', 'packages/newt/index.js',
    'packages/@newtjs/newt/index.js',
    'vendor/newt-runtime/bin/firefox', 'vendor/newt-runtime/bin/node',
    'vendor/newt-runtime/bin/libxul.so'
  ]) {
    const file = path.join(brokenRoot, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'stub');
  }
  fs.chmodSync(path.join(brokenRoot, 'bin', 'newt'), 0o755);
  fs.rmSync(path.join(brokenRoot, 'vendor', 'newt-runtime', 'bin', 'firefox'));
  const badArchive = path.join(TMP, 'broken-gecko.tar.gz');
  fs.writeFileSync(badArchive, 'not a gecko archive');
  const result = run(path.join(installDir, 'node_modules', '.bin', 'newt'), ['.'], {
    cwd: installDir, skip: false,
    env: { NEWT_RUNTIME_DIR: brokenRoot, NEWT_GECKO_ARCHIVE: badArchive }
  });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /SHA256 mismatch/, result.output.slice(-500));
  assert.ok(!/runtime is missing/.test(result.output), result.output.slice(-500));
});

check('newt init in a path with spaces', () => {
  const result = must(path.join(installDir, 'node_modules', '.bin', 'newt'),
                      ['init', appDir], {
    cwd: installDir, skip: false,
    env: { NEWT_RUNTIME_DIR: runtimeRoot }
  }, 'newt init');
  assert.ok(fs.existsSync(path.join(appDir, 'main.js')));
  assert.ok(fs.existsSync(path.join(appDir, 'src', 'index.html')));
  assert.ok(/1\.0\.0/.test(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')));
  const generatedMain = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
  const generatedPreload = fs.readFileSync(path.join(appDir, 'preload.js'), 'utf8');
  assert.ok(generatedMain.includes("require('@newtjs/newt')"), generatedMain);
  assert.ok(generatedPreload.includes("require('@newtjs/newt')"), generatedPreload);
});

check('both module names resolve in installed app', () => {
  fs.writeFileSync(path.join(appDir, 'main.js'), `'use strict';
const a = require('newt');
const b = require('@newtjs/newt');
console.log('[PKG] modules ' + (a.app && b.app ? 'ok' : 'bad'));
const w = new a.BrowserWindow({ title: 'Packaging Probe', width: 320, height: 240 });
w.loadFile('src/index.html');
// Real initialization signal, not a fixed delay: the launcher writes the
// Desktop Entry once the window configuration arrives. Wait for the file
// to appear in the test HOME, then quit.
const fsx = require('node:fs');
const osx = require('node:os');
const pathx = require('node:path');
const desktopDir = pathx.join(osx.homedir(), '.local', 'share', 'applications');
const started = Date.now();
const timer = setInterval(() => {
  let found = false;
  try {
    found = fsx.readdirSync(desktopDir).some((n) => n.endsWith('.desktop'));
  } catch (e) {}
  if (found || Date.now() - started > 60000) {
    clearInterval(timer);
    a.app.quit();
  }
}, 200);
`);
  const result = must(path.join(installDir, 'node_modules', '.bin', 'newt'), ['.'], {
    cwd: appDir, skip: false, timeout: 90000,
    env: { NEWT_RUNTIME_DIR: runtimeRoot, HOME: path.join(TMP, 'home-installed') }
  }, 'installed app');
  assert.ok(result.output.includes('[PKG] modules ok'), result.output.slice(-800));
});

check('newt build produces a self-contained dist', () => {
  const result = must(path.join(installDir, 'node_modules', '.bin', 'newt'),
                      ['build', appDir], {
    cwd: installDir, skip: false, timeout: 120000,
    env: { NEWT_RUNTIME_DIR: runtimeRoot }
  }, 'newt build');
  assert.ok(result.output.includes('Build ready'), result.output.slice(-500));
});

let builtBinary;
check('built app runs without repo or NEWT_RUNTIME_DIR', () => {
  const distRoot = path.join(appDir, 'dist');
  const appName = fs.readdirSync(distRoot)[0];
  builtBinary = findExecutable(path.join(distRoot, appName));
  fs.mkdirSync(path.join(TMP, 'elsewhere'), { recursive: true });
  const result = must(builtBinary, [], {
    cwd: path.join(TMP, 'elsewhere'),
    skip: false,
    timeout: 90000,
    env: { HOME: path.join(TMP, 'home-built') }
  }, 'built app');
  assert.ok(result.output.includes('[PKG] modules ok'), result.output.slice(-800));
  assert.ok(result.output.includes('Mode: Node.js'));
});

check('desktop entry is escaped and unique', () => {
  const desktopDir = path.join(TMP, 'home-built', '.local', 'share', 'applications');
  const files = fs.readdirSync(desktopDir).filter((f) => f.endsWith('.desktop'));
  assert.equal(files.length, 1, files.join(','));
  const content = fs.readFileSync(path.join(desktopDir, files[0]), 'utf8');
  assert.ok(/^Exec="[^\n]+" %u$/m.test(content), content);
  assert.ok(!/Exec=[^"]/.test(content));
  const validator = spawnSync('desktop-file-validate',
                              [path.join(desktopDir, files[0])], { encoding: 'utf8' });
  if (validator.error && validator.error.code === 'ENOENT') {
    console.log('[PKG] SKIP desktop-file-validate not installed');
  } else {
    assert.equal(validator.status, 0, validator.stderr);
  }
});

check('packaged launcher meets the glibc floor', () => {
  const result = must('node', ['scripts/check-glibc.js'], { cwd: PKG }, 'check-glibc');
  assert.match(result.output, /allowed <= GLIBC_2\.35/);
});

check('ELF dependencies have no missing libraries', () => {
  const libxul = path.join(runtimeRoot, 'vendor', 'newt-runtime', 'bin', 'libxul.so');
  const geckoBin = path.join(runtimeRoot, 'vendor', 'newt-runtime', 'bin');
  for (const file of [builtBinary, libxul]) {
    const result = spawnSync('ldd', [file], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { LD_LIBRARY_PATH: geckoBin })
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!/not found/.test(result.stdout), file + ': ' + result.stdout);
  }
});

check('no Gecko 162 or latest reference in distributed files', () => {
  const haystack = [
    'runtime.json', 'packages/newt/runtime.json', 'README.md',
    'packages/newt/GUIDE.md', 'packages/newt/package.json',
    'app/application.ini', 'CMakeLists.txt'
  ].map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
  assert.ok(!/releases\/latest/.test(haystack));
  assert.ok(!/v?162\.0/.test(haystack));
  assert.ok(/v161\.0\.1-gecko/.test(haystack));
});

const passed = results.filter(Boolean).length;
console.log(`[PKG] SUMMARY ${passed}/${results.length} PASS`);
if (passed !== results.length) process.exit(1);
