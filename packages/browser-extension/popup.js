const CANDIDATE_PORTS = Array.from({ length: 21 }, (_, idx) => 47821 + idx);
const CUSTOM_PORT_STORAGE_KEY = 'ae_ext_custom_port';

const dotEl = document.getElementById('dot');
const portEl = document.getElementById('port');
const portBarEl = document.getElementById('port-bar');
const customPortInput = document.getElementById('custom-port');
const applyPortBtn = document.getElementById('apply-port');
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

async function probeSinglePort(port) {
  const base = `http://127.0.0.1:${port}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 700);
    const res = await fetch(`${base}/healthz`, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok === true && data.service === 'antielement-daemon') {
      return { base, port };
    }
  } catch {
    // Port unreachable or not Antielement Daemon
  }
  return null;
}

async function discoverDaemon(preferredPort) {
  const ports = [];
  if (Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 65535) {
    ports.push(preferredPort);
  }
  for (const p of CANDIDATE_PORTS) {
    if (!ports.includes(p)) ports.push(p);
  }

  // Probe preferred/default port first for instant hit, then scan remaining range in parallel batches
  const firstHit = await probeSinglePort(ports[0]);
  if (firstHit) return firstHit;

  const rest = ports.slice(1);
  for (let i = 0; i < rest.length; i += 7) {
    const batch = rest.slice(i, i + 7);
    const results = await Promise.all(batch.map((p) => probeSinglePort(p)));
    const found = results.find(Boolean);
    if (found) return found;
  }
  return null;
}

async function connectAndLoadProjects(preferredPort) {
  activeDaemonBase = null;
  captureBtn.disabled = true;
  portEl.textContent = 'probing…';
  dotEl.className = 'dot';

  const found = await discoverDaemon(preferredPort);
  if (!found) {
    dotEl.className = 'dot err';
    portEl.textContent = 'offline';
    projectSel.innerHTML = '<option value="">Daemon offline</option>';
    portBarEl?.classList.add('open');
    showMsg(
      'err',
      'Antielement Design Daemon not found on 47821–47841. Open the desktop app or enter its port above.',
    );
    return;
  }

  activeDaemonBase = found.base;
  dotEl.className = 'dot ok';
  portEl.textContent = `:${found.port}`;
  msgEl.className = 'msg';
  portBarEl?.classList.remove('open');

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

  const savedPort = Number.parseInt(localStorage.getItem(CUSTOM_PORT_STORAGE_KEY) || '', 10);
  if (Number.isInteger(savedPort) && customPortInput) {
    customPortInput.value = String(savedPort);
  }
  await connectAndLoadProjects(Number.isInteger(savedPort) ? savedPort : undefined);
}

portEl?.addEventListener('click', () => {
  portBarEl?.classList.toggle('open');
  if (portBarEl?.classList.contains('open')) {
    customPortInput?.focus();
  }
});

applyPortBtn?.addEventListener('click', () => {
  const parsed = Number.parseInt(customPortInput?.value || '', 10);
  if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
    localStorage.setItem(CUSTOM_PORT_STORAGE_KEY, String(parsed));
    void connectAndLoadProjects(parsed);
  } else {
    localStorage.removeItem(CUSTOM_PORT_STORAGE_KEY);
    void connectAndLoadProjects(undefined);
  }
});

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
      onConflict: 'unique',
    });

    if (!resp || !resp.ok) {
      throw new Error(resp?.error || 'Capture failed.');
    }
    const savedId = resp.result?.artifactId || artifactId;
    const twNote = resp.result?.tailwindCompiled ? ' (Tailwind compiled)' : '';
    showMsg('ok', `Captured to ${projectId} / ${savedId}${twNote}. Opened in Antielement Design.`);
    captureBtn.textContent = 'Captured ✓';
  } catch (err) {
    showMsg('err', err instanceof Error ? err.message : String(err));
    captureBtn.disabled = false;
    captureBtn.textContent = 'Capture Active Tab to Canvas';
    busy = false;
  }
});

void init();
