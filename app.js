// サムのポン スマホ版（試作）
// PDFも印鑑もこのスマホの中だけで扱う。サーバーには何も送らない。
import * as pdfjsLib from './lib/pdfjs/pdf.min.mjs';

const VERSION = 'v0.1.3 試作';
pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdfjs/pdf.worker.min.mjs';
const { PDFDocument, degrees } = window.PDFLib;

const $ = (id) => document.getElementById(id);
const MM = 72 / 25.4; // 1mm = pt
const LOCK_AFTER_MS = 5 * 60 * 1000;

// ------------------------------------------------ 保存（IndexedDB）
const db = {
  _p: null,
  open() {
    return this._p ||= new Promise((ok, ng) => {
      const r = indexedDB.open('sampon-mobile', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ng(r.error);
    });
  },
  async get(k) { const d = await this.open(); return new Promise((ok, ng) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => ok(q.result); q.onerror = () => ng(q.error); }); },
  async set(k, v) { const d = await this.open(); return new Promise((ok, ng) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => ng(t.error); }); },
};

const TEST_SEAL = { test: true, top: 'テスト', name: '見本', dir: 'h', useTop: true, useDate: true, useName: true };
const S = {
  seal: TEST_SEAL, sizeMm: 18,
  pdf: null, bytes: null, name: '', page: 1, pages: 0, rot: {}, zoom: 1,
  stamps: [], vp: null, out: null, holding: false,
  screen: 'scrHome', lockedFrom: null, hiddenAt: 0,
};

// ------------------------------------------------ 画面
function show(id) {
  for (const s of document.querySelectorAll('.scr')) s.hidden = s.id !== id;
  if (id !== 'scrLock') S.screen = id;
}
let toastT;
function toast(msg, ms = 2200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }
const busy = (on) => ($('busy').hidden = !on);

// ------------------------------------------------ 印影
function sealCanvas(px = 600, date = new Date()) {
  const c = document.createElement('canvas'); c.width = c.height = px;
  const g = c.getContext('2d');
  const W = px, C = W / 2, k = px / 300, r = W / 2 - 8 * k, red = '#d0101b';
  g.strokeStyle = red; g.fillStyle = red; g.lineWidth = 9 * k;
  g.beginPath(); g.arc(C, C, r, 0, Math.PI * 2); g.stroke();
  const s = S.seal, items = [];
  const yy = String(date.getFullYear()).slice(2), mm = String(date.getMonth() + 1).padStart(2, '0'), dd = String(date.getDate()).padStart(2, '0');
  if (s.useTop && s.top) items.push({ kind: 'top', text: s.top });
  if (s.useDate) items.push({ kind: 'date', text: `${yy}.${mm}.${dd}`, parts: [yy, mm, dd] });
  if (s.useName && s.name) items.push({ kind: 'name', text: s.name });
  const n = items.length;
  const font = (p) => `bold ${p}px "Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Noto Sans CJK JP",sans-serif`;
  const chord = (off) => 2 * Math.sqrt(Math.max(r * r - off * off, 0));
  const line = (x1, y1, x2, y2) => { g.lineWidth = 5 * k; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); };
  g.textAlign = 'center'; g.textBaseline = 'middle';
  if (n && s.dir !== 'v') {
    const L = { 1: { cuts: [], centers: [0] }, 2: { cuts: [0], centers: [-0.42, 0.42] }, 3: { cuts: [-0.36, 0.36], centers: [-0.66, 0, 0.66] } }[n];
    for (const cut of L.cuts) { const w = chord(cut * r) / 2; line(C - w, C + cut * r, C + w, C + cut * r); }
    const rowH = n === 1 ? r * 1.2 : n === 2 ? r * 0.75 : r * 0.62;
    items.forEach((it, i) => {
      const off = L.centers[i] * r, maxW = chord(Math.abs(off) + rowH * 0.3) * 0.86;
      let p = Math.floor(rowH * (n === 1 ? 0.75 : 0.72)); g.font = font(p);
      while (p > 10 && g.measureText(it.text).width > maxW) g.font = font(--p);
      g.fillText(it.text, C, C + off + (n === 3 ? (i === 0 ? 6 * k : i === 2 ? -6 * k : 0) : 0));
    });
  } else if (n) {
    const L = { 1: { cuts: [], centers: [0], colW: 1.1 }, 2: { cuts: [0], centers: [0.42, -0.42], colW: 0.72 }, 3: { cuts: [0.3, -0.3], centers: [0.62, 0, -0.62], colW: 0.52 } }[n];
    for (const cut of L.cuts) { const h = chord(cut * r) / 2; line(C + cut * r, C - h, C + cut * r, C + h); }
    items.forEach((it, i) => {
      const off = L.centers[i] * r, chars = it.kind === 'date' ? it.parts : [...it.text];
      const availH = chord(Math.abs(off) + L.colW * r * 0.25) * 0.84;
      let p = Math.floor(Math.min(L.colW * r * 0.8, availH / chars.length));
      if (it.kind === 'date') p = Math.floor(Math.min(p, L.colW * r * 0.55));
      g.font = font(p);
      const step = Math.min(p * 1.05, availH / chars.length), y0 = C - (step * (chars.length - 1)) / 2;
      chars.forEach((ch, j) => g.fillText(ch, C + off, y0 + j * step));
    });
  }
  return c;
}
let sealUrl = '';
function refreshSeal() {
  sealUrl = sealCanvas(300).toDataURL('image/png');
  $('sealImg').src = $('sealImg2').src = sealUrl;
  $('sealNote').textContent = S.seal.test ? 'いまは「テスト」印です' : `${S.seal.name} さんの印鑑`;
  $('sealInfo').textContent = S.seal.test ? '試作用の「テスト」印（日付は押した日になります）' : `${S.seal.name}（日付は押した日になります）`;
  for (const im of document.querySelectorAll('.stamp')) im.src = sealUrl;
  if ($('holdSeal')) $('holdSeal').src = sealUrl;
}

// ------------------------------------------------ PIN
const pin = { mode: 'enter', buf: '', first: '', fails: 0, until: 0 };
async function hashPin(p, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(p), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 150000 }, key, 256);
  return new Uint8Array(bits);
}
function lock(mode) {
  pin.mode = mode; pin.buf = ''; pin.first = '';
  S.lockedFrom = S.screen;
  const t = { enter: ['PINを入れてください', ''], set: ['PINを決めてください', '4けたの数字。開くときに使います'], set2: ['もう一度入れてください', ''], change: ['いまのPINを入れてください', ''] }[mode];
  $('lockTitle').textContent = t[0]; $('lockSub').textContent = t[1]; $('lockErr').textContent = '';
  drawDots(); show('scrLock');
}
function drawDots() { [...$('pinDots').children].forEach((d, i) => d.classList.toggle('on', i < pin.buf.length)); }
function pinErr(msg) { $('lockErr').textContent = msg; pin.buf = ''; drawDots(); const d = $('pinDots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake'); }
async function pinDone() {
  const p = pin.buf;
  if (pin.mode === 'set') { pin.first = p; pin.buf = ''; pin.mode = 'set2'; $('lockTitle').textContent = 'もう一度入れてください'; $('lockSub').textContent = ''; drawDots(); return; }
  if (pin.mode === 'set2') {
    if (p !== pin.first) { pin.mode = 'set'; $('lockTitle').textContent = 'PINを決めてください'; return pinErr('合いませんでした。最初からお願いします'); }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await db.set('pin', { salt, hash: await hashPin(p, salt) });
    toast('PINを決めました'); return unlock();
  }
  // enter / change
  if (Date.now() < pin.until) return pinErr(`しばらく待ってください（${Math.ceil((pin.until - Date.now()) / 1000)}秒）`);
  const saved = await db.get('pin');
  const h = await hashPin(p, saved.salt);
  if (h.every((b, i) => b === saved.hash[i])) {
    pin.fails = 0;
    if (pin.mode === 'change') { pin.mode = 'set'; pin.buf = ''; $('lockTitle').textContent = '新しいPINを決めてください'; $('lockErr').textContent = ''; drawDots(); return; }
    return unlock();
  }
  pin.fails++;
  if (pin.fails >= 5) { pin.until = Date.now() + 30000; pin.fails = 0; return pinErr('5回まちがえました。30秒待ってください'); }
  pinErr('PINがちがいます');
}
function unlock() { show(S.lockedFrom && S.lockedFrom !== 'scrLock' ? S.lockedFrom : 'scrHome'); if (S.screen === 'scrStamp') render(); }
$('pad').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.k === 'del') { pin.buf = pin.buf.slice(0, -1); drawDots(); return; }
  if (pin.buf.length >= 4) return;
  pin.buf += b.textContent; drawDots();
  if (pin.buf.length === 4) setTimeout(pinDone, 120);
});
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { S.hiddenAt = Date.now(); return; }
  if (S.hiddenAt && Date.now() - S.hiddenAt > LOCK_AFTER_MS && S.screen !== 'scrLock' && (await db.get('pin'))) lock('enter');
});

// ------------------------------------------------ PDFを開く
$('filePick').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') return toast('PDFを選んでください');
  busy(true);
  try {
    S.bytes = new Uint8Array(await f.arrayBuffer());
    S.name = f.name;
    S.pdf = await pdfjsLib.getDocument({ data: S.bytes.slice(), cMapUrl: './lib/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: './lib/pdfjs/standard_fonts/' }).promise;
    Object.assign(S, { page: 1, pages: S.pdf.numPages, rot: {}, zoom: 1, stamps: [], out: null });
    $('docName').textContent = S.name;
    show('scrStamp');
    setHold(false);
    await render();
  } catch (err) {
    console.error(err);
    toast(/password/i.test(String(err && err.name)) ? 'パスワード付きのPDFは押せません' : 'このPDFを開けませんでした', 3500);
  } finally { busy(false); }
});

// ------------------------------------------------ 表示
// 書類のまわりに画面の半分ずつ余白をとり、書類のどこでも画面の真ん中（ハンコの位置）に持ってこられるようにする
let renderSeq = 0;
const view = () => $('view');
function centerFrac() { // 画面の真ん中が書類のどこか（0〜1）
  const v = view(), pp = $('paper'), w = pp.offsetWidth || 1, h = pp.offsetHeight || 1;
  return [(v.scrollLeft + v.clientWidth / 2 - pp.offsetLeft) / w, (v.scrollTop + v.clientHeight / 2 - pp.offsetTop) / h];
}
async function render(keep) {
  if (!S.pdf) return;
  const seq = ++renderSeq;
  const page = await S.pdf.getPage(S.page);
  const rotation = (page.rotate + (S.rot[S.page] || 0)) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const v = view();
  const cssW = Math.max(200, v.clientWidth - 20) * S.zoom;
  S.scale1 = Math.max(200, v.clientWidth - 20) / base.width; // 全体（1倍）のときの倍率
  const vp = page.getViewport({ scale: cssW / base.width, rotation });
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let k = dpr; const maxPx = 12e6;
  if (vp.width * vp.height * k * k > maxPx) k = Math.sqrt(maxPx / (vp.width * vp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.floor(vp.width * k); cv.height = Math.floor(vp.height * k);
  await page.render({ canvasContext: cv.getContext('2d'), viewport: vp, transform: k !== 1 ? [k, 0, 0, k, 0, 0] : null }).promise;
  if (seq !== renderSeq) return;
  cv.id = 'cv';
  const pp = $('paper');
  pp.style.transform = '';
  pp.style.width = vp.width + 'px'; pp.style.height = vp.height + 'px';
  pp.style.margin = `${Math.round(v.clientHeight / 2)}px ${Math.round(v.clientWidth / 2)}px`;
  $('cv').replaceWith(cv);
  S.vp = vp;
  // 見ていた所を保つ。keep = [書類の割合x, y, 画面上のx, y]（省略時は画面の真ん中）
  const [fx, fy, sx, sy] = keep || [0.5, (v.clientHeight / 2) / vp.height, v.clientWidth / 2, v.clientHeight / 2];
  v.scrollLeft = pp.offsetLeft + fx * vp.width - sx;
  v.scrollTop = pp.offsetTop + fy * vp.height - sy;
  $('pageNo').textContent = `${S.page} / ${S.pages}`;
  $('btnPrev').disabled = S.page <= 1; $('btnNext').disabled = S.page >= S.pages;
  drawStamps(); drawHold();
}
function drawStamps() {
  const paper = $('paper');
  paper.querySelectorAll('.stamp').forEach((n) => n.remove());
  if (!S.vp) return;
  for (const st of S.stamps.filter((s) => s.page === S.page)) {
    const [x, y] = S.vp.convertToViewportPoint(st.ux, st.uy);
    const size = st.sizeMm * MM * S.vp.scale;
    const im = document.createElement('img');
    im.className = 'stamp' + (st.fresh ? ' pop' : '');
    st.fresh = false;
    im.src = sealUrl; im.draggable = false;
    Object.assign(im.style, { left: x - size / 2 + 'px', top: y - size / 2 + 'px', width: size + 'px', height: size + 'px' });
    paper.append(im);
  }
  $('btnDone').disabled = !S.stamps.length;
  $('btnUndo').disabled = !S.stamps.length;
}

// ハンコを持つ／離す
function setHold(on) {
  S.holding = on;
  view().classList.toggle('holding', on);
  $('btnHold').textContent = on ? 'ハンコを離す' : '㊞ ハンコを持つ';
  $('btnHold').classList.toggle('on', on);
  $('btnPut').hidden = !on; $('btnDone').hidden = on; $('btnUndo').hidden = on;
  $('hint').innerHTML = on
    ? '<span class="modeTag g">ハンコモード</span>書類を動かして、押したい所をハンコに合わせる'
    : '<span class="modeTag">見るモード</span>指で動かす・2本指で拡大';
  drawHold();
}
// 画面上のハンコは同じ大きさ。書類の倍率で「押される大きさ」が決まる（6〜30mm）
const MIN_MM = 6, MAX_MM = 30;
function holdMm(scale) { return Math.min(Math.max((S.sizeMm * S.scale1) / scale, MIN_MM), MAX_MM); }
function drawHold(k = 1) {
  const im = $('holdSeal'), lb = $('holdSize');
  if (!S.holding || !S.vp) { im.hidden = true; lb.hidden = true; return; }
  const r = view().getBoundingClientRect();
  const scale = S.vp.scale * k, mm = holdMm(scale), size = mm * MM * scale;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  im.src = sealUrl;
  Object.assign(im.style, { left: cx - size / 2 + 'px', top: cy - size / 2 + 'px', width: size + 'px', height: size + 'px' });
  lb.textContent = `押される大きさ ${Math.round(mm)}mm` + (mm <= MIN_MM + 0.01 ? '（最小）' : mm >= MAX_MM - 0.01 ? '（最大）' : '');
  lb.style.left = cx + 'px'; lb.style.top = cy + size / 2 + 12 + 'px';
  im.hidden = false; lb.hidden = false;
}
$('btnHold').onclick = () => setHold(!S.holding);
$('btnPut').onclick = () => {
  if (!S.vp) return;
  const v = view(), pp = $('paper');
  const px = v.scrollLeft + v.clientWidth / 2 - pp.offsetLeft, py = v.scrollTop + v.clientHeight / 2 - pp.offsetTop;
  if (px < 0 || py < 0 || px > pp.offsetWidth || py > pp.offsetHeight) return toast('書類の外です。書類を動かして合わせてください');
  const [ux, uy] = S.vp.convertToPdfPoint(px, py);
  S.stamps.push({ page: S.page, ux, uy, sizeMm: holdMm(S.vp.scale), fresh: true });
  if (navigator.vibrate) navigator.vibrate(20);
  setHold(false);
  drawStamps();
  toast('押しました。ずれたら「取り消し」で戻せます', 1800);
};

// 2本指で拡大・縮小（指を離したら、その倍率で描き直す）
let pinch = null;
view().addEventListener('touchstart', (e) => {
  if (e.touches.length !== 2 || !S.vp) return;
  e.preventDefault();
  const [a, b] = e.touches, v = view(), pp = $('paper'), r = v.getBoundingClientRect();
  const mx = (a.clientX + b.clientX) / 2 - r.left, my = (a.clientY + b.clientY) / 2 - r.top;
  const ox = v.scrollLeft + mx - pp.offsetLeft, oy = v.scrollTop + my - pp.offsetTop; // 書類上の位置（px）
  pinch = { d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z0: S.zoom, ox, oy, mx, my, k: 1 };
  pp.style.transformOrigin = `${ox}px ${oy}px`;
}, { passive: false });
view().addEventListener('touchmove', (e) => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const [a, b] = e.touches;
  const z = Math.min(Math.max(pinch.z0 * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d0, 0.5), 6);
  pinch.k = z / pinch.z0;
  $('paper').style.transform = `scale(${pinch.k})`;
  drawHold(pinch.k);
}, { passive: false });
const pinchEnd = (e) => {
  if (!pinch || (e.touches && e.touches.length >= 2)) return;
  const p = pinch; pinch = null;
  const pp = $('paper');
  S.zoom = p.z0 * p.k;
  render([p.ox / pp.offsetWidth, p.oy / pp.offsetHeight, p.mx, p.my]);
};
view().addEventListener('touchend', pinchEnd);
view().addEventListener('touchcancel', pinchEnd);
document.addEventListener('gesturestart', (e) => e.preventDefault()); // iPhone の画面全体の拡大を止める

$('btnPrev').onclick = () => { if (S.page > 1) { S.page--; render(); } };
$('btnNext').onclick = () => { if (S.page < S.pages) { S.page++; render(); } };
$('btnRot').onclick = () => { S.rot[S.page] = ((S.rot[S.page] || 0) + 90) % 360; render(); };
$('btnZoom').onclick = () => { S.zoom = 1; render(); };
$('btnUndo').onclick = () => { const st = S.stamps.pop(); if (st && st.page !== S.page) { S.page = st.page; render(); } else drawStamps(); };
$('btnBack').onclick = () => { if (S.stamps.length && !confirm('押したハンコは消えます。戻りますか？')) return; setHold(false); show('scrHome'); };
window.addEventListener('resize', () => { if (S.screen === 'scrStamp' && S.vp) { const [fx, fy] = centerFrac(); const v = view(); render([fx, fy, v.clientWidth / 2, v.clientHeight / 2]); } });

// ------------------------------------------------ 確定（PDFに書き込む）
$('btnDone').onclick = async () => {
  busy(true);
  try {
    const doc = await PDFDocument.load(S.bytes, { ignoreEncryption: true });
    const png = await doc.embedPng(sealCanvas(600).toDataURL('image/png'));
    const pages = doc.getPages();
    for (const [p, r] of Object.entries(S.rot)) {
      if (!r) continue;
      const pg = pages[p - 1]; pg.setRotation(degrees((pg.getRotation().angle + r) % 360));
    }
    for (const st of S.stamps) {
      const pg = pages[st.page - 1];
      const R = ((pg.getRotation().angle % 360) + 360) % 360; // 画面で正立に見えるように、ページの回転と同じだけ回す
      const s = st.sizeMm * MM, th = (R * Math.PI) / 180, h = s / 2;
      const x = st.ux - (Math.cos(th) * h - Math.sin(th) * h);
      const y = st.uy - (Math.sin(th) * h + Math.cos(th) * h);
      pg.drawImage(png, { x, y, width: s, height: s, rotate: degrees(R), opacity: 0.95 });
    }
    doc.setModificationDate(new Date());
    const bytes = await doc.save();
    S.out = new File([bytes], S.name, { type: 'application/pdf' });
    $('doneName').textContent = `${S.name}（${S.stamps.length}か所）`;
    show('scrDone');
  } catch (err) {
    console.error(err); toast('PDFに書き込めませんでした', 3500);
  } finally { busy(false); }
};
$('btnShare').onclick = async () => {
  const f = S.out; if (!f) return;
  try {
    if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f] }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; console.warn(err); }
  toast('送る画面を出せませんでした。「ファイルに保存」を使ってください', 3500);
};
$('btnSave').onclick = () => {
  const f = S.out; if (!f) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('btnRedo').onclick = () => { show('scrStamp'); setHold(false); render(); };
$('btnHome').onclick = () => { Object.assign(S, { pdf: null, bytes: null, stamps: [], out: null }); show('scrHome'); };

// ------------------------------------------------ 設定
$('btnSettings').onclick = async () => {
  show('scrSet');
  let info = '';
  try { if (navigator.storage && navigator.storage.persisted) info = (await navigator.storage.persisted()) ? '保存：消されにくい設定になっています' : '保存：ふつう（ホーム画面から開くと消えにくくなります）'; } catch {}
  $('storeInfo').textContent = info;
};
$('btnSetBack').onclick = () => show('scrHome');
$('optSize').onchange = async (e) => { S.sizeMm = Number(e.target.value); await db.set('sizeMm', S.sizeMm); toast(`ハンコの大きさ：${S.sizeMm}mm`); };
$('btnPinChange').onclick = () => lock('change');

// ------------------------------------------------ 起動
(async function boot() {
  $('ver').textContent = VERSION;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  $('a2hs').hidden = !(isIOS && !standalone);
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
  try {
    S.seal = (await db.get('seal')) || TEST_SEAL;
    S.sizeMm = (await db.get('sizeMm')) || 18;
  } catch (err) { console.warn(err); }
  $('optSize').value = String(S.sizeMm);
  refreshSeal();
  S.screen = 'scrHome';
  lock((await db.get('pin')) ? 'enter' : 'set');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
})();
