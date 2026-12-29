// Tìm ảnh minh họa miễn phí (Openverse, dự phòng Wikimedia Commons) và tải ảnh về máy chủ.
const dns = require('dns').promises;
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UA = 'Quizzy/1.0 (vocabulary flashcards app)';
const MAX_BYTES = 6 * 1024 * 1024;
const TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

const extFor = (contentType) => TYPES[String(contentType || '').split(';')[0].trim().toLowerCase()] || null;

const cache = new Map();

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function openverse(q) {
  const j = await getJson(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=20&mature=false`);
  return (j.results || []).map((r) => ({
    thumb: r.thumbnail || r.url,
    url: r.url,
    title: r.title || '',
    credit: [r.creator, r.license ? `CC ${r.license.toUpperCase()}` : '', r.source].filter(Boolean).join(' · '),
  }));
}

async function commons(q) {
  const j = await getJson(
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q + ' filetype:bitmap')}&gsrnamespace=6&gsrlimit=20&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=400&format=json&formatversion=2`
  );
  return (j.query?.pages || [])
    .filter((p) => p.imageinfo?.[0]?.thumburl)
    .map((p) => {
      const ii = p.imageinfo[0];
      const artist = (ii.extmetadata?.Artist?.value || '').replace(/<[^>]+>/g, '').trim();
      return {
        thumb: ii.thumburl,
        url: ii.thumburl,
        title: p.title.replace(/^File:/, ''),
        credit: [artist, ii.extmetadata?.LicenseShortName?.value, 'Wikimedia Commons'].filter(Boolean).join(' · '),
      };
    });
}

async function search(q) {
  q = q.trim().slice(0, 100);
  if (!q) return { items: [] };
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  let source = 'openverse';
  let items = [];
  try {
    items = await openverse(q);
  } catch (err) {
    console.warn('[openverse]', err.message);
  }
  if (!items.length) {
    source = 'commons';
    items = await commons(q).catch((err) => {
      console.warn('[commons]', err.message);
      return [];
    });
  }
  const value = { source, items };
  if (items.length) cache.set(key, { value, expires: Date.now() + 6 * 3600 * 1000 });
  return value;
}

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) return /^(::1|fc|fd|fe80|::ffff:(127|10|192\.168|169\.254)\.)/i.test(ip) || ip === '::';
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Tải ảnh từ Internet về để ảnh không bị mất khi trang gốc thay đổi.
async function download(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('Đường dẫn ảnh không hợp lệ');
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Chỉ hỗ trợ đường dẫn http/https');
  const { address } = await dns.lookup(u.hostname);
  if (isPrivateIp(address)) throw new Error('Không được tải ảnh từ mạng nội bộ');
  const res = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.9,*/*;q=0.5' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Không tải được ảnh (HTTP ${res.status})`);
  const ext = extFor(res.headers.get('content-type'));
  if (!ext) throw new Error('Đường dẫn không phải là ảnh JPG/PNG/GIF/WEBP');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('Ảnh quá lớn (tối đa 6 MB)');
  return { buffer: buf, ext };
}

/* ---------- Tự tìm ảnh cho từ chưa có ảnh: tìm một lần rồi lưu về máy ---------- */
/** "to brush my hair" → "brush my hair"; phải khớp với imageQuery() trong public/app.js */
const imageQuery = (term) => String(term ?? '').replace(/\(.*?\)|\[.*?\]|\.{2,}|…/g, ' ').split('/')[0].trim().replace(/^to /i, '').replace(/\s+/g, ' ').slice(0, 100).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let auto = { file: null, dir: null, found: {}, bundled: {} };
function setAutoStore(file, dir, bundledFile) {
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return {};
    }
  };
  auto = { file, dir, found: read(file), bundled: read(bundledFile) };
}
/** Bị chặn vì gọi quá nhanh (429) thì chờ rồi thử lại */
async function patiently(fn) {
  for (const wait of [4000, 12000, 30000]) {
    try {
      return await fn();
    } catch (err) {
      if (!/429/.test(err.message)) throw err;
      await sleep(wait);
    }
  }
  return fn();
}
/** Openverse chỉ cho 10 lượt/ngày: hết lượt thì nghỉ 1 giờ */
let openverseOffUntil = 0;
async function openverseThumb(q) {
  if (Date.now() < openverseOffUntil) return null;
  try {
    return (await openverse(q))[0]?.thumb;
  } catch (err) {
    if (/429/.test(err.message)) openverseOffUntil = Date.now() + 3600 * 1000;
    throw err;
  }
}
/** Ảnh đầu bài Wikipedia, tối đa 50 từ mỗi lượt gọi */
async function wikiThumbs(words) {
  const title = (q) => q.replace(/[|#<>[\]{}_]/g, ' ').trim();
  const { query = {} } = await getJson(`https://en.wikipedia.org/w/api.php?action=query&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=500&pilimit=50&format=json&formatversion=2&titles=${encodeURIComponent(words.map(title).join('|'))}`);
  const to = new Map([...(query.normalized || []), ...(query.redirects || [])].map((x) => [x.from, x.to]));
  const thumbs = new Map((query.pages || []).map((p) => [p.title, p.thumbnail?.source]));
  return new Map(
    words.map((q) => {
      let t = title(q);
      for (let i = 0; i < 4 && to.has(t); i++) t = to.get(t);
      return [q, thumbs.get(t)];
    })
  );
}
const waiting = new Map(); // từ -> { promise, resolve }
let working = false;
async function work() {
  if (working) return;
  working = true;
  await sleep(200); // gom các từ được hỏi gần như cùng lúc
  while (waiting.size) {
    const words = [...waiting.keys()].slice(-20).reverse(); // từ hỏi sau cùng là từ đang xem: làm trước
    const thumbs = await patiently(() => wikiThumbs(words)).catch((err) => (console.warn('[ảnh]', err.message), new Map()));
    const queue = [...words];
    const one = async () => {
      for (let q; (q = queue.shift()); ) {
        let url = null;
        try {
          const src = thumbs.get(q) || (await openverseThumb(q));
          if (src) {
            const { buffer, ext } = await patiently(() => download(src));
            const name = `tu-tim-${crypto.createHash('md5').update(q).digest('hex').slice(0, 16)}.${ext}`;
            fs.writeFileSync(path.join(auto.dir, name), buffer);
            url = auto.found[q] = `/uploads/${name}`;
          }
        } catch (err) {
          console.warn('[ảnh]', q, err.message);
        }
        waiting.get(q).resolve(url);
        waiting.delete(q);
      }
    };
    await Promise.all([one(), one(), one()]);
    try {
      fs.writeFileSync(auto.file, JSON.stringify(auto.found, null, 1));
    } catch (err) {
      console.warn('[ảnh]', err.message);
    }
  }
  working = false;
}
/** Đường dẫn ảnh của một từ, hoặc null nếu không tìm được */
function autoImage(term) {
  const q = imageQuery(term);
  if (!q || auto.bundled[q]) return Promise.resolve(null);
  if (auto.found[q]) return Promise.resolve(auto.found[q]);
  if (!waiting.has(q)) {
    const w = {};
    w.promise = new Promise((r) => (w.resolve = r));
    waiting.set(q, w);
    work();
  }
  return waiting.get(q).promise;
}

module.exports = { search, download, extFor, autoImage, setAutoStore };
