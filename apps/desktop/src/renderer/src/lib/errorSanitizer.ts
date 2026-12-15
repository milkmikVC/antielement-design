import type { SupportedLocale } from '@antielement/shared/i18n';

export type ErrorContext =
  | 'startup'
  | 'load-artifact'
  | 'create-project'
  | 'create-artifact'
  | 'rename-artifact'
  | 'duplicate-artifact'
  | 'move-artifact'
  | 'archive-artifact'
  | 'unarchive-artifact'
  | 'delete-artifact'
  | 'import'
  | 'export'
  | 'save'
  | 'comment'
  | 'setup'
  | 'general';

export interface UserFacingError {
  title: string;
  message: string;
  suggestion?: string;
}

const CONTEXT_COPY_EN: Record<ErrorContext, UserFacingError> = {
  startup: {
    title: 'Unable to start studio workspace',
    message: 'The local studio workspace service is temporarily unavailable.',
    suggestion: 'Try restarting the background service or reopening the app.',
  },
  'load-artifact': {
    title: 'Could not open artifact',
    message: 'This artifact could not be loaded right now.',
    suggestion: 'Return to Home and try opening the artifact again.',
  },
  'create-project': {
    title: 'Could not create project',
    message: 'The new project could not be created right now.',
    suggestion: 'Check that the project name is valid and try again.',
  },
  'create-artifact': {
    title: 'Could not create artifact',
    message: 'The new artifact could not be initialized.',
    suggestion: 'Please try again in a moment.',
  },
  'rename-artifact': {
    title: 'Could not rename artifact',
    message: 'The artifact title could not be updated right now.',
    suggestion: 'Check that the title is not empty and try again.',
  },
  'duplicate-artifact': {
    title: 'Could not duplicate artifact',
    message: 'A copy of this artifact could not be created right now.',
    suggestion: 'Please try again in a moment.',
  },
  'move-artifact': {
    title: 'Could not move artifact',
    message: 'This artifact could not be moved to the selected project.',
    suggestion: 'Make sure the destination project is available and try again.',
  },
  'archive-artifact': {
    title: 'Could not archive artifact',
    message: 'This artifact could not be compressed and archived right now.',
    suggestion: 'Make sure the artifact is unlocked and try again.',
  },
  'unarchive-artifact': {
    title: 'Could not restore artifact',
    message: 'This archived artifact could not be decompressed right now.',
    suggestion: 'Check available disk space and try restoring again.',
  },
  'delete-artifact': {
    title: 'Could not delete artifact',
    message: 'This artifact could not be deleted right now.',
    suggestion: 'Refresh your library and try again.',
  },
  import: {
    title: 'Could not import file',
    message: 'The selected file could not be imported into this project.',
    suggestion: 'Make sure the file is a valid standalone HTML page or ZIP bundle.',
  },
  export: {
    title: 'Export could not finish',
    message: 'The selected file could not be exported right now.',
    suggestion: 'Check that the destination folder is writable and try again.',
  },
  save: {
    title: 'Changes could not be saved',
    message: 'Your latest edits could not be written yet.',
    suggestion: 'Your changes stay visible on canvas. Try saving again.',
  },
  comment: {
    title: 'Comment action failed',
    message: 'This comment update could not be saved.',
    suggestion: 'Please try the action again.',
  },
  setup: {
    title: 'Status check interrupted',
    message: 'Could not verify or update the AI host connection right now.',
    suggestion: 'Make sure your AI host is installed and try checking again.',
  },
  general: {
    title: 'Something went wrong',
    message: 'An unexpected issue interrupted this view.',
    suggestion: 'Try reloading the workspace to continue.',
  },
};

const CONTEXT_COPY_ZH_CN: Record<ErrorContext, UserFacingError> = {
  startup: {
    title: '无法启动工作室环境',
    message: '本地工作室后台服务暂时不可用。',
    suggestion: '请尝试重启后台服务或重新打开应用。',
  },
  'load-artifact': {
    title: '无法打开设计稿',
    message: '暂时无法加载该设计稿。',
    suggestion: '请返回首页后再次尝试打开。',
  },
  'create-project': {
    title: '无法创建项目',
    message: '暂时无法创建新项目。',
    suggestion: '请检查项目名称是否有效后重试。',
  },
  'create-artifact': {
    title: '无法创建设计稿',
    message: '无法初始化新设计稿。',
    suggestion: '请稍后重试。',
  },
  'rename-artifact': {
    title: '无法重命名设计稿',
    message: '暂时无法更新设计稿标题。',
    suggestion: '请确保标题不为空后重试。',
  },
  'duplicate-artifact': {
    title: '无法创建副本',
    message: '暂时无法复制该设计稿。',
    suggestion: '请稍后重试。',
  },
  'move-artifact': {
    title: '无法移动设计稿',
    message: '无法将该设计稿移动到所选项目。',
    suggestion: '请确认目标项目可用后重试。',
  },
  'archive-artifact': {
    title: '无法归档设计稿',
    message: '暂时无法压缩归档该设计稿。',
    suggestion: '请确认设计稿未锁定后重试。',
  },
  'unarchive-artifact': {
    title: '无法恢复设计稿',
    message: '暂时无法解压还原该已归档设计稿。',
    suggestion: '请检查可用磁盘空间后重试。',
  },
  'delete-artifact': {
    title: '无法删除设计稿',
    message: '暂时无法删除该设计稿。',
    suggestion: '请刷新列表后重试。',
  },
  import: {
    title: '无法导入文件',
    message: '所选文件无法导入到此项目中。',
    suggestion: '请确认文件为有效的独立 HTML 页面或 ZIP 压缩包。',
  },
  export: {
    title: '导出未能完成',
    message: '暂时无法导出所选文件。',
    suggestion: '请检查目标文件夹是否可写后重试。',
  },
  save: {
    title: '无法保存更改',
    message: '最新编辑尚未能写入磁盘。',
    suggestion: '你的更改仍保留在画布中，请重试保存。',
  },
  comment: {
    title: '批注操作失败',
    message: '暂时无法保存该批注更新。',
    suggestion: '请重新执行该操作。',
  },
  setup: {
    title: '状态检查中断',
    message: '暂时无法验证或更新 AI 宿主连接状态。',
    suggestion: '请确认对应 AI 宿主已安装并重试。',
  },
  general: {
    title: '出现了一些问题',
    message: '发生意外错误，当前视图被中断。',
    suggestion: '请尝试重新加载工作室以继续。',
  },
};

const CONTEXT_COPY_BY_LOCALE: Record<SupportedLocale, Record<ErrorContext, UserFacingError>> = {
  en: CONTEXT_COPY_EN,
  'zh-CN': CONTEXT_COPY_ZH_CN,
};

interface LocalizedPatternCopy {
  timeoutMessage: string;
  defaultRetrySuggestion: string;
  lockedMessage: string;
  lockedSuggestion: string;
  archivedMessage: string;
  archivedSuggestion: string;
  conflictMessage: string;
  conflictSuggestion: string;
  permissionMessage: string;
  permissionSuggestion: string;
  diskFullMessage: string;
  diskFullSuggestion: string;
  notFoundMessage: string;
  notFoundSuggestion: string;
  networkSuggestion: string;
  importInvalidMessage: string;
  importInvalidSuggestion: string;
  codexCliMissingMessage: string;
  codexCliMissingSuggestion: string;
  legacyDesktopOwnerMessage: string;
  legacyDesktopOwnerSuggestion: string;
  daemonRestartRefusedMessage: string;
  daemonRestartRefusedSuggestion: string;
}

const PATTERN_COPY_BY_LOCALE: Record<SupportedLocale, LocalizedPatternCopy> = {
  en: {
    timeoutMessage: 'The operation took longer than expected and was stopped.',
    defaultRetrySuggestion: 'Please try again.',
    lockedMessage: 'This item is locked. Unlock it first to make changes.',
    lockedSuggestion: 'Use the lock toggle on the canvas or home card to unlock it.',
    archivedMessage: 'This artifact is archived and compressed on disk.',
    archivedSuggestion: 'Unarchive it from Home before opening or editing.',
    conflictMessage: 'This artifact was updated externally while your edits were being saved.',
    conflictSuggestion: 'Try saving again to merge your style changes with the latest version.',
    permissionMessage: 'Access to the requested location is restricted.',
    permissionSuggestion: 'Choose a writable folder such as Downloads or Desktop and try again.',
    diskFullMessage: 'There is not enough free storage space to complete this action.',
    diskFullSuggestion: 'Free up some disk space and try again.',
    notFoundMessage: 'The requested item is no longer available.',
    notFoundSuggestion: 'Refresh your library and try again.',
    networkSuggestion: 'Try reconnecting or reloading the studio window.',
    importInvalidMessage: 'This file format is not supported or the archive could not be read.',
    importInvalidSuggestion: 'Export a standard .html or .zip bundle and try importing again.',
    codexCliMissingMessage: 'ChatGPT / Codex CLI was not detected on this machine.',
    codexCliMissingSuggestion:
      'Install the ChatGPT desktop app (with Codex) or @openai/codex CLI, then try installing again.',
    legacyDesktopOwnerMessage:
      'An older Antielement Design window is currently running the local service.',
    legacyDesktopOwnerSuggestion:
      'Close the older Antielement Design window first, then try restarting again.',
    daemonRestartRefusedMessage: 'The running local service could not be restarted automatically.',
    daemonRestartRefusedSuggestion:
      'Close any other Antielement Design windows or background services and try again.',
  },
  'zh-CN': {
    timeoutMessage: '操作耗时超出预期，已自动中止。',
    defaultRetrySuggestion: '请重试。',
    lockedMessage: '当前内容已锁定，请先解锁后再进行修改。',
    lockedSuggestion: '请在画布右上角或首页卡片菜单中点击解锁图标后再试。',
    archivedMessage: '该设计稿已归档压缩存储。',
    archivedSuggestion: '请先在首页取消归档恢复后再打开或编辑。',
    conflictMessage: '该设计稿在保存期间已被外部更新。',
    conflictSuggestion: '请重试保存，系统将自动把样式修改合并到最新版本。',
    permissionMessage: '没有权限访问目标位置。',
    permissionSuggestion: '请选择“下载”或“桌面”等可写文件夹后重试。',
    diskFullMessage: '可用磁盘空间不足，无法完成此操作。',
    diskFullSuggestion: '请清理部分磁盘空间后重试。',
    notFoundMessage: '请求的项目或文件已不可用。',
    notFoundSuggestion: '请刷新列表后重试。',
    networkSuggestion: '请尝试重新连接或重新加载工作室窗口。',
    importInvalidMessage: '不支持此文件格式，或无法读取该压缩包。',
    importInvalidSuggestion: '请导出标准的 .html 或 .zip 文件后重新导入。',
    codexCliMissingMessage: '未在本机检测到 ChatGPT 桌面端或 Codex CLI。',
    codexCliMissingSuggestion:
      '请先安装包含 Codex 的 ChatGPT 桌面端或 @openai/codex CLI，然后重试安装。',
    legacyDesktopOwnerMessage:
      '当前本地服务正由另一个旧版 Antielement Design 窗口托管，无法自动关闭。',
    legacyDesktopOwnerSuggestion: '请先关闭旧版 Antielement Design 窗口，然后再重试重启。',
    daemonRestartRefusedMessage: '当前运行中的本地服务未能自动重启。',
    daemonRestartRefusedSuggestion: '请关闭其他 Antielement Design 窗口或后台服务后重试。',
  },
};

function extractLowerMessage(err: unknown): string {
  if (err instanceof Error && typeof err.message === 'string') {
    return err.message.toLowerCase();
  }
  if (typeof err === 'string') {
    return err.toLowerCase();
  }
  return '';
}

/**
 * Maps internal runtime errors to safe, plain-language messages without exposing
 * file paths, ports, stack traces, or internal system identifiers.
 */
export function sanitizeErrorForUser(
  err: unknown,
  context: ErrorContext = 'general',
  locale: SupportedLocale = 'en',
): UserFacingError {
  const dict = CONTEXT_COPY_BY_LOCALE[locale] ?? CONTEXT_COPY_EN;
  const patternCopy = PATTERN_COPY_BY_LOCALE[locale] ?? PATTERN_COPY_BY_LOCALE.en;
  const base = dict[context] ?? dict.general;
  const raw = extractLowerMessage(err);

  if (!raw) {
    return { ...base };
  }

  if (/\b(timed?\s*out|timeout)\b/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.timeoutMessage,
      suggestion: base.suggestion ?? patternCopy.defaultRetrySuggestion,
    };
  }

  if (/\b(423|locked)\b/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.lockedMessage,
      suggestion: patternCopy.lockedSuggestion,
    };
  }

  if (/version conflict|modified concurrently/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.conflictMessage,
      suggestion: patternCopy.conflictSuggestion,
    };
  }

  if (/\barchived\b/.test(raw) || (/\b409\b/.test(raw) && !/conflict/.test(raw))) {
    return {
      title: base.title,
      message: patternCopy.archivedMessage,
      suggestion: patternCopy.archivedSuggestion,
    };
  }

  if (/\b(eacces|eperm|permission denied|read-only)\b/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.permissionMessage,
      suggestion: patternCopy.permissionSuggestion,
    };
  }

  if (/\b(enospc|no space|disk full)\b/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.diskFullMessage,
      suggestion: patternCopy.diskFullSuggestion,
    };
  }

  if (/\b(enoent|not found)\b/.test(raw) && (context === 'load-artifact' || context === 'import')) {
    return {
      title: base.title,
      message: patternCopy.notFoundMessage,
      suggestion: patternCopy.notFoundSuggestion,
    };
  }

  if (/\b(econnrefused|fetch failed|networkerror|bridge unavailable)\b/.test(raw)) {
    return {
      title: base.title,
      message: base.message,
      suggestion: patternCopy.networkSuggestion,
    };
  }

  if (context === 'setup' && /hosted inside an open antielement design desktop window/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.legacyDesktopOwnerMessage,
      suggestion: patternCopy.legacyDesktopOwnerSuggestion,
    };
  }

  if (
    context === 'setup' &&
    /rejected graceful shutdown|could not stop the existing local service|refusing unauthenticated shutdown|refusing legacy sigterm|did not exit/.test(
      raw,
    )
  ) {
    return {
      title: base.title,
      message: patternCopy.daemonRestartRefusedMessage,
      suggestion: patternCopy.daemonRestartRefusedSuggestion,
    };
  }

  if (context === 'setup' && /codex cli|chatgpt desktop/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.codexCliMissingMessage,
      suggestion: patternCopy.codexCliMissingSuggestion,
    };
  }

  if (context === 'import' && /\b(unsupported|invalid|zip|html|archive|corrupt)\b/.test(raw)) {
    return {
      title: base.title,
      message: patternCopy.importInvalidMessage,
      suggestion: patternCopy.importInvalidSuggestion,
    };
  }

  return { ...base };
}
