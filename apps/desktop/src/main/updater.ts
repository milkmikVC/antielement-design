import { execFile as execFileCb, spawn as spawnCb } from 'node:child_process';
import { constants as fsConstants, createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, shell } from 'electron';
import {
  APP_VERSION,
  extractSha256Digest,
  isNewerVersion,
  parseSemver,
  parseSha256Checksums,
  type AppUpdateActionResult,
  type AppUpdateInstallCapability,
  type AppUpdateReleaseInfo,
  type AppUpdateState,
} from '@antielement/shared';
import { resolveWindowsPowerShellPath } from './antigravityProbe.js';

export { resolveWindowsPowerShellPath };

const execFileAsync = promisify(execFileCb);

const DEFAULT_UPDATE_REPO = 'milkmikVC/antielement-design';
const DEFAULT_RELEASES_URL = `https://github.com/${DEFAULT_UPDATE_REPO}/releases`;
const CHECK_TIMEOUT_MS = 12_000;
const DOWNLOAD_PROGRESS_THROTTLE_MS = 150;
const BUNDLE_ID = 'com.antielement.design';

interface GitHubReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  digest?: unknown;
}

export interface GitHubReleasePayload {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

export interface SelectedMacReleaseAssets {
  version: string;
  tagName: string;
  publishedAt: string | null;
  releaseUrl: string;
  notes: string;
  zipUrl: string | null;
  zipName: string | null;
  zipSize: number | null;
  zipSha256: string | null;
  dmgUrl: string | null;
  dmgName: string | null;
  checksumUrl: string | null;
}

export interface SelectedReleaseAssets extends SelectedMacReleaseAssets {
  packageUrl: string | null;
  packageName: string | null;
  packageSize: number | null;
  packageSha256: string | null;
  checksumUrls: string[];
}

function getRepoSlug(): string {
  const override = process.env.ANTIELEMENT_UPDATE_REPO?.trim();
  if (override && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(override)) {
    return override;
  }
  return DEFAULT_UPDATE_REPO;
}

function getDefaultFeedUrl(): string {
  const override = process.env.ANTIELEMENT_UPDATE_FEED_URL?.trim();
  if (override) {
    return override;
  }
  return `https://api.github.com/repos/${getRepoSlug()}/releases/latest`;
}

export function isSafeUpdateUrl(rawUrl: string, allowedOverrideOrigin?: string | null): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (allowedOverrideOrigin && parsed.origin === allowedOverrideOrigin) {
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  return (
    host === 'github.com' ||
    host === 'api.github.com' ||
    host.endsWith('.githubusercontent.com')
  );
}

function extractGitHubApiRepoSlug(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'api.github.com') {
    return null;
  }

  const match = parsed.pathname.match(/^\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/releases\/latest\/?$/);
  return match?.[1] ?? null;
}

function isGitHubRateLimitResponse(res: Response, bodyText: string): boolean {
  if (res.status === 429) {
    return true;
  }
  if (res.status === 403) {
    return (
      res.headers.get('x-ratelimit-remaining') === '0' ||
      /rate limit/i.test(bodyText)
    );
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse release download links and SHA-256 digests from GitHub's
 * `/releases/expanded_assets/<tag>` HTML fragment.
 */
export function parseExpandedAssetsHtml(html: string, repoSlug: string): GitHubReleaseAsset[] {
  const escapedSlug = escapeRegExp(repoSlug);
  const hrefPattern = new RegExp(`href="(\\/${escapedSlug}\\/releases\\/download\\/[^"]+)"`, 'i');
  const liPattern = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  const seenUrls = new Set<string>();
  const assets: GitHubReleaseAsset[] = [];

  let liMatch: RegExpExecArray | null;
  while ((liMatch = liPattern.exec(html)) !== null) {
    const block = liMatch[1] ?? '';
    const hrefMatch = block.match(hrefPattern);
    if (!hrefMatch?.[1]) {
      continue;
    }

    const downloadUrl = `https://github.com${hrefMatch[1]}`;
    if (seenUrls.has(downloadUrl)) {
      continue;
    }
    seenUrls.add(downloadUrl);

    const lastSegment = hrefMatch[1].split('/').pop() ?? '';
    let decodedName = lastSegment;
    try {
      decodedName = decodeURIComponent(lastSegment);
    } catch {
      // Keep raw segment if percent-encoding is malformed.
    }

    const shaMatch = block.match(/sha256:([a-fA-F0-9]{64})/i);
    assets.push({
      name: decodedName,
      browser_download_url: downloadUrl,
      digest: shaMatch?.[1] ? `sha256:${shaMatch[1].toLowerCase()}` : undefined,
    });
  }

  return assets;
}

function isMacZipAssetName(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.zip')) {
    return false;
  }
  if (lower.includes('win') || lower.includes('linux')) {
    return false;
  }
  return true;
}

function isWinExeAssetName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.exe') && !lower.includes('uninstall');
}

function collectChecksumUrls(
  validAssets: Array<{ name: string; url: string }>,
  platform: NodeJS.Platform,
  targetAssetName: string | null,
): string[] {
  const lowerTarget = targetAssetName ? `${targetAssetName.toLowerCase()}.sha256` : null;
  const platformChecksum =
    platform === 'win32'
      ? 'checksums-win.sha256'
      : platform === 'darwin'
        ? 'checksums-mac.sha256'
        : null;

  const exactMatches: string[] = [];
  const platformMatches: string[] = [];
  const genericMatches: string[] = [];

  for (const asset of validAssets) {
    const lower = asset.name.toLowerCase();
    if (lowerTarget && lower === lowerTarget) {
      exactMatches.push(asset.url);
    } else if (platformChecksum && lower === platformChecksum) {
      platformMatches.push(asset.url);
    } else if (
      lower === 'checksums.sha256' ||
      lower === 'sha256sums' ||
      lower === 'sha256sums.txt'
    ) {
      genericMatches.push(asset.url);
    }
  }

  return [...new Set([...exactMatches, ...platformMatches, ...genericMatches])];
}

function sanitizeAssetFilename(name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9._-]/g, '_');
  return base || 'update-package.zip';
}

/**
 * Extract normalized release metadata and platform installer/archive/checksum assets
 * from a GitHub Releases API payload.
 */
export function selectReleaseAssets(
  releaseJson: GitHubReleasePayload,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): SelectedReleaseAssets | null {
  const rawTag = typeof releaseJson.tag_name === 'string' ? releaseJson.tag_name.trim() : '';
  const parsed = parseSemver(rawTag);
  if (!parsed) {
    return null;
  }

  const version = `${parsed.major}.${parsed.minor}.${parsed.patch}${
    parsed.prerelease.length > 0 ? `-${parsed.prerelease.join('.')}` : ''
  }`;
  const releaseUrl =
    typeof releaseJson.html_url === 'string' && releaseJson.html_url.trim()
      ? releaseJson.html_url.trim()
      : `https://github.com/${getRepoSlug()}/releases/tag/${encodeURIComponent(rawTag)}`;
  const publishedAt =
    typeof releaseJson.published_at === 'string' && releaseJson.published_at.trim()
      ? releaseJson.published_at.trim()
      : null;
  const notes = typeof releaseJson.body === 'string' ? releaseJson.body.trim() : '';

  const rawAssets = Array.isArray(releaseJson.assets)
    ? (releaseJson.assets as GitHubReleaseAsset[])
    : [];

  const validAssets = rawAssets
    .map((asset) => {
      const name = typeof asset.name === 'string' ? asset.name.trim() : '';
      const url =
        typeof asset.browser_download_url === 'string'
          ? asset.browser_download_url.trim()
          : '';
      const size =
        typeof asset.size === 'number' && Number.isFinite(asset.size) && asset.size > 0
          ? asset.size
          : null;
      const digest =
        typeof asset.digest === 'string' ? extractSha256Digest(asset.digest) : null;
      return { name, url, size, digest };
    })
    .filter((asset) => asset.name.length > 0 && asset.url.length > 0);

  if (platform === 'win32') {
    const normalizedArch = arch === 'arm64' ? 'arm64' : 'x64';
    const otherArch = normalizedArch === 'arm64' ? 'x64' : 'arm64';
    const exeCandidates = validAssets.filter((asset) => isWinExeAssetName(asset.name));
    const preferredExe =
      exeCandidates.find((a) => a.name.toLowerCase().includes(normalizedArch)) ??
      exeCandidates.find((a) => !a.name.toLowerCase().includes(otherArch)) ??
      exeCandidates[0] ??
      null;
    const checksumUrls = collectChecksumUrls(validAssets, 'win32', preferredExe?.name ?? null);

    return {
      version,
      tagName: rawTag,
      publishedAt,
      releaseUrl,
      notes,
      packageUrl: preferredExe?.url ?? null,
      packageName: preferredExe?.name ?? null,
      packageSize: preferredExe?.size ?? null,
      packageSha256: preferredExe?.digest ?? null,
      zipUrl: null,
      zipName: null,
      zipSize: null,
      zipSha256: null,
      dmgUrl: null,
      dmgName: null,
      checksumUrl: checksumUrls[0] ?? null,
      checksumUrls,
    };
  }

  const normalizedArch = arch === 'x64' ? 'x64' : 'arm64';
  const otherArch = normalizedArch === 'arm64' ? 'x64' : 'arm64';

  const zipCandidates = validAssets.filter((asset) => isMacZipAssetName(asset.name));
  const preferredZip =
    zipCandidates.find((a) => a.name.toLowerCase().includes(normalizedArch)) ??
    zipCandidates.find((a) => {
      const lower = a.name.toLowerCase();
      return (lower.includes('mac') || lower.includes('darwin')) && !lower.includes(otherArch);
    }) ??
    zipCandidates.find((a) => !a.name.toLowerCase().includes(otherArch)) ??
    zipCandidates[0] ??
    null;

  const dmgCandidates = validAssets.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
  const preferredDmg =
    dmgCandidates.find((a) => a.name.toLowerCase().includes(normalizedArch)) ??
    dmgCandidates.find((a) => !a.name.toLowerCase().includes(otherArch)) ??
    dmgCandidates[0] ??
    null;

  const checksumUrls = collectChecksumUrls(validAssets, 'darwin', preferredZip?.name ?? null);

  return {
    version,
    tagName: rawTag,
    publishedAt,
    releaseUrl,
    notes,
    packageUrl: preferredZip?.url ?? null,
    packageName: preferredZip?.name ?? null,
    packageSize: preferredZip?.size ?? null,
    packageSha256: preferredZip?.digest ?? null,
    zipUrl: preferredZip?.url ?? null,
    zipName: preferredZip?.name ?? null,
    zipSize: preferredZip?.size ?? null,
    zipSha256: preferredZip?.digest ?? null,
    dmgUrl: preferredDmg?.url ?? null,
    dmgName: preferredDmg?.name ?? null,
    checksumUrl: checksumUrls[0] ?? null,
    checksumUrls,
  };
}

/**
 * Extract normalized release metadata and macOS `.zip` / `.dmg` / checksum assets
 * from a GitHub Releases API payload.
 */
export function selectMacReleaseAssets(
  releaseJson: GitHubReleasePayload,
  arch: string = process.arch,
): SelectedMacReleaseAssets | null {
  const selected = selectReleaseAssets(releaseJson, 'darwin', arch);
  if (!selected) {
    return null;
  }
  return {
    version: selected.version,
    tagName: selected.tagName,
    publishedAt: selected.publishedAt,
    releaseUrl: selected.releaseUrl,
    notes: selected.notes,
    zipUrl: selected.zipUrl,
    zipName: selected.zipName,
    zipSize: selected.zipSize,
    zipSha256: selected.zipSha256,
    dmgUrl: selected.dmgUrl,
    dmgName: selected.dmgName,
    checksumUrl: selected.checksumUrl,
  };
}

/**
 * Resolve the enclosing macOS `.app` bundle path from `process.execPath`
 * (`/Applications/Antielement Design.app/Contents/MacOS/Antielement Design`).
 */
export function resolveAppBundlePath(execPath: string): string | null {
  if (!execPath) {
    return null;
  }
  const bundlePath = path.posix.resolve(execPath, '../../..');
  return bundlePath.endsWith('.app') ? bundlePath : null;
}

/**
 * Return a POSIX `/bin/sh` helper script that waits for the parent Electron PID to exit,
 * swaps in the verified extracted `.app` via `ditto` with rollback protection, strips
 * quarantine xattrs, cleans up update staging files, and relaunches the app.
 *
 * All paths are passed via positional parameters (`$1`..`$5`), never interpolated.
 */
export function buildMacReplaceScript(): string {
  return [
    '#!/bin/sh',
    'set -eu',
    'PARENT_PID="$1"',
    'CURRENT="$2"',
    'NEW_APP="$3"',
    'CACHE_DIR="$4"',
    'LOG_FILE="$5"',
    '',
    'exec >"$LOG_FILE" 2>&1',
    'echo "[updater] Starting app replacement for PID $PARENT_PID"',
    '',
    'WAIT_STEPS=0',
    'while kill -0 "$PARENT_PID" 2>/dev/null; do',
    '  WAIT_STEPS=$((WAIT_STEPS + 1))',
    '  if [ "$WAIT_STEPS" -ge 150 ]; then',
    '    echo "[updater] Timed out waiting for parent process $PARENT_PID to exit"',
    '    exit 1',
    '  fi',
    '  sleep 0.2',
    'done',
    '',
    'BACKUP="${CURRENT}.backup-$$"',
    'if ! mv "$CURRENT" "$BACKUP"; then',
    '  echo "[updater] Failed to move current app to backup: $BACKUP"',
    '  open -n "$CURRENT" || true',
    '  exit 1',
    'fi',
    '',
    'if ! ditto "$NEW_APP" "$CURRENT"; then',
    '  echo "[updater] Failed to copy new app bundle via ditto; rolling back"',
    '  rm -rf "$CURRENT" || true',
    '  mv "$BACKUP" "$CURRENT" || true',
    '  open -n "$CURRENT" || true',
    '  exit 1',
    'fi',
    '',
    'xattr -dr com.apple.quarantine "$CURRENT" 2>/dev/null || true',
    'rm -rf "$BACKUP" || true',
    'rm -rf "$CACHE_DIR" || true',
    'echo "[updater] Update applied cleanly; relaunching $CURRENT"',
    'open -n "$CURRENT"',
    '',
  ].join('\n');
}

/**
 * Return a small PowerShell bootstrap script executed synchronously while Electron is still
 * open in the foreground. It requests UAC elevation (`-Verb RunAs`) if not already elevated
 * and starts the detached elevated update runner (`apply-update.ps1`).
 *
 * Exits with code 0 when the elevated updater has started, 1223 when the user cancels UAC,
 * or 1 on unexpected failure.
 */
export function buildWindowsElevateScript(): string {
  return [
    'param(',
    '  [string]$PowerShellPath,',
    '  [string]$ApplyScriptPath,',
    '  [string]$JobFile',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    '$argString = \'-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "\' + $ApplyScriptPath + \'" "\' + $JobFile + \'"\'',
    '$isAdmin = $false',
    'try {',
    '  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()',
    '  $principal = New-Object Security.Principal.WindowsPrincipal($identity)',
    '  $isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    '} catch {',
    '  $isAdmin = $false',
    '}',
    '',
    'try {',
    '  if ($isAdmin) {',
    '    Start-Process -FilePath $PowerShellPath -ArgumentList $argString -WindowStyle Hidden',
    '  } else {',
    '    Start-Process -FilePath $PowerShellPath -ArgumentList $argString -Verb RunAs -WindowStyle Hidden',
    '  }',
    '  exit 0',
    '} catch {',
    '  $ex = $_.Exception',
    '  while ($null -ne $ex) {',
    '    if ($ex -is [System.ComponentModel.Win32Exception] -and $ex.NativeErrorCode -eq 1223) {',
    '      exit 1223',
    '    }',
    '    $ex = $ex.InnerException',
    '  }',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  exit 1',
    '}',
    '',
  ].join('\r\n');
}

/**
 * Return an elevated PowerShell helper script that reads job metadata from a UTF-8 JSON file,
 * waits for Electron and its child processes to exit, runs the verified NSIS installer silently
 * (`/S --updated --force-run`), cleans up staging files only on success, and ensures the updated
 * Windows executable relaunches in the non-elevated user session.
 *
 * Uses direct file logging instead of `Start-Transcript` so it never fails without a console host.
 */
export function buildWindowsUpdateScript(): string {
  return [
    'param(',
    '  [string]$JobFile',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    '$utf8NoBom = New-Object System.Text.UTF8Encoding($false)',
    '$logFile = $null',
    '$appExecPath = $null',
    '',
    'function Write-UpdateLog([string]$Message) {',
    '  if (-not $script:logFile) { return }',
    '  try {',
    '    $dir = [System.IO.Path]::GetDirectoryName($script:logFile)',
    '    if ($dir -and -not (Test-Path -LiteralPath $dir)) {',
    '      New-Item -ItemType Directory -Path $dir -Force | Out-Null',
    '    }',
    '    $line = "[$(Get-Date -Format \'yyyy-MM-dd HH:mm:ss\')] $Message`r`n"',
    '    [System.IO.File]::AppendAllText($script:logFile, $line, $script:utf8NoBom)',
    '  } catch {}',
    '}',
    '',
    'function Resolve-InstalledAppExe([string]$FallbackExecPath) {',
    '  $regRoots = @(',
    '    \'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\',',
    '    \'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\',',
    '    \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\'',
    '  )',
    '  foreach ($root in $regRoots) {',
    '    try {',
    '      $items = Get-ItemProperty -Path $root -ErrorAction SilentlyContinue | Where-Object {',
    '        $_.DisplayName -like \'Antielement Design*\'',
    '      }',
    '      foreach ($item in $items) {',
    '        if ($item.InstallLocation) {',
    '          $cand = Join-Path $item.InstallLocation \'Antielement Design.exe\'',
    '          if (Test-Path -LiteralPath $cand) { return $cand }',
    '        }',
    '        if ($item.UninstallString) {',
    '          $raw = [string]$item.UninstallString',
    '          if ($raw -match \'"([^"]+)"\') {',
    '            $uninstDir = [System.IO.Path]::GetDirectoryName($Matches[1])',
    '            if ($uninstDir) {',
    '              $cand = Join-Path $uninstDir \'Antielement Design.exe\'',
    '              if (Test-Path -LiteralPath $cand) { return $cand }',
    '            }',
    '          }',
    '        }',
    '      }',
    '    } catch {}',
    '  }',
    '  $candidates = @(',
    '    (Join-Path $env:ProgramFiles \'Antielement Design\\Antielement Design.exe\'),',
    '    $FallbackExecPath,',
    '    (Join-Path $env:LOCALAPPDATA \'Programs\\Antielement Design\\Antielement Design.exe\')',
    '  )',
    '  foreach ($cand in $candidates) {',
    '    if ($cand -and (Test-Path -LiteralPath $cand)) { return $cand }',
    '  }',
    '  return $null',
    '}',
    '',
    'function Launch-AppAsUser([string]$ExePath) {',
    '  if (-not $ExePath -or -not (Test-Path -LiteralPath $ExePath)) { return }',
    '  try {',
    '    Start-Process -FilePath \'explorer.exe\' -ArgumentList (\'"\' + $ExePath + \'"\')',
    '  } catch {',
    '    try { Start-Process -FilePath $ExePath } catch {}',
    '  }',
    '}',
    '',
    'function Test-GuiAppRunning {',
    '  try {',
    '    $procs = Get-CimInstance -ClassName Win32_Process -Filter "Name = \'Antielement Design.exe\'" -ErrorAction SilentlyContinue',
    '    foreach ($p in $procs) {',
    '      $cmd = [string]$p.CommandLine',
    '      if ($cmd -notmatch \'mcp-server[\\\\/]+dist[\\\\/]+index\\.(mjs|js)\' -and $cmd -notmatch \'--type=\') {',
    '        return $true',
    '      }',
    '    }',
    '  } catch {}',
    '  return $false',
    '}',
    '',
    'try {',
    '  $rawJob = [System.IO.File]::ReadAllText($JobFile, [System.Text.Encoding]::UTF8)',
    '  $job = $rawJob | ConvertFrom-Json',
    '  $parentPid = [int]$job.parentPid',
    '  $installerPath = [string]$job.installerPath',
    '  $appExecPath = [string]$job.appExecPath',
    '  $cacheDir = [string]$job.cacheDir',
    '  $logFile = [string]$job.logFile',
    '',
    '  Write-UpdateLog "Starting elevated Windows update (parentPid=$parentPid, targetVersion=$($job.targetVersion))"',
    '  Write-UpdateLog "Installer: $installerPath"',
    '',
    '  if ($parentPid -gt 0) {',
    '    Write-UpdateLog "Waiting for PID $parentPid to exit"',
    '    try {',
    '      Wait-Process -Id $parentPid -Timeout 30 -ErrorAction SilentlyContinue',
    '    } catch {}',
    '  }',
    '',
    '  $appDir = if ($appExecPath) { [System.IO.Path]::GetDirectoryName($appExecPath) } else { $null }',
    '  if ($appDir) {',
    '    for ($i = 0; $i -lt 20; $i++) {',
    '      $remaining = @()',
    '      try {',
    '        $remaining = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = \'Antielement Design.exe\'" -ErrorAction SilentlyContinue | Where-Object {',
    '          $_.ExecutablePath -and $_.ExecutablePath.StartsWith($appDir, [System.StringComparison]::OrdinalIgnoreCase) -and ([string]$_.CommandLine -notmatch \'mcp-server[\\\\/]+dist[\\\\/]+index\\.(mjs|js)\')',
    '        })',
    '      } catch {',
    '        break',
    '      }',
    '      if ($remaining.Count -eq 0) { break }',
    '      Start-Sleep -Milliseconds 250',
    '    }',
    '  }',
    '  Start-Sleep -Milliseconds 300',
    '',
    '  if (-not (Test-Path -LiteralPath $installerPath)) {',
    '    throw "Installer not found at $installerPath"',
    '  }',
    '',
    '  Write-UpdateLog "Running silent NSIS installer (/S --updated --force-run)"',
    '  $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '  $psi.FileName = $installerPath',
    '  $psi.Arguments = \'/S --updated --force-run\'',
    '  $psi.UseShellExecute = $false',
    '  $psi.CreateNoWindow = $true',
    '  $proc = [System.Diagnostics.Process]::Start($psi)',
    '  if ($null -eq $proc) {',
    '    throw \'Failed to start NSIS installer process.\'',
    '  }',
    '  $proc.WaitForExit()',
    '  $exitCode = $proc.ExitCode',
    '  Write-UpdateLog "Installer exited with code $exitCode"',
    '',
    '  if ($exitCode -ne 0) {',
    '    Write-UpdateLog "Installer failed; preserving cached installer and relaunching previous app"',
    '    Launch-AppAsUser $appExecPath',
    '    exit $exitCode',
    '  }',
    '',
    '  try {',
    '    if ($cacheDir -and (Test-Path -LiteralPath $cacheDir)) {',
    '      Remove-Item -LiteralPath $cacheDir -Recurse -Force -ErrorAction SilentlyContinue',
    '    }',
    '  } catch {}',
    '',
    '  Start-Sleep -Milliseconds 1500',
    '  if (-not (Test-GuiAppRunning)) {',
    '    $targetExe = Resolve-InstalledAppExe $appExecPath',
    '    Write-UpdateLog "Update applied cleanly; relaunching $targetExe"',
    '    Launch-AppAsUser $targetExe',
    '  } else {',
    '    Write-UpdateLog "Update applied cleanly; updated app is already running."',
    '  }',
    '  exit 0',
    '} catch {',
    '  Write-UpdateLog "Error applying update: $($_.Exception.Message)"',
    '  Launch-AppAsUser $appExecPath',
    '  exit 1',
    '}',
    '',
  ].join('\r\n');
}

export interface InstallCapabilityResult {
  capability: AppUpdateInstallCapability;
  reason: string | null;
  appBundlePath: string | null;
}

export interface DetectCapabilityOptions {
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  execPath?: string;
  accessFn?: (targetPath: string, mode: number) => Promise<void>;
}

export async function detectInstallCapability(
  options: DetectCapabilityOptions = {},
): Promise<InstallCapabilityResult> {
  const platform = options.platform ?? process.platform;
  const isPackaged = options.isPackaged ?? app.isPackaged;
  const execPath = options.execPath ?? process.execPath;
  const accessFn = options.accessFn ?? ((p, m) => fs.access(p, m));

  if (platform !== 'darwin' && platform !== 'win32') {
    return {
      capability: 'unsupported',
      reason: 'In-app updates are currently supported on macOS and Windows only.',
      appBundlePath: null,
    };
  }

  if (!isPackaged) {
    return {
      capability: 'manual-download',
      reason: 'Development build — download releases manually from GitHub.',
      appBundlePath: null,
    };
  }

  if (platform === 'win32') {
    if (!execPath || !execPath.toLowerCase().endsWith('.exe')) {
      return {
        capability: 'manual-download',
        reason: 'Unable to locate the Windows application executable for automatic updates.',
        appBundlePath: null,
      };
    }

    // NSIS per-machine installers include `RequestExecutionLevel admin` and prompt for UAC
    // when launched via Start-Process, so updating installations under Program Files works
    // even when the desktop app itself is running without elevation.
    return {
      capability: 'auto-replace',
      reason: null,
      appBundlePath: execPath,
    };
  }

  const appBundlePath = resolveAppBundlePath(execPath);
  if (
    !appBundlePath ||
    appBundlePath.startsWith('/Volumes/') ||
    appBundlePath.includes('/AppTranslocation/')
  ) {
    return {
      capability: 'manual-download',
      reason: 'Move Antielement Design.app into Applications to enable one-click updates.',
      appBundlePath: null,
    };
  }

  try {
    await accessFn(path.dirname(appBundlePath), fsConstants.W_OK);
    await accessFn(appBundlePath, fsConstants.W_OK);
  } catch {
    return {
      capability: 'manual-download',
      reason: 'Applications folder is not writable by the current user.',
      appBundlePath,
    };
  }

  return {
    capability: 'auto-replace',
    reason: null,
    appBundlePath,
  };
}

export interface AppUpdaterOptions {
  onStateChange: (state: AppUpdateState) => void;
  requestQuit: () => void;
  currentVersion?: string;
  feedUrl?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  isPackaged?: boolean;
  execPath?: string;
  userDataDir?: string;
  fetchFn?: typeof fetch;
  openExternalFn?: (url: string) => Promise<void>;
  execFileFn?: (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  spawnFn?: typeof spawnCb;
  accessFn?: (targetPath: string, mode: number) => Promise<void>;
}

export interface AppUpdaterController {
  getState: () => AppUpdateState;
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<AppUpdateActionResult>;
  downloadUpdate: () => Promise<AppUpdateActionResult>;
  cancelDownload: () => Promise<AppUpdateActionResult>;
  installUpdate: () => Promise<AppUpdateActionResult>;
  openReleasePage: () => Promise<{ ok: boolean; error?: string }>;
}

function createInitialState(
  currentVersion: string,
  capability: AppUpdateInstallCapability,
  capabilityReason: string | null,
): AppUpdateState {
  return {
    status: 'idle',
    currentVersion,
    checkedAt: null,
    capability,
    capabilityReason,
    release: null,
    downloadedBytes: 0,
    totalBytes: null,
    progressPercent: null,
    downloadedFilePath: null,
    error: null,
    canRetry: false,
  };
}

export function createAppUpdater(options: AppUpdaterOptions): AppUpdaterController {
  const currentVersion = options.currentVersion ?? APP_VERSION;
  const feedUrl = options.feedUrl ?? getDefaultFeedUrl();
  const feedOrigin = (() => {
    try {
      return new URL(feedUrl).origin;
    } catch {
      return null;
    }
  })();
  const allowedOverrideOrigin = process.env.ANTIELEMENT_UPDATE_FEED_URL?.trim() || options.feedUrl
    ? feedOrigin
    : null;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const fetchFn = options.fetchFn ?? fetch;
  const openExternalFn = options.openExternalFn ?? ((url: string) => shell.openExternal(url));
  const execFileFn =
    options.execFileFn ??
    ((file: string, args: string[]) => execFileAsync(file, args, { windowsHide: true }));
  const spawnFn = options.spawnFn ?? spawnCb;

  const getUserDataDir = () => options.userDataDir ?? app.getPath('userData');
  const getUpdatesRoot = () => path.join(getUserDataDir(), 'updates');

  const verifyCachedPackage = async (
    version: string,
    pkgName: string,
    expectedSha256: string,
  ): Promise<{ filePath: string; size: number } | null> => {
    const versionDir = path.join(getUpdatesRoot(), version);
    const finalPath = path.join(versionDir, sanitizeAssetFilename(pkgName));
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(finalPath);
      if (!stat.isFile() || stat.size <= 0) {
        return null;
      }
    } catch {
      return null;
    }

    try {
      const actualDigest = await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = createReadStream(finalPath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
      });
      if (actualDigest === expectedSha256.toLowerCase()) {
        return { filePath: finalPath, size: stat.size };
      }
      // Remove stale/corrupted cached package so the next download fetches a clean copy.
      await fs.rm(finalPath, { force: true }).catch(() => {});
      return null;
    } catch {
      return null;
    }
  };

  let state: AppUpdateState = createInitialState(
    currentVersion,
    platform === 'darwin' || platform === 'win32' ? 'manual-download' : 'unsupported',
    null,
  );
  let activeAbortController: AbortController | null = null;
  let cancelRequested = false;
  let cachedFeedEtag: string | null = null;
  let cachedFeedPayload: GitHubReleasePayload | null = null;

  const fetchGitHubWebReleaseFallback = async (
    repoSlug: string,
  ): Promise<GitHubReleasePayload | null> => {
    const webLatestUrl = `https://github.com/${repoSlug}/releases/latest`;
    if (!isSafeUpdateUrl(webLatestUrl, allowedOverrideOrigin)) {
      return null;
    }

    const webRes = await fetchFn(webLatestUrl, {
      headers: {
        Accept: 'application/json',
        'User-Agent': `Antielement-Design/${currentVersion}`,
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!webRes.ok) {
      return null;
    }

    let tagName = '';
    try {
      const json = (await webRes.json()) as { tag_name?: unknown };
      if (typeof json.tag_name === 'string') {
        tagName = json.tag_name.trim();
      }
    } catch {
      // Fallback to redirected URL below if body isn't JSON.
    }

    if (!tagName && typeof webRes.url === 'string') {
      const tagMatch = webRes.url.match(/\/releases\/tag\/([^/?#]+)/);
      if (tagMatch?.[1]) {
        try {
          tagName = decodeURIComponent(tagMatch[1]).trim();
        } catch {
          tagName = tagMatch[1].trim();
        }
      }
    }

    const parsed = parseSemver(tagName);
    if (!parsed) {
      return null;
    }

    const releaseUrl = `https://github.com/${repoSlug}/releases/tag/${encodeURIComponent(tagName)}`;
    const version = `${parsed.major}.${parsed.minor}.${parsed.patch}${
      parsed.prerelease.length > 0 ? `-${parsed.prerelease.join('.')}` : ''
    }`;
    if (!isNewerVersion(version, currentVersion)) {
      return {
        tag_name: tagName,
        html_url: releaseUrl,
        assets: [],
      };
    }

    let assets: GitHubReleaseAsset[] = [];
    const expandedAssetsUrl = `https://github.com/${repoSlug}/releases/expanded_assets/${encodeURIComponent(tagName)}`;
    if (isSafeUpdateUrl(expandedAssetsUrl, allowedOverrideOrigin)) {
      try {
        const assetsRes = await fetchFn(expandedAssetsUrl, {
          headers: {
            Accept: 'text/html',
            'User-Agent': `Antielement-Design/${currentVersion}`,
          },
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        });
        if (assetsRes.ok) {
          const html = await assetsRes.text();
          assets = parseExpandedAssetsHtml(html, repoSlug);
        }
      } catch {
        // Best-effort asset discovery; user still gets releaseUrl for manual download.
      }
    }

    return {
      tag_name: tagName,
      html_url: releaseUrl,
      assets,
    };
  };

  const emitState = (next: AppUpdateState): AppUpdateState => {
    state = next;
    options.onStateChange({ ...state });
    return state;
  };

  const refreshCapability = async (): Promise<InstallCapabilityResult> => {
    return detectInstallCapability({
      platform,
      isPackaged: options.isPackaged,
      execPath: options.execPath,
      accessFn: options.accessFn,
    });
  };

  const cleanupOldUpdateDirs = async (keepVersion?: string) => {
    const root = getUpdatesRoot();
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        if (keepVersion && entry.name === keepVersion) {
          continue;
        }
        await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => {});
      }
    } catch {
      // Root directory does not exist yet.
    }
  };

  const checkForUpdates = async (opts?: { silent?: boolean }): Promise<AppUpdateActionResult> => {
    const silent = opts?.silent ?? false;

    if (
      state.status === 'checking' ||
      state.status === 'downloading' ||
      state.status === 'verifying' ||
      state.status === 'installing'
    ) {
      return { ok: true, state };
    }

    const cap = await refreshCapability();
    if (cap.capability === 'unsupported') {
      const next = emitState({
        ...createInitialState(currentVersion, 'unsupported', cap.reason),
        checkedAt: new Date().toISOString(),
      });
      return { ok: true, state: next };
    }

    emitState({
      ...state,
      status: 'checking',
      capability: cap.capability,
      capabilityReason: cap.reason,
      error: null,
      canRetry: false,
    });

    try {
      if (!isSafeUpdateUrl(feedUrl, allowedOverrideOrigin)) {
        throw new Error('Invalid update feed URL.');
      }

      const requestHeaders: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Antielement-Design/${currentVersion}`,
      };
      if (cachedFeedEtag) {
        requestHeaders['If-None-Match'] = cachedFeedEtag;
      }

      const res = await fetchFn(feedUrl, {
        headers: requestHeaders,
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });

      let payload: GitHubReleasePayload | null = null;
      if (res.status === 304 && cachedFeedPayload) {
        payload = cachedFeedPayload;
      } else if (res.ok) {
        payload = (await res.json()) as GitHubReleasePayload;
        cachedFeedPayload = payload;
        const etag = res.headers.get('etag')?.trim();
        if (etag) {
          cachedFeedEtag = etag;
        }
      } else {
        const errorBody = await res.text().catch(() => '');
        const rateLimited = isGitHubRateLimitResponse(res, errorBody);
        if (res.status === 403 || res.status === 429) {
          const repoSlug = extractGitHubApiRepoSlug(feedUrl);
          if (repoSlug) {
            payload = await fetchGitHubWebReleaseFallback(repoSlug).catch(() => null);
          }
        }
        if (!payload) {
          if (rateLimited) {
            throw new Error(
              'GitHub API rate limit exceeded. Please try again later or open GitHub Releases.',
            );
          }
          throw new Error(`Update check returned HTTP ${res.status}.`);
        }
      }

      const selected = selectReleaseAssets(payload, platform, arch);
      const checkedAt = new Date().toISOString();

      if (!selected || !isNewerVersion(selected.version, currentVersion)) {
        const next = emitState({
          ...createInitialState(currentVersion, cap.capability, cap.reason),
          status: 'up-to-date',
          checkedAt,
        });
        return { ok: true, state: next };
      }

      let packageSha256 = selected.packageSha256;
      if (!packageSha256 && selected.packageName && selected.checksumUrls.length > 0) {
        for (const checksumUrl of selected.checksumUrls) {
          if (!isSafeUpdateUrl(checksumUrl, allowedOverrideOrigin)) {
            throw new Error('Blocked unsafe checksum asset URL.');
          }
          const sumRes = await fetchFn(checksumUrl, {
            headers: { 'User-Agent': `Antielement-Design/${currentVersion}` },
            signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
          });
          if (sumRes.ok) {
            const sumText = await sumRes.text();
            const map = parseSha256Checksums(sumText);
            const matched = map[selected.packageName] ?? null;
            if (matched) {
              packageSha256 = matched;
              break;
            }
          }
        }
      }

      const releaseInfo: AppUpdateReleaseInfo = {
        version: selected.version,
        tagName: selected.tagName,
        publishedAt: selected.publishedAt,
        releaseUrl: selected.releaseUrl,
        notes: selected.notes,
        packageUrl: selected.packageUrl,
        packageName: selected.packageName,
        packageSize: selected.packageSize,
        packageSha256,
        zipUrl: selected.zipUrl,
        zipName: selected.zipName,
        zipSize: selected.zipSize,
        zipSha256: platform === 'darwin' ? packageSha256 : null,
        dmgUrl: selected.dmgUrl,
        dmgName: selected.dmgName,
      };

      let effectiveCapability = cap.capability;
      let effectiveReason = cap.reason;
      if (effectiveCapability === 'auto-replace' && (!releaseInfo.packageUrl || !releaseInfo.packageSha256)) {
        effectiveCapability = 'manual-download';
        effectiveReason =
          platform === 'win32'
            ? 'This release does not include a verified Windows installer. Download it from GitHub.'
            : 'This release does not include a verified macOS update package. Download it from GitHub.';
      }

      const cachedPackage =
        effectiveCapability === 'auto-replace' &&
        releaseInfo.packageName &&
        releaseInfo.packageSha256
          ? await verifyCachedPackage(
              releaseInfo.version,
              releaseInfo.packageName,
              releaseInfo.packageSha256,
            )
          : null;

      if (cachedPackage) {
        const next = emitState({
          status: 'ready-to-install',
          currentVersion,
          checkedAt,
          capability: effectiveCapability,
          capabilityReason: effectiveReason,
          release: releaseInfo,
          downloadedBytes: cachedPackage.size,
          totalBytes: releaseInfo.packageSize ?? cachedPackage.size,
          progressPercent: 100,
          downloadedFilePath: cachedPackage.filePath,
          error: null,
          canRetry: false,
        });
        return { ok: true, state: next };
      }

      const next = emitState({
        status: 'available',
        currentVersion,
        checkedAt,
        capability: effectiveCapability,
        capabilityReason: effectiveReason,
        release: releaseInfo,
        downloadedBytes: 0,
        totalBytes: releaseInfo.packageSize ?? releaseInfo.zipSize,
        progressPercent: null,
        downloadedFilePath: null,
        error: null,
        canRetry: false,
      });
      return { ok: true, state: next };
    } catch (err) {
      if (silent) {
        const next = emitState({
          ...createInitialState(currentVersion, cap.capability, cap.reason),
          status: 'idle',
        });
        return { ok: false, state: next };
      }
      const message =
        err instanceof Error ? err.message : 'Unable to check for updates right now.';
      const next = emitState({
        ...state,
        status: 'error',
        capability: cap.capability,
        capabilityReason: cap.reason,
        error: message,
        canRetry: true,
      });
      return { ok: false, state: next, error: message };
    }
  };

  const downloadUpdate = async (): Promise<AppUpdateActionResult> => {
    const release = state.release;
    const pkgUrl = release?.packageUrl ?? release?.zipUrl ?? null;
    const pkgName = release?.packageName ?? release?.zipName ?? null;
    const pkgSize = release?.packageSize ?? release?.zipSize ?? null;
    const pkgSha256 = release?.packageSha256 ?? release?.zipSha256 ?? null;

    if (
      (state.status !== 'available' && state.status !== 'error') ||
      !release ||
      state.capability !== 'auto-replace' ||
      !pkgUrl ||
      !pkgSha256 ||
      !pkgName
    ) {
      const msg = 'No verified downloadable update is available.';
      return { ok: false, state, error: msg };
    }

    if (!isSafeUpdateUrl(pkgUrl, allowedOverrideOrigin)) {
      const msg = 'Blocked update download from an untrusted host.';
      const next = emitState({ ...state, status: 'error', error: msg, canRetry: false });
      return { ok: false, state: next, error: msg };
    }

    const versionDir = path.join(getUpdatesRoot(), release.version);
    const safeName = sanitizeAssetFilename(pkgName);
    const partPath = path.join(versionDir, `${safeName}.part`);
    const finalPath = path.join(versionDir, safeName);

    const cachedPackage = await verifyCachedPackage(release.version, pkgName, pkgSha256);
    if (cachedPackage) {
      const next = emitState({
        ...state,
        status: 'ready-to-install',
        downloadedBytes: cachedPackage.size,
        totalBytes: pkgSize ?? cachedPackage.size,
        progressPercent: 100,
        downloadedFilePath: cachedPackage.filePath,
        error: null,
        canRetry: false,
      });
      return { ok: true, state: next };
    }

    await cleanupOldUpdateDirs(release.version);
    await fs.mkdir(versionDir, { recursive: true });
    await fs.rm(partPath, { force: true }).catch(() => {});

    const controller = new AbortController();
    activeAbortController = controller;
    cancelRequested = false;

    emitState({
      ...state,
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: pkgSize,
      progressPercent: 0,
      downloadedFilePath: null,
      error: null,
      canRetry: false,
    });

    let writeStream: ReturnType<typeof createWriteStream> | null = null;

    try {
      const res = await fetchFn(pkgUrl, {
        headers: { 'User-Agent': `Antielement-Design/${currentVersion}` },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Download failed with HTTP ${res.status}.`);
      }
      if (!res.body) {
        throw new Error('Download response stream is empty.');
      }

      const contentLenHeader = res.headers.get('content-length');
      const parsedLen = contentLenHeader ? Number(contentLenHeader) : NaN;
      const totalBytes =
        Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : pkgSize;

      const hash = crypto.createHash('sha256');
      writeStream = createWriteStream(partPath);
      const reader = res.body.getReader();

      let downloadedBytes = 0;
      let lastEmitAt = 0;

      const writeChunk = (chunk: Uint8Array) =>
        new Promise<void>((resolve, reject) => {
          if (!writeStream) {
            reject(new Error('Write stream closed'));
            return;
          }
          const ok = writeStream.write(chunk, (err) => {
            if (err) reject(err);
          });
          if (ok) {
            resolve();
          } else {
            writeStream.once('drain', resolve);
          }
        });

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value && value.byteLength > 0) {
          hash.update(value);
          await writeChunk(value);
          downloadedBytes += value.byteLength;

          const now = Date.now();
          if (now - lastEmitAt >= DOWNLOAD_PROGRESS_THROTTLE_MS) {
            lastEmitAt = now;
            const progressPercent =
              totalBytes && totalBytes > 0
                ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
                : null;
            emitState({
              ...state,
              status: 'downloading',
              downloadedBytes,
              totalBytes,
              progressPercent,
            });
          }
        }
      }

      await new Promise<void>((resolve, reject) => {
        if (!writeStream) {
          resolve();
          return;
        }
        writeStream.on('error', reject);
        writeStream.end(() => resolve());
      });
      writeStream = null;

      emitState({
        ...state,
        status: 'verifying',
        downloadedBytes,
        totalBytes,
        progressPercent: 100,
      });

      const actualDigest = hash.digest('hex').toLowerCase();
      if (actualDigest !== pkgSha256.toLowerCase()) {
        throw new Error('Downloaded update failed SHA-256 verification.');
      }

      await fs.rm(finalPath, { force: true }).catch(() => {});
      await fs.rename(partPath, finalPath);

      const next = emitState({
        ...state,
        status: 'ready-to-install',
        downloadedBytes,
        totalBytes,
        progressPercent: 100,
        downloadedFilePath: finalPath,
        error: null,
        canRetry: false,
      });
      return { ok: true, state: next };
    } catch (err) {
      if (writeStream) {
        await new Promise<void>((resolve) => {
          writeStream?.close(() => resolve());
        });
        writeStream = null;
      }
      await fs.rm(partPath, { force: true }).catch(() => {});

      if (cancelRequested || (err instanceof Error && err.name === 'AbortError')) {
        const next = emitState({
          ...state,
          status: 'available',
          downloadedBytes: 0,
          totalBytes: pkgSize,
          progressPercent: null,
          downloadedFilePath: null,
          error: null,
          canRetry: false,
        });
        return { ok: true, state: next };
      }

      const message = err instanceof Error ? err.message : 'Failed to download update.';
      const next = emitState({
        ...state,
        status: 'error',
        downloadedBytes: 0,
        progressPercent: null,
        downloadedFilePath: null,
        error: message,
        canRetry: true,
      });
      return { ok: false, state: next, error: message };
    } finally {
      activeAbortController = null;
      cancelRequested = false;
    }
  };

  const cancelDownload = async (): Promise<AppUpdateActionResult> => {
    if (state.status !== 'downloading' || !activeAbortController) {
      return { ok: true, state };
    }
    cancelRequested = true;
    activeAbortController.abort();
    return { ok: true, state };
  };

  const installUpdate = async (): Promise<AppUpdateActionResult> => {
    const release = state.release;
    const zipPath = state.downloadedFilePath;
    if (
      (state.status !== 'ready-to-install' && state.status !== 'error') ||
      state.capability !== 'auto-replace' ||
      !release ||
      !zipPath
    ) {
      const msg = 'No downloaded update is ready to install.';
      return { ok: false, state, error: msg };
    }

    const cap = await refreshCapability();
    if (cap.capability !== 'auto-replace' || !cap.appBundlePath) {
      const msg = cap.reason ?? 'Automatic update replacement is unavailable here.';
      const next = emitState({
        ...state,
        status: 'available',
        capability: cap.capability,
        capabilityReason: cap.reason,
        error: msg,
        canRetry: false,
      });
      return { ok: false, state: next, error: msg };
    }

    emitState({
      ...state,
      status: 'installing',
      error: null,
      canRetry: false,
    });

    const versionDir = path.dirname(zipPath);
    const extractDir = path.join(versionDir, 'extracted');

    try {
      await fs.access(zipPath);

      if (platform === 'win32') {
        if (!zipPath.toLowerCase().endsWith('.exe')) {
          throw new Error('Downloaded Windows update package is not an .exe installer.');
        }
        const applyScriptPath = path.join(versionDir, 'apply-update.ps1');
        const launchScriptPath = path.join(versionDir, 'launch-update.ps1');
        const jobPath = path.join(versionDir, 'update-job.json');
        const logPath = path.join(getUserDataDir(), 'update-install.log');

        // Prefix PowerShell scripts with UTF-8 BOM so Windows PowerShell 5.1 parses UTF-8 reliably.
        await fs.writeFile(applyScriptPath, `\uFEFF${buildWindowsUpdateScript()}`, 'utf8');
        await fs.writeFile(launchScriptPath, `\uFEFF${buildWindowsElevateScript()}`, 'utf8');
        await fs.writeFile(
          jobPath,
          `${JSON.stringify(
            {
              parentPid: process.pid,
              installerPath: zipPath,
              appExecPath: cap.appBundlePath,
              cacheDir: versionDir,
              logFile: logPath,
              targetVersion: release.version,
            },
            null,
            2,
          )}\n`,
          'utf8',
        );

        const resolvedPs = resolveWindowsPowerShellPath();
        let psExe = resolvedPs;
        if (psExe !== 'powershell.exe' && process.platform === 'win32') {
          try {
            await fs.access(psExe);
          } catch {
            psExe = 'powershell.exe';
          }
        }

        try {
          // Run elevation bootstrap synchronously while Electron is still open in the foreground
          // so Windows displays the UAC prompt immediately and cancels cleanly without quitting.
          await execFileFn(psExe, [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            launchScriptPath,
            psExe,
            applyScriptPath,
            jobPath,
          ]);
        } catch (elevateErr) {
          const exitCode =
            elevateErr && typeof elevateErr === 'object' && 'code' in elevateErr
              ? (elevateErr as { code?: unknown }).code
              : undefined;
          if (exitCode === 1223 || exitCode === '1223') {
            const next = emitState({
              ...state,
              status: 'ready-to-install',
              error: null,
              canRetry: false,
            });
            return { ok: false, state: next, error: 'Update installation was canceled.' };
          }
          throw elevateErr;
        }

        options.requestQuit();
        return { ok: true, state };
      }

      await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(extractDir, { recursive: true });

      await execFileFn('ditto', ['-xk', zipPath, extractDir]);

      const entries = await fs.readdir(extractDir, { withFileTypes: true });
      const appEntry = entries.find((e) => e.isDirectory() && e.name.endsWith('.app'));
      if (!appEntry) {
        throw new Error('Extracted update archive did not contain a macOS .app bundle.');
      }

      const extractedAppPath = path.join(extractDir, appEntry.name);
      const infoPlistPath = path.join(extractedAppPath, 'Contents', 'Info.plist');
      const { stdout: plistJsonRaw } = await execFileFn('plutil', [
        '-convert',
        'json',
        '-o',
        '-',
        infoPlistPath,
      ]);
      const plist = JSON.parse(plistJsonRaw) as {
        CFBundleIdentifier?: string;
        CFBundleExecutable?: string;
      };
      if (plist.CFBundleIdentifier !== BUNDLE_ID) {
        throw new Error(
          `Unexpected bundle identifier "${plist.CFBundleIdentifier ?? 'unknown'}".`,
        );
      }
      const executableName = plist.CFBundleExecutable?.trim();
      if (!executableName) {
        throw new Error('Extracted app Info.plist is missing CFBundleExecutable.');
      }
      await fs.access(path.join(extractedAppPath, 'Contents', 'MacOS', executableName));

      const scriptPath = path.join(versionDir, 'apply-update.sh');
      const logPath = path.join(getUserDataDir(), 'update-install.log');
      await fs.writeFile(scriptPath, buildMacReplaceScript(), { mode: 0o700 });

      const child = spawnFn(
        '/bin/sh',
        [
          scriptPath,
          String(process.pid),
          cap.appBundlePath,
          extractedAppPath,
          versionDir,
          logPath,
        ],
        {
          detached: true,
          stdio: 'ignore',
        },
      );
      child.unref();

      options.requestQuit();
      return { ok: true, state };
    } catch (err) {
      await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
      const message =
        err instanceof Error ? err.message : 'Failed to prepare update installation.';
      const next = emitState({
        ...state,
        status: 'error',
        error: message,
        canRetry: true,
      });
      return { ok: false, state: next, error: message };
    }
  };

  const openReleasePage = async (): Promise<{ ok: boolean; error?: string }> => {
    const targetUrl = state.release?.releaseUrl ?? DEFAULT_RELEASES_URL;
    if (!targetUrl.startsWith('https://github.com/')) {
      return { ok: false, error: 'Blocked external URL outside github.com.' };
    }
    try {
      await openExternalFn(targetUrl);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to open release page.',
      };
    }
  };

  return {
    getState: () => state,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    installUpdate,
    openReleasePage,
  };
}
