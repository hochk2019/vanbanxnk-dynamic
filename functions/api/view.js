// POST /api/view — ghi 1 lượt xem cho 1 văn bản.
// Body JSON: { ma }. Frontend chỉ gọi 1 lần/phiên duyệt web cho mỗi bài
// (sessionStorage) nên số lượt xem gần với số phiên xem thật, không phải
// số lần tải lại trang. Trả: { ok: true, count } (count sau khi tăng).
import { json, badRequest } from "../../lib/api.js";

export async function onRequestPost({ request, env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return badRequest("Body phải là JSON");
  }
  const ma = parseInt(body && body.ma, 10);
  if (!ma) return badRequest("ma không hợp lệ");
  const doc = await db
    .prepare("SELECT ma FROM documents WHERE ma = ?")
    .bind(ma)
    .first();
  if (!doc) return json({ error: "Không tìm thấy văn bản này trong kho" }, 404, 0);

  await db
    .prepare(
      "INSERT INTO views (ma, count, updated_at) VALUES (?, 1, datetime('now')) " +
        "ON CONFLICT(ma) DO UPDATE SET count = count + 1, updated_at = datetime('now')"
    )
    .bind(ma)
    .run();
  const row = await db
    .prepare("SELECT count FROM views WHERE ma = ?")
    .bind(ma)
    .first();
  return json({ ok: true, count: (row && row.count) || 0 }, 200, 0);
}
