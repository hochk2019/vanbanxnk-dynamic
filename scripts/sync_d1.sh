#!/usr/bin/env bash
# Đẩy dữ liệu kho vào D1 (schema + các chunk INSERT đã sinh bởi
# scripts/build_import_sql.py). Không đụng tới bản Vercel / GitHub.
# Cách dùng:  ./scripts/sync_d1.sh [local|remote]   (mặc định: local)
#   local  — D1 local của `wrangler pages dev` (không cần tài khoản)
#   remote — D1 thật trên Cloudflare (cần `wrangler login` / API token)
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${1:-local}"
DB="vanbanxnk"
if [ "$MODE" = "remote" ]; then FLAG="--remote"; else FLAG="--local"; fi

python3 scripts/build_import_sql.py

echo "→ schema.sql ($MODE)"
npx wrangler d1 execute "$DB" $FLAG --file schema.sql

for f in data/import_chunks/chunk-*.sql; do
  echo "→ $f ($MODE)"
  npx wrangler d1 execute "$DB" $FLAG --file "$f"
done

echo "Kiểm tra:"
npx wrangler d1 execute "$DB" $FLAG --command "SELECT COUNT(*) AS docs FROM documents;"
