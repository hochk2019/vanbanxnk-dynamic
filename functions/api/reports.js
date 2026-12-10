// /api/reports — danh sách báo sai cho trang quản trị (admin.html).
// Sẽ được bảo vệ bằng Cloudflare Access ở cấp /admin* và /api/reports*
// (xem README) nên endpoint này không tự kiểm tra đăng nhập — đừng thêm
// cơ chế token riêng ở đây.
//
// GET  /api/reports?status=moi&limit=50 — mới nhất trước, kèm số hiệu.
//      limit mặc định 50, tối đa 200.
// POST /api/reports — body JSON { id, status } để đổi trạng thái.
//      status: moi | dang_xem | da_sua | bo_qua.
import { json, badRequest } from "../../lib/api.js";

const STATUSES = ["moi", "dang_xem", "da_sua", "bo_qua"];

export async function onRequestGet({ request, env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "";
  const limit = Math.min(
    200,
    Math.max(1, parseInt(url.searchParams.get("limit") || "50", 10) || 50)
  );
  let sql =
    "SELECT r.id, r.ma, r.reason, r.message, r.contact, r.status, " +
    "r.created_at, d.so_hieu FROM reports r " +
    "LEFT JOIN documents d ON d.ma = r.ma ";
  const binds = [];
  if (status) {
    if (!STATUSES.includes(status)) return badRequest("status không hợp lệ");
    sql += "WHERE r.status = ? ";
    binds.push(status);
  }
  sql += "ORDER BY r.created_at DESC, r.id DESC LIMIT ?";
  binds.push(limit);
  const res = await db
    .prepare(sql)
    .bind(...binds)
    .all();
  return json({ reports: res.results || [] }, 200, 0);
}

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
  const id = parseInt(body && body.id, 10);
  const status = body && body.status;
  if (!id) return badRequest("id không hợp lệ");
  if (!STATUSES.includes(status)) return badRequest("status không hợp lệ");
  const res = await db
    .prepare("UPDATE reports SET status = ? WHERE id = ?")
    .bind(status, id)
    .run();
  if (!res.meta || res.meta.changes === 0) {
    return json({ error: "Không tìm thấy báo sai này" }, 404, 0);
  }
  return json({ ok: true, id, status }, 200, 0);
}
