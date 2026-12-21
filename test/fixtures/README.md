# Test fixtures

`old-vellum-1.8.2-storage.json` is a dump of what the old Vellum 1.8.2 saved in the browser (IndexedDB "reader" version 2 and localStorage `reader.*`) after
importing an invented one-page test book ("The Shelf of Unread Things", written for this test), making two highlights, one note, one bookmark, turning pages and
changing the font, size and dark mode. `test/legacy-storage.mjs` loads it into a fresh browser and checks Pagelantern still opens everything.
