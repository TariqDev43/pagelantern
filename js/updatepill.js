// The quiet "update ready" pill in the top bar. Pure logic, so it can be tested without a browser.
export const PILL_DESKTOP = 'Restart to update';
export const PILL_WEB = 'Reload for new version';
export const parseVersion = (text) => /VERSION\s*=\s*'([^']+)'/.exec(String(text ?? ''))?.[1] || null;
// Desktop (v1.8.2, two presses): the app's updater only CHECKS first. 'available' = pill "Update 1.8.2 · 3 MB · Download" (nothing is downloaded yet);
// after the user presses Download and it finishes the state is 'ready' = pill "Restart to update". Anything else stays hidden.
export const fmtSize = (n) => (!(n > 0) ? '' : n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round(n / 1048576)} MB`);
export const progressLabel = (p) => `Updating… ${Math.max(0, Math.min(100, Math.round(Number(p) || 0)))}%`;
export const desktopPill = (r) => {
  if (r && r.state === 'ready') return { show: true, label: PILL_DESKTOP, action: 'restart' };
  if (r && r.state === 'available') return { show: true, label: ['Update ' + String(r.version || '').slice(0, 12), fmtSize(r.size), 'Download'].filter(Boolean).join(' · '), action: 'download' };
  return { show: false };
};
// Web: the pill shows when the version file on the server is a different version from the running one.
export function webPill(running, text) { const v = parseVersion(text); return v && v !== running ? { show: true, label: PILL_WEB, version: v } : { show: false }; }
// Checks once after `first` ms, then every `every` ms (0 = never again). Any error is silent. Stops for good once the pill is shown.
export function startWatcher({ check, onPill, first = 5000, every = 0, setT = setTimeout, clearT = clearTimeout }) {
  let stopped = false, timer = 0, busy = false;
  const run = async () => {
    if (stopped || busy) return; busy = true;
    try { const d = await check(); if (d && d.show) { stopped = true; onPill(d); } } catch { /* offline or failed: stay quiet */ }
    busy = false;
    if (!stopped && every > 0) timer = setT(run, every);
  };
  timer = setT(run, first);
  return () => { stopped = true; clearT(timer); };
}
