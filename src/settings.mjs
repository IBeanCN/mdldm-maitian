// 极简配置初始化 + 网页「系统 → 基础配置」校验、补丁与重启分级
// 注意：本模块不能 import feishu.mjs 或 db.mjs，以便 start.mjs 在首次生成 config.json 前安全加载。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class InvalidBasicSettings extends Error {}

export const DEFAULT_ROOT_PATH = path.join(os.homedir(), 'Movies', 'maitian-projects');
export const expandHome = (p) => String(p || '').replace(/^~(?=\/|$)/, os.homedir());

const FALLBACK_DEFAULTS = {
  name: '麦田',
  plugin: 'store',
  driver: 'direct',
  learnLinks: true,
  chromePort: 9333,
  batches: [['bilibili', 'douyin'], ['xhs', 'channels'], ['zsz', 'x'], ['youtube'], ['instagram', 'threads']],
  auto: ['zsz', 'x', 'youtube', 'instagram', 'threads'],
  manual: ['bilibili', 'douyin', 'xhs', 'channels'],
  keepAlive: ['channels'],
  keepAliveMinutes: 60,
  disabled: [],
  sampleHours: 6,
};

export function buildMinimalConfig(rootDir) {
  let ex = {};
  try {
    ex = JSON.parse(fs.readFileSync(path.join(rootDir, 'config.example.json'), 'utf8'));
  } catch { /* 缺失示例文件时退回内置默认值 */ }
  const port = Number.isInteger(ex.web?.port) ? ex.web.port : 8787;
  return {
    name: ex.name || FALLBACK_DEFAULTS.name,
    plugin: 'store',
    driver: 'direct',
    learnLinks: ex.learnLinks ?? FALLBACK_DEFAULTS.learnLinks,
    chromePort: Number(ex.chromePort) || FALLBACK_DEFAULTS.chromePort,
    chromeProfile: path.join(rootDir, 'chrome-profile'),
    rootPath: DEFAULT_ROOT_PATH,
    batches: Array.isArray(ex.batches) ? ex.batches : FALLBACK_DEFAULTS.batches,
    auto: Array.isArray(ex.auto) ? ex.auto : FALLBACK_DEFAULTS.auto,
    manual: Array.isArray(ex.manual) ? ex.manual : FALLBACK_DEFAULTS.manual,
    keepAlive: Array.isArray(ex.keepAlive) ? ex.keepAlive : FALLBACK_DEFAULTS.keepAlive,
    keepAliveMinutes: Number(ex.keepAliveMinutes) || FALLBACK_DEFAULTS.keepAliveMinutes,
    disabled: Array.isArray(ex.disabled) ? ex.disabled : [],
    sampleHours: Number(ex.sampleHours) || FALLBACK_DEFAULTS.sampleHours,
    web: {
      port,
      key: crypto.randomBytes(12).toString('base64url'),
    },
  };
}

export function ensureConfig(cfgPath, rootDir) {
  if (fs.existsSync(cfgPath)) {
    const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return { created: false, config };
  }
  const config = buildMinimalConfig(rootDir);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.mkdirSync(expandHome(config.rootPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2) + '\n');
  return { created: true, config };
}

export function dashboardUrl(cfg) {
  const port = Number(cfg?.web?.port) || 8787;
  const key = cfg?.web?.key ? `?key=${encodeURIComponent(cfg.web.key)}` : '';
  return `http://localhost:${port}/${key}`;
}

export function basicSettingsView(cfg) {
  return {
    rootPath: cfg.rootPath || '',
    nasUrl: cfg.nasUrl || '',
    xHandle: cfg.xHandle || '',
    sampleHours: Number(cfg.sampleHours) || 6,
    webPort: Number(cfg.web?.port) || 8787,
    webKeyConfigured: Boolean(cfg.web?.key),
    chromePort: Number(cfg.chromePort) || 9333,
    chromeProfile: cfg.chromeProfile || '',
    managed: process.env.MAITIAN_SUPERVISED === '1',
  };
}

function parsePort(val, label) {
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    throw new InvalidBasicSettings(`${label}必须是 1024–65535 之间的整数`);
  }
  return n;
}

export function applyBasicSettings(cfg, patch = {}) {
  const rootPath = String(patch.rootPath ?? '').trim();
  if (!rootPath) throw new InvalidBasicSettings('发布工程目录不能为空');
  const resolvedRoot = path.resolve(expandHome(rootPath));
  if (!resolvedRoot.startsWith('/Volumes/') && !fs.existsSync(resolvedRoot)) {
    try { fs.mkdirSync(resolvedRoot, { recursive: true }); }
    catch (e) { throw new InvalidBasicSettings(`无法创建发布工程目录：${e.message}`); }
  }

  const nasUrl = String(patch.nasUrl ?? '').trim();
  if (nasUrl && !/^(smb|afp|nfs):\/\/\S+$/i.test(nasUrl)) {
    throw new InvalidBasicSettings('NAS 地址需以 smb://、afp:// 或 nfs:// 开头');
  }

  const xHandle = String(patch.xHandle ?? '').trim().replace(/^@+/, '');

  const sampleHours = Number(patch.sampleHours);
  if (!Number.isInteger(sampleHours) || sampleHours < 1 || sampleHours > 72) {
    throw new InvalidBasicSettings('新期加密采样间隔必须是 1–72 之间的整数小时');
  }

  const webPort = parsePort(patch.webPort, '大屏端口');
  const chromePort = parsePort(patch.chromePort, '专用 Chrome 调试端口');
  if (webPort === chromePort) {
    throw new InvalidBasicSettings('大屏端口与专用 Chrome 调试端口不能相同');
  }

  const chromeProfile = String(patch.chromeProfile ?? '').trim();
  if (!chromeProfile) throw new InvalidBasicSettings('专用 Chrome 资料目录不能为空');

  const rawKey = patch.webKey === undefined || patch.webKey === null ? '' : String(patch.webKey).trim();
  if (rawKey && (rawKey.length < 4 || /[\s\x00-\x1f]/.test(rawKey))) {
    throw new InvalidBasicSettings('大屏口令至少 4 个字符，且不能包含空格或控制字符');
  }
  const oldWebKey = String(cfg.web?.key || '');
  const nextWebKey = rawKey || oldWebKey;

  const oldWebPort = Number(cfg.web?.port) || 8787;
  const oldChromePort = Number(cfg.chromePort) || 9333;
  const oldChromeProfile = path.resolve(expandHome(cfg.chromeProfile || '~/publish-hub/chrome-profile'));
  const newChromeProfileResolved = path.resolve(expandHome(chromeProfile));

  const chromeChanged = chromePort !== oldChromePort || newChromeProfileResolved !== oldChromeProfile;
  const webChanged = webPort !== oldWebPort || nextWebKey !== oldWebKey;
  const restart = chromeChanged ? 'all' : webChanged ? 'daemon' : 'none';

  cfg.rootPath = rootPath;
  if (nasUrl) cfg.nasUrl = nasUrl;
  else delete cfg.nasUrl;
  if (xHandle) cfg.xHandle = xHandle;
  else delete cfg.xHandle;
  cfg.sampleHours = sampleHours;
  cfg.chromePort = chromePort;
  cfg.chromeProfile = chromeProfile;
  cfg.web = { ...(cfg.web || {}), port: webPort };
  if (nextWebKey) cfg.web.key = nextWebKey;
  else delete cfg.web.key;

  return {
    restart,
    nextUrl: dashboardUrl(cfg),
    settings: basicSettingsView(cfg),
  };
}
