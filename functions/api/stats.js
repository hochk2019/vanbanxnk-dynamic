// GET /api/stats — số liệu cho header ("… văn bản · Cập nhật lần cuối: …")
// và bộ lọc năm. Chạy 1 batch D1 (kho chỉ ~1.200 dòng nên COUNT/GROUP BY rẻ).
// Trả: { total, with_hs, drive_mapped, counts_by_loai, counts_by_year,
//        generated_at }
import { json } from "../../lib/api.js";

export async function onRequestGet({ env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const [total, hs, drive, loai, year, gen] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM documents"),
    db.prepare("SELECT COUNT(*) AS n FROM documents WHERE ma_hs IS NOT NULL AND ma_hs != ''"),
    db.prepare("SELECT COUNT(*) AS n FROM documents WHERE drive_pdf_id IS NOT NULL AND drive_pdf_id != ''"),
    db.prepare("SELECT loai, COUNT(*) AS n FROM documents GROUP BY loai"),
    db.prepare("SELECT nam, COUNT(*) AS n FROM documents WHERE nam IS NOT NULL GROUP BY nam ORDER BY nam DESC"),
    db.prepare("SELECT value FROM meta WHERE key = 'generated_at'"),
  ]);
  const counts_by_loai = {};
  for (const r of loai.results || []) counts_by_loai[r.loai] = r.n;
  const counts_by_year = {};
  for (const r of year.results || []) counts_by_year[String(r.nam)] = r.n;
  return json(
    {
      total: total.results?.[0]?.n ?? 0,
      with_hs: hs.results?.[0]?.n ?? 0,
      drive_mapped: drive.results?.[0]?.n ?? 0,
      counts_by_loai,
      counts_by_year,
      generated_at: gen.results?.[0]?.value || null,
    },
    200,
    300
  );
}
