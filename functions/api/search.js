// GET /api/search?q=&type=&chapter=&year=&page=&limit=
// Tìm kiếm phía máy chủ trên D1 + FTS5 (xếp hạng bm25). Ba đường đi:
//  1. Không có q: duyệt mới nhất (ngay_iso DESC).
//  2. q chỉ gồm số/chấm (1397, 3504, 3504.00.00): fast-path LIKE trên
//     so_hieu / ma_hs / ma — FTS5 tách "3504.00.00" thành 3504, 00, 00
//     nên không dùng MATCH cho dạng này.
//  3. Còn lại: FTS5 MATCH (không dấu, prefix, bm25) trên docs_fts.
// Bộ lọc: type=loai, chapter=2 chữ số (hoặc 'khong-co-ma'), year=2024...
// Trả: { total, page, limit, results: [{ma, so_hieu, ngay, loai, mat_hang,
//        ma_hs, trich_yeu}], did_you_mean?: string } — did_you_mean chỉ
// có khi truy vấn gõ sai được sửa thành truy vấn khác mà thật sự trả
// kết quả (xem lib/did-you-mean.js); frontend hiện ở trang 0 kết quả
// ("Ý bạn là: ...") và đầu danh sách ("Có phải bạn muốn tìm: ...").
import {
  json,
  badRequest,
  parsePage,
  ftsQuery,
  isDigitsOnly,
  isHsLike,
} from "../../lib/api.js";
import { suggestCorrection } from "../../lib/did-you-mean.js";

const COLS =
  "d.ma, d.so_hieu, d.ngay, d.loai, d.mat_hang, d.ma_hs, d.trich_yeu";

export async function onRequestGet({ request, env }) {
  const db = env.DB;
  if (!db) {
    return json({ error: 'D1 binding "DB" chưa được cấu hình' }, 500, 0);
  }
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  const type = url.searchParams.get("type") || "";
  const chapter = url.searchParams.get("chapter") || "";
  const year = url.searchParams.get("year") || "";
  const { page, limit, offset } = parsePage(url);

  const filters = [];
  const args = [];
  if (type) {
    filters.push("d.loai = ?");
    args.push(type);
  }
  if (chapter === "khong-co-ma") {
    filters.push("(d.chuong IS NULL OR d.chuong = '')");
  } else if (chapter) {
    filters.push("d.chuong = ?");
    args.push(chapter);
  }
  if (year) {
    filters.push("d.nam = ?");
    args.push(parseInt(year, 10));
  }
  const where = filters.length ? " AND " + filters.join(" AND ") : "";

  try {
    if (!q) {
      const total = await db
        .prepare(`SELECT COUNT(*) AS n FROM documents d WHERE 1 = 1${where}`)
        .bind(...args)
        .first("n");
      const res = await db
        .prepare(
          `SELECT ${COLS} FROM documents d WHERE 1 = 1${where} ` +
            `ORDER BY d.ngay_iso DESC, d.ma DESC LIMIT ? OFFSET ?`
        )
        .bind(...args, limit, offset)
        .all();
      return json({ total: total ?? 0, page, limit, results: res.results || [] });
    }

    if (isDigitsOnly(q) || isHsLike(q)) {
      const like = q.replace(/\s+/g, "");
      const digits = isDigitsOnly(q);
      const cond =
        `(d.so_hieu LIKE '%' || ? || '%' OR d.ma_hs LIKE ? || '%'` +
        (digits ? " OR d.ma = ?" : "") +
        ")";
      const cargs = digits ? [like, like, parseInt(like, 10)] : [like, like];
      const total = await db
        .prepare(`SELECT COUNT(*) AS n FROM documents d WHERE ${cond}${where}`)
        .bind(...cargs, ...args)
        .first("n");
      const res = await db
        .prepare(
          `SELECT ${COLS} FROM documents d WHERE ${cond}${where} ` +
            `ORDER BY d.ngay_iso DESC, d.ma DESC LIMIT ? OFFSET ?`
        )
        .bind(...cargs, ...args, limit, offset)
        .all();
      return json({ total: total ?? 0, page, limit, results: res.results || [] });
    }

    const match = ftsQuery(q);
    if (!match) return badRequest("Từ khóa quá ngắn");
    const total = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM docs_fts JOIN documents d ON d.ma = docs_fts.rowid ` +
          `WHERE docs_fts MATCH ?${where}`
      )
      .bind(match, ...args)
      .first("n");
    const res = await db
      .prepare(
        `SELECT ${COLS}, bm25(docs_fts) AS rank FROM docs_fts ` +
          `JOIN documents d ON d.ma = docs_fts.rowid ` +
          `WHERE docs_fts MATCH ?${where} ORDER BY rank LIMIT ? OFFSET ?`
      )
      .bind(match, ...args, limit, offset)
      .all();
    // Gợi ý sửa lỗi gõ (nếu có): chỉ khi truy vấn sửa khác gốc VÀ thật
    // sự trả kết quả với cùng bộ lọc; lỗi ở đây không làm hỏng tìm kiếm.
    const suggestion = await suggestCorrection(db, q, where, args);
    return json({
      total: total ?? 0,
      page,
      limit,
      results: res.results || [],
      ...(suggestion ? { did_you_mean: suggestion } : {}),
    });
  } catch (e) {
    // vd: MATCH lỗi cú pháp với từ khóa lạ — không để lộ chi tiết SQL.
    return json({ error: "Không tìm được với từ khóa này" }, 400, 0);
  }
}
