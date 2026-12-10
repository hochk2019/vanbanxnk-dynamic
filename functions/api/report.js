// POST /api/report — bạn đọc gửi "Báo sai" cho 1 văn bản.
// Body JSON: { ma, reason, message, contact? }
//   reason: sai_ma_hs | sai_so_hieu | sai_noi_dung | link_hong | khac
//   (mặc định 'khac'); message bắt buộc, tối đa 1000 ký tự.
// Chống spam: tối đa 5 báo cáo/giờ cho mỗi IP — chỉ lưu SHA-256 hex của IP
// (ip_hash), không lưu IP thật. Vượt giới hạn -> 429.
// Trả: { ok: true, id }.
import { json, badRequest } from "../../lib/api.js";

const REASONS = ["sai_ma_hs", "sai_so_hieu", "sai_noi_dung", "link_hong", "khac"];
const MAX_PER_HOUR = 5;

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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
  const ma = parseInt(body && body.ma, 10);
  if (!ma) return badRequest("ma không hợp lệ");
  const reason = REASONS.includes(body.reason) ? body.reason : "khac";
  const message = String(body.message || "").trim();
  if (!message) return badRequest("Vui lòng ghi nội dung báo sai");
  if (message.length > 1000) {
    return badRequest("Nội dung báo sai tối đa 1000 ký tự");
  }
  const contact = String(body.contact || "").trim().slice(0, 200) || null;

  const doc = await db
    .prepare("SELECT ma FROM documents WHERE ma = ?")
    .bind(ma)
    .first();
  if (!doc) return json({ error: "Không tìm thấy văn bản này trong kho" }, 404, 0);

  // Chống spam theo IP (chỉ lưu hash).
  const ip =
    request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown";
  const ipHash = await sha256Hex(ip);
  const recent = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM reports " +
        "WHERE ip_hash = ? AND created_at >= datetime('now', '-1 hour')"
    )
    .bind(ipHash)
    .first();
  if (recent && recent.n >= MAX_PER_HOUR) {
    return json(
      { error: "Bạn đã gửi nhiều báo sai trong 1 giờ qua, vui lòng thử lại sau" },
      429,
      0
    );
  }

  const ins = await db
    .prepare(
      "INSERT INTO reports (ma, reason, message, contact, ip_hash) " +
        "VALUES (?, ?, ?, ?, ?)"
    )
    .bind(ma, reason, message, contact, ipHash)
    .run();
  return json({ ok: true, id: ins.meta.last_row_id }, 200, 0);
}
