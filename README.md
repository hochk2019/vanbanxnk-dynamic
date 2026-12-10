# Văn bản XNK — bản web động trên Cloudflare

Bản động của trang tra cứu kết quả phân tích phân loại / xác định trước mã số
hải quan, chạy trên **Cloudflare Pages + Pages Functions + D1** (gói miễn phí).
**Bản tĩnh trên Vercel (`khaithuehq-site.vercel.app`) vẫn chạy song song** —
repo này không đụng tới Vercel, không đụng tới repo GitHub
`hochk2019/khaithuehq-site`, không đụng tới dữ liệu gốc `customs.db`.

Vì sao cần bản động: bản tĩnh tải toàn bộ `data.json` (~1 MB) về trình duyệt
rồi tìm bằng JavaScript. Bản động tìm phía máy chủ (D1 + FTS5) nên sau này
mở rộng được tính năng cần máy chủ: tài khoản, lưu bài, bình luận, form
"Báo sai" ghi thẳng vào kho, tìm kiếm trên kho lớn hơn mà không tải hết file.

## Kiến trúc (đã chọn)

```
Người đọc → Cloudflare Pages (public/: HTML/CSS/JS tĩnh, miễn phí không giới hạn)
              └→ Pages Functions (functions/api/*) — cùng origin, không cần CORS
                    └→ D1 "vanbanxnk" (SQLite: bảng documents + chỉ mục FTS5 docs_fts)
PDF vẫn xem qua Google Drive (drive_ids.json / images_drive_ids.json) như bản tĩnh.
```

**Vì sao Pages + Functions thay vì Worker + Static Assets:** (1) hướng triển
khai đang chạy dở trên dashboard đã là Pages + Workers + D1 — scaffold này
khớp với hướng đó; (2) Pages có sẵn Git integration + 500 builds/tháng cho
quy trình đồng bộ dữ liệu hằng ngày; (3) frontend tĩnh và API cùng origin nên
không lo CORS; (4) D1 bind 1 lần trong project Pages là xong. Worker +
Static Assets cũng làm được (1 lệnh deploy duy nhất) và là hướng Cloudflare
đang đẩy mạnh cho project mới — nếu sau này thấy Pages vướng thì chuyển
sang Worker chỉ việc dời `functions/api/*` thành route trong 1 Worker.

## Bố cục

```
wrangler.toml                 Cấu hình Pages + binding D1 tên "DB"
package.json                  Scripts: dev / deploy / db:create / db:migrate / db:import
schema.sql                    Bảng documents + FTS5 docs_fts + trigger + bảng meta
scripts/build_import_sql.py   data.json + 2 map Drive -> data/import.sql (+ chunk 200 câu/file)
scripts/sync_d1.sh            Đẩy schema + chunk vào D1 (local | remote)
functions/api/search.js       GET /api/search?q=&type=&chapter=&year=&page=&limit=
functions/api/suggest.js      GET /api/suggest?q=            (gợi ý gõ trước)
functions/api/doc/[ma].js     GET /api/doc/:ma               (chi tiết + 5 bài liên quan)
functions/api/stats.js        GET /api/stats                 (tổng số, theo loại/năm, lần cập nhật)
functions/api/chapters.js     GET /api/chapters              (duyệt theo chương HS)
lib/api.js                    Helper dùng chung (JSON, phân trang, dựng MATCH an toàn)
public/                       Frontend (index.html, app.js, styles.css, logo.webp, favicon.png)
data/import.sql               SQL đã sinh từ data.json hiện tại (tái sinh bằng script)
data/import_chunks/           Cùng nội dung, chia nhỏ để wrangler không nghẹn
```

Tìm kiếm có 3 đường (như bản tĩnh): không có `q` → mới nhất; `q` chỉ gồm
số/chấm (`1397`, `3504.00.00`) → fast-path LIKE trên `so_hieu`/`ma_hs`/`ma`
(FTS5 tách `3504.00.00` thành 3504, 00, 00 nên không dùng MATCH); còn lại →
FTS5 MATCH không dấu (`unicode61 remove_diacritics 2`: "vai" khớp "vải"),
xếp hạng bm25. Từ khóa người dùng luôn được quote từng token + prefix `*`
nối AND nên không bao giờ thành cú pháp FTS5. Mục chi tiết (sec1/sec2/sec3,
"Thông tin khác", cơ quan, số KQPT, đơn đề nghị) được tách sẵn lúc nhập kho
(port từ `parseDocDetail()` của bản tĩnh); `post_text` gốc không lưu vào D1.

## Điều kiện trước khi deploy

- Tài khoản Cloudflare **đã có sẵn**: `hochk2019@gmail.com` (đăng nhập qua
  Google), account ID `506ebc8e75da0fc605e6ef1e5a03709f`, tên hiển thị
  "Hochk2019@gmail.com's Account". **Không tạo tài khoản mới.**
- Cần đăng nhập wrangler 1 lần (xem bước 0). Không cần thẻ.
- Node 24 + npx đã kiểm chứng trên VM này (`node v24.22.1`, wrangler `4.170.0`
  qua npx — chưa cài global, không cần cài).

## Deploy (chạy từng lệnh theo thứ tự)

```bash
cd ~/workspace/domains/khaithuehq-cloudflare

# 0. Đăng nhập Cloudflare (mở trình duyệt để OAuth; hoặc đặt CLOUDFLARE_API_TOKEN).
npx wrangler login
npx wrangler whoami          # kiểm tra: phải thấy hochk2019@gmail.com

# 1. Tạo database D1, rồi điền database_id trả về vào wrangler.toml
#    (thay REPLACE_WITH_DATABASE_ID_AFTER_CREATE).
npx wrangler d1 create vanbanxnk

# 2. Bind D1 cho project Pages (bắt buộc — wrangler.toml chỉ đủ cho dev local):
#    Dashboard → Workers & Pages → (tạo project ở bước 5 rồi quay lại) → Settings
#    → Functions → D1 database bindings → Add binding: Variable name "DB",
#    chọn database "vanbanxnk".

# 3. Tạo bảng + chỉ mục FTS5 (chạy lại an toàn).
npm run db:migrate           # = wrangler d1 execute vanbanxnk --remote --file schema.sql

# 4. Nhập dữ liệu (tái sinh SQL từ data.json mới nhất rồi đẩy từng chunk).
npm run db:import            # = python3 scripts/build_import_sql.py && ./scripts/sync_d1.sh remote

# 5. Deploy frontend + Functions lên Pages (tạo project "vanbanxnk-dynamic").
npm run deploy               # = wrangler pages deploy public --project-name vanbanxnk-dynamic
#    (Lần đầu wrangler hỏi tạo project — chọn Yes. Sau này nối GitHub để
#    auto-deploy khi push cũng được, nhưng deploy tay vẫn đủ cho quy trình hiện tại.)

# 6. Kiểm chứng (thay <pages-dev-url> bằng URL thật, vd vanbanxnk-dynamic.pages.dev):
curl '<pages-dev-url>/api/stats'                 # total phải = 1170
curl '<pages-dev-url>/api/search?q=vai&limit=2'  # phải ra kết quả, total 41
curl '<pages-dev-url>/api/search?q=1397'         # phải ra đúng 1397/TBKQPTPL-Đ3
curl '<pages-dev-url>/api/doc/106387'            # chi tiết 1397 + 5 bài liên quan

# 7. (Tùy chọn) Gắn tên miền vanbanxnk.com: Pages → Custom domains → Add.
#    Nếu tên miền đã chuyển nameserver sang Cloudflare thì tự nhận;
#    nếu vẫn ở Spaceship thì làm theo hướng dẫn CNAME mà dashboard đưa.
#    KHÔNG đụng project Vercel khaithuehq-site.
```

Dev local (không cần tài khoản): `npm run dev` rồi mở http://localhost:8788.
Lưu ý đã kiểm chứng: khi `wrangler.toml` còn giữ `database_id` placeholder thì
`wrangler pages dev --d1 DB` và `wrangler d1 execute --local` dùng 2 D1 local
khác nhau (seed không thấy nhau). Cách đúng: điền `database_id` thật vào
`wrangler.toml` trước, rồi `npm run db:import:local` và `npm run dev` sẽ chung
1 D1 local. (Đã kiểm chứng bằng cách seed trực tiếp file state local rồi chạy
dev server: mọi endpoint trả đúng dữ liệu thật.)

## Đồng bộ dữ liệu hằng ngày

Kho tăng khi quét 02:00 nhập văn bản mới hoặc backfill chạy. Mở rộng cron
`khaithuehq-site-update`: sau khi `site_update.py` chạy xong, chạy thêm:

```bash
cd ~/workspace/domains/khaithuehq-cloudflare && npm run db:import
```

Lệnh này tái sinh `import.sql` từ `data.json` mới nhất rồi đẩy toàn bộ lên D1
remote (DELETE + INSERT lại ~1.170 dòng + FTS rebuild). An toàn khi chạy lại.
Không cần deploy lại Pages khi chỉ đổi dữ liệu.

**An toàn cho bảng ghi của người dùng:** bản nhập kho chỉ `DELETE FROM
documents` + INSERT lại documents + rebuild FTS + meta — KHÔNG đụng tới
bảng `reports` (báo sai) và `views` (lượt xem), nên báo cáo và lượt xem đã
ghi không bị xóa khi nhập kho mới (đã kiểm chứng bằng cách đọc
`scripts/build_import_sql.py` — câu DELETE duy nhất là trên `documents`).

## Báo sai + lượt xem (deploy 02/12/2026)

- **Báo sai lưu kho:** bảng `reports` (schema.sql) + `POST /api/report`
  (lý do preset, message ≤1000 ký tự, chống spam 5 báo/giờ/IP — chỉ lưu
  SHA-256 của IP). Trang bài có nút "Báo sai nội dung" mở form ngay trên
  trang, vẫn giữ link "nhắn qua Messenger" trong form.
- **Quản trị báo sai:** trang `public/admin.html` (link "Quản trị báo sai"
  ở footer) — bảng báo sai mới nhất trước, lọc theo trạng thái, đổi trạng
  thái qua `GET/POST /api/reports`. **CHƯA CÓ XÁC THỰC:** `/admin*` và
  `/api/reports*` phải được khóa bằng Cloudflare Access (dashboard) trước
  khi công bố rộng — endpoint không tự kiểm tra đăng nhập.
- **Lượt xem:** bảng `views` + `POST /api/view` (frontend gọi 1 lần/phiên
  duyệt web cho mỗi bài, qua sessionStorage), `GET /api/popular` (top 10),
  `/api/doc/:ma` trả thêm `views`. Trang chính có mục "Xem nhiều nhất"
  dưới ô tìm kiếm (chỉ hiện khi chưa tìm/lọc); trang bài hiện "👁 N lượt xem"
  dưới tiêu đề.

## Giới hạn gói miễn phí (kiểm chứng 02/12/2026 — xem Nguồn)

| Dịch vụ | Giới hạn miễn phí | Mức dùng hiện tại (ước tính) |
|---|---|---|
| Workers / Pages Functions | 100.000 request/ngày (reset 00:00 UTC), 10 ms CPU/lượt, burst 1.000/phút, 128 MB RAM, 50 subrequest/lượt | Tìm kiếm = 2 query D1/lượt; 1 lượt xem bài = 1–2 query. Thoải mái trừ khi viral. Vượt → lỗi 1027 (dừng tới nửa đêm UTC), không phát sinh phí. |
| D1 | 5 triệu dòng đọc/ngày, 100.000 dòng ghi/ngày, 5 GB/khoản, tối đa 500 MB/DB, 10 DB, 50 query/lượt Worker, query tối đa 30 giây | DB hiện tại ~1,9 MB / 1.170 dòng. Nhập lại toàn bộ ≈ 23.000 dòng ghi (mỗi INSERT tính thêm các index + bảng phụ FTS5) — dưới 100.000/ngày. Vượt quota ngày → query lỗi tới 00:00 UTC (từ 01/09/2026 là lỗi cứng, không còn cảnh báo mềm). |
| Pages | Request tĩnh không giới hạn, 500 builds/tháng, 1 build cùng lúc, 20.000 file/site, 25 MiB/file, 100 custom domain/project | Frontend chỉ 5 file. Deploy tay mỗi lần đổi code; đổi dữ liệu không tốn build (chỉ đẩy D1). |

Nguồn: Workers limits — https://developers.cloudflare.com/workers/platform/limits/
(cập nhật 25/11/2026); D1 pricing — https://developers.cloudflare.com/d1/platform/pricing/
(cập nhật 30/10/2026); D1 SQL statements (FTS5) —
https://developers.cloudflare.com/d1/sql-api/sql-statements/ (cập nhật 21/04/2026);
Pages limits — xem bài tổng hợp đã đối chiếu docs tháng 11/2026
https://dev.to/david_viejo_4d48fdfa7cfff/cloudflare-pages-free-tier-limits-pricing-2026-1f8f.
FTS5 trên D1: bài thực nghiệm 100K dòng —
https://tanstackship.com/blog/cloudflare-d1-full-text-search (cập nhật 23/11/2026);
site-search bằng FTS5 (2 chỉ mục, remove_diacritics) —
https://dustinedwards.dustin-edwards.workers.dev/writing/site-search-on-d1.
Tham chiếu GitHub: D1 + FTS5 + BM25 (kèm phân tích hình thái) —
https://github.com/comfuture/cloudflare-fulltext-search.

## Đã kiểm chứng local (02/12/2026, chưa deploy thật)

- `node --check` OK cho cả 7 file JS (lib + 5 Functions + frontend).
- Schema + import.sql chạy được trên SQLite 3.45.1 (cùng họ engine với D1):
  1.170 docs, 1.170 dòng FTS; "vai" khớp "vải" (41 kết quả), "thep" khớp
  "thép", "hydrolysate" → đúng 1397; fast-path `1397` → 1 kết quả,
  `3504` → 9 kết quả; `sec3`/`other` của 1397 tách đúng.
- `wrangler pages dev` + D1 local: `/api/stats` = 1170 (HS 874, Drive 887,
  theo năm 2024:643 / 2025:258 / 2026:269); `/api/search?q=vai`,
  `?q=3504`, `?q=1397`, `/api/doc/106387` (đủ 5 bài liên quan + đúng
  `drive_pdf_id` 13WGL6Es_NjBJWoECSW4nwSr6wP0aJbii của 1397),
  `/api/chapters`, `/api/suggest?q=vai`, trang chủ 200 — đều đúng.
- Đối chiếu Drive: `drive_ids.json` khớp theo `so_hieu` (không phải `ma` —
  884/890 key khớp chính xác; 6 key dư `1426–1431/TBKQPT-Đ3` là alias của
  cùng 1 file với bản `-PL` đã khớp, không thiếu văn bản nào);
  `images_drive_ids.json` khớp theo `ma` (1141/1141).
- Đã sửa 1 lỗi tìm được lúc kiểm thử: cú pháp lọc cột FTS5 đúng là
  `mat_hang : "vai"*` — dạng `{mat_hang : "vai"*}` báo lỗi cú pháp.

## Chưa làm / khoảng trống đã biết

- Chưa port tính năng search v2 của bản tĩnh: did-you-mean, relaxed search
  (bỏ từ ít gặp), "Tìm gần đây" / click-boost (localStorage), related searches.
  Gợi ý hiện tại chỉ có 3 nhóm cơ bản (số hiệu / mã HS / mặt hàng, tối đa 12).
- Đã có endpoint ghi cho báo sai + lượt xem (xem mục "Báo sai + lượt xem"
  ở trên). Còn thiếu: yêu thích, bình luận, tài khoản — các tính năng ghi
  tương lai vẫn cần xác thực (vd: Cloudflare Access hoặc token) + chống
  spam/rate-limit + bảng riêng. Riêng `/admin*` và `/api/reports*` phải
  được khóa bằng Cloudflare Access trên dashboard (chưa làm).
- og:image/og:url: đã sửa 02/12 (logo tuyệt đối `https://vanbanxnk.com/logo.webp`,
  og:url apex) — ĐÃ DEPLOY 02/12 14:58 (deployment 8fb00665), kiểm chứng live
  có đủ thẻ og:url + og:image.
- Redirect www -> apex KHÔNG làm được bằng `_redirects` (Pages chỉ khớp
  path, không khớp hostname — đã kiểm chứng 02/12: rule deploy xong nhưng
  www vẫn 200). Đã sửa bằng `functions/_middleware.js` (301, giữ nguyên
  path+query); đừng viết lại rule đó vào `_redirects`.
- `wrangler.toml` còn giữ `database_id` placeholder — phải điền sau bước 1
  thì `db:migrate` / `db:import` (remote) mới chạy.
- Chưa nối cron đồng bộ D1 hằng ngày (xem mục trên) — cần làm sau khi deploy
  xong lần đầu.
