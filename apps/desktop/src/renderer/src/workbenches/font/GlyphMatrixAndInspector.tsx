import { buildLockedGlyphChecker } from '@antielement/shared';
import React, { useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type { CommentItem } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { Textarea } from '../../components/ui/textarea';
import {
  countOpenItemComments,
  getItemComments,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import {
  computeGlyphCoverageStats,
  formatUnicodeHex,
  type GlyphCategoryTab,
  type NormalizedFontStyle,
} from './fontHelpers';

interface GlyphMatrixAndInspectorProps {
  previewFontStack: string;
  activeStyle: NormalizedFontStyle | null;
  activeTab: GlyphCategoryTab;
  selectedChar: string;
  lockedItems: Set<string>;
  locked: boolean;
  busy: boolean;
  comments: CommentItem[];
  highlightedCommentId?: string | null;
  onChangeTab: (tab: GlyphCategoryTab) => void;
  onSelectChar: (ch: string) => void;
  onToggleGlyphLock: (ch: string) => Promise<void>;
  onAddGlyphComment: (ch: string, styleName: string, body: string) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
}

export const GlyphMatrixAndInspector: React.FC<GlyphMatrixAndInspectorProps> = ({
  previewFontStack,
  activeStyle,
  activeTab,
  selectedChar,
  lockedItems,
  locked,
  busy,
  comments,
  highlightedCommentId,
  onChangeTab,
  onSelectChar,
  onToggleGlyphLock,
  onAddGlyphComment,
  onOpenCommentsDrawer,
}) => {
  const { wt } = useWorkbenchText();
  const [cjkQuery, setCjkQuery] = useState('');
  const [commentDraft, setCommentDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const coveredChars = activeStyle?.coveredChars ?? [];
  const activeStyleName = activeStyle?.styleName ?? 'Regular';
  const activeWeight = activeStyle?.weight ?? 400;
  const activeCssStyle = activeStyle?.cssStyle ?? 'normal';

  const upperStats = useMemo(() => computeGlyphCoverageStats(coveredChars, 'upper'), [coveredChars]);
  const lowerStats = useMemo(() => computeGlyphCoverageStats(coveredChars, 'lower'), [coveredChars]);
  const digitsStats = useMemo(
    () => computeGlyphCoverageStats(coveredChars, 'digits-punct'),
    [coveredChars],
  );
  const cjkStats = useMemo(
    () => computeGlyphCoverageStats(coveredChars, 'cjk', cjkQuery),
    [coveredChars, cjkQuery],
  );

  const currentStats =
    activeTab === 'upper'
      ? upperStats
      : activeTab === 'lower'
        ? lowerStats
        : activeTab === 'digits-punct'
          ? digitsStats
          : cjkStats;

  const isSelectedCovered = currentStats.coveredSet.has(selectedChar);
  const { isStyleLocked, isCharLocked } = buildLockedGlyphChecker([...lockedItems], activeStyleName);
  const isSelectedLocked = isStyleLocked || isCharLocked(selectedChar);
  const selectedComments = getItemComments(comments, 'glyph', selectedChar);

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = commentDraft.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    try {
      await onAddGlyphComment(selectedChar, activeStyleName, text);
      setCommentDraft('');
    } finally {
      setSubmitting(false);
    }
  };

  const renderGlyphGrid = (chars: string[], coveredSet: Set<string>) => (
    <div className="grid grid-cols-4 gap-2 pt-3 sm:grid-cols-6 md:grid-cols-8 xl:grid-cols-10">
      {chars.map((ch) => {
        const covered = coveredSet.has(ch);
        const isLocked = isStyleLocked || isCharLocked(ch);
        const isSelected = selectedChar === ch;
        const openComments = countOpenItemComments(comments, 'glyph', ch);

        return (
          <button
            key={ch}
            type="button"
            onClick={() => onSelectChar(ch)}
            className={`group relative flex h-20 cursor-pointer flex-col items-center justify-between overflow-hidden rounded-xl border p-1.5 transition-all ${
              isSelected
                ? 'border-accent bg-accent-soft/45 shadow-[0_0_0_1px_var(--ae-accent)]'
                : covered
                  ? 'border-border bg-surface hover:border-border-strong'
                  : 'border-dashed border-border bg-surface-elevated/45 opacity-60 hover:opacity-90'
            }`}
          >
            {/* Ascender & Baseline typographic guides */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 left-1.5 top-[22%] border-t border-dashed border-foreground/12"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 left-1.5 top-[72%] border-t border-accent/30"
            />

            <div className="z-10 flex w-full items-center justify-between">
              <span className="font-mono text-[9px] text-subtle-foreground">
                {formatUnicodeHex(ch)}
              </span>
              <div className="flex items-center gap-0.5">
                {isLocked ? (
                  <Icon icon="lucide:lock" className="h-2.5 w-2.5 text-accent" />
                ) : null}
                {openComments > 0 ? (
                  <span className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 font-mono text-[9px] font-bold text-white">
                    {openComments}
                  </span>
                ) : null}
              </div>
            </div>

            <span
              className="z-10 leading-none text-foreground"
              style={{
                fontFamily: previewFontStack,
                fontWeight: activeWeight,
                fontStyle: activeCssStyle,
                fontSize: '30px',
              }}
            >
              {ch}
            </span>

            <span className="h-1" />
          </button>
        );
      })}
    </div>
  );

  return (
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_324px]">
      {/* Glyph Coverage Matrix */}
      <div className="rounded-2xl border border-border bg-surface p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
            <Icon icon="lucide:a-large-small" className="h-4 w-4 text-accent" />
            {wt('wb.font.glyphMatrixTitle')}
          </span>
          <span className="font-mono text-[11.5px] text-muted-foreground">
            {activeTab === 'cjk'
              ? wt('wb.font.cjkCoveredCount', { covered: cjkStats.coveredCount })
              : wt('wb.font.coveredCount', {
                  covered: currentStats.coveredCount,
                  total: currentStats.totalCount,
                })}
          </span>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(val) => onChangeTab(val as GlyphCategoryTab)}
        >
          <TabsList className="w-full">
            <TabsTrigger value="upper">
              <span>{wt('wb.font.tabUpper')}</span>
              <span className="font-mono text-[10.5px] opacity-70">
                {upperStats.coveredCount}/{upperStats.totalCount}
              </span>
            </TabsTrigger>
            <TabsTrigger value="lower">
              <span>{wt('wb.font.tabLower')}</span>
              <span className="font-mono text-[10.5px] opacity-70">
                {lowerStats.coveredCount}/{lowerStats.totalCount}
              </span>
            </TabsTrigger>
            <TabsTrigger value="digits-punct">
              <span>{wt('wb.font.tabDigits')}</span>
              <span className="font-mono text-[10.5px] opacity-70">
                {digitsStats.coveredCount}/{digitsStats.totalCount}
              </span>
            </TabsTrigger>
            <TabsTrigger value="cjk">
              <span>{wt('wb.font.tabCjk')}</span>
              <span className="font-mono text-[10.5px] opacity-70">
                {cjkStats.coveredCount}
              </span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="upper">
            {renderGlyphGrid(upperStats.chars, upperStats.coveredSet)}
          </TabsContent>
          <TabsContent value="lower">
            {renderGlyphGrid(lowerStats.chars, lowerStats.coveredSet)}
          </TabsContent>
          <TabsContent value="digits-punct">
            {renderGlyphGrid(digitsStats.chars, digitsStats.coveredSet)}
          </TabsContent>
          <TabsContent value="cjk">
            <div className="pt-3">
              <Input
                value={cjkQuery}
                onChange={(e) => setCjkQuery(e.target.value)}
                placeholder={wt('wb.font.cjkFilterPlaceholder')}
                className="h-8 text-[12px]"
              />
            </div>
            {renderGlyphGrid(cjkStats.chars, cjkStats.coveredSet)}
          </TabsContent>
        </Tabs>
      </div>

      {/* Right-hand Glyph Inspector */}
      <aside className="flex flex-col rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {wt('wb.font.glyphInspector')}
            </div>
            <div className="mt-0.5 flex items-center gap-2">
              <span className="font-mono text-[14px] font-bold text-foreground">
                {selectedChar}
              </span>
              <span className="font-mono text-[11.5px] text-muted-foreground">
                {formatUnicodeHex(selectedChar)}
              </span>
            </div>
          </div>

          <Button
            variant={isSelectedLocked ? 'active' : 'outline'}
            size="xs"
            disabled={locked || busy}
            onClick={() => void onToggleGlyphLock(selectedChar)}
          >
            <Icon
              icon={isSelectedLocked ? 'lucide:lock' : 'lucide:lock-open'}
              className="h-3.5 w-3.5"
            />
            {isSelectedLocked ? wt('wb.common.lockedBadge') : wt('wb.common.lockItem')}
          </Button>
        </div>

        {/* Typographic Anatomy Box */}
        <div className="relative my-3.5 flex h-40 items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-elevated/55">
          <div className="pointer-events-none absolute right-3 left-3 top-[20%] flex items-center justify-between border-t border-dashed border-foreground/20 pt-0.5">
            <span className="font-mono text-[9.5px] text-subtle-foreground">
              {wt('wb.font.guideAscender')}
            </span>
          </div>
          <div className="pointer-events-none absolute right-3 left-3 top-[72%] flex items-center justify-between border-t border-accent/45 pt-0.5">
            <span className="font-mono text-[9.5px] text-accent">
              {wt('wb.font.guideBaseline')}
            </span>
          </div>
          <div className="pointer-events-none absolute right-3 left-3 top-[87%] flex items-center justify-between border-t border-dashed border-foreground/20 pt-0.5">
            <span className="font-mono text-[9.5px] text-subtle-foreground">
              {wt('wb.font.guideDescender')}
            </span>
          </div>

          <span
            className="z-10 leading-none text-foreground select-all"
            style={{
              fontFamily: previewFontStack,
              fontWeight: activeWeight,
              fontStyle: activeCssStyle,
              fontSize: '88px',
            }}
          >
            {selectedChar}
          </span>
        </div>

        <div className="mb-3 flex items-center justify-between rounded-lg border border-border bg-surface-elevated/50 px-2.5 py-1.5 text-[11.5px]">
          <span className="text-muted-foreground">{activeStyleName}</span>
          <span
            className={`font-medium ${
              isSelectedCovered ? 'text-success' : 'text-muted-foreground'
            }`}
          >
            {isSelectedCovered ? wt('wb.font.statusCovered') : wt('wb.font.statusMissing')}
          </span>
        </div>

        {/* Pinpoint Glyph Comments */}
        <div className="space-y-2.5 border-t border-border pt-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
              <Icon icon="lucide:message-circle" className="h-3.5 w-3.5 text-accent" />
              {wt('wb.common.comments')}
              {selectedComments.length > 0 ? (
                <span className="rounded-full bg-surface-elevated px-1.5 font-mono text-[10.5px] text-muted-foreground">
                  {selectedComments.length}
                </span>
              ) : null}
            </span>
            {onOpenCommentsDrawer && selectedComments.length > 0 ? (
              <button
                type="button"
                onClick={onOpenCommentsDrawer}
                className="cursor-pointer text-[11.5px] font-medium text-accent hover:underline"
              >
                {wt('wb.common.openDrawer')}
              </button>
            ) : null}
          </div>

          {selectedComments.length === 0 ? (
            <p className="text-[11.5px] text-muted-foreground">{wt('wb.common.noComments')}</p>
          ) : (
            <div className="max-h-36 space-y-1.5 overflow-y-auto">
              {selectedComments.map((comment) => {
                const isHighlighted = comment.id === highlightedCommentId;
                return (
                  <div
                    key={comment.id}
                    className={`rounded-lg border p-2 text-[12px] ${
                      isHighlighted
                        ? 'border-accent bg-accent-soft'
                        : 'border-border bg-surface-elevated/60'
                    } ${comment.status === 'resolved' ? 'opacity-60' : ''}`}
                  >
                    {comment.anchor.variantKey ? (
                      <div className="mb-0.5 font-mono text-[10px] text-accent">
                        {comment.anchor.variantKey}
                      </div>
                    ) : null}
                    <p className="whitespace-pre-wrap text-foreground">{comment.body}</p>
                  </div>
                );
              })}
            </div>
          )}

          <form onSubmit={handleSubmitComment} className="space-y-2">
            <Textarea
              rows={2}
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              placeholder={wt('wb.common.commentPlaceholder')}
              disabled={busy || submitting}
            />
            <Button
              type="submit"
              variant="default"
              size="xs"
              className="w-full"
              disabled={!commentDraft.trim() || busy || submitting}
            >
              <Icon icon="lucide:message-circle-more" className="h-3.5 w-3.5" />
              {wt('wb.common.addComment')}
            </Button>
          </form>
        </div>
      </aside>
    </section>
  );
};
