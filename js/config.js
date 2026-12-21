// Which optional services this copy of Pagelantern may use. Everything here is OFF unless pagelantern.config.json turns it on.
//   proxies : the page can reach its own server's /gb /lib /dict /tts routes (Discover, dictionary, natural narrator voices).
//             True in the desktop app and when served by `node serve.mjs` (it sends the header x-vellum-proxy: 1). False on a plain static host.
//   cloud   : sign-in and sync with a server you set up yourself (needs proxies, because the page never calls it directly).
//   updates : the desktop app's own signed updater (the web version just reloads its own files).
export async function loadFeatures() {
  const f = { proxies: false, cloud: false, updates: false, desktop: !!window.readerApp };
  try {
    if (window.readerApp) {
      f.proxies = true;
      const c = await window.readerApp.config?.();
      f.cloud = !!c?.cloud?.enabled; f.updates = !!c?.updates?.enabled;
    } else {
      // Ask for one of our own files (it always exists, so no 404 shows up in the console) and look for the local server's marker header.
      const head = await fetch('js/version.js', { cache: 'no-store' }).catch(() => null);
      f.proxies = head?.headers.get('x-vellum-proxy') === '1';
      if (f.proxies) {
        const r = await fetch('pagelantern.config.json', { cache: 'no-store' }).catch(() => null);
        const c = r && r.ok ? await r.json().catch(() => null) : null;
        f.cloud = c?.cloud?.enabled === true;
      }
    }
  } catch { /* stay off */ }
  return f;
}
