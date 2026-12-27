# Pagelantern

An open-book reader for **EPUB and PDF** that runs in your browser or as a desktop app. Your books stay on your device: they are stored in the browser's own database and are never uploaded.

![Turning pages in the sample book](docs/page-turn.png)

| Select a passage | ...and highlight it |
|---|---|
| ![Selecting text: colours, Add note, Read from here](docs/highlight-menu.png) | ![The passage, highlighted](docs/highlight.png) |

| Shelf, light | Shelf, dark |
|---|---|
| ![The shelf in light mode](docs/shelf-light.png) | ![The shelf in dark mode](docs/shelf-dark.png) |

Phone width, dark mode: <img src="docs/phone-dark.png" alt="Pagelantern on a 360 px wide screen in dark mode" width="180">

All pictures are real screens of the app showing the sample book that ships with this repository (an original text, CC0). `node scripts/make-docs-pictures.mjs` takes them again.

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer. Nothing to install.

```sh
git clone <this repository>
cd pagelantern
node serve.mjs
```

Open http://127.0.0.1:8080/ and press **Sample book**. Use `node serve.mjs --port 9000` for another port.

`serve.mjs` is a tiny server with no dependencies. It listens on 127.0.0.1 only (nobody else on your network can reach it).

### As a plain static site

The web app is just files: `index.html`, `css/`, `js/`, `vendor/` (and `pagelantern.config.json`, `sample/`). Any static host works (`python3 -m http.server`, GitHub Pages, ...). In that **static mode** there are no proxies, so Pagelantern hides what needs one and says so on the shelf page:

| Works in static mode | Needs `node serve.mjs` (or the desktop app) |
|---|---|
| Open EPUB and PDF files, reading, pages, themes, fonts, bookmarks, highlights, notes (searchable), export | Discover free books (Project Gutenberg, Internet Archive, Wikisource) |
| Narrator with your device's own voices | Dictionary |
| Dark mode, sample book | Natural narrator voices (optional download, fetched through the server) |

## Features

- **EPUB and PDF.** PDFs open as reflowed text (Book mode) or as the original pages.
- **Book feel.** Two-page spreads, page curl, ribbons, several themes, a set of reading fonts, adjustable size, line height and margins. Light and dark mode follow your system and can be switched in the top bar.
- **Highlights, notes, bookmarks.** Four highlight colours, notes linked to the sentence, search across all your notes, export as Markdown. Your place is remembered to the paragraph.
- **Dictionary.** Double-click a word (or select it and press `D`): pronunciation, meanings, examples, similar words, save words. Data from [Wiktionary](https://en.wiktionary.org) via the [Free Dictionary API](https://dictionaryapi.dev) (CC BY-SA). Looked-up words are cached on your device.
- **Discover.** Search and download free, public-domain books from Project Gutenberg, the Internet Archive and Wikisource. Lending or restricted Internet Archive items are refused.
- **Narrator.** Press `N` to have the book read aloud, sentence by sentence, with the sentence highlighted. It works out of the box with your device's own voices, offline too. **Natural voices** are an optional download you start yourself with a Download button (the 2 MB voice engine plus a voice model, about 117 MB once; then they work offline). The engine is **not part of Pagelantern**: your device fetches it on first use from its original publisher (Kokoro-82M and kokoro-js, Apache-2.0, with GPL-3.0-or-later eSpeak NG inside the engine file). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Desktop app (Windows build).** The same app in Electron, with "Open with" for `.epub` and `.pdf`. See [desktop/README.md](desktop/README.md).

Keyboard: arrows, Space and Page Up/Down turn pages, `Home`/`End` jump, `N` narrator, `D` dictionary, `Esc` closes panels.

## Privacy

- Books, notes, highlights, reading places and saved words live in your browser's storage (IndexedDB / localStorage) on your device.
- Pagelantern has **no analytics, no accounts and no cloud by default**. A plain static copy makes no requests except to its own host (the end-to-end test checks this).
- With `node serve.mjs` the page can only talk to its own server. The server contacts a short fixed list of hosts, and only when you use the matching feature: `gutenberg.org`, `archive.org` and `en.wikisource.org` (Discover), `api.dictionaryapi.dev` (a looked-up word), `huggingface.co` and `cdn.jsdelivr.net` (the optional natural voices: exact files only, the engine file pinned by its sha256, and only after you press Download). No cookies are sent. The route rules are in `serve.mjs` and are covered by tests.
- Optional **sign-in and sync** and the desktop **auto-updater** exist in the code but talk to a server you must set up yourself, and are **off** unless you turn them on in [`pagelantern.config.json`](pagelantern.config.json). Nothing about them is contacted otherwise, and their buttons are hidden.

## A library that can't be read

If the browser (or the desktop app) loses or can't open the stored books, Pagelantern says so instead of showing an empty shelf, and deletes nothing. A small record inside the database and a book count kept beside it tell a lost library from a new one (`js/library.js`). Clearing the site's data, or a private window, is a normal first start.

## Configuration (`pagelantern.config.json`)

One file switches the two optional network services. Both are off and empty as shipped:

```json
{
  "cloud":   { "enabled": false, "url": "" },
  "updates": { "enabled": false, "feed": "", "publicKey": "", "releases": "" }
}
```

- `cloud`: sync of notes and reading place with a server that implements the (unpublished) API the client in `js/cloud.js` speaks. Pagelantern's author runs one for their own use; there is no public one and no server code in this repository, so you will normally leave it off.
- `updates` (desktop app only): signed self-update from a feed you host. See [desktop/README.md](desktop/README.md).
- Put your own values in `pagelantern.config.local.json` (git-ignored; same shape). `serve.mjs` and the desktop build read it over the default file. An example is in `pagelantern.config.example.json`.

## Tests

```sh
npm test                    # web app + local server + privacy scanner (no network)
cd desktop && npm test      # desktop app logic: updater, zip safety, proxies, config (no network)
npm i --no-save playwright-core && npm run e2e   # real Chrome: sample book, page turn, dark mode, phone width, with and without proxies
npm run legacy              # real Chrome: data saved by the old Vellum 1.8.2 (invented test book) still opens
node test/library-browser.mjs  # real Chrome: lost or blocked library, failed saves, refused update (see the file's first lines)
npm run scan                # looks for private information and secrets in every tracked file
```

`npm run e2e` and `npm run legacy` need Chrome or Chromium (set `CHROME=/path/to/chrome` if it is not found). It fakes the network answers, so it works offline.

## Sample book

`sample/pagelantern-sample.epub` is a short original text written for this project and dedicated to the public domain (CC0 1.0). Rebuild it with `node scripts/make-sample-epub.mjs`.

## Licence

Pagelantern's own code is [MIT](LICENSE). Third-party parts keep their own licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The natural-voice engine is **not** part of this project (see above and `licenses/NARRATOR-ENGINE.txt`).

## Honest limits

- Tested in **Chrome (headless)** and, for the desktop app, in Electron on Linux. Other browsers are untested here.
- **Windows:** the Windows build is produced by `electron-packager` and was not built or run during this repository's preparation. The full (whole-app) self-update has only been tested by unit tests and a Linux end-to-end swap, **not on a real Windows PC**.
- PDF reflow is best effort; the original-pages mode shows the file as is.
- The natural voices need a modern browser with WebAssembly and a few hundred MB of free memory; speed depends on your device. We are not lawyers: the notes on the engine's licences are our honest reading, not legal advice.

## Credits

Built by [Tariq](https://builtbytariq.com): hello@builtbytariq.com. Open-source parts: [pdf.js](https://github.com/mozilla/pdf.js) (Mozilla), [JSZip](https://github.com/Stuk/jszip), [Kokoro](https://github.com/hexgrad/kokoro) and [Transformers.js](https://github.com/huggingface/transformers.js), [ONNX Runtime](https://github.com/microsoft/onnxruntime), [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (inside the optional natural-voice engine you download), and a set of OFL fonts. Books from [Project Gutenberg](https://www.gutenberg.org), the [Internet Archive](https://archive.org) and [Wikisource](https://wikisource.org). Full list with versions and licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

See also [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
