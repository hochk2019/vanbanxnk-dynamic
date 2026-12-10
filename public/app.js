/* Văn bản XNK — bản động (Cloudflare Pages + Functions + D1).
   Giao diện giữ nguyên ngôn ngữ + bố cục của bản tĩnh (Vercel);
   dữ liệu lấy qua /api/* thay vì tải sẵn data.json.
   Tìm kiếm chạy phía máy chủ (D1 FTS5, không dấu, xếp hạng bm25). */
'use strict';

var PAGE_SIZE = 20;
var state = { query: '', loai: '', chapter: '', year: '', page: 1, total: 0 };
var _stats = null;
var _searchSeq = 0;

function $(sel) { return document.querySelector(sel); }

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* Bỏ dấu 1-1 (giữ nguyên độ dài chuỗi) để highlight khớp chỉ số. */
var _diac = {'à':'a','á':'a','ả':'a','ã':'a','ạ':'a','ă':'a','ắ':'a','ằ':'a','ẳ':'a','ẵ':'a','ặ':'a','â':'a','ấ':'a','ầ':'a','ẩ':'a','ẫ':'a','ậ':'a','đ':'d','è':'e','é':'e','ẻ':'e','ẽ':'e','ẹ':'e','ê':'e','ế':'e','ề':'e','ể':'e','ễ':'e','ệ':'e','ì':'i','í':'i','ỉ':'i','ĩ':'i','ị':'i','ò':'o','ó':'o','ỏ':'o','õ':'o','ọ':'o','ô':'o','ố':'o','ồ':'o','ổ':'o','ỗ':'o','ộ':'o','ơ':'o','ớ':'o','ờ':'o','ở':'o','ỡ':'o','ợ':'o','ù':'u','ú':'u','ủ':'u','ũ':'u','ụ':'u','ư':'u','ứ':'u','ừ':'u','ử':'u','ữ':'u','ự':'u','ỳ':'y','ý':'y','ỷ':'y','ỹ':'y','ỵ':'y'};
function norm(s) {
  return String(s || '').toLowerCase().split('').map(function (c) {
    return _diac[c] || c;
  }).join('');
}

function hsDigits(hs) { return String(hs || '').replace(/\D/g, ''); }

function loaiLabel(loai) {
  return { phan_tich_phan_loai: 'Phân tích phân loại',
    xac_dinh_truoc_ma_so: 'Xác định trước mã số',
    khac: 'Văn bản khác' }[loai] || 'Văn bản khác';
}
function loaiBadge(doc) {
  return '<span class="loai-badge">' + esc(loaiLabel(doc.loai)) + '</span>';
}
function hsBadge(doc) {
  return doc.ma_hs
    ? '<span class="hs-badge">HS ' + esc(doc.ma_hs) + '</span>'
    : '<span class="hs-badge">Chưa có mã HS</span>';
}
function shortText(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function drivePreviewUrl(id) {
  return 'https://drive.google.com/file/d/' + id + '/preview';
}
function driveViewUrl(id) {
  return 'https://drive.google.com/file/d/' + id + '/view';
}
function extractDriveId(input) {
  var s = String(input || '').trim();
  var m = /\/d\/([A-Za-z0-9_-]{10,})/.exec(s) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(s);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{10,}$/.test(s)) return s;
  return '';
}
function imgTag(doc, cls) {
  var id = doc.drive_img_id || '';
  if (!id) return '';
  return '<img class="' + (cls || '') + '" src="https://drive.google.com/thumbnail?id=' +
    encodeURIComponent(id) + '&sz=w900" alt="Trang 1 văn bản ' + esc(doc.so_hieu) +
    '" loading="lazy" onerror="this.style.display=\'none\'">';
}

/* Highlight từ khóa (không phân biệt dấu) trong chuỗi gốc. */
function highlight(text, tokens) {
  var raw = String(text == null ? '' : text);
  if (!tokens || !tokens.length) return esc(raw);
  var stripped = norm(raw);
  var marks = [];
  tokens.forEach(function (tok) {
    var t = norm(tok);
    if (t.length < 2) return;
    var from = 0, idx;
    while ((idx = stripped.indexOf(t, from)) !== -1) {
      marks.push([idx, idx + t.length]);
      from = idx + t.length;
    }
  });
  if (!marks.length) return esc(raw);
  marks.sort(function (a, b) { return a[0] - b[0]; });
  var merged = [marks[0]];
  for (var i = 1; i < marks.length; i++) {
    var last = merged[merged.length - 1];
    if (marks[i][0] <= last[1]) last[1] = Math.max(last[1], marks[i][1]);
    else merged.push(marks[i]);
  }
  var out = '', pos = 0;
  merged.forEach(function (pair) {
    out += esc(raw.slice(pos, pair[0])) + '<mark>' + esc(raw.slice(pair[0], pair[1])) + '</mark>';
    pos = pair[1];
  });
  return out + esc(raw.slice(pos));
}
function currentTokens() {
  return String(state.query || '').split(/[^0-9A-Za-zÀ-ỹ_]+/).filter(function (t) {
    return t.length >= 2;
  });
}

function apiGet(path) {
  return fetch(path).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
}
function searchParams(page) {
  var p = new URLSearchParams();
  if (state.query) p.set('q', state.query);
  if (state.loai) p.set('type', state.loai);
  if (state.chapter) p.set('chapter', state.chapter);
  if (state.year) p.set('year', state.year);
  p.set('page', String(page || 1));
  p.set('limit', String(PAGE_SIZE));
  return p.toString();
}

/* ================= Danh sách kết quả ================= */

function cardHtml(d) {
  var tokens = currentTokens();
  return '<article class="card">' +
    '<h3><a href="#/bai/' + d.ma + '">' + esc(d.so_hieu) + '</a></h3>' +
    '<p class="sub">' + esc(d.ngay || '') + ' · ' + loaiBadge(d) + ' ' + hsBadge(d) + '</p>' +
    '<p>' + highlight(shortText(d.mat_hang || d.trich_yeu, 200), tokens) + '</p>' +
    '</article>';
}

function renderList(append) {
  var seq = ++_searchSeq;
  var page = append ? state.page + 1 : 1;
  var info = $('#resultInfo');
  if (!append) info.textContent = 'Đang tìm…';
  apiGet('/api/search?' + searchParams(page)).then(function (data) {
    if (seq !== _searchSeq) return; // lượt gõ mới hơn đã tới, bỏ kết quả cũ
    state.page = data.page;
    state.total = data.total;
    var view = $('#view');
    var html = data.results.map(cardHtml).join('');
    if (append) {
      var old = view.querySelector('.load-more');
      if (old) old.remove();
      view.insertAdjacentHTML('beforeend', html);
    } else {
      // "Ý bạn là" (port từ bản tĩnh): API chỉ trả did_you_mean khi truy
      // vấn sửa khác gốc VÀ thật sự trả kết quả — bấm là tìm lại ngay.
      // 0 kết quả: "Ý bạn là: ..."; có kết quả: "Có phải bạn muốn tìm: ...".
      var dymHtml = data.did_you_mean
        ? '<p class="did-you-mean">' + (data.results.length ? 'Có phải bạn muốn tìm: ' : 'Ý bạn là: ') +
          '<button type="button" class="dym-btn" data-q="' + esc(data.did_you_mean) + '">' +
          esc(data.did_you_mean) + '</button>?</p>'
        : '';
      view.innerHTML = dymHtml + (html || '<p class="empty">Không tìm thấy văn bản nào phù hợp. ' +
        'Thử bỏ dấu, gõ mã HS dở dang (vd: 3504) hoặc số hiệu (vd: 1397).</p>');
      view.querySelectorAll('.dym-btn').forEach(function (b) {
        b.addEventListener('click', function () {
          var q = $('#q');
          q.value = b.getAttribute('data-q');
          state.query = b.getAttribute('data-q');
          hideSuggest();
          renderList(false);
        });
      });
    }
    var shown = view.querySelectorAll('.card').length;
    info.textContent = data.total
      ? 'Tìm thấy ' + data.total + ' văn bản' + (shown < data.total ? ' (đang hiện ' + shown + ')' : '') + '.'
      : 'Không tìm thấy văn bản nào.';
    if (shown < data.total) {
      view.insertAdjacentHTML('beforeend',
        '<button type="button" class="load-more" id="moreBtn">Xem thêm (' +
        (data.total - shown) + ' văn bản nữa)</button>');
      $('#moreBtn').addEventListener('click', function () { renderList(true); });
    }
    if (!append) syncUrlQuery();
    renderPopular();
  }).catch(function () {
    if (!append) {
      $('#view').innerHTML = '<p class="empty">Không tải được dữ liệu, thử tải lại trang.</p>';
      info.textContent = 'Lỗi kết nối tới máy chủ tìm kiếm.';
    }
  });
}

function syncUrlQuery() {
  var base = location.pathname + location.hash.split('?')[0];
  var q = state.query ? '?q=' + encodeURIComponent(state.query) : '';
  try { history.replaceState(null, '', base + q); } catch (e) { /* bỏ qua */ }
}

/* ================= Xem nhiều nhất ================= */

// Chỉ hiện ở trang chính khi chưa tìm/lọc gì; các trang khác hoặc đang
// tìm/lọc thì ẩn. Dữ liệu tải 1 lần/phiên (danh sách xem nhiều ít đổi).
var _popularLoaded = false;
function homeHasNoFilter() {
  var h = location.hash || '#/';
  if (h !== '#/' && h !== '') return false;
  return !state.query && !state.loai && !state.chapter && !state.year;
}
function renderPopular() {
  var sec = $('#popular');
  if (!sec) return;
  if (!homeHasNoFilter()) { sec.hidden = true; return; }
  sec.hidden = false;
  if (_popularLoaded) return;
  _popularLoaded = true;
  apiGet('/api/popular?limit=10').then(function (data) {
    var list = data.popular || [];
    var el = $('#popularList');
    if (!el) return;
    if (!list.length) {
      el.innerHTML = '<p class="empty">Chưa có lượt xem nào được ghi nhận.</p>';
      return;
    }
    el.innerHTML = list.map(function (d, i) {
      return '<div class="popular-item"><span class="popular-rank">' + (i + 1) + '</span>' +
        '<a href="#/bai/' + d.ma + '">' + esc(d.so_hieu) + '</a>' +
        '<span class="popular-hs">' + (d.ma_hs ? 'HS ' + esc(d.ma_hs) : '') + '</span>' +
        '<span class="popular-views">👁 ' + d.views + ' lượt xem</span></div>';
    }).join('');
  }).catch(function () {
    var el = $('#popularList');
    if (el) el.innerHTML = '<p class="empty">Không tải được danh sách xem nhiều.</p>';
  });
}
function hidePopular() {
  var sec = $('#popular');
  if (sec) sec.hidden = true;
}

/* ================= Gợi ý gõ trước ================= */

var _suggTimer = null;
var _suggSeq = 0;
function hideSuggest() {
  var box = $('#suggest');
  box.hidden = true;
  box.innerHTML = '';
  $('#q').setAttribute('aria-expanded', 'false');
}
function showSuggest() {
  var q = $('#q').value.trim();
  if (q.length < 1) { hideSuggest(); return; }
  var seq = ++_suggSeq;
  apiGet('/api/suggest?q=' + encodeURIComponent(q)).then(function (data) {
    if (seq !== _suggSeq) return;
    var list = data.suggestions || [];
    var box = $('#suggest');
    if (!list.length) { hideSuggest(); return; }
    var lastKind = '';
    var html = '';
    list.forEach(function (s) {
      if (s.kind !== lastKind) {
        html += '<div class="sugg-group">' + esc(s.kind) + '</div>';
        lastKind = s.kind;
      }
      html += '<button type="button" role="option" data-text="' + esc(s.text) + '"' +
        (s.ma ? ' data-ma="' + s.ma + '"' : '') + '>' + esc(s.text) + '</button>';
    });
    box.innerHTML = html;
    box.hidden = false;
    $('#q').setAttribute('aria-expanded', 'true');
    $('#suggestStatus').textContent = list.length + ' gợi ý';
    box.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.ma) { location.hash = '#/bai/' + b.dataset.ma; hideSuggest(); return; }
        $('#q').value = b.dataset.text;
        state.query = b.dataset.text;
        hideSuggest();
        renderList(false);
      });
    });
  }).catch(function () { /* gợi ý lỗi thì im lặng, ô tìm kiếm vẫn chạy */ });
}

/* ================= Chi tiết bài ================= */

function pdfBlockHtml(doc) {
  var driveId = doc.drive_pdf_id || '';
  var html = '<div class="pdf-block"><h2>Xem PDF gốc</h2>';
  if (driveId) {
    html += '<iframe src="' + drivePreviewUrl(driveId) + '" title="PDF ' + esc(doc.so_hieu) +
      '" trên Google Drive" loading="lazy" allowfullscreen></iframe>' +
      '<div class="pdf-links"><a class="btn ghost" href="' + driveViewUrl(driveId) +
      '" target="_blank" rel="noopener">Mở trên Google Drive</a>';
    if (doc.detail_url) {
      html += '<a class="btn ghost" href="' + esc(doc.detail_url) +
        '" target="_blank" rel="noopener">Xem bản gốc customs.gov.vn</a>';
    }
    html += '</div><p class="pdf-note">PDF lưu trên Google Drive của Văn bản XNK. ' +
      'Nếu khung xem báo quá tải lượt xem, dùng link dự phòng bên trên.</p>';
  } else if (doc.pdf_url) {
    var gview = 'https://docs.google.com/gview?url=' + encodeURIComponent(doc.pdf_url) + '&embedded=true';
    html += '<iframe src="' + gview + '" title="PDF ' + esc(doc.so_hieu) +
      '" loading="lazy" allowfullscreen></iframe>' +
      '<div class="pdf-links"><a class="btn ghost" href="' + esc(doc.pdf_url) +
      '" target="_blank" rel="noopener">Tải / mở PDF gốc</a>';
    if (doc.detail_url) {
      html += '<a class="btn ghost" href="' + esc(doc.detail_url) +
        '" target="_blank" rel="noopener">Xem bản gốc customs.gov.vn</a>';
    }
    html += '</div><p class="pdf-note">Đang xem qua Google Docs Viewer từ file gốc của hải quan.</p>' +
      '<div class="drive-paste"><label for="driveInput"><b>Có file PDF này trên Google Drive?</b> ' +
      'Dán link chia sẻ “Anyone with the link” vào đây để nhúng trình xem Drive:</label>' +
      '<input id="driveInput" type="url" placeholder="https://drive.google.com/file/d/…/view">' +
      '<button type="button" class="btn" id="driveBtn">Nhúng từ Drive</button></div>';
  } else if (doc.detail_url) {
    html += '<p>Chưa có file PDF đính kèm cho văn bản này.</p>' +
      '<p><a class="btn ghost" href="' + esc(doc.detail_url) +
      '" target="_blank" rel="noopener">Xem bản gốc customs.gov.vn</a></p>';
  }
  html += '</div>';
  return html;
}

function renderDetail(ma) {
  var view = $('#view');
  view.innerHTML = '<p class="empty">Đang tải văn bản…</p>';
  apiGet('/api/doc/' + encodeURIComponent(ma)).then(function (data) {
    var doc = data.doc;
    var sub = [];
    if (doc.coquan) sub.push(esc(doc.coquan));
    if (doc.so_kqpt) sub.push('Số KQPT: ' + esc(doc.so_kqpt));
    if (doc.don) sub.push('Đơn đề nghị số ' + esc(doc.don));
    var html = '<a class="back-link" href="#/">← Về danh sách</a>' +
      '<article class="article">' +
      '<h1>' + esc(doc.so_hieu) + '</h1>' +
      '<p class="sub">' + esc(doc.ngay || '') + ' · ' + loaiBadge(doc) + ' ' + hsBadge(doc) +
      (sub.length ? '<br>' + sub.join(' · ') : '') + '</p>' +
      '<p class="view-count">👁 <span id="viewCount">' + (data.views || 0) + '</span> lượt xem</p>' +
      '<h2>1. Tên hàng theo khai báo</h2><p>' + esc(doc.sec1 || '—') + '</p>' +
      '<h2>2. Tóm tắt mô tả</h2><p>' + esc(doc.sec2 || '—') + '</p>' +
      '<h2>3. Kết quả</h2><p class="hs-result">' + esc(doc.sec3 || '—') + '</p>';
    if (doc.other && doc.other.length) {
      html += '<h2>Thông tin khác</h2><ul class="other">' +
        doc.other.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
    }
    var img = imgTag(doc);
    if (img) {
      html += '<figure>' + img +
        '<figcaption>Trang 1 của văn bản ' + esc(doc.so_hieu) + '</figcaption></figure>';
    }
    html += pdfBlockHtml(doc) +
      '<div class="actions">' +
      '<button type="button" class="btn" id="copyBtn">Sao chép link bài</button>' +
      (doc.post_url ? '<a class="btn ghost" href="' + esc(doc.post_url) +
        '" target="_blank" rel="noopener">Xem bài đã đăng trên Facebook</a>' : '') +
      '<span class="spacer"></span>' +
      '<button type="button" class="btn ghost" id="reportBtn">Báo sai nội dung</button>' +
      '</div>' +
      '<div class="report-form" id="reportForm" hidden>' +
      '<h2>Báo sai nội dung</h2>' +
      '<p class="form-note">Thấy mã HS, số hiệu hay nội dung chưa đúng? Ghi lại giúp Trang, Trang sẽ kiểm tra và sửa.</p>' +
      '<label for="reportReason">Vấn đề gặp phải</label>' +
      '<select id="reportReason">' +
      '<option value="sai_ma_hs">Sai mã HS</option>' +
      '<option value="sai_so_hieu">Sai số hiệu văn bản</option>' +
      '<option value="sai_noi_dung">Sai nội dung (tên hàng / mô tả / kết quả)</option>' +
      '<option value="link_hong">Link hỏng (PDF / link gốc)</option>' +
      '<option value="khac" selected>Vấn đề khác</option>' +
      '</select>' +
      '<label for="reportText">Nội dung báo sai</label>' +
      '<textarea id="reportText" rows="4" maxlength="1000" placeholder="Ví dụ: mã HS đúng phải là 3504.00.00, trong bài đang ghi 3504.00.90…"></textarea>' +
      '<label for="reportContact">Liên hệ của bạn (tùy chọn)</label>' +
      '<input id="reportContact" type="text" placeholder="Email hoặc số điện thoại — để Trang báo lại khi đã sửa">' +
      '<button type="button" class="btn" id="reportSubmit">Gửi báo sai</button>' +
      '<p class="form-msg" id="reportStatus" role="status"></p>' +
      '<p class="form-note">hoặc nhắn qua <a href="https://m.me/tiepvanhoangkim1" target="_blank" rel="noopener">Messenger Trang Văn bản XNK</a>.</p>' +
      '</div></article>';

    if (data.related && data.related.length) {
      html += '<section class="related"><h2>Bài liên quan</h2>' +
        data.related.map(function (r) {
          return '<article class="card"><h3><a href="#/bai/' + r.ma + '">' + esc(r.so_hieu) +
            '</a></h3><p class="sub">' + esc(r.ngay || '') + ' · ' + hsBadge(r) + '</p><p>' +
            esc(shortText(r.mat_hang || '', 140)) + '</p></article>';
        }).join('') + '</section>';
    }
    view.innerHTML = html;

    var copyBtn = $('#copyBtn');
    if (copyBtn) copyBtn.addEventListener('click', function () {
      var url = location.href.split('#')[0] + '#/bai/' + doc.ma;
      function done() { copyBtn.textContent = 'Đã sao chép link!'; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, function () {
          window.prompt('Sao chép link bài:', url);
        });
      } else window.prompt('Sao chép link bài:', url);
    });
    var driveBtn = $('#driveBtn');
    if (driveBtn) driveBtn.addEventListener('click', function () {
      var id = extractDriveId($('#driveInput').value);
      if (!id) { window.alert('Link Drive chưa đúng. Dán link dạng drive.google.com/file/d/…/view'); return; }
      var block = document.querySelector('.pdf-block');
      if (block) {
        block.innerHTML = '<h2>Xem PDF gốc</h2>' +
          '<iframe src="' + drivePreviewUrl(id) + '" title="PDF ' + esc(doc.so_hieu) +
          '" trên Google Drive" loading="lazy" allowfullscreen></iframe>' +
          '<div class="pdf-links"><a class="btn ghost" href="' + driveViewUrl(id) +
          '" target="_blank" rel="noopener">Mở trên Google Drive</a></div>' +
          '<p class="pdf-note">Đã nhúng trình xem Drive cho phiên xem này (chưa lưu vào kho).</p>';
      }
    });
    // Ghi 1 lượt xem cho bài này, 1 lần/phiên duyệt web (sessionStorage).
    try {
      var vk = 'vbxnk_viewed_' + doc.ma;
      if (!sessionStorage.getItem(vk)) {
        sessionStorage.setItem(vk, '1');
        fetch('/api/view', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ma: doc.ma })
        }).then(function (r) { return r.json(); }).then(function (v) {
          if (v && typeof v.count === 'number') {
            var vc = $('#viewCount');
            if (vc) vc.textContent = v.count;
          }
        }).catch(function () { /* đếm lỗi thì im lặng */ });
      }
    } catch (e) { /* sessionStorage không dùng được thì bỏ qua */ }

    // Form "Báo sai": mở/đóng + gửi về /api/report.
    var reportBtn = $('#reportBtn');
    var reportForm = $('#reportForm');
    if (reportBtn && reportForm) {
      reportBtn.addEventListener('click', function () {
        reportForm.hidden = !reportForm.hidden;
        if (!reportForm.hidden) {
          var t = $('#reportText');
          if (t) t.focus();
        }
      });
    }
    var reportSubmit = $('#reportSubmit');
    if (reportSubmit) reportSubmit.addEventListener('click', function () {
      var msgEl = $('#reportText');
      var statusEl = $('#reportStatus');
      var msg = msgEl ? msgEl.value.trim() : '';
      if (!msg) {
        if (statusEl) statusEl.textContent = 'Vui lòng ghi nội dung báo sai.';
        return;
      }
      reportSubmit.disabled = true;
      if (statusEl) statusEl.textContent = 'Đang gửi…';
      fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ma: doc.ma,
          reason: $('#reportReason').value,
          message: msg,
          contact: ($('#reportContact').value || '').trim()
        })
      }).then(function (r) {
        return r.json().then(function (d) { return { ok: r.ok, data: d }; });
      }).then(function (res) {
        if (res.ok) {
          if (statusEl) statusEl.textContent = 'Đã gửi báo sai, cảm ơn bạn!';
          if (msgEl) msgEl.value = '';
          var cEl = $('#reportContact');
          if (cEl) cEl.value = '';
        } else {
          if (statusEl) statusEl.textContent = (res.data && res.data.error) || 'Gửi chưa được, thử lại sau.';
          reportSubmit.disabled = false;
        }
      }).catch(function () {
        if (statusEl) statusEl.textContent = 'Lỗi kết nối, thử lại sau.';
        reportSubmit.disabled = false;
      });
    });

    updateMeta(doc);
    window.scrollTo(0, 0);
  }).catch(function () {
    view.innerHTML = '<p class="empty">Không tìm thấy văn bản này trong kho.</p>' +
      '<p><a href="#/">← Về trang chính</a></p>';
    updateMeta(null);
  });
}

/* ================= Duyệt theo chương ================= */

function renderChapters() {
  var view = $('#view');
  $('#resultInfo').textContent = 'Chọn một chương HS để xem các văn bản trong chương đó.';
  apiGet('/api/chapters').then(function (data) {
    var html = '<div class="chapter-grid">' +
      data.chapters.map(function (c) {
        return '<a class="chapter-card" href="#/chuong/' + c.chapter + '"><b>Chương ' + c.chapter +
          '</b><span>' + c.count + ' văn bản</span></a>';
      }).join('');
    if (data.no_hs) {
      html += '<a class="chapter-card" href="#/chuong/khong-co-ma"><b>Chưa có mã HS</b><span>' +
        data.no_hs + ' văn bản</span></a>';
    }
    view.innerHTML = html + '</div>';
    updateMeta(null);
  }).catch(function () {
    view.innerHTML = '<p class="empty">Không tải được danh sách chương, thử tải lại trang.</p>';
  });
}

/* ================= Meta / định tuyến / khởi động ================= */

function updateMeta(doc) {
  var titleEl = document.querySelector('title');
  var desc = document.querySelector('meta[name="description"]');
  var ogT = document.querySelector('meta[property="og:title"]');
  var ogD = document.querySelector('meta[property="og:description"]');
  var ogU = document.querySelector('meta[property="og:url"]');
  var baseTitle = 'Văn bản XNK — Kết quả phân tích phân loại';
  if (!doc) {
    if (titleEl) titleEl.textContent = baseTitle;
    if (desc) desc.setAttribute('content',
      'Tra cứu kết quả phân tích phân loại và xác định trước mã số hải quan — kho Văn bản XNK.');
    if (ogT) ogT.setAttribute('content', baseTitle);
    if (ogD) ogD.setAttribute('content',
      'Tra cứu kết quả phân tích phân loại và xác định trước mã số hải quan — kho Văn bản XNK.');
    if (ogU) ogU.setAttribute('content', location.href.split('#')[0]);
    return;
  }
  var short = shortText(doc.mat_hang || doc.trich_yeu, 90);
  var t = doc.so_hieu + (doc.ma_hs ? ' — HS ' + doc.ma_hs : '') + ' | Văn bản XNK';
  var d = doc.so_hieu + (doc.ma_hs ? ' — mã HS ' + doc.ma_hs : '') + '. ' + short;
  if (titleEl) titleEl.textContent = t;
  if (desc) desc.setAttribute('content', d);
  if (ogT) ogT.setAttribute('content', t);
  if (ogD) ogD.setAttribute('content', d);
  if (ogU) ogU.setAttribute('content', location.href.split('#')[0] + '#/bai/' + doc.ma);
}

function syncFilterControls() {
  var fl = $('#fLoai'); if (fl) fl.value = state.loai;
  var fc = $('#fChuong'); if (fc) fc.value = state.chapter;
  var fy = $('#fNam'); if (fy) fy.value = state.year;
}

function route() {
  var h = location.hash || '#/';
  var m = /^#\/bai\/(\d+)/.exec(h);
  if (m) { hidePopular(); renderDetail(m[1]); return; }
  var c = /^#\/chuong\/([0-9]{2}|khong-co-ma)/.exec(h);
  if (c) {
    hidePopular();
    state.chapter = c[1];
    state.query = '';
    var q = $('#q'); if (q) q.value = '';
    syncFilterControls();
    renderList(false);
    return;
  }
  if (h === '#/chuong') { hidePopular(); renderChapters(); return; }
  state.chapter = '';
  syncFilterControls();
  renderList(false);
}

function fillFilterOptions() {
  apiGet('/api/stats').then(function (s) {
    _stats = s;
    var tc = $('#totalCount');
    if (tc) tc.textContent = s.total.toLocaleString('vi-VN');
    var ua = $('#updatedAt');
    if (ua) {
      if (s.generated_at) {
        var d = new Date(s.generated_at);
        ua.textContent = isNaN(d.getTime()) ? s.generated_at :
          d.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit' });
      } else ua.textContent = '—';
    }
    var fy = $('#fNam');
    if (fy) {
      Object.keys(s.counts_by_year || {}).sort().reverse().forEach(function (y) {
        var o = document.createElement('option');
        o.value = y; o.textContent = 'Năm ' + y + ' (' + s.counts_by_year[y] + ')';
        fy.appendChild(o);
      });
    }
  }).catch(function () {
    var tc = $('#totalCount'); if (tc) tc.textContent = '…';
  });
  apiGet('/api/chapters').then(function (data) {
    var fc = $('#fChuong');
    if (!fc) return;
    data.chapters.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c.chapter; o.textContent = 'Chương ' + c.chapter + ' (' + c.count + ')';
      fc.appendChild(o);
    });
  }).catch(function () { /* bộ lọc chương thiếu thì ô tìm kiếm vẫn chạy */ });
}

function init() {
  fillFilterOptions();

  // ?q= trong URL (link tìm kiếm chia sẻ được).
  var initQ = '';
  try { initQ = new URLSearchParams(location.search).get('q') || ''; } catch (e) { /* bỏ qua */ }
  if (initQ) {
    state.query = initQ;
    $('#q').value = initQ;
  }

  var qInput = $('#q');
  var debounced = null;
  qInput.addEventListener('input', function () {
    state.query = qInput.value.trim();
    clearTimeout(debounced);
    debounced = setTimeout(function () { renderList(false); }, 250);
    clearTimeout(_suggTimer);
    _suggTimer = setTimeout(showSuggest, 150);
  });
  qInput.addEventListener('keydown', function (e) {
    var box = $('#suggest');
    if (e.key === 'Escape') { hideSuggest(); return; }
    if (e.key === 'Enter') {
      var active = box.querySelector('button.active');
      if (active && !box.hidden) { active.click(); return; }
      hideSuggest();
      state.query = qInput.value.trim();
      renderList(false);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !box.hidden) {
      e.preventDefault();
      var btns = Array.prototype.slice.call(box.querySelectorAll('button'));
      if (!btns.length) return;
      var idx = btns.indexOf(box.querySelector('button.active'));
      idx = e.key === 'ArrowDown'
        ? (idx + 1) % btns.length
        : (idx - 1 + btns.length) % btns.length;
      btns.forEach(function (b) { b.classList.remove('active'); });
      btns[idx].classList.add('active');
    }
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('.search-box')) hideSuggest();
  });

  document.querySelectorAll('.chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      qInput.value = chip.dataset.q;
      state.query = chip.dataset.q;
      hideSuggest();
      renderList(false);
    });
  });

  $('#fLoai').addEventListener('change', function (e) {
    state.loai = e.target.value; renderList(false);
  });
  $('#fChuong').addEventListener('change', function (e) {
    state.chapter = e.target.value;
    if (state.chapter) location.hash = '#/chuong/' + state.chapter;
    else renderList(false);
  });
  $('#fNam').addEventListener('change', function (e) {
    state.year = e.target.value; renderList(false);
  });
  $('#clearFilters').addEventListener('click', function () {
    state.loai = ''; state.chapter = ''; state.year = ''; state.query = '';
    qInput.value = '';
    syncFilterControls();
    renderList(false);
  });

  window.addEventListener('hashchange', route);
  route();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
