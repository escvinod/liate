#!/usr/bin/env bash
# Liate macOS / Linux 1-Click Installer (https://liate.dev · Bun · Node.js · Deno)
# Maintained by escvinod (https://github.com/escvinod/liate) · Runtime for Object-Oriented Agents.

set -e

echo "============================================================"
echo "  Liate (liate.dev) — Runtime for Object-Oriented Agents."
echo "  Build Once, Run Anywhere — C++23 + Rust · A Class is an Agent"
echo "============================================================"

BUN_DIR="${BUN_INSTALL:-$HOME/.bun}"
DENO_DIR="${DENO_INSTALL:-$HOME/.deno}"
NPM_USER_PREFIX="$HOME/.npm-global"
BIN_HINT=""

append_path_if_missing() {
    local target_dir="$1"
    local export_line="export PATH=\"$target_dir:\$PATH\""
    case ":$PATH:" in
        *":$target_dir:"*) return 0 ;;
    esac

    for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
        if [ -f "$rc" ]; then
            if ! grep -Fq "$target_dir" "$rc" 2>/dev/null; then
                printf '\n# Liate CLI\n%s\n' "$export_line" >> "$rc"
            fi
            BIN_HINT="source \"$rc\"   (or open a new terminal)"
            return 0
        fi
    done

    printf '\n# Liate CLI\n%s\n' "$export_line" >> "$HOME/.profile"
    BIN_HINT="source \"$HOME/.profile\"   (or open a new terminal)"
}

ensure_bun_sh_shim_if_no_node() {
    # Handle Bun-only macOS/Linux setups without a `node` binary
    if [ ! -f "$BUN_DIR/bin/liate.exe" ] && ! command -v node >/dev/null 2>&1 && command -v bun >/dev/null 2>&1; then
        local bin_link="$BUN_DIR/bin/liate"
        local dist_entry="$BUN_DIR/install/global/node_modules/openliate/dist/bin.js"
        if [ -f "$dist_entry" ]; then
            rm -f "$bin_link"
            cat > "$bin_link" <<EOF
#!/usr/bin/env sh
exec bun "$dist_entry" "\$@"
EOF
            chmod +x "$bin_link"
            echo "[+] Configured Bun-native CLI shim (no Node.js required)."
        fi
    fi
}

if command -v bun >/dev/null 2>&1; then
    echo "[+] Found Bun runtime. Installing openliate globally..."
    export BUN_INSTALL="$BUN_DIR"
    export PATH="$BUN_DIR/bin:$PATH"
    bun add -g openliate
    ensure_bun_sh_shim_if_no_node
    append_path_if_missing "$BUN_DIR/bin"
elif command -v npm >/dev/null 2>&1; then
    echo "[+] Found Node.js runtime. Installing openliate globally..."
    npm_log="$(mktemp 2>/dev/null || echo /tmp/liate-npm.log)"
    if ! npm install -g openliate 2>"$npm_log"; then
        if grep -qiE "EACCES|permission denied|EROFS" "$npm_log"; then
            rm -f "$npm_log"
            echo "[!] Global npm prefix requires elevated permissions. Installing into ~/.npm-global..."
            mkdir -p "$NPM_USER_PREFIX/bin"
            npm install -g --prefix "$NPM_USER_PREFIX" openliate
            export PATH="$NPM_USER_PREFIX/bin:$PATH"
            append_path_if_missing "$NPM_USER_PREFIX/bin"
        else
            cat "$npm_log" >&2
            rm -f "$npm_log"
            exit 1
        fi
    else
        rm -f "$npm_log"
    fi
elif command -v deno >/dev/null 2>&1; then
    echo "[+] Found Deno runtime. Installing openliate globally..."
    deno install -g -A -f --root "$DENO_DIR" -n liate npm:openliate
    export PATH="$DENO_DIR/bin:$PATH"
    append_path_if_missing "$DENO_DIR/bin"
else
    echo "[!] Neither Bun, Node.js, nor Deno detected. Installing Bun..."
    curl -fsSL https://bun.sh/install | bash
    export BUN_INSTALL="$BUN_DIR"
    export PATH="$BUN_DIR/bin:$PATH"
    bun add -g openliate
    ensure_bun_sh_shim_if_no_node
    append_path_if_missing "$BUN_DIR/bin"
fi

echo ""
echo "[✓] Liate installed successfully!"
if command -v liate >/dev/null 2>&1; then
    liate --version || true
fi
if [ -n "$BIN_HINT" ]; then
    echo "    Activate in current shell: $BIN_HINT"
fi
echo "    Try: liate --help"
echo "    New: liate create my-agent"
