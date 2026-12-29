import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type { AiHostId, ArtifactMeta, CommentItem, ProjectManifest, ProjectSnapshot } from '@antielement/shared';
import { resolveLocale, type SupportedLocale } from '@antielement/shared/i18n';
import { APP_VERSION } from '@antielement/shared/version';
import {
  buildCommentsPrompt, createPaneTranslator, formatArtifactKindLabel,
  formatCommentAnchor, normalizePaneArtifactKind,
  type PaneMessageKey, type PolymorphicCommentAnchor,
} from './i18n';
import {
  getHostCommandToken,
  isMotionCommentAnchor,
  type CommentWithMotionResolution,
} from './motionAnchor';

type PolymorphicArtifactMeta = Omit<ArtifactMeta, 'kind'> & {
  kind?: string;
  refs?: Array<{ artifactId: string; kind: string; alias: string }>;
};

interface StudioStatePayload {
  daemonOnline: boolean;
  daemonInfo?: { pid: number; port: number; host: string };
  clientHost?: AiHostId;
  appLocale?: SupportedLocale;
  projects: ProjectManifest[];
  activeProjectId?: string;
  activeArtifactId?: string;
  snapshot?: ProjectSnapshot;
  comments?: CommentItem[];
  error?: string;
}

type StatusFeedback =
  | { key: PaneMessageKey; params?: Record<string, string | number> }
  | { raw: string }
  | null;

type QuickDeliveryMode = 'send' | 'attach';

const app = new App({ name: 'vibit', version: APP_VERSION }, {});

let state: StudioStatePayload | null = null;
let selectedProjectId: string | undefined;
let selectedArtifactId: string | undefined;
let commentFilter: 'open' | 'all' = 'open';
let isLoading = true;
let isSending = false;
let isOpeningDesktop = false;
let isRefreshing = false;
let statusFeedback: StatusFeedback = null;
let quickDeliveryMode: QuickDeliveryMode = 'send';
let quickFeedback: StatusFeedback = null;
let activeQuickCmdId: string | null = null;
let hostLocale: string | undefined;

function getActiveLocale(): SupportedLocale {
  if (state?.appLocale) return state.appLocale;
  const candidates: string[] = [];
  if (hostLocale) candidates.push(hostLocale);
  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
    if (navigator.language) candidates.push(navigator.language);
  }
  return resolveLocale('system', candidates);
}

const mainEl = document.getElementById('pane-main') as HTMLElement;
const badgeEl = document.getElementById('daemon-badge') as HTMLElement;
const refreshBtn = document.getElementById('refresh-btn') as HTMLButtonElement;

async function copyTextFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below.
  }
  try {
    const area = document.createElement('textarea');
    Object.assign(area.style, { position: 'fixed', opacity: '0' });
    area.value = text;
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

interface QuickCommandSpec {
  id: string;
  tag: string;
  labelKey: PaneMessageKey;
  hintKey: PaneMessageKey;
  badgeCount?: number;
  buildPrompt: (t: ReturnType<typeof createPaneTranslator>) => string;
}

function renderQuickCommandsCard(
  t: ReturnType<typeof createPaneTranslator>,
  project: ProjectManifest | undefined,
  artifactId: string | undefined,
  openCommentsCount: number,
  canSendMessage: boolean,
  canUpdateContext: boolean,
): HTMLElement {
  const card = document.createElement('section');
  card.className = 'card';

  const top = document.createElement('div');
  top.className = 'row';
  top.style.marginBottom = '8px';

  const label = document.createElement('p');
  label.className = 'section-label';
  label.style.margin = '0';
  label.textContent = t('pane.quickCommandsHeading');
  top.appendChild(label);

  if (canSendMessage && canUpdateContext) {
    const modeSwitch = document.createElement('div');
    modeSwitch.className = 'mode-switch';

    const sendPill = document.createElement('button');
    sendPill.type = 'button';
    sendPill.className = `mode-pill${quickDeliveryMode === 'send' ? ' active' : ''}`;
    sendPill.textContent = t('pane.modeSend');
    sendPill.addEventListener('click', () => {
      quickDeliveryMode = 'send';
      clearAndRender();
    });

    const attachPill = document.createElement('button');
    attachPill.type = 'button';
    attachPill.className = `mode-pill${quickDeliveryMode === 'attach' ? ' active' : ''}`;
    attachPill.textContent = t('pane.modeAttach');
    attachPill.addEventListener('click', () => {
      quickDeliveryMode = 'attach';
      clearAndRender();
    });

    modeSwitch.append(sendPill, attachPill);
    top.appendChild(modeSwitch);
  }

  card.appendChild(top);

  const activeArtifactTitle =
    project && artifactId
      ? project.artifacts.find((a) => a.id === artifactId)?.title ?? artifactId
      : undefined;

  const commentsCmdPrefix = getHostCommandToken(state?.clientHost, 'design-comments');
  const dsCmdPrefix = getHostCommandToken(state?.clientHost, 'design-system');
  const motionCmdPrefix = getHostCommandToken(state?.clientHost, 'motion-video');

  const commands: QuickCommandSpec[] = [
    {
      id: 'comments',
      tag: commentsCmdPrefix,
      labelKey: 'pane.cmdCommentsLabel',
      hintKey: 'pane.cmdCommentsHint',
      badgeCount: openCommentsCount > 0 ? openCommentsCount : undefined,
      buildPrompt: (curT) =>
        project && artifactId
          ? curT('pane.cmdCommentsPromptTargeted', {
              cmd: commentsCmdPrefix,
              projectId: project.id,
              artifactId,
              artifactTitle: activeArtifactTitle ?? artifactId,
            })
          : curT('pane.cmdCommentsPromptGeneric', { cmd: commentsCmdPrefix }),
    },
    {
      id: 'options',
      tag: 'design-options',
      labelKey: 'pane.cmdOptionsLabel',
      hintKey: 'pane.cmdOptionsHint',
      buildPrompt: (curT) =>
        project
          ? curT('pane.cmdOptionsPromptProject', {
              projectId: project.id,
              projectName: project.name,
            })
          : curT('pane.cmdOptionsPromptGeneric'),
    },
    {
      id: 'extract',
      tag: dsCmdPrefix,
      labelKey: 'pane.cmdExtractLabel',
      hintKey: 'pane.cmdExtractHint',
      buildPrompt: (curT) =>
        project
          ? curT('pane.cmdExtractPromptProject', {
              cmd: dsCmdPrefix,
              projectId: project.id,
              projectName: project.name,
            })
          : curT('pane.cmdExtractPromptGeneric', { cmd: dsCmdPrefix }),
    },
    {
      id: 'prototype',
      tag: 'frontend-prototype',
      labelKey: 'pane.cmdPrototypeLabel',
      hintKey: 'pane.cmdPrototypeHint',
      buildPrompt: (curT) =>
        project
          ? curT('pane.cmdPrototypePromptProject', {
              projectId: project.id,
              projectName: project.name,
            })
          : curT('pane.cmdPrototypePromptGeneric'),
    },
    {
      id: 'motion',
      tag: motionCmdPrefix,
      labelKey: 'pane.cmdMotionLabel',
      hintKey: 'pane.cmdMotionHint',
      buildPrompt: (curT) =>
        project
          ? curT('pane.cmdMotionPromptProject', {
              cmd: motionCmdPrefix,
              projectId: project.id,
              projectName: project.name,
            })
          : curT('pane.cmdMotionPromptGeneric', { cmd: motionCmdPrefix }),
    },
  ];

  const grid = document.createElement('div');
  grid.className = 'cmd-grid';

  for (const cmd of commands) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cmd-btn';
    btn.disabled = activeQuickCmdId !== null;

    const head = document.createElement('div');
    head.className = 'cmd-btn-head';

    const title = document.createElement('span');
    title.className = 'cmd-title';
    title.textContent = t(cmd.labelKey);
    head.appendChild(title);

    if (cmd.badgeCount !== undefined) {
      const pill = document.createElement('span');
      pill.className = 'cmd-count-pill';
      pill.textContent = String(cmd.badgeCount);
      head.appendChild(pill);
    }

    const tag = document.createElement('span');
    tag.className = 'cmd-tag';
    tag.textContent = cmd.tag;

    const hint = document.createElement('span');
    hint.className = 'cmd-hint';
    hint.textContent = t(cmd.hintKey);

    btn.append(head, tag, hint);

    btn.addEventListener('click', () => {
      if (activeQuickCmdId !== null) return;
      const currentT = createPaneTranslator(getActiveLocale());
      const cmdLabel = currentT(cmd.labelKey);
      const prompt = cmd.buildPrompt(currentT);
      const effectiveMode: QuickDeliveryMode | 'copy' =
        quickDeliveryMode === 'send' && canSendMessage
          ? 'send'
          : canUpdateContext
            ? 'attach'
            : canSendMessage
              ? 'send'
              : 'copy';

      activeQuickCmdId = cmd.id;
      quickFeedback = null;
      clearAndRender();

      if (effectiveMode === 'send') {
        void app
          .sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          })
          .then((res) => {
            quickFeedback = res.isError
              ? { key: 'pane.hostRejectedMessage' }
              : { key: 'pane.quickSentSuccess', params: { label: cmdLabel } };
          })
          .catch((err) => {
            quickFeedback =
              err instanceof Error ? { raw: err.message } : { key: 'pane.sendFailed' };
          })
          .finally(() => {
            activeQuickCmdId = null;
            clearAndRender();
          });
      } else if (effectiveMode === 'attach') {
        void app
          .updateModelContext({
            content: [{ type: 'text', text: prompt }],
          })
          .then(() => {
            quickFeedback = { key: 'pane.quickAttachedSuccess', params: { label: cmdLabel } };
          })
          .catch((err) => {
            quickFeedback =
              err instanceof Error ? { raw: err.message } : { key: 'pane.updateContextFailed' };
          })
          .finally(() => {
            activeQuickCmdId = null;
            clearAndRender();
          });
      } else {
        void copyTextFallback(prompt)
          .then((copied) => {
            quickFeedback = copied
              ? { key: 'pane.quickCopiedSuccess', params: { label: cmdLabel } }
              : { key: 'pane.quickCopyFailed' };
          })
          .finally(() => {
            activeQuickCmdId = null;
            clearAndRender();
          });
      }
    });

    grid.appendChild(btn);
  }

  card.appendChild(grid);

  if (quickFeedback) {
    const msg = document.createElement('p');
    msg.className = 'feedback-line';
    msg.textContent =
      'key' in quickFeedback ? t(quickFeedback.key, quickFeedback.params) : quickFeedback.raw;
    card.appendChild(msg);
  }

  return card;
}

function clearAndRender(): void {
  const locale = getActiveLocale();
  const t = createPaneTranslator(locale);

  document.documentElement.lang = locale;
  refreshBtn.disabled = isRefreshing;
  refreshBtn.textContent = t('pane.refresh');

  if (isLoading && !state) {
    badgeEl.textContent = t('pane.connectingBadge');
    badgeEl.className = 'badge';
    mainEl.replaceChildren();
    const box = document.createElement('div');
    box.className = 'state-box';
    box.textContent = t('pane.connectingBody');
    mainEl.appendChild(box);
    return;
  }

  if (!state || !state.daemonOnline) {
    badgeEl.textContent = t('pane.offlineBadge');
    badgeEl.className = 'badge badge-warn';
    mainEl.replaceChildren();
    const box = document.createElement('div');
    box.className = 'state-box';
    const title = document.createElement('p');
    title.className = 'state-title';
    title.textContent = t('pane.offlineTitle');
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent = state?.error ?? t('pane.offlineDesc');
    box.append(title, desc);
    mainEl.appendChild(box);
    return;
  }

  badgeEl.textContent = `:${state.daemonInfo?.port ?? ''}`;
  badgeEl.className = 'badge badge-ok';
  mainEl.replaceChildren();

  const caps = app.getHostCapabilities();
  const canSendMessage = Boolean(caps?.message);
  const canUpdateContext = Boolean(caps?.updateModelContext);
  const snapshot = state.snapshot;
  const activeArtifactId = state.activeArtifactId;
  const comments = state.comments ?? [];
  const openComments = comments.filter((c) => c.status === 'open');

  mainEl.appendChild(
    renderQuickCommandsCard(
      t,
      snapshot?.project,
      activeArtifactId,
      openComments.length,
      canSendMessage,
      canUpdateContext,
    ),
  );

  if (state.projects.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'state-box';
    const title = document.createElement('p');
    title.className = 'state-title';
    title.textContent = t('pane.emptyProjectsTitle');
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent = t('pane.emptyProjectsDesc');
    empty.append(title, desc);
    mainEl.appendChild(empty);
    return;
  }

  // Project & Artifact selector card
  const projCard = document.createElement('section');
  projCard.className = 'card';
  const projHead = document.createElement('div');
  projHead.className = 'row';
  projHead.style.marginBottom = '8px';
  const projLabel = document.createElement('p');
  projLabel.className = 'section-label';
  projLabel.style.margin = '0';
  projLabel.textContent = t('pane.projectAndArtifact');
  projHead.appendChild(projLabel);

  if (snapshot && activeArtifactId) {
    const openDesktopBtn = document.createElement('button');
    openDesktopBtn.type = 'button';
    openDesktopBtn.className = 'btn btn-sm';
    openDesktopBtn.disabled = isOpeningDesktop;
    openDesktopBtn.textContent = isOpeningDesktop
      ? t('pane.openingDesktop')
      : t('pane.openDesktopCanvas');
    openDesktopBtn.addEventListener('click', () => {
      if (isOpeningDesktop) return;
      isOpeningDesktop = true;
      statusFeedback = null;
      clearAndRender();
      void app
        .callServerTool({
          name: 'open_artifact',
          arguments: {
            projectId: snapshot.project.id,
            artifactId: activeArtifactId,
            focusWindow: true,
          },
        })
        .catch(() => {
          statusFeedback = { key: 'pane.openDesktopFailed' };
        })
        .finally(() => {
          isOpeningDesktop = false;
          clearAndRender();
        });
    });
    projHead.appendChild(openDesktopBtn);
  }

  const projSelect = document.createElement('select');
  projSelect.className = 'select';
  for (const proj of state.projects) {
    const opt = document.createElement('option');
    opt.value = proj.id;
    opt.textContent = t('pane.projectOption', {
      name: proj.name,
      count: proj.artifacts.filter((a) => !a.archived).length,
    });
    opt.selected = proj.id === state.activeProjectId;
    projSelect.appendChild(opt);
  }
  projSelect.addEventListener('change', () => {
    selectedProjectId = projSelect.value;
    selectedArtifactId = undefined;
    void refreshState();
  });

  projCard.append(projHead, projSelect);

  const activeSnapshotArtifacts = snapshot
    ? (snapshot.project.artifacts.filter((a) => !a.archived) as PolymorphicArtifactMeta[])
    : [];
  const activeArtifactMeta = activeSnapshotArtifacts.find((a) => a.id === activeArtifactId);
  if (snapshot && activeSnapshotArtifacts.length > 0) {
    const artSelect = document.createElement('select');
    artSelect.className = 'select';
    artSelect.style.marginTop = '8px';
    for (const art of activeSnapshotArtifacts) {
      const opt = document.createElement('option');
      opt.value = art.id;
      opt.textContent = t('pane.artifactOptionWithKind', {
        kind: formatArtifactKindLabel(t, art.kind),
        title: art.title,
      });
      opt.selected = art.id === activeArtifactId;
      artSelect.appendChild(opt);
    }
    artSelect.addEventListener('change', () => {
      selectedArtifactId = artSelect.value;
      void refreshState();
    });
    projCard.appendChild(artSelect);

    if (activeArtifactMeta) {
      const metaRow = document.createElement('div');
      metaRow.className = 'artifact-meta-row';
      const normKind = normalizePaneArtifactKind(activeArtifactMeta.kind);
      const kindBadge = document.createElement('span');
      kindBadge.className = `kind-badge kind-${normKind}`;
      kindBadge.textContent = formatArtifactKindLabel(t, normKind);
      metaRow.appendChild(kindBadge);

      const refsCount = activeArtifactMeta.refs?.length ?? (activeArtifactMeta.designSystemId ? 1 : 0);
      if (refsCount > 0) {
        const refsBadge = document.createElement('span');
        refsBadge.className = 'badge';
        refsBadge.textContent = t('pane.artifactRefsBadge', { count: refsCount });
        metaRow.appendChild(refsBadge);
      }
      if (activeArtifactMeta.locked) {
        const lockBadge = document.createElement('span');
        lockBadge.className = 'badge badge-warn';
        lockBadge.textContent = t('pane.artifactLockedBadge');
        metaRow.appendChild(lockBadge);
      }
      projCard.appendChild(metaRow);
    }
  }

  mainEl.appendChild(projCard);

  if (!snapshot || !activeArtifactId) {
    const emptyArt = document.createElement('div');
    emptyArt.className = 'state-box';
    emptyArt.textContent = t('pane.noArtifactsInProject');
    mainEl.appendChild(emptyArt);
    return;
  }

  const visibleComments = commentFilter === 'open' ? openComments : comments;

  // Comments queue card
  const cmtCard = document.createElement('section');
  cmtCard.className = 'card';

  const cmtTop = document.createElement('div');
  cmtTop.className = 'row';
  const cmtLabel = document.createElement('p');
  cmtLabel.className = 'section-label';
  cmtLabel.style.margin = '0';
  cmtLabel.textContent = t('pane.commentsHeading', { count: openComments.length });

  const filterBtn = document.createElement('button');
  filterBtn.type = 'button';
  filterBtn.className = 'btn btn-sm';
  filterBtn.textContent = commentFilter === 'open' ? t('pane.showAll') : t('pane.openOnly');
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
        ? t('pane.sending')
        : t('pane.sendOpenComments', { count: openComments.length });
      sendBtn.addEventListener('click', () => {
        if (isSending || openComments.length === 0) return;
        isSending = true;
        statusFeedback = null;
        clearAndRender();
        const currentT = createPaneTranslator(getActiveLocale());
        const prompt = buildCommentsPrompt(
          snapshot.project,
          activeArtifactId,
          activeArtifactMeta?.kind,
          comments,
          currentT,
          state?.clientHost,
        );
        void app
          .sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          })
          .then((res) => {
            statusFeedback = res.isError
              ? { key: 'pane.hostRejectedMessage' }
              : { key: 'pane.sentCommentsSuccess' };
          })
          .catch((err) => {
            statusFeedback =
              err instanceof Error ? { raw: err.message } : { key: 'pane.sendFailed' };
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
      attachBtn.textContent = t('pane.attachToNextMessage');
      attachBtn.addEventListener('click', () => {
        if (openComments.length === 0) return;
        const currentT = createPaneTranslator(getActiveLocale());
        const prompt = buildCommentsPrompt(
          snapshot.project,
          activeArtifactId,
          activeArtifactMeta?.kind,
          comments,
          currentT,
          state?.clientHost,
        );
        void app
          .updateModelContext({
            content: [{ type: 'text', text: prompt }],
          })
          .then(() => {
            statusFeedback = { key: 'pane.attachedSuccess' };
            clearAndRender();
          })
          .catch((err) => {
            statusFeedback =
              err instanceof Error ? { raw: err.message } : { key: 'pane.updateContextFailed' };
            clearAndRender();
          });
      });
      ctaRow.appendChild(attachBtn);
    }

    cmtCard.appendChild(ctaRow);
  }

  if (statusFeedback) {
    const msg = document.createElement('p');
    msg.className = 'feedback-line';
    msg.textContent = 'key' in statusFeedback ? t(statusFeedback.key) : statusFeedback.raw;
    cmtCard.appendChild(msg);
  }

  const cmtList = document.createElement('div');
  cmtList.className = 'comment-list';
  cmtList.style.marginTop = '10px';

  if (visibleComments.length === 0) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent =
      commentFilter === 'open' ? t('pane.noOpenComments') : t('pane.noCommentsYet');
    cmtList.appendChild(none);
  } else {
    for (const c of visibleComments) {
      const item = document.createElement('div');
      item.className = 'comment-item';

      const head = document.createElement('div');
      head.className = 'row';
      const motionComment = c as CommentWithMotionResolution;
      const anchorEl = document.createElement('span');
      anchorEl.className = 'anchor-code';
      anchorEl.textContent = formatCommentAnchor(
        c.anchor as PolymorphicCommentAnchor,
        motionComment.resolvedMotionAnchor,
      );
      const badgesWrap = document.createElement('div');
      badgesWrap.className = 'btn-group';
      if (isMotionCommentAnchor(c.anchor)) {
        const resStatus = motionComment.resolvedMotionAnchor?.status ?? 'resolved-live';
        const resBadge = document.createElement('span');
        resBadge.className = `badge motion-status-${resStatus}`;
        resBadge.textContent = t(`pane.motionStatus.${resStatus}`);
        badgesWrap.appendChild(resBadge);
      }
      const statusBadge = document.createElement('span');
      statusBadge.className = 'badge';
      statusBadge.textContent =
        c.status === 'resolved' ? t('pane.statusResolved') : t('pane.statusOpen');
      badgesWrap.appendChild(statusBadge);
      head.append(anchorEl, badgesWrap);

      const body = document.createElement('p');
      body.className = 'comment-body';
      body.textContent = c.body;

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-sm';
      toggleBtn.textContent = c.status === 'open' ? t('pane.markResolved') : t('pane.reopen');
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
    const t = createPaneTranslator(getActiveLocale());
    state = {
      daemonOnline: false,
      ...(state?.appLocale ? { appLocale: state.appLocale } : {}),
      projects: [],
      error: error instanceof Error ? error.message : t('pane.refreshError'),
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
  if (ctx.locale) {
    hostLocale = ctx.locale;
    clearAndRender();
  }
};

async function init(): Promise<void> {
  clearAndRender();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx?.locale) hostLocale = ctx.locale;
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
