export type ErrorContext =
  | 'startup'
  | 'load-artifact'
  | 'create-project'
  | 'create-artifact'
  | 'rename-artifact'
  | 'duplicate-artifact'
  | 'move-artifact'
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

const CONTEXT_COPY: Record<ErrorContext, UserFacingError> = {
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
    message: 'Could not verify the Antigravity connection status right now.',
    suggestion: 'Make sure Antigravity is running and try checking again.',
  },
  general: {
    title: 'Something went wrong',
    message: 'An unexpected issue interrupted this view.',
    suggestion: 'Try reloading the workspace to continue.',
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
): UserFacingError {
  const base = CONTEXT_COPY[context] ?? CONTEXT_COPY.general;
  const raw = extractLowerMessage(err);

  if (!raw) {
    return { ...base };
  }

  if (/\b(timed?\s*out|timeout)\b/.test(raw)) {
    return {
      title: base.title,
      message: 'The operation took longer than expected and was stopped.',
      suggestion: base.suggestion ?? 'Please try again.',
    };
  }

  if (/\b(423|locked)\b/.test(raw)) {
    return {
      title: base.title,
      message: 'This item is locked. Unlock it first to make changes.',
      suggestion: 'Use the lock toggle on the canvas or home card to unlock it.',
    };
  }

  if (/\b(eacces|eperm|permission denied|read-only)\b/.test(raw)) {
    return {
      title: base.title,
      message: 'Access to the requested location is restricted.',
      suggestion: 'Choose a writable folder such as Downloads or Desktop and try again.',
    };
  }

  if (/\b(enospc|no space|disk full)\b/.test(raw)) {
    return {
      title: base.title,
      message: 'There is not enough free storage space to complete this action.',
      suggestion: 'Free up some disk space and try again.',
    };
  }

  if (/\b(enoent|not found)\b/.test(raw) && (context === 'load-artifact' || context === 'import')) {
    return {
      title: base.title,
      message: 'The requested item is no longer available.',
      suggestion: 'Refresh your library and try again.',
    };
  }

  if (/\b(econnrefused|fetch failed|networkerror|bridge unavailable)\b/.test(raw)) {
    return {
      title: base.title,
      message: base.message,
      suggestion: 'Try reconnecting or reloading the studio window.',
    };
  }

  if (context === 'import' && /\b(unsupported|invalid|zip|html|archive|corrupt)\b/.test(raw)) {
    return {
      title: base.title,
      message: 'This file format is not supported or the archive could not be read.',
      suggestion: 'Export a standard .html or .zip bundle and try importing again.',
    };
  }

  return { ...base };
}
