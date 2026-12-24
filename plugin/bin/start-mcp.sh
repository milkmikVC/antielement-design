#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"

pick_highest_node() {
  local pattern_dir="$1"
  local rel_bin="$2"
  [ -d "$pattern_dir" ] || return 1

  local best_bin=""
  local best_key="-1"
  for cand in "$pattern_dir"/*/"$rel_bin"; do
    [ -x "$cand" ] || continue
    local ver_dir ver major minor patch key
    ver_dir="$(dirname "$(dirname "$cand")")"
    if [ "$rel_bin" = "node" ]; then
      ver_dir="$(dirname "$cand")"
      ver_dir="$(dirname "$ver_dir")"
    fi
    ver="$(basename "$ver_dir")"
    ver="${ver#v}"
    IFS='.' read -r major minor patch <<< "$ver"
    key=$(printf '%05d%05d%05d' "${major:-0}" "${minor:-0}" "${patch:-0}" 2>/dev/null || echo "0")
    if [[ "$key" > "$best_key" ]]; then
      best_key="$key"
      best_bin="$cand"
    fi
  done

  if [ -n "$best_bin" ]; then
    echo "$best_bin"
    return 0
  fi
  return 1
}

resolve_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi

  local nvm_root="${NVM_DIR:-${HOME}/.nvm}"
  if [ -d "${nvm_root}/versions/node" ]; then
    local latest_nvm=""
    local best_key="-1"
    for cand in "${nvm_root}"/versions/node/*/bin/node; do
      [ -x "$cand" ] || continue
      local ver
      ver="$(basename "$(dirname "$(dirname "$cand")")")"
      ver="${ver#v}"
      local major minor patch key
      IFS='.' read -r major minor patch <<< "$ver"
      key=$(printf '%05d%05d%05d' "${major:-0}" "${minor:-0}" "${patch:-0}" 2>/dev/null || echo "0")
      if [[ "$key" > "$best_key" ]]; then
        best_key="$key"
        latest_nvm="$cand"
      fi
    done
    if [ -n "$latest_nvm" ]; then
      echo "$latest_nvm"
      return 0
    fi
  fi

  local fnm_cand=""
  for fnm_dir in \
    "${FNM_DIR:-}" \
    "${HOME}/Library/Application Support/fnm" \
    "${HOME}/.local/share/fnm" \
    "${HOME}/.fnm"
  do
    [ -n "$fnm_dir" ] || continue
    if [ -x "${fnm_dir}/aliases/default/bin/node" ]; then
      echo "${fnm_dir}/aliases/default/bin/node"
      return 0
    fi
    fnm_cand="$(pick_highest_node "${fnm_dir}/node-versions" "installation/bin/node" || true)"
    if [ -n "$fnm_cand" ]; then
      echo "$fnm_cand"
      return 0
    fi
  done

  for cand in \
    "/opt/homebrew/bin/node" \
    "/usr/local/bin/node" \
    "${HOME}/.local/share/mise/shims/node" \
    "${HOME}/.asdf/shims/node" \
    "${HOME}/.nodenv/shims/node" \
    "${HOME}/.volta/bin/node"
  do
    if [ -x "$cand" ]; then
      echo "$cand"
      return 0
    fi
  done

  local mise_cand=""
  mise_cand="$(pick_highest_node "${HOME}/.local/share/mise/installs/node" "bin/node" || true)"
  if [ -n "$mise_cand" ]; then
    echo "$mise_cand"
    return 0
  fi

  local asdf_cand=""
  asdf_cand="$(pick_highest_node "${HOME}/.asdf/installs/nodejs" "bin/node" || true)"
  if [ -n "$asdf_cand" ]; then
    echo "$asdf_cand"
    return 0
  fi

  return 1
}

ENTRY_FILE="${PLUGIN_ROOT}/mcp-server/dist/index.mjs"
if [ ! -f "$ENTRY_FILE" ] && [ -f "${PLUGIN_ROOT}/mcp-server/dist/index.js" ]; then
  ENTRY_FILE="${PLUGIN_ROOT}/mcp-server/dist/index.js"
fi

if [ ! -f "$ENTRY_FILE" ]; then
  echo "antielement-design: bundled MCP server entrypoint not found under ${PLUGIN_ROOT}/mcp-server/dist/" >&2
  exit 1
fi

NODE_BIN="$(resolve_node || true)"
if [ -n "$NODE_BIN" ]; then
  export PATH="$(dirname "$NODE_BIN"):${PATH:-/usr/bin:/bin}"
  exec "$NODE_BIN" "$ENTRY_FILE" "$@"
fi

if [ -f "${PLUGIN_ROOT}/bin/desktop-exec-path.txt" ]; then
  SAVED_APP_BIN="$(head -n 1 "${PLUGIN_ROOT}/bin/desktop-exec-path.txt" | tr -d '\r\n')"
  if [ -n "$SAVED_APP_BIN" ] && [ -x "$SAVED_APP_BIN" ]; then
    export ELECTRON_RUN_AS_NODE=1
    exec "$SAVED_APP_BIN" "$ENTRY_FILE" "$@"
  fi
fi

for app_bin in \
  "/Applications/vibit.app/Contents/MacOS/vibit" \
  "${HOME}/Applications/vibit.app/Contents/MacOS/vibit" \
  "/Applications/Antielement Design.app/Contents/MacOS/vibit" \
  "${HOME}/Applications/Antielement Design.app/Contents/MacOS/vibit" \
  "/Applications/Antielement Design.app/Contents/MacOS/Antielement Design" \
  "${HOME}/Applications/Antielement Design.app/Contents/MacOS/Antielement Design"
do
  if [ -x "$app_bin" ]; then
    export ELECTRON_RUN_AS_NODE=1
    exec "$app_bin" "$ENTRY_FILE" "$@"
  fi
done

echo "antielement-design: Node.js not found in PATH or standard macOS locations, and vibit.app was not found under /Applications" >&2
exit 1
