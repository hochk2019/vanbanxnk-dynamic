#!/usr/bin/env python3
"""Chuyển kho văn bản tĩnh (data.json) thành SQL nhập vào D1.

Đọc:
  <site-dir>/data.json            — mảng văn bản (nguồn chính, xem schema.sql)
  <site-dir>/drive_ids.json       — so_hieu -> id file PDF trên Google Drive
  <site-dir>/images_drive_ids.json — ma -> id ảnh trang 1 trên Google Drive

Ghi:
  data/import.sql                 — toàn bộ câu lệnh (DELETE + INSERT + meta + FTS rebuild)
  data/import_chunks/chunk-NNN.sql — cùng nội dung, chia nhỏ ~200 INSERT/file để
                                    `wrangler d1 execute --file` không nghẹn
  data/import_report.json         — báo cáo đối chiếu (khớp Drive, thiếu, lệch)

Logic tách mục chi tiết (sec1/sec2/sec3/...) port từ parseDocDetail() của
bản tĩnh (site/app.js) để API trả thẳng nội dung đã tách, frontend khỏi parse.

Chạy:  python3 scripts/build_import_sql.py [--site-dir ...] [--out-dir ...]
"""
import argparse
import json
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
DEFAULT_SITE = PROJECT.parent / "khaithuehq-site" / "site"
CHUNK_SIZE = 200

COLUMNS = [
    "ma", "so_hieu", "ngay", "ngay_iso", "nam", "loai", "trich_yeu",
    "mat_hang", "ma_hs", "chuong", "ptn", "pdf_url", "detail_url",
    "pages", "post_url", "drive_pdf_id", "drive_img_id",
    "sec1", "sec2", "sec3", "other_json", "coquan", "so_kqpt", "don",
]


def grp(pattern, text, flags=0):
    m = re.search(pattern, text or "", flags)
    return m.group(1).strip() if m else ""


def parse_detail(doc):
    """Port của parseDocDetail() trong site/app.js (bản tĩnh)."""
    pt = doc.get("post_text") or ""
    sec1 = doc.get("mat_hang") or doc.get("trich_yeu") or "—"
    sec2 = doc.get("trich_yeu") or "—"
    m2 = grp(r"2\.\s*Tóm tắt mô tả:\s*(.*?)(?=\n3\.|\n📌|\n🔗|#HaiQuan|$)", pt, re.S)
    if m2:
        sec2 = m2
    sec3 = ("mã số " + doc["ma_hs"]) if doc.get("ma_hs") else "—"
    m3 = grp(r"3\.\s*Kết quả:\s*(.*?)(?=\n📌|\n🔗|\n#|$)", pt, re.S)
    if m3:
        sec3 = re.sub(r"\n+", " ", m3)
    other = []
    mo = grp(r"📌 Thông tin khác:\s*(.*?)(?=\n🔗|\n#|$)", pt, re.S)
    if mo:
        for line in mo.split("\n"):
            t = re.sub(r"^[•\-\s]+", "", line).strip()
            if t:
                other.append(t)
    return {
        "sec1": sec1,
        "sec2": sec2,
        "sec3": sec3,
        "other_json": json.dumps(other, ensure_ascii=False),
        "coquan": grp(r"Cơ quan:\s*([^\n]+)", pt),
        "so_kqpt": grp(r"Số KQPT:\s*([^\n]+)", pt),
        "don": grp(r"Đơn đề nghị số ([^\n]+)", pt),
    }


def sql_str(v):
    if v is None or v == "":
        return "NULL"
    return "'" + str(v).replace("\x00", "").replace("'", "''") + "'"


def sql_int(v):
    return "NULL" if v is None or v == "" else str(int(v))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--site-dir", default=str(DEFAULT_SITE))
    ap.add_argument("--out-dir", default=str(PROJECT / "data"))
    args = ap.parse_args()
    site = Path(args.site_dir)
    out = Path(args.out_dir)
    chunks_dir = out / "import_chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    for old in chunks_dir.glob("chunk-*.sql"):
        old.unlink()

    docs = json.loads((site / "data.json").read_text(encoding="utf-8"))
    drive = json.loads((site / "drive_ids.json").read_text(encoding="utf-8"))
    images = json.loads((site / "images_drive_ids.json").read_text(encoding="utf-8"))
    meta = json.loads((site / "meta.json").read_text(encoding="utf-8"))

    # drive_ids.json khớp theo so_hieu (không phải ma — xem README).
    # Lệch hậu tố hay gặp: "1426/TBKQPT-Đ3" (Drive) vs "1426/TBKQPTPL-Đ3" (kho).
    # Fallback: khớp theo số trước dấu "/" khi số đó là duy nhất ở cả 2 phía.
    by_so = {d["so_hieu"]: d for d in docs}
    num_to_doc, num_to_drive = {}, {}
    for d in docs:
        num = d["so_hieu"].split("/")[0]
        num_to_doc.setdefault(num, []).append(d["so_hieu"])
    for k in drive:
        num_to_drive.setdefault(k.split("/")[0], []).append(k)

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "docs": len(docs),
        "drive_pdf_exact": 0,
        "drive_pdf_fallback": 0,
        "drive_pdf_alias_keys": [],
        "drive_pdf_unmatched_keys": [],
        "drive_img_matched": 0,
        "with_hs": 0,
        "with_post_url": 0,
        "counts_by_loai": Counter(),
        "counts_by_year": Counter(),
    }

    statements = ["DELETE FROM documents;"]
    assigned = {}  # so_hieu -> drive_pdf_id (để phân biệt key alias với key thật sự lạc)
    for d in docs:
        ma = int(d["ma"])
        so = d.get("so_hieu") or ""
        ngay = d.get("ngay") or ""
        ngay_iso, nam = None, None
        try:
            dt = datetime.strptime(ngay, "%d/%m/%Y")
            ngay_iso = dt.strftime("%Y-%m-%d")
            nam = dt.year
        except (ValueError, TypeError):
            pass
        hs_digits = re.sub(r"\D", "", d.get("ma_hs") or "")
        chuong = hs_digits[:2] if hs_digits else ""

        pdf_id = drive.get(so)
        if pdf_id:
            report["drive_pdf_exact"] += 1
        else:
            num = so.split("/")[0]
            cands_doc = num_to_doc.get(num, [])
            cands_drv = num_to_drive.get(num, [])
            if len(cands_doc) == 1 and len(cands_drv) == 1 and cands_doc[0] == so:
                pdf_id = drive[cands_drv[0]]
                report["drive_pdf_fallback"] += 1
        if pdf_id:
            assigned[so] = pdf_id
        img_id = images.get(str(ma)) or images.get(ma)
        if img_id:
            report["drive_img_matched"] += 1
        if d.get("ma_hs"):
            report["with_hs"] += 1
        if d.get("post_url"):
            report["with_post_url"] += 1
        report["counts_by_loai"][d.get("loai") or "khac"] += 1
        if nam:
            report["counts_by_year"][str(nam)] += 1

        det = parse_detail(d)
        vals = {
            "ma": sql_int(ma),
            "so_hieu": sql_str(so),
            "ngay": sql_str(ngay),
            "ngay_iso": sql_str(ngay_iso),
            "nam": sql_int(nam),
            "loai": sql_str(d.get("loai") or "khac"),
            "trich_yeu": sql_str(d.get("trich_yeu")),
            "mat_hang": sql_str(d.get("mat_hang")),
            "ma_hs": sql_str(d.get("ma_hs")),
            "chuong": "'%s'" % chuong,
            "ptn": sql_str(d.get("ptn")),
            "pdf_url": sql_str(d.get("pdf_url")),
            "detail_url": sql_str(d.get("detail_url")),
            "pages": sql_int(d.get("pages")),
            "post_url": sql_str(d.get("post_url")),
            "drive_pdf_id": sql_str(pdf_id),
            "drive_img_id": sql_str(img_id),
            "sec1": sql_str(det["sec1"]),
            "sec2": sql_str(det["sec2"]),
            "sec3": sql_str(det["sec3"]),
            "other_json": sql_str(det["other_json"]),
            "coquan": sql_str(det["coquan"]),
            "so_kqpt": sql_str(det["so_kqpt"]),
            "don": sql_str(det["don"]),
        }
        statements.append(
            "INSERT INTO documents (%s) VALUES (%s);"
            % (", ".join(COLUMNS), ", ".join(vals[c] for c in COLUMNS))
        )

    for k in drive:
        if k in by_so:
            continue
        num = k.split("/")[0]
        docs_num = num_to_doc.get(num, [])
        drv_num = num_to_drive.get(num, [])
        if len(docs_num) == 1 and len(drv_num) == 1:
            continue  # đã khớp bằng fallback ở trên
        if len(docs_num) == 1 and assigned.get(docs_num[0]):
            # Key dư của cùng 1 file (vd: 1426/TBKQPT-Đ3 và 1426/TBKQPTPL-Đ3
            # cùng trỏ 1 PDF; bản -PL đã khớp) — không thiếu văn bản nào.
            report["drive_pdf_alias_keys"].append(k)
        else:
            report["drive_pdf_unmatched_keys"].append(k)

    generated = meta.get("generated_at") or report["generated_at"]
    statements.append(
        "INSERT INTO meta(key, value) VALUES ('generated_at', %s) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value;"
        % sql_str(generated)
    )
    statements.append("INSERT INTO docs_fts(docs_fts) VALUES ('rebuild');")

    header = (
        "-- Import kho Văn bản XNK vào D1 — sinh tự động, đừng sửa tay.\n"
        "-- Nguồn: %s (data.json %d văn bản, meta generated_at %s)\n"
        "-- Chạy: for f in data/import_chunks/chunk-*.sql; do "
        "npx wrangler d1 execute vanbanxnk --remote --file \"$f\"; done\n"
        % (site, len(docs), generated)
    )
    (out / "import.sql").write_text(
        header + "\n".join(statements) + "\n", encoding="utf-8"
    )
    for i in range(0, len(statements), CHUNK_SIZE):
        part = statements[i : i + CHUNK_SIZE]
        n = i // CHUNK_SIZE + 1
        (chunks_dir / ("chunk-%03d.sql" % n)).write_text(
            header + "\n".join(part) + "\n", encoding="utf-8"
        )

    report["counts_by_loai"] = dict(report["counts_by_loai"])
    report["counts_by_year"] = dict(report["counts_by_year"])
    report["chunks"] = (len(statements) + CHUNK_SIZE - 1) // CHUNK_SIZE
    report["statements"] = len(statements)
    (out / "import_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        "docs=%d  drive_pdf: exact=%d fallback=%d alias_keys=%d unmatched_keys=%d  "
        "drive_img=%d  with_hs=%d  post_url=%d  statements=%d chunks=%d"
        % (
            report["docs"],
            report["drive_pdf_exact"],
            report["drive_pdf_fallback"],
            len(report["drive_pdf_alias_keys"]),
            len(report["drive_pdf_unmatched_keys"]),
            report["drive_img_matched"],
            report["with_hs"],
            report["with_post_url"],
            report["statements"],
            report["chunks"],
        )
    )
    if report["drive_pdf_unmatched_keys"]:
        print("unmatched drive keys (sample):",
              report["drive_pdf_unmatched_keys"][:10], file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
