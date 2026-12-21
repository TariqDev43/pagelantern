# Pagelantern desktop (Electron)

The web app in a window, built for Windows x64 with `electron-packager`. Books live in the app's own browser storage (IndexedDB).

- `main.mjs` + `updater.mjs` + `config.mjs`: the permanent "starter". It reads `www/pagelantern.config.json`, and only if **updates are turned on** picks the newest signed version that starts. If you change `main.mjs`, `updater.mjs` or `config.mjs`, raise `STARTER` in `updater.mjs`.
- `app.mjs`: the window, the `reader://app/` page server (strict CSP, no remote requests), the allow-listed proxies (Gutenberg, dictionary, Internet Archive and Wikisource, narrator voice files, optional cloud), the updater bridge and "Open with". `preload.cjs` exposes `window.readerApp`.
- `www/` is a generated copy of the web app (repo root) made by `node sync.mjs`; do not edit it. It is git-ignored.

## Build and test

```sh
cd desktop
npm ci                 # installs Electron (large download) and electron-packager; nothing else
npm test               # no network, no Electron needed
npm start              # runs the app (syncs nothing: run `node sync.mjs` first)
npm run build          # syncs www/ and writes dist/Reader-win32-x64/ (a Windows x64 app folder)
```

`SMOKE_EPUB=... SMOKE_PDF=... npm run smoke` drives the real app with Playwright (needs a display). The environment variables `RD_USER_DATA`, `RD_UPDATE_URL` and `RD_UPDATE_KEY` are test hooks that only work in an unpackaged run.

Note: the compiled app and its internal names still use "Reader" (`Reader.exe`, `reader://`, the signed-text prefix `reader-desktop`). They are protocol constants of already installed copies and are kept on purpose.

## Updates (off by default)

Nothing in this repository can update itself unless you give it **your own** feed and key in `pagelantern.config.json` / `pagelantern.config.local.json`:

```json
"updates": {
  "enabled": true,
  "feed": "https://raw.githubusercontent.com/OWNER/REPO/main/",
  "publicKey": "<base64 SPKI/DER of your Ed25519 public key>",
  "releases": "https://github.com/OWNER/REPO/releases"
}
```

Two kinds of update, both signed with your Ed25519 key and never silent (the app shows "Update x.y.z · size · Download", then "Restart to update"):

1. **Bundle update** (small: `app.mjs`, `preload.cjs`, `www/index.html`, `www/css`, `www/js`). `RD_SIGN_KEY=/path/to/private.pem node publish.mjs <feed folder>`.
2. **Full update** (the whole app folder, for new Electron, new `vendor/` files or a new starter): `npm run build`, then `RD_SIGN_KEY=... node publish-full.mjs <feed folder>`, upload the printed zip as the GitHub release named `full-<version>`, then publish `full.json` and `latest.json` last.

Make the key with `openssl genpkey -algorithm ed25519 -out private.pem` and keep it **out of git** and backed up: if you lose it, every installed copy needs a new full download. The public key for the config: `openssl pkey -in private.pem -pubout -outform DER | base64 -w0`.

Not verified: the full-update swap helper on a real Windows PC (unit tests and a Linux end-to-end swap pass).

## Publishing an update for copies installed before Pagelantern was open source

Those copies were started by an older starter that has the update address built in and passes no config to `app.mjs`. Keep them updating:

1. `node sync.mjs`, then prepare without any key: `node publish.mjs --unsigned <folder>` (writes the bundle and `latest.unsigned.json` with its sha256).
2. To keep an old install updating, fill the build-time slot with the old address: `PAGELANTERN_LEGACY_CONFIG=<file shaped like pagelantern.config.json> node publish.mjs ...`. The repository never contains those values (the slot is `const LEGACY_CONFIG = null;` in `app.mjs`).
3. Sign and write the feed files: `RD_SIGN_KEY=<private key> PAGELANTERN_LEGACY_CONFIG=<file> node publish.mjs <feed folder>`. The sha256 equals the one from step 1 (the bundle is reproducible; `test/publish.test.mjs` checks it).
4. Commit and push the feed folder (`bundle-<version>.json.gz` first, `latest.json` last).

The voice engine is never in a bundle. Already installed copies keep an old `www/js/kokoro-web.js` on disk, unused, until their next full download.

Kept on purpose, so that installed copies keep their books, settings and updates: `productName` "Reader" (it names the data folder), `Reader.exe`, the `reader://` address, the signed-text prefix `reader-desktop`, the full-update file name `vellum-full-<version>.zip` and release tag `full-<version>`, the storage names (`reader` IndexedDB, `reader.*` local storage, `vellum-voice`, cache `vellum-tts-v1`) and the update feed address and public key.
