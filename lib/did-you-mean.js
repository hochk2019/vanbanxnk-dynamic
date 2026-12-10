// "Ý bạn là" (did-you-mean) — port từ bản tĩnh (khaithuehq-site/app.js,
// buildVocab / edits1 / correctToken / didYouMean) sang site động.
//
// Khác bản tĩnh ở 1 điểm bắt buộc: bản tĩnh tìm ngay trên trình duyệt nên
// gợi ý nào cũng bấm ra kết quả; ở đây gợi ý chỉ được trả về khi truy vấn
// đã sửa thật sự trả kết quả trên D1 (cùng bộ lọc type/chapter/year),
// nên suggestCorrection() chạy thêm 1 COUNT FTS để kiểm chứng trước khi
// trả. Không có gợi ý nào dẫn tới 0 kết quả.
//
// Từ vựng: từ trong kho (mat_hang + trich_yeu + sec2 — tên hàng + tóm tắt),
// kèm tần suất, chuẩn hóa không dấu. KHÔNG cần bảng từ vựng mới: từ vựng
// suy ra từ bảng documents mỗi khi cache hết hạn (TTL 1 giờ), nên cron
// đồng bộ hằng ngày làm mới từ vựng tự động theo dữ liệu mới; schema
// bảng documents không đổi. scripts/build_import_sql.py không cần sửa.
import { ftsQuery, isDigitsOnly, isHsLike } from "./api.js";

// Chuẩn hóa tiếng Việt: bỏ dấu, thường hóa, bỏ dấu câu — giống norm()
// của bản tĩnh (NFD tách dấu tổ hợp; đ/Đ xử lý riêng).
export function normText(s) {
  return String(s == null ? "" : s)
    .normalize("NFC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Dựng từ vựng { từ: tần suất } từ các dòng documents. Chỉ giữ từ dài
// từ 3 ký tự, không chứa chữ số (mã HS / số hiệu / mác thép như sus304
// không bao giờ là mục tiêu sửa).
export function buildVocab(rows) {
  const vocab = {};
  for (const row of rows || []) {
    for (const col of ["mat_hang", "trich_yeu", "sec2"]) {
      const words = normText(row ? row[col] : "").split(" ").filter(Boolean);
      for (const w of words) {
        if (w.length < 3 || /\d/.test(w)) continue;
        vocab[w] = (vocab[w] || 0) + 1;
      }
    }
  }
  return vocab;
}

const _ALPHA = "abcdefghijklmnopqrstuvwxyz";

// Mọi biến thể 1 lần sửa: xóa / đổi chỗ / thay / chèn 1 ký tự.
export function edits1(word) {
  const out = {};
  let i, c;
  for (i = 0; i < word.length; i++) out[word.slice(0, i) + word.slice(i + 1)] = true;
  for (i = 0; i < word.length - 1; i++)
    out[word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2)] = true;
  for (i = 0; i < word.length; i++)
    for (c = 0; c < _ALPHA.length; c++)
      out[word.slice(0, i) + _ALPHA[c] + word.slice(i + 1)] = true;
  for (i = 0; i <= word.length; i++)
    for (c = 0; c < _ALPHA.length; c++)
      out[word.slice(0, i) + _ALPHA[c] + word.slice(i)] = true;
  return Object.keys(out);
}

// Sửa 1 token theo kiểu Peter Norvig: thử 1 lần sửa, ưu tiên từ có tần
// suất cao nhất; từ dài từ 6 ký tự trở lên được thử 2 lần sửa qua nhánh
// xóa, dừng sớm khi tần suất >= 3. Trả null khi không nên sửa.
export function correctToken(tok, vocab) {
  // Bỏ qua token chứa chữ số (mã HS, số hiệu, mã thép như sus304):
  // "sửa" chúng dễ đổi sang một mã khác hẳn (sus304 → sus201).
  if (vocab[tok] || tok.length < 3 || /\d/.test(tok)) return null;
  let best = null, bestF = 0, i, j;
  const c1 = edits1(tok);
  for (i = 0; i < c1.length; i++) {
    if (vocab[c1[i]] && vocab[c1[i]] > bestF) { bestF = vocab[c1[i]]; best = c1[i]; }
  }
  if (best) return best;
  if (tok.length >= 6) { // thử 2 lần sửa, chỉ qua nhánh xóa (lỗi thiếu chữ)
    for (i = 0; i < tok.length; i++) {
      const del = tok.slice(0, i) + tok.slice(i + 1);
      const c2 = edits1(del);
      for (j = 0; j < c2.length; j++) {
        if (vocab[c2[j]] && vocab[c2[j]] > bestF) { bestF = vocab[c2[j]]; best = c2[j]; }
      }
      if (bestF >= 3) break; // đủ tin thì dừng sớm
    }
  }
  return best;
}

// Trả về truy vấn đã sửa (chuẩn hóa không dấu), hoặc null nếu không có
// gợi ý sửa đáng tin.
export function didYouMean(query, vocab) {
  const toks = normText(query).split(" ").filter(Boolean);
  if (!toks.length) return null;
  const fixed = toks.map(function (t) { return correctToken(t, vocab) || t; });
  const out = fixed.join(" ");
  return out !== normText(query) ? out : null;
}

// Cache từ vựng theo isolate: Workers giữ global giữa các request ấm nên
// lần tìm đầu sau deploy / hết TTL mới quét lại bảng documents (1.180
// dòng, chỉ 3 cột text). TTL 1 giờ: kho mới nhập là có từ mới.
let _vocabCache = null; // { vocab, at }
const VOCAB_TTL_MS = 3600 * 1000;
export async function getVocab(db) {
  const now = Date.now();
  if (_vocabCache && now - _vocabCache.at < VOCAB_TTL_MS) return _vocabCache.vocab;
  const res = await db
    .prepare("SELECT mat_hang, trich_yeu, sec2 FROM documents")
    .all();
  const vocab = buildVocab(res.results || []);
  _vocabCache = { vocab, at: now };
  return vocab;
}
export function resetVocabCache() { _vocabCache = null; }

// Trả về truy vấn đã sửa nếu khác gốc VÀ thật sự trả kết quả (COUNT FTS
// với cùng bộ lọc của /api/search), ngược lại null. `where`/`args` là
// mảnh WHERE + tham số bộ lọc đã dựng sẵn trong search.js.
// Không bao giờ ném lỗi: DB lỗi thì trả null để tìm kiếm chính vẫn chạy.
export async function suggestCorrection(db, q, where, args) {
  try {
    const query = String(q || "").trim();
    if (!query) return null;
    // Fast-path số / mã HS không bao giờ cần gợi ý sửa chính tả.
    if (isDigitsOnly(query) || isHsLike(query)) return null;
    const vocab = await getVocab(db);
    const corrected = didYouMean(query, vocab);
    if (!corrected) return null;
    const match = ftsQuery(corrected);
    if (!match) return null;
    const n = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM docs_fts JOIN documents d ON d.ma = docs_fts.rowid " +
          "WHERE docs_fts MATCH ?" + (where || "")
      )
      .bind(match, ...(args || []))
      .first("n");
    return n > 0 ? corrected : null;
  } catch (e) {
    return null;
  }
}
