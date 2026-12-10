// GET /api/suggest?q=
// Gợi ý gõ trước (autocomplete) cho ô tìm kiếm. Ba nhóm, tối đa 5 mỗi nhóm:
//  - Văn bản: số hiệu bắt đầu bằng q (kèm ma để nhảy thẳng tới bài).
//  - Mã HS: mã HS bắt đầu bằng q.
//  - Mặt hàng: tên hàng chứa từ bắt đầu bằng q (qua FTS5, giới hạn cột
//    mat_hang; rớt về LIKE nếu cú pháp cột FTS không chạy trên D1).
//  - Chương HS: khi q đúng 2 chữ số và chương đó có văn bản.
// Trả: { suggestions: [{ text, kind, ma? }] }
import { json, likeEsc } from "../../lib/api.js";

export async function onRequestGet({ request, env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const q = (new URL(request.url).searchParams.get("q") || "").trim();
  if (q.length < 1) return json({ suggestions: [] });
  const out = [];
  const push = (text, kind, ma) => {
    if (text && !out.some((s) => s.text === text && s.kind === kind)) {
      out.push(ma ? { text, kind, ma } : { text, kind });
    }
  };

  // 1. Số hiệu bắt đầu bằng q.
  const so = await db
    .prepare(
      "SELECT so_hieu, ma FROM documents WHERE so_hieu LIKE ? || '%' ESCAPE '\\' " +
        "ORDER BY ngay_iso DESC LIMIT 5"
    )
    .bind(likeEsc(q))
    .all();
  for (const r of so.results || []) push(r.so_hieu, "Văn bản", r.ma);

  // 2. Mã HS bắt đầu bằng q.
  const hs = await db
    .prepare(
      "SELECT DISTINCT ma_hs FROM documents WHERE ma_hs LIKE ? || '%' ESCAPE '\\' " +
        "AND ma_hs != '' LIMIT 5"
    )
    .bind(likeEsc(q))
    .all();
  for (const r of hs.results || []) push(r.ma_hs, "Mã HS");

  // 3. Mặt hàng chứa từ bắt đầu bằng q. Cú pháp cột FTS5 là
  // `cột : "từ"*` (KHÔNG dùng {cột : ...} — SQLite báo lỗi cú pháp).
  // Tokenizer remove_diacritics nên "vai" khớp "vải".
  try {
    const term = '"' + q.replace(/"/g, '""') + '"*';
    const mh = await db
      .prepare(
        "SELECT DISTINCT mat_hang FROM docs_fts WHERE docs_fts MATCH ? LIMIT 5"
      )
      .bind(`mat_hang : ${term}`)
      .all();
    for (const r of mh.results || []) push(r.mat_hang, "Mặt hàng");
  } catch (e) {
    const mh = await db
      .prepare(
        "SELECT DISTINCT mat_hang FROM documents WHERE mat_hang LIKE '%' || ? || '%' ESCAPE '\\' LIMIT 5"
      )
      .bind(likeEsc(q))
      .all();
    for (const r of mh.results || []) push(r.mat_hang, "Mặt hàng");
  }

  // 4. Chương HS (q đúng 2 chữ số).
  if (/^[0-9]{2}$/.test(q)) {
    const ch = await db
      .prepare("SELECT COUNT(*) AS n FROM documents WHERE chuong = ?")
      .bind(q)
      .first("n");
    if (ch) push(`Chương ${q}`, "Chương HS");
  }

  return json({ suggestions: out.slice(0, 12) }, 200, 60);
}
