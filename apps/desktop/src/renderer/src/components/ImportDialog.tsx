import React, { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import type { ArtifactKind, ImportArtifactInput, ProjectManifest } from '@antielement/shared';
import { useI18n } from '../i18n';
import { sanitizeErrorForUser } from '../lib/errorSanitizer';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Switch } from './ui/switch';

interface ImportDialogProps {
  open: boolean;
  projects: ProjectManifest[];
  initialFile?: File | null;
  defaultProjectId?: string | null;
  onClose: () => void;
  onImport: (
    projectTarget: { projectId: string; createName?: string },
    input: ImportArtifactInput,
  ) => Promise<void>;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function basenameFromPath(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
}

export const ImportDialog: React.FC<ImportDialogProps> = ({
  open,
  projects,
  initialFile,
  defaultProjectId,
  onClose,
  onImport,
}) => {
  const { locale, t } = useI18n();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedDirPath, setSelectedDirPath] = useState<string | null>(null);
  const [projectChoice, setProjectChoice] = useState<string>('');
  const [newProjectName, setNewProjectName] = useState('');
  const [titleOverride, setTitleOverride] = useState('');
  const [kind, setKind] = useState<ArtifactKind>('design');
  const [kindManuallySet, setKindManuallySet] = useState(false);
  const [syncDesignSystem, setSyncDesignSystem] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setError(null);
    const firstProjId = projects[0]?.id;
    if (firstProjId) {
      setProjectChoice(
        defaultProjectId && projects.some((p) => p.id === defaultProjectId)
          ? defaultProjectId
          : firstProjId,
      );
    } else {
      setProjectChoice('__new__');
    }
    setSelectedDirPath(null);
    if (initialFile) {
      setSelectedFile(initialFile);
      const base = initialFile.name.replace(/\.(html?|zip)$/i, '');
      setTitleOverride(base);
      setKind(/design[\s_-]*system|tokens/i.test(base) ? 'design-system' : 'design');
      setKindManuallySet(false);
    } else {
      setSelectedFile(null);
      setTitleOverride('');
      setKind('design');
      setKindManuallySet(false);
    }
  }, [open, initialFile, defaultProjectId, projects]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) {
    return null;
  }

  const isZip = Boolean(selectedFile?.name.toLowerCase().endsWith('.zip'));
  const hasSelection = Boolean(selectedFile || selectedDirPath);
  const canPickFolder = Boolean(window.antielement?.pickWorkspaceDir);

  const handleFileChange = (file: File | null) => {
    if (!file) {
      return;
    }
    setSelectedDirPath(null);
    setSelectedFile(file);
    setError(null);
    const base = file.name.replace(/\.(html?|zip)$/i, '');
    if (!titleOverride.trim()) {
      setTitleOverride(base);
    }
    if (/design[\s_-]*system|tokens/i.test(base)) {
      setKind('design-system');
    }
    setKindManuallySet(false);
  };

  const handlePickFolder = async () => {
    if (!window.antielement?.pickWorkspaceDir || submitting) {
      return;
    }
    const picked = await window.antielement.pickWorkspaceDir();
    if (picked.canceled || !picked.path) {
      return;
    }
    setSelectedFile(null);
    setSelectedDirPath(picked.path);
    setError(null);
    const folderBase = basenameFromPath(picked.path);
    if (!titleOverride.trim()) {
      setTitleOverride(folderBase);
    }
    setKind('motion');
    setKindManuallySet(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !hasSelection) {
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      let input: ImportArtifactInput;
      if (selectedDirPath) {
        input = {
          format: 'directory',
          sourcePath: selectedDirPath,
          title: titleOverride.trim() || undefined,
          kind: kindManuallySet ? kind : undefined,
          syncDesignSystem,
        };
      } else {
        const file = selectedFile!;
        const lowerName = file.name.toLowerCase();
        if (
          !lowerName.endsWith('.html') &&
          !lowerName.endsWith('.htm') &&
          !lowerName.endsWith('.zip')
        ) {
          setError(t('import.invalidExt'));
          setSubmitting(false);
          return;
        }
        if (lowerName.endsWith('.zip')) {
          const buf = await file.arrayBuffer();
          input = {
            format: 'zip',
            zipBase64: arrayBufferToBase64(buf),
            filename: file.name,
            title: titleOverride.trim() || undefined,
            kind: kindManuallySet ? kind : undefined,
            syncDesignSystem,
          };
        } else {
          const content = await file.text();
          input = {
            format: 'html',
            content,
            filename: file.name,
            title: titleOverride.trim() || undefined,
            kind: kind === 'motion' ? 'design' : kind,
            syncDesignSystem: false,
          };
        }
      }

      const creatingNew = projectChoice === '__new__' || projects.length === 0;
      const cleanName = newProjectName.trim() || t('import.defaultImportProjectName');
      const targetId = creatingNew
        ? cleanName
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '') || `imports-${Date.now()}`
        : projectChoice;

      await onImport(
        creatingNew ? { projectId: targetId, createName: cleanName } : { projectId: targetId },
        input,
      );
      onClose();
    } catch (err) {
      console.error('Import failed:', err);
      setError(sanitizeErrorForUser(err, 'import', locale).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!submitting) {
          onClose();
        }
      }}
      className="ae-fade-in ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[448px] rounded-2xl border border-border-strong bg-surface p-5 shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        <div className="mb-4 flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">
              {t('import.title')}
            </h2>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              {t('import.subtitlePrefix')}
              <code className="font-mono">.html</code>
              {t('import.subtitleMiddle')}
              <code className="font-mono">.zip</code>
              {t('import.subtitleSuffix')}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('import.closeAria')}>
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-border-strong bg-surface-elevated px-4 py-4 text-center transition-colors hover:border-accent">
              <input
                type="file"
                accept=".html,.htm,.zip"
                className="hidden"
                onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
              />
              {selectedFile ? (
                <div className="flex items-center gap-2 text-[12.5px] font-medium text-foreground">
                  {isZip ? (
                    <Icon icon="heroicons:archive-box" className="h-4 w-4 text-accent" />
                  ) : (
                    <Icon icon="heroicons:code-bracket-square" className="h-4 w-4 text-accent" />
                  )}
                  <span className="max-w-[280px] truncate">{selectedFile.name}</span>
                </div>
              ) : selectedDirPath ? (
                <div className="flex items-center gap-2 text-[12.5px] font-medium text-foreground">
                  <Icon icon="lucide:folder-open" className="h-4 w-4 text-violet-600" />
                  <span className="max-w-[280px] truncate" title={selectedDirPath}>
                    {basenameFromPath(selectedDirPath)}/
                  </span>
                </div>
              ) : (
                <>
                  <Icon
                    icon="heroicons:arrow-up-tray"
                    className="mb-1.5 h-4 w-4 text-muted-foreground"
                  />
                  <span className="text-[12.5px] font-medium text-foreground">
                    {t('import.chooseFile')}
                  </span>
                  <span className="mt-0.5 text-[11px] text-muted-foreground">
                    {t('import.chooseFileHint')}
                  </span>
                </>
              )}
            </label>

            {canPickFolder ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void handlePickFolder()}
                className="w-full justify-center rounded-lg text-[12px]"
              >
                <Icon icon="lucide:folder-open" className="h-3.5 w-3.5 text-violet-600" />
                <span>{t('import.chooseFolder')}</span>
              </Button>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-muted-foreground">
              {t('import.targetProject')}
            </label>
            <select
              value={projectChoice}
              onChange={(e) => setProjectChoice(e.target.value)}
              className="h-8 w-full rounded-md border border-border bg-surface-elevated px-2.5 text-[12.5px] text-foreground focus:border-accent focus:outline-none"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.artifacts.length})
                </option>
              ))}
              <option value="__new__">{t('import.createNewProjectOption')}</option>
            </select>
            {projectChoice === '__new__' || projects.length === 0 ? (
              <Input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder={t('import.newProjectPlaceholder')}
                className="mt-1.5"
              />
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-muted-foreground">
              {t('import.artifactTitle')}
            </label>
            <Input
              value={titleOverride}
              onChange={(e) => setTitleOverride(e.target.value)}
              placeholder={t('import.artifactTitlePlaceholder')}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] font-medium text-muted-foreground">
              {t('import.artifactType')}
            </span>
            <div className="flex items-center gap-0.5 rounded-[9px] border border-border bg-black/[0.045] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setKind('design');
                  setKindManuallySet(true);
                }}
                className={`cursor-pointer rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium ${
                  kind === 'design'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground'
                }`}
              >
                {t('common.design')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setKind('design-system');
                  setKindManuallySet(true);
                }}
                className={`cursor-pointer rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium ${
                  kind === 'design-system'
                    ? 'bg-surface text-ds-fg shadow-xs'
                    : 'text-muted-foreground'
                }`}
              >
                {t('common.designSystem')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setKind('motion');
                  setKindManuallySet(true);
                }}
                className={`cursor-pointer rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium ${
                  kind === 'motion'
                    ? 'bg-surface text-violet-700 shadow-xs'
                    : 'text-muted-foreground'
                }`}
              >
                {t('common.kindMotion')}
              </button>
            </div>
          </div>

          {isZip || selectedDirPath ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-elevated px-3 py-2">
              <div>
                <div className="text-[12px] font-medium text-foreground">
                  {t('import.syncDsTitle')}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t('import.syncDsDesc')}
                </div>
              </div>
              <Switch checked={syncDesignSystem} onCheckedChange={setSyncDesignSystem} />
            </div>
          ) : null}

          {error ? (
            <div className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-[12px] text-danger">
              {error}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || !hasSelection}
              className="bg-[#14161b] text-white hover:bg-[#232730]"
            >
              {submitting ? t('import.importing') : t('import.submit')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
