// サムのポン スマホ版（試作）
// PDFも印鑑もこのスマホの中だけで扱う。サーバーには何も送らない。
import * as pdfjsLib from './lib/pdfjs/pdf.min.mjs';

const VERSION = 'v0.1.0 試作';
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
  stamps: [], sel: null, vp: null, out: null,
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
    Object.assign(S, { page: 1, pages: S.pdf.numPages, rot: {}, zoom: 1, stamps: [], sel: null, out: null });
    $('docName').textContent = S.name;
    show('scrStamp');
    await render();
  } catch (err) {
    console.error(err);
    toast(/password/i.test(String(err && err.name)) ? 'パスワード付きのPDFは押せません' : 'このPDFを開けませんでした', 3500);
  } finally { busy(false); }
});

// ------------------------------------------------ 表示
let renderSeq = 0;
async function render() {
  if (!S.pdf) return;
  const seq = ++renderSeq;
  const page = await S.pdf.getPage(S.page);
  const rotation = (page.rotate + (S.rot[S.page] || 0)) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const cssW = Math.max(200, ($('view').clientWidth - 20)) * S.zoom;
  const scale = cssW / base.width;
  const vp = page.getViewport({ scale, rotation });
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let k = dpr; const maxPx = 12e6;
  if (vp.width * vp.height * k * k > maxPx) k = Math.sqrt(maxPx / (vp.width * vp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.floor(vp.width * k); cv.height = Math.floor(vp.height * k);
  await page.render({ canvasContext: cv.getContext('2d'), viewport: vp, transform: k !== 1 ? [k, 0, 0, k, 0, 0] : null }).promise;
  if (seq !== renderSeq) return;
  cv.id = 'cv';
  const paper = $('paper');
  paper.style.width = vp.width + 'px'; paper.style.height = vp.height + 'px';
  $('cv').replaceWith(cv);
  S.vp = vp;
  $('pageNo').textContent = `${S.page} / ${S.pages}`;
  $('btnPrev').disabled = S.page <= 1; $('btnNext').disabled = S.page >= S.pages;
  $('btnZoom').textContent = `🔍 ${S.zoom}倍`;
  drawStamps();
}
function drawStamps() {
  const paper = $('paper');
  paper.querySelectorAll('.stamp').forEach((n) => n.remove());
  if (!S.vp) return;
  for (const st of S.stamps.filter((s) => s.page === S.page)) {
    const [x, y] = S.vp.convertToViewportPoint(st.ux, st.uy);
    const size = st.sizeMm * MM * S.vp.scale;
    const im = document.createElement('img');
    im.className = 'stamp' + (st === S.sel ? ' sel' : '') + (st.fresh ? ' pop' : '');
    st.fresh = false;
    im.src = sealUrl; im.draggable = false;
    Object.assign(im.style, { left: x - size / 2 + 'px', top: y - size / 2 + 'px', width: size + 'px', height: size + 'px' });
    im._st = st;
    paper.append(im);
  }
  $('btnDone').disabled = !S.stamps.length;
  $('btnUndo').disabled = !S.stamps.length;
}
function paperPoint(e) { const r = $('paper').getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

// タップで置く／ハンコをドラッグで動かす
let down = null;
$('paper').addEventListener('pointerdown', (e) => {
  const im = e.target.closest('.stamp');
  if (im) {
    e.preventDefault();
    im.setPointerCapture(e.pointerId);
    const [px, py] = paperPoint(e);
    const [sx, sy] = S.vp.convertToViewportPoint(im._st.ux, im._st.uy);
    down = { drag: im._st, dx: sx - px, dy: sy - py, el: im };
    S.sel = im._st; im.classList.add('sel');
    showLoupe(e, sx, sy);
    return;
  }
  down = { x: e.clientX, y: e.clientY, t: Date.now() };
});
$('paper').addEventListener('pointermove', (e) => {
  if (!down || !down.drag) return;
  e.preventDefault();
  const [px, py] = paperPoint(e);
  const x = px + down.dx, y = py + down.dy;
  const size = down.drag.sizeMm * MM * S.vp.scale;
  down.el.style.left = x - size / 2 + 'px'; down.el.style.top = y - size / 2 + 'px';
  [down.drag.ux, down.drag.uy] = S.vp.convertToPdfPoint(x, y);
  showLoupe(e, x, y);
});
const endDown = (e) => {
  if (!down) return;
  if (down.drag) { hideLoupe(); drawStamps(); down = null; return; }
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  if (e.type === 'pointerup' && moved < 10 && Date.now() - down.t < 600) {
    const [x, y] = paperPoint(e);
    const [ux, uy] = S.vp.convertToPdfPoint(x, y);
    const st = { page: S.page, ux, uy, sizeMm: S.sizeMm, fresh: true };
    S.stamps.push(st); S.sel = st;
    if (navigator.vibrate) navigator.vibrate(15);
    drawStamps();
    $('hint').textContent = '位置はハンコを指で動かして直せます。よければ「確定する」。';
  }
  down = null;
};
$('paper').addEventListener('pointerup', endDown);
$('paper').addEventListener('pointercancel', endDown);

// ルーペ（指の上に拡大表示）
function showLoupe(e, x, y) {
  const L = $('loupe'), lc = $('lc'), g = lc.getContext('2d');
  const cv = $('cv'), k = cv.width / S.vp.width, Z = 2.5; // 画面の2.5倍
  const half = 120 / 2 / Z; // 表示範囲（css px）の半分
  g.fillStyle = '#fff'; g.fillRect(0, 0, 240, 240);
  g.drawImage(cv, (x - half) * k, (y - half) * k, half * 2 * k, half * 2 * k, 0, 0, 240, 240);
  if (down && down.drag) {
    const size = down.drag.sizeMm * MM * S.vp.scale * Z * 2;
    const im = down.el; g.globalAlpha = 0.9; g.drawImage(im, 120 - size / 2, 120 - size / 2, size, size); g.globalAlpha = 1;
  }
  g.strokeStyle = 'rgba(26,115,232,.8)'; g.lineWidth = 2; g.beginPath(); g.moveTo(120, 100); g.lineTo(120, 140); g.moveTo(100, 120); g.lineTo(140, 120); g.stroke();
  L.style.left = Math.min(Math.max(e.clientX - 60, 4), innerWidth - 124) + 'px';
  L.style.top = Math.max(e.clientY - 190, 4) + 'px';
  L.hidden = false;
}
const hideLoupe = () => ($('loupe').hidden = true);

$('btnPrev').onclick = () => { if (S.page > 1) { S.page--; render(); } };
$('btnNext').onclick = () => { if (S.page < S.pages) { S.page++; render(); } };
$('btnRot').onclick = () => { S.rot[S.page] = ((S.rot[S.page] || 0) + 90) % 360; render(); };
$('btnZoom').onclick = () => { S.zoom = S.zoom >= 3 ? 1 : S.zoom + 1; render(); };
$('btnUndo').onclick = () => { const st = S.stamps.pop(); if (st && st.page !== S.page) { S.page = st.page; render(); } else drawStamps(); };
$('btnBack').onclick = () => { if (S.stamps.length && !confirm('押したハンコは消えます。戻りますか？')) return; show('scrHome'); };
window.addEventListener('resize', () => { if (S.screen === 'scrStamp') render(); });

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
$('btnRedo').onclick = () => { show('scrStamp'); render(); };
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
