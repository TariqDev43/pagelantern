# Security

Please report security problems privately by e-mail to **hello@builtbytariq.com** (subject "Pagelantern security"). Do not open a public issue for them. We aim to answer within a few days.

Useful to know when reporting:

- The web app runs with a strict Content Security Policy (`default-src 'none'`, scripts only from its own origin) both in `serve.mjs` and in the desktop app. Books are parsed in the page; PDF and EPUB files are untrusted input.
- All network access goes through fixed allow-lists (`serve.mjs`, `desktop/app.mjs`). Bypasses of those lists, of the Host-header check in `serve.mjs`, or of the update signature checks in `desktop/` are especially welcome.
- `serve.mjs` is meant for `127.0.0.1` on your own machine, not for the public internet.
- Supported version: the latest commit on the default branch.
