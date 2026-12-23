// サムのポン スマホ版（試作）
// PDFも印鑑もこのスマホの中だけで扱う。サーバーには何も送らない。
import * as pdfjsLib from './lib/pdfjs/pdf.min.mjs';

const VERSION = 'v0.2.7 試作';
pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdfjs/pdf.worker.min.mjs';
const { PDFDocument, degrees } = window.PDFLib;

const $ = (id) => document.getElementById(id);
const MM = 72 / 25.4; // 1mm = pt
let lockAfterMs = 5 * 60 * 1000; // パスワードを聞くまでの時間（設定で変える。0＝即時）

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

const TEST_SEAL = { id: 'test', test: true, label: 'テスト', top: 'テスト', name: '見本', dir: 'h', use: { top: true, date: true, name: true } };
const S = {
  seals: [], defaultId: '', held: TEST_SEAL, sizeMm: 18,
  pdf: null, bytes: null, name: '', page: 1, pages: 0, rot: {}, zoom: 1,
  stamps: [], vp: null, out: null, holding: false,
  screen: 'scrHome', lockedFrom: null, hiddenAt: 0,
};

// ------------------------------------------------ 画面
function show(id) {
  for (const s of document.querySelectorAll('.scr')) s.hidden = s.id !== id;
  if (id !== 'scrLock') S.screen = id;
  if (id === 'scrHome' && typeof pendingUpdate !== 'undefined' && pendingUpdate) applyUpdate();
}
let toastT;
function toast(msg, ms = 2200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }
const busy = (on) => ($('busy').hidden = !on);

// ------------------------------------------------ 印影
function sealCanvas(seal, px = 600, date = new Date()) {
  const c = document.createElement('canvas'); c.width = c.height = px;
  const g = c.getContext('2d');
  const W = px, C = W / 2, k = px / 300, r = W / 2 - 8 * k, red = '#d0101b';
  g.strokeStyle = red; g.fillStyle = red; g.lineWidth = 9 * k;
  g.beginPath(); g.arc(C, C, r, 0, Math.PI * 2); g.stroke();
  const s = seal || TEST_SEAL, u = s.use || {}, items = [];
  const yy = String(date.getFullYear()).slice(2), mm = String(date.getMonth() + 1).padStart(2, '0'), dd = String(date.getDate()).padStart(2, '0');
  if (u.top && s.top) items.push({ kind: 'top', text: s.top });
  if (u.date) items.push({ kind: 'date', text: `${yy}.${mm}.${dd}`, parts: [yy, mm, dd] });
  if (u.name && s.name) items.push({ kind: 'name', text: s.name });
  const n = items.length;
  // 字の形（QRで指定）。スマホに入っていない字はゴシックで描く
  const fam = { m: '"Hiragino Mincho ProN","Hiragino Mincho Pro","Yu Mincho","Noto Serif CJK JP",', r: '"Hiragino Maru Gothic ProN","Hiragino Maru Gothic Pro",' }[s.font] || '';
  const font = (p) => `bold ${p}px ${fam}"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Noto Sans CJK JP",sans-serif`;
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
// ハンコの一覧（本物が1つもないときは「テスト」印）
const sealList = () => (S.seals.length ? S.seals : [TEST_SEAL]);
const defaultSeal = () => sealList().find((s) => s.id === S.defaultId) || sealList()[0];
const sealById = (id) => sealList().find((s) => s.id === id) || S.seals.find((s) => s.id === id) || TEST_SEAL;
const urlCache = new Map();
function urlOf(seal) {
  const key = (seal && seal.id) + '|' + new Date().toDateString();
  if (!urlCache.has(key)) urlCache.set(key, sealCanvas(seal, 300).toDataURL('image/png'));
  return urlCache.get(key);
}
const sealTitle = (s) => (s.test ? 'テスト印' : `${s.uname ? s.uname + ' ' : ''}${s.label}`);
function refreshSeal() {
  const d = defaultSeal();
  $('sealImg').src = urlOf(d);
  $('sealNote').textContent = d.test ? 'いまは「テスト」印です（設定からハンコを追加できます）' : `いつも持つハンコ：${sealTitle(d)}`;
  if (!sealList().some((s) => s.id === S.held.id)) S.held = d;
  renderSealGrid();
}
async function saveSeals() { await db.set('seals', S.seals); await db.set('defaultId', S.defaultId); refreshSeal(); }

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
  const t = { enter: ['パスワードを入れてください', '4けたの数字'], set: ['パスワードを決めてください', '4けたの数字。サムのポンを開くときに使います'], set2: ['もう一度入れてください', '確かめのため、同じ4けたをもう一度'], change: ['いまのパスワードを入れてください', ''] }[mode];
  $('lockTitle').textContent = t[0]; $('lockSub').textContent = t[1]; $('lockErr').textContent = '';
  $('btnBio').hidden = !(mode === 'enter' && S.bio);
  drawDots(); show('scrLock');
  // パスキーを設定してあれば、自動で Face ID（指紋）を出す（出なかったときはボタンで）
  if (mode === 'enter' && S.bio && !document.hidden) setTimeout(() => bioAuto(), 300);
}
function drawDots() { [...$('pinDots').children].forEach((d, i) => d.classList.toggle('on', i < pin.buf.length)); }
function pinErr(msg) { $('lockErr').textContent = msg; pin.buf = ''; drawDots(); const d = $('pinDots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake'); }
async function pinDone() {
  const p = pin.buf;
  if (pin.mode === 'set') { pin.first = p; pin.buf = ''; pin.mode = 'set2'; $('lockTitle').textContent = 'もう一度入れてください'; $('lockSub').textContent = ''; drawDots(); return; }
  if (pin.mode === 'set2') {
    if (p !== pin.first) { pin.mode = 'set'; $('lockTitle').textContent = 'パスワードを決めてください'; return pinErr('合いませんでした。最初からお願いします'); }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await db.set('pin', { salt, hash: await hashPin(p, salt) });
    toast('パスワードを決めました'); unlock();
    if (!pin.changing && !S.bio && await bioSupported()) askBio();
    pin.changing = false; return;
  }
  // enter / change
  if (Date.now() < pin.until) return pinErr(`しばらく待ってください（${Math.ceil((pin.until - Date.now()) / 1000)}秒）`);
  const saved = await db.get('pin');
  const h = await hashPin(p, saved.salt);
  if (h.every((b, i) => b === saved.hash[i])) {
    pin.fails = 0;
    if (pin.mode === 'change') { pin.changing = true; pin.mode = 'set'; pin.buf = ''; $('lockTitle').textContent = '新しいパスワードを決めてください'; $('lockErr').textContent = ''; drawDots(); return; }
    return unlock();
  }
  pin.fails++;
  if (pin.fails >= 5) { pin.until = Date.now() + 30000; pin.fails = 0; return pinErr('5回まちがえました。30秒待ってください'); }
  pinErr('パスワードがちがいます');
}
function unlock() { show(S.lockedFrom && S.lockedFrom !== 'scrLock' ? S.lockedFrom : 'scrHome'); if (S.screen === 'scrStamp') render(); }
$('pad').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.k === 'del') { pin.buf = pin.buf.slice(0, -1); drawDots(); return; }
  if (pin.buf.length >= 4) return;
  pin.buf += b.textContent; drawDots();
  if (pin.buf.length === 4) setTimeout(pinDone, 120);
});
let lastSaved = 0;
const saveActive = (force) => { const t = Date.now(); if (!force && t - lastSaved < 5000) return; lastSaved = t; db.set('lastActive', t).catch(() => {}); };
const markActive = () => { S.hiddenAt = Date.now(); saveActive(true); };
// 使っている間も「最後に使った時刻」を覚えておく（iPhone がアプリを閉じても判断できるように）
document.addEventListener('pointerdown', () => { if (S.screen !== 'scrLock' && $('scrLock').hidden) saveActive(); }, true);
setInterval(() => { if (!document.hidden && $('scrLock').hidden) saveActive(true); }, 15000);
window.addEventListener('pagehide', () => { if (S.screen !== 'scrLock') markActive(); });
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { if (S.screen !== 'scrLock') markActive(); return; }
  if (S.hiddenAt && Date.now() - S.hiddenAt >= lockAfterMs && S.screen !== 'scrLock' && (await db.get('pin'))) lock('enter');
  checkUpdate();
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
    S.held = defaultSeal();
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
    im.src = urlOf(sealById(st.sealId)); im.draggable = false;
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
  $('btnSwap').hidden = !on || sealList().length < 2;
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
  im.src = urlOf(S.held);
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
  S.stamps.push({ page: S.page, ux, uy, sizeMm: holdMm(S.vp.scale), sealId: S.held.id, fresh: true });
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
// いま置いてあるハンコを入れたPDFを作る（確定・印刷・保存で使う）
async function buildOut() {
    const doc = await PDFDocument.load(S.bytes, { ignoreEncryption: true });
    const now = new Date(), pngs = new Map();
    for (const id of new Set(S.stamps.map((s) => s.sealId))) pngs.set(id, await doc.embedPng(sealCanvas(sealById(id), 600, now).toDataURL('image/png')));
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
      pg.drawImage(pngs.get(st.sealId), { x, y, width: s, height: s, rotate: degrees(R), opacity: 0.95 });
    }
    doc.setModificationDate(now);
    // 押した記録（あとでPCのサムのポンに取り込むときに使う）
    const rec = S.stamps.map((st) => { const s = sealById(st.sealId); return { page: st.page, sizeMm: Math.round(st.sizeMm * 10) / 10, label: s.label, uid: s.uid || '', uname: s.uname || '', qr: s.id, test: !!s.test }; });
    doc.getInfoDict().set(window.PDFLib.PDFName.of('SamponStamps'), window.PDFLib.PDFHexString.fromText(JSON.stringify({ v: 1, app: 'mobile ' + VERSION, at: now.toISOString(), stamps: rec })));
    const bytes = await doc.save();
    return new File([bytes], S.name, { type: 'application/pdf' });
}
$('btnDone').onclick = async () => {
  busy(true);
  try {
    S.out = await buildOut();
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
$('btnSave').onclick = () => { if (S.out) saveFile(S.out); };
$('btnRedo').onclick = () => { show('scrStamp'); setHold(false); render(); };
$('btnHome').onclick = $('btnHome2').onclick = () => { Object.assign(S, { pdf: null, bytes: null, stamps: [], out: null }); show('scrHome'); };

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


// ------------------------------------------------ v0.2.0 ハンコ一覧・持ち替え・QRで追加
// 下から出る一覧
function openSheet(title, body) {
  $('sheetTitle').textContent = title;
  const b = $('sheetBody'); b.textContent = ''; b.append(body);
  $('sheetBg').hidden = false; $('sheet').hidden = false;
}
function closeSheet() { $('sheetBg').hidden = true; $('sheet').hidden = true; $('btnSheetClose').textContent = '閉じる'; }
$('btnSheetClose').onclick = closeSheet;
$('sheetBg').onclick = closeSheet;
const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function tileOf(s, { cur } = {}) {
  const b = el(`<button class="tile${cur ? ' cur' : ''}">${s.id === defaultSeal().id && !s.test ? '<span class="star">★</span>' : ''}<img alt=""><span>${esc(s.test ? 'テスト' : s.label)}</span></button>`);
  b.querySelector('img').src = urlOf(s);
  return b;
}

// 設定のハンコ一覧（4列）
let pickMode = ''; // '' | 'default' | 'delete'
function renderSealGrid() {
  const g = $('sealGrid'); if (!g) return;
  g.textContent = '';
  g.classList.toggle('picking', !!pickMode);
  for (const s of sealList()) {
    const t = tileOf(s);
    t.onclick = () => onTile(s);
    g.append(t);
  }
  const add = el('<button class="tile add"><b>＋</b>QRで追加</button>');
  add.onclick = openAddSheet;
  g.append(add);
  $('pickBanner').hidden = !pickMode;
  $('pickText').textContent = pickMode === 'default' ? 'いつも持つハンコをタップしてください' : '削除するハンコをタップしてください';
}
function setPick(m) { pickMode = m; renderSealGrid(); }
async function onTile(s) {
  if (!pickMode) return;
  if (s.test) { toast('「テスト」印は、ハンコを追加すると自動で消えます'); return setPick(''); }
  if (pickMode === 'default') { S.defaultId = s.id; await saveSeals(); toast(`いつも持つハンコ：${sealTitle(s)}`); return setPick(''); }
  if (pickMode === 'delete') {
    if (!confirm(`「${sealTitle(s)}」を削除しますか？\nもう一度使うときは、QRを作り直してもらいます。`)) return;
    S.seals = S.seals.filter((x) => x.id !== s.id);
    if (S.defaultId === s.id) S.defaultId = (S.seals[0] || {}).id || '';
    await saveSeals(); toast('削除しました'); setPick('');
  }
}
$('btnPickCancel').onclick = () => setPick('');
$('btnSealGear').onclick = () => {
  const box = document.createElement('div');
  const b1 = el('<button class="opt">★ いつも持つハンコを決める<small>ハンコモードで最初に持つハンコ</small></button>');
  const b2 = el('<button class="opt del">🗑 ハンコを削除する</button>');
  b1.onclick = () => { closeSheet(); setPick('default'); };
  b2.onclick = () => { closeSheet(); setPick('delete'); };
  box.append(b1, b2);
  openSheet('ハンコ一覧の設定', box);
};
$('btnSetBack').onclick = () => { setPick(''); show('scrHome'); };

// ハンコモードで持ち替える
$('btnSwap').onclick = () => {
  const g = el('<div class="grid"></div>');
  for (const s of sealList()) {
    const t = tileOf(s, { cur: s.id === S.held.id });
    t.onclick = () => { S.held = s; closeSheet(); drawHold(); toast(`持ち替えました：${sealTitle(s)}`, 1400); };
    g.append(t);
  }
  openSheet('ハンコを持ち替える', g);
};

// QRで追加
function openAddSheet() {
  const box = document.createElement('div');
  const b1 = el('<button class="opt">📷 カメラで読む<small>PCの画面に出たQRを読みます</small></button>');
  const b2 = el('<button class="opt">🖼 画像から読む<small>送ってもらったQR画像・スクリーンショットを選びます</small></button>');
  b1.onclick = () => { closeSheet(); startCam(); };
  b2.onclick = () => { closeSheet(); $('qrImgPick').click(); };
  box.append(b1, b2);
  openSheet('ハンコを追加', box);
}
const b64uBytes = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
let keyInfo = null;
async function loadKey() {
  if (keyInfo) return keyInfo;
  const r = await fetch('./sampon-key.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('NO_KEY');
  const j = await r.json();
  if (j.sampon !== 'seal-key') throw new Error('NO_KEY');
  j.key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: j.jwk.x, y: j.jwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return (keyInfo = j);
}
async function verifyCode(code) {
  const m = /^(SPN1\.([A-Za-z0-9_-]+))\.([A-Za-z0-9_-]+)$/.exec(String(code || '').trim());
  if (!m) return { ok: false, msg: 'サムのポンのハンコではありません' };
  let k;
  try { k = await loadKey(); } catch { return { ok: false, msg: 'スマホ版に鍵ファイルがまだ置かれていません。管理者に連絡してください' }; }
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.key, b64uBytes(m[3]), new TextEncoder().encode(m[1]));
  if (!ok) return { ok: false, msg: 'サムのポンのハンコではありません（署名が合いません）' };
  const p = JSON.parse(new TextDecoder().decode(b64uBytes(m[2])));
  if (p.kid !== k.kid) return { ok: false, msg: 'サムのポンのハンコではありません（鍵が違います）' };
  const t = Date.now() / 1000, slack = 300;
  if (t > p.exp + slack) return { ok: false, msg: 'このQRは期限切れです。もう一度作ってもらってください' };
  if (t < p.iat - slack) return { ok: false, msg: 'スマホの時計がずれているようです。時刻を確かめてください' };
  return { ok: true, p };
}
async function addFromCode(code) {
  const v = await verifyCode(code);
  if (!v.ok) { alert(v.msg); return false; }
  const p = v.p;
  const seal = { id: p.id, label: p.label, uid: p.uid, uname: p.uname, top: p.top, name: p.name, dir: p.dir, font: p.font || 'g', use: p.use, iat: p.iat, exp: p.exp, by: p.by, kid: p.kid, addedAt: new Date().toISOString() };
  // 入れ替えるのは、同じQRをもう一度読んだときと、中身がまったく同じときだけ（それ以外は追加）
  const same = (s) => ['uid', 'label', 'top', 'name', 'dir', 'font'].every((k) => (s[k] || '') === (seal[k] || '')) && JSON.stringify(s.use) === JSON.stringify(seal.use);
  const before = S.seals.findIndex((s) => s.id === p.id || same(s));
  if (before >= 0) S.seals[before] = seal; else S.seals.push(seal);
  if (!S.defaultId || !S.seals.some((s) => s.id === S.defaultId)) S.defaultId = seal.id;
  urlCache.clear();
  await saveSeals();
  $('addedImg').src = urlOf(seal);
  $('addedName').textContent = sealTitle(seal) + (before >= 0 ? '（同じハンコがあったので入れ替えました）' : '');
  $('addedFont').hidden = !seal.font || seal.font === 'g';
  show('scrAdded');
  return true;
}
$('btnAddedOk').onclick = () => show('scrSet');

// QRを画像から読む
function scanCanvas(cv) {
  const g = cv.getContext('2d', { willReadFrequently: true });
  const d = g.getImageData(0, 0, cv.width, cv.height);
  const r = window.jsQR(d.data, cv.width, cv.height, { inversionAttempts: 'attemptBoth' });
  return r && r.data;
}
$('qrImgPick').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  busy(true);
  try {
    const bmp = await createImageBitmap(f);
    let found = null;
    for (const max of [1600, 1000, 2400]) {
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      if ((found = scanCanvas(cv))) break;
    }
    busy(false);
    if (!found) return alert('画像の中にQRが見つかりませんでした。QRが大きく写った画像を選んでください');
    await addFromCode(found);
  } catch (err) { busy(false); console.error(err); alert('画像を読めませんでした'); }
});

// QRをカメラで読む
let cam = null;
async function startCam() {
  show('scrCam'); $('camMsg').textContent = 'カメラを起動しています…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    const v = $('camVideo'); v.srcObject = stream; await v.play();
    $('camMsg').textContent = '枠の中にQRを入れてください';
    cam = { stream, timer: 0, busy: false };
    const cv = document.createElement('canvas');
    const tick = async () => {
      if (!cam) return;
      if (v.videoWidth && !cam.busy) {
        const k = Math.min(1, 800 / v.videoWidth);
        cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k);
        cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
        const code = scanCanvas(cv);
        if (code) { cam.busy = true; stopCam(); if (!(await addFromCode(code))) show('scrSet'); return; }
      }
      cam.timer = setTimeout(tick, 200);
    };
    tick();
  } catch (err) {
    console.warn(err); stopCam();
    $('camMsg').textContent = 'カメラを使えませんでした。「画像から読む」を使ってください';
  }
}
function stopCam() {
  if (!cam) return;
  clearTimeout(cam.timer); cam.stream.getTracks().forEach((t) => t.stop()); $('camVideo').srcObject = null; cam = null;
}
$('btnCamClose').onclick = () => { stopCam(); show('scrSet'); };


// ------------------------------------------------ Face ID（指紋）で開く（パスキー。顔・指紋の情報はスマホから出ない）
const bioSupported = async () => { try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; } };
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));
async function bioRegister() {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'サムのポン', id: location.hostname }, user: { id: rnd(16), name: 'sampon', displayName: 'サムのポン' },
    challenge: rnd(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' }, timeout: 60000, attestation: 'none' } });
  S.bio = { id: new Uint8Array(cred.rawId) };
  await db.set('bio', S.bio);
}
async function bioCheck() {
  const r = await navigator.credentials.get({ publicKey: { challenge: rnd(32), rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: S.bio.id }], userVerification: 'required', timeout: 60000 } });
  const flags = new Uint8Array(r.response.authenticatorData)[32];
  return !!(flags & 0x04); // 本人確認（顔・指紋）ができた
}
let bioBusy = false;
async function bioAuto() {
  if (bioBusy || $('scrLock').hidden || pin.mode !== 'enter') return;
  bioBusy = true;
  try { if (await bioCheck()) { pin.fails = 0; unlock(); } } catch (e) { console.warn('auto', e && e.name); }
  bioBusy = false;
}
$('btnBio').onclick = async () => {
  $('lockErr').textContent = '';
  try { if (await bioCheck()) { pin.fails = 0; return unlock(); } } catch (e) { console.warn(e); }
  $('lockErr').textContent = 'Face ID で開けませんでした。パスワードを入れてください';
};
$('optBio').onchange = async (e) => {
  if (e.target.checked) {
    try { await bioRegister(); toast('次から Face ID（指紋）で開けます'); }
    catch (err) { console.warn(err); e.target.checked = false; toast('Face ID（指紋）を使えませんでした', 3000); }
  } else { S.bio = null; await db.set('bio', null); toast('Face ID（指紋）で開くのをやめました'); }
};


// ------------------------------------------------ 新しい版が出たら自動で切り替える（押している途中は、ホームに戻ってから）
var pendingUpdate = '';
async function checkUpdate() {
  try {
    const r = await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const v = (await r.json()).version;
    if (!v || v === VERSION.split(' ')[0]) return;
    // 同じ版への切り替えを10分以内にもう試していたら、くり返さない（ファイルの反映待ちで行ったり来たりしないように）
    const tried = await db.get('updTry'); if (tried && tried.v === v && Date.now() - tried.at < 10 * 60e3) return;
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) { try { await reg.update(); } catch {} }
    pendingUpdate = v;
    applyUpdate();
  } catch { /* つながらないときは何もしない */ }
}
async function applyUpdate() {
  if (!pendingUpdate || !['scrHome', 'scrSet', 'scrLock'].includes(document.querySelector('.scr:not([hidden])')?.id)) return;
  try { sessionStorage.setItem('samponUpdated', pendingUpdate); } catch {}
  await db.set('updTry', { v: pendingUpdate, at: Date.now() }).catch(() => {});
  if (S.screen !== 'scrLock' && document.querySelector('#scrLock[hidden]')) await db.set('lastActive', Date.now()).catch(() => {});
  setTimeout(() => location.reload(), 1200); // 新しい部品が届くのを少し待つ
}
$('optLockAfter').onchange = async (e) => { lockAfterMs = Number(e.target.value); await db.set('lockAfter', lockAfterMs); toast(`パスワードを聞くまで：${e.target.selectedOptions[0].textContent}`); };


// 最初にパスワードを決めたあと：パスキー（Face ID・指紋）を設定するか聞く
function askBio() {
  const box = document.createElement('div');
  box.append(el('<p class="sub" style="margin:0 4px 12px">設定すると、次から顔や指紋で開けます。あとで「設定」→「プライバシー」からも設定できます。</p>'));
  const yes = el('<button class="opt">🙂 パスキーを設定する</button>');
  yes.onclick = async () => {
    closeSheet();
    try { await bioRegister(); $('optBio').checked = true; toast('次から Face ID（指紋）で開けます'); }
    catch (e) { console.warn(e); toast('パスキーを設定できませんでした。あとで設定からもできます', 3000); }
  };
  box.append(yes);
  openSheet('パスキー（Face ID・指紋）を設定しますか？', box);
  $('btnSheetClose').textContent = 'あとで';
}


// 印刷・保存（押している途中でも、いま置いてあるハンコを入れたPDFで）
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function saveFile(f) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function printFile(f) {
  if (isIOS() && navigator.canShare && navigator.canShare({ files: [f] })) {
    toast('出てきたメニューの「プリント」を選んでください', 3500);
    try { await navigator.share({ files: [f] }); } catch (e) { if (!e || e.name !== 'AbortError') console.warn(e); }
    return;
  }
  const url = URL.createObjectURL(f), fr = document.createElement('iframe');
  fr.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
  fr.src = url; document.body.append(fr);
  fr.onload = () => setTimeout(() => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch { window.open(url, '_blank'); } }, 300);
  setTimeout(() => { fr.remove(); URL.revokeObjectURL(url); }, 120000);
}
async function currentFile() {
  if (S.screen === 'scrDone' && S.out) return S.out;
  if (!S.stamps.length) return new File([S.bytes], S.name, { type: 'application/pdf' });
  busy(true);
  try { return await buildOut(); } finally { busy(false); }
}
$('btnPrint').onclick = $('btnPrint2').onclick = async () => { try { printFile(await currentFile()); } catch (e) { console.error(e); toast('印刷できませんでした', 3000); } };
$('btnDl').onclick = async () => { try { saveFile(await currentFile()); } catch (e) { console.error(e); toast('保存できませんでした', 3000); } };

// ------------------------------------------------ 起動
(async function boot() {
  $('ver').textContent = VERSION;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  $('a2hs').hidden = !(isIOS && !standalone);
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
  try {
    S.seals = (await db.get('seals')) || [];
    S.defaultId = (await db.get('defaultId')) || '';
    S.held = defaultSeal();
    S.sizeMm = (await db.get('sizeMm')) || 18;
    S.bio = (await db.get('bio')) || null;
    const la = await db.get('lockAfter'); if (la !== undefined && la !== null) lockAfterMs = Number(la);
  } catch (err) { console.warn(err); }
  $('optSize').value = String(S.sizeMm);
  refreshSeal();
  S.screen = 'scrHome';
  if (await bioSupported()) { $('bioRow').hidden = false; $('bioNote').hidden = false; $('optBio').checked = !!S.bio; } else S.bio = null;
  $('optLockAfter').value = String(lockAfterMs);
  const hasPin = await db.get('pin'), last = await db.get('lastActive');
  // 前に使ってから「聞くまでの時間」がたっていなければ、パスワードを聞かない（即時は毎回聞く）
  if (!hasPin) lock('set');
  else if (lockAfterMs > 0 && last && Date.now() - last < lockAfterMs) { S.hiddenAt = last; show('scrHome'); }
  else lock('enter');
  try { const u = sessionStorage.getItem('samponUpdated'); if (u) { sessionStorage.removeItem('samponUpdated'); setTimeout(() => toast(`新しい版（${u}）になりました`, 2600), 400); } } catch {}
  setTimeout(checkUpdate, 3000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
})();
