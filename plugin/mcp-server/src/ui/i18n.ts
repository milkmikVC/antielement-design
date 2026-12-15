import {
  createTranslator,
  type SupportedLocale,
  type Translator,
} from '@antielement/shared/i18n';

export const paneEnMessages = {
  'pane.title': 'Antielement Studio',
  'pane.refresh': 'Refresh',
  'pane.connectingBadge': 'Connecting...',
  'pane.connectingBody': 'Loading Antielement Studio state...',
  'pane.offlineBadge': 'Offline',
  'pane.offlineTitle': 'Local Daemon Not Running',
  'pane.offlineDesc':
    'Open the Antielement Design Electron app or run "pnpm dev:daemon", then click Refresh.',
  'pane.refreshError': 'Failed to refresh studio state.',
  'pane.emptyProjectsTitle': 'No Design Projects Yet',
  'pane.emptyProjectsDesc':
    'Ask your AI assistant to explore design options or create a starter project in the Antielement Design desktop studio.',
  'pane.projectAndArtifact': 'Project & Artifact',
  'pane.openDesktopCanvas': 'Open in Desktop',
  'pane.openingDesktop': 'Opening...',
  'pane.openDesktopFailed': 'Could not open desktop canvas.',
  'pane.projectOption': '{name} ({count} artifacts)',
  'pane.noArtifactsInProject': 'No artifacts in this project yet.',
  'pane.commentsHeading': 'Canvas Comments ({count} open)',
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
    'Use design-options to generate 2–3 contrasting layout directions in one canvas artifact for project "{projectName}" ({projectId}), then open it in Antielement Design.',
  'pane.cmdOptionsPromptGeneric':
    'Use design-options to generate 2–3 contrasting layout directions in one Antielement Design canvas artifact.',
  'pane.cmdExtractLabel': 'Extract DESIGN.md',
  'pane.cmdExtractHint': 'Tokens & v2 specs',
  'pane.cmdExtractPromptProject':
    'Use design-system-extract to scan the current codebase tokens, fonts, components, and SVG assets, and save a structured Design System v2 package + DESIGN.md into project "{projectName}" ({projectId}).',
  'pane.cmdExtractPromptGeneric':
    'Use design-system-extract to scan the current codebase styling tokens, fonts, and components, and generate a structured Design System v2 package + DESIGN.md.',
  'pane.cmdPrototypeLabel': 'Build Prototype',
  'pane.cmdPrototypeHint': 'Interactive canvas',
  'pane.cmdPrototypePromptProject':
    'Follow DESIGN.md for project "{projectName}" ({projectId}) and use frontend-prototype to create or iterate a high-fidelity interactive HTML artifact with EDITMODE tweaks and data-dc-id anchors, then open it on the canvas.',
  'pane.cmdPrototypePromptGeneric':
    'Use frontend-prototype to create a high-fidelity interactive HTML artifact in Antielement Design with EDITMODE tweaks and data-dc-id anchors.',
  'pane.promptHeader':
    'Apply the following pinned canvas comments for "{projectName}" ({projectId}) / artifact "{artifactId}", preserving any existing /*EDITMODE-BEGIN*/ user tweaks, update the artifact via upsert_artifact, and mark each applied comment resolved via resolve_comment:',
} as const;

export type PaneMessageKey = keyof typeof paneEnMessages;
export type PaneMessages = Record<PaneMessageKey, string>;

export const paneZhCNMessages: PaneMessages = {
  'pane.title': 'Antielement Studio',
  'pane.refresh': '刷新',
  'pane.connectingBadge': '连接中...',
  'pane.connectingBody': '正在加载 Antielement Studio 状态...',
  'pane.offlineBadge': '离线',
  'pane.offlineTitle': '本地 Daemon 未运行',
  'pane.offlineDesc':
    '请打开 Antielement Design 桌面端或运行 "pnpm dev:daemon"，然后点击“刷新”。',
  'pane.refreshError': '刷新 Studio 状态失败。',
  'pane.emptyProjectsTitle': '暂无设计项目',
  'pane.emptyProjectsDesc':
    '可以在当前 AI 对话中探索设计方向，或在 Antielement Design 桌面端中创建一个示例项目。',
  'pane.projectAndArtifact': '项目与设计稿',
  'pane.openDesktopCanvas': '在桌面端打开',
  'pane.openingDesktop': '正在打开...',
  'pane.openDesktopFailed': '无法打开桌面端画布。',
  'pane.projectOption': '{name}（{count} 个设计稿）',
  'pane.noArtifactsInProject': '该项目下暂无设计稿。',
  'pane.commentsHeading': '画布批注（{count} 条未处理）',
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
  'pane.noOpenComments': '当前设计稿暂无未处理批注。',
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
  'pane.cmdCommentsHint': '解决画布未处理批注',
  'pane.cmdCommentsPromptTargeted':
    '{cmd} {projectId} {artifactId} 检查并处理设计稿「{artifactTitle}」上所有未解决的批注。',
  'pane.cmdCommentsPromptGeneric':
    '{cmd} 检查并处理当前活动设计稿上所有未解决的批注。',
  'pane.cmdOptionsLabel': '探索多方向',
  'pane.cmdOptionsHint': '生成 2–3 套布局方案',
  'pane.cmdOptionsPromptProject':
    '请使用 design-options 技能，在项目「{projectName}」({projectId}) 的同一画布中生成 2–3 套对比鲜明的布局方向方案，完成后在桌面端打开。',
  'pane.cmdOptionsPromptGeneric':
    '请使用 design-options 技能，在 Antielement Design 画布中生成 2–3 套对比鲜明的布局方向方案。',
  'pane.cmdExtractLabel': '提取设计系统',
  'pane.cmdExtractHint': '扫描代码库生成 v2 规范',
  'pane.cmdExtractPromptProject':
    '请使用 design-system-extract 技能扫描当前代码库的 Token、字体、组件与 SVG 资产，生成结构化 Design System v2 与 DESIGN.md 并保存到项目「{projectName}」({projectId})。',
  'pane.cmdExtractPromptGeneric':
    '请使用 design-system-extract 技能扫描当前代码库的样式 Token、字体与组件，生成结构化 Design System v2 与 DESIGN.md。',
  'pane.cmdPrototypeLabel': '生成高保真原型',
  'pane.cmdPrototypeHint': '按规范创建交互画布',
  'pane.cmdPrototypePromptProject':
    '请遵循项目「{projectName}」({projectId}) 的 DESIGN.md 规范，使用 frontend-prototype 技能创建或迭代高保真可交互 HTML 原型（含 EDITMODE 与 data-dc-id），并在桌面端打开画布。',
  'pane.cmdPrototypePromptGeneric':
    '请使用 frontend-prototype 技能，在 Antielement Design 中创建包含 EDITMODE 微调参数与 data-dc-id 批注锚点的高保真可交互 HTML 原型。',
  'pane.promptHeader':
    '请为 "{projectName}" ({projectId}) / 设计稿 "{artifactId}" 应用以下画布批注，保留现有的 /*EDITMODE-BEGIN*/ 用户微调参数，通过 upsert_artifact 更新设计稿，并通过 resolve_comment 将每条已处理的批注标记为 resolved：',
};

export const PANE_DICTIONARIES: Record<SupportedLocale, PaneMessages> = {
  en: paneEnMessages,
  'zh-CN': paneZhCNMessages,
};

export function createPaneTranslator(locale: SupportedLocale): Translator<PaneMessages> {
  return createTranslator(PANE_DICTIONARIES, locale);
}
