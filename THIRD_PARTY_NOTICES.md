# Third-party notices

Pagelantern's own code is MIT (see `LICENSE`). Everything below either ships in this repository or is downloaded by the app when you use a feature. The full licence texts are in the files named in the last column (all included here).

## Code that is in the repository

| Component | Version | Licence | Source | Where | Licence text |
|---|---|---|---|---|---|
| pdf.js | 6.5.438 | Apache-2.0 | https://github.com/mozilla/pdf.js | `vendor/pdf.min.mjs`, `vendor/pdf.worker.min.mjs` | `vendor/PDFJS-LICENSE.txt` |
| JSZip | 3.10.2 | MIT (it is dual-licensed MIT or GPL-3.0; we use it under the MIT option) | https://github.com/Stuk/jszip | `vendor/jszip.min.js` | `vendor/JSZIP-LICENSE.txt` |
| ONNX Runtime Web / Transformers.js loader (unmodified) | Transformers.js 3.5.1 | MIT / Apache-2.0 | https://www.npmjs.com/package/@huggingface/transformers | `js/ort-jsep.js` (sha256 `08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9`) | `licenses/ONNXRUNTIME-MIT.txt`, `licenses/Apache-2.0.txt` |

## The natural-voice engine: an optional download, not part of this project

The narrator works with your device's own voices out of the box, offline too. "Natural voices" need one extra file, the **voice engine**, which is **not in this repository and not in any Pagelantern release or update**. When you press **Download**, your own device fetches it, as published by its authors, from jsDelivr (the npm package `kokoro-js@1.2.1`) and keeps it in the browser's storage:

`https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js` - 2,135,146 bytes - sha256 `6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f`

Pagelantern only accepts a file with exactly that hash (checked by the local server or desktop app, and again by the page before the file runs). A different file is thrown away.

| What is in that file | Version | Licence | Source |
|---|---|---|---|
| kokoro-js | 1.2.1 | Apache-2.0 | https://github.com/hexgrad/kokoro |
| parts of Transformers.js | 3.5.1 | Apache-2.0 | https://github.com/huggingface/transformers.js |
| ONNX Runtime Web (glue) | 1.22.0-dev.20250409-89f8206ba4 | MIT | https://github.com/microsoft/onnxruntime |
| phonemizer | 1.2.1 | Apache-2.0 | https://github.com/xenova/phonemizer.js |
| which embeds **eSpeak NG** (code compiled to JavaScript, plus data files) | not documented upstream | **GPL-3.0-or-later** | https://github.com/espeak-ng/espeak-ng |

Licence texts (for your information, they belong to the download): `licenses/Apache-2.0.txt`, `licenses/ONNXRUNTIME-MIT.txt`, `licenses/GPL-3.0.txt`. More detail: `licenses/NARRATOR-ENGINE.txt`.

**What this means, honestly.** Because eSpeak NG is GPL-3.0-or-later and is merged into that one file, treat the engine file as GPL-3.0-or-later. Pagelantern does not contain or distribute it, so Pagelantern stays MIT, and the engine talks to the app only through messages (text in, audio out) in a separate Web Worker. We believe that separation holds, but we are not lawyers and nobody has tested this exact pattern in court, so we do not claim legal certainty. If you bundle the engine file into a copy of Pagelantern that you give to others, that copy is yours to license and the engine's GPL terms apply to what you distribute. The exact eSpeak NG version and its build recipe are not stated by phonemizer, so the matching source can be pointed to (the eSpeak NG repository) but not named to a commit.

## Fonts (SIL Open Font License 1.1)

Latin subsets as WOFF2 from [Fontsource](https://fontsource.org), in `vendor/fonts/`. Each licence text with its copyright line is in the file named.

| Family | Licence text |
|---|---|
| Atkinson Hyperlegible (Braille Institute of America) | `OFL-Atkinson-Hyperlegible.txt` |
| Cormorant Garamond (The Cormorant Project Authors) | `OFL-Cormorant-Garamond.txt` |
| Crimson Pro (The Crimson Pro Project Authors) | `OFL-Crimson-Pro.txt` |
| EB Garamond (The EB Garamond Project Authors) | `OFL-EB-Garamond.txt` |
| IM Fell English and IM Fell English SC (Igino Marini) | `OFL-IM-Fell-English.txt`, `OFL-IM-Fell-English-SC.txt` |
| Libre Baskerville (The Libre Baskerville Project Authors) | `OFL-Libre-Baskerville.txt` |
| Literata (The Literata Project Authors) | `OFL-Literata.txt` |
| Lora (The Lora Project Authors) | `OFL-Lora.txt` |
| Merriweather (The Merriweather Project Authors) | `OFL-Merriweather.txt` |
| Old Standard TT (The Old Standard Project Authors) | `OFL-Old-Standard-TT.txt` |
| Sorts Mill Goudy (Barry Schwartz) | `OFL-Sorts-Mill-Goudy.txt` |
| UnifrakturMaguntia (j. 'mach' wust) | `OFL-UnifrakturMaguntia.txt` |

For 24 of the 37 font files the bytes are identical to `@fontsource/<family>@5.3.1` (Atkinson Hyperlegible, Crimson Pro, EB Garamond, Literata, Lora, Merriweather); for the remaining 13 the exact Fontsource version could not be established.

## Downloaded when you use a feature (not in this repository)

| What | Licence | Source | Used by |
|---|---|---|---|
| Kokoro-82M voice model, ONNX build `onnx-community/Kokoro-82M-v1.0-ONNX` (model by hexgrad) and its voice files | Apache-2.0 | https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX, https://huggingface.co/hexgrad/Kokoro-82M | narrator, on Download (about 92 MB + voices) |
| ONNX Runtime WebAssembly engine (`ort-wasm-simd-threaded.jsep.wasm`, 21.6 MB) from `@huggingface/transformers@3.5.1` | MIT | https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/ | narrator, on Download |
| Dictionary entries, [Free Dictionary API](https://dictionaryapi.dev), content from Wiktionary | CC BY-SA (shown in the popover as "Source: Wiktionary (CC BY-SA)") | https://en.wiktionary.org | dictionary |
| Books from Project Gutenberg, the Internet Archive, Wikisource | public domain or free licences, per book (the app shows each book's licence line) | https://www.gutenberg.org, https://archive.org, https://wikisource.org | Discover |

## Desktop app (`desktop/`)

Built with [Electron](https://www.electronjs.org) (MIT; the built app also carries Chromium's licences in `LICENSES.chromium.html`) and [@electron/packager](https://github.com/electron/packager) (BSD-2-Clause). Neither is stored in this repository; `npm ci` fetches them. `desktop/package-lock.json` lists exact versions of the build tools.

## Other

- The sample book `sample/pagelantern-sample.epub` and the pictures in `docs/` are original to this project (the book is CC0 1.0). The app icon (`desktop/build/`) is the author's own mark.
- The MIT licence covers the code. "Built by Tariq" and the logo mark are the author's own: the licence does not give you the right to present them as yours, so forks should replace them.
