// SOL monitor: يحلل فريم 15 دقيقة ويرسل تنبيه تيليجرام عند إشارة أو اختراق جديد
import fs from 'fs';
const TOKEN = process.env.TELEGRAM_TOKEN, CHAT = process.env.TELEGRAM_CHAT_ID;
const J = async u => { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } }); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };
const C = (t, o, h, l, c) => ({ t: +t, open: +o, high: +h, low: +l, close: +c });

// المصادر بالترتيب: OKX ثم Bybit ثم Binance (سيرفرات GitHub أمريكية وقد تُحجب Binance/Bybit)
const sources = [
  { n: 'OKX',
    candles: async () => (await J('https://www.okx.com/api/v5/market/candles?instId=SOL-USDT-SWAP&bar=15m&limit=300')).data.map(x => C(x[0], x[1], x[2], x[3], x[4])).reverse(),
    trades: async () => (await J('https://www.okx.com/api/v5/market/trades?instId=SOL-USDT-SWAP&limit=500')).data.map(x => ({ buy: x.side === 'buy', q: +x.sz })) },
  { n: 'Bybit',
    candles: async () => (await J('https://api.bybit.com/v5/market/kline?category=linear&symbol=SOLUSDT&interval=15&limit=300')).result.list.map(x => C(x[0], x[1], x[2], x[3], x[4])).reverse(),
    trades: async () => (await J('https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=SOLUSDT&limit=1000')).result.list.map(x => ({ buy: x.side === 'Buy', q: +x.size })) },
  { n: 'Binance',
    candles: async () => (await J('https://fapi.binance.com/fapi/v1/klines?symbol=SOLUSDT&interval=15m&limit=300')).map(x => C(x[0], x[1], x[2], x[3], x[4])),
    trades: async () => (await J('https://fapi.binance.com/fapi/v1/trades?symbol=SOLUSDT&limit=1000')).map(x => ({ buy: !x.isBuyerMaker, q: +x.qty })) },
];
async function first(kind) {
  for (const s of sources) { try { const d = await s[kind](); if (d.length) return { src: s.n, d }; } catch (e) { console.log(s.n, kind, 'failed:', e.message); } }
  throw new Error('no source for ' + kind);
}

// المؤشرات
const ema = (a, n) => { const k = 2 / (n + 1); let e = a[0]; return a.map((v, i) => i ? (e = v * k + e * (1 - k)) : e); };
function rsi(c, n = 14) { let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; d > 0 ? g += d : l -= d; } g /= n; l /= n;
  for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; } return l === 0 ? 100 : 100 - 100 / (1 + g / l); }
function macdHist(c) { const a = ema(c, 12), b = ema(c, 26), m = a.map((v, i) => v - b[i]), s = ema(m, 9); return m.at(-1) - s.at(-1); }
function atr(a, n = 14) { let t = 0; for (let i = 1; i < a.length; i++) { const p = a[i - 1].close, x = a[i]; const tr = Math.max(x.high - x.low, Math.abs(x.high - p), Math.abs(x.low - p)); t = i <= n ? t + tr / n : (t * (n - 1) + tr) / n; } return t; }
function levels(a, ref) { const w = a.slice(-120), H = [], L = [];
  for (let i = 3; i < w.length - 3; i++) { let h = true, l = true; for (let j = 1; j <= 3; j++) { if (w[i].high <= w[i - j].high || w[i].high <= w[i + j].high) h = false; if (w[i].low >= w[i - j].low || w[i].low >= w[i + j].low) l = false; } if (h) H.push(w[i].high); if (l) L.push(w[i].low); }
  const R = H.filter(v => v > ref), S = L.filter(v => v < ref);
  return { R: R.length ? Math.min(...R) : Math.max(...w.map(x => x.high)), S: S.length ? Math.max(...S) : Math.min(...w.map(x => x.low)) }; }

async function tg(text) {
  if (!TOKEN || !CHAT) { console.log('TELEGRAM secrets missing:\n' + text); return; }
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: CHAT, text }) });
  if (!r.ok) throw new Error('telegram ' + r.status + ' ' + await r.text());
}

if (process.env.TEST === 'true') { await tg('✅ اختبار: بوت مراقبة SOL يعمل'); }

const { src, d: raw } = await first('candles');
const a = raw.slice(0, -1);                       // نستبعد الشمعة الجارية ونحلل المغلقة فقط
const c = a.map(x => x.close), last = a.at(-1), prev = a.at(-2), price = last.close;
const R = rsi(c), H = macdHist(c), E = ema(c, 20).at(-1), A = atr(a);
let press = null, tsrc = '-';
try { const t = await first('trades'); tsrc = t.src; const b = t.d.filter(x => x.buy).reduce((s, x) => s + x.q, 0), T = t.d.reduce((s, x) => s + x.q, 0); press = T ? b / T * 100 : null; } catch (e) { console.log(e.message); }

const up = [price > E, R > 50, H > 0].filter(Boolean).length, dn = 3 - up;
const sig = up === 3 && press > 55 ? 'LONG' : dn === 3 && press !== null && press < 45 ? 'SHORT' : 'NONE';
const pv = levels(a.slice(0, -1), prev.close);
let bo = 'NONE';
if (last.close > pv.R) bo = 'UP'; else if (last.close < pv.S) bo = 'DOWN';

const key = `${sig}|${bo}|${bo !== 'NONE' ? last.t : ''}`;
const stateFile = 'state.json';
const old = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const f = (n, d = 3) => Number(n).toFixed(d);
console.log({ src, tsrc, price, R, H, E, A, press, sig, bo, key });

if (key !== old.key && (sig !== 'NONE' || bo !== 'NONE')) {
  const lines = ['◎ SOL/USDT — فريم 15 دقيقة', `السعر: ${f(price)}`];
  if (bo === 'UP') lines.push(`🚀 اختراق صاعد: إغلاق شمعة فوق المقاومة ${f(pv.R)}`);
  if (bo === 'DOWN') lines.push(`🔻 كسر هابط: إغلاق شمعة تحت الدعم ${f(pv.S)}`);
  if (sig !== 'NONE') {
    const dir = sig === 'LONG' ? 1 : -1, risk = 1.5 * A;
    lines.push(`${sig === 'LONG' ? '🟢 إشارة شراء (LONG)' : '🔴 إشارة بيع (SHORT)'}`,
      `دخول نظري: ${f(price)}`, `SL: ${f(price - dir * risk)}`, `TP1: ${f(price + dir * risk)}`, `TP2: ${f(price + dir * 2 * risk)}`);
  }
  lines.push(`RSI ${f(R, 1)} | MACD hist ${f(H)} | EMA20 ${f(E)} | ATR ${f(A)}`, `ضغط الشراء (آخر الصفقات): ${press === null ? '—' : f(press, 1) + '%'}`,
    `المصدر: ${src}`, 'إشارة فنية تجريبية وليست توصية مالية.');
  await tg(lines.join('\n'));
}
fs.writeFileSync(stateFile, JSON.stringify({ key, at: new Date().toISOString() }));
    
