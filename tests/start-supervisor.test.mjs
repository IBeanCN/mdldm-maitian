import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const { findChromeBinary, isPortOpen, buildChromeArgs, createSupervisor } = await import('../src/start.mjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-sup-'));
const daemonScript = path.join(tmp, 'mock-daemon.mjs');
const chromeScript = path.join(tmp, 'mock-chrome.mjs');

fs.writeFileSync(daemonScript, `
const action = process.env.MOCK_ACTION || 'stay';
if (process.send) process.send({ type: 'ready', pid: process.pid });
if (action === 'restart-daemon') {
  setTimeout(() => process.send && process.send({ type: 'restart', scope: 'daemon', nextUrl: 'http://localhost:8799/?key=k2' }), 60);
} else if (action === 'restart-all') {
  setTimeout(() => process.send && process.send({ type: 'restart', scope: 'all', nextUrl: 'http://localhost:8800/?key=k3' }), 60);
}
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`);

fs.writeFileSync(chromeScript, `
const exitAfterMs = Number(process.env.MOCK_CHROME_EXIT_MS || 0);
if (exitAfterMs > 0) setTimeout(() => process.exit(0), exitAfterMs);
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`);

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('buildChromeArgs, findChromeBinary, and isPortOpen helpers work', async (t) => {
  const args = buildChromeArgs({ chromePort: 9444, chromeProfile: '/tmp/p', url: 'http://localhost:8787/?key=abc' });
  assert.ok(args.includes('--remote-debugging-port=9444'));
  assert.ok(args.includes('--user-data-dir=/tmp/p'));
  assert.equal(args.at(-1), 'http://localhost:8787/?key=abc');

  assert.equal(findChromeBinary('darwin', (p) => p.includes('Google Chrome.app')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(findChromeBinary('darwin', () => false), null);

  const srv = net.createServer();
  t.after(() => srv.close());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  assert.equal(await isPortOpen(port), true);
  srv.close();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(await isPortOpen(port), false);
});

test('createSupervisor shuts down daemon when mock Chrome exits', async () => {
  const cfg = { web: { port: 8787, key: 'k1' }, chromePort: 9333, chromeProfile: tmp };
  const sup = createSupervisor({
    rootDir: tmp,
    readConfig: () => cfg,
    spawnDaemon: () => spawn(process.execPath, [daemonScript], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] }),
    spawnChrome: () => spawn(process.execPath, [chromeScript], { stdio: 'ignore', env: { ...process.env, MOCK_CHROME_EXIT_MS: '80' } }),
    waitDaemonReady: async () => true,
    waitChromeReady: async () => true,
    onChromeReady: () => {},
    onLog: () => {},
  });

  await sup.start();
  const { daemonPid } = sup.state();
  assert.ok(alive(daemonPid));

  const res = await sup.done;
  assert.equal(res.code, 0);
  assert.equal(res.reason, 'chrome-exited');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(alive(daemonPid), false);
});

test('createSupervisor shutdown terminates both daemon and Chrome', async () => {
  const cfg = { web: { port: 8787, key: 'k1' }, chromePort: 9333, chromeProfile: tmp };
  const sup = createSupervisor({
    rootDir: tmp,
    readConfig: () => cfg,
    spawnDaemon: () => spawn(process.execPath, [daemonScript], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] }),
    spawnChrome: () => spawn(process.execPath, [chromeScript], { stdio: 'ignore' }),
    waitDaemonReady: async () => true,
    waitChromeReady: async () => true,
    onChromeReady: () => {},
    onLog: () => {},
  });

  await sup.start();
  const { daemonPid, chromePid } = sup.state();
  assert.ok(alive(daemonPid));
  assert.ok(alive(chromePid));

  const res = await sup.shutdown('SIGINT', 0);
  assert.equal(res.code, 0);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(alive(daemonPid), false);
  assert.equal(alive(chromePid), false);
});

test('createSupervisor handles daemon-only restart without killing Chrome', async () => {
  let daemonCount = 0;
  let chromeCount = 0;
  const cfg = { web: { port: 8787, key: 'k1' }, chromePort: 9333, chromeProfile: tmp };
  const sup = createSupervisor({
    rootDir: tmp,
    readConfig: () => cfg,
    spawnDaemon: () => {
      daemonCount++;
      return spawn(process.execPath, [daemonScript], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, MOCK_ACTION: daemonCount === 1 ? 'restart-daemon' : 'stay' },
      });
    },
    spawnChrome: () => {
      chromeCount++;
      return spawn(process.execPath, [chromeScript], { stdio: 'ignore' });
    },
    waitDaemonReady: async () => true,
    waitChromeReady: async () => true,
    onChromeReady: () => {},
    onLog: () => {},
  });

  await sup.start();
  const initial = sup.state();
  await new Promise((r) => setTimeout(r, 250));
  const after = sup.state();

  assert.equal(daemonCount, 2);
  assert.equal(chromeCount, 1);
  assert.notEqual(after.daemonPid, initial.daemonPid);
  assert.equal(after.chromePid, initial.chromePid);
  assert.ok(alive(after.daemonPid));
  assert.ok(alive(after.chromePid));

  await sup.shutdown('test-done', 0);
});

test('createSupervisor handles full restart (scope=all) replacing both daemon and Chrome', async () => {
  let daemonCount = 0;
  let chromeCount = 0;
  const cfg = { web: { port: 8787, key: 'k1' }, chromePort: 9333, chromeProfile: tmp };
  const sup = createSupervisor({
    rootDir: tmp,
    readConfig: () => cfg,
    spawnDaemon: () => {
      daemonCount++;
      return spawn(process.execPath, [daemonScript], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, MOCK_ACTION: daemonCount === 1 ? 'restart-all' : 'stay' },
      });
    },
    spawnChrome: () => {
      chromeCount++;
      return spawn(process.execPath, [chromeScript], { stdio: 'ignore' });
    },
    waitDaemonReady: async () => true,
    waitChromeReady: async () => true,
    onChromeReady: () => {},
    onLog: () => {},
  });

  await sup.start();
  const initial = sup.state();
  await new Promise((r) => setTimeout(r, 250));
  const after = sup.state();

  assert.equal(daemonCount, 2);
  assert.equal(chromeCount, 2);
  assert.notEqual(after.daemonPid, initial.daemonPid);
  assert.notEqual(after.chromePid, initial.chromePid);
  assert.ok(alive(after.daemonPid));
  assert.ok(alive(after.chromePid));

  await sup.shutdown('test-done', 0);
});
