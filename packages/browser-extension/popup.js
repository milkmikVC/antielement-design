const CANDIDATE_PORTS = [47821, 47822, 47823, 47824, 47825];

const dotEl = document.getElementById('dot');
const portEl = document.getElementById('port');
const projectSel = document.getElementById('project');
const artifactInput = document.getElementById('artifact');
const titleInput = document.getElementById('title');
const proposalCheck = document.getElementById('proposal');
const captureBtn = document.getElementById('capture');
const msgEl = document.getElementById('msg');

let activeDaemonBase = null;
let activeTab = null;
let busy = false;

function toSlug(raw, fallback) {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

function showMsg(kind, text) {
  msgEl.className = `msg ${kind}`;
  msgEl.textContent = text;
}

async function discoverDaemon() {
  for (const port of CANDIDATE_PORTS) {
    const base = `http://127.0.0.1:${port}`;
    try {
      const res = await fetch(`${base}/healthz`, { cache: 'no-store' });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && data.ok === true) {
        return { base, port };
      }
    } catch {
      // Try next port
    }
  }
  return null;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;

  if (activeTab?.url) {
    try {
      const u = new URL(activeTab.url);
      const lastSeg = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
      artifactInput.value = toSlug(lastSeg, 'live-capture');
    } catch {
      artifactInput.value = 'live-capture';
    }
  } else {
    artifactInput.value = 'live-capture';
  }
  titleInput.value = (activeTab?.title || 'Captured Page').trim().slice(0, 80);

  const found = await discoverDaemon();
  if (!found) {
    dotEl.className = 'dot err';
    portEl.textContent = 'offline';
    projectSel.innerHTML = '<option value="">Daemon offline</option>';
    showMsg('err', 'Antielement Design Daemon is not running. Open the desktop app first.');
    return;
  }

  activeDaemonBase = found.base;
  dotEl.className = 'dot ok';
  portEl.textContent = `:${found.port}`;

  try {
    const res = await fetch(`${activeDaemonBase}/api/projects`, { cache: 'no-store' });
    const data = await res.json();
    const list = Array.isArray(data.projects) ? data.projects : [];
    projectSel.innerHTML = '';
    if (list.length === 0) {
      projectSel.innerHTML = '<option value="">No projects found</option>';
      showMsg('err', 'Create a project in Antielement Design first.');
      return;
    }
    const lastPid = localStorage.getItem('ae_ext_last_project') || '';
    for (const p of list) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} (${p.id})`;
      if (p.id === lastPid) opt.selected = true;
      projectSel.appendChild(opt);
    }
    captureBtn.disabled = !activeTab?.id;
  } catch (err) {
    dotEl.className = 'dot err';
    showMsg('err', `Failed to load projects: ${err instanceof Error ? err.message : String(err)}`);
  }
}

captureBtn.addEventListener('click', async () => {
  if (busy || !activeDaemonBase || !activeTab?.id) return;
  const projectId = projectSel.value;
  const artifactId = toSlug(artifactInput.value, 'live-capture');
  if (!projectId) {
    showMsg('err', 'Select a target project.');
    return;
  }

  busy = true;
  captureBtn.disabled = true;
  captureBtn.textContent = 'Capturing…';
  msgEl.className = 'msg';

  try {
    localStorage.setItem('ae_ext_last_project', projectId);
    const resp = await chrome.runtime.sendMessage({
      type: 'CAPTURE_ACTIVE_TAB',
      tabId: activeTab.id,
      daemonBase: activeDaemonBase,
      projectId,
      artifactId,
      title: titleInput.value.trim() || activeTab.title || 'Captured Page',
      createProposalFrame: Boolean(proposalCheck.checked),
      lockBaseline: Boolean(proposalCheck.checked),
    });

    if (!resp || !resp.ok) {
      throw new Error(resp?.error || 'Capture failed.');
    }
    const twNote = resp.result?.tailwindCompiled ? ' (Tailwind compiled)' : '';
    showMsg('ok', `Captured to ${projectId} / ${artifactId}${twNote}. Opened in Antielement Design.`);
    captureBtn.textContent = 'Captured ✓';
  } catch (err) {
    showMsg('err', err instanceof Error ? err.message : String(err));
    captureBtn.disabled = false;
    captureBtn.textContent = 'Capture Active Tab to Canvas';
    busy = false;
  }
});

void init();
