// Run: node --test test/updatepill.test.mjs   (no network)
import test from 'node:test'; import assert from 'node:assert/strict';
import { desktopPill, webPill, parseVersion, startWatcher, fmtSize, progressLabel } from '../js/updatepill.js';
test('desktop: ready = Restart pill; available = Download pill with size; nothing else shows', () => {
  assert.deepEqual(desktopPill({ state: 'ready', message: 'x' }), { show: true, label: 'Restart to update', action: 'restart' });
  assert.deepEqual(desktopPill({ state: 'available', version: '1.8.2', size: 3 * 1048576 }), { show: true, label: 'Update 1.8.2 \u00b7 3 MB \u00b7 Download', action: 'download' });
  assert.equal(desktopPill({ state: 'available', version: '1.9.0', size: 100 * 1048576 }).label, 'Update 1.9.0 \u00b7 100 MB \u00b7 Download');
  assert.equal(desktopPill({ state: 'available', version: '1.8.2' }).label, 'Update 1.8.2 \u00b7 Download');
  for (const s of ['latest', 'full', 'bad', 'error']) assert.equal(desktopPill({ state: s }).show, false, s);
  assert.equal(desktopPill(null).show, false); assert.equal(desktopPill(undefined).show, false);
});
test('size and progress labels', () => {
  assert.equal(fmtSize(0), ''); assert.equal(fmtSize(2048), '2 KB'); assert.equal(fmtSize(1), '1 KB'); assert.equal(fmtSize(5 * 1048576), '5 MB');
  assert.equal(progressLabel(40), 'Updating\u2026 40%'); assert.equal(progressLabel(-5), 'Updating\u2026 0%'); assert.equal(progressLabel(250), 'Updating\u2026 100%'); assert.equal(progressLabel('x'), 'Updating\u2026 0%');
});
test('web: newer version shows, same or junk does not', () => {
  assert.equal(parseVersion("export const VERSION = '1.8.2';"), '1.8.2');
  const n = webPill('1.8.1', "export const VERSION = '1.8.2';"); assert.equal(n.show, true); assert.equal(n.label, 'Reload for new version');
  assert.equal(webPill('1.8.1', "export const VERSION = '1.8.1';").show, false);
  for (const t of ['', '<html>404</html>', null, undefined]) assert.equal(webPill('1.8.1', t).show, false);
});
const fake = () => { const q = []; return { q, setT: (f, ms) => { q.push({ f, ms }); return q.length; }, clearT: () => {} }; };
test('watcher: first check after 5 s, pill on success, then stops', async () => {
  const t = fake(); let n = 0, got; startWatcher({ check: async () => { n++; return { show: true, label: 'L' }; }, onPill: (d) => { got = d; }, every: 1000, ...t });
  assert.equal(t.q[0].ms, 5000); await t.q[0].f(); assert.equal(n, 1); assert.equal(got.label, 'L'); assert.equal(t.q.length, 1);
});
test('watcher: failure or no update stays silent and retries later', async () => {
  const t = fake(); let pills = 0, calls = 0;
  startWatcher({ check: async () => { calls++; if (calls === 1) throw new Error('offline'); return { show: false }; }, onPill: () => pills++, every: 21600000, ...t });
  await t.q[0].f(); await t.q[1].f(); assert.equal(calls, 2); assert.equal(pills, 0); assert.equal(t.q[1].ms, 21600000);
});
test('watcher: every=0 checks only once; stop cancels', async () => {
  const t = fake(); startWatcher({ check: async () => ({ show: false }), onPill() {}, ...t }); await t.q[0].f(); assert.equal(t.q.length, 1);
  const t2 = fake(); let c = 0; const stop = startWatcher({ check: async () => { c++; return { show: false }; }, onPill() {}, ...t2 }); stop(); await t2.q[0].f(); assert.equal(c, 0);
});
