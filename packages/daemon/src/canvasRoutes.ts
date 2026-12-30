import { StoreError, type CanvasSourceKind } from '@antielement/shared';
import type {
  AiHostId, CanvasEdit, DaemonWsEvent, PatchArtifactElementInput, PatchArtifactElementsInput,
  PatchArtifactFrameInput, PatchArtifactSourceInput, ProjectManifest, SetAgentActivityRequest,
} from '@antielement/shared';
import { getArtifactOutline, patchArtifactElement, patchArtifactElements, patchArtifactFrame, patchArtifactSource } from './store.js';

interface CanvasRouteContext {
  projectId: string;
  artifactId: string;
  method: string;
  parts: string[];
  url: URL;
  homeDir?: string;
  mcpHost: AiHostId | null;
  mutationId?: string;
  readBody: () => Promise<Record<string, unknown>>;
  decodeSegment: (value: string) => string;
  broadcast: (event: DaemonWsEvent) => void;
  setAgentActivity: (activity: SetAgentActivityRequest) => void;
  send: (value: unknown) => void;
}

export async function tryHandleCanvasRoute({
  projectId, artifactId, method, parts, url, homeDir, mcpHost, mutationId,
  readBody, decodeSegment, broadcast, setAgentActivity, send,
}: CanvasRouteContext): Promise<boolean> {
  if (method === 'GET' && parts.length === 6 && parts[5] === 'outline') {
    const query = url.searchParams;
    const depth = Number.parseInt(query.get('maxDepth') ?? '', 10);
    const number = (key: string) => query.has(key) ? Number(query.get(key)?.trim() || NaN) : undefined;
    const flag = (key: string) => {
      const value = query.get(key);
      if (value === null) return undefined;
      if (value === 'true' || value === '1') return true;
      if (value === 'false' || value === '0') return false;
      throw new StoreError(400, 'Invalid ' + key + '.');
    };
    send(await getArtifactOutline(projectId, artifactId, {
      frameId: query.get('frameId') || undefined,
      dcId: query.get('dcId') || undefined,
      query: query.get('query') || undefined,
      maxDepth: Number.isInteger(depth) ? depth : undefined,
      compact: flag('compact'),
      sourceQuery: query.get('sourceQuery') ?? undefined,
      sourceOffset: number('sourceOffset'),
      sourceLimit: number('sourceLimit'),
      startLine: number('startLine'),
      endLine: number('endLine'),
      contextLines: number('contextLines'),
      caseSensitive: flag('caseSensitive'),
      regex: flag('regex'),
      maxResults: number('maxResults'),
      owner: query.get('owner') ?? undefined,
      include: query.has('include') ? query.getAll('include').flatMap(v => v.split(',')) as CanvasSourceKind[] : undefined,
    }, homeDir));
    return true;
  }
  if (method !== 'PATCH') return false;

  const finish = (
    operation: string,
    { manifest, canvasEdit }: { manifest: ProjectManifest; canvasEdit?: CanvasEdit },
    frameId?: string,
  ) => {
    broadcast({
      type: 'artifact.updated', projectId, artifactId, updatedAt: manifest.updatedAt,
      ...(mutationId ? { mutationId } : {}), canvasEdit,
    });
    broadcast({ type: 'project.updated', projectId, manifest });
    if (mcpHost) {
      setAgentActivity({ projectId, artifactId, frameId, host: mcpHost, phase: 'done', operation });
    }
  };

  if (parts.length === 6 && parts[5] === 'source') {
    const body = await readBody();
    const result = await patchArtifactSource(projectId, artifactId, body as unknown as PatchArtifactSourceInput, homeDir);
    finish('patch_artifact_source', result);
    send({ meta: result.meta, changedCount: result.changedCount });
    return true;
  }
  if (parts.length === 6 && parts[5] === 'elements') {
    const body = await readBody();
    const { manifest, canvasEdit, ...result } = await patchArtifactElements(
      projectId, artifactId, body as unknown as PatchArtifactElementsInput, homeDir,
    );
    finish('update_canvas_elements', { manifest, canvasEdit }, result.frameId);
    send(result);
    return true;
  }
  if (parts[5] !== 'frames' || !parts[6]) return false;
  const frameId = decodeSegment(parts[6]);
  if (parts.length === 7) {
    const body = await readBody();
    const { manifest, canvasEdit, ...result } = await patchArtifactFrame(projectId, artifactId, frameId, {
      ...(body as unknown as PatchArtifactFrameInput),
      preserveStyleOverrides: body.preserveStyleOverrides === undefined ? Boolean(mcpHost) : body.preserveStyleOverrides === true,
    }, homeDir);
    finish('patch_artifact_frame', { manifest, canvasEdit }, result.frameId);
    send(result);
    return true;
  }
  if (parts.length === 9 && parts[7] === 'elements' && parts[8]) {
    const body = await readBody();
    const { manifest, canvasEdit, ...result } = await patchArtifactElement(
      projectId, artifactId, frameId, decodeSegment(parts[8]), body as unknown as PatchArtifactElementInput, homeDir,
    );
    finish('patch_artifact_element', { manifest, canvasEdit }, result.frameId);
    send(result);
    return true;
  }
  return false;
}
