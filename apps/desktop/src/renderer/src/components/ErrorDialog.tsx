import React, { useEffect } from 'react';
import { Icon } from '@iconify/react';
import { createDesktopTranslator, getCurrentDesktopLocale, useI18n } from '../i18n';
import { sanitizeErrorForUser, type UserFacingError } from '../lib/errorSanitizer';
import { Button } from './ui/button';

interface ErrorDialogProps {
  open: boolean;
  error: UserFacingError | null;
  dismissible?: boolean;
  retrying?: boolean;
  retryLabel?: string;
  onRetry?: () => void;
  onClose?: () => void;
}

/** Universal modal dialog displaying sanitized, user-safe error feedback. */
export const ErrorDialog: React.FC<ErrorDialogProps> = ({
  open,
  error,
  dismissible = true,
  retrying = false,
  retryLabel,
  onRetry,
  onClose,
}) => {
  const { t } = useI18n();
  const resolvedRetryLabel = retryLabel ?? t('common.retry');
  useEffect(() => {
    if (!open || !dismissible || !onClose) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, dismissible, onClose]);

  if (!open || !error) {
    return null;
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="ae-error-dialog-title"
      aria-describedby="ae-error-dialog-desc"
      onClick={() => {
        if (dismissible && onClose) {
          onClose();
        }
      }}
      className="ae-fade-in ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[420px] rounded-2xl border border-border-strong bg-surface p-5 text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-danger/20 bg-danger-soft text-danger">
            <Icon icon="heroicons:exclamation-triangle" className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="ae-error-dialog-title"
              className="text-[15px] font-semibold tracking-[-0.02em] text-foreground"
            >
              {error.title}
            </h2>
            <p
              id="ae-error-dialog-desc"
              className="mt-1 text-[13px] leading-relaxed text-muted-foreground"
            >
              {error.message}
            </p>
            {error.suggestion ? (
              <p className="mt-1.5 text-[12px] leading-relaxed text-subtle-foreground">
                {error.suggestion}
              </p>
            ) : null}
          </div>
          {dismissible && onClose ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground"
              onClick={onClose}
              aria-label={t('error.closeAria')}
            >
              <Icon icon="heroicons:x-mark" className="h-4 w-4" />
            </Button>
          ) : null}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          {dismissible && onClose ? (
            <Button variant={onRetry ? 'ghost' : 'primary'} onClick={onClose}>
              {onRetry ? t('common.close') : t('common.ok')}
            </Button>
          ) : null}
          {onRetry ? (
            <Button variant="primary" disabled={retrying} onClick={onRetry}>
              <Icon
                icon="heroicons:arrow-path"
                className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`}
              />
              {retrying ? t('common.retrying') : resolvedRetryLabel}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
};

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
}

/** Catches unexpected renderer crashes and shows a safe generic recovery dialog. */
export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Unhandled studio UI error:', error, info);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const currentLocale = getCurrentDesktopLocale();
    const safeError = sanitizeErrorForUser(null, 'general', currentLocale);
    const t = createDesktopTranslator(currentLocale);
    return (
      <div className="ae-dot-stage flex h-screen w-screen items-center justify-center">
        <ErrorDialog
          open
          error={safeError}
          dismissible={false}
          retryLabel={t('error.reloadStudio')}
          onRetry={() => window.location.reload()}
        />
      </div>
    );
  }
}
