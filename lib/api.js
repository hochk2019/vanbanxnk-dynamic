// Helpers dùng chung cho các Pages Functions (functions/api/*).
// Không chứa logic nghiệp vụ riêng của endpoint nào — chỉ tiện ích an toàn.

// Trả JSON + cache ngắn ở edge (tìm kiếm thay đổi theo lần nhập kho mới).
export function json(data, status = 200, cacheSeconds = 60) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheSeconds}`,
    },
  });
}

export function badRequest(msg) {
  return json({ error: msg }, 400, 0);
}

// ?page=&limit= — giới hạn 1..50, mặc định 20 (đủ cho 1 màn hình kết quả).
export function parsePage(url) {
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get("limit") || "20", 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
}

// Fast-path định danh (bản tĩnh cũng ưu tiên tuyệt đối các dạng này):
// "1397" -> số hiệu / MA, "3504.00.00" / "3504" -> mã HS.
export function isDigitsOnly(q) {
  return /^[0-9]+$/.test(q);
}
export function isHsLike(q) {
  return /^[0-9][0-9.\s]*$/.test(q);
}

// Dựng biểu thức FTS5 MATCH an toàn từ từ khóa người dùng.
// Mọi token được quote "..." + hậu tố prefix *, nối bằng AND — nên các toán
// tử FTS5 (AND/OR/NOT/NEAR, dấu ") trong input không bao giờ thành cú pháp.
// Token < 2 ký tự bị bỏ (trừ khi là số — đã đi fast-path ở trên).
// Tokenizer của bảng docs_fts là 'unicode61 remove_diacritics 2' nên từ
// khóa không dấu ("vai") vẫn khớp "vải", "thep" khớp "thép".
export function ftsQuery(q) {
  const tokens = String(q || "")
    .split(/[^0-9A-Za-zÀ-ỹ_]+/)
    .filter((t) => t.length >= 2);
  if (!tokens.length) return null;
  return tokens.map((t) => '"' + t.replace(/"/g, '""') + '"*').join(" AND ");
}

// Thoát ký tự đặc biệt cho LIKE (%, _, \).
export function likeEsc(s) {
  return String(s).replace(/[\\%_]/g, (m) => "\\" + m);
}

export function loaiLabel(loai) {
  return (
    {
      phan_tich_phan_loai: "Phân tích phân loại",
      xac_dinh_truoc_ma_so: "Xác định trước mã số",
      khac: "Văn bản khác",
    }[loai] || "Văn bản khác"
  );
}
