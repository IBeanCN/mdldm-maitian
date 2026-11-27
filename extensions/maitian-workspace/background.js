import {
  PLATFORMS,
  resolveTabPlatform,
  isMaitianUrl,
  isExternalNavFromHome,
  isSetupPage,
  formatPlatformTitle,
  computeGroupMeta,
  latestEpisodeTasks,
  planWindowMerge,
} from './lib/rules.js';

let maitianOrigin = '';
let siteBase = '';
let siteName = '知识站';
let primaryWindowId = null;
let homeTabId = null;
let platformGroupId = null;
let overviewCache = null;
let tabPlatformMap = {};

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});

let queue = Promise.resolve();
const enqueue = (fn) => {
  queue = queue.then(fn, fn).catch(() => {});
  return queue;
};

async function loadState() {
  const stored = await chrome.storage.local.get(['maitianOrigin', 'siteBase', 'siteName', 'homeTabId', 'primaryWindowId']).catch(() => ({}));
  if (stored.maitianOrigin) maitianOrigin = stored.maitianOrigin;
  if (stored.siteBase) siteBase = stored.siteBase;
  if (stored.siteName) siteName = stored.siteName;
  if (stored.homeTabId) homeTabId = stored.homeTabId;
  if (stored.primaryWindowId) primaryWindowId = stored.primaryWindowId;
  if (chrome.storage.session) {
    const sess = await chrome.storage.session.get(['tabPlatformMap']).catch(() => ({}));
    if (sess.tabPlatformMap && typeof sess.tabPlatformMap === 'object') tabPlatformMap = sess.tabPlatformMap;
  }
}

async function saveState() {
  await chrome.storage.local.set({ maitianOrigin, siteBase, siteName, homeTabId, primaryWindowId }).catch(() => {});
  if (chrome.storage.session) {
    await chrome.storage.session.set({ tabPlatformMap }).catch(() => {});
  }
}

async function ensurePrimaryWindowAndHomeTab() {
  if (!maitianOrigin) return;
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }).catch(() => []);
  if (!wins.length) return;

  let mainWin = wins.find((w) => w.id === primaryWindowId) ||
    wins.find((w) => (w.tabs || []).some((t) => isMaitianUrl(t.url, maitianOrigin))) ||
    wins[0];
  primaryWindowId = mainWin.id;

  // Merge any extra normal windows into primaryWindowId
  for (const extra of planWindowMerge(wins, primaryWindowId)) {
    const moveIds = (extra.tabs || []).map((t) => t.id).filter(Boolean);
    if (moveIds.length) {
      await chrome.tabs.move(moveIds, { windowId: primaryWindowId, index: -1 }).catch(() => {});
    }
  }

  const tabs = await chrome.tabs.query({ windowId: primaryWindowId }).catch(() => []);
  let home = tabs.find((t) => t.id === homeTabId && isMaitianUrl(t.url, maitianOrigin)) ||
    tabs.find((t) => isMaitianUrl(t.url, maitianOrigin) && !isSetupPage(t.url, maitianOrigin));

  if (!home) {
    home = await chrome.tabs.create({
      windowId: primaryWindowId,
      url: `${maitianOrigin}/`,
      index: 0,
      pinned: true,
      active: false,
    }).catch(() => null);
  }

  if (home) {
    homeTabId = home.id;
    if (!home.pinned) await chrome.tabs.update(home.id, { pinned: true }).catch(() => {});
    if (home.index !== 0) await chrome.tabs.move(home.id, { index: 0 }).catch(() => {});

    // Deduplicate other non-setup Maitian tabs
    for (const t of tabs) {
      if (t.id !== home.id && isMaitianUrl(t.url, maitianOrigin) && !isSetupPage(t.url, maitianOrigin)) {
        await chrome.tabs.remove(t.id).catch(() => {});
      }
    }
  }
  await saveState();
}

async function fetchOverview() {
  if (!maitianOrigin) return null;
  try {
    const r = await fetch(`${maitianOrigin}/api/overview`, { credentials: 'include', cache: 'no-store' });
    if (!r.ok) return null;
    const data = await r.json();
    overviewCache = data;
    if (data.siteName) siteName = data.siteName;
    try {
      const itg = await fetch(`${maitianOrigin}/api/integrations`, { credentials: 'include', cache: 'no-store' });
      if (itg.ok) {
        const ij = await itg.json();
        siteBase = ij?.site?.enabled ? (ij.site.base || '') : '';
      }
    } catch { /* ignore */ }
    await saveState();
    return data;
  } catch {
    return null;
  }
}

async function syncPlatformTabs() {
  if (!primaryWindowId) return;
  const tabs = await chrome.tabs.query({ windowId: primaryWindowId }).catch(() => []);
  const { tasks, taskByPlatform } = latestEpisodeTasks(overviewCache);

  const groupIds = tabs.map((t) => t.groupId).filter((g) => g != null && g !== -1);
  if (platformGroupId && !groupIds.includes(platformGroupId)) platformGroupId = null;

  const platformTabs = [];
  const ungroupIds = [];
  for (const t of tabs) {
    if (t.id === homeTabId || t.pinned) continue;
    const { platform, isLogin } = resolveTabPlatform(t.url, tabPlatformMap[t.id] || null, siteBase);
    if (platform) {
      tabPlatformMap[t.id] = platform;
      platformTabs.push({ tab: t, pid: platform, isLogin });
    } else if (tabPlatformMap[t.id] || (platformGroupId && t.groupId === platformGroupId)) {
      delete tabPlatformMap[t.id];
      if (t.groupId !== -1) ungroupIds.push(t.id);
    }
  }

  if (ungroupIds.length) {
    await chrome.tabs.ungroup(ungroupIds).catch(() => {});
  }

  if (platformTabs.length) {
    const tabIds = platformTabs.map((x) => x.tab.id);
    try {
      const targetGroup = platformGroupId ? { groupId: platformGroupId } : { createProperties: { windowId: primaryWindowId } };
      platformGroupId = await chrome.tabs.group({ ...targetGroup, tabIds });
      const meta = computeGroupMeta(tasks);
      await chrome.tabGroups.update(platformGroupId, { title: meta.title, color: meta.color }).catch(() => {});
    } catch {
      platformGroupId = null;
    }

    for (const { tab, pid, isLogin } of platformTabs) {
      const title = formatPlatformTitle(pid, taskByPlatform[pid], siteName, { isLogin });
      chrome.tabs.sendMessage(tab.id, { type: 'SET_TAB_TITLE', title }).catch(() => {});
    }
  }
  if (chrome.storage.session) {
    await chrome.storage.session.set({ tabPlatformMap }).catch(() => {});
  }
}

async function refreshAll() {
  await loadState();
  await fetchOverview();
  await ensurePrimaryWindowAndHomeTab();
  await syncPlatformTabs();
}

async function focusHome(urlPath = '') {
  await loadState();
  await ensurePrimaryWindowAndHomeTab();
  if (!homeTabId || !primaryWindowId) return { ok: false };
  const update = { active: true };
  if (urlPath && maitianOrigin) update.url = `${maitianOrigin}${urlPath}`;
  await chrome.tabs.update(homeTabId, update).catch(() => {});
  await chrome.windows.update(primaryWindowId, { focused: true }).catch(() => {});
  return { ok: true };
}

async function focusPlatform(platformId, fallbackUrl = '') {
  await loadState();
  await ensurePrimaryWindowAndHomeTab();
  if (!primaryWindowId) return { ok: false };

  const tabs = await chrome.tabs.query({ windowId: primaryWindowId }).catch(() => []);
  const existing = tabs.find((t) => t.id !== homeTabId && resolveTabPlatform(t.url, tabPlatformMap[t.id] || null, siteBase).platform === platformId);
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true }).catch(() => {});
    await chrome.windows.update(primaryWindowId, { focused: true }).catch(() => {});
    return { ok: true, tabId: existing.id, opened: false };
  }

  const targetUrl = fallbackUrl || PLATFORMS[platformId]?.loginUrl || (platformId === 'zsz' && siteBase ? siteBase : '');
  if (!targetUrl) return { ok: false, error: '没有可打开的平台地址' };

  const created = await chrome.tabs.create({ windowId: primaryWindowId, url: targetUrl, active: true }).catch(() => null);
  if (created) {
    tabPlatformMap[created.id] = platformId;
    await chrome.windows.update(primaryWindowId, { focused: true }).catch(() => {});
    await enqueue(() => syncPlatformTabs());
  }
  return { ok: Boolean(created), tabId: created?.id || null, opened: true };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('maitian-sync', { periodInMinutes: 0.25 });
  enqueue(refreshAll);
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('maitian-sync', { periodInMinutes: 0.25 });
  enqueue(refreshAll);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'maitian-sync') enqueue(refreshAll);
});

chrome.windows.onCreated.addListener((win) => {
  if (win.type !== 'normal') return;
  enqueue(ensurePrimaryWindowAndHomeTab);
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  if (tabPlatformMap[tabId]) {
    delete tabPlatformMap[tabId];
    chrome.storage.session?.set({ tabPlatformMap }).catch(() => {});
  }
  if (info.isWindowClosing || tabId !== homeTabId || !maitianOrigin) return;
  enqueue(async () => {
    homeTabId = null;
    await ensurePrimaryWindowAndHomeTab();
  });
});

chrome.tabs.onMoved.addListener((tabId) => {
  if (tabId !== homeTabId) return;
  enqueue(ensurePrimaryWindowAndHomeTab);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tabId === homeTabId && changeInfo.url && isExternalNavFromHome(changeInfo.url, maitianOrigin)) {
    const extUrl = changeInfo.url;
    enqueue(async () => {
      await chrome.tabs.create({ windowId: primaryWindowId, url: extUrl, active: true }).catch(() => {});
      await chrome.tabs.update(homeTabId, { url: `${maitianOrigin}/` }).catch(() => {});
    });
    return;
  }

  if (tabId === homeTabId && changeInfo.pinned === false) {
    enqueue(ensurePrimaryWindowAndHomeTab);
    return;
  }

  if (tabId !== homeTabId && changeInfo.url && maitianOrigin && isMaitianUrl(changeInfo.url, maitianOrigin) && !isSetupPage(changeInfo.url, maitianOrigin)) {
    const dupUrl = changeInfo.url;
    enqueue(async () => {
      await ensurePrimaryWindowAndHomeTab();
      if (homeTabId) {
        await chrome.tabs.update(homeTabId, { url: dupUrl, active: true }).catch(() => {});
      }
      await chrome.tabs.remove(tabId).catch(() => {});
    });
    return;
  }

  if (changeInfo.url || changeInfo.status === 'complete') {
    const resolved = resolveTabPlatform(tab?.url, tabPlatformMap[tabId] || null, siteBase);
    if (resolved.platform || tabPlatformMap[tabId] || (platformGroupId && tab?.groupId === platformGroupId)) {
      enqueue(syncPlatformTabs);
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'MAITIAN_REGISTER_ORIGIN' && msg.origin) {
    maitianOrigin = msg.origin;
    if (sender.tab?.windowId) primaryWindowId = sender.tab.windowId;
    if (sender.tab?.id && !isSetupPage(sender.tab.url, maitianOrigin)) {
      homeTabId = sender.tab.id;
    }
    enqueue(async () => {
      await saveState();
      await refreshAll();
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'PLATFORM_TAB_READY' && sender.tab?.id) {
    enqueue(async () => {
      if (!overviewCache && maitianOrigin) await fetchOverview();
      await syncPlatformTabs();
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'FOCUS_HOME') {
    enqueue(() => focusHome(msg.urlPath || '')).then(sendResponse);
    return true;
  }

  if (msg.type === 'FOCUS_PLATFORM') {
    enqueue(() => focusPlatform(msg.platform, msg.url)).then(sendResponse);
    return true;
  }

  if (msg.type === 'REFRESH') {
    enqueue(async () => {
      await refreshAll();
      const tabs = primaryWindowId ? await chrome.tabs.query({ windowId: primaryWindowId }).catch(() => []) : [];
      const openPlatforms = [...new Set(tabs.filter((t) => t.id !== homeTabId).map((t) => resolveTabPlatform(t.url, tabPlatformMap[t.id] || null, siteBase).platform).filter(Boolean))];
      return { ok: true, maitianOrigin, overview: overviewCache, openPlatforms, siteName };
    }).then(sendResponse);
    return true;
  }

  if (msg.type === 'GET_STATE') {
    enqueue(async () => {
      await loadState();
      if (!overviewCache && maitianOrigin) await fetchOverview();
      const tabs = primaryWindowId ? await chrome.tabs.query({ windowId: primaryWindowId }).catch(() => []) : [];
      const openPlatforms = [...new Set(tabs.filter((t) => t.id !== homeTabId).map((t) => resolveTabPlatform(t.url, tabPlatformMap[t.id] || null, siteBase).platform).filter(Boolean))];
      return { ok: true, maitianOrigin, overview: overviewCache, openPlatforms, siteName };
    }).then(sendResponse);
    return true;
  }

  if (msg.type === 'MARK_PUBLISHED') {
    enqueue(async () => {
      if (!maitianOrigin) return { ok: false, error: '未连接到麦田' };
      const r = await fetch(`${maitianOrigin}/api/action`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'mark', id: msg.episodeId, platform: msg.platform, state: 'published', note: '在工作台侧边栏标记' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: j.error || '标记失败' };
      await refreshAll();
      return { ok: true, overview: overviewCache };
    }).then(sendResponse);
    return true;
  }

  return false;
});
