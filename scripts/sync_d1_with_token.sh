#!/usr/bin/env bash
# Đồng bộ dữ liệu kho (data.json mới nhất) lên D1 remote — chạy hằng ngày
# sau bước export của site tĩnh. Token lấy từ Secure Vault qua
# dynamic_credentials (surrogate, KHÔNG ghi token thật vào file/log);
# Sentinel đổi surrogate thành token thật khi request qua egress tới
# api.cloudflare.com. Import toàn bộ lại (INSERT OR REPLACE) nên chạy
# lại an toàn; ~23K rows written, dưới hạn 100K/ngày của D1 free.
set -euo pipefail
cd "$(dirname "$0")/.."

export CLOUDFLARE_ACCOUNT_ID="506ebc8e75da0fc605e6ef1e5a03709f"
export CLOUDFLARE_API_TOKEN="$(python3 - <<'EOF'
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

npm run db:import
