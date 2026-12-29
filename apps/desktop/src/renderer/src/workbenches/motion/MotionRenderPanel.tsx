import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  MotionCompositionOutline,
  MotionInspectResult,
  MotionRenderFormat,
  MotionRenderQuality,
} from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Switch } from '../../components/ui/switch';
import { useI18n } from '../../i18n';
import { formatMotionBytes } from './motionModelHelpers';
import {
  MOTION_FPS_OPTIONS,
  MOTION_RENDER_FORMATS,
  MOTION_RENDER_QUALITIES,
  type MotionThreeVersionRenderModel,
} from './motionTypes';

export interface MotionRenderPanelProps {
  renderModel: MotionThreeVersionRenderModel;
  compositions: readonly MotionCompositionOutline[];
  activeCompositionId: string;
  width: number;
  height: number;
  defaultFps: number;
  inspectResult: MotionInspectResult | null;
  locked: boolean;
  busy: boolean;
  getPreviewAssetUrl: (relPath: string) => string;
  onInspect: (visualSweep: boolean) => Promise<void>;
  onStartRender: (params: {
    compositionId?: string;
    format: MotionRenderFormat;
    quality: MotionRenderQuality;
    fps: number;
    audioCodec?: 'aac' | 'pcm_s24le';
    pinReleaseOnComplete?: boolean;
    releaseLabel?: string;
  }) => Promise<void>;
  onCancelRender: (jobId: string) => Promise<void>;
  onPinRelease: (jobId: string | undefined, label: string) => Promise<void>;
  onRestoreRelease: (releaseId: string, label: string) => Promise<void>;
}

export const MotionRenderPanel: React.FC<MotionRenderPanelProps> = ({
  renderModel,
  compositions,
  activeCompositionId,
  width,
  height,
  defaultFps,
  inspectResult,
  locked,
  busy,
  getPreviewAssetUrl,
  onInspect,
  onStartRender,
  onCancelRender,
  onPinRelease,
  onRestoreRelease,
}) => {
  const { t } = useI18n();
  const [format, setFormat] = useState<MotionRenderFormat>('mp4');
  const [quality, setQuality] = useState<MotionRenderQuality>('standard');
  const [fps, setFps] = useState<number>(defaultFps || 30);
  const [scopeCompId, setScopeCompId] = useState<string>('__root__');
  const [usePcmAudio, setUsePcmAudio] = useState(false);
  const [autoPinRelease, setAutoPinRelease] = useState(false);
  const [autoReleaseLabel, setAutoReleaseLabel] = useState('');

  const [pinPopoverOpen, setPinPopoverOpen] = useState(false);
  const [pinLabelDraft, setPinLabelDraft] = useState('');
  const [restorePopoverId, setRestorePopoverId] = useState<string | null>(null);

  const activeJob = renderModel.activeSnapshot?.job ?? null;
  const succeededJob = renderModel.lastSucceeded?.job ?? null;

  return (
    <div className="ae-scroll-y flex h-full flex-col gap-3 p-3.5 text-[12px]">
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t('motion.renderThreeVersionsHint')}
      </p>

      {/* VERSION 1: Working Source (rev #N) */}
      <div
        data-render-version="working-source"
        className="space-y-2.5 rounded-xl border border-border bg-surface-elevated p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-foreground">{t('motion.renderWorkingTitle')}</span>
          <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-accent">
            rev #{renderModel.workingSource.revision}
          </span>
        </div>

        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            {width}×{height} · {defaultFps}fps
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => void onInspect(false)}
            >
              {t('motion.inspect')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => void onInspect(true)}
            >
              <Icon icon="lucide:eye" className="h-3 w-3" />
              Sweep
            </Button>
          </div>
        </div>

        {inspectResult ? (
          <div
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
              inspectResult.ok && inspectResult.issues.length === 0
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-900'
            }`}
          >
            {inspectResult.issues.length === 0
              ? t('motion.inspectClean', {
                  direct: inspectResult.editabilitySummary.directCount,
                })
              : t('motion.inspectIssues', { count: inspectResult.issues.length })}
          </div>
        ) : null}

        <div className="space-y-2 border-t border-border pt-2.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              {t('motion.renderFormat')}
            </label>
            <select
              value={format}
              disabled={busy}
              onChange={(e) => setFormat(e.target.value as MotionRenderFormat)}
              className="w-full rounded-lg border border-border-strong bg-background px-2 py-1.5 text-[12px] text-foreground outline-none"
            >
              {MOTION_RENDER_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                {t('motion.renderQuality')}
              </label>
              <select
                value={quality}
                disabled={busy}
                onChange={(e) => setQuality(e.target.value as MotionRenderQuality)}
                className="w-full rounded-lg border border-border-strong bg-background px-2 py-1.5 text-[12px] text-foreground capitalize outline-none"
              >
                {MOTION_RENDER_QUALITIES.map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                {t('motion.renderFps')}
              </label>
              <select
                value={fps}
                disabled={busy}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full rounded-lg border border-border-strong bg-background px-2 py-1.5 font-mono text-[12px] text-foreground outline-none"
              >
                {MOTION_FPS_OPTIONS.map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </div>
          </div>

          {compositions.length > 1 ? (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                {t('motion.renderScope')}
              </label>
              <select
                value={scopeCompId}
                disabled={busy}
                onChange={(e) => setScopeCompId(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-background px-2 py-1.5 text-[12px] text-foreground outline-none"
              >
                <option value="__root__">{t('motion.renderScopeRoot')}</option>
                {compositions
                  .filter((c) => !c.isRoot)
                  .map((c) => (
                    <option key={c.compositionId} value={c.compositionId}>
                      {c.title || c.compositionId}
                    </option>
                  ))}
                {activeCompositionId && activeCompositionId !== 'root' ? (
                  <option value={activeCompositionId}>{activeCompositionId}</option>
                ) : null}
              </select>
            </div>
          ) : null}

          {format === 'mov-prores4444' ? (
            <label className="flex items-center justify-between gap-2 text-[11.5px]">
              <span className="text-foreground">{t('motion.renderPcmAudio')}</span>
              <Switch checked={usePcmAudio} onCheckedChange={setUsePcmAudio} />
            </label>
          ) : null}

          <label className="flex items-center justify-between gap-2 text-[11.5px]">
            <span className="text-foreground">{t('motion.renderAutoPin')}</span>
            <Switch checked={autoPinRelease} onCheckedChange={setAutoPinRelease} />
          </label>

          {autoPinRelease ? (
            <input
              type="text"
              placeholder={t('motion.renderReleaseLabelPlaceholder')}
              value={autoReleaseLabel}
              onChange={(e) => setAutoReleaseLabel(e.target.value)}
              className="w-full rounded-lg border border-border-strong bg-background px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent"
            />
          ) : null}

          <Button
            variant="primary"
            size="sm"
            className="w-full"
            disabled={busy || Boolean(activeJob)}
            onClick={() =>
              void onStartRender({
                ...(scopeCompId !== '__root__' ? { compositionId: scopeCompId } : {}),
                format,
                quality,
                fps,
                ...(format === 'mov-prores4444' && usePcmAudio
                  ? { audioCodec: 'pcm_s24le' }
                  : {}),
                ...(autoPinRelease
                  ? {
                      pinReleaseOnComplete: true,
                      releaseLabel:
                        autoReleaseLabel.trim() ||
                        `v${renderModel.workingSource.revision}-${format}`,
                    }
                  : {}),
              })
            }
          >
            <Icon icon="lucide:film" className="h-3.5 w-3.5" />
            {t('motion.renderStartBtn')}
          </Button>
        </div>
      </div>

      {/* VERSION 2: Active Rendering Snapshot (job.revision) */}
      <div
        data-render-version="active-snapshot"
        className="space-y-2 rounded-xl border border-border bg-surface-elevated p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-foreground">{t('motion.renderActiveTitle')}</span>
          {activeJob ? (
            <span className="rounded-md border border-violet-500/35 bg-violet-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-violet-700">
              rev #{activeJob.revision} · {activeJob.status}
            </span>
          ) : null}
        </div>

        {!activeJob ? (
          <div className="text-[11.5px] text-muted-foreground">{t('motion.renderActiveIdle')}</div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>
                {activeJob.format} · {activeJob.quality}
              </span>
              <span className="font-mono">
                {activeJob.renderedFrames !== undefined && activeJob.totalFrames
                  ? `${activeJob.renderedFrames}/${activeJob.totalFrames}f`
                  : `${Math.round((activeJob.progressRatio ?? 0) * 100)}%`}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
              <div
                style={{
                  width: `${Math.max(4, Math.min(100, Math.round((activeJob.progressRatio ?? 0) * 100)))}%`,
                }}
                className="h-full rounded-full bg-violet-600 transition-all duration-200"
              />
            </div>
            <Button
              variant="danger"
              size="xs"
              className="w-full"
              disabled={busy}
              onClick={() => void onCancelRender(activeJob.jobId)}
            >
              <Icon icon="heroicons:stop" className="h-3.5 w-3.5" />
              {t('motion.renderCancelBtn')}
            </Button>
          </div>
        )}
      </div>

      {/* VERSION 3: Last Succeeded Render */}
      <div
        data-render-version="last-succeeded"
        className="space-y-2 rounded-xl border border-border bg-surface-elevated p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-foreground">{t('motion.renderLastTitle')}</span>
          {succeededJob ? (
            <span className="rounded-md border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-700">
              rev #{succeededJob.revision}
            </span>
          ) : null}
        </div>

        {!succeededJob ? (
          <div className="text-[11.5px] text-muted-foreground">{t('motion.renderLastEmpty')}</div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="font-medium text-foreground">
                {succeededJob.format.toUpperCase()} · {succeededJob.quality}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {formatMotionBytes(succeededJob.outputBytes)}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {succeededJob.outputRelPath ? (
                <a
                  href={getPreviewAssetUrl(succeededJob.outputRelPath)}
                  download
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-[11.5px] font-medium text-foreground hover:border-border-strong"
                >
                  <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
                  {t('motion.renderDownloadBtn')}
                </a>
              ) : null}

              <Popover
                open={pinPopoverOpen}
                onOpenChange={(open) => {
                  if (open) {
                    setPinLabelDraft(`v${succeededJob.revision}-${succeededJob.format}`);
                  }
                  setPinPopoverOpen(open);
                }}
              >
                <PopoverTrigger asChild>
                  <Button
                    variant={renderModel.lastSucceeded?.isPinnedAsRelease ? 'active' : 'default'}
                    size="xs"
                    disabled={locked || busy}
                  >
                    <Icon icon="lucide:pin" className="h-3.5 w-3.5" />
                    {t('motion.renderPinReleaseBtn')}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-72 space-y-2.5 p-3">
                  <div className="text-[12px] font-semibold text-foreground">
                    {t('motion.renderPinReleaseBtn')}
                  </div>
                  <input
                    type="text"
                    value={pinLabelDraft}
                    placeholder={t('motion.renderReleaseLabelPlaceholder')}
                    onChange={(e) => setPinLabelDraft(e.target.value)}
                    className="w-full rounded-lg border border-border-strong bg-background px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent"
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button variant="ghost" size="xs" onClick={() => setPinPopoverOpen(false)}>
                      {t('common.cancel')}
                    </Button>
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={!pinLabelDraft.trim() || busy}
                      onClick={() => {
                        const label = pinLabelDraft.trim();
                        setPinPopoverOpen(false);
                        void onPinRelease(succeededJob.jobId, label);
                      }}
                    >
                      {t('common.save')}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        )}
      </div>

      {/* Delivery Releases Archive (`releases/`) */}
      <div className="space-y-2 rounded-xl border border-border bg-surface-elevated p-3">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <Icon icon="lucide:archive" className="h-3.5 w-3.5 text-accent" />
          <span>
            {t('motion.renderReleasesHeading', { count: renderModel.releases.length })}
          </span>
        </div>

        {renderModel.releases.length === 0 ? (
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t('motion.renderReleasesEmpty')}
          </p>
        ) : (
          <div className="space-y-1.5">
            {renderModel.releases.map((rel) => (
              <div
                key={rel.releaseId}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-semibold text-foreground">
                    {rel.label}
                  </div>
                  <div className="font-mono text-[10px] text-muted-foreground">
                    rev #{rel.revision}
                    {rel.format ? ` · ${rel.format}` : ''}
                    {rel.sizeBytes ? ` · ${formatMotionBytes(rel.sizeBytes)}` : ''}
                  </div>
                </div>

                <Popover
                  open={restorePopoverId === rel.releaseId}
                  onOpenChange={(open) => setRestorePopoverId(open ? rel.releaseId : null)}
                >
                  <PopoverTrigger asChild>
                    <Button variant="ghost" size="xs" disabled={locked || busy}>
                      <Icon icon="lucide:archive-restore" className="h-3.5 w-3.5" />
                      {t('motion.renderRestoreBtn')}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-72 space-y-2.5 p-3">
                    <p className="text-[12px] leading-relaxed text-foreground">
                      {t('motion.renderRestoreConfirm', {
                        label: rel.label,
                        rev: rel.revision,
                      })}
                    </p>
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setRestorePopoverId(null)}
                      >
                        {t('common.cancel')}
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={busy || locked}
                        onClick={() => {
                          setRestorePopoverId(null);
                          void onRestoreRelease(rel.releaseId, rel.label);
                        }}
                      >
                        {t('motion.renderRestoreBtn')}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
