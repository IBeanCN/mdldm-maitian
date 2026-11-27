// 麦田工作台 Chrome 扩展引导页（/workspace-setup）与 CDP 打开 chrome://extensions 辅助
// 注意：本模块不 import feishu.mjs 或 db.mjs，保持独立轻量。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
export const EXT_DIR = path.resolve(ROOT, 'extensions', 'maitian-workspace');

export async function openExtensionsPage(chromePort = 9333) {
  let ver;
  try {
    const r = await fetch(`http://127.0.0.1:${chromePort}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) throw new Error('专用 Chrome 调试端口不可用');
    ver = await r.json();
  } catch {
    throw new Error(`连不上专用 Chrome（端口 ${chromePort}），请先用 ./start.sh 启动麦田`);
  }

  let wsUrl;
  try { wsUrl = new URL(ver.webSocketDebuggerUrl); } catch { throw new Error('专用 Chrome 返回了无效的调试地址'); }
  if (wsUrl.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(wsUrl.hostname) || Number(wsUrl.port) !== Number(chromePort)) {
    throw new Error('专用 Chrome 调试地址校验未通过');
  }

  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('打开 chrome://extensions 超时'));
    }, 5000);
    timer.unref?.();

    ws.onopen = () => {
      ws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'chrome://extensions', background: false } }));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        ws.close();
        if (msg.error) reject(new Error(msg.error.message || '打开扩展管理页失败'));
        else resolve({ ok: true, targetId: msg.result?.targetId || null });
      } catch { /* ignore */ }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('连接专用 Chrome 调试通道失败'));
    };
  });
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function workspaceSetupPage({ extDir = EXT_DIR, webPort = 8787 } = {}) {
  const extDirEsc = escHtml(extDir);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>麦田工作台 · 扩展安装引导</title>
<link rel="icon" href="/static/icon-180.png">
<style>
:root{--bg:#f5f5f7;--card:#fff;--t1:#1d1d1f;--t2:#6e6e73;--line:rgba(0,0,0,.08);--accent:#0071e3;--good:#1f9d47;--warn:#d97706}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--t1);font-family:-apple-system,"PingFang SC","SF Pro Text",sans-serif;line-height:1.6;padding:28px 18px 60px}
.wrap{max-width:740px;margin:0 auto}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px}
.top h1{margin:0;font-size:26px;letter-spacing:-.02em}
.top a{color:var(--accent);text-decoration:none;font-size:14px;font-weight:500}
.card{background:var(--card);border-radius:18px;padding:20px 22px;box-shadow:0 4px 20px rgba(0,0,0,.04),0 0 0 1px rgba(0,0,0,.04);margin-bottom:16px}
.status{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.badge{display:inline-flex;align-items:center;gap:8px;font-size:15px;font-weight:600}
.badge.ok{color:var(--good)}.badge.wait{color:var(--warn)}
.step{display:flex;gap:14px;align-items:flex-start}
.num{width:28px;height:28px;border-radius:50%;background:var(--accent);color:#fff;font-weight:700;font-size:14px;display:flex;align-items:center;justify-content:center;flex:none;margin-top:2px}
.step h2{margin:0 0 6px;font-size:16px}
.step p{margin:0 0 10px;font-size:13.5px;color:var(--t2)}
pre{margin:8px 0 12px;background:#f5f5f7;border-radius:10px;padding:10px 12px;font:12.5px/1.5 ui-monospace,"SF Mono",Menlo,monospace;word-break:break-all;white-space:pre-wrap;border:1px solid var(--line)}
.btns{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.btn{font:inherit;font-size:13.5px;font-weight:500;padding:8px 16px;border-radius:999px;border:0;background:rgba(0,0,0,.06);color:var(--t1);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
.btn:hover{background:rgba(0,0,0,.1)}.btn.pri{background:var(--accent);color:#fff}.btn.pri:hover{background:#0062c4}.btn:disabled{opacity:.5;cursor:default}
.msg{font-size:12.5px;color:var(--t2)}
ol.sub{margin:8px 0 0;padding-left:18px;font-size:13.5px;color:var(--t2)}
ol.sub li{margin:4px 0}
code{background:rgba(0,0,0,.05);padding:1px 6px;border-radius:6px;font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12.5px}
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>🌾 麦田工作台 · 扩展安装引导</h1>
    <a href="/p#/system">‹ 返回系统设置</a>
  </div>

  <div class="card status" id="ws-status">
    <div>
      <div class="badge wait" id="ws-badge">⏳ 等待工作台扩展生效…</div>
      <div style="font-size:13px;color:var(--t2);margin-top:4px" id="ws-desc">装好一次后永久保存在专用 Chrome（端口 ${Number(webPort) || 8787} 关联目录）里，后续启动自动生效。</div>
    </div>
    <a class="btn pri" id="ws-home" href="/" style="display:none">返回麦田大屏</a>
  </div>

  <div class="card step">
    <div class="num">1</div>
    <div style="flex:1;min-width:0">
      <h2>打开 Chrome 扩展管理页</h2>
      <p>点击下方按钮会在当前专用 Chrome 里新开 <code>chrome://extensions</code> 标签页。</p>
      <div class="btns">
        <button type="button" class="btn pri" id="open-ext">打开扩展管理页（chrome://extensions）</button>
        <button type="button" class="btn" id="copy-ext-url">复制 chrome://extensions</button>
        <span class="msg" id="open-msg" role="status"></span>
      </div>
    </div>
  </div>

  <div class="card step">
    <div class="num">2</div>
    <div style="flex:1;min-width:0">
      <h2>复制本地工作台扩展目录</h2>
      <p>这是本仓库自带的 MV3 工作台扩展（负责首 Tab 锁死、平台彩色分组与右侧 Side Panel）。</p>
      <pre id="ext-path">${extDirEsc}</pre>
      <div class="btns">
        <button type="button" class="btn pri" id="copy-path">一键复制扩展路径</button>
        <span class="msg" id="copy-msg" role="status"></span>
      </div>
    </div>
  </div>

  <div class="card step">
    <div class="num">3</div>
    <div style="flex:1;min-width:0">
      <h2>在扩展管理页加载它（仅需一次）</h2>
      <ol class="sub">
        <li>打开 <code>chrome://extensions</code> 右上角的 <b>开发者模式</b> 开关。</li>
        <li>点击左上角 <b>加载已解压的扩展程序</b>。</li>
        <li>在弹出的文件夹选择框里按 <code>Cmd + Shift + G</code>，粘贴第 2 步复制的路径并回车确认。</li>
        <li>切回本引导页，上方状态会自动变为 <b>✅ 工作台扩展已生效</b>。</li>
      </ol>
    </div>
  </div>

  <div class="card step">
    <div class="num">4</div>
    <div style="flex:1;min-width:0">
      <h2>固定侧边栏图标（推荐）</h2>
      <p>点击 Chrome 地址栏右侧的「拼图」图标，把 <b>麦田工作台</b> 图钉固定到工具栏；点一下即可随时打开右侧工作台 Side Panel。</p>
    </div>
  </div>
</div>

<script>
const extPath = ${JSON.stringify(extDir).replace(/</g, '\\u003c')};
function checkInstalled() {
  if (document.documentElement.dataset.maitianWorkspace !== '1') return false;
  const badge = document.getElementById('ws-badge');
  const desc = document.getElementById('ws-desc');
  const home = document.getElementById('ws-home');
  badge.className = 'badge ok';
  badge.textContent = '✅ 工作台扩展已生效';
  desc.textContent = '首 Tab 锁定、平台 Tab 分组与右侧 Side Panel 已准备就绪。';
  home.style.display = 'inline-flex';
  return true;
}
checkInstalled();
window.addEventListener('maitian-workspace-ready', checkInstalled);
setInterval(checkInstalled, 1000);

async function copyText(text, msgEl, okText) {
  try {
    await navigator.clipboard.writeText(text);
    msgEl.textContent = okText;
  } catch {
    msgEl.textContent = '浏览器拒绝自动复制，请手动选择上方文字复制';
  }
}
document.getElementById('copy-path').onclick = () => copyText(extPath, document.getElementById('copy-msg'), '已复制路径 ✓');
document.getElementById('copy-ext-url').onclick = () => copyText('chrome://extensions', document.getElementById('open-msg'), '已复制 chrome://extensions ✓');
document.getElementById('open-ext').onclick = async (e) => {
  const btn = e.currentTarget, msg = document.getElementById('open-msg');
  btn.disabled = true; msg.textContent = '正在打开…';
  try {
    const r = await fetch('/api/workspace/open-extensions', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || '打开失败');
    msg.textContent = '已在新标签页打开，请按第 3 步操作 ✓';
  } catch (err) {
    msg.textContent = err.message + '（可手动复制 chrome://extensions 到地址栏打开）';
  } finally {
    btn.disabled = false;
  }
};
</script>
</body>
</html>`;
}
