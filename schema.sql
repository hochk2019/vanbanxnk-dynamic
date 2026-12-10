-- Văn bản XNK — schema D1 cho bản web động (Cloudflare Pages + Functions + D1)
-- Chạy 1 lần:  npx wrangler d1 execute vanbanxnk --remote --file schema.sql
-- Chạy lại an toàn (IF NOT EXISTS). Dữ liệu nạp riêng bằng data/import.sql
-- (xem scripts/build_import_sql.py).
--
-- Ghi chú FTS5: D1 hỗ trợ sẵn module FTS5 của SQLite (xem
-- https://developers.cloudflare.com/d1/sql-api/sql-statements/ — mục
-- "Supported SQLite extensions"). Bảng docs_fts là bảng external-content:
-- text chỉ lưu 1 lần trong documents, FTS chỉ giữ chỉ mục ngược.
-- Tokenizer 'unicode61 remove_diacritics 2' bỏ dấu khi lập chỉ mục VÀ khi
-- xử lý từ khóa truy vấn, nên "vai" tìm được "vải", "thep" tìm được "thép".
-- Không dùng tokenizer porter (stemming tiếng Anh) vì sẽ làm hỏng tiếng Việt.
-- Mã HS / số hiệu KHÔNG tìm bằng FTS (unicode61 tách "3504.00.00" thành
-- 3504, 00, 00) mà dùng fast-path LIKE ở functions/api/search.js.

CREATE TABLE IF NOT EXISTS documents (
  ma           INTEGER PRIMARY KEY,  -- mã MA của customs.gov.vn (= rowid cho FTS)
  so_hieu      TEXT NOT NULL,        -- vd: 1397/TBKQPTPL-Đ3
  ngay         TEXT,                 -- dd/mm/yyyy (như nguồn)
  ngay_iso     TEXT,                 -- yyyy-mm-dd, để sắp xếp / lọc
  nam          INTEGER,              -- năm ban hành
  loai         TEXT NOT NULL,        -- phan_tich_phan_loai | xac_dinh_truoc_ma_so | khac
  trich_yeu    TEXT,
  mat_hang     TEXT,
  ma_hs        TEXT,                 -- vd: 3504.00.00 (rỗng nếu chưa có mã)
  chuong       TEXT NOT NULL DEFAULT '', -- 2 chữ số đầu của mã HS, '' nếu chưa có mã
  ptn          TEXT,                 -- đơn đề nghị / phiếu tiếp nhận
  pdf_url      TEXT,                 -- file PDF gốc trên files.customs.gov.vn
  detail_url   TEXT,                 -- link chi tiết customs.gov.vn
  pages        INTEGER,
  post_url     TEXT,                 -- link bài đã đăng Facebook (nếu có)
  drive_pdf_id TEXT,                 -- id file PDF trên Google Drive (drive_ids.json, khớp theo so_hieu)
  drive_img_id TEXT,                 -- id ảnh trang 1 trên Drive (images_drive_ids.json, khớp theo ma)
  -- Các mục đã tách sẵn từ post_text lúc nhập kho (xem scripts/build_import_sql.py,
  -- logic port từ parseDocDetail() của bản tĩnh). API trả thẳng, frontend không
  -- cần parse lại. post_text gốc KHÔNG lưu vào D1 (527 bài × ~800 ký tự).
  sec1         TEXT,                 -- 1. Tên hàng theo khai báo
  sec2         TEXT,                 -- 2. Tóm tắt mô tả
  sec3         TEXT,                 -- 3. Kết quả
  other_json   TEXT,                 -- JSON array "Thông tin khác"
  coquan       TEXT,
  so_kqpt      TEXT,
  don          TEXT                  -- đơn đề nghị số (tách từ post_text)
);

CREATE INDEX IF NOT EXISTS idx_documents_loai     ON documents(loai);
CREATE INDEX IF NOT EXISTS idx_documents_chuong   ON documents(chuong);
CREATE INDEX IF NOT EXISTS idx_documents_nam      ON documents(nam);
CREATE INDEX IF NOT EXISTS idx_documents_ma_hs    ON documents(ma_hs);
CREATE INDEX IF NOT EXISTS idx_documents_ngay_iso ON documents(ngay_iso DESC);

-- Chỉ mục toàn văn: so_hieu + tên hàng + trích yếu + tóm tắt + mã HS.
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  so_hieu, mat_hang, trich_yeu, sec2, ma_hs,
  content='documents',
  content_rowid='ma',
  tokenize='unicode61 remove_diacritics 2'
);

-- Đồng bộ FTS khi documents thay đổi (nhập kho theo lô thì import.sql
-- chạy 'rebuild' ở cuối; trigger phục vụ cập nhật lẻ từng bài sau này).
CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
  INSERT INTO docs_fts(rowid, so_hieu, mat_hang, trich_yeu, sec2, ma_hs)
  VALUES (new.ma, new.so_hieu, new.mat_hang, new.trich_yeu, new.sec2, new.ma_hs);
END;
CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, so_hieu, mat_hang, trich_yeu, sec2, ma_hs)
  VALUES ('delete', old.ma, old.so_hieu, old.mat_hang, old.trich_yeu, old.sec2, old.ma_hs);
END;
CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, so_hieu, mat_hang, trich_yeu, sec2, ma_hs)
  VALUES ('delete', old.ma, old.so_hieu, old.mat_hang, old.trich_yeu, old.sec2, old.ma_hs);
  INSERT INTO docs_fts(rowid, so_hieu, mat_hang, trich_yeu, sec2, ma_hs)
  VALUES (new.ma, new.so_hieu, new.mat_hang, new.trich_yeu, new.sec2, new.ma_hs);
END;

-- Thông tin chung (vd: thời điểm nhập kho lần cuối) — API /api/stats đọc.
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Báo sai từ bạn đọc (tính năng 02/12/2026, POST /api/report).
-- Lưu ý đồng bộ hằng ngày: scripts/build_import_sql.py chỉ DELETE/INSERT
-- bảng documents + rebuild FTS + meta — KHÔNG đụng tới bảng này, nên các
-- báo cáo đã gửi không bị xóa khi nhập kho mới.
CREATE TABLE IF NOT EXISTS reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ma         INTEGER NOT NULL,   -- mã MA của văn bản bị báo sai
  reason     TEXT NOT NULL,      -- sai_ma_hs | sai_so_hieu | sai_noi_dung | link_hong | khac
  message    TEXT NOT NULL,      -- nội dung bạn đọc ghi, tối đa 1000 ký tự
  contact    TEXT,               -- liên hệ bạn đọc để lại (tùy chọn)
  ip_hash    TEXT,               -- SHA-256 hex của IP gửi (chỉ để chống spam, không lưu IP thật)
  status     TEXT NOT NULL DEFAULT 'moi', -- moi | dang_xem | da_sua | bo_qua
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reports_ma         ON reports(ma);
CREATE INDEX IF NOT EXISTS idx_reports_status     ON reports(status);
CREATE INDEX IF NOT EXISTS idx_reports_ip_created ON reports(ip_hash, created_at);

-- Lượt xem từng bài (tính năng 02/12/2026, POST /api/view).
-- Cũng như reports: bản nhập kho hằng ngày không đụng tới bảng này.
CREATE TABLE IF NOT EXISTS views (
  ma         INTEGER PRIMARY KEY,
  count      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
