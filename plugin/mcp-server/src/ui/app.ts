import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { CommentItem, ProjectManifest, ProjectSnapshot } from '@antielement/shared';
import { APP_VERSION } from '@antielement/shared/version';

interface StudioStatePayload {
  daemonOnline: boolean;
  daemonInfo?: { pid: number; port: number; host: string };
  projects: ProjectManifest[];
  activeProjectId?: string;
  activeArtifactId?: string;
  snapshot?: ProjectSnapshot;
  comments?: CommentItem[];
  error?: string;
}

interface ArtifactPreviewPayload {
  meta: { id: string; title: string };
  html: string;
}

const app = new App({ name: 'Antielement Studio', version: APP_VERSION }, {});

let state: StudioStatePayload | null = null;
let selectedProjectId: string | undefined;
let selectedArtifactId: string | undefined;
let commentFilter: 'open' | 'all' = 'open';
let previewExpanded = false;
let previewCache: Record<string, ArtifactPreviewPayload> = {};
let isLoading = true;
let isSending = false;
let isRefreshing = false;
let statusMessage = '';

const mainEl = document.getElementById('pane-main') as HTMLElement;
const badgeEl = document.getElementById('daemon-badge') as HTMLElement;
const refreshBtn = document.getElementById('refresh-btn') as HTMLButtonElement;

function formatCommentAnchor(c: CommentItem): string {
  const parts: string[] = [];
  if (c.anchor.frameId) parts.push(`frame="${c.anchor.frameId}"`);
  if (c.anchor.dcId) parts.push(`data-dc-id="${c.anchor.dcId}"`);
  else if (c.anchor.selector) parts.push(c.anchor.selector);
  else parts.push(`${Math.round(c.anchor.xRatio * 100)}%,${Math.round(c.anchor.yRatio * 100)}%`);
  return parts.join(' ');
}

function buildCommentsPrompt(
  project: ProjectManifest,
  artifactId: string,
  comments: CommentItem[],
): string {
  const open = comments.filter((c) => c.status === 'open');
  const lines = open.map(
    (c, idx) =>
      `${idx + 1}. [project="${project.id}" artifact="${artifactId}" ${formatCommentAnchor(c)} commentId="${c.id}"]: ${c.body}`,
  );
  return (
    `Apply the following pinned canvas comments for "${project.name}" (${project.id}) / artifact "${artifactId}", ` +
    `preserving any existing /*EDITMODE-BEGIN*/ user tweaks, update the artifact via upsert_artifact, ` +
    `and mark each applied comment resolved via resolve_comment:\n\n${lines.join('\n')}`
  );
}

function clearAndRender(): void {
  refreshBtn.disabled = isRefreshing;

  if (isLoading && !state) {
    badgeEl.textContent = 'Connecting...';
    badgeEl.className = 'badge';
    mainEl.replaceChildren();
    const box = document.createElement('div');
    box.className = 'state-box';
    box.textContent = 'Loading Antielement Studio state...';
    mainEl.appendChild(box);
    return;
  }

  if (!state || !state.daemonOnline) {
    badgeEl.textContent = 'Offline';
    badgeEl.className = 'badge badge-warn';
    mainEl.replaceChildren();
    const box = document.createElement('div');
    box.className = 'state-box';
    const title = document.createElement('p');
    title.className = 'state-title';
    title.textContent = 'Local Daemon Not Running';
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent =
      state?.error ??
      'Open the Antielement Design Electron app or run "pnpm dev:daemon", then click Refresh.';
    box.append(title, desc);
    mainEl.appendChild(box);
    return;
  }

  badgeEl.textContent = `:${state.daemonInfo?.port ?? ''}`;
  badgeEl.className = 'badge badge-ok';
  mainEl.replaceChildren();

  if (state.projects.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'state-box';
    const title = document.createElement('p');
    title.className = 'state-title';
    title.textContent = 'No Design Projects Yet';
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent =
      'Ask Antigravity to explore design options or create a starter project in the Electron studio.';
    empty.append(title, desc);
    mainEl.appendChild(empty);
    return;
  }

  const snapshot = state.snapshot;
  const activeArtifactId = state.activeArtifactId;
  const comments = state.comments ?? [];

  // Project & Artifact selector card
  const projCard = document.createElement('section');
  projCard.className = 'card';
  const projLabel = document.createElement('p');
  projLabel.className = 'section-label';
  projLabel.textContent = 'Project & Artifact';

  const projSelect = document.createElement('select');
  projSelect.className = 'select';
  for (const proj of state.projects) {
    const opt = document.createElement('option');
    opt.value = proj.id;
    opt.textContent = `${proj.name} (${proj.artifacts.length} artifacts)`;
    opt.selected = proj.id === state.activeProjectId;
    projSelect.appendChild(opt);
  }
  projSelect.addEventListener('change', () => {
    selectedProjectId = projSelect.value;
    selectedArtifactId = undefined;
    previewExpanded = false;
    previewCache = {};
    void refreshState();
  });

  projCard.append(projLabel, projSelect);

  if (snapshot && snapshot.project.artifacts.length > 0) {
    const artSelect = document.createElement('select');
    artSelect.className = 'select';
    artSelect.style.marginTop = '8px';
    for (const art of snapshot.project.artifacts) {
      const opt = document.createElement('option');
      opt.value = art.id;
      opt.textContent = art.title;
      opt.selected = art.id === activeArtifactId;
      artSelect.appendChild(opt);
    }
    artSelect.addEventListener('change', () => {
      selectedArtifactId = artSelect.value;
      previewExpanded = false;
      void refreshState();
    });
    projCard.appendChild(artSelect);
  }

  mainEl.appendChild(projCard);

  if (!snapshot || !activeArtifactId) {
    const emptyArt = document.createElement('div');
    emptyArt.className = 'state-box';
    emptyArt.textContent = 'No artifacts in this project yet.';
    mainEl.appendChild(emptyArt);
    return;
  }

  const caps = app.getHostCapabilities();
  const canSendMessage = Boolean(caps?.message);
  const canUpdateContext = Boolean(caps?.updateModelContext);

  const openComments = comments.filter((c) => c.status === 'open');
  const visibleComments = commentFilter === 'open' ? openComments : comments;

  // Comments queue card
  const cmtCard = document.createElement('section');
  cmtCard.className = 'card';

  const cmtTop = document.createElement('div');
  cmtTop.className = 'row';
  const cmtLabel = document.createElement('p');
  cmtLabel.className = 'section-label';
  cmtLabel.style.margin = '0';
  cmtLabel.textContent = `Canvas Comments (${openComments.length} open)`;

  const filterBtn = document.createElement('button');
  filterBtn.type = 'button';
  filterBtn.className = 'btn btn-sm';
  filterBtn.textContent = commentFilter === 'open' ? 'Show All' : 'Open Only';
  filterBtn.addEventListener('click', () => {
    commentFilter = commentFilter === 'open' ? 'all' : 'open';
    clearAndRender();
  });
  cmtTop.append(cmtLabel, filterBtn);
  cmtCard.appendChild(cmtTop);

  if (canSendMessage || canUpdateContext) {
    const ctaRow = document.createElement('div');
    ctaRow.className = 'btn-group';
    ctaRow.style.marginTop = '8px';

    if (canSendMessage) {
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'btn btn-primary btn-sm';
      sendBtn.disabled = isSending || openComments.length === 0;
      sendBtn.textContent = isSending
        ? 'Sending...'
        : `Send Open Comments to Chat (${openComments.length})`;
      sendBtn.addEventListener('click', () => {
        if (isSending || openComments.length === 0) return;
        isSending = true;
        statusMessage = '';
        clearAndRender();
        const prompt = buildCommentsPrompt(snapshot.project, activeArtifactId, comments);
        void app
          .sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          })
          .then((res) => {
            statusMessage = res.isError
              ? 'Host rejected sending message.'
              : 'Sent open comments to the active conversation.';
          })
          .catch((err) => {
            statusMessage = err instanceof Error ? err.message : 'Failed to send message.';
          })
          .finally(() => {
            isSending = false;
            clearAndRender();
          });
      });
      ctaRow.appendChild(sendBtn);
    }

    if (canUpdateContext) {
      const attachBtn = document.createElement('button');
      attachBtn.type = 'button';
      attachBtn.className = 'btn btn-sm';
      attachBtn.disabled = openComments.length === 0;
      attachBtn.textContent = 'Attach to Next Message';
      attachBtn.addEventListener('click', () => {
        if (openComments.length === 0) return;
        const prompt = buildCommentsPrompt(snapshot.project, activeArtifactId, comments);
        void app
          .updateModelContext({
            content: [{ type: 'text', text: prompt }],
          })
          .then(() => {
            statusMessage = 'Attached pending comments to your next message.';
            clearAndRender();
          })
          .catch((err) => {
            statusMessage = err instanceof Error ? err.message : 'Failed to update context.';
            clearAndRender();
          });
      });
      ctaRow.appendChild(attachBtn);
    }

    cmtCard.appendChild(ctaRow);
  }

  if (statusMessage) {
    const msg = document.createElement('p');
    msg.className = 'feedback-line';
    msg.textContent = statusMessage;
    cmtCard.appendChild(msg);
  }

  const cmtList = document.createElement('div');
  cmtList.className = 'comment-list';
  cmtList.style.marginTop = '10px';

  if (visibleComments.length === 0) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent =
      commentFilter === 'open' ? 'No open comments on this artifact.' : 'No comments yet.';
    cmtList.appendChild(none);
  } else {
    for (const c of visibleComments) {
      const item = document.createElement('div');
      item.className = 'comment-item';

      const head = document.createElement('div');
      head.className = 'row';
      const anchorEl = document.createElement('span');
      anchorEl.className = 'anchor-code';
      anchorEl.textContent = formatCommentAnchor(c);
      const statusBadge = document.createElement('span');
      statusBadge.className = 'badge';
      statusBadge.textContent = c.status;
      head.append(anchorEl, statusBadge);

      const body = document.createElement('p');
      body.className = 'comment-body';
      body.textContent = c.body;

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-sm';
      toggleBtn.textContent = c.status === 'open' ? 'Mark Resolved' : 'Reopen';
      toggleBtn.addEventListener('click', () => {
        toggleBtn.disabled = true;
        const nextStatus = c.status === 'open' ? 'resolved' : 'open';
        void app
          .callServerTool({
            name: 'app_update_comment_status',
            arguments: {
              projectId: snapshot.project.id,
              artifactId: activeArtifactId,
              commentId: c.id,
              status: nextStatus,
            },
          })
          .then(() => refreshState());
      });

      item.append(head, body, toggleBtn);
      cmtList.appendChild(item);
    }
  }
  cmtCard.appendChild(cmtList);
  mainEl.appendChild(cmtCard);

  // Active Artifact mini-preview card
  const previewCard = document.createElement('section');
  previewCard.className = 'card';
  const prevRow = document.createElement('div');
  prevRow.className = 'row';
  const prevLabel = document.createElement('p');
  prevLabel.className = 'section-label';
  prevLabel.style.margin = '0';
  prevLabel.textContent = 'Artifact Preview';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'btn btn-sm';
  prevBtn.textContent = previewExpanded ? 'Hide' : 'Load Preview';
  prevBtn.addEventListener('click', () => {
    previewExpanded = !previewExpanded;
    clearAndRender();
    if (previewExpanded && !previewCache[activeArtifactId]) {
      void app
        .callServerTool({
          name: 'app_get_artifact_preview',
          arguments: { projectId: snapshot.project.id, artifactId: activeArtifactId },
        })
        .then((res) => {
          const detail = res.structuredContent as ArtifactPreviewPayload | undefined;
          if (detail?.html) {
            previewCache[activeArtifactId] = detail;
            clearAndRender();
          }
        });
    }
  });
  prevRow.append(prevLabel, prevBtn);
  previewCard.appendChild(prevRow);

  if (previewExpanded) {
    const cached = previewCache[activeArtifactId];
    if (!cached) {
      const loading = document.createElement('p');
      loading.className = 'muted';
      loading.style.marginTop = '8px';
      loading.textContent = 'Loading artifact preview...';
      previewCard.appendChild(loading);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'preview-frame-wrap';
      const iframe = document.createElement('iframe');
      iframe.className = 'preview-iframe';
      iframe.title = cached.meta.title;
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.srcdoc = cached.html;
      wrap.appendChild(iframe);
      previewCard.appendChild(wrap);
    }
  }

  mainEl.appendChild(previewCard);
}

async function refreshState(): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  clearAndRender();
  try {
    const result = await app.callServerTool({
      name: 'app_get_studio_state',
      arguments: {
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        ...(selectedArtifactId ? { artifactId: selectedArtifactId } : {}),
      },
    });
    if (result.structuredContent) {
      state = result.structuredContent as unknown as StudioStatePayload;
      if (state.activeProjectId) selectedProjectId = state.activeProjectId;
      if (state.activeArtifactId) selectedArtifactId = state.activeArtifactId;
    }
  } catch (error) {
    state = {
      daemonOnline: false,
      projects: [],
      error: error instanceof Error ? error.message : 'Failed to refresh studio state.',
    };
  } finally {
    isLoading = false;
    isRefreshing = false;
    clearAndRender();
  }
}

refreshBtn.addEventListener('click', () => {
  void refreshState();
});

app.ontoolinput = (params) => {
  const args = params.arguments as { projectId?: string; artifactId?: string } | undefined;
  if (args?.projectId) selectedProjectId = args.projectId;
  if (args?.artifactId) selectedArtifactId = args.artifactId;
  isLoading = true;
  clearAndRender();
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    state = result.structuredContent as unknown as StudioStatePayload;
    if (state.activeProjectId) selectedProjectId = state.activeProjectId;
    if (state.activeArtifactId) selectedArtifactId = state.activeArtifactId;
  }
  isLoading = false;
  clearAndRender();
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init(): Promise<void> {
  clearAndRender();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state) {
    await refreshState();
  } else {
    clearAndRender();
  }

  window.setInterval(() => {
    if (!isRefreshing && !isSending) {
      void refreshState();
    }
  }, 4000);
}

void init();
