#!/usr/bin/env node
// 根目录一键启动：检查环境 → 首次自动生成最小 config.json → 强绑定托管「守护进程 + 专用 Chrome」
// 终端 Ctrl+C 或 Cmd+Q 退出专用 Chrome 时，双方一并干净退出；修改端口/浏览器配置后支持平滑自动重启。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureConfig, dashboardUrl, expandHome } from './settings.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChromeBinary(platform = process.platform, existsSync = fs.existsSync) {
  const candidates = platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA, 'C:\\Program Files']
        .filter(Boolean)
        .map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(process.env.HOME || '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')];
  return candidates.find((p) => existsSync(p)) || null;
}

export function isPortOpen(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port: Number(port), host });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

export async function waitForUrl(url, { timeoutMs = 15000, intervalMs = 200, shouldAbort = () => false } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shouldAbort()) throw new Error(`等待服务就绪时进程已退出：${url}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
    } catch { /* 继续轮询 */ }
    await sleep(intervalMs);
  }
  throw new Error(`等待服务就绪超时：${url}`);
}

export function buildChromeArgs({ chromePort = 9333, chromeProfile, url = '' }) {
  const profile = path.resolve(expandHome(chromeProfile || './chrome-profile'));
  return [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${Number(chromePort) || 9333}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--window-size=1500,1000',
    ...(url ? [url] : []),
  ];
}

function isAlive(proc) {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

function waitForExit(proc, timeoutMs = 5000) {
  if (!isAlive(proc)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

async function terminateProc(proc, timeoutMs = 5000) {
  if (!isAlive(proc)) return;
  try { proc.kill('SIGTERM'); } catch { return; }
  await waitForExit(proc, timeoutMs);
  if (isAlive(proc)) {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    await waitForExit(proc, 1000);
  }
}

export function createSupervisor({
  rootDir = ROOT,
  cfgPath = process.env.MAITIAN_CONFIG || path.join(ROOT, 'config.json'),
  chromeBin = findChromeBinary(),
  readConfig = () => JSON.parse(fs.readFileSync(cfgPath, 'utf8')),
  spawnDaemon,
  spawnChrome,
  waitDaemonReady = (cfg, proc) => waitForUrl(`http://127.0.0.1:${cfg.web?.port || 8787}/manifest.webmanifest`, { shouldAbort: () => !isAlive(proc) }),
  waitChromeReady = (cfg, proc) => waitForUrl(`http://127.0.0.1:${cfg.chromePort || 9333}/json/version`, { shouldAbort: () => !isAlive(proc) }),
  onChromeReady = (proc) => {
    if (process.platform === 'darwin' && proc?.pid) {
      try { execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${proc.pid}) to true`], { stdio: 'ignore' }); } catch { /* ignore */ }
    }
  },
  onLog = (msg) => console.log(msg),
} = {}) {
  let daemon = null;
  let chrome = null;
  let shuttingDown = false;
  let restarting = false;
  let chromeExitedDuringRestart = false;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });

  const defaultSpawnDaemon = (cfg) => {
    const dataDir = path.join(rootDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const logStream = fs.createWriteStream(path.join(dataDir, 'daemon.log'), { flags: 'a' });
    const child = spawn(process.execPath, [path.join(rootDir, 'src', 'hub.mjs'), 'daemon'], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, MAITIAN_CONFIG: cfgPath, MAITIAN_SUPERVISED: '1' },
    });
    child.stdout?.on('data', (d) => { process.stdout.write(d); logStream.write(d); });
    child.stderr?.on('data', (d) => { process.stderr.write(d); logStream.write(d); });
    child.once('exit', () => logStream.end());
    return child;
  };

  const defaultSpawnChrome = (cfg, url) => {
    if (!chromeBin) throw new Error('没找到 Google Chrome，请先安装');
    const profile = path.resolve(expandHome(cfg.chromeProfile || path.join(rootDir, 'chrome-profile')));
    fs.mkdirSync(profile, { recursive: true });
    return spawn(chromeBin, buildChromeArgs({ chromePort: cfg.chromePort, chromeProfile: profile, url }), {
      cwd: rootDir,
      stdio: 'ignore',
    });
  };

  const launchDaemonFn = spawnDaemon || defaultSpawnDaemon;
  const launchChromeFn = spawnChrome || defaultSpawnChrome;

  async function shutdown(reason = 'signal', exitCode = 0) {
    if (shuttingDown) return done;
    shuttingDown = true;
    onLog(`[麦田] 正在退出（${reason}）…`);
    await Promise.all([terminateProc(daemon), terminateProc(chrome)]);
    resolveDone({ code: exitCode, reason });
    return done;
  }

  function attachDaemon(proc) {
    daemon = proc;
    proc.on('message', (msg) => {
      if (msg && msg.type === 'restart') {
        restartQueue = restartQueue.then(() => handleRestart(msg)).catch((e) => {
          onLog(`[麦田] 自动重启失败：${e.message}`);
          return shutdown('restart-failed', 1);
        });
      }
    });
    proc.once('exit', (code) => {
      if (daemon !== proc || restarting || shuttingDown) return;
      shutdown(`daemon-exited:${code ?? 'signal'}`, code === 0 ? 0 : 1);
    });
  }

  function attachChrome(proc) {
    chrome = proc;
    proc.once('exit', () => {
      if (chrome !== proc || shuttingDown) return;
      if (restarting) { chromeExitedDuringRestart = true; return; }
      shutdown('chrome-exited', 0);
    });
  }

  let restartQueue = Promise.resolve();
  async function handleRestart({ scope = 'daemon', nextUrl = '' } = {}) {
    if (shuttingDown) return;
    restarting = true;
    chromeExitedDuringRestart = false;
    onLog(`[麦田] 配置已更新，正在平滑重启（${scope === 'all' ? '服务与专用浏览器' : '守护进程'}）…`);
    try {
      const cfg = readConfig();
      const oldDaemon = daemon;
      daemon = null;
      await terminateProc(oldDaemon);
      if (scope === 'all') {
        const oldChrome = chrome;
        chrome = null;
        await terminateProc(oldChrome);
      }

      const nextDaemon = launchDaemonFn(cfg);
      attachDaemon(nextDaemon);
      await waitDaemonReady(cfg, nextDaemon);

      if (scope === 'all') {
        const nextChrome = launchChromeFn(cfg, nextUrl || dashboardUrl(cfg));
        attachChrome(nextChrome);
        await waitChromeReady(cfg, nextChrome);
        onChromeReady(nextChrome);
      }
      onLog(`[麦田] 重启完成：${nextUrl || dashboardUrl(cfg)}`);
    } finally {
      restarting = false;
      if (chromeExitedDuringRestart && !shuttingDown) {
        shutdown('chrome-exited', 0);
      }
    }
  }

  async function start() {
    const cfg = readConfig();
    const dProc = launchDaemonFn(cfg);
    attachDaemon(dProc);
    await waitDaemonReady(cfg, dProc);

    const url = dashboardUrl(cfg);
    const cProc = launchChromeFn(cfg, url);
    attachChrome(cProc);
    await waitChromeReady(cfg, cProc);
    onChromeReady(cProc);
    onLog(`[麦田] 已启动：${url}`);
  }

  return {
    start,
    shutdown,
    done,
    state: () => ({ daemonPid: daemon?.pid || null, chromePid: chrome?.pid || null, shuttingDown, restarting }),
  };
}

export async function focusRunningInstance({
  webPort = 8787,
  chromePort = 9333,
  url = `http://localhost:${webPort}/`,
  onForeground,
} = {}) {
  try {
    const r = await fetch(`http://127.0.0.1:${webPort}/manifest.webmanifest`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) return { ok: false, reason: 'web-not-maitian' };
  } catch {
    return { ok: false, reason: 'web-not-maitian' };
  }

  let targets;
  try {
    const r = await fetch(`http://127.0.0.1:${chromePort}/json/list`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) return { ok: false, reason: 'cdp-unavailable' };
    targets = await r.json();
  } catch {
    return { ok: false, reason: 'cdp-unavailable' };
  }

  const isLocalMaitian = (u) => {
    try {
      const p = new URL(u);
      return p.protocol === 'http:' && (p.hostname === 'localhost' || p.hostname === '127.0.0.1') && Number(p.port || 80) === Number(webPort);
    } catch { return false; }
  };

  const hit = Array.isArray(targets) ? targets.find((t) => t.type === 'page' && isLocalMaitian(t.url)) : null;
  if (hit) {
    await fetch(`http://127.0.0.1:${chromePort}/json/activate/${encodeURIComponent(hit.id)}`, { signal: AbortSignal.timeout(1000) }).catch(() => {});
  } else {
    const newUrl = `http://127.0.0.1:${chromePort}/json/new?${encodeURIComponent(url)}`;
    const r = await fetch(newUrl, { method: 'PUT', signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (r && r.status === 405) {
      await fetch(newUrl, { method: 'GET', signal: AbortSignal.timeout(1500) }).catch(() => {});
    }
  }

  if (onForeground) {
    await onForeground({ webPort, chromePort });
  } else if (process.platform === 'darwin') {
    try {
      const pid = execFileSync('lsof', ['-ti', `tcp:${chromePort}`, '-sTCP:LISTEN'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n')[0];
      if (pid) execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { stdio: 'ignore' });
    } catch { /* ignore */ }
  }

  return { ok: true, action: hit ? 'activated' : 'opened', targetId: hit?.id || null };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 5)) {
    console.error(`需要 Node.js 22.5 以上（当前 ${process.versions.node}）`);
    process.exit(1);
  }
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    console.error('没找到 Google Chrome，请先安装后再启动麦田');
    process.exit(1);
  }
  const cfgPath = process.env.MAITIAN_CONFIG || path.join(ROOT, 'config.json');
  const { created, config } = ensureConfig(cfgPath, ROOT);
  if (created) console.log(`[麦田] 已生成默认配置：${cfgPath}`);

  const webPort = Number(config.web?.port) || 8787;
  const chromePort = Number(config.chromePort) || 9333;
  const webUp = await isPortOpen(webPort);
  const chromeUp = await isPortOpen(chromePort);
  if (webUp && chromeUp) {
    const focused = await focusRunningInstance({ webPort, chromePort, url: dashboardUrl(config) });
    if (focused.ok) {
      console.log(`[麦田] 已在运行，已为您切换到麦田窗口：${dashboardUrl(config)}`);
      process.exit(0);
    }
  }
  if (webUp) {
    console.error(`端口 ${webPort} 已被占用，可能已有麦田在运行；请先停止原有进程或修改 config.json 的 web.port`);
    process.exit(1);
  }
  if (chromeUp) {
    console.error(`专用 Chrome 调试端口 ${chromePort} 已被占用，请先关闭占用该端口的浏览器后再启动`);
    process.exit(1);
  }

  const sup = createSupervisor({ rootDir: ROOT, cfgPath, chromeBin });
  process.on('SIGINT', () => { sup.shutdown('SIGINT', 0); });
  process.on('SIGTERM', () => { sup.shutdown('SIGTERM', 0); });
  try {
    await sup.start();
    console.log(`[麦田] 工作台扩展引导页：http://localhost:${webPort}/workspace-setup`);
    const { code } = await sup.done;
    process.exit(code);
  } catch (e) {
    console.error(`[麦田] 启动失败：${e.message}`);
    await sup.shutdown('startup-error', 1);
    process.exit(1);
  }
}
