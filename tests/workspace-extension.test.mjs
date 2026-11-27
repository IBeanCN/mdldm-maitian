import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const {
  matchPlatform,
  isAuthUrl,
  resolveTabPlatform,
  isMaitianUrl,
  isExternalNavFromHome,
  isSetupPage,
  formatPlatformTitle,
  computeGroupMeta,
  latestEpisodeTasks,
  planWindowMerge,
} = await import('../extensions/maitian-workspace/lib/rules.js');

const { focusRunningInstance } = await import('../src/start.mjs');
const { workspaceSetupPage, EXT_DIR } = await import('../src/workspace-page.mjs');

test('extension rules match platforms cleanly by root domain and exclude non-platform URLs', () => {
  assert.equal(matchPlatform('https://member.bilibili.com/platform/upload/video/frame'), 'bilibili');
  assert.equal(matchPlatform('https://passport.bilibili.com/login'), 'bilibili');
  assert.equal(matchPlatform('https://space.bilibili.com/123'), 'bilibili');
  assert.equal(matchPlatform('https://creator.douyin.com/creator-micro/content/upload'), 'douyin');
  assert.equal(matchPlatform('https://creator.xiaohongshu.com/publish/publish'), 'xhs');
  assert.equal(matchPlatform('https://channels.weixin.qq.com/platform/post/create'), 'channels');
  assert.equal(matchPlatform('https://studio.youtube.com/'), 'youtube');
  assert.equal(matchPlatform('https://x.com/home'), 'x');
  assert.equal(matchPlatform('https://www.instagram.com/'), 'instagram');
  assert.equal(matchPlatform('https://www.threads.com/'), 'threads');
  assert.equal(matchPlatform('https://mp.weixin.qq.com/'), 'wechat');
  assert.equal(matchPlatform('https://course.example.com/admin', 'https://course.example.com'), 'zsz');

  assert.equal(matchPlatform('https://www.google.com/search?q=test'), null);
  assert.equal(matchPlatform('https://notbilibili.com/'), null);
  assert.equal(matchPlatform('http://localhost:8787/'), null);
  assert.equal(matchPlatform('chrome://extensions'), null);
});

test('isAuthUrl and resolveTabPlatform preserve lineage across login redirects and unbind unrelated sites', () => {
  assert.equal(isAuthUrl('https://passport.bilibili.com/login'), true);
  assert.equal(isAuthUrl('https://accounts.google.com/v3/signin'), true);
  assert.equal(isAuthUrl('https://member.bilibili.com/platform/upload'), false);

  assert.deepEqual(resolveTabPlatform('https://passport.bilibili.com/login', null), { platform: 'bilibili', isLogin: true });
  assert.deepEqual(resolveTabPlatform('https://accounts.google.com/v3/signin', 'youtube'), { platform: 'youtube', isLogin: true });
  assert.deepEqual(resolveTabPlatform('https://github.com/', 'bilibili'), { platform: null, isLogin: false });
  assert.equal(formatPlatformTitle('bilibili', null, '知识站', { isLogin: true }), '🔴 登录 · B站');
});

test('home tab lock and setup page URL helpers classify origins accurately', () => {
  const origin = 'http://localhost:8787';
  assert.equal(isMaitianUrl('http://localhost:8787/p#/system', origin), true);
  assert.equal(isMaitianUrl('http://127.0.0.1:8787/', origin), false);
  assert.equal(isExternalNavFromHome('https://github.com/', origin), true);
  assert.equal(isExternalNavFromHome('http://localhost:8787/p', origin), false);
  assert.equal(isExternalNavFromHome('chrome://extensions', origin), false);
  assert.equal(isSetupPage('http://localhost:8787/workspace-setup', origin), true);
  assert.equal(isSetupPage('http://localhost:8787/p#/system', origin), false);
});

test('formatPlatformTitle, computeGroupMeta, latestEpisodeTasks, and planWindowMerge behave as expected', () => {
  assert.equal(formatPlatformTitle('bilibili', { state: 'awaiting_user' }), '🟠 待发布 · B站');
  assert.equal(formatPlatformTitle('douyin', { state: 'running' }), '🔵 发布中 · 抖音');
  assert.equal(formatPlatformTitle('xhs', { state: 'published' }), '🟢 已发布 · 小红书');
  assert.equal(formatPlatformTitle('channels', { state: 'not_logged_in' }), '🔴 未登录 · 视频号');
  assert.equal(formatPlatformTitle('zsz', null, '我的课程站'), '⚪ 我的课程站');

  assert.deepEqual(computeGroupMeta([{ state: 'awaiting_user' }, { state: 'published' }]), { title: '待发布(1)', color: 'orange' });
  assert.deepEqual(computeGroupMeta([{ state: 'failed' }]), { title: '需处理(1)', color: 'red' });
  assert.deepEqual(computeGroupMeta([{ state: 'running' }]), { title: '发布中(1)', color: 'blue' });
  assert.deepEqual(computeGroupMeta([{ state: 'published' }]), { title: '麦田平台', color: 'grey' });

  const picked = latestEpisodeTasks({
    episodes: [
      { id: 'ep2', tasks: [{ platform: 'bilibili', state: 'planned' }] },
      { id: 'ep1', tasks: [{ platform: 'bilibili', state: 'awaiting_user' }] },
    ],
  });
  assert.equal(picked.episode.id, 'ep1');
  assert.equal(picked.taskByPlatform.bilibili.state, 'awaiting_user');

  const merged = planWindowMerge([
    { id: 1, type: 'normal' },
    { id: 2, type: 'normal' },
    { id: 3, type: 'popup' },
  ], 1);
  assert.deepEqual(merged.map((w) => w.id), [2]);
});

test('workspaceSetupPage and /workspace-setup route enforce auth and render guide', async (t) => {
  const html = workspaceSetupPage({ extDir: '/tmp/ext-dir', webPort: 8787 });
  assert.match(html, /\/tmp\/ext-dir/);
  assert.match(html, /打开扩展管理页/);
  assert.ok(fs.existsSync(path.join(EXT_DIR, 'manifest.json')));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-ws-'));
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    name: '麦田',
    rootPath: tmp,
    web: { port: 0, key: 'ws-key' },
  }));
  process.env.MAITIAN_CONFIG = cfgPath;
  process.env.MAITIAN_DB = path.join(tmp, 'hub.db');

  const { startWeb } = await import('../src/web.mjs');
  const srv = startWeb();
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;

  const unauth = await fetch(`http://127.0.0.1:${port}/workspace-setup`);
  assert.equal(unauth.status, 401);

  const loginRes = await fetch(`http://127.0.0.1:${port}/?key=ws-key`, { redirect: 'manual' });
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];

  const setupRes = await fetch(`http://127.0.0.1:${port}/workspace-setup`, { headers: { cookie } });
  assert.equal(setupRes.status, 200);
  const setupBody = await setupRes.text();
  assert.ok(setupBody.includes(EXT_DIR));
});

test('focusRunningInstance activates existing tab or opens new tab via CDP', async (t) => {
  let activatedId = null;
  let openedUrl = null;
  let targets = [{ id: 'tab-home', type: 'page', url: 'http://localhost:0/' }];

  const webSrv = http.createServer((req, res) => {
    if (req.url === '/manifest.webmanifest') { res.writeHead(200); res.end('{}'); }
    else { res.writeHead(404); res.end(); }
  });
  const cdpSrv = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(targets));
    } else if (req.url.startsWith('/json/activate/')) {
      activatedId = req.url.split('/').pop();
      res.writeHead(200); res.end('Target activated');
    } else if (req.url.startsWith('/json/new?')) {
      openedUrl = decodeURIComponent(req.url.slice('/json/new?'.length));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'tab-new' }));
    } else {
      res.writeHead(404); res.end();
    }
  });

  t.after(() => { webSrv.closeAllConnections?.(); webSrv.close(); cdpSrv.closeAllConnections?.(); cdpSrv.close(); });
  await Promise.all([
    new Promise((r) => webSrv.listen(0, '127.0.0.1', r)),
    new Promise((r) => cdpSrv.listen(0, '127.0.0.1', r)),
  ]);
  const webPort = webSrv.address().port;
  const chromePort = cdpSrv.address().port;
  targets = [{ id: 'tab-home', type: 'page', url: `http://localhost:${webPort}/` }];

  let fgCalled = 0;
  const r1 = await focusRunningInstance({ webPort, chromePort, url: `http://localhost:${webPort}/?key=k`, onForeground: () => { fgCalled++; } });
  assert.equal(r1.ok, true);
  assert.equal(r1.action, 'activated');
  assert.equal(activatedId, 'tab-home');
  assert.equal(fgCalled, 1);

  targets = [{ id: 'tab-other', type: 'page', url: 'https://creator.xiaohongshu.com/' }];
  const r2 = await focusRunningInstance({ webPort, chromePort, url: `http://localhost:${webPort}/?key=k`, onForeground: () => { fgCalled++; } });
  assert.equal(r2.ok, true);
  assert.equal(r2.action, 'opened');
  assert.equal(openedUrl, `http://localhost:${webPort}/?key=k`);
  assert.equal(fgCalled, 2);
});
