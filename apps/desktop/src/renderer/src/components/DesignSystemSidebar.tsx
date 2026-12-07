import React, { useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  ArtifactDesignSystemResponse,
  DesignSystemDocEntry,
  DesignSystemFileEntry,
} from '@antielement/shared';
import type { CanvasFrameInfo } from './ArtifactViewport';

interface DesignSystemSidebarProps {
  projectId: string;
  artifactId: string;
  artifactTitle: string;
  locked?: boolean;
  dsState: ArtifactDesignSystemResponse | null;
  loading: boolean;
  frames: CanvasFrameInfo[];
  focusedFrameId: string | null;
  activeDocId: string | null;
  onSelectCanvasFrame: (frameId: string) => void;
  onOpenOverview: () => void;
  onOpenDoc: (doc: DesignSystemDocEntry) => void;
  onOpenProjectDesignMd: () => void;
  onOpenFile: (file: DesignSystemFileEntry) => void;
}

const NAV_ICON_ALLOWLIST: Record<string, string> = {
  'heroicons:book-open': 'heroicons:book-open',
  'heroicons:swatch': 'heroicons:swatch',
  'lucide:type': 'lucide:type',
  'lucide:move-horizontal': 'lucide:move-horizontal',
  'lucide:square-round-corner': 'lucide:square-round-corner',
  'heroicons:square-2-stack': 'heroicons:square-2-stack',
  'lucide:circle-dot': 'lucide:circle-dot',
  'lucide:layout-panel-left': 'lucide:layout-panel-left',
  'lucide:sparkles': 'lucide:sparkles',
  'heroicons:cube': 'heroicons:cube',
  'heroicons:photo': 'heroicons:photo',
};

function resolveNavIcon(raw: string): string {
  return NAV_ICON_ALLOWLIST[raw] ?? 'heroicons:rectangle-stack';
}

export const DesignSystemSidebar: React.FC<DesignSystemSidebarProps> = ({
  projectId,
  artifactId,
  artifactTitle,
  locked = false,
  dsState,
  loading,
  frames,
  focusedFrameId,
  activeDocId,
  onSelectCanvasFrame,
  onOpenOverview,
  onOpenDoc,
  onOpenProjectDesignMd,
  onOpenFile,
}) => {
  const [search, setSearch] = useState('');
  const [componentsOpen, setComponentsOpen] = useState(true);
  const [specsComponentsOpen, setSpecsComponentsOpen] = useState(false);
  const [specsAssetsOpen, setSpecsAssetsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [copiedUpgrade, setCopiedUpgrade] = useState(false);

  const pkg = dsState?.package ?? null;
  const isLegacy = Boolean(dsState?.isLegacy && !pkg);
  const query = search.trim().toLowerCase();

  const filteredNav = useMemo(() => {
    if (!pkg) return [];
    if (!query) return pkg.nav;
    return pkg.nav
      .map((item) => {
        const selfMatch = item.label.toLowerCase().includes(query);
        const matchedChildren = (item.children ?? []).filter((c) =>
          c.label.toLowerCase().includes(query),
        );
        if (selfMatch) return item;
        if (matchedChildren.length > 0) {
          return { ...item, children: matchedChildren };
        }
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [pkg, query]);

  const filteredLegacyFrames = useMemo(() => {
    if (!query) return frames;
    return frames.filter((f) => f.title.toLowerCase().includes(query) || f.id.toLowerCase().includes(query));
  }, [frames, query]);

  const { overviewDocs, componentDocs, assetDocs, codeDocs } = useMemo(() => {
    const all = pkg?.docs ?? [];
    const match = (d: DesignSystemDocEntry) =>
      !query ||
      d.title.toLowerCase().includes(query) ||
      d.path.toLowerCase().includes(query) ||
      (d.group ?? '').toLowerCase().includes(query);
    return {
      overviewDocs: all.filter((d) => d.category === 'overview' && match(d)),
      componentDocs: all.filter((d) => d.category === 'component' && match(d)),
      assetDocs: all.filter((d) => d.category === 'asset' && match(d)),
      codeDocs: all.filter((d) => d.category === 'code' && match(d)),
    };
  }, [pkg, query]);

  const filteredFiles = useMemo(() => {
    const list = pkg?.files ?? [];
    if (!query) return list;
    return list.filter((f) => f.path.toLowerCase().includes(query));
  }, [pkg, query]);

  const handleCopyUpgradePrompt = async () => {
    const promptText = [
      `Please upgrade the legacy v1 Design System artifact "${projectId}/${artifactId}" ("${artifactTitle}") to the structured Design System v2 format using design-system-extract.`,
      `Scan the project codebase (if linked via workspacePath) and existing DESIGN.md, extract structured tokens (color with usage/contrast, grouped typography scale, spacing, radius, shadow, layout, motion), root README.md guidelines, component previews, and SVG assets, then persist via upsert_design_system_package (with artifactId="${artifactId}").`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(promptText);
      setCopiedUpgrade(true);
      window.setTimeout(() => setCopiedUpgrade(false), 2200);
    } catch {
      // Ignore clipboard error.
    }
  };

  return (
    <aside className="flex h-full w-[248px] shrink-0 flex-col border-r border-border bg-surface select-none">
      {/* Search Bar */}
      <div className="p-3 pb-2">
        <div className="relative">
          <Icon
            icon="heroicons:magnifying-glass"
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-subtle-foreground"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tokens, specs, files"
            className="h-8 w-full rounded-[9px] border border-border bg-surface-elevated pr-7 pl-8 text-[12px] text-foreground placeholder:text-subtle-foreground focus:border-accent focus:outline-none"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-subtle-foreground hover:text-foreground"
            >
              <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Scrollable Nav */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2.5 pb-4">
        {loading ? (
          <div className="px-2 py-3 text-[12px] text-muted-foreground">Loading index…</div>
        ) : null}

        {isLegacy ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-2.5 text-[11.5px] leading-relaxed">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <Icon icon="lucide:sparkles" className="h-3.5 w-3.5 text-amber-600" />
              <span>Legacy Design System (v1)</span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Ask Antigravity to upgrade this artifact to v2 for structured tokens, component cards, and separated specs.
            </p>
            <button
              type="button"
              onClick={() => void handleCopyUpgradePrompt()}
              className="mt-2 inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2 text-[11px] font-semibold text-foreground transition-colors hover:bg-surface-hover"
            >
              <Icon
                icon={copiedUpgrade ? 'heroicons:check' : 'heroicons:clipboard'}
                className="h-3.5 w-3.5"
              />
              <span>{copiedUpgrade ? 'Prompt Copied' : 'Copy Upgrade Prompt'}</span>
            </button>
          </div>
        ) : null}

        {/* Canvas Artboard Sections */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
              Canvas
            </span>
            <button
              type="button"
              onClick={onOpenOverview}
              className="cursor-pointer text-[10.5px] font-medium text-muted-foreground hover:text-foreground"
            >
              Fit All
            </button>
          </div>

          <div className="space-y-0.5">
            {pkg ? (
              filteredNav.map((item) => {
                const hasChildren = Boolean(item.children?.length);
                const isActive = !activeDocId && focusedFrameId === item.frameId;
                return (
                  <div key={item.id}>
                    <div className="flex items-center">
                      <button
                        type="button"
                        onClick={() => onSelectCanvasFrame(item.frameId)}
                        className={`flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                          isActive
                            ? 'bg-surface-hover font-semibold text-foreground'
                            : 'text-foreground/85 hover:bg-surface-hover'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon
                            icon={resolveNavIcon(item.icon)}
                            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.badge !== undefined ? (
                          <span className="font-mono text-[10.5px] tabular-nums text-subtle-foreground">
                            {item.badge}
                          </span>
                        ) : null}
                      </button>
                      {hasChildren ? (
                        <button
                          type="button"
                          onClick={() => setComponentsOpen((v) => !v)}
                          aria-label="Toggle component groups"
                          className="ml-0.5 inline-grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                        >
                          <Icon
                            icon={
                              componentsOpen ? 'heroicons:chevron-down' : 'heroicons:chevron-right'
                            }
                            className="h-3 w-3"
                          />
                        </button>
                      ) : null}
                    </div>

                    {hasChildren && (componentsOpen || query) ? (
                      <div className="mt-0.5 ml-5 space-y-0.5 border-l border-border pl-2">
                        {item.children!.map((child) => {
                          const childActive = !activeDocId && focusedFrameId === child.frameId;
                          return (
                            <button
                              key={child.id}
                              type="button"
                              onClick={() => onSelectCanvasFrame(child.frameId)}
                              className={`flex w-full cursor-pointer items-center justify-between rounded-[7px] px-2 py-1 text-left text-[12px] transition-colors ${
                                childActive
                                  ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                                  : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                              }`}
                            >
                              <span className="truncate">{child.label}</span>
                              {child.subtitle ? (
                                <span className="font-mono text-[10.5px] tabular-nums opacity-70">
                                  {child.subtitle}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })
            ) : (
              filteredLegacyFrames.map((frame) => {
                const isActive = !activeDocId && focusedFrameId === frame.id;
                return (
                  <button
                    key={frame.id}
                    type="button"
                    onClick={() => onSelectCanvasFrame(frame.id)}
                    className={`flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                      isActive
                        ? 'bg-surface-hover font-semibold text-foreground'
                        : 'text-foreground/85 hover:bg-surface-hover'
                    }`}
                  >
                    <Icon
                      icon="heroicons:rectangle-stack"
                      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="truncate">{frame.title}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Engineering Specs & Docs (opens separate reader, not on canvas) */}
        <div className="border-t border-border pt-3">
          <div className="mb-1 px-2 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
            Specs &amp; Guidelines
          </div>

          <div className="space-y-0.5">
            {overviewDocs.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDoc(doc)}
                className={`flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                  activeDocId === doc.id
                    ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                    : 'text-foreground/85 hover:bg-surface-hover'
                }`}
              >
                <Icon icon="heroicons:document-text" className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate">{doc.title}</span>
              </button>
            ))}

            <button
              type="button"
              onClick={onOpenProjectDesignMd}
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                activeDocId === 'project-design-md'
                  ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                  : 'text-foreground/85 hover:bg-surface-hover'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon icon="lucide:file-pen-line" className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate">DESIGN.md</span>
              </span>
              {locked ? (
                <span className="inline-flex items-center gap-1 rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                  <Icon icon="lucide:lock" className="h-2.5 w-2.5" />
                  <span>Locked</span>
                </span>
              ) : (
                <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  Edit
                </span>
              )}
            </button>

            {componentDocs.length > 0 ? (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setSpecsComponentsOpen((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-[12px] font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                >
                  <span className="flex items-center gap-2">
                    <Icon
                      icon={
                        specsComponentsOpen || Boolean(query)
                          ? 'heroicons:chevron-down'
                          : 'heroicons:chevron-right'
                      }
                      className="h-3.5 w-3.5"
                    />
                    <span>Component Specs</span>
                  </span>
                  <span className="font-mono text-[10.5px] tabular-nums">{componentDocs.length}</span>
                </button>
                {specsComponentsOpen || Boolean(query) ? (
                  <div className="mt-0.5 ml-4 space-y-0.5 border-l border-border pl-2">
                    {componentDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => onOpenDoc(doc)}
                        className={`flex w-full cursor-pointer items-center justify-between rounded-[7px] px-2 py-1 text-left text-[12px] ${
                          activeDocId === doc.id
                            ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                            : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                        }`}
                      >
                        <span className="truncate">{doc.title}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {assetDocs.length > 0 ? (
              <div>
                <button
                  type="button"
                  onClick={() => setSpecsAssetsOpen((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-[12px] font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                >
                  <span className="flex items-center gap-2">
                    <Icon
                      icon={
                        specsAssetsOpen || Boolean(query)
                          ? 'heroicons:chevron-down'
                          : 'heroicons:chevron-right'
                      }
                      className="h-3.5 w-3.5"
                    />
                    <span>Asset Guides</span>
                  </span>
                  <span className="font-mono text-[10.5px] tabular-nums">{assetDocs.length}</span>
                </button>
                {specsAssetsOpen || Boolean(query) ? (
                  <div className="mt-0.5 ml-4 space-y-0.5 border-l border-border pl-2">
                    {assetDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => onOpenDoc(doc)}
                        className={`flex w-full cursor-pointer items-center justify-between rounded-[7px] px-2 py-1 text-left text-[12px] ${
                          activeDocId === doc.id
                            ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                            : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                        }`}
                      >
                        <span className="truncate">{doc.title}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {codeDocs.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDoc(doc)}
                className={`flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                  activeDocId === doc.id
                    ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                    : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                }`}
              >
                <Icon icon="lucide:code-2" className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate font-mono">{doc.title}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Raw Files Tree */}
        {pkg && filteredFiles.length > 0 ? (
          <div className="border-t border-border pt-3">
            <button
              type="button"
              onClick={() => setFilesOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between rounded-[9px] px-2 py-1 text-left text-[12px] font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              <span className="flex items-center gap-2">
                <Icon icon="heroicons:folder" className="h-3.5 w-3.5" />
                <span>Files</span>
              </span>
              <span className="font-mono text-[10.5px] tabular-nums">{filteredFiles.length}</span>
            </button>
            {filesOpen || Boolean(query) ? (
              <div className="mt-1 space-y-0.5">
                {filteredFiles.map((file) => {
                  const docId = `file:${file.path}`;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => onOpenFile(file)}
                      title={file.path}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2.5 py-1 text-left font-mono text-[11px] ${
                        activeDocId === docId
                          ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                          : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                      }`}
                    >
                      <span className="truncate">{file.path}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  );
};
