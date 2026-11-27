import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-settings-'));
const cfgPath = path.join(tmp, 'config.json');
const dbPath = path.join(tmp, 'hub.db');

const {
  InvalidBasicSettings,
  buildMinimalConfig,
  ensureConfig,
  basicSettingsView,
  applyBasicSettings,
  dashboardUrl,
} = await import('../src/settings.mjs');

test('buildMinimalConfig and ensureConfig create a clean minimal config and stay idempotent', () => {
  const fakeRoot = path.join(tmp, 'repo');
  fs.mkdirSync(fakeRoot, { recursive: true });
  fs.copyFileSync(new URL('../config.example.json', import.meta.url), path.join(fakeRoot, 'config.example.json'));

  const cfg = buildMinimalConfig(fakeRoot);
  assert.equal(cfg.plugin, 'store');
  assert.equal(cfg.driver, 'direct');
  assert.equal(cfg.chromePort, 9333);
  assert.equal(cfg.chromeProfile, path.join(fakeRoot, 'chrome-profile'));
  assert.equal(cfg.web.port, 8787);
  assert.ok(cfg.web.key.length >= 12);
  for (const omitted of ['feishuWebhook', 'nasUrl', 'xHandle', 'site', 'board', 'tunnel', 'bridge', 'pluginDir', 'extensionId']) {
    assert.equal(omitted in cfg, false, `${omitted} should not exist in minimal config`);
  }

  const projectsDir = path.join(tmp, 'projects');
  const firstCfgPath = path.join(tmp, 'auto-config.json');
  const r1 = ensureConfig(firstCfgPath, fakeRoot);
  assert.equal(r1.created, true);
  assert.ok(fs.existsSync(firstCfgPath));

  // Idempotent on second call
  r1.config.rootPath = projectsDir;
  fs.writeFileSync(firstCfgPath, JSON.stringify(r1.config, null, 2));
  const r2 = ensureConfig(firstCfgPath, fakeRoot);
  assert.equal(r2.created, false);
  assert.equal(r2.config.rootPath, projectsDir);
});

test('applyBasicSettings classifies hot, daemon, and all restarts and validates inputs', () => {
  const rootA = path.join(tmp, 'rootA');
  const rootB = path.join(tmp, 'rootB');
  const profA = path.join(tmp, 'profA');
  const profB = path.join(tmp, 'profB');
  const base = {
    rootPath: rootA,
    sampleHours: 6,
    chromePort: 9333,
    chromeProfile: profA,
    web: { port: 8787, key: 'init-key' },
  };

  // Hot update
  const hot = applyBasicSettings(base, {
    rootPath: rootB,
    nasUrl: 'smb://user@nas/share',
    xHandle: '@ibean_test',
    sampleHours: 4,
    webPort: 8787,
    webKey: '',
    chromePort: 9333,
    chromeProfile: profA,
  });
  assert.equal(hot.restart, 'none');
  assert.equal(base.rootPath, rootB);
  assert.ok(fs.existsSync(rootB));
  assert.equal(base.nasUrl, 'smb://user@nas/share');
  assert.equal(base.xHandle, 'ibean_test');
  assert.equal(base.web.key, 'init-key');

  // Web port/key change -> daemon restart
  const webChange = applyBasicSettings(base, {
    rootPath: rootB,
    nasUrl: '',
    xHandle: '',
    sampleHours: 4,
    webPort: 8790,
    webKey: 'new-secret',
    chromePort: 9333,
    chromeProfile: profA,
  });
  assert.equal(webChange.restart, 'daemon');
  assert.equal(webChange.nextUrl, 'http://localhost:8790/?key=new-secret');
  assert.equal('nasUrl' in base, false);
  assert.equal('xHandle' in base, false);

  // Chrome port/profile change -> all restart
  const chromeChange = applyBasicSettings(base, {
    rootPath: rootB,
    sampleHours: 4,
    webPort: 8790,
    chromePort: 9344,
    chromeProfile: profB,
  });
  assert.equal(chromeChange.restart, 'all');
  assert.equal(base.chromePort, 9344);
  assert.equal(base.chromeProfile, profB);

  // Validation errors do not mutate config
  const snap = JSON.stringify(base);
  assert.throws(() => applyBasicSettings(base, { rootPath: '', sampleHours: 4, webPort: 8790, chromePort: 9344, chromeProfile: profB }), InvalidBasicSettings);
  assert.throws(() => applyBasicSettings(base, { rootPath: rootB, nasUrl: 'http://bad', sampleHours: 4, webPort: 8790, chromePort: 9344, chromeProfile: profB }), InvalidBasicSettings);
  assert.throws(() => applyBasicSettings(base, { rootPath: rootB, sampleHours: 4, webPort: 9344, chromePort: 9344, chromeProfile: profB }), InvalidBasicSettings);
  assert.throws(() => applyBasicSettings(base, { rootPath: rootB, sampleHours: 4, webPort: 8790, webKey: 'abc', chromePort: 9344, chromeProfile: profB }), InvalidBasicSettings);
  assert.equal(JSON.stringify(base), snap);
  assert.equal(basicSettingsView(base).webKeyConfigured, true);
  assert.equal(dashboardUrl(base), 'http://localhost:8790/?key=new-secret');
});

test('basic-settings HTTP API enforces auth, redacts key, and persists updates', async (t) => {
  const projDir = path.join(tmp, 'web-projects');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify({
    name: '麦田',
    plugin: 'store',
    driver: 'direct',
    rootPath: projDir,
    sampleHours: 6,
    chromePort: 9333,
    chromeProfile: path.join(tmp, 'prof'),
    web: { port: 0, key: 'test-basic-key' },
  }, null, 2));

  process.env.MAITIAN_CONFIG = cfgPath;
  process.env.MAITIAN_DB = dbPath;

  const { startWeb } = await import('../src/web.mjs');
  const { isProtectedUrl } = await import('../src/chrome-shim.mjs');
  const srv = startWeb();
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  assert.equal(isProtectedUrl(`http://localhost:${port}/?key=x`, port), true);
  assert.equal(isProtectedUrl(`http://127.0.0.1:${port}/p`, port), true);
  assert.equal(isProtectedUrl('https://creator.xiaohongshu.com/', port), false);

  const unauth = await fetch(`${baseUrl}/api/basic-settings`);
  assert.equal(unauth.status, 401);

  const authRes = await fetch(`${baseUrl}/?key=test-basic-key`, { redirect: 'manual' });
  const cookie = authRes.headers.get('set-cookie').split(';')[0];

  const getRes = await fetch(`${baseUrl}/api/basic-settings`, { headers: { cookie } });
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.settings.webKeyConfigured, true);
  assert.equal('webKey' in getJson.settings, false);

  const postRes = await fetch(`${baseUrl}/api/basic-settings`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      rootPath: projDir,
      nasUrl: '',
      xHandle: '@demo_user',
      sampleHours: 8,
      webPort: 8791,
      webKey: '',
      chromePort: 9333,
      chromeProfile: path.join(tmp, 'prof'),
    }),
  });
  assert.equal(postRes.status, 200);
  const postJson = await postRes.json();
  assert.equal(postJson.ok, true);
  assert.equal(postJson.restart, 'daemon');
  assert.equal(postJson.nextUrl, 'http://localhost:8791/?key=test-basic-key');
  assert.ok(fs.existsSync(cfgPath + '.bak'));
  const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.equal(saved.xHandle, 'demo_user');
  assert.equal(saved.sampleHours, 8);
  assert.equal(saved.web.port, 8791);
});
