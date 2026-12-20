# Changelog

All notable changes to Newt.js are documented in this file.

## 1.0.3

### Fixed

- The npm package now ships the launcher built on `ubuntu-22.04` (glibc 2.35
  baseline). The 1.0.2 npm tarball shipped a local Fedora build that required
  glibc 2.38, while the GitHub release artifact was correct.
- The release workflow now copies the freshly built launcher into
  `packages/newt/bin/newt-linux-x64`, verifies its glibc floor and publishes
  the npm package from that staged tree.
- `npm publish` now refuses a launcher that requires glibc newer than 2.35.

## 1.0.2

### Added

- `newt --version` / `-v` and `newt --help` / `-h` flags.
- Version is baked into the binary at build time (`NEWT_VERSION` CMake define).

### Fixed

- Rebuild launcher on `ubuntu-22.04` (glibc 2.35 baseline). The 1.0.1 build
  required glibc 2.38 and failed on Debian 12, Ubuntu 22.04, Fedora 36 and
  RHEL 9.
- `bin/cli.js`: self-heal now validates the full runtime, not just
  `runtime/bin/newt`. Missing files trigger a runtime reinstall.
- `newt init .` now merges into an existing `package.json` (adds `main`,
  `scripts.start` and the `newt` block) instead of skipping it.

## 1.0.1

### Added

- Official website at https://newt.js.org, with the `homepage` field set in `packages/newt/package.json`.

### Changed

- `newt init` now generates `main.js` and `preload.js` that use `require('@newtjs/newt')`.
- Documentation and landing page samples use `@newtjs/newt` as the canonical module path. `newt` remains a supported alias.
- The landing quick start step for `newt init` now states that it adds `main.js`, `preload.js` and `src/` and updates `package.json`.

### Fixed

- `require('newt')` and `require('@newtjs/newt')` now resolve to the same module instance.
- The preload sandbox now accepts both `newt` and `@newtjs/newt`.
