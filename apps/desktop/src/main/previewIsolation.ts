// Chromium's default grouping can reuse the stuck renderer for the replacement
// srcdoc. Keep each sandboxed preview independent, including during a reload.
export function configurePreviewIsolation(commandLine: Electron.CommandLine): void {
  commandLine.appendSwitch('enable-features', 'IsolateSandboxedIframes:grouping/per-document');
}
