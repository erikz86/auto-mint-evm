#!/usr/bin/env bash
# Isi private key ke .env dengan prompt tersembunyi (paste tidak terlihat).
# Pakai: ./isi-pk.sh [jumlah-wallet]   contoh: ./isi-pk.sh 3
set -euo pipefail
cd "$(dirname "$0")"
N="${1:-1}"
case "$N" in (*[!0-9]*|'') echo "jumlah wallet harus angka" >&2; exit 1;; esac
if [ "$N" -lt 1 ] || [ "$N" -gt 20 ]; then echo "jumlah wallet 1..20" >&2; exit 1; fi

umask 077
tmp="$(mktemp .env.tmp.XXXXXX)"
trap 'rm -f "$tmp"' EXIT
declare -a seen=()
for i in $(seq 1 "$N"); do
  read -rsp "Paste private key wallet $i lalu Enter (tidak terlihat): " pk; echo
  pk="${pk#0x}"
  if ! [[ "$pk" =~ ^[0-9a-fA-F]{64}$ ]]; then
    echo "STOP: format private key wallet $i tidak valid (harus 64 hex). .env tidak ditulis." >&2
    exit 1
  fi
  for s in "${seen[@]:-}"; do
    if [ "$s" = "$pk" ]; then echo "STOP: private key duplikat. .env tidak ditulis." >&2; exit 1; fi
  done
  seen+=("$pk")
  printf 'PRIVATE_KEY_%s=0x%s\n' "$i" "$pk" >> "$tmp"
  unset pk
done
chmod 600 "$tmp"
mv "$tmp" .env
trap - EXIT
clear || true
echo "Selesai: .env tersimpan (chmod 600), $N wallet."
echo "Lanjut: salin config.example.json menjadi config.json, edit, lalu npm run mint (dry-run)."
