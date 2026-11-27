(() => {
  let managedTitle = null;
  let applying = false;

  function applyTitle() {
    if (!managedTitle || document.title === managedTitle) return;
    applying = true;
    try { document.title = managedTitle; }
    finally { setTimeout(() => { applying = false; }, 0); }
  }

  const observer = new MutationObserver(() => {
    if (!applying && managedTitle && document.title !== managedTitle) applyTitle();
  });
  if (document.head) {
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'SET_TAB_TITLE' && typeof msg.title === 'string') {
      managedTitle = msg.title;
      applyTitle();
    }
  });

  chrome.runtime.sendMessage({
    type: 'PLATFORM_TAB_READY',
    url: location.href,
  }).catch(() => {});
})();
