# Third-party notices

This internal desktop workbench redistributes a pinned Node.js runtime, a
private CPython runtime, exact npm packages, exact Python wheels, and the
Playwright-managed Chromium build.

The machine-verifiable inventory is:

- `toolchain.lock.json` for versions, artifact paths and hashes;
- `package-lock.json` for npm package integrity;
- `workers/psd-indexer/requirements.lock` for Python wheel hashes;
- `vendor/licenses/manifest.json` for archived license texts;
- `third-party-reference-ledger.json` for read-only design references and
  adopted content.

Files listed as `design-only` or `rejected` in the reference ledger are not
runtime dependencies and are not redistributed as product code.
