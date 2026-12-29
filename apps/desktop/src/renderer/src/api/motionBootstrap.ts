import { getVideoMotionArtifactApiPrefix } from '@antielement/shared';
import type { DaemonClient, MutationOptions } from './daemonClient';

export interface CreateStarterMotionArtifactInput {
  title: string;
  width?: number;
  height?: number;
  fps?: number;
}

/**
 * Creates a first-class `kind: "motion"` starter artifact via Daemon's
 * `VideoMotionService` (`PUT /api/projects/:pid/artifacts/:aid/video-motion`),
 * initializing `index.html`, `hyperframes.json`, `compositions/scene-01-intro.html`,
 * `assets/brand/brand-tokens.css`, and `motion.vibit.json`.
 */
export async function createStarterMotionArtifact(
  client: DaemonClient,
  projectId: string,
  artifactId: string,
  input: CreateStarterMotionArtifactInput,
  options?: MutationOptions,
): Promise<void> {
  const url = `${client.baseUrl.replace(/\/+$/, '')}${getVideoMotionArtifactApiPrefix(
    projectId,
    artifactId,
  )}`;
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...(client.sessionToken ? { 'X-Antielement-Token': client.sessionToken } : {}),
      ...(options?.mutationId ? { 'X-Antielement-Mutation-Id': options.mutationId } : {}),
    },
    body: JSON.stringify({
      title: input.title,
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
      ...(input.fps ? { fps: input.fps } : {}),
      author: 'user',
    }),
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new Error(message);
  }
}
