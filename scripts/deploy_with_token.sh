#!/usr/bin/env bash
# Deploy bản web động Văn bản XNK lên Cloudflare bằng API token trong Secure Vault.
# Token KHÔNG nằm trong file này: lấy surrogate qua dynamic_credentials rồi
# export làm CLOUDFLARE_API_TOKEN; Sentinel đổi surrogate thành token thật
# khi request đi qua egress tới api.cloudflare.com (wrangler dùng proxy env).
# Chạy từng bước theo README.md; dừng ngay khi bước nào lỗi (set -e).
# Sau khi script chạy xong vẫn còn 1 bước tay: bind D1 trên dashboard
# (Pages → vanbanxnk-dynamic → Settings → Functions → D1 database bindings,
# biến DB → vanbanxnk), rồi mới kiểm chứng API. Xem README.md bước 2 và 6.
set -euo pipefail
cd "$(dirname "$0")/.."

export CLOUDFLARE_ACCOUNT_ID="506ebc8e75da0fc605e6ef1e5a03709f"
export CLOUDFLARE_API_TOKEN="$(python3 - <<'EOF' 2>/dev/null || true
import sys
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import dynamic_credential_entry
print(dynamic_credential_entry("custom.cloudflare")["surrogate"], end="")
EOF
)"
if [ -z "$CLOUDFLARE_API_TOKEN" ]; then
  echo "Không lấy được token Cloudflare từ Secure Vault (custom.cloudflare). Dừng." >&2
  exit 1
fi

echo "== 0. Kiểm tra token (wrangler whoami) =="
npx wrangler whoami

echo "== 1. Tạo D1 vanbanxnk (bỏ qua nếu đã có) =="
if npx wrangler d1 list 2>/dev/null | grep -q "vanbanxnk"; then
  echo "D1 vanbanxnk đã tồn tại, bỏ qua bước tạo."
else
  npx wrangler d1 create vanbanxnk | tee /tmp/d1_create.log
  python3 - <<'EOF'
import re
log = open("/tmp/d1_create.log").read()
m = re.search(r'database_id\s*=\s*"([0-9a-f-]+)"', log)
if not m:
    raise SystemExit("Không tìm thấy database_id trong output của d1 create — kiểm tra /tmp/d1_create.log")
dbid = m.group(1)
p = "wrangler.toml"
s = open(p).read()
if "REPLACE_WITH_DATABASE_ID_AFTER_CREATE" not in s:
    print("wrangler.toml đã có database_id, giữ nguyên.")
else:
    s = s.replace("REPLACE_WITH_DATABASE_ID_AFTER_CREATE", dbid)
    open(p, "w").write(s)
    print("Đã điền database_id vào wrangler.toml:", dbid)
EOF
fi

echo "== 2. Migrate schema lên D1 remote =="
npm run db:migrate

echo "== 3. Import dữ liệu lên D1 remote =="
npm run db:import

echo "== 4. Deploy Pages (project vanbanxnk-dynamic) =="
npm run deploy

echo "== XONG PHẦN CLI =="
echo "Còn bước tay: bind D1 trên dashboard (Pages → vanbanxnk-dynamic → Settings → Functions → D1 database bindings: biến DB → vanbanxnk), rồi kiểm chứng:"
echo "  curl https://vanbanxnk-dynamic.pages.dev/api/stats   # total phải = 1170"
echo "  curl 'https://vanbanxnk-dynamic.pages.dev/api/search?q=vai&limit=2'"
echo "  curl 'https://vanbanxnk-dynamic.pages.dev/api/search?q=1397'"
echo "  curl https://vanbanxnk-dynamic.pages.dev/api/doc/106387"
