/* Antielement Design MV3 Background Service Worker — loopback-only upload */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'CAPTURE_ACTIVE_TAB') {
    return false;
  }

  (async () => {
    const { tabId, daemonBase, projectId, artifactId, title, createProposalFrame, lockBaseline } =
      message;

    if (!tabId || !daemonBase || !projectId || !artifactId) {
      throw new Error('Missing capture parameters.');
    }
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(daemonBase)) {
      throw new Error('Daemon URL must be a local 127.0.0.1 loopback address.');
    }

    const injected = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      files: ['capture-page.js'],
    });

    const snapshot = injected?.[0]?.result;
    if (!snapshot || typeof snapshot.rootHtml !== 'string') {
      throw new Error('Could not capture DOM from the active tab (restricted browser page?).');
    }

    const endpoint = `${daemonBase}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/capture-snapshot`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snapshot,
        title,
        createProposalFrame: Boolean(createProposalFrame),
        lockBaseline: Boolean(lockBaseline),
        openInStudio: true,
        onConflict: message.onConflict || 'unique',
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Daemon rejected capture (HTTP ${res.status})`);
    }
    sendResponse({ ok: true, result: data });
  })().catch((err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });

  return true;
});
