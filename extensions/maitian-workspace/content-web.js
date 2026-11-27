(() => {
  const isMaitian =
    Boolean(document.querySelector('link[rel="manifest"][href="/manifest.webmanifest"]')) ||
    document.title.includes('麦田');
  if (!isMaitian) return;

  document.documentElement.dataset.maitianWorkspace = '1';
  window.dispatchEvent(new CustomEvent('maitian-workspace-ready'));

  chrome.runtime.sendMessage({
    type: 'MAITIAN_REGISTER_ORIGIN',
    origin: location.origin,
  }).catch(() => {});

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    if (e.data?.source !== 'maitian-web' || e.data?.type !== 'focus-platform') return;
    chrome.runtime.sendMessage({
      type: 'FOCUS_PLATFORM',
      platform: e.data.platform,
      url: e.data.url || '',
    }).catch(() => {});
  });
})();
