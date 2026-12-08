import React, { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { formatShortcut } from '../lib/platform';
import type { ComputedElementStyles } from '../lib/styleOverrides';

export type CanvasContextAction =
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'toggle-lock'
  | 'copy-png'
  | 'copy-html'
  | 'copy-properties'
  | 'paste-properties'
  | 'move-last'
  | 'move-first'
  | 'flip-h'
  | 'flip-v'
  | 'swap-fill-stroke'
  | 'wrap-flex'
  | 'wrap-grid'
  | 'delete';

export interface CanvasContextMenuState {
  targetKind: 'artifact' | 'frame' | 'element';
  frameId?: string;
  frameTitle?: string;
  frameIndex?: number;
  totalFrames?: number;
  selector?: string;
  dcId?: string;
  label?: string;
  styles?: ComputedElementStyles;
  elementRect?: { x: number; y: number; width: number; height: number };
  outerHtml?: string;
  canMoveFirst?: boolean;
  canMoveLast?: boolean;
  isLocked: boolean;
  frameLocked: boolean;
  artifactLocked: boolean;
  x: number;
  y: number;
}

interface CanvasContextMenuProps {
  menu: CanvasContextMenuState;
  isDesignSystem: boolean;
  stageWidth: number;
  stageHeight: number;
  canPaste: boolean;
  hasCopiedProperties: boolean;
  copyingPng: boolean;
  canDeleteTarget: boolean;
  onAction: (action: CanvasContextAction) => void;
}

interface MenuItemRowProps {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}

const MenuItemRow: React.FC<MenuItemRowProps> = ({
  label,
  shortcut,
  disabled = false,
  danger = false,
  onClick,
}) => (
  <button
    type="button"
    role="menuitem"
    disabled={disabled}
    onClick={onClick}
    className={`flex w-full items-center justify-between gap-5 rounded-[8px] px-2.5 py-[6px] text-left text-[13px] leading-[1.3] transition-colors ${
      disabled
        ? 'cursor-default text-subtle-foreground/60'
        : danger
          ? 'cursor-pointer text-red-600 hover:bg-red-500/[0.08]'
          : 'cursor-pointer text-foreground hover:bg-black/[0.055]'
    }`}
  >
    <span className="truncate font-normal">{label}</span>
    {shortcut ? (
      <span
        className={`shrink-0 text-[11.5px] tracking-[0.04em] tabular-nums ${
          disabled
            ? 'text-subtle-foreground/45'
            : danger
              ? 'text-red-500/80'
              : 'text-muted-foreground/75'
        }`}
      >
        {shortcut}
      </span>
    ) : null}
  </button>
);

const MenuDivider: React.FC = () => <div className="mx-1.5 my-1 h-px bg-border/80" />;

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  menu,
  isDesignSystem,
  stageWidth,
  stageHeight,
  canPaste,
  hasCopiedProperties,
  copyingPng,
  canDeleteTarget,
  onAction,
}) => {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: Math.max(12, menu.x),
    top: Math.max(12, menu.y),
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    const w = el?.offsetWidth || 236;
    const h = el?.offsetHeight || 420;
    const maxLeft = Math.max(12, stageWidth - w - 12);
    const maxTop = Math.max(12, stageHeight - h - 12);
    setPos({
      left: Math.max(12, Math.min(maxLeft, menu.x)),
      top: Math.max(12, Math.min(maxTop, menu.y)),
    });
  }, [menu.x, menu.y, stageWidth, stageHeight, menu.targetKind, isDesignSystem, menu.artifactLocked]);

  const isLockedTarget =
    menu.artifactLocked || menu.frameLocked || menu.isLocked;

  const isMinimalLockedOrDs =
    isDesignSystem || menu.targetKind === 'artifact' || menu.artifactLocked;

  const totalFrames = Math.max(1, menu.totalFrames ?? 1);
  const canMoveFirst =
    !isLockedTarget &&
    (menu.targetKind === 'element'
      ? Boolean(menu.canMoveFirst)
      : totalFrames > 1 && typeof menu.frameIndex === 'number' && menu.frameIndex > 0);
  const canMoveLast =
    !isLockedTarget &&
    (menu.targetKind === 'element'
      ? Boolean(menu.canMoveLast)
      : totalFrames > 1 &&
        typeof menu.frameIndex === 'number' &&
        menu.frameIndex >= 0 &&
        menu.frameIndex < totalFrames - 1);

  const lockLabel = isDesignSystem
    ? menu.artifactLocked
      ? t('viewport.unlockDesignSystem')
      : t('viewport.lockDesignSystem')
    : menu.artifactLocked || menu.targetKind === 'artifact'
      ? t('viewport.unlockArtifact')
      : menu.targetKind === 'frame'
        ? menu.isLocked || menu.frameLocked
          ? t('viewport.unlockPage')
          : t('viewport.lockPage')
        : menu.isLocked
          ? t('viewport.unlockElement')
          : t('viewport.lockElement');

  return (
    <div
      ref={menuRef}
      role="menu"
      data-ae-context-menu="1"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="ae-glass ae-pop-in absolute z-40 max-h-[calc(100%-24px)] min-w-[232px] overflow-y-auto rounded-[14px] border border-border-strong bg-surface/98 p-1.5 text-foreground shadow-[var(--ae-shadow-pop)] backdrop-blur-md"
    >
      {isMinimalLockedOrDs ? (
        <>
          <MenuItemRow
            label={lockLabel}
            shortcut={formatShortcut('⌘ L')}
            onClick={() => onAction('toggle-lock')}
          />
          {menu.frameId ? (
            <>
              <MenuDivider />
              <MenuItemRow
                label={copyingPng ? t('contextMenu.copyingPng') : t('contextMenu.copyAsPng')}
                shortcut={formatShortcut('⇧ ⌘ C')}
                disabled={copyingPng}
                onClick={() => onAction('copy-png')}
              />
              <MenuItemRow
                label={t('contextMenu.copyAsHtml')}
                onClick={() => onAction('copy-html')}
              />
            </>
          ) : null}
        </>
      ) : (
        <>
          <MenuItemRow
            label={t('contextMenu.cut')}
            shortcut={formatShortcut('⌘ X')}
            disabled={isLockedTarget || !canDeleteTarget}
            onClick={() => onAction('cut')}
          />
          <MenuItemRow
            label={t('contextMenu.copy')}
            shortcut={formatShortcut('⌘ C')}
            onClick={() => onAction('copy')}
          />
          <MenuItemRow
            label={t('contextMenu.paste')}
            shortcut={formatShortcut('⌘ V')}
            disabled={isLockedTarget || !canPaste}
            onClick={() => onAction('paste')}
          />
          <MenuItemRow
            label={t('contextMenu.duplicate')}
            shortcut={formatShortcut('⌘ D')}
            disabled={isLockedTarget}
            onClick={() => onAction('duplicate')}
          />
          <MenuItemRow
            label={lockLabel}
            shortcut={formatShortcut('⌘ L')}
            onClick={() => onAction('toggle-lock')}
          />

          <MenuDivider />

          <MenuItemRow
            label={copyingPng ? t('contextMenu.copyingPng') : t('contextMenu.copyAsPng')}
            shortcut={formatShortcut('⇧ ⌘ C')}
            disabled={copyingPng}
            onClick={() => onAction('copy-png')}
          />
          <MenuItemRow
            label={t('contextMenu.copyAsHtml')}
            onClick={() => onAction('copy-html')}
          />
          <MenuItemRow
            label={t('contextMenu.copyProperties')}
            shortcut={formatShortcut('⌥ ⌘ C')}
            disabled={!menu.styles}
            onClick={() => onAction('copy-properties')}
          />
          <MenuItemRow
            label={t('contextMenu.pasteProperties')}
            shortcut={formatShortcut('⌥ ⌘ V')}
            disabled={isLockedTarget || !hasCopiedProperties}
            onClick={() => onAction('paste-properties')}
          />

          <MenuDivider />

          <MenuItemRow
            label={t('contextMenu.moveToLast')}
            shortcut="]"
            disabled={!canMoveLast}
            onClick={() => onAction('move-last')}
          />
          <MenuItemRow
            label={t('contextMenu.moveToFirst')}
            shortcut="["
            disabled={!canMoveFirst}
            onClick={() => onAction('move-first')}
          />
          <MenuItemRow
            label={t('contextMenu.flipHorizontal')}
            shortcut={formatShortcut('⇧ H')}
            disabled={isLockedTarget || !menu.styles}
            onClick={() => onAction('flip-h')}
          />
          <MenuItemRow
            label={t('contextMenu.flipVertical')}
            shortcut={formatShortcut('⇧ V')}
            disabled={isLockedTarget || !menu.styles}
            onClick={() => onAction('flip-v')}
          />
          <MenuItemRow
            label={t('contextMenu.swapFillStroke')}
            shortcut={formatShortcut('⇧ X')}
            disabled={isLockedTarget || !menu.styles}
            onClick={() => onAction('swap-fill-stroke')}
          />

          <MenuDivider />

          <MenuItemRow
            label={t('contextMenu.wrapInFlex')}
            shortcut={formatShortcut('⇧ A')}
            disabled={isLockedTarget}
            onClick={() => onAction('wrap-flex')}
          />
          <MenuItemRow
            label={t('contextMenu.wrapInGrid')}
            disabled={isLockedTarget}
            onClick={() => onAction('wrap-grid')}
          />

          <MenuDivider />

          <MenuItemRow
            label={t('contextMenu.delete')}
            shortcut={formatShortcut('⌫')}
            danger
            disabled={isLockedTarget || !canDeleteTarget}
            onClick={() => onAction('delete')}
          />
        </>
      )}
    </div>
  );
};
