// GET /api/popular?limit=10 — các văn bản được xem nhiều nhất.
// limit mặc định 10, tối đa 20. Chỉ các bài đã có lượt xem mới xuất hiện.
// Trả: { popular: [{ma, so_hieu, mat_hang, ma_hs, views}] }.
import { json } from "../../lib/api.js";

export async function onRequestGet({ request, env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const url = new URL(request.url);
  const limit = Math.min(
    20,
    Math.max(1, parseInt(url.searchParams.get("limit") || "10", 10) || 10)
  );
  const res = await db
    .prepare(
      "SELECT d.ma, d.so_hieu, d.mat_hang, d.ma_hs, v.count AS views " +
        "FROM views v JOIN documents d ON d.ma = v.ma " +
        "ORDER BY v.count DESC, v.updated_at DESC LIMIT ?"
    )
    .bind(limit)
    .all();
  return json({ popular: res.results || [] }, 200, 60);
}
