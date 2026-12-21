# Contributing

Thanks for helping. Keep it small and boring:

1. **Open an issue first** for anything bigger than a bug fix, so we agree before you spend time.
2. **No build step, no dependencies** in the web app (`index.html`, `css/`, `js/`). Please keep it that way.
3. Run `npm test`, `cd desktop && npm test`, and `npm run scan` before a pull request. For visible changes also run `npm run e2e` (see the README) and look at the screenshots it writes, at desktop and 360 px width, in light and dark.
4. **Network rules are security rules.** The allow-lists in `serve.mjs` and `desktop/app.mjs` (`GB-CORE`, `DICT-CORE`, `LIBS-CORE`, `TTS-CORE`) are word-for-word the same in both files; a test checks it. Change both or neither, and add a test for anything that widens what can be reached.
5. **Never commit** books or covers you do not own, personal data, keys, tokens, or `.env` files. `npm run scan` checks for many of these; put your own words to watch for in `scripts/private-patterns.local.txt` (git-ignored).
6. Bump `js/version.js` for user-visible changes.
7. Licence: Pagelantern is MIT (`LICENSE`). By sending a pull request you agree that your contribution is licensed the same way.
8. **Never add the natural-voice engine file** (`kokoro.web.js`, or anything from kokoro-js) to this repository, a release or an update bundle: it contains GPL-3.0-or-later code (eSpeak NG) and is downloaded by the user's own device instead (see `THIRD_PARTY_NOTICES.md`). A test checks that the bundle carries no such file.
