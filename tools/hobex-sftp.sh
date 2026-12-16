#!/usr/bin/env bash
# Scarica dal server SFTP di Hobex i CSV degli ultimi 62 giorni nella cartella indicata.
# Variabili (segreti GitHub, vedi tools/SFTP.md):
#   HOBEX_SFTP_HOST, HOBEX_SFTP_PORT (default 22), HOBEX_SFTP_USER, HOBEX_SFTP_DIR (default /),
#   HOBEX_SFTP_KEY (chiave privata) oppure HOBEX_SFTP_PASSWORD, HOBEX_SFTP_KNOWN_HOSTS (riga known_hosts del server).
# Non stampa mai credenziali né contenuti dei file.
set -euo pipefail
dest="$1"
mkdir -p "$dest"
: "${HOBEX_SFTP_HOST:?manca HOBEX_SFTP_HOST}" "${HOBEX_SFTP_USER:?manca HOBEX_SFTP_USER}"
port="${HOBEX_SFTP_PORT:-22}"
dir="${HOBEX_SFTP_DIR:-/}"
ssh_dir="$(mktemp -d)"
trap 'rm -rf "$ssh_dir"' EXIT
chmod 700 "$ssh_dir"

if [ -n "${HOBEX_SFTP_KNOWN_HOSTS:-}" ]; then
  printf '%s\n' "$HOBEX_SFTP_KNOWN_HOSTS" > "$ssh_dir/known_hosts"
else
  echo "ATTENZIONE: HOBEX_SFTP_KNOWN_HOSTS non impostato, accetto la chiave del server al primo contatto" >&2
  ssh-keyscan -p "$port" "$HOBEX_SFTP_HOST" > "$ssh_dir/known_hosts" 2>/dev/null
fi
connect="ssh -a -x -p $port -o UserKnownHostsFile=$ssh_dir/known_hosts -o StrictHostKeyChecking=yes -o BatchMode=yes"
if [ -n "${HOBEX_SFTP_KEY:-}" ]; then
  printf '%s\n' "$HOBEX_SFTP_KEY" > "$ssh_dir/id"
  chmod 600 "$ssh_dir/id"
  connect="$connect -i $ssh_dir/id"
  open_cmd="open -u '$HOBEX_SFTP_USER,' sftp://$HOBEX_SFTP_HOST:$port"
else
  : "${HOBEX_SFTP_PASSWORD:?serve HOBEX_SFTP_KEY oppure HOBEX_SFTP_PASSWORD}"
  connect="${connect/-o BatchMode=yes/}"
  export LFTP_PASSWORD="$HOBEX_SFTP_PASSWORD"
  open_cmd="open --env-password -u '$HOBEX_SFTP_USER' sftp://$HOBEX_SFTP_HOST:$port"
fi

lftp -c "set net:timeout 30; set net:max-retries 2; set sftp:connect-program '$connect';
  $open_cmd;
  mirror --only-newer --newer-than=now-62days --include-glob '*.csv' --include-glob '*.CSV' --no-recursion '$dir' '$dest'"
n=$(find "$dest" -maxdepth 1 -iname '*.csv' | wc -l)
echo "Scaricati $n file CSV"
