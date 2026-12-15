# Antielement Design Capture — Minimal MV3 Browser Companion

Open-source, zero-dependency Chrome / Edge / Arc / Brave extension (~150 lines) that captures your **already-logged-in active tab** (including HTTPS & strict-CSP sites, drawers, modals, and React dev Fiber hints) directly into your local Antielement Design canvas over `127.0.0.1`.

## Install (30 seconds)

1. Open `chrome://extensions` (or `edge://extensions` / `arc://extensions`).
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select this `packages/browser-extension` directory.

## Security & Permissions Audit

| Permission | Why it is requested | What it does **NOT** do |
| --- | --- | --- |
| `activeTab` | Grants temporary one-time access **only** to the tab you explicitly click the extension icon on | No background access to other tabs, browsing history, or `<all_urls>` |
| `scripting` | Injects local `capture-page.js` into the active tab on click (bypasses target-page CSP and reads dev React Fiber hints) | Never runs remotely fetched code (`eval`-free MV3) |
| `http://127.0.0.1/*` | Uploads the captured DOM/CSS snapshot to your local Antielement Design Daemon (bypasses HTTPS → HTTP Mixed Content) | Never sends data to any remote server; never reads system cookies or OS Keychain |
