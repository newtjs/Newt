'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MAX_GLIBC = '2.35';
const MAX_GLIBCXX = '3.4.30';
const binary = path.join(__dirname, '..', 'bin', 'newt-linux-x64');

function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function maxVersion(output, prefix) {
  const pattern = new RegExp(`${prefix}_([0-9]+(?:\\.[0-9]+)*)`, 'g');
  const versions = [...output.matchAll(pattern)].map((match) => match[1]);
  versions.sort(compareVersions);
  return versions[versions.length - 1] || '';
}

if (!fs.existsSync(binary)) {
  console.error(`[newt] missing ${binary}`);
  process.exit(1);
}

let symbols;
try {
  symbols = execFileSync('objdump', ['-T', binary], { encoding: 'utf8' });
} catch (error) {
  console.error('[newt] cannot inspect bin/newt-linux-x64; install binutils (objdump)');
  process.exit(1);
}

const glibc = maxVersion(symbols, 'GLIBC');
const glibcxx = maxVersion(symbols, 'GLIBCXX');
if (!glibc || !glibcxx) {
  console.error('[newt] could not determine the GLIBC requirements of bin/newt-linux-x64');
  process.exit(1);
}

if (compareVersions(glibc, MAX_GLIBC) > 0 || compareVersions(glibcxx, MAX_GLIBCXX) > 0) {
  console.error(`[newt] bin/newt-linux-x64 requires GLIBC_${glibc} / GLIBCXX_${glibcxx}`);
  console.error(`[newt] maximum allowed is GLIBC_${MAX_GLIBC} / GLIBCXX_${MAX_GLIBCXX}`);
  console.error('[newt] rebuild the launcher on Ubuntu 22.04 before publishing');
  process.exit(1);
}

console.log(
  `[newt] launcher GLIBC_${glibc} / GLIBCXX_${glibcxx} ` +
  `(allowed <= GLIBC_${MAX_GLIBC} / GLIBCXX_${MAX_GLIBCXX})`
);
