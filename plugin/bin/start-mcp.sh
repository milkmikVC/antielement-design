#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"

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

  for cand in \
    "/opt/homebrew/bin/node" \
    "/usr/local/bin/node" \
    "${HOME}/.volta/bin/node" \
    "${HOME}/.fnm/aliases/default/bin/node"
  do
    if [ -x "$cand" ]; then
      echo "$cand"
      return 0
    fi
  done

  return 1
}

NODE_BIN="$(resolve_node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "antielement-design: node executable not found in PATH or standard locations" >&2
  exit 1
fi

export PATH="$(dirname "$NODE_BIN"):${PATH:-/usr/bin:/bin}"
exec "$NODE_BIN" "${PLUGIN_ROOT}/mcp-server/dist/index.js" "$@"
