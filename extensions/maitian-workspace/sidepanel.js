import { latestEpisodeTasks } from './lib/rules.js';

const main = document.getElementById('main');
const toastEl = document.getElementById('toast');
let state = { maitianOrigin: '', overview: null, openPlatforms: [], siteName: '知识站' };
let selectedEpisodeId = null;
const episodeDetailCache = new Map();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  setTimeout(() => { toastEl.hidden = true; }, 2200);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text || '');
    showToast(`已复制${label}`);
  } catch {
    showToast('复制失败，请手动复制');
  }
}

async function fetchEpisodeDetail(id) {
  if (!state.maitianOrigin || !id) return null;
  if (episodeDetailCache.has(id)) return episodeDetailCache.get(id);
  try {
    const r = await fetch(`${state.maitianOrigin}/api/episode?id=${encodeURIComponent(id)}`, { credentials: 'include', cache: 'no-store' });
    if (!r.ok) return null;
    const data = await r.json();
    episodeDetailCache.set(id, data);
    return data;
  } catch {
    return null;
  }
}

function renderCopyFields(copy) {
  if (!copy) return '<div class="pdetail">未读到文案快照</div>';
  const parts = [];
  if (copy.title) parts.push(`<div class="copy-field"><div class="copy-head"><span>标题</span><button type="button" class="btn" data-copy="title">复制标题</button></div><div class="copy-txt">${esc(copy.title)}</div></div>`);
  if (copy.body) parts.push(`<div class="copy-field"><div class="copy-head"><span>正文 / 描述</span><button type="button" class="btn" data-copy="body">复制正文</button></div><div class="copy-txt">${esc(copy.body)}</div></div>`);
  if (copy.tags?.length) {
    const tagsStr = copy.tags.map((x) => `#${x}`).join(' ');
    parts.push(`<div class="copy-field"><div class="copy-head"><span>标签 / 话题</span><button type="button" class="btn" data-copy="tags">复制标签</button></div><div class="copy-txt">${esc(tagsStr)}</div></div>`);
  }
  return parts.join('') || '<div class="pdetail">暂无文案字段</div>';
}

function render() {
  const ov = state.overview;
  if (!state.maitianOrigin || !ov) {
    main.innerHTML = '<div class="card empty">尚未连接到麦田大屏。<br>请先在第一个标签页打开麦田并点右上角「刷新」。</div>';
    return;
  }

  const eps = ov.episodes || [];
  if (!eps.length) {
    main.innerHTML = '<div class="card empty">还没有登记的发布期数。</div>';
    return;
  }

  const defEp = latestEpisodeTasks(ov).episode;
  const ep = eps.find((e) => e.id === selectedEpisodeId) || defEp || eps[0];
  selectedEpisodeId = ep.id;
  const openSet = new Set(state.openPlatforms || []);

  const options = eps.slice(0, 20).map((e) =>
    `<option value="${esc(e.id)}" ${e.id === ep.id ? 'selected' : ''}>第 ${esc(e.episode)} 期 · ${esc(e.nick || e.short)}</option>`
  ).join('');

  const rows = (ep.tasks || []).map((t) => {
    const isOpen = openSet.has(t.platform);
    const needClick = t.state === 'awaiting_user' || t.state === 'filled';
    return `<div class="card" data-platform="${esc(t.platform)}">
      <div class="prow">
        <span class="pname">${esc(t.name)}</span>
        <span class="chip ${esc(t.state)}">${esc(t.stateCn)}</span>
      </div>
      ${t.detail ? `<div class="pdetail">${esc(t.detail)}</div>` : ''}
      <div class="pacts">
        <button type="button" class="btn ${isOpen ? 'pri' : ''}" data-focus="${esc(t.platform)}" data-url="${esc(t.url || '')}">${isOpen ? '切过去' : '打开'}</button>
        ${needClick ? `<button type="button" class="btn warn" data-mark="${esc(t.platform)}">我已发布</button>` : ''}
      </div>
      <details class="copy-box" data-copy-platform="${esc(t.platform)}">
        <summary>核对 / 复制文案</summary>
        <div class="copy-body"><div class="pdetail">展开加载中…</div></div>
      </details>
    </div>`;
  }).join('');

  main.innerHTML = `<div class="card">
    <select class="ep-pick" id="ep-select" aria-label="选择期数">${options}</select>
    <div class="ep-meta">${ep.schedule ? `定时 ${esc(ep.schedule.replace('T', ' ').slice(0, 16))}` : '立即发布'} · 已发 ${(ep.tasks || []).filter((t) => t.state === 'published').length}/${(ep.tasks || []).filter((t) => t.state !== 'skipped').length}</div>
  </div>${rows}`;
}

async function sync(msgType = 'GET_STATE') {
  const res = await chrome.runtime.sendMessage({ type: msgType }).catch(() => null);
  if (res?.ok) {
    state = res;
    render();
  }
}

document.getElementById('btn-home').onclick = () => chrome.runtime.sendMessage({ type: 'FOCUS_HOME' });
document.getElementById('btn-refresh').onclick = () => { episodeDetailCache.clear(); sync('REFRESH'); };

main.addEventListener('change', (e) => {
  if (e.target.id === 'ep-select') {
    selectedEpisodeId = e.target.value;
    render();
  }
});

main.addEventListener('click', async (e) => {
  const focusBtn = e.target.closest('[data-focus]');
  if (focusBtn) {
    await chrome.runtime.sendMessage({ type: 'FOCUS_PLATFORM', platform: focusBtn.dataset.focus, url: focusBtn.dataset.url || '' });
    return;
  }

  const markBtn = e.target.closest('[data-mark]');
  if (markBtn) {
    const p = markBtn.dataset.mark;
    markBtn.disabled = true;
    const r = await chrome.runtime.sendMessage({ type: 'MARK_PUBLISHED', episodeId: selectedEpisodeId, platform: p }).catch(() => null);
    if (r?.ok) {
      state.overview = r.overview || state.overview;
      episodeDetailCache.delete(selectedEpisodeId);
      showToast('已标记为已发布');
      render();
    } else {
      markBtn.disabled = false;
      showToast(r?.error || '标记失败');
    }
    return;
  }

  const copyBtn = e.target.closest('[data-copy]');
  if (copyBtn) {
    const card = copyBtn.closest('[data-platform]');
    const detail = await fetchEpisodeDetail(selectedEpisodeId);
    const task = detail?.tasks?.find((t) => t.platform === card?.dataset.platform);
    const kind = copyBtn.dataset.copy;
    if (kind === 'title') copyText(task?.copy?.title || '', '标题');
    else if (kind === 'body') copyText(task?.copy?.body || '', '正文');
    else if (kind === 'tags') copyText((task?.copy?.tags || []).map((x) => `#${x}`).join(' '), '标签');
  }
});

main.addEventListener('toggle', async (e) => {
  const details = e.target;
  if (!details.matches?.('details.copy-box') || !details.open) return;
  const p = details.dataset.copyPlatform;
  const body = details.querySelector('.copy-body');
  const detail = await fetchEpisodeDetail(selectedEpisodeId);
  const task = detail?.tasks?.find((t) => t.platform === p);
  body.innerHTML = renderCopyFields(task?.copy);
}, true);

sync('GET_STATE');
