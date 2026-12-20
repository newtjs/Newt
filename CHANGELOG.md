# Changelog

All notable changes to Newt.js are documented in this file.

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
