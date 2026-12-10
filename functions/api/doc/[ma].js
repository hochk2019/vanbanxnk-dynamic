// GET /api/doc/:ma — chi tiết 1 văn bản + 5 bài liên quan.
// Trả toàn bộ cột documents (đã tách sẵn sec1/sec2/sec3/other/coquan/... lúc
// nhập kho) + related: [{ma, so_hieu, ngay, ma_hs, mat_hang}].
// Liên quan: cùng chương HS (cùng 4 chữ số đầu của mã HS xếp trước), rồi
// cùng loại văn bản, mới nhất trước — giống relatedDocs() của bản tĩnh.
import { json } from "../../../lib/api.js";

export async function onRequestGet({ params, env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const ma = parseInt(params.ma, 10);
  if (!ma) return json({ error: "ma không hợp lệ" }, 400, 0);

  const doc = await db
    .prepare("SELECT * FROM documents WHERE ma = ?")
    .bind(ma)
    .first();
  if (!doc) return json({ error: "Không tìm thấy văn bản này trong kho" }, 404, 0);

  // Lượt xem (bảng views, 0 nếu bài chưa từng được xem).
  const vrow = await db
    .prepare("SELECT count FROM views WHERE ma = ?")
    .bind(ma)
    .first();
  const views = (vrow && vrow.count) || 0;
  doc.views = views;

  let other = [];
  try {
    other = JSON.parse(doc.other_json || "[]");
  } catch (e) {
    other = [];
  }
  doc.other = Array.isArray(other) ? other : [];
  delete doc.other_json;

  const ch = doc.chuong || "";
  const heading = (doc.ma_hs || "").replace(/\D/g, "").slice(0, 4);
  let related = [];
  if (ch) {
    const r = await db
      .prepare(
        "SELECT ma, so_hieu, ngay, ma_hs, mat_hang FROM documents " +
          "WHERE chuong = ? AND ma != ? " +
          "ORDER BY (substr(replace(ma_hs, '.', ''), 1, 4) = ?) DESC, " +
          "ngay_iso DESC, ma DESC LIMIT 5"
      )
      .bind(ch, ma, heading)
      .all();
    related = r.results || [];
  }
  if (related.length < 5) {
    const seen = related.map((r) => r.ma);
    seen.push(ma);
    const placeholders = seen.map(() => "?").join(",");
    const r = await db
      .prepare(
        `SELECT ma, so_hieu, ngay, ma_hs, mat_hang FROM documents ` +
          `WHERE loai = ? AND ma NOT IN (${placeholders}) ` +
          `ORDER BY ngay_iso DESC, ma DESC LIMIT ?`
      )
      .bind(doc.loai, ...seen, 5 - related.length)
      .all();
    related = related.concat(r.results || []);
  }

  return json({ doc, related, views }, 200, 300);
}
