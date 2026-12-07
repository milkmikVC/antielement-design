import * as React from 'react';
import { cn } from '../../lib/utils';

export interface FloatingDismissLayerProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onPointerDown'> {
  onDismiss: () => void;
  dismissDisabled?: boolean;
  autoFocusSurface?: boolean;
  backdropClassName?: string;
  onSurfacePointerDown?: React.PointerEventHandler<HTMLDivElement>;
}

/**
 * Shared dismissible surface for non-Radix floating popovers, menus, and pickers.
 * Renders a full-viewport `.ae-no-drag` backdrop alongside the floating surface
 * in the same stacking context so clicks on the sandboxed canvas `<iframe>` or
 * Electron `.ae-drag-region` titlebar reliably dismiss the overlay, and moves
 * keyboard focus into the surface so `Escape` works immediately after opening
 * from inside the iframe.
 */
export const FloatingDismissLayer = React.forwardRef<HTMLDivElement, FloatingDismissLayerProps>(
  (
    {
      onDismiss,
      dismissDisabled = false,
      autoFocusSurface = true,
      backdropClassName,
      onSurfacePointerDown,
      onClick,
      className,
      children,
      ...rest
    },
    forwardedRef,
  ) => {
    const surfaceRef = React.useRef<HTMLDivElement | null>(null);
    const backdropRef = React.useRef<HTMLDivElement | null>(null);
    const onDismissRef = React.useRef(onDismiss);
    const dismissDisabledRef = React.useRef(dismissDisabled);

    onDismissRef.current = onDismiss;
    dismissDisabledRef.current = dismissDisabled;

    const mergedRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        surfaceRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    React.useEffect(() => {
      if (!autoFocusSurface) return;
      const surface = surfaceRef.current;
      if (surface && !surface.contains(document.activeElement)) {
        surface.focus({ preventScroll: true });
      }
    }, [autoFocusSurface]);

    React.useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !dismissDisabledRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onDismissRef.current();
        }
      };

      const onWindowPointerDown = (e: PointerEvent) => {
        if (dismissDisabledRef.current) return;
        const target = e.target as Node | null;
        if (!target) return;
        if (surfaceRef.current?.contains(target)) return;
        if (backdropRef.current?.contains(target)) return;
        onDismissRef.current();
      };

      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('pointerdown', onWindowPointerDown, true);
      return () => {
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('pointerdown', onWindowPointerDown, true);
      };
    }, []);

    return (
      <>
        <div
          ref={backdropRef}
          aria-hidden="true"
          data-ae-dismiss-backdrop="1"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!dismissDisabledRef.current) {
              onDismissRef.current();
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!dismissDisabledRef.current) {
              onDismissRef.current();
            }
          }}
          className={cn(
            'ae-no-drag fixed inset-0 z-40 cursor-default bg-transparent',
            backdropClassName,
          )}
        />
        <div
          ref={mergedRef}
          tabIndex={-1}
          data-ae-floating-surface="1"
          onPointerDown={(e) => {
            e.stopPropagation();
            onSurfacePointerDown?.(e);
          }}
          onClick={(e) => {
            e.stopPropagation();
            onClick?.(e);
          }}
          className={cn('z-50 outline-none', className)}
          {...rest}
        >
          {children}
        </div>
      </>
    );
  },
);

FloatingDismissLayer.displayName = 'FloatingDismissLayer';
