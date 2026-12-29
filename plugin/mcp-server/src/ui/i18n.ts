import type {
  AiHostId,
  CommentAnchor,
  CommentItem,
  ProjectManifest,
  ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import {
  createTranslator,
  type SupportedLocale,
  type Translator,
} from '@antielement/shared/i18n';
import {
  formatMotionSpatiotemporalAnchor,
  getHostCommandToken,
  isMotionCommentAnchor,
  type CommentWithMotionResolution,
} from './motionAnchor.js';

export const PANE_ARTIFACT_KINDS = [
  'design',
  'design-system',
  'icon',
  'font',
  'palette',
  'logo',
  'motion',
] as const;

export type PaneArtifactKind = (typeof PANE_ARTIFACT_KINDS)[number];

export type PolymorphicCommentAnchor = CommentAnchor & {
  kind?: 'element' | 'glyph' | 'icon' | 'swatch' | 'logo-variant' | 'motion';
  itemKey?: string;
  variantKey?: string;
  label?: string;
};

export const paneEnMessages = {
  'pane.title': 'vibit',
  'pane.refresh': 'Refresh',
  'pane.connectingBadge': 'Connecting...',
  'pane.connectingBody': 'Loading vibit state...',
  'pane.offlineBadge': 'Offline',
  'pane.offlineTitle': 'Local Daemon Not Running',
  'pane.offlineDesc':
    'Open the vibit Electron app or run "pnpm dev:daemon", then click Refresh.',
  'pane.refreshError': 'Failed to refresh studio state.',
  'pane.emptyProjectsTitle': 'No Design Projects Yet',
  'pane.emptyProjectsDesc':
    'Ask your AI assistant to explore design options or create a starter project in the vibit desktop studio.',
  'pane.projectAndArtifact': 'Project & Artifact',
  'pane.openDesktopCanvas': 'Open in Desktop',
  'pane.openingDesktop': 'Opening...',
  'pane.openDesktopFailed': 'Could not open artifact in desktop.',
  'pane.projectOption': '{name} ({count} artifacts)',
  'pane.artifactOptionWithKind': '[{kind}] {title}',
  'pane.noArtifactsInProject': 'No artifacts in this project yet.',
  'pane.kind.design': 'Design',
  'pane.kind.design-system': 'Design System',
  'pane.kind.icon': 'Icon',
  'pane.kind.font': 'Font',
  'pane.kind.palette': 'Palette',
  'pane.kind.logo': 'Logo',
  'pane.kind.motion': 'Motion Video',
  'pane.motionStatus.resolved-live': 'resolved-live',
  'pane.motionStatus.element-missing': 'element-missing',
  'pane.motionStatus.scene-orphaned': 'scene-orphaned',
  'pane.artifactLockedBadge': 'Locked',
  'pane.artifactRefsBadge': '{count} linked',
  'pane.commentsHeading': 'Comments ({count} open)',
  'pane.showAll': 'Show All',
  'pane.openOnly': 'Open Only',
  'pane.sending': 'Sending...',
  'pane.sendOpenComments': 'Send Open Comments to Chat ({count})',
  'pane.attachToNextMessage': 'Attach to Next Message',
  'pane.hostRejectedMessage': 'Host rejected sending message.',
  'pane.sentCommentsSuccess': 'Sent open comments to the active conversation.',
  'pane.sendFailed': 'Failed to send message.',
  'pane.attachedSuccess': 'Attached pending comments to your next message.',
  'pane.updateContextFailed': 'Failed to update context.',
  'pane.noOpenComments': 'No open comments on this artifact.',
  'pane.noCommentsYet': 'No comments yet.',
  'pane.statusOpen': 'open',
  'pane.statusResolved': 'resolved',
  'pane.markResolved': 'Mark Resolved',
  'pane.reopen': 'Reopen',
  'pane.quickCommandsHeading': 'Quick Commands',
  'pane.modeSend': 'Send',
  'pane.modeAttach': 'To Input',
  'pane.quickSentSuccess': 'Sent "{label}" to chat.',
  'pane.quickAttachedSuccess': 'Added "{label}" to your input box — add details and send.',
  'pane.quickCopiedSuccess': 'Copied "{label}" prompt — paste into chat.',
  'pane.quickCopyFailed': 'Could not send or copy prompt.',
  'pane.cmdCommentsLabel': 'Handle Comments',
  'pane.cmdCommentsHint': 'Resolve open pins',
  'pane.cmdCommentsPromptTargeted':
    '{cmd} {projectId} {artifactId} Inspect and resolve all open comments on "{artifactTitle}".',
  'pane.cmdCommentsPromptGeneric':
    '{cmd} Inspect and resolve all open comments on the active Artifact.',
  'pane.cmdOptionsLabel': 'Explore Options',
  'pane.cmdOptionsHint': '2–3 layout directions',
  'pane.cmdOptionsPromptProject':
    'Use design-options to generate 2–3 contrasting layout directions in one canvas artifact for project "{projectName}" ({projectId}), then open it in vibit.',
  'pane.cmdOptionsPromptGeneric':
    'Use design-options to generate 2–3 contrasting layout directions in one vibit canvas artifact.',
  'pane.cmdExtractLabel': 'Design System',
  'pane.cmdExtractHint': 'Opt-in extract or bind',
  'pane.cmdExtractPromptProject':
    '{cmd} Extract or update an isolated Design System v2 artifact for project "{projectName}" ({projectId}) and open it in vibit.',
  'pane.cmdExtractPromptGeneric':
    '{cmd} Extract or create an isolated Design System v2 artifact from the current codebase or brand brief.',
  'pane.cmdPrototypeLabel': 'Build Prototype',
  'pane.cmdPrototypeHint': 'Interactive canvas',
  'pane.cmdPrototypePromptProject':
    'Use frontend-prototype to create or iterate a high-fidelity interactive HTML artifact with EDITMODE tweaks and data-dc-id anchors in project "{projectName}" ({projectId}), then open it in vibit.',
  'pane.cmdPrototypePromptGeneric':
    'Use frontend-prototype to create a high-fidelity interactive HTML artifact in vibit with EDITMODE tweaks and data-dc-id anchors.',
  'pane.cmdMotionLabel': 'Motion Video',
  'pane.cmdMotionHint': 'HyperFrames video',
  'pane.cmdMotionPromptProject':
    '{cmd} Create or iterate a HyperFrames Motion video artifact (kind="motion") with Level A standalone tweens in project "{projectName}" ({projectId}), then open it in vibit.',
  'pane.cmdMotionPromptGeneric':
    '{cmd} Create a HyperFrames Motion video artifact (kind="motion") in vibit with Level A standalone tweens.',
  'pane.promptHeader':
    'Apply the following open comments for "{projectName}" ({projectId}) / {kindLabel} artifact "{artifactId}" (preserving existing locks, EDITMODE tweaks, and item locks), persist the updated artifact, and mark each addressed comment resolved via resolve_comment:',
} as const;

export type PaneMessageKey = keyof typeof paneEnMessages;
export type PaneMessages = Record<PaneMessageKey, string>;

export const paneZhCNMessages: PaneMessages = {
  'pane.title': 'vibit',
  'pane.refresh': '刷新',
  'pane.connectingBadge': '连接中...',
  'pane.connectingBody': '正在加载 vibit 状态...',
  'pane.offlineBadge': '离线',
  'pane.offlineTitle': '本地 Daemon 未运行',
  'pane.offlineDesc':
    '请打开 vibit 桌面端或运行 "pnpm dev:daemon"，然后点击“刷新”。',
  'pane.refreshError': '刷新 Studio 状态失败。',
  'pane.emptyProjectsTitle': '暂无设计项目',
  'pane.emptyProjectsDesc':
    '可以在当前 AI 对话中探索设计方向，或在 vibit 桌面端中创建一个示例项目。',
  'pane.projectAndArtifact': '项目与产物',
  'pane.openDesktopCanvas': '在桌面端打开',
  'pane.openingDesktop': '正在打开...',
  'pane.openDesktopFailed': '无法在桌面端打开该产物。',
  'pane.projectOption': '{name}（{count} 个产物）',
  'pane.artifactOptionWithKind': '[{kind}] {title}',
  'pane.noArtifactsInProject': '该项目下暂无设计产物。',
  'pane.kind.design': '界面原型',
  'pane.kind.design-system': '设计系统',
  'pane.kind.icon': '图标',
  'pane.kind.font': '字体',
  'pane.kind.palette': '色板',
  'pane.kind.logo': '标志',
  'pane.kind.motion': '动态视频',
  'pane.motionStatus.resolved-live': 'resolved-live · 实时锚定',
  'pane.motionStatus.element-missing': 'element-missing · 元素已删',
  'pane.motionStatus.scene-orphaned': 'scene-orphaned · 场景已删',
  'pane.artifactLockedBadge': '已锁定',
  'pane.artifactRefsBadge': '{count} 个关联资产',
  'pane.commentsHeading': '批注（{count} 条未处理）',
  'pane.showAll': '显示全部',
  'pane.openOnly': '仅看未处理',
  'pane.sending': '发送中...',
  'pane.sendOpenComments': '发送未处理批注到对话 ({count})',
  'pane.attachToNextMessage': '附加到下条消息',
  'pane.hostRejectedMessage': '宿主拒绝发送消息。',
  'pane.sentCommentsSuccess': '已将未处理批注发送到当前对话。',
  'pane.sendFailed': '发送消息失败。',
  'pane.attachedSuccess': '已将待处理批注附加到你的下条消息。',
  'pane.updateContextFailed': '更新上下文失败。',
  'pane.noOpenComments': '当前产物暂无未处理批注。',
  'pane.noCommentsYet': '暂无批注。',
  'pane.statusOpen': '未处理',
  'pane.statusResolved': '已解决',
  'pane.markResolved': '标记解决',
  'pane.reopen': '重新打开',
  'pane.quickCommandsHeading': '快捷命令',
  'pane.modeSend': '直接发送',
  'pane.modeAttach': '附到输入框',
  'pane.quickSentSuccess': '已发送「{label}」到对话。',
  'pane.quickAttachedSuccess': '已将「{label}」附加到输入框，补充说明后发送即可。',
  'pane.quickCopiedSuccess': '已复制「{label}」提示词，可粘贴到对话输入框。',
  'pane.quickCopyFailed': '无法发送或复制提示词。',
  'pane.cmdCommentsLabel': '处理批注',
  'pane.cmdCommentsHint': '解决当前未处理批注',
  'pane.cmdCommentsPromptTargeted':
    '{cmd} {projectId} {artifactId} 检查并处理产物「{artifactTitle}」上所有未解决的批注。',
  'pane.cmdCommentsPromptGeneric':
    '{cmd} 检查并处理当前活动产物上所有未解决的批注。',
  'pane.cmdOptionsLabel': '探索多方向',
  'pane.cmdOptionsHint': '生成 2–3 套布局方案',
  'pane.cmdOptionsPromptProject':
    '请使用 design-options 技能，在项目「{projectName}」({projectId}) 的同一画布中生成 2–3 套对比鲜明的布局方向方案，完成后在桌面端打开。',
  'pane.cmdOptionsPromptGeneric':
    '请使用 design-options 技能，在 vibit 画布中生成 2–3 套对比鲜明的布局方向方案。',
  'pane.cmdExtractLabel': '设计系统',
  'pane.cmdExtractHint': '按需提取或绑定规范',
  'pane.cmdExtractPromptProject':
    '{cmd} 为项目「{projectName}」({projectId}) 提取或更新独立的 Design System v2 设计系统产物，并在桌面端打开。',
  'pane.cmdExtractPromptGeneric':
    '{cmd} 从当前代码库或品牌说明按需提取或创建独立的 Design System v2 设计系统产物。',
  'pane.cmdPrototypeLabel': '生成高保真原型',
  'pane.cmdPrototypeHint': '创建可交互单层画布',
  'pane.cmdPrototypePromptProject':
    '请使用 frontend-prototype 技能，在项目「{projectName}」({projectId}) 中创建或迭代包含 EDITMODE 微调参数与 data-dc-id 锚点的高保真可交互 HTML 原型，并在桌面端打开。',
  'pane.cmdPrototypePromptGeneric':
    '请使用 frontend-prototype 技能，在 vibit 中创建包含 EDITMODE 微调参数与 data-dc-id 批注锚点的高保真可交互 HTML 原型。',
  'pane.cmdMotionLabel': '动态视频',
  'pane.cmdMotionHint': 'HyperFrames 短片与动效',
  'pane.cmdMotionPromptProject':
    '{cmd} 在项目「{projectName}」({projectId}) 中创建或迭代具备 Level A 独立动画可编辑性的 HyperFrames 动态视频产物（kind="motion"），完成后在桌面端打开。',
  'pane.cmdMotionPromptGeneric':
    '{cmd} 在 vibit 中创建具备 Level A 独立动画可编辑性的 HyperFrames 动态视频产物（kind="motion"）。',
  'pane.promptHeader':
    '请为「{projectName}」({projectId}) / {kindLabel}产物 "{artifactId}" 处理以下待解决批注（保留现有锁定项、EDITMODE 微调参数或条目锁），保存更新后的产物，并通过 resolve_comment 将每条已处理的批注标记为 resolved：',
};

export const PANE_DICTIONARIES: Record<SupportedLocale, PaneMessages> = {
  en: paneEnMessages,
  'zh-CN': paneZhCNMessages,
};

export function createPaneTranslator(locale: SupportedLocale): Translator<PaneMessages> {
  return createTranslator(PANE_DICTIONARIES, locale);
}

const ARTIFACT_KIND_LABEL_KEYS: Record<PaneArtifactKind, PaneMessageKey> = {
  design: 'pane.kind.design',
  'design-system': 'pane.kind.design-system',
  icon: 'pane.kind.icon',
  font: 'pane.kind.font',
  palette: 'pane.kind.palette',
  logo: 'pane.kind.logo',
  motion: 'pane.kind.motion',
};

export function normalizePaneArtifactKind(kind?: string | null): PaneArtifactKind {
  if (kind && (PANE_ARTIFACT_KINDS as readonly string[]).includes(kind)) {
    return kind as PaneArtifactKind;
  }
  return 'design';
}

export function getArtifactKindLabelKey(kind?: string | null): PaneMessageKey {
  return ARTIFACT_KIND_LABEL_KEYS[normalizePaneArtifactKind(kind)];
}

export function formatArtifactKindLabel(
  t: Translator<PaneMessages>,
  kind?: string | null,
): string {
  return t(getArtifactKindLabelKey(kind));
}

export function formatCommentAnchor(
  anchor: PolymorphicCommentAnchor,
  motionResolution?: Partial<ResolvedMotionCommentAnchor> | null,
): string {
  if (isMotionCommentAnchor(anchor)) {
    return formatMotionSpatiotemporalAnchor(anchor.motion, motionResolution);
  }
  const parts: string[] = [];
  if (anchor.kind && anchor.kind !== 'element') {
    const target = anchor.itemKey ?? anchor.label;
    parts.push(target ? `${anchor.kind}="${target}"` : `kind="${anchor.kind}"`);
    if (anchor.variantKey) parts.push(`variant="${anchor.variantKey}"`);
    if (anchor.label && anchor.itemKey && anchor.label !== anchor.itemKey) {
      parts.push(`label="${anchor.label}"`);
    }
    return parts.join(' ');
  }
  if (anchor.itemKey) {
    parts.push(`item="${anchor.itemKey}"`);
    if (anchor.variantKey) parts.push(`variant="${anchor.variantKey}"`);
    return parts.join(' ');
  }
  if (anchor.frameId) parts.push(`frame="${anchor.frameId}"`);
  if (anchor.dcId) parts.push(`data-dc-id="${anchor.dcId}"`);
  else if (anchor.selector) parts.push(anchor.selector);
  else parts.push(`${Math.round(anchor.xRatio * 100)}%,${Math.round(anchor.yRatio * 100)}%`);
  return parts.join(' ');
}

export function buildCommentsPrompt(
  project: ProjectManifest,
  artifactId: string,
  artifactKind: string | undefined,
  comments: CommentItem[],
  t: Translator<PaneMessages>,
  clientHost?: AiHostId | string,
): string {
  const cmd = getHostCommandToken(clientHost, 'design-comments');
  const open = comments.filter((c) => c.status === 'open');
  const lines = open.map(
    (c, idx) =>
      `${idx + 1}. [project="${project.id}" artifact="${artifactId}" kind="${normalizePaneArtifactKind(artifactKind)}" ${formatCommentAnchor(c.anchor as PolymorphicCommentAnchor, (c as CommentWithMotionResolution).resolvedMotionAnchor)} commentId="${c.id}"]: ${c.body}`,
  );
  return (
    `${cmd} ` +
    t('pane.promptHeader', {
      projectName: project.name,
      projectId: project.id,
      kindLabel: formatArtifactKindLabel(t, artifactKind),
      artifactId,
    }) +
    `\n\n${lines.join('\n')}`
  );
}
