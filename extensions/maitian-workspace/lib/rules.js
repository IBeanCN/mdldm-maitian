// 麦田工作台纯逻辑规则（零 Chrome 全局依赖，可直接在 Node 单元测试）

export const PLATFORMS = {
  bilibili: {
    name: 'B站',
    loginUrl: 'https://member.bilibili.com/platform/upload/video/frame',
    hosts: [],
    domains: ['bilibili.com'],
  },
  douyin: {
    name: '抖音',
    loginUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    hosts: [],
    domains: ['douyin.com'],
  },
  xhs: {
    name: '小红书',
    loginUrl: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=video',
    hosts: [],
    domains: ['xiaohongshu.com'],
  },
  channels: {
    name: '视频号',
    loginUrl: 'https://channels.weixin.qq.com/platform/post/create',
    hosts: ['channels.weixin.qq.com'],
    domains: [],
  },
  youtube: {
    name: 'YouTube',
    loginUrl: 'https://studio.youtube.com/',
    hosts: [],
    domains: ['youtube.com'],
  },
  x: {
    name: 'X',
    loginUrl: 'https://x.com/home',
    hosts: [],
    domains: ['x.com', 'twitter.com'],
  },
  instagram: {
    name: 'Instagram',
    loginUrl: 'https://www.instagram.com/',
    hosts: [],
    domains: ['instagram.com'],
  },
  threads: {
    name: 'Threads',
    loginUrl: 'https://www.threads.com/',
    hosts: [],
    domains: ['threads.com', 'threads.net'],
  },
  wechat: {
    name: '公众号',
    loginUrl: 'https://mp.weixin.qq.com/',
    hosts: ['mp.weixin.qq.com'],
    domains: [],
  },
  zsz: {
    name: '知识站',
    loginUrl: '',
    hosts: [],
    domains: [],
  },
};

export function matchPlatform(url, siteBase = '') {
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();

  for (const [id, info] of Object.entries(PLATFORMS)) {
    if (info.hosts?.includes(host)) return id;
  }

  for (const [id, info] of Object.entries(PLATFORMS)) {
    if (info.domains?.some((d) => host === d || host.endsWith('.' + d))) return id;
  }

  if (siteBase) {
    try {
      const siteHost = new URL(siteBase).hostname.toLowerCase();
      if (siteHost && host === siteHost) return 'zsz';
    } catch { /* ignore */ }
  }
  return null;
}

export function isAuthUrl(url) {
  if (!url) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'accounts.google.com') return true;
  if (/(^|\.)(passport|login|signin|auth|sso)\./i.test(host)) return true;
  if (/\/(login|signin|passport|oauth|auth)\b/i.test(u.pathname)) return true;
  return false;
}

export function resolveTabPlatform(url, previousPlatform = null, siteBase = '') {
  const matched = matchPlatform(url, siteBase);
  if (matched) return { platform: matched, isLogin: isAuthUrl(url) };
  if (previousPlatform && isAuthUrl(url)) return { platform: previousPlatform, isLogin: true };
  return { platform: null, isLogin: false };
}

export function isMaitianUrl(url, maitianOrigin) {
  if (!url || !maitianOrigin) return false;
  try {
    return new URL(url).origin === new URL(maitianOrigin).origin;
  } catch {
    return false;
  }
}

export function isExternalNavFromHome(url, maitianOrigin) {
  if (!url || !maitianOrigin) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  return u.origin !== new URL(maitianOrigin).origin;
}

export function isSetupPage(url, maitianOrigin) {
  if (!isMaitianUrl(url, maitianOrigin)) return false;
  try {
    return new URL(url).pathname === '/workspace-setup';
  } catch {
    return false;
  }
}

export function formatPlatformTitle(platformId, task, siteName = '知识站', { isLogin = false } = {}) {
  const name = platformId === 'zsz' ? (siteName || '知识站') : (PLATFORMS[platformId]?.name || platformId);
  if (isLogin) return `🔴 登录 · ${name}`;
  const st = task?.state || '';
  if (st === 'awaiting_user' || st === 'filled') return `🟠 待发布 · ${name}`;
  if (st === 'running' || st === 'pending') return `🔵 发布中 · ${name}`;
  if (st === 'scheduled') return `🔵 已定时 · ${name}`;
  if (st === 'published') return `🟢 已发布 · ${name}`;
  if (st === 'not_logged_in') return `🔴 未登录 · ${name}`;
  if (st === 'failed') return `🔴 异常 · ${name}`;
  return `⚪ ${name}`;
}

export function computeGroupMeta(tasks = []) {
  const awaiting = tasks.filter((t) => t.state === 'awaiting_user' || t.state === 'filled').length;
  if (awaiting > 0) return { title: `待发布(${awaiting})`, color: 'orange' };
  const bad = tasks.filter((t) => t.state === 'failed' || t.state === 'not_logged_in').length;
  if (bad > 0) return { title: `需处理(${bad})`, color: 'red' };
  const running = tasks.filter((t) => t.state === 'running').length;
  if (running > 0) return { title: `发布中(${running})`, color: 'blue' };
  return { title: '麦田平台', color: 'grey' };
}

export function latestEpisodeTasks(overview) {
  const eps = Array.isArray(overview?.episodes) ? overview.episodes : [];
  if (!eps.length) return { episode: null, tasks: [], taskByPlatform: {} };
  const activeStates = new Set(['awaiting_user', 'filled', 'running', 'scheduled']);
  const episode = eps.find((e) => (e.tasks || []).some((t) => activeStates.has(t.state))) || eps[0];
  const tasks = Array.isArray(episode.tasks) ? episode.tasks : [];
  const taskByPlatform = Object.fromEntries(tasks.map((t) => [t.platform, t]));
  return { episode, tasks, taskByPlatform };
}

export function planWindowMerge(windows = [], primaryWindowId) {
  if (!primaryWindowId) return [];
  return windows.filter((w) => w && w.type === 'normal' && w.id !== primaryWindowId);
}
