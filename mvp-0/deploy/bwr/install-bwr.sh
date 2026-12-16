#!/usr/bin/env bash
set -euo pipefail

# Blind Witness Relay (`aesa-bwr`) One-Shot Linux VPS Installer
# Tested on Debian 12 / Ubuntu 24.04 / Arch Linux.
# Requires: Node.js >= 24 (`node -v`), `monero-wallet-rpc` in PATH, and systemd.
#
# Usage (on the VPS, inside the cloned repo root or mvp-0/deploy/bwr/):
#   sudo bash install-bwr.sh

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root (sudo bash install-bwr.sh)" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
INSTALL_DIR="/opt/aesa-bwr"
DATA_DIR="/var/lib/aesa-bwr"
ETC_DIR="/etc/aesa-bwr"

echo "[1/6] Checking Node.js >= 24 & monero-wallet-rpc..."
NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "ERROR: node not found in PATH. Install Node.js 24+ first." >&2
  exit 1
fi
NODE_MAJOR="$("${NODE_BIN}" -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 24 )); then
  echo "ERROR: Node.js >= 24 required (found $("${NODE_BIN}" -v))." >&2
  exit 1
fi
if ! command -v monero-wallet-rpc >/dev/null 2>&1; then
  echo "WARNING: monero-wallet-rpc not found in PATH yet. Install Monero CLI before starting aesa-monero-wallet-rpc.service."
fi

echo "[2/6] Creating dedicated unprivileged user 'aesa-bwr'..."
if ! id -u aesa-bwr >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin aesa-bwr
fi

echo "[3/6] Installing runtime code to ${INSTALL_DIR}/app..."
mkdir -p "${INSTALL_DIR}/app" "${DATA_DIR}/wallet" "${DATA_DIR}/vaults" "${ETC_DIR}" /var/log/aesa-bwr
cp -a "${PKG_DIR}/package.json" "${INSTALL_DIR}/app/"
for dir in core storage session userland api numerics transport relay cli; do
  if [[ -d "${PKG_DIR}/${dir}" ]]; then
    rm -rf "${INSTALL_DIR}/app/${dir}"
    cp -a "${PKG_DIR}/${dir}" "${INSTALL_DIR}/app/${dir}"
  fi
done
# Note: Blind Witness Relay itself is 100% zero external npm deps (only Node 24 built-ins)!

chown -R aesa-bwr:aesa-bwr "${DATA_DIR}" /var/log/aesa-bwr
chmod 750 "${DATA_DIR}" "${DATA_DIR}/wallet" "${DATA_DIR}/vaults"

echo "[4/6] Writing default environment config (if missing)..."
if [[ ! -f "${ETC_DIR}/bwr.env" ]]; then
  cp "${SCRIPT_DIR}/bwr.env.example" "${ETC_DIR}/bwr.env"
  # Auto-generate a strong random RPC password so operator doesn't have to
  RAND_PASS="$(openssl rand -hex 24 2>/dev/null || "${NODE_BIN}" -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')"
  sed -i "s/CHANGE_ME_LONG_RANDOM_RPC_PASSWORD/${RAND_PASS}/g" "${ETC_DIR}/bwr.env"
  chown root:aesa-bwr "${ETC_DIR}/bwr.env"
  chmod 640 "${ETC_DIR}/bwr.env"
  echo "    Created ${ETC_DIR}/bwr.env with fresh random RPC password."
fi

if [[ ! -f "${ETC_DIR}/wallet.pass" ]]; then
  touch "${ETC_DIR}/wallet.pass"
  chown root:aesa-bwr "${ETC_DIR}/wallet.pass"
  chmod 640 "${ETC_DIR}/wallet.pass"
  echo "    Created empty ${ETC_DIR}/wallet.pass — put your view-only wallet password in here!"
fi

echo "[5/6] Installing hardened systemd units..."
sed "s|/usr/bin/node|${NODE_BIN}|g" "${SCRIPT_DIR}/aesa-bwr.service" > /etc/systemd/system/aesa-bwr.service
WALLET_RPC_BIN="$(command -v monero-wallet-rpc || echo /usr/bin/monero-wallet-rpc)"
sed "s|/usr/bin/monero-wallet-rpc|${WALLET_RPC_BIN}|g" "${SCRIPT_DIR}/aesa-monero-wallet-rpc.service" > /etc/systemd/system/aesa-monero-wallet-rpc.service
systemctl daemon-reload

echo "[6/6] Done! Next steps to go live:"
cat <<'EOF'

  1. Copy ONLY your VIEW-ONLY wallet files (`bwr-viewonly-mainnet` and `bwr-viewonly-mainnet.keys`)
     to `/var/lib/aesa-bwr/wallet/` and fix ownership:
       sudo chown -R aesa-bwr:aesa-bwr /var/lib/aesa-bwr/wallet
       sudo chmod 600 /var/lib/aesa-bwr/wallet/*

  2. Put your view-only wallet password in `/etc/aesa-bwr/wallet.pass` (chmod 640, group aesa-bwr),
     and verify `/etc/aesa-bwr/bwr.env` (`AESA_MONERO_DAEMON`, `AESA_MONERO_WALLET_FILE`).

  3. Start both services:
       sudo systemctl enable --now aesa-monero-wallet-rpc aesa-bwr
       sudo journalctl -u aesa-bwr -f

  4. Expose publicly via Caddy (HTTPS) OR Tor (.onion hidden service):
       - HTTPS: see Caddyfile.example -> `relay.yourdomain.tld`
       - Tor:   see torrc.example -> zero-domain `.onion` address!
EOF
