// GET /api/chapters — duyệt theo chương HS (trang #/chuong).
// Trả: { chapters: [{ chapter: "84", count: 43 }, ...], no_hs: 296 }
// chapter "" = văn bản chưa có mã HS (frontend hiện "Chưa có mã HS").
import { json } from "../../lib/api.js";

export async function onRequestGet({ env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const res = await db
    .prepare(
      "SELECT chuong, COUNT(*) AS n FROM documents GROUP BY chuong ORDER BY chuong"
    )
    .all();
  const chapters = [];
  let no_hs = 0;
  for (const r of res.results || []) {
    if (!r.chuong) no_hs = r.n;
    else chapters.push({ chapter: r.chuong, count: r.n });
  }
  return json({ chapters, no_hs }, 200, 3600);
}
