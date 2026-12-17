/* =====================================================================
   ORO ANALYZER · lógica de la app
   Secciones (busca «/* ----------»): datos demo · indicadores · estrategia ·
   señales · backtest · niveles · gráfico · render · alertas · diario ·
   predicción · tiempo real · GC1! · informe · decisión · reglas · calendario
   ===================================================================== */
const $ = (i) => document.getElementById(i),
  V = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/* ---------- Mercado: oro o plata ---------- */
const MKS = {
  oro: { sym: "XAUUSDT", ws: "xauusdt", base: "XAU/USDT", fut: "GC1!", yh: "gc", spot: "XAU/USD", dec: 2, name: "oro", ic: "🥇" },
  plata: { sym: "XAGUSDT", ws: "xagusdt", base: "XAG/USDT", fut: "SI1!", yh: "si", spot: "XAG/USD", dec: 3, name: "plata", ic: "🥈" },
};
const MKT = (() => {
  try {
    return MKS[localStorage.getItem("mkt")] ? localStorage.getItem("mkt") : "oro";
  } catch (e) {
    return "oro";
  }
})();
const MK = MKS[MKT];
const f = (x, d) => (isFinite(x) ? Number(x).toFixed(d ?? MK.dec) : "—");
let tf = 15,
  minS = 4,
  data = [],
  S = [],
  lines = [],
  liveT = null,
  ticks = 0,
  alerted = 0,
  TFS = { 1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h", 1440: "1D" };

/* ---------- Datos demo (caminata aleatoria con regímenes) ---------- */
function gen(m) {
  let s = 11 + m,
    r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let p = 2650,
    t = Math.floor(Date.now() / 1000 / (m * 60)) * m * 60 - 1500 * m * 60,
    d = [],
    dr = 0,
    v = p * 0.0006 * Math.sqrt(m);
  for (let i = 0; i < 1500; i++) {
    if (r() < 0.03) dr = (r() - 0.5) * v * 0.5;
    const o = p,
      c = o + dr + (r() - 0.5) * 2 * v;
    d.push({
      time: (t += m * 60),
      open: o,
      high: Math.max(o, c) + r() * v * 0.6,
      low: Math.min(o, c) - r() * v * 0.6,
      close: c,
      volume: 500 + r() * 1500,
    });
    p = c;
  }
  return d;
}

/* ---------- Indicadores ---------- */
const ema = (a, n) => {
  const k = 2 / (n + 1);
  let e = a[0];
  return a.map((x, i) => (i ? (e = x * k + e * (1 - k)) : e));
};
function rsi(c, n = 14) {
  const o = Array(c.length).fill(50);
  let g = 0,
    l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1],
      u = Math.max(d, 0),
      w = Math.max(-d, 0);
    if (i <= n) {
      g += u / n;
      l += w / n;
    } else {
      g = (g * (n - 1) + u) / n;
      l = (l * (n - 1) + w) / n;
    }
    o[i] = l ? 100 - 100 / (1 + g / l) : 100;
  }
  return o;
}
function atr(d, n = 14) {
  const o = [];
  let a = 0;
  d.forEach((x, i) => {
    const tr = i
      ? Math.max(x.high - x.low, Math.abs(x.high - d[i - 1].close), Math.abs(x.low - d[i - 1].close))
      : x.high - x.low;
    a = i < n ? a + tr / n : (a * (n - 1) + tr) / n;
    o.push(a);
  });
  return o;
}
function macd(c) {
  const m = ema(c, 12).map((x, i) => x - ema(c, 26)[i]);
  return m;
}
function macdH(c) {
  const e12 = ema(c, 12),
    e26 = ema(c, 26),
    m = e12.map((x, i) => x - e26[i]),
    s = ema(m, 9);
  return m.map((x, i) => x - s[i]);
}
function bbMid(c, n = 20) {
  return c.map((_, i) => (i < n ? c[i] : c.slice(i - n + 1, i + 1).reduce((a, b) => a + b) / n));
}

/* ---------- Ajustes de estrategia (filtros y gestión), guardados en el navegador ---------- */
const STR = Object.assign(
  { prof: "auto", entry: "brk", stop: "atr", noAsia: true, htf: false, adx: false, part: false, rr: 1, cost: 0.3 },
  (() => {
    try {
      return JSON.parse(localStorage.getItem("str") || "{}");
    } catch (e) {
      return {};
    }
  })(),
);
/* v27: el objetivo pasa a 1:1 (modo preciso) una sola vez; después respeta lo que elija el usuario */
if (!STR.v27) {
  STR.rr = 1;
  STR.v27 = 1;
  try {
    localStorage.setItem("str", JSON.stringify(STR));
  } catch (e) {}
}
function ADX(d, n = 14) {
  const L = d.length,
    o = Array(L).fill(0);
  let tr = 0,
    pd = 0,
    md = 0,
    adx = 0;
  for (let i = 1; i < L; i++) {
    const u = d[i].high - d[i - 1].high,
      w = d[i - 1].low - d[i].low,
      t = Math.max(d[i].high - d[i].low, Math.abs(d[i].high - d[i - 1].close), Math.abs(d[i].low - d[i - 1].close)),
      P = u > w && u > 0 ? u : 0,
      M = w > u && w > 0 ? w : 0;
    if (i <= n) {
      tr += t;
      pd += P;
      md += M;
    } else {
      tr = tr - tr / n + t;
      pd = pd - pd / n + P;
      md = md - md / n + M;
    }
    const a = tr ? (100 * pd) / tr : 0,
      b = tr ? (100 * md) / tr : 0,
      dx = a + b ? (100 * Math.abs(a - b)) / (a + b) : 0;
    adx = i < 2 * n ? (adx * (i - 1) + dx) / i : (adx * (n - 1) + dx) / n;
    o[i] = adx;
  }
  return o;
}
/* Perfiles recomendados por temporalidad, medidos con ~2 meses de XAU/USDT real (5m/15m) y 6 meses (1h),
   R:R 1:2 y costo de 0.30 pts por operación incluido. Ver «Estrategia y backtesting». */
const PROFILES = {
  5: {
    entry: "brk",
    stop: "str",
    noAsia: true,
    htf: true,
    adx: true,
    res: "−0,04 R por operación en sep–dic 2026 (531 operaciones, acierta 36%): <b>ahora sin ventaja</b>. Antes daba +0,25 R",
  },
  15: {
    entry: "ret",
    stop: "atr",
    noAsia: true,
    htf: false,
    adx: false,
    vol: true,
    mr: true,
    res: "con el <b>filtro de volatilidad</b> y los <b>🔄 rebotes</b>: +0,15 R por operación en mar–dic 2026 (336 operaciones; primera parte +0,11 · última +0,21). Tendencia +0,11 R · rebotes +0,27 R con 56% de aciertos. <b>Con la media de 200 días y objetivo 1:1</b>: acierta 67%, +0,39 R por operación (94 operaciones, las dos mitades positivas)",
  },
  60: {
    entry: "brk",
    stop: "str",
    noAsia: true,
    htf: false,
    adx: false,
    res: "+0,14 R por operación (medido antes de octubre; no se volvió a medir) · 200 operaciones",
  },
};
/* resultados medidos en plata (XAG/USDT real, jul–dic 2026, mismas reglas, costo 0,005 $/onza) */
const RES_PLATA = {
  5: "−0,03 R por operación (primera mitad −0,11 · segunda +0,04) · 472 operaciones: sin ventaja",
  15: "con el <b>filtro de volatilidad</b>: +0,25 R por operación en jul–dic 2026 (140 operaciones; primera parte +0,05 · última +0,53)",
  60: null,
};
const costNow = () => (MKT === "plata" ? (STR.costS ?? 0.005) : +STR.cost || 0);
/* configuración efectiva: el perfil recomendado de la temporalidad, o la personalizada */
function eff() {
  if (STR.prof === "auto") {
    const p = PROFILES[tf] && MKT === "plata" ? { ...PROFILES[tf], res: RES_PLATA[tf], mr: false } : PROFILES[tf];
    return p
      ? { ...p, auto: true }
      : { entry: "brk", stop: "atr", noAsia: tf <= 60, htf: false, adx: false, auto: true, res: null };
  }
  return { entry: STR.entry, stop: STR.stop, noAsia: STR.noAsia, htf: STR.htf, adx: STR.adx, auto: false, res: null };
}
/* tendencia de la temporalidad mayor SIN mirar el futuro: usa la última vela mayor ya cerrada */
function HTF(d, sec, k) {
  const S2 = sec * k,
    b = [],
    idx = [];
  for (const x of d) {
    const t = Math.floor(x.time / S2) * S2,
      l = b.at(-1);
    if (l && l.time === t) l.close = x.close;
    else b.push({ time: t, close: x.close });
    idx.push(b.length - 1);
  }
  const c = b.map((x) => x.close),
    e1 = ema(c, 20),
    e2 = ema(c, 50);
  return idx.map((j) => (j > 0 ? (e1[j - 1] > e2[j - 1] ? 1 : -1) : 0));
}
const UPKS = { 1: 5, 5: 3, 15: 4, 60: 4, 240: 6, 1440: 5 };
/* ---------- Calidad de la entrada: 6 comprobaciones → estrellas ---------- */
function quality(g) {
  if (!g) return null;
  if (g.kind === "mr") {
    const P = window.P,
      ck = [
        [true, "🔄 Rebote: fuera de la banda de Bollinger"],
        [true, "RSI(2) extremo"],
        [true, "Mercado lateral (ADX ≤ 20)"],
        [true, "Volatilidad alta (filtro medido)"],
        [true, "Sesión de Londres o Nueva York"],
        [!!P && P.dir === g.dir, "La predicción va a favor"],
      ],
      k = ck.filter((x) => x[0]).length;
    return { ck, k, st: k >= 6 ? 3 : 2, lab: k >= 6 ? "Excelente" : "Buena" };
  }
  const d = data,
    i = g.i,
    A = atr(d)[i],
    T = UPKS[tf] ? HTF(d, tf * 60, UPKS[tf]) : null,
    X = ADX(d),
    lv = levels(d),
    P = window.P,
    h = g.h ?? new Date(d[i].time * 1000).getUTCHours();
  const ck = [
    [g.score >= 5, "Confluencia completa (5/5)"],
    [!!T && T[i] === g.dir, "A favor de la temporalidad mayor"],
    [h >= 7 && h < 20, "Sesión de Londres o Nueva York"],
    [X[i] >= 20, "Mercado con tendencia (ADX ≥ 20)"],
    [lv.some(([p]) => Math.abs(p - g.entry) <= 0.6 * A), "Cerca de un nivel clave"],
    [!!P && P.dir === g.dir, "La predicción va a favor"],
  ];
  const k = ck.filter((x) => x[0]).length,
    st = k >= 5 ? 3 : k >= 4 ? 2 : 1;
  return { ck, k, st, lab: st === 3 ? "Excelente" : st === 2 ? "Buena" : "Débil" };
}
const stars = (n) => "★".repeat(n) + "☆".repeat(3 - n);
/* posición del ATR actual entre el de las ~900 velas anteriores (0 = el más bajo, 1 = el más alto).
   Medido en oro y plata 15m: las señales con volatilidad por debajo de la mitad (VP < 0,5) perdían dinero. */
function volPct(A, W = 900) {
  return A.map((v, i) => {
    let lo = 0,
      n = 0;
    for (let j = Math.max(0, i - W); j <= i; j++) {
      n++;
      if (A[j] < v) lo++;
    }
    return lo / n;
  });
}
/* ---------- Señales por confluencia (5 factores) ---------- */
function signals(d, min) {
  const E = eff(),
    c = d.map((x) => x.close),
    e20 = ema(c, 20),
    e50 = ema(c, 50),
    e200 = ema(c, 200),
    R = rsi(c),
    A = atr(d),
    H = macdH(c),
    B = bbMid(c),
    out = [],
    L = d.length;
  let last = -99;
  if (d === data) window.PENDSET = null;
  const X = E.adx ? ADX(d) : null,
    T = E.htf && UPKS[tf] ? HTF(d, tf * 60, UPKS[tf]) : null,
    VP = E.vol ? volPct(A) : null,
    RR = +STR.rr || 2;
  for (let i = 210; i < L; i++) {
    if (i - last < 6) continue;
    let b = 0,
      s = 0;
    if (e20[i] > e50[i] && c[i] > e200[i]) b++;
    if (e20[i] < e50[i] && c[i] < e200[i]) s++; // tendencia EMA
    if (R[i] > 50 && R[i] < 70 && R[i] > R[i - 1]) b++;
    if (R[i] < 50 && R[i] > 30 && R[i] < R[i - 1]) s++; // RSI momentum
    if (H[i] > 0 && H[i] > H[i - 1]) b++;
    if (H[i] < 0 && H[i] < H[i - 1]) s++; // MACD
    if (c[i] > B[i]) b++;
    if (c[i] < B[i]) s++; // Bollinger (media)
    const w = d.slice(i - 10, i);
    if (c[i] > Math.max(...w.map((q) => q.high))) b++;
    if (c[i] < Math.min(...w.map((q) => q.low))) s++; // BOS
    const dir = b >= min && b > s ? 1 : s >= min && s > b ? -1 : 0;
    if (!dir) continue;
    const h = new Date(d[i].time * 1000).getUTCHours();
    if (E.noAsia && tf <= 60 && (h < 7 || h >= 20)) continue; // filtro: sesión de Asia
    if (X && X[i] < 20) continue; // filtro: mercado lateral (ADX < 20)
    if (T && T[i] !== dir) continue; // filtro: a favor de la temporalidad mayor
    if (VP && VP[i] < 0.5) continue; // filtro: volatilidad baja (medido: ahí la estrategia pierde)
    /* entrada: en la ruptura (cierre de la vela) o esperando un retroceso a la EMA 20 (máx. 6 velas) */
    let j = i,
      e = c[i],
      fill = false;
    if (E.entry === "ret") {
      j = -1;
      let inv = false;
      for (let k = i + 1; k <= Math.min(L - 1, i + 6); k++) {
        const lv = e20[k - 1];
        if (dir > 0 ? d[k].low <= lv : d[k].high >= lv) {
          j = k;
          e = dir > 0 ? Math.min(d[k].open, lv) : Math.max(d[k].open, lv);
          break;
        }
        if (dir > 0 ? d[k].close < e50[k] : d[k].close > e50[k]) {
          inv = true;
          break;
        }
      } // se invalida si cruza la EMA 50
      if (j < 0) {
        last = i;
        if (d === data && !inv && i + 6 > L - 1)
          window.PENDSET = { dir, i, time: d[i].time, lv: e20[L - 2], left: i + 6 - (L - 1), score: Math.max(b, s), h };
        continue;
      }
      fill = true;
    }
    /* stop: 1.5 × ATR o detrás del último mínimo/máximo (entre 0.5 y 3 ATR) */
    let rk = 1.5 * A[i];
    if (E.stop === "str") {
      const ww = d.slice(Math.max(0, j - 10), j + 1),
        ext = dir > 0 ? Math.min(...ww.map((q) => q.low)) : Math.max(...ww.map((q) => q.high));
      rk = Math.min(Math.max(Math.abs(e - ext) + 0.1 * A[i], 0.5 * A[i]), 3 * A[i]);
    }
    last = j;
    out.push({
      i: j,
      si: i,
      time: d[j].time,
      dir,
      entry: e,
      sl: e - dir * rk,
      tp1: e + dir * RR * rk,
      tp2: e + dir * (RR + 1) * rk,
      risk: rk,
      score: Math.max(b, s),
      h,
      fill,
    });
  }
  /* 🔄 Rebote (reversión a la media): fuera de la banda de Bollinger (2σ) con RSI(2) extremo, en mercado lateral
     (ADX ≤ 20), Londres/Nueva York y volatilidad alta. Objetivo: la media de 20; stop 1,5 × ATR; máximo 12 velas. */
  if (E.mr) {
    const R2 = rsi(c, 2),
      X2 = X || ADX(d);
    let lm = -99;
    for (let i = 30; i < L; i++) {
      if (i - lm < 3 || X2[i] > 20) continue;
      const h = new Date(d[i].time * 1000).getUTCHours();
      if (h < 7 || h >= 20) continue;
      if (VP && VP[i] < 0.5) continue;
      const m = B[i];
      let v = 0;
      for (let j = i - 19; j <= i; j++) v += (c[j] - m) ** 2;
      const sd = Math.sqrt(v / 20),
        dir = c[i] < m - 2 * sd && R2[i] < 5 ? 1 : c[i] > m + 2 * sd && R2[i] > 95 ? -1 : 0;
      if (!dir) continue;
      const e = c[i],
        rk = 1.5 * A[i],
        tp = dir > 0 ? Math.max(m, e + 0.3 * A[i]) : Math.min(m, e - 0.3 * A[i]);
      lm = i;
      out.push({ i, si: i, time: d[i].time, dir, entry: e, sl: e - dir * rk, tp1: tp, tp2: tp, risk: rk, score: 5, h, fill: false, kind: "mr", hold: 12 });
    }
    out.sort((a, b) => a.i - b.i);
  }
  return out;
}

/* ---------- Backtest: costos incluidos, gestión opcional (parcial en +1R y stop a la entrada) ----------
   Conservador: si en una misma vela toca stop y objetivo, cuenta como pérdida. */
function backtest(d, sg) {
  const RR = +STR.rr || 2,
    tr = [];
  sg.forEach((g) => {
    const mr = g.kind === "mr",
      sl = g.entry - g.dir * g.risk,
      tp = mr ? g.tp1 : g.entry + g.dir * RR * g.risk,
      b1 = g.entry + g.dir * g.risk,
      part = STR.part && !mr,
      lim = mr ? g.i + 1 + g.hold : g.i + 300;
    let res = g.fill && (g.dir > 0 ? d[g.i].low <= sl : d[g.i].high >= sl) ? -1 : null,
      be = false;
    for (let j = g.i + 1; res === null && j < Math.min(d.length, lim); j++) {
      const x = d[j],
        stop = be ? g.entry : sl,
        hs = g.dir > 0 ? x.low <= stop : x.high >= stop,
        ht = g.dir > 0 ? x.high >= tp : x.low <= tp;
      if (hs) {
        res = part && be ? 0.5 : -1;
        break;
      }
      if (ht) {
        res = mr ? Math.abs(tp - g.entry) / g.risk : part ? 0.5 + 0.5 * RR : RR;
        break;
      }
      if (part && !be && (g.dir > 0 ? x.high >= b1 : x.low <= b1)) be = true;
    }
    /* rebote sin resultado en 12 velas: se cierra al precio de ese momento */
    if (res === null && mr && lim < d.length) res = ((d[lim - 1].close - g.entry) * g.dir) / g.risk;
    if (res !== null)
      tr.push({
        r: res - costNow() / g.risk,
        h: g.h ?? new Date(d[g.i].time * 1000).getUTCHours(),
        dir: g.dir,
        i: g.i,
      });
  });
  const st = (a) => {
    const n = a.length,
      w = a.filter((t) => t.r > 0).length,
      sum = a.reduce((s, t) => s + t.r, 0),
      gp = a.filter((t) => t.r > 0).reduce((s, t) => s + t.r, 0),
      gl = -a.filter((t) => t.r < 0).reduce((s, t) => s + t.r, 0);
    return { n, wr: n ? (w / n) * 100 : 0, exp: n ? sum / n : 0, pf: gl ? gp / gl : 0, tot: sum };
  };
  let eq = 0,
    pk = 0,
    dd = 0;
  const cur = [0];
  tr.forEach((t) => {
    eq += t.r;
    cur.push(eq);
    pk = Math.max(pk, eq);
    dd = Math.max(dd, pk - eq);
  });
  const cut = Math.floor(d.length * 0.7);
  return {
    ...st(tr),
    dd,
    cur,
    asia: st(tr.filter((t) => t.h < 7 || t.h >= 20)),
    lon: st(tr.filter((t) => t.h >= 7 && t.h < 13)),
    ny: st(tr.filter((t) => t.h >= 13 && t.h < 20)),
    buy: st(tr.filter((t) => t.dir > 0)),
    sell: st(tr.filter((t) => t.dir < 0)),
    ins: st(tr.filter((t) => t.i < cut)),
    oos: st(tr.filter((t) => t.i >= cut)),
    days: d.length > 1 ? (d.at(-1).time - d[0].time) / 86400 : 0,
  };
}
function btHTML(B, lbl) {
  const RR = +STR.rr || 2,
    be = STR.part ? null : 100 / (1 + RR),
    cR = (v) => `<b class="${v > 0 ? "up" : v < 0 ? "dn" : ""}">${v > 0 ? "+" : ""}${f(v, 2)} R</b>`,
    tile = (k, v) => `<div class="kp"><span>${k}</span><b>${v}</b></div>`;
  const row = (k, x) =>
    `<tr><td>${k}</td><td>${x.n}</td><td>${x.n ? f(x.wr, 0) + "%" : "—"}</td><td>${x.n ? cR(x.exp) : "—"}</td></tr>`;
  return `<div class="mu" style="font-size:11.5px;margin-bottom:8px">${lbl} · ${f(B.days, 0)} días · costo ${f(costNow(), MK.dec)} pts/oper. incluido</div>
 <div class="kps">${tile("Operaciones", B.n)}${tile("Win rate", f(B.wr, 1) + "%")}${tile("Por operación", cR(B.exp))}${tile("Profit factor", f(B.pf))}${tile("Drawdown", f(B.dd, 1) + " R")}${tile("Resultado", cR(B.tot))}</div>
 <table class="bt2"><tr><th></th><th>Oper.</th><th>Acierto</th><th>Por oper.</th></tr>${row("Asia", B.asia)}${row("Londres", B.lon)}${row("Nueva York", B.ny)}${row("Compras", B.buy)}${row("Ventas", B.sell)}${row("Primer 70%", B.ins)}${row("Último 30% (prueba)", B.oos)}</table>
 <div class="mu" style="font-size:11px;margin-top:6px">${STR.part ? "Con parcial en +1R el acierto sube, pero cada ganancia es menor: mira «Por operación»." : `Con R:R 1:${RR} necesitas ~${f(be, 0)}% de aciertos para no perder.`} Si «Último 30%» empeora mucho frente a «Primer 70%», la mejora puede ser casualidad.</div>`;
}

/* ---------- Niveles ---------- */
function levels(d) {
  const hi = [],
    lo = [];
  for (let i = 5; i < d.length - 5; i++) {
    let h = 1,
      l = 1;
    for (let k = 1; k <= 5; k++) {
      if (d[i].high <= d[i - k].high || d[i].high <= d[i + k].high) h = 0;
      if (d[i].low >= d[i - k].low || d[i].low >= d[i + k].low) l = 0;
    }
    if (h) hi.push(d[i].high);
    if (l) lo.push(d[i].low);
  }
  const p = d.at(-1).close,
    o = [];
  hi.slice(-40)
    .filter((x) => x > p)
    .sort((a, b) => a - b)
    .slice(0, 2)
    .forEach((x, i) => o.push([x, "R" + (i + 1), "#EF4444"]));
  lo.slice(-40)
    .filter((x) => x < p)
    .sort((a, b) => b - a)
    .slice(0, 2)
    .forEach((x, i) => o.push([x, "S" + (i + 1), "#10B981"]));
  const sg = d.slice(-150),
    H = Math.max(...sg.map((x) => x.high)),
    L = Math.min(...sg.map((x) => x.low));
  [0.382, 0.5, 0.618].forEach((r) => o.push([L + (H - L) * r, "Fib " + r, "#E0B84F"]));
  return o;
}

/* ---------- Gráfico ---------- */
const chart = LightweightCharts.createChart($("ch"), {
  autoSize: true,
  layout: { fontSize: 12 },
  timeScale: { timeVisible: true, borderVisible: false, barSpacing: 9, minBarSpacing: 2, rightOffset: 12 },
  rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.22 } },
});
const cs = chart.addCandlestickSeries({
  upColor: "#10B981",
  downColor: "#EF4444",
  borderVisible: true,
  borderUpColor: "#10B981",
  borderDownColor: "#EF4444",
  wickUpColor: "#10B981",
  wickDownColor: "#EF4444",
});
const vol = chart.addHistogramSeries({
  priceFormat: { type: "volume" },
  priceScaleId: "vol",
  priceLineVisible: false,
  lastValueVisible: false,
});
chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
const l20 = chart.addLineSeries({ color: "#E0B84F", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
const l50 = chart.addLineSeries({ color: "#3B82F6", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
const l200 = chart.addLineSeries({ color: "#A78BFA", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
function theme() {
  chart.applyOptions({
    layout: { background: { color: V("--pn") }, textColor: V("--mu"), fontFamily: "Inter, system-ui, sans-serif" },
    grid: { vertLines: { color: V("--gr") }, horzLines: { color: V("--gr") } },
    rightPriceScale: { borderColor: V("--bd") },
    timeScale: { borderColor: V("--bd") },
    crosshair: {
      vertLine: { color: V("--mu2"), labelBackgroundColor: V("--pr") },
      horzLine: { color: V("--mu2"), labelBackgroundColor: V("--pr") },
    },
  });
}

/* ---------- Render ---------- */
function render() {
  const c = data.map((x) => x.close),
    e20 = ema(c, 20),
    e50 = ema(c, 50),
    e200 = ema(c, 200),
    A = atr(data),
    n = data.length - 1;
  cs.setData(data);
  vol.setData(
    data.map((x) => ({
      time: x.time,
      value: x.volume,
      color: x.close >= x.open ? "rgba(16,185,129,.35)" : "rgba(239,68,68,.35)",
    })),
  );
  l20.setData(data.map((x, i) => ({ time: x.time, value: e20[i] })));
  l50.setData(data.map((x, i) => ({ time: x.time, value: e50[i] })));
  l200.setData(data.map((x, i) => ({ time: x.time, value: e200[i] })));
  S = signals(data, minS);
  cs.setMarkers(
    CLEAN
      ? []
      : S.map((g) => ({
          time: g.time,
          position: g.dir > 0 ? "belowBar" : "aboveBar",
          color: g.dir > 0 ? "#10B981" : "#EF4444",
          shape: g.dir > 0 ? "arrowUp" : "arrowDown",
          text: g.dir > 0 ? "C" : "V",
        })),
  );
  lines.forEach((l) => cs.removePriceLine(l));
  lines = (CLEAN ? [] : levels(data)).map(([p, t, col]) =>
    cs.createPriceLine({ price: p, color: col, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: t }),
  );
  // Señal
  const g = S.at(-1),
    Q = quality(g);
  window.Q = Q;
  const hU = new Date().getUTCHours(),
    asiaP = eff().noAsia && tf <= 60 && (hU < 7 || hU >= 20);
  window.ASIAP = asiaP;
  const pausa = asiaP
    ? `<div class="pz">⏸ <b>Señales en pausa: sesión de Asia.</b> El filtro «Evitar sesión de Asia» está activo. Vuelven a las 07:00 UTC (apertura de Londres). Puedes desactivarlo en «Estrategia y backtesting».</div>`
    : "";
  $("sg").innerHTML =
    pausa +
    (g
      ? `<div class="big ${g.dir > 0 ? "up" : "dn"}">${g.dir > 0 ? "▲ COMPRA" : "▼ VENTA"} <span class="mu" style="font-size:12px">${g.score}/5 · hace ${n - g.i} velas</span></div>
 <div class="qbar q${Q.st}"><b>${stars(Q.st)}</b> Entrada ${Q.lab.toLowerCase()} <span class="mu">(${Q.k}/6)</span></div>
 <div class="qck">${Q.ck.map(([ok, t]) => `<span class="${ok ? "up" : "mu"}">${ok ? "✔" : "·"} ${t}</span>`).join("")}</div>
 ${[
   ["Entrada", g.entry],
   ["Stop loss", g.sl],
   ["TP1 (1:" + (+STR.rr || 2) + ")", g.tp1],
   ["TP2 (1:" + ((+STR.rr || 2) + 1) + ")", g.tp2],
 ]
   .map(([a, b]) => `<div class="row"><span class="mu">${a}</span><b>${f(b)}</b></div>`)
   .join("")}`
      : '<span class="mu">Sin señales con este filtro.</span>');
  // Sesgo
  const up = e20[n] > e50[n] && e50[n] > e200[n],
    dn = e20[n] < e50[n] && e50[n] < e200[n],
    str = Math.min(100, (Math.abs(e20[n] - e50[n]) / A[n]) * 50),
    av = A.slice(-100).reduce((a, b) => a + b) / 100,
    vr = A[n] / av;
  const h = new Date().getUTCHours(),
    ses = h < 7 ? "Asia" : h < 12 ? "Londres" : h < 16 ? "Londres + Nueva York" : h < 21 ? "Nueva York" : "Asia";
  $("bi").innerHTML = [
    ["Tendencia", up ? '<span class="up">Alcista</span>' : dn ? '<span class="dn">Bajista</span>' : "Lateral"],
    ["Fuerza", f(str, 0) + "/100"],
    ["ATR (14)", f(A[n])],
    ["Volatilidad", vr > 1.25 ? "Alta" : vr < 0.8 ? "Baja" : "Normal"],
    ["Sesión activa (UTC)", ses],
    ["RSI", f(rsi(c)[n], 1)],
  ]
    .map(([a, b]) => `<div class="row"><span class="mu">${a}</span><b>${b}</b></div>`)
    .join("");
  pos();
  strip();
  predictUI();
  // Backtest
  const B = BH ? BH.B : backtest(data, S);
  if (B.n >= 20) window.BWR = B.wr;
  $("bt").innerHTML = btHTML(B, BH ? BH.lbl : "Datos del gráfico (" + (TFN[tf] || tf) + ")");
  const mx = Math.max(...B.cur, 1),
    mn = Math.min(...B.cur, 0),
    pts = B.cur
      .map((v, i) => `${(i / Math.max(B.cur.length - 1, 1)) * 300},${75 - ((v - mn) / (mx - mn || 1)) * 70}`)
      .join(" ");
  $("eq").innerHTML = `<polyline points="${pts}" fill="none" stroke="${V("--au")}" stroke-width="1.5"/>`;
  // Alerta
  if (g && g.i === (ALR.close ? n - 1 : n) && g.time !== alerted && liveT && !BH) {
    alerted = g.time;
    const DD = window.DEC;
    if (Q.st >= ALR.min && DD && (DD.v === "buy" || DD.v === "sell")) entryAlert(g, Q);
  }
}
function pos() {
  const g = S.at(-1);
  if (!g) {
    $("ps").innerHTML = "";
    return;
  }
  const risk = ($("cap").value * $("rk").value) / 100,
    m = +$("mu").value,
    n = Math.floor(risk / (g.risk * m));
  const RL = window.RULES,
    lim = Math.min(+RC.x || Infinity, RL && isFinite(RL.leftDay) ? Math.max(0, RL.leftDay) : Infinity);
  $("ps").innerHTML =
    `<div class="row"><span class="mu">Riesgo USD</span><b>${f(risk)}</b></div><div class="row"><span class="mu">Riesgo por contrato</span><b>${f(g.risk * m)}</b></div><div class="row"><span class="mu">Contratos máx.</span><b>${isFinite(lim) ? Math.min(n, Math.floor(lim / (g.risk * m))) : n}</b></div>${isFinite(lim) && g.risk * m > lim ? `<div class="pz" style="margin-top:8px">⚠️ Un contrato arriesga $${f(g.risk * m, 0)} y tu máximo ahora es $${f(lim, 0)} (riesgo por operación o lo que queda del día). Usa un contrato más pequeño (${MKT === "plata" ? "SIL" : "MGC"}) o no operes.</div>` : ""}`;
}

/* ---------- Alertas ---------- */
let AC;
addEventListener("pointerdown", () => {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    AC.resume();
    navigator.wakeLock && navigator.wakeLock.request("screen").catch(() => {});
  } catch (e) {}
});
let VOL = (() => {
  try {
    const v = localStorage.getItem("vol");
    return v === null ? 0.6 : +v;
  } catch (e) {
    return 0.6;
  }
})();
function beep(rep = 1, hz = 880) {
  try {
    navigator.vibrate && navigator.vibrate(rep > 1 ? [200, 90, 200, 90, 350] : [250, 100, 250]);
    if (!AC || VOL <= 0) return;
    for (let k = 0; k < rep; k++) {
      const t = AC.currentTime + k * 0.38,
        o = AC.createOscillator(),
        g = AC.createGain();
      o.type = "sine";
      o.frequency.value = hz + (k ? 220 : 0);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, VOL), t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g);
      g.connect(AC.destination);
      o.start(t);
      o.stop(t + 0.32);
    }
  } catch (e) {}
}
/* ---------- Control de volumen de la alerta ---------- */
function volUI() {
  const v = Math.round(VOL * 100);
  $("vol").value = v;
  $("vv").textContent = v ? v + "%" : "Silencio";
  $("vm").textContent = v ? "🔔" : "🔕";
  $("vol").style.setProperty("--p", v + "%");
}
$("vol").oninput = (e) => {
  VOL = +e.target.value / 100;
  try {
    localStorage.setItem("vol", VOL);
  } catch (er) {}
  volUI();
};
$("vol").onchange = () => beep();
$("vt").onclick = () => {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    AC.resume();
  } catch (e) {}
  beep();
};
let VOL0 = 0.6;
$("vm").onclick = () => {
  if (VOL > 0) {
    VOL0 = VOL;
    VOL = 0;
  } else VOL = VOL0 || 0.6;
  try {
    localStorage.setItem("vol", VOL);
  } catch (er) {}
  volUI();
};
volUI();
let toastT = 0;
function toast(t, ms = 3500) {
  const e = $("toast");
  e.textContent = t;
  e.style.display = "block";
  clearTimeout(toastT);
  toastT = setTimeout(() => (e.style.display = "none"), ms);
}

/* ---------- Datos reales desde el backend (si falla, usa demo) ---------- */
async function load(fit) {
  if (SRC !== "api" && !liveFail && (await loadLive(fit))) return;
  try {
    const r = await fetch("/api/candles?sym=" + MK.yh + "&tf=" + tf);
    if (!r.ok) throw 0;
    const j = await r.json();
    data = j.candles;
    $("src").textContent =
      j.provider.toUpperCase() +
      " · " +
      j.symbol +
      (liveFail && SRC !== "api" ? " · ⏳ sin tiempo real aquí, reintentando…" : "");
  } catch (e) {
    data = gen(tf);
    $("src").textContent = "DEMO (backend sin datos)";
  }
  render();
  if (fit) zoom();
}
/* ---------- Auto-actualización ---------- */
function tick() {
  const d = data.at(-1),
    v = d.close * 0.0004 * Math.sqrt(tf);
  if (++ticks % 8 === 0)
    data.push({ time: d.time + tf * 60, open: d.close, high: d.close, low: d.close, close: d.close, volume: 500 });
  const x = data.at(-1);
  x.close += (Math.random() - 0.5) * v;
  x.high = Math.max(x.high, x.close);
  x.low = Math.min(x.low, x.close);
  render();
}
$("lv").onclick = () => {
  if (liveT) {
    clearInterval(liveT);
    liveT = null;
    $("lv").textContent = "▶ Auto-actualizar";
    $("lv").classList.remove("on");
  } else {
    liveT = setInterval(() => {
      if (!document.hidden && (SRC === "api" || liveFail)) load(false);
    }, 30000);
    $("lv").textContent = "⏸ Pausar";
    $("lv").classList.add("on");
  }
};

/* ---------- Controles ---------- */
$("tfs").innerHTML = Object.entries(TFS)
  .map(([m, l]) => `<button data-m="${m}">${l}</button>`)
  .join("");
$("tfs").onclick = (e) => {
  const m = e.target.dataset.m;
  if (!m) return;
  tf = +m;
  [...$("tfs").children].forEach((b) => b.classList.toggle("on", b.dataset.m === m));
  load(true);
};
$("ms").onchange = (e) => {
  minS = +e.target.value;
  render();
};
["cap", "rk", "mu"].forEach((i) => ($(i).oninput = pos));
$("th").onclick = () => {
  const l = document.documentElement.dataset.theme === "light";
  document.documentElement.dataset.theme = l ? "dark" : "light";
  try {
    localStorage.setItem("th", l ? "dark" : "light");
  } catch (e) {}
  theme();
  render();
};
$("csv").onchange = (e) => {
  const fl = e.target.files[0];
  if (!fl) return;
  const r = new FileReader();
  r.onload = () => {
    const rows = r.result
      .split(/\r?\n/)
      .map((l) => l.split(/[,;\t]/))
      .map((a) => {
        const t = isNaN(a[0]) ? Date.parse(a[0]) / 1000 : +a[0] > 1e11 ? +a[0] / 1000 : +a[0];
        return { time: t, open: +a[1], high: +a[2], low: +a[3], close: +a[4], volume: +a[5] || 0 };
      })
      .filter((x) => x.time > 0 && x.close > 0)
      .sort((a, b) => a.time - b.time)
      .filter((x, i, a) => !i || x.time > a[i - 1].time);
    if (rows.length < 250) {
      toast("Se necesitan ≥250 velas (tiempo,open,high,low,close,volumen)");
      return;
    }
    wsClose();
    if (liveT) $("lv").click();
    data = rows;
    $("src").textContent = "CSV: " + fl.name;
    render();
    zoom();
  };
  r.readAsText(fl);
};

/* ---------- Noticias: calendario económico real (USD, impacto alto y medio) ---------- */
function calFallback() {
  const d = new Date(),
    fr = d.getUTCDay() === 5 && d.getUTCDate() <= 7;
  $("nw").innerHTML =
    (fr
      ? '<div class="warn" style="margin:0 0 8px">⚠️ Hoy es primer viernes del mes: posible NFP. Evita operar cerca de la publicación.</div>'
      : "") +
    [
      ["FOMC / tasas Fed", "8 veces al año"],
      ["NFP (empleo EE. UU.)", "1.er viernes del mes"],
      ["CPI (inflación)", "Mensual, ~día 10–15"],
      ["Discursos del presidente de la Fed", "Variable"],
    ]
      .map(([a, b]) => `<div class="row"><span>${a}</span><span class="mu">${b}</span></div>`)
      .join("") +
    '<div style="margin-top:8px"><a class="btn" target="_blank" rel="noopener" href="https://www.tradingview.com/economic-calendar/">Calendario económico oficial</a></div><div class="mu" style="font-size:11px;margin-top:6px">Las fechas exactas no se obtienen en vivo aquí: confírmalas en el calendario.</div>';
}
let CAL = null,
  CALW = {};
async function loadCal() {
  try {
    const r = await fetch("/api/calendario");
    if (!r.ok) throw 0;
    CAL = (await r.json()).eventos || [];
    calUI();
  } catch (e) {
    if (!CAL) {
      calFallback();
      window.NEWS = null;
    }
  }
}
function calUI() {
  if (!CAL) return;
  const now = Date.now() / 1000,
    hhmm = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    dia = (t) => {
      const d = new Date(t * 1000),
        h = new Date(),
        m = new Date(Date.now() + 864e5);
      return d.toDateString() === h.toDateString()
        ? "Hoy"
        : d.toDateString() === m.toDateString()
          ? "Mañana"
          : d.toLocaleDateString([], { weekday: "long", day: "numeric" });
    },
    rel = (t) => {
      const s = t - now,
        mn = Math.round(Math.abs(s) / 60),
        x =
          mn < 60
            ? `${mn} min`
            : mn < 2880
              ? `${Math.floor(mn / 60)} h${mn % 60 ? " " + (mn % 60) + " min" : ""}`
              : `${Math.round(mn / 1440)} días`;
      return s > 0 ? `en ${x}` : `hace ${x}`;
    };
  const hi = CAL.filter((e) => e.impacto === "High"),
    soon = hi.find((e) => e.t - now <= 1800 && now - e.t <= 900),
    nxt = hi.find((e) => e.t > now);
  window.NEWS = {
    block: !!soon,
    msg: soon
      ? `📅 ${soon.titulo} ${soon.t > now ? rel(soon.t) : "acaba de salir (" + rel(soon.t) + ")"}: espera a que pase la volatilidad.`
      : "",
    next: nxt ? `${nxt.titulo} · ${dia(nxt.t).toLowerCase()} ${hhmm(nxt.t)} (${rel(nxt.t)})` : "",
  };
  hi.forEach((e) => {
    const k = e.t + e.titulo;
    if (e.t > now && e.t - now <= 900 && !CALW[k]) {
      CALW[k] = 1;
      beep(1);
      toast(`📅 ${e.titulo} ${rel(e.t)}: cuidado con la volatilidad`, 7000);
      if (typeof sysNotify === "function")
        sysNotify("📅 Noticia de alto impacto", `${e.titulo} ${rel(e.t)} (${hhmm(e.t)})`);
    }
  });
  const up = CAL.filter((e) => e.t > now - 3600).slice(0, 10);
  let last = "";
  $("nw").innerHTML =
    (window.NEWS.block ? `<div class="pz rstop" style="margin-bottom:8px">⛔ <b>${window.NEWS.msg}</b></div>` : "") +
    (up.length
      ? up
          .map((e) => {
            const d = dia(e.t),
              hd = d !== last ? `<div class="cald">${d}</div>` : "";
            last = d;
            return (
              hd +
              `<div class="cal${e.t < now ? " past" : ""}"><span class="calh">${hhmm(e.t)}</span><span class="cali ${e.impacto === "High" ? "hi" : "md"}" title="Impacto ${e.impacto === "High" ? "alto" : "medio"}"></span><span class="calt">${esc(e.titulo)}${e.pronostico || e.anterior ? `<small>pronóstico ${esc(e.pronostico || "—")} · anterior ${esc(e.anterior || "—")}</small>` : ""}</span><span class="calr">${rel(e.t)}</span></div>`
            );
          })
          .join("")
      : '<div class="mu">No quedan noticias importantes de EE. UU. esta semana.</div>') +
    '<div class="mu" style="font-size:11px;margin-top:8px">Fuente: Forex Factory · hora de tu dispositivo · ● rojo = impacto alto, ● ámbar = medio. Las señales se pausan 30 min antes y 15 min después de una noticia de impacto alto.</div>';
}
loadCal();
setInterval(loadCal, 1800000);
setInterval(() => {
  if (!document.hidden) calUI();
}, 30000);
/* ---------- Diario ---------- */
let J = [];
try {
  J = JSON.parse(localStorage.getItem("j") || "[]");
} catch (e) {}
function jr() {
  const m = +$("mu").value,
    w = J.filter((t) => t.p > 0).length,
    tot = J.reduce((a, t) => a + t.p, 0);
  $("js").innerHTML =
    `${J.length} trades · ${J.length ? f((w / J.length) * 100, 0) : 0}% ganadores · <b class="${tot >= 0 ? "up" : "dn"}">${f(tot)} USD</b>`;
  $("jt").innerHTML = J.slice(-8)
    .reverse()
    .map(
      (t) =>
        `<tr><td>${t.d > 0 ? "C" : "V"}</td><td>${f(t.e)}→${f(t.x)}<div class="mu" style="font-size:10.5px">${t.mk ? esc(typeof mname === "function" ? mname(t.mk) : t.mk) : ""}${t.q ? " · " + esc(t.q) : ""}${t.ts0 && t.ts1 ? " · ⏱ " + fmtD(t.ts1 - t.ts0) : ""}${{ tp: " · 🎯 TP", sl: " · 🛑 SL", time: " · ⏱ tiempo", manual: " · ✋ manual", reg: " · real" }[t.how] || ""}</div></td><td class="${t.p >= 0 ? "up" : "dn"}">${f(t.p)}</td></tr>`,
    )
    .join("");
}
/* ---------- Diario: abrir una simulación con SL/TP o registrar una operación ya cerrada ---------- */
/* temporizador: cronómetro de cada simulación y cierre por tiempo opcional */
function jlim() {
  const v = +$("jlim").value;
  return v > 0 ? Math.round(v * 60) : 0;
}
try {
  const v = localStorage.getItem("jlim");
  if (v) $("jlim").value = v;
} catch (e) {}
$("jlim").addEventListener("change", () => {
  try {
    localStorage.setItem("jlim", $("jlim").value);
  } catch (e) {}
});
const fmtT = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    x = s % 60,
    p = (v) => String(v).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`;
};
const fmtD = (s) => {
  const mn = Math.max(1, Math.round(s / 60));
  return mn >= 60 ? `${Math.floor(mn / 60)} h${mn % 60 ? " " + (mn % 60) + " min" : ""}` : `${mn} min`;
};
setInterval(() => {
  const now = Date.now() / 1000;
  let due = false;
  document.querySelectorAll(".tmr").forEach((e) => {
    const s = +e.dataset.s,
      l = +e.dataset.l,
      p = +e.dataset.p,
      el = now - s;
    e.textContent = p ? `⏳ ${fmtT(el)}` : l ? `⏱ ${fmtT(el)} · quedan ${fmtT(l - el)}` : `⏱ ${fmtT(el)}`;
    e.classList.toggle("late", !!l && !p && l - el < 60);
  });
  T.forEach((o) => {
    if (o.lim && !o.pend && now - o.ts >= o.lim) due = true;
  });
  if (due && data.length) manage();
}, 1000);
let JM = "o";
const CTN = { 100: "GC", 10: "MGC", 1: "oz" };
const qlab = (z) => `${z} ${CTN[+$("mu").value] || ""}`;
$("jm").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  JM = b.dataset.m;
  [...$("jm").children].forEach((x) => x.classList.toggle("on", x === b));
  $("jform").className = "jform " + JM;
  $("ja").textContent = JM === "o" ? "▶ Abrir" : "+ Registrar";
  $("jhint").textContent =
    JM === "o"
      ? "Deja «Entrada» vacía para entrar al precio actual. Si pones otro precio, queda como orden pendiente hasta que el mercado llegue. Se cierra sola en el SL o el TP, con aviso."
      : "Anota una operación que ya terminó: entrada, precio de salida y contratos.";
};
$("juse").onclick = () => {
  const g = S.at(-1);
  if (!g) {
    toast("No hay señal para usar");
    return;
  }
  $("jd").value = String(g.dir);
  $("je").value = g.entry.toFixed(2);
  $("jsl").value = g.sl.toFixed(2);
  $("jtp").value = g.tp1.toFixed(2);
};
$("ja").onclick = () => {
  const d = +$("jd").value,
    z = Math.max(1, +$("jz").value || 1),
    mult = +$("mu").value * z,
    now = data.at(-1) ? data.at(-1).close : 0;
  if (JM === "c") {
    const e = +$("je").value,
      x = +$("jx").value;
    if (!e || !x) {
      toast("Pon el precio de entrada y el de salida");
      return;
    }
    J.push({ d, e, x, p: (x - e) * d * mult, mk: mkey(), q: qlab(z), ts1: Math.floor(Date.now() / 1000), how: "reg" });
    try {
      localStorage.setItem("j", JSON.stringify(J));
    } catch (er) {}
    $("je").value = "";
    $("jx").value = "";
    jr();
    toast("Operación registrada en el Diario");
    return;
  }
  const A = atr(data).at(-1) || 1,
    typed = +$("je").value,
    e = typed || now,
    sl = +$("jsl").value,
    tp = +$("jtp").value,
    far = typed && Math.abs(typed - now) > Math.max(0.25 * A, 0.05);
  if (!sl || !tp) {
    toast("Pon el stop loss y el take profit");
    return;
  }
  if (d > 0 ? !(sl < e && tp > e) : !(sl > e && tp < e)) {
    toast(
      d > 0
        ? "En una compra: SL por debajo y TP por encima de la entrada"
        : "En una venta: SL por encima y TP por debajo de la entrada",
    );
    return;
  }
  const ts = Math.floor(Date.now() / 1000),
    o = { d, e, sl, tp, t: data.at(-1).time, ts, mk: mkey(), tf, m: mult, q: qlab(z), man: 1, lim: jlim() };
  if (far) o.pend = typed > now ? 1 : -1;
  T.push(o);
  sv();
  manage();
  $("je").value = "";
  $("jsl").value = "";
  $("jtp").value = "";
  const lejos =
    far && Math.abs(typed - now) / now > 0.008
      ? ` Ojo: el precio actual de ${mname(mkey())} es ${f(now)}. Si usas precios del ${MK.fut.slice(0, 2)} de TradingView, elige la fuente «${MK.fut} estimado».`
      : "";
  if (far)
    toast(
      `⏳ Orden pendiente: se activa cuando ${mname(mkey())} llegue a ${f(e)} (ahora ${f(now)}).` + lejos,
      lejos ? 9000 : 5000,
    );
  else toast(`${d > 0 ? "▲ Compra" : "▼ Venta"} simulada abierta a ${f(e)} · SL ${f(sl)} · TP ${f(tp)}`);
};
/* exportar a Excel (CSV con «;» y coma decimal), copia de seguridad y restauración */
function dl(name, text, type) {
  const b = new Blob([text], { type }),
    a = document.createElement("a");
  a.href = URL.createObjectURL(b);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}
const hoyStr = () => new Date().toISOString().slice(0, 10);
$("jcsv").onclick = () => {
  if (!J.length) {
    toast("El Diario está vacío");
    return;
  }
  const n = (v) => String(+(+v).toFixed(2)).replace(".", ","),
    dt = (s) => (s ? new Date(s * 1000).toLocaleString() : "");
  const rows = [
    [
      "Apertura",
      "Cierre",
      "Mercado",
      "Dirección",
      "Entrada",
      "Salida",
      "Contratos",
      "Resultado USD",
      "Duración (min)",
      "Cierre por",
      "Tipo",
    ],
  ].concat(
    J.map((t) => [
      dt(t.ts0),
      dt(t.ts1),
      t.mk ? mname(t.mk) : "",
      t.d > 0 ? "Compra" : "Venta",
      n(t.e),
      n(t.x),
      t.q || "",
      n(t.p),
      t.ts0 && t.ts1 ? n((t.ts1 - t.ts0) / 60) : "",
      { tp: "Take profit", sl: "Stop loss", time: "Tiempo", manual: "Manual", reg: "Registro" }[t.how] || "",
      t.sim ? "Simulada" : "Real",
    ]),
  );
  dl(
    `diario-oro-${hoyStr()}.csv`,
    "﻿" + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n"),
    "text/csv;charset=utf-8",
  );
  toast("Diario descargado para Excel");
};
$("jbak").onclick = () => {
  dl(
    `copia-oro-${hoyStr()}.json`,
    JSON.stringify(
      {
        app: "oro-analyzer",
        v: 1,
        fecha: new Date().toISOString(),
        J,
        T,
        PL,
        STR,
        ALR,
        RC: typeof RC !== "undefined" ? RC : null,
      },
      null,
      1,
    ),
    "application/json",
  );
  toast("Copia de seguridad descargada");
};
$("jres").onchange = (e) => {
  const fl = e.target.files[0];
  if (!fl) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const b = JSON.parse(r.result);
      if (b.app !== "oro-analyzer" || !Array.isArray(b.J)) throw 0;
      J.splice(0, J.length, ...b.J);
      T.splice(0, T.length, ...(b.T || []));
      PL.splice(0, PL.length, ...(b.PL || []));
      if (b.STR) Object.assign(STR, b.STR);
      if (b.ALR) Object.assign(ALR, b.ALR);
      if (b.RC && typeof RC !== "undefined") Object.assign(RC, b.RC);
      sv();
      saveStr();
      alrSave();
      if (typeof rcSave === "function") rcSave();
      jr();
      strUI();
      if (typeof rcUI === "function") rcUI();
      render();
      toast(`Copia restaurada: ${J.length} operaciones`);
    } catch (er) {
      toast("Ese archivo no es una copia válida de Oro Analyzer");
    }
    e.target.value = "";
  };
  r.readAsText(fl);
};
let jclrT = 0;
$("jclr").onclick = () => {
  const b = $("jclr");
  if (Date.now() - jclrT > 4000) {
    jclrT = Date.now();
    b.textContent = "¿Seguro? Toca otra vez";
    b.classList.add("warn2");
    setTimeout(() => {
      if (Date.now() - jclrT >= 3900) {
        b.textContent = "🗑 Borrar";
        b.classList.remove("warn2");
      }
    }, 4000);
    return;
  }
  J.splice(0);
  T.splice(0);
  PL.splice(0);
  sv();
  jr();
  manage();
  jclrT = 0;
  b.textContent = "🗑 Borrar";
  b.classList.remove("warn2");
  toast("Diario borrado");
};
function closeAlert(o, ex, hs, pnl) {
  const side = o.d > 0 ? "Compra" : "Venta",
    tt = hs === "time" ? "⏱ Tiempo cumplido" : hs ? "🛑 Stop loss" : "🎯 Take profit";
  beep(hs ? 1 : 2);
  toast(`${tt} · ${side} ${f(o.e)} → ${f(ex)} · ${pnl >= 0 ? "+" : ""}${f(pnl)} USD`);
  if (typeof sysNotify === "function")
    sysNotify(
      `${tt} · ${side} simulada`,
      `Entrada ${f(o.e)} → salida ${f(ex)} · resultado ${pnl >= 0 ? "+" : ""}${f(pnl)} USD`,
    );
}

$("lk").onchange = (e) => {
  $("lka").href = e.target.value;
  try {
    localStorage.setItem("lk", e.target.value);
  } catch (er) {}
};
try {
  const v = localStorage.getItem("lk");
  if (v && [...$("lk").options].some((o) => o.value === v)) {
    $("lk").value = v;
    $("lka").href = v;
  }
} catch (e) {}
/* ---------- Decisión ahora: une señal, calidad, predicción, noticias, reglas y sesión en un solo veredicto ---------- */
function decide() {
  const n = data.length - 1,
    g = S.at(-1),
    Q = window.Q,
    P = window.P,
    NW = window.NEWS,
    RU = window.RULES,
    ag = g ? n - g.i : 99,
    RR = +STR.rr || 2,
    E = eff();
  if (RU && RU.stop) return { v: "stop", t: "NO OPERES MÁS HOY", why: RU.stop };
  if (NW && NW.block) return { v: "wait", t: "ESPERA", why: NW.msg };
  const TD = RC.ma ? window.TEND : null;
  const DG = danger(Date.now() / 1000);
  if (DG)
    return {
      v: "wait",
      t: "ESPERA",
      why: DG.why + (DG.left ? ` Termina en ${DG.left} min.` : ""),
      hint: "Puedes quitar este filtro en «Reglas de la cuenta», pero en estas horas es donde más fácil saltan los stops.",
    };
  if (window.ASIAP)
    return {
      v: "wait",
      t: "ESPERA",
      why: "Sesión de Asia: las señales están en pausa hasta las 07:00 UTC (apertura de Londres).",
    };
  const ps = window.PENDSET;
  if (ps) {
    const A = atr(data)[n] || 1,
      lv = ps.lv;
    let rk = 1.5 * A;
    if (E.stop === "str") {
      const ww = data.slice(-11),
        ext = ps.dir > 0 ? Math.min(...ww.map((q) => q.low)) : Math.max(...ww.map((q) => q.high));
      rk = Math.min(Math.max(Math.abs(lv - ext) + 0.1 * A, 0.5 * A), 3 * A);
    }
    if (P && P.dir === -ps.dir)
      return { v: "wait", t: "ESPERA", why: "Hay una señal esperando retroceso, pero la predicción va en contra." };
    if (TD && TD.dir === -ps.dir) return against(ps.dir, TD);
    const zr = sizeFor(lv, lv - ps.dir * rk);
    if (zr.n < 1) return tooBig(zr);
    return {
      v: "ready",
      dir: ps.dir,
      sz: zr,
      t: ps.dir > 0 ? "POSIBLE COMPRA (esperando)" : "POSIBLE VENTA (esperando)",
      why: `Señal ${ps.dir > 0 ? "alcista" : "bajista"} confirmada. Espera que el precio vuelva a ${f(lv)} (EMA 20). Se cancela en ${ps.left} vela${ps.left === 1 ? "" : "s"} o si cruza la EMA 50.`,
      e: lv,
      sl: lv - ps.dir * rk,
      tp: lv + ps.dir * RR * rk,
      tp2: lv + ps.dir * (RR + 1) * rk,
    };
  }
  if (g && ag <= 2) {
    if (!Q || Q.st < 2)
      return {
        v: "wait",
        t: "ESPERA",
        why: `Hay ${g.dir > 0 ? "compra" : "venta"}, pero la entrada es débil (${Q ? Q.k : 0}/6 comprobaciones).`,
        Q,
      };
    if (P && P.dir === -g.dir && g.kind !== "mr") return { v: "wait", t: "ESPERA", why: "La señal y la predicción se contradicen.", Q };
    if (TD && TD.dir === -g.dir) return against(g.dir, TD, Q);
    const zg = sizeFor(g.entry, g.sl);
    if (zg.n < 1) return tooBig(zg, Q);
    return {
      v: g.dir > 0 ? "buy" : "sell",
      dir: g.dir,
      sz: zg,
      t: g.kind === "mr" ? (g.dir > 0 ? "🔄 REBOTE: COMPRA" : "🔄 REBOTE: VENTA") : g.dir > 0 ? "SEÑAL DE COMPRA" : "SEÑAL DE VENTA",
      hint: g.kind === "mr" ? `Rebote hacia la media: objetivo único TP1. Si en ${g.hold} velas (${(g.hold * tf) / 60} h) no llega, cierra al precio que haya.` : undefined,
      why: Q.ck
        .filter((x) => x[0])
        .map((x) => x[1])
        .slice(0, 3)
        .join(" · "),
      Q,
      e: g.entry,
      sl: g.sl,
      tp: g.tp1,
      tp2: g.tp2,
    };
  }
  return {
    v: "wait",
    t: "ESPERA",
    why: g
      ? `Sin señal reciente. La última fue ${g.dir > 0 ? "compra" : "venta"} hace ${ag} velas.`
      : "Sin señales con la configuración actual.",
    hint:
      P && P.dir
        ? `🔮 La predicción es ${P.dir > 0 ? "alcista" : "bajista"} (${f(P.conf, 0)}%), pero no hay señal que la confirme.`
        : "",
  };
}
function against(dir, TD, Q) {
  return {
    v: "wait",
    t: "ESPERA",
    Q,
    why: `Hay ${dir > 0 ? "compra" : "venta"}, pero va contra la tendencia diaria: ${MK.fut.slice(0, 2)} está ${TD.dir > 0 ? "por encima" : "por debajo"} de su media de 200 días (${TD.dist > 0 ? "+" : ""}${TD.dist}%).`,
    hint: "Regla de Paul Tudor Jones. En las pruebas, las señales a favor ganaron +0,51 R y las de en contra perdieron −0,22 R. Puedes quitarla en «Reglas de la cuenta».",
  };
}
/* tendencia diaria (media de 200 días del futuro), se pide al servidor cada hora */
window.TEND = null;
async function loadTend() {
  try {
    const r = await fetch("/api/tendencia?sym=" + MK.yh);
    if (r.ok) {
      window.TEND = await r.json();
      try {
        strip();
      } catch (e) {}
    }
  } catch (e) {}
}
setTimeout(loadTend, 1500);
setInterval(loadTend, 3600000);
function tooBig(z, Q) {
  return {
    v: "wait",
    t: "ESPERA",
    Q,
    why: `Hay señal, pero el stop está a ${f(z.pts)} pts: con 1 ${z.nm} arriesgarías $${f(z.r1, 0)}, más que tu máximo de $${f(z.lim, 0)}. Esta entrada no encaja con tu cuenta.`,
  };
}
const DICON = { buy: "▲", sell: "▼", ready: "⏳", wait: "⏸", stop: "⛔" };
function strip() {
  const D = decide();
  if (weekend(Date.now() / 1000) && D.v !== "stop") {
    D.v = "wait";
    D.t = "MERCADO CERRADO";
    D.why = "Fin de semana: " + MK.fut.slice(0, 2) + " y Lucid están cerrados. Abren el domingo a las 18:00 de Nueva York (23:00 en Londres).";
    D.hint = "El gráfico sigue con el " + MK.base + " de Binance, que se mueve poco el fin de semana. Puedes simular igual desde el panel de predicción.";
    D.e = D.sl = D.tp = D.tp2 = D.Q = D.sz = null;
  }
  window.DEC = D;
  const lv = [
    ["Entrada", D.e],
    ["Stop loss", D.sl],
    ["TP1", D.tp],
    ["TP2", D.tp2],
  ].filter((x) => x[1] != null);
  $("dv").innerHTML =
    `<div class="dv v-${D.v}"><div class="dvt">${DICON[D.v]} ${D.t}${D.Q ? ` <span class="qs${D.Q.st}">${stars(D.Q.st)}</span>` : ""}</div><div class="dvw">${D.why}</div>
  ${lv.length ? `<div class="dvl">${lv.map(([a, b]) => `<div><span>${a}</span><b class="${a.startsWith("Stop") ? "dn" : a.startsWith("TP") ? "up" : ""}">${f(b)}</b></div>`).join("")}</div>` : ""}
  ${D.sz ? `<div class="dvz">📏 Máximo <b>${D.sz.n} ${D.sz.nm}</b> · riesgo $${f(D.sz.n * D.sz.r1, 0)} (1 ${D.sz.nm} = $${f(D.sz.r1, 0)})</div>` : ""}
  ${D.sz ? `<div class="dvp">🎲 <b>No es una orden ni algo seguro.</b> En las pruebas gana ~${f(window.BWR || 40, 0)}% de las veces; rachas de 3–5 pérdidas son normales. Opera solo si tú también lo ves.</div>` : ""}
  ${D.hint ? `<div class="dvh">${D.hint}</div>` : ""}
  ${D.e != null ? `<button id="dsim" class="dsim">${D.v === "ready" ? "⏳ Simular orden pendiente" : "▶ Simular esta entrada"}</button>` : ""}
  <div class="dvx">${window.NEWS && window.NEWS.next ? `📅 ${window.NEWS.next}` : ""}${window.RULES && window.RULES.line ? `<span>${window.RULES.line}</span>` : ""}</div></div>`;
  const e = $("strip");
  e.innerHTML = `<b class="sv-${D.v}">${DICON[D.v]} ${D.t}</b>${D.Q ? `<b class="qs${D.Q.st}">${stars(D.Q.st)}</b>` : ""}${D.e != null ? `<span>Entrada ${f(D.e)}</span><span class="dn">SL ${f(D.sl)}</span><span class="up">TP ${f(D.tp)}</span>` : `<span class="mu">${D.why}</span>`}`;
}
$("dv").addEventListener("click", (e) => {
  if (e.target.id !== "dsim") return;
  const D = window.DEC;
  if (!D || D.e == null) return;
  const now = data.at(-1).close,
    d = D.dir;
  const o = {
    d,
    e: D.v === "ready" ? D.e : now,
    sl: D.sl,
    tp: D.tp,
    t: data.at(-1).time,
    ts: Math.floor(Date.now() / 1000),
    mk: mkey(),
    tf,
    m: +$("mu").value,
    q: qlab(1),
    man: 1,
    lim: jlim(),
  };
  if (D.v === "ready") o.pend = D.e > now ? 1 : -1;
  else if (d > 0 ? !(o.sl < o.e && o.tp > o.e) : !(o.sl > o.e && o.tp < o.e)) {
    toast("El precio ya se alejó de la entrada: espera la próxima señal");
    return;
  }
  T.push(o);
  sv();
  manage();
  toast(
    D.v === "ready"
      ? `⏳ Orden pendiente a ${f(o.e)} · SL ${f(o.sl)} · TP ${f(o.tp)}`
      : `${d > 0 ? "▲ Compra" : "▼ Venta"} simulada a ${f(o.e)} · SL ${f(o.sl)} · TP ${f(o.tp)}`,
  );
});
$("nav").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.k === "i") {
    openInf();
    return;
  }
  document.body.dataset.tab = b.dataset.k;
  [...$("nav").children].forEach((x) => x.classList.toggle("on", x === b));
  scrollTo(0, 0);
};
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

const HN = 10;
function fx(d = data) {
  const c = d.map((x) => x.close);
  return { c, e20: ema(c, 20), e50: ema(c, 50), e200: ema(c, 200), R: rsi(c), H: macdH(c), A: atr(d), B: bbMid(c) };
}
function sc(F, i) {
  const { c, e20, e50, e200, R, H, A, B } = F,
    y = c.slice(i - 19, i + 1),
    m = y.reduce((a, b) => a + b) / 20;
  let sl = 0;
  y.forEach((v, k) => (sl += (k - 9.5) * (v - m)));
  sl /= 665;
  const g = Math.sign;
  const fs = [
    [e20[i] > e50[i] ? 1 : -1, "EMA 20 " + (e20[i] > e50[i] ? "sobre" : "bajo") + " EMA 50"],
    [c[i] > e200[i] ? 1 : -1, "Precio " + (c[i] > e200[i] ? "sobre" : "bajo") + " EMA 200"],
    [
      0.5 * g(H[i]) + 0.5 * g(H[i] - H[i - 1]),
      "MACD " + (H[i] > 0 ? "positivo" : "negativo") + (H[i] > H[i - 1] ? " y subiendo" : " y bajando"),
    ],
    [
      R[i] > 70 ? -0.5 : R[i] < 30 ? 0.5 : (R[i] - 50) / 25,
      "RSI " + f(R[i], 0) + (R[i] > 70 ? " (sobrecompra)" : R[i] < 30 ? " (sobreventa)" : ""),
    ],
    [Math.max(-1, Math.min(1, (sl * 20) / A[i])), "Momentum de 20 velas " + (sl > 0 ? "al alza" : "a la baja")],
    [c[i] > B[i] ? 0.5 : -0.5, "Precio " + (c[i] > B[i] ? "sobre" : "bajo") + " media Bollinger"],
  ];
  return { s: fs.reduce((a, x) => a + x[0], 0) / 5.5, fs };
}
function hist(F) {
  let w = 0,
    n = 0;
  const L = data.length,
    cs = [];
  for (let i = Math.max(210, L - 700); i < L - HN; i++) {
    const s = sc(F, i).s;
    if (Math.abs(s) < 0.25) continue;
    n++;
    const ok = Math.sign(data[i + HN].close - data[i].close) === Math.sign(s);
    if (ok) w++;
    cs.push([s, ok]);
  }
  return { n, wr: n ? (w / n) * 100 : 0, cs };
}
/* confianza calibrada: % de aciertos real de lecturas parecidas (misma dirección y fuerza similar) */
function calib(h, s) {
  if (Math.abs(s) < 0.25) return { c: null, n: 0, k: "" };
  const sim = h.cs.filter(([v]) => Math.sign(v) === Math.sign(s) && Math.abs(Math.abs(v) - Math.abs(s)) <= 0.15);
  if (sim.length >= 20)
    return { c: (sim.filter((x) => x[1]).length / sim.length) * 100, n: sim.length, k: "parecidos" };
  const same = h.cs.filter(([v]) => Math.sign(v) === Math.sign(s));
  return same.length >= 20
    ? { c: (same.filter((x) => x[1]).length / same.length) * 100, n: same.length, k: "de la misma dirección" }
    : { c: null, n: same.length, k: "" };
}
function predict() {
  const F = fx(),
    L = data.length - 1,
    { s, fs } = sc(F, L),
    A = F.A[L],
    p = data[L].close;
  let dir = Math.abs(s) < 0.25 ? 0 : Math.sign(s);
  const HH = hist(F),
    CB = calib(HH, s),
    weak = dir && CB.c !== null && CB.c < 50 ? { raw: dir, c: CB.c } : null;
  if (weak) dir = 0; /* si lecturas así acertaron menos de la mitad, no hay ventaja */
  return {
    dir,
    weak,
    s,
    fs,
    A,
    p,
    h: HH,
    cb: CB,
    conf: CB.c === null ? 50 : CB.c,
    mv: A * Math.sqrt(HN),
    t1: p + dir * 0.5 * A * Math.sqrt(HN),
    t2: p + dir * A * Math.sqrt(HN),
    mk: mkey(),
    tf,
    at: Date.now(),
    hi: higher(),
  };
}

/* ---------- Mercado analizado y confirmación en temporalidad mayor ---------- */
const TFN = { 1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h", 1440: "1D", 7200: "5D", 10080: "1S" },
  UPK = { 1: 5, 5: 3, 15: 4, 60: 4, 240: 6, 1440: 5 };
function mkey() {
  const t = $("src").textContent;
  if (t.startsWith("CSV")) return "CSV";
  if (SRC === "api" || liveFail) return MK.spot;
  return SRC === "gc" && APP ? MK.fut : BASEK;
}
function mname(k) {
  return k === "GC1!" || k === "SI1!" ? k + " estimado" : k;
}
function agg(d, k) {
  const sec = k * tf * 60,
    o = [];
  for (const x of d) {
    const b = Math.floor(x.time / sec) * sec,
      l = o.at(-1);
    if (l && l.time === b) {
      l.high = Math.max(l.high, x.high);
      l.low = Math.min(l.low, x.low);
      l.close = x.close;
      l.volume += x.volume;
    } else o.push({ time: b, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume });
  }
  return o;
}
function higher() {
  const k = UPK[tf];
  if (!k) return null;
  const d = agg(data, k);
  if (d.length < 60) return null;
  const r = sc(fx(d), d.length - 1);
  return { tf: TFN[tf * k] || tf * k + "m", dir: Math.abs(r.s) < 0.25 ? 0 : Math.sign(r.s), s: r.s };
}

/* ---------- Predicción + operaciones simuladas ---------- */
function zoom() {
  const n = data.length,
    b = innerWidth < 600 ? 55 : 110;
  chart.timeScale().setVisibleLogicalRange({ from: n - b, to: n + 14 });
}
$("zi").onclick = () => chart.timeScale().applyOptions({ barSpacing: chart.timeScale().options().barSpacing * 1.3 });
$("zo").onclick = () =>
  chart.timeScale().applyOptions({ barSpacing: Math.max(0.5, chart.timeScale().options().barSpacing / 1.3) });
$("zr").onclick = zoom;
const pj = [2, 1, 1].map((w, k) =>
  chart.addLineSeries({
    color: "#E0B84F",
    lineWidth: w,
    lineStyle: k ? 3 : 2,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  }),
);
function proj(P) {
  const d = data.at(-1),
    t2 = d.time + HN * tf * 60,
    col = P.dir > 0 ? "#10B981" : P.dir < 0 ? "#EF4444" : "#E0B84F",
    mid = P.p + P.dir * 0.75 * P.mv;
  pj.forEach((s, k) => {
    s.applyOptions({ color: col });
    s.setData([
      { time: d.time, value: P.p },
      { time: t2, value: mid + (k ? (k == 1 ? 0.5 : -0.5) * P.mv : 0) },
    ]);
  });
}
let T = [],
  PL = [];
try {
  T = JSON.parse(localStorage.getItem("pt") || "[]");
  PL = JSON.parse(localStorage.getItem("pl") || "[]");
} catch (e) {}
const sv = () => {
  try {
    localStorage.setItem("pt", JSON.stringify(T));
    localStorage.setItem("pl", JSON.stringify(PL));
    localStorage.setItem("j", JSON.stringify(J));
  } catch (e) {}
};
/* diferencia de precio para seguir una operación de GC1! estimado viendo PAXG (o al revés): ambos salen del mismo feed */
function mkDelta(mk, cur) {
  if (mk === cur) return 0;
  if (mk === MK.fut && cur === BASEK && OFF !== null && OFF !== undefined) return +OFF;
  if (mk === BASEK && cur === MK.fut) return -APP;
  return null;
}
function manage() {
  let ch = 0;
  const m = +$("mu").value,
    cur = mkey();
  T.forEach((o) => {
    o.mk = o.mk || cur;
  });
  PL.forEach((p) => {
    p.mk = p.mk || cur;
  });
  const nowP = data.at(-1).close;
  T = T.filter((o) => {
    const dl = mkDelta(o.mk, cur);
    if (dl === null) return true;
    const P0 = nowP + dl;
    /* orden pendiente: se activa cuando el precio llega a la entrada (solo con precios posteriores a crearla) */
    if (o.pend) {
      let act = o.pend > 0 ? P0 >= o.e : P0 <= o.e;
      if (!act)
        for (const x of data) {
          if (x.time < o.ts) continue;
          if (o.pend > 0 ? x.high + dl >= o.e : x.low + dl <= o.e) {
            act = true;
            break;
          }
        }
      if (!act) return true;
      o.pend = 0;
      o.ts = Math.floor(Date.now() / 1000);
      ch = 1;
      beep(1);
      toast(`✅ Orden activada: ${o.d > 0 ? "compra" : "venta"} a ${f(o.e)}`);
      if (typeof sysNotify === "function")
        sysNotify(
          "✅ Orden simulada activada",
          `${o.d > 0 ? "Compra" : "Venta"} a ${f(o.e)} · SL ${f(o.sl)} · TP ${f(o.tp)}`,
        );
    }
    const ts = o.ts || o.t + (o.tf || tf) * 60;
    /* 1) velas que empezaron DESPUÉS de abrir; 2) el precio en vivo de la vela actual */
    const cand = data
      .filter((x) => x.time >= ts)
      .map((x) => ({ high: x.high + dl, low: x.low + dl }))
      .concat([{ high: P0, low: P0 }]);
    for (const x of cand) {
      const hs = o.d > 0 ? x.low <= o.sl : x.high >= o.sl,
        ht = o.d > 0 ? x.high >= o.tp : x.low <= o.tp;
      if (hs || ht) {
        const ex = hs ? o.sl : o.tp,
          pnl = (ex - o.e) * o.d * (o.m || m);
        J.push({
          d: o.d,
          e: o.e,
          x: ex,
          p: pnl,
          mk: o.mk,
          q: o.q,
          ts0: o.ts,
          ts1: Math.floor(Date.now() / 1000),
          how: hs ? "sl" : "tp",
          sim: 1,
        });
        ch = 1;
        closeAlert(o, ex, hs, pnl);
        return false;
      }
    }
    if (o.lim && Date.now() / 1000 - o.ts >= o.lim) {
      const pnl = (P0 - o.e) * o.d * (o.m || m);
      J.push({
        d: o.d,
        e: o.e,
        x: P0,
        p: pnl,
        mk: o.mk,
        q: o.q,
        ts0: o.ts,
        ts1: Math.floor(Date.now() / 1000),
        how: "time",
        sim: 1,
      });
      ch = 1;
      closeAlert(o, P0, "time", pnl);
      return false;
    }
    return true;
  });
  PL.forEach((p) => {
    if (p.done || p.mk !== cur) return;
    const x = data.find((x) => x.time >= p.t + p.sec);
    if (x) {
      p.done = 1;
      p.ok = p.dir ? Math.sign(x.close - p.price) === p.dir : null;
      ch = 1;
    }
  });
  if (ch) {
    sv();
    jr();
  }
  const last = data.at(-1).close,
    X = (i) => `<button data-c="${i}" style="min-height:0;padding:2px 8px" title="Cerrar">✕</button>`,
    lab = (o) =>
      `<span>${o.d > 0 ? "C" : "V"} ${f(o.e)} <span class="mu" style="font-size:11px">${esc(mname(o.mk))}${o.q ? " · " + esc(o.q) : ""} · SL ${f(o.sl)} · TP ${f(o.tp)}</span><span class="tmr" data-s="${o.ts || o.t}" data-l="${o.lim || 0}" data-p="${o.pend ? 1 : 0}"></span></span>`;
  $("op").innerHTML = T.length
    ? '<div class="mu" style="font-size:12px;margin:4px 0">Abiertas (simuladas) · se actualizan en vivo</div>' +
      T.map((o, i) => {
        const dl = mkDelta(o.mk, cur);
        if (dl === null)
          return `<div class="row">${lab(o)}<span class="mu" style="font-size:11px">⏸ en pausa: elige la fuente ${esc(mname(o.mk))}</span>${X(i)}</div>`;
        const px = last + dl;
        if (o.pend)
          return `<div class="row">${lab(o)}<span class="mu" style="font-size:11.5px">⏳ pendiente · precio ${f(px)}</span>${X(i)}</div>`;
        const pl = (px - o.e) * o.d * (o.m || m);
        return `<div class="row">${lab(o)}<b class="${pl >= 0 ? "up" : "dn"}">${pl >= 0 ? "+" : ""}${f(pl)}</b>${X(i)}</div>`;
      }).join("")
    : "";
  if (typeof rcUI === "function" && typeof RC !== "undefined") rcUI();
  const ev = PL.filter((p) => p.done && p.ok !== null && p.mk === cur),
    ok = ev.filter((p) => p.ok).length;
  $("pa").textContent = ev.length
    ? `Predicciones evaluadas en ${mname(cur)}: ${ok}/${ev.length} aciertos (${f((ok / ev.length) * 100, 0)}%)`
    : `Predicciones evaluadas en ${mname(cur)}: aún ninguna`;
}
$("op").onclick = (e) => {
  const i = e.target.dataset.c;
  if (i == null) return;
  const o = T[i],
    dl = mkDelta(o.mk, mkey());
  if (o.pend || dl === null) {
    T.splice(i, 1);
    sv();
    manage();
    toast(o.pend ? "Orden pendiente cancelada" : "Operación quitada (no se pudo calcular su cierre en este mercado)");
    return;
  }
  const l = data.at(-1).close + dl;
  J.push({
    d: o.d,
    e: o.e,
    x: l,
    p: (l - o.e) * o.d * (o.m || +$("mu").value),
    mk: o.mk,
    q: o.q,
    ts0: o.ts,
    ts1: Math.floor(Date.now() / 1000),
    how: "manual",
    sim: 1,
  });
  T.splice(i, 1);
  sv();
  jr();
  manage();
  toast("Operación cerrada a " + f(l));
};
function sheet() {
  const P = window.P,
    u = P.dir > 0,
    d = P.dir < 0,
    tm = HN * tf,
    hz = tm >= 1440 ? f(tm / 1440, 1) + " días" : tm >= 60 ? f(tm / 60, 1) + " h" : tm + " min";
  $("pb").innerHTML =
    `<div class="big ${u ? "up" : d ? "dn" : ""}">${u ? "▲ ALCISTA" : d ? "▼ BAJISTA" : "◆ NEUTRAL"} <span class="mu" style="font-size:13px">${P.weak ? "sin ventaja" : P.cb && P.cb.c !== null ? `confianza ${f(P.conf, 0)}% <span style="font-size:11px">(real, ${P.cb.n} casos ${P.cb.k})</span>` : "confianza sin datos suficientes"}</span></div>
 <div class="mu" style="font-size:12px">Mercado analizado: <b style="color:var(--tx)">${esc(mname(P.mk))}</b> · ${TFN[P.tf] || P.tf + "m"} · actualizado ${new Date(P.at).toLocaleTimeString()}</div>
 <div class="mu" style="font-size:12px">Próximas ${HN} velas (≈ ${hz}) · Precio al calcular ${f(P.p)} · <span id="pnx"></span> <a href="#" id="pnow">🔄 actualizar ahora</a></div>
 ${P.hi ? `<div class="row"><span class="mu">Confirmación ${P.hi.tf}</span><b class="${P.hi.dir > 0 ? "up" : P.hi.dir < 0 ? "dn" : ""}">${P.hi.dir > 0 ? "▲ alcista" : P.hi.dir < 0 ? "▼ bajista" : "◆ neutral"}${P.dir && P.hi.dir ? (P.hi.dir === P.dir ? " · a favor" : " · en contra") : ""}</b></div>${P.dir && P.hi.dir && P.hi.dir !== P.dir ? `<div class="warn" style="margin:6px 0">⚠️ La predicción va contra la tendencia de ${P.hi.tf}: más riesgo.</div>` : ""}` : ""}
 <div class="row"><span class="mu">Acierto histórico del modelo</span><b>${P.h.n ? f(P.h.wr, 0) + "% (" + P.h.n + " casos)" : "—"}</b></div>
 ${P.dir ? `<div class="row"><span class="mu">Zona objetivo</span><b>${f(P.t1)} – ${f(P.t2)}</b></div><div class="row"><span class="mu">Stop sugerido</span><b class="dn">${f(P.p - P.dir * 1.5 * P.A)}</b></div><div class="row"><span class="mu">TP1 / TP2</span><b class="up">${f(P.p + P.dir * 3 * P.A)} / ${f(P.p + P.dir * 4.5 * P.A)}</b></div>` : `<div class="warn" style="margin:6px 0">${P.weak ? `El modelo marcaba ${P.weak.raw > 0 ? "▲ alcista" : "▼ bajista"}, pero lecturas así acertaron solo ${f(P.weak.c, 0)}% de las veces: <b>sin ventaja</b>, lo más prudente es esperar.` : "Sin ventaja clara: lo más prudente es esperar."}</div>`}
 <div style="margin:6px 0;font-size:12px">${P.fs.map(([v, t]) => `<div>${v > 0 ? '<span class="up">✔</span>' : '<span class="dn">✖</span>'} ${t}</div>`).join("")}</div>`;
  nextP();
  $("pnow").onclick = (e) => {
    e.preventDefault();
    predictUI(true);
    sheet();
  };
  $("pbu").className = "tb bu" + (P.dir > 0 ? "" : " dim");
  $("pse").className = "tb se" + (P.dir < 0 ? "" : " dim");
  $("plk").href = $("lka").href;
}
let PK = "",
  PD = null,
  PT = 0;
const PEVERY = 300000;
function predictUI(force) {
  const key0 = mkey() + "|" + tf;
  let P = window.P;
  if (force === true || !P || key0 !== PK || Date.now() - PT >= PEVERY) {
    P = predict();
    PT = Date.now();
    window.P = P;
  }
  proj(P);
  $("fab").textContent =
    `🔮 ${TFN[tf] || tf} ${P.dir > 0 ? "▲" : P.dir < 0 ? "▼" : "◆"} ${P.dir && P.cb && P.cb.c !== null ? f(P.conf, 0) + "%" : ""}`.trim();
  const key = P.mk + "|" + tf;
  if (key !== PK) {
    PK = key;
    PD = P.dir;
  } else if (P.dir !== PD) {
    PD = P.dir;
    toast(
      `🔮 ${mname(P.mk)} ${TFN[tf] || tf}: la predicción cambió a ${P.dir > 0 ? "▲ ALCISTA" : P.dir < 0 ? "▼ BAJISTA" : "◆ NEUTRAL"}`,
    );
  }
  manage();
  if ($("pm").classList.contains("on")) sheet();
}
function nextP() {
  const e = $("pnx");
  if (!e) return;
  const r = Math.max(0, PEVERY - (Date.now() - PT)),
    mm = Math.floor(r / 60000),
    ss = Math.floor((r % 60000) / 1000);
  e.textContent = `próxima en ${mm}:${String(ss).padStart(2, "0")}`;
}
setInterval(() => {
  if ($("pm").classList.contains("on")) nextP();
  if (window.P && Date.now() - PT >= PEVERY && data.length) predictUI();
}, 1000);
$("fab").onclick = () => {
  sheet();
  $("pm").classList.add("on");
};
$("pc").onclick = () => $("pm").classList.remove("on");
$("pm").onclick = (e) => {
  if (e.target === $("pm")) $("pm").classList.remove("on");
};
function trade(d) {
  const P = window.P,
    A = P.A,
    p = data.at(-1).close;
  /* entra al precio actual */ T.push({
    d,
    e: p,
    sl: p - d * 1.5 * A,
    tp: p + d * 3 * A,
    t: data.at(-1).time,
    ts: Math.floor(Date.now() / 1000),
    mk: P.mk,
    tf,
    m: +$("mu").value,
    q: qlab(1),
    lim: jlim(),
  });
  PL.push({ t: data.at(-1).time, dir: P.dir, price: p, sec: HN * tf * 60, done: 0, mk: P.mk });
  sv();
  $("pm").classList.remove("on");
  manage();
  toast((d > 0 ? "▲ COMPRA" : "▼ VENTA") + " simulada a " + f(p) + " · SL " + f(p - d * 1.5 * A));
}
$("pbu").onclick = () => trade(1);
$("pse").onclick = () => trade(-1);

/* ---------- Tiempo real: token de oro PAXG (1 PAXG = 1 onza troy), varias fuentes sin clave ---------- */
const IV = { 1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h", 1440: "1d" };
let SRC = (() => {
    try {
      return localStorage.getItem("src") || "gc";
    } catch (e) {
      return "gc";
    }
  })(),
  ws = null,
  rt = null,
  pend = 0,
  gen2 = 0;
function wsClose() {
  clearTimeout(rt);
  if (ws) {
    ws.onclose = ws.onmessage = ws.onerror = null;
    try {
      ws.close();
    } catch (e) {}
    ws = null;
  }
}
function upsert(c) {
  if (APP) {
    c.open += APP;
    c.high += APP;
    c.low += APP;
    c.close += APP;
  }
  const l = data.at(-1);
  if (l && l.time === c.time) data[data.length - 1] = c;
  else if (!l || c.time > l.time) data.push(c);
  else return;
  if (!pend)
    pend = setTimeout(() => {
      pend = 0;
      render();
    }, 700);
}
function tmo(p, ms) {
  return Promise.race([p, new Promise((_, r) => setTimeout(() => r("timeout"), ms))]);
}
/* XAU/USDT: oro spot en Binance Futuros (mucho más volumen que PAXG) */
const binanceF = {
  name: "Binance · " + MK.base,
  key: MK.base,
  async start(g) {
    const r = await tmo(
      fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${MK.sym}&interval=${IV[tf]}&limit=1000`),
      7000,
    );
    if (!r.ok) throw r.status;
    const d = (await r.json()).map((x) => ({
      time: x[0] / 1000,
      open: +x[1],
      high: +x[2],
      low: +x[3],
      close: +x[4],
      volume: +x[5],
    }));
    if (d.length < 50) throw "pocos datos";
    if (g !== gen2) return;
    data = d;
    ws = new WebSocket(`wss://fstream.binance.com/ws/${MK.ws}@kline_${IV[tf]}`);
    ws.onmessage = (e) => {
      const k = (JSON.parse(e.data) || {}).k;
      if (k) upsert({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
    };
  },
};
/* Binance (dominio de solo datos y dominio principal) */
function binance(rest, wsu, name) {
  return {
    name,
    key: "PAXG",
    async start(g) {
      const r = await tmo(fetch(`${rest}/api/v3/klines?symbol=PAXGUSDT&interval=${IV[tf]}&limit=1000`), 7000);
      if (!r.ok) throw r.status;
      const d = (await r.json()).map((x) => ({
        time: x[0] / 1000,
        open: +x[1],
        high: +x[2],
        low: +x[3],
        close: +x[4],
        volume: +x[5],
      }));
      if (d.length < 50) throw "pocos datos";
      if (g !== gen2) return;
      data = d;
      ws = new WebSocket(`${wsu}/ws/paxgusdt@kline_${IV[tf]}`);
      ws.onmessage = (e) => {
        const k = (JSON.parse(e.data) || {}).k;
        if (k) upsert({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      };
    },
  };
}
/* Kraken (WebSocket v2 con historial inicial) */
const kraken = {
  name: "Kraken · PAXG/USD",
  key: "PAXG",
  start(g) {
    return tmo(
      new Promise((ok, ko) => {
        const w = new WebSocket("wss://ws.kraken.com/v2");
        ws = w;
        const cv = (x) => ({
          time: Date.parse(x.interval_begin) / 1000,
          open: +x.open,
          high: +x.high,
          low: +x.low,
          close: +x.close,
          volume: +x.volume,
        });
        w.onopen = () =>
          w.send(
            JSON.stringify({
              method: "subscribe",
              params: { channel: "ohlc", symbol: ["PAXG/USD"], interval: +tf, snapshot: true },
            }),
          );
        w.onerror = () => ko("ws");
        w.onmessage = (e) => {
          const m = JSON.parse(e.data);
          if (m.method === "subscribe" && m.success === false) return ko(m.error);
          if (m.channel !== "ohlc" || !m.data) return;
          if (m.type === "snapshot") {
            const d = m.data.map(cv).sort((a, b) => a.time - b.time);
            if (d.length < 50) return ko("pocos datos");
            if (g === gen2) data = d;
            ok();
          } else m.data.forEach((x) => upsert(cv(x)));
        };
      }),
      9000,
    );
  },
};
const PROV = [
  binanceF,
  binance("https://data-api.binance.vision", "wss://data-stream.binance.vision", "Binance · PAXG/USDT"),
  binance("https://api.binance.com", "wss://stream.binance.com:9443", "Binance · PAXG/USDT"),
  kraken,
];
let best = (() => {
  try {
    return +localStorage.getItem("prov2") || 0;
  } catch (e) {
    return 0;
  }
})();
async function loadLive(fit) {
  const g = ++gen2;
  wsClose();
  const order = (MKT === "plata" || SRC === "xau" ? [0] : SRC === "live" ? [1, 2, 3] : [best, ...PROV.keys()]).filter(
    (v, i, a) => a.indexOf(v) === i && PROV[v],
  );
  for (const i of order) {
    if (g !== gen2) return true;
    try {
      await PROV[i].start(g);
      if (g !== gen2) return true;
      best = i;
      try {
        localStorage.setItem("prov2", i);
      } catch (e) {}
      liveFail = false;
      APP = 0;
      PN = PROV[i].name;
      BASEK = PROV[i].key;
      OFF = OFFS[BASEK] ?? null;
      applyOff();
      label();
      if (SRC === "gc") basis();
      ws.onclose = () => {
        rt = setTimeout(() => {
          if (SRC !== "api" && g === gen2) loadLive(false);
        }, 3000);
      };
    } catch (e) {
      wsClose();
      continue;
    }
    try {
      render();
      if (fit) zoom();
    } catch (e) {
      console.error(e);
    }
    return true;
  }
  if (!liveFail) toast(`Sin tiempo real en este navegador/red: muestro ${MK.spot} con retraso y reintento cada minuto`);
  liveFail = true;
  return false;
}

/* ---------- GC1!: movimiento en tiempo real de PAXG ajustado al nivel del futuro GC (COMEX) ----------
   El backend entrega velas de GC=F (Yahoo, con ~10 min de retraso). Se comparan con las velas de PAXG
   del mismo minuto/hora y la mediana de la diferencia (base) se suma al precio en vivo de PAXG. */
let liveFail = false;
setInterval(() => {
  if (liveFail && SRC !== "api" && !document.hidden) loadLive(true);
}, 60000);
let APP = 0,
  PN = "",
  OFF = (() => {
    try {
      return localStorage.getItem("off");
    } catch (e) {
      return null;
    }
  })(),
  offT = 0,
  offOK = false,
  offErr = false;
OFF = OFF === null ? null : +OFF;
let BASEK = MKT === "plata" ? MK.base : "PAXG";
const OFFS = (() => {
  try {
    return JSON.parse(localStorage.getItem("offs") || "{}");
  } catch (e) {
    return {};
  }
})();
if (OFF !== null && OFFS.PAXG == null) OFFS.PAXG = OFF;
if (MKT === "plata") OFF = OFFS[MK.base] ?? null;
function shift(d) {
  if (!d) return;
  data.forEach((x) => {
    x.open += d;
    x.high += d;
    x.low += d;
    x.close += d;
  });
  APP += d;
}
function applyOff() {
  const want = SRC === "gc" && OFF !== null ? OFF : 0;
  shift(want - APP);
}
function label() {
  if ($("src").textContent.startsWith("CSV")) return;
  $("src").textContent =
    SRC !== "gc"
      ? "⚡ " + PN + " (tiempo real)"
      : OFF === null
        ? "⚡ " + PN + (offErr ? ` · sin ajuste a ${MK.fut}` : ` · calculando ajuste a ${MK.fut}…`)
        : `⚡ ${MK.fut} estimado · ${PN} ${OFF >= 0 ? "+" : ""}${f(OFF)}${offOK ? "" : " (último ajuste)"}`;
}
async function basis() {
  if (SRC !== "gc" || !data.length) return;
  try {
    const t = +tf <= 60 ? tf : 60,
      r = await fetch("/api/gc?sym=" + MK.yh + "&tf=" + t);
    if (!r.ok) throw 0;
    const j = await r.json();
    const m = new Map(data.map((x) => [x.time, x])),
      df = [];
    const lastT = (j.candles.at(-1) || {}).time || 0,
      rec = [];
    j.candles.forEach((c) => {
      const p = m.get(c.time);
      if (p) {
        const d1 = c.open - (p.open - APP),
          d2 = t == tf ? c.close - (p.close - APP) : null;
        df.push(d1);
        if (d2 !== null) df.push(d2);
        if (c.time >= lastT - 3 * 3600) {
          rec.push(d1);
          if (d2 !== null) rec.push(d2);
        }
      }
    });
    if (df.length < 4)
      throw 0; /* usa solo la diferencia reciente (últimas ~3 h): la base GC−PAXG cambia durante el día */
    const v = (rec.length >= 4 ? rec : df.slice(-12)).sort((a, b) => a - b),
      med = v[v.length >> 1];
    OFF = med;
    OFFS[BASEK] = med;
    offOK = true;
    offErr = false;
    offT = Date.now();
    try {
      localStorage.setItem("offs", JSON.stringify(OFFS));
    } catch (e) {}
    applyOff();
    label();
    render();
  } catch (e) {
    offOK = false;
    offErr = true;
    label();
    if (OFF === null) toast(`No pude leer ${MK.fut} ahora: muestro ${BASEK} sin ajuste`);
  }
}
setInterval(() => {
  if (!document.hidden && SRC === "gc" && Date.now() - offT > 300000) basis();
}, 60000);
$("sr").value = SRC;
$("sr").onchange = (e) => {
  SRC = e.target.value;
  liveFail = false;
  try {
    localStorage.setItem("src", SRC);
  } catch (er) {}
  if (SRC === "api") wsClose();
  load(true);
};
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && SRC !== "api" && !$("src").textContent.startsWith("CSV")) loadLive(false);
});

/* ---------- Informe GC1! (15m / 1h / 4h) y análisis opcional con Claude ---------- */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const md = (t) =>
  esc(t)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/^#{1,4}\s*(.+)$/gm, '<b style="color:var(--au)">$1</b>')
    .replace(/^\s*[-*•]\s+/gm, "• ")
    .replace(/\n/g, "<br>");
const tcls = (t) => (t === "alcista" ? "up" : t === "bajista" ? "dn" : "ne");
let INF = null;
function infHTML(j) {
  const hr = new Date(j.hora * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const tf = ["4h", "1h", "15m", "5m"]
    .filter((k) => j.tfs[k])
    .map((k) => {
      const x = j.tfs[k];
      return `<div class="row"><span><b>${k}</b> <span class="mu">${esc(x.estructura)}</span></span><span><span class="pill ${tcls(x.tendencia)} ${tcls(x.tendencia)}">${esc(x.tendencia)}</span> <span class="mu">RSI ${f(x.rsi, 0)}</span></span></div>`;
    })
    .join("");
  const e = (
    x,
    i,
  ) => `<div class="esc ${i ? "" : "p"}"><b class="${x.lado === "compra" ? "up" : "dn"}">${x.lado === "compra" ? "▲" : "▼"} ${esc(x.nombre)}</b> <span class="mu">${i ? "alternativo" : "principal"}</span><div class="mu" style="font-size:12px;margin:3px 0">${esc(x.gatillo)}</div>
  <div class="row"><span class="mu">Entrada</span><b>${f(x.entrada, 1)}</b></div><div class="row"><span class="mu">Stop loss</span><b class="dn">${f(x.sl, 1)}</b></div><div class="row"><span class="mu">TP1 / TP2</span><b class="up">${f(x.tp1, 1)} / ${f(x.tp2, 1)}</b></div>
  <div class="row"><span class="mu">R:R · Riesgo</span><b>1:${f(x.rr, 1)} · ${MKT === "plata" ? "SI" : "GC"} $${x.riesgo_gc} · ${MKT === "plata" ? "SIL" : "MGC"} $${x.riesgo_mgc}</b></div></div>`;
  return `<div class="mu" style="font-size:12px;margin:6px 0">${esc(j.fuente)} · última vela ${hr}</div>
 <div class="big">${f(j.precio, 1)} <span class="pill ${tcls(j.sesgo)} ${tcls(j.sesgo)}">Sesgo ${esc(j.sesgo)}</span></div>
 <h2 style="margin-top:10px">Contexto</h2>${tf}
 <h2 style="margin-top:10px">Niveles clave</h2>
 <div class="row"><span class="mu">Resistencias</span><b class="dn">${j.resistencias.map((x) => f(x, 1)).join(" · ")}</b></div>
 <div class="row"><span class="mu">Soportes</span><b class="up">${j.soportes.map((x) => f(x, 1)).join(" · ")}</b></div>
 <h2 style="margin-top:10px">Escenarios</h2>${j.escenarios.map(e).join("")}
 <div style="font-size:12px">${j.notas.map((n) => "• " + esc(n)).join("<br>")}</div>
 <div style="margin-top:10px">${j.ia_disponible ? '<button id="iaB" class="on" style="width:100%;padding:10px">🤖 Pedir análisis a Claude</button>' : '<div class="mu" style="font-size:11px">Para el análisis escrito por Claude, agrega la variable ANTHROPIC_API_KEY en Render.</div>'}<div id="iaT"></div></div>
 <div class="mu" style="font-size:11px;margin-top:10px">Análisis técnico automático de apoyo, no es asesoría financiera. El trading de futuros conlleva alto riesgo.</div>`;
}
async function loadInf() {
  $("ib").innerHTML = '<div class="mu" style="padding:20px 0">Analizando 5m, 15m, 1h y 4h…</div>';
  try {
    const r = await fetch("/api/analisis?sym=" + MK.yh);
    const j = await r.json();
    if (!r.ok) throw j.detail || r.status;
    INF = j;
    $("ib").innerHTML = infHTML(j);
    const b = $("iaB");
    if (b) b.onclick = askIA;
  } catch (e) {
    $("ib").innerHTML =
      `<div class="warn">No pude armar el informe ahora (${esc(e)}). Prueba de nuevo en un minuto.</div>`;
  }
}
async function askIA() {
  const b = $("iaB");
  b.disabled = true;
  b.textContent = "🤖 Claude está analizando…";
  try {
    const r = await fetch("/api/analisis?ia=1&sym=" + MK.yh);
    const j = await r.json();
    if (!r.ok) throw j.detail || r.status;
    $("iaT").innerHTML = `<div class="ia">${md(j.ia_texto)}</div>`;
    b.style.display = "none";
  } catch (e) {
    $("iaT").innerHTML = `<div class="warn" style="margin-top:8px">${esc(e)}</div>`;
    b.disabled = false;
    b.textContent = "🤖 Pedir análisis a Claude";
  }
}
function openInf() {
  $("im").classList.add("on");
  loadInf();
}
setInterval(() => {
  if ($("im").classList.contains("on") && !document.hidden) loadInf();
}, 300000);
$("inf").onclick = openInf;
$("ir").onclick = loadInf;
$("ic").onclick = () => $("im").classList.remove("on");
$("im").onclick = (e) => {
  if (e.target === $("im")) $("im").classList.remove("on");
};

/* ---------- Vista limpia: solo velas y volumen, como TradingView ---------- */
let CLEAN = (() => {
  try {
    return localStorage.getItem("clean") === "1";
  } catch (e) {
    return false;
  }
})();
function applyClean() {
  [l20, l50, l200, ...pj].forEach((x) => x.applyOptions({ visible: !CLEAN }));
  $("cl").classList.toggle("on", CLEAN);
  $("cl").textContent = CLEAN ? "👁 Indicadores" : "👁 Limpio";
}
$("cl").onclick = () => {
  CLEAN = !CLEAN;
  try {
    localStorage.setItem("clean", CLEAN ? "1" : "0");
  } catch (e) {}
  applyClean();
  render();
};
applyClean();

/* ---------- En computadora, la Predicción va en la barra superior para no tapar datos (solo visual) ---------- */
(function () {
  const m = matchMedia("(min-width:1000px)"),
    place = () => {
      const fb = $("fab");
      if (m.matches) {
        fb.classList.add("inh");
        $("acts").insertBefore(fb, $("inf"));
      } else {
        fb.classList.remove("inh");
        document.body.appendChild(fb);
      }
    };
  place();
  m.addEventListener ? m.addEventListener("change", place) : m.addListener(place);
})();
/* ---------- Cotización en la barra superior (solo visual) ---------- */
setInterval(() => {
  try {
    if (!data.length) return;
    const l = data.at(-1),
      d0 = data.find((x) => x.time >= l.time - 86400) || data[0],
      ch = l.close - d0.open,
      pc = (ch / d0.open) * 100;
    $("qp").textContent = f(l.close);
    const q = $("qc");
    q.textContent = `${ch >= 0 ? "+" : ""}${f(ch)} (${ch >= 0 ? "+" : ""}${f(pc)}%)`;
    q.className = "qc " + (ch >= 0 ? "up" : "dn");
  } catch (e) {}
}, 1000);
/* ---------- Telegram: avisos con la app cerrada (los envía el servidor, ver bot.py) ---------- */
let TGP = 0;
async function tgUI() {
  const e = $("tgb");
  try {
    const r = await fetch("/api/telegram/estado");
    if (!r.ok) throw 0;
    const j = await r.json();
    if (!j.configurado) {
      e.innerHTML = `<div class="tgm">📲 <b>Telegram:</b> agrega <code>TELEGRAM_TOKEN</code> en Render para recibir avisos con la app cerrada.</div>`;
      return;
    }
    if (!j.bot) {
      e.innerHTML = `<div class="tgm dn">📲 Telegram: el token no funciona (${esc(j.error || "revisa TELEGRAM_TOKEN en Render")}).</div>`;
      return;
    }
    if (!j.vinculado) {
      e.innerHTML = `<a class="btn tgl" id="tgl" href="${j.link}" target="_blank" rel="noopener">📲 Vincular Telegram</a><div class="tgm">Se abre Telegram con tu bot @${esc(j.bot)}: toca <b>Iniciar</b>.</div>`;
      $("tgl").onclick = () => {
        TGP = Date.now();
      };
      return;
    }
    e.innerHTML = `<div class="tgok">✅ <b>Telegram vinculado</b> · @${esc(j.bot)}<br><span>${j.tfs.join(", ")} · avisos ${j.min === 3 ? "★★★" : "★★ o mejores"}${j.pausa ? " · 🔕 en pausa" : ""}</span></div>
      ${j.fijo ? "" : `<div class="tgm">📌 Para que no se pierda al actualizar el servidor, agrega en Render la variable <code>TELEGRAM_CHAT_ID</code> que te mandó el bot.</div>`}
      <button id="tgp">Enviar mensaje de prueba</button>`;
    $("tgp").onclick = async () => {
      const r2 = await fetch("/api/telegram/prueba", { method: "POST" });
      toast(r2.ok ? "Mensaje de prueba enviado a Telegram" : "No pude enviar la prueba");
    };
  } catch (er) {
    e.innerHTML = "";
  }
}
tgUI();
let TGL = 0;
setInterval(() => {
  /* cada 5 s solo justo después de tocar «Vincular»; si no, cada 2 min */
  const now = Date.now();
  if (document.hidden) return;
  if (now - TGP < 180000 || now - TGL > 120000) {
    TGL = now;
    tgUI();
  }
}, 5000);

/* ---------- Alertas de los mejores momentos de entrada ---------- */
const ALR = Object.assign(
  { min: 2, close: true },
  (() => {
    try {
      return JSON.parse(localStorage.getItem("alr") || "{}");
    } catch (e) {
      return {};
    }
  })(),
);
function alrSave() {
  try {
    localStorage.setItem("alr", JSON.stringify(ALR));
  } catch (e) {}
}
function notUI() {
  const b = $("aNot"),
    p = "Notification" in window ? Notification.permission : "no";
  b.classList.toggle("ok", p === "granted");
  b.textContent =
    p === "granted"
      ? "✅ Notificaciones activadas"
      : p === "denied"
        ? "🚫 Notificaciones bloqueadas (actívalas en el navegador)"
        : p === "no"
          ? "Este navegador no admite notificaciones"
          : "🔔 Activar notificaciones";
  b.disabled = p !== "default";
}
$("aMin").value = String(ALR.min);
$("aClose").checked = ALR.close;
$("aMin").onchange = (e) => {
  ALR.min = +e.target.value;
  alrSave();
};
$("aClose").onchange = (e) => {
  ALR.close = e.target.checked;
  alrSave();
};
$("aNot").onclick = async () => {
  try {
    await Notification.requestPermission();
  } catch (e) {}
  notUI();
  if (Notification.permission === "granted")
    sysNotify("Notificaciones activadas", "Te avisaré de las mejores entradas mientras la app esté abierta.");
};
notUI();
async function sysNotify(title, body) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const o = {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "oro-entrada",
      renotify: true,
      vibrate: [200, 90, 200],
    };
    const r = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
    if (r && r.showNotification) await r.showNotification(title, o);
    else new Notification(title, o);
  } catch (e) {}
}
function entryAlert(g, Q) {
  const side = g.dir > 0 ? "▲ Señal de compra" : "▼ Señal de venta",
    mk = typeof mname === "function" ? mname(mkey()) : "",
    tfl = TFN[tf] || tf;
  const why = Q.ck
    .filter((x) => x[0])
    .map((x) => x[1])
    .slice(0, 3)
    .join(" · ");
  beep(Q.st >= 3 ? 2 : 1);
  toast(`${side} ${stars(Q.st)} · ${f(g.entry)} · SL ${f(g.sl)} · TP ${f(g.tp1)}`);
  sysNotify(
    `${side} ${stars(Q.st)} ${Q.lab} · ${mk} ${tfl}`,
    `Entrada ${f(g.entry)} · SL ${f(g.sl)} · TP1 ${f(g.tp1)}\n${why}`,
  );
}
/* ---------- Reglas de la cuenta: pérdida diaria y drawdown máximo ---------- */
var RC = Object.assign(
  { b: 50000, d: 1000, m: 2000, t: "trail", sim: true, x: 250, k: 10, ks: 1000, ma: true, lmax: 0, hor: true, rl: null },
  (() => {
    try {
      return JSON.parse(localStorage.getItem("rc") || "{}");
    } catch (e) {
      return {};
    }
  })(),
);
/* v29: sin límite de pérdidas reales por día (pedido por el usuario); se puede volver a poner en Reglas */
if (!RC.v29) {
  RC.lmax = 0;
  RC.v29 = 1;
  try {
    localStorage.setItem("rc", JSON.stringify(RC));
  } catch (e) {}
}
function rcSave() {
  try {
    localStorage.setItem("rc", JSON.stringify(RC));
  } catch (e) {}
}
const dayKey = (s) =>
  new Date((s + 6 * 3600) * 1000).toLocaleDateString("en-CA", {
    timeZone: "America/New_York",
  }); /* día de trading: 18:00 NY → 18:00 NY */
let RCW = {};
/* ---------- Operaciones reales del día, horas peligrosas y tamaño de posición ---------- */
function rlGet() {
  const k = dayKey(Date.now() / 1000);
  if (!RC.rl || RC.rl.d !== k) RC.rl = { d: k, l: 0, w: 0, p: 0 };
  return RC.rl;
}
function nyParts(sec) {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(sec * 1000));
  const g = (t) => (p.find((x) => x.type === t) || {}).value;
  return { wd: g("weekday"), m: (+g("hour") % 24) * 60 + +g("minute") };
}
function danger(sec) {
  if (!RC.hor || weekend(sec)) return null;
  const { wd, m } = nyParts(sec);
  const W = [
    [595, 645, "apertura de Nueva York y datos de las 10:00: el precio da tirones en las dos direcciones"],
    [765, 815, "cierre de la sesión principal del oro (COMEX): poco volumen y movimientos falsos"],
  ];
  if (wd === "Fri" && m >= 720 && m < 1020)
    return { why: "Viernes por la tarde: poco volumen y cierres antes del fin de semana. Mejor no abrir nada hasta el domingo.", left: 1020 - m };
  for (const [a, b, t] of W) if (m >= a && m < b) return { why: `Hora peligrosa: ${t}.`, left: b - m };
  return null;
}
function weekend(sec) {
  const { wd, m } = nyParts(sec);
  return (wd === "Fri" && m >= 1020) || wd === "Sat" || (wd === "Sun" && m < 1080);
}
const KN = { 10: "MGC", 100: "GC", 1000: "SIL", 5000: "SI" };
const kNow = () => (MKT === "plata" ? +RC.ks || 1000 : +RC.k || 10);
function sizeFor(e, sl) {
  const R = window.RULES,
    k = kNow(),
    r1 = Math.abs(e - sl) * k,
    lim = Math.min(+RC.x || 250, R && isFinite(R.leftDay) ? Math.max(0, R.leftDay) : Infinity),
    n = r1 > 0 ? Math.floor(lim / r1) : 0;
  return { n, r1, lim, nm: KN[k] || "contrato", pts: Math.abs(e - sl) };
}
function rcCalc() {
  const now = Date.now() / 1000,
    today = dayKey(now),
    cur = mkey(),
    last = data.length ? data.at(-1).close : 0,
    tr = J.filter((t) => RC.sim || !t.sim);
  let bal = +RC.b,
    peak = bal;
  tr.forEach((t) => {
    bal += t.p;
    peak = Math.max(peak, bal);
  });
  let unr = 0;
  if (RC.sim)
    T.forEach((o) => {
      if (o.pend) return;
      const dl = mkDelta(o.mk, cur);
      if (dl !== null) unr += (last + dl - o.e) * o.d * (o.m || +$("mu").value);
    });
  const RLd = rlGet();
  const day = tr.filter((t) => t.ts1 && dayKey(t.ts1) === today).reduce((a, t) => a + t.p, 0) + unr + RLd.p,
    eq = bal + unr;
  const floor = RC.t === "trail" ? peak - RC.m : RC.b - RC.m,
    leftDD = eq - floor,
    leftDay = RC.d + day;
  const uDay = RC.d > 0 ? Math.min(1, Math.max(0, -day / RC.d)) : 0,
    uDD = RC.m > 0 ? Math.min(1, Math.max(0, 1 - leftDD / RC.m)) : 0;
  const stop =
    RC.lmax > 0 && RLd.l >= RC.lmax
      ? `Llevas ${RLd.l} pérdidas reales hoy. Para aquí: el día de trading se reinicia a las 18:00 de Nueva York.`
      : leftDay <= 0
      ? "Alcanzaste tu límite de pérdida diaria. Vuelve mañana (18:00 Nueva York)."
      : leftDD <= 0
        ? "Alcanzaste el drawdown máximo de la cuenta."
        : null;
  return { eq, day, unr, floor, leftDD, leftDay, uDay, uDD, stop, today };
}
function rcUI() {
  const R = rcCalc(),
    bar = (u, lbl, left) =>
      `<div class="rb"><div class="rbt"><span>${lbl}</span><b class="${u >= 0.8 ? "dn" : ""}">quedan $${f(Math.max(0, left), 0)}</b></div><div class="rbb"><i style="width:${(u * 100).toFixed(0)}%" class="${u >= 0.8 ? "hi" : u >= 0.5 ? "md" : ""}"></i></div></div>`;
  $("rv").innerHTML =
    `<div class="row"><span class="mu">Saldo${R.unr ? " (con abiertas)" : ""}</span><b>$${f(R.eq, 0)}</b></div><div class="row"><span class="mu">Resultado de hoy</span><b class="${R.day >= 0 ? "up" : "dn"}">${R.day >= 0 ? "+" : ""}$${f(R.day, 0)}</b></div>
  <div class="rr"><div class="rrt">Operaciones <b>reales</b> de hoy (Lucid): <b class="dn">${rlGet().l} ✗</b> · <b class="up">${rlGet().w} ✓</b>${rlGet().p ? ` · <b class="${rlGet().p >= 0 ? "up" : "dn"}">${rlGet().p >= 0 ? "+" : "−"}$${f(Math.abs(rlGet().p), 0)}</b>` : ""}</div><div class="rrb"><input id="rA" type="number" min="0" step="10" placeholder="$ (opcional)"><button id="rLo" class="se">✗ Perdí</button><button id="rWi" class="bu">✓ Gané</button><button id="rUn" title="Deshacer / reiniciar el día">↺</button></div></div>
  ${bar(R.uDay, "Pérdida diaria", R.leftDay)}${bar(R.uDD, "Drawdown máximo", R.leftDD)}${R.stop ? `<div class="pz rstop">⛔ <b>${R.stop}</b></div>` : ""}`;
  rrWire();
  window.RULES = {
    stop: R.stop,
    leftDay: R.leftDay,
    line: R.stop
      ? "⛔ Límite de la cuenta alcanzado"
      : R.uDay >= 0.8 || R.uDD >= 0.8
        ? `⚠️ Cerca del límite: quedan $${f(Math.min(R.leftDay, R.leftDD), 0)}`
        : "",
  };
  for (const [k, u, msg] of [
    ["d", R.uDay, "pérdida diaria"],
    ["m", R.uDD, "drawdown máximo"],
  ]) {
    const key = k + R.today + (u >= 1 ? "x" : u >= 0.8 ? "w" : "");
    if (u >= 0.8 && !RCW[key]) {
      RCW[key] = 1;
      beep(1);
      toast(
        u >= 1
          ? `⛔ Límite de ${msg} alcanzado: no operes más hoy`
          : `⚠️ Llevas el ${(u * 100).toFixed(0)}% de tu ${msg}`,
        6000,
      );
    }
  }
}
function rrWire() {
  const amt = () => Math.abs(+$("rA").value || 0);
  $("rLo").onclick = () => {
    const r = rlGet();
    r.l++;
    r.p -= amt();
    rcSave();
    rcUI();
    render();
    toast(r.l >= RC.lmax && RC.lmax > 0 ? "⛔ Pérdidas máximas del día: para y descansa" : "Anotada la pérdida. Respira antes de la siguiente.", 5000);
  };
  $("rWi").onclick = () => {
    const r = rlGet();
    r.w++;
    r.p += amt();
    rcSave();
    rcUI();
    render();
  };
  $("rUn").onclick = () => {
    RC.rl = null;
    rlGet();
    rcSave();
    rcUI();
    render();
    toast("Contador del día reiniciado");
  };
}
function rcIn() {
  $("rB").value = RC.b;
  $("rD").value = RC.d;
  $("rM").value = RC.m;
  $("rT").value = RC.t;
  $("rS").checked = RC.sim;
  $("rX").value = RC.x;
  $("rK").value = RC.k;
  $("rKs").value = RC.ks;
  $("rL").value = RC.lmax;
  $("rH").checked = RC.hor;
  $("rMa").checked = RC.ma;
}
["rB", "rD", "rM", "rT", "rS", "rX", "rK", "rKs", "rL", "rH", "rMa"].forEach(
  (i) =>
    ($(i).onchange = () => {
      RC.b = Math.max(0, +$("rB").value || 0);
      RC.d = Math.max(0, +$("rD").value || 0);
      RC.m = Math.max(0, +$("rM").value || 0);
      RC.t = $("rT").value;
      RC.sim = $("rS").checked;
      RC.x = Math.max(0, +$("rX").value || 0);
      RC.k = +$("rK").value || 10;
      RC.ks = +$("rKs").value || 1000;
      RC.lmax = Math.max(0, Math.floor(+$("rL").value || 0));
      RC.hor = $("rH").checked;
      RC.ma = $("rMa").checked;
      rcSave();
      rcUI();
      render();
    }),
);
rcIn();
/* ---------- Panel de estrategia e historial largo ---------- */
let BH = null;
function saveStr() {
  try {
    localStorage.setItem("str", JSON.stringify(STR));
  } catch (e) {}
}
function strUI() {
  const E = eff();
  $("fProf").value = STR.prof;
  $("fEnt").value = E.entry;
  $("fStp").value = E.stop;
  $("fAsia").checked = E.noAsia;
  $("fHtf").checked = E.htf;
  $("fAdx").checked = E.adx;
  ["fEnt", "fStp", "fAsia", "fHtf", "fAdx"].forEach((i) => ($(i).disabled = E.auto));
  $("fPart").checked = STR.part;
  $("fRR").value = String(STR.rr);
  $("fCost").value = costNow();
  const tl = (typeof TFN !== "undefined" && TFN[tf]) || tf + "m";
  $("fNote").innerHTML = E.auto
    ? E.res
      ? `<b>Perfil para ${tl}</b>, probado con ${MK.name} real (${MK.base}) y costos: ${E.res}. Cambia de temporalidad y el perfil cambia solo.`
      : `<b>${tl}</b> todavía no tiene perfil probado: usa entrada en la ruptura y stop por ATR. Los perfiles medidos son 5m, 15m y 1h.`
    : "<b>Personalizado:</b> tus propios ajustes. Compáralos con 📚 Historial largo antes de usarlos.";
}
function strChanged(e) {
  const id = e && e.target && e.target.id;
  if (id === "fProf") {
    const nv = $("fProf").value;
    if (nv === "custom" && STR.prof === "auto") {
      const E = eff();
      Object.assign(STR, { entry: E.entry, stop: E.stop, noAsia: E.noAsia, htf: E.htf, adx: E.adx });
    }
    STR.prof = nv;
  } else if (STR.prof === "custom") {
    STR.entry = $("fEnt").value;
    STR.stop = $("fStp").value;
    STR.noAsia = $("fAsia").checked;
    STR.htf = $("fHtf").checked;
    STR.adx = $("fAdx").checked;
  }
  STR.part = $("fPart").checked;
  STR.rr = +$("fRR").value;
  if (MKT === "plata") STR.costS = Math.max(0, +$("fCost").value || 0);
  else STR.cost = Math.max(0, +$("fCost").value || 0);
  saveStr();
  strUI();
  if (BH) BH.B = backtest(BH.d, signals(BH.d, minS));
  render();
}
["fProf", "fEnt", "fStp", "fAsia", "fHtf", "fAdx", "fPart", "fRR", "fCost"].forEach(
  (i) => ($(i).onchange = strChanged),
);
strUI();
$("tfs").addEventListener("click", () => setTimeout(strUI, 0));
async function longHist() {
  const IVB = { 1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h", 1440: "1d" }[tf];
  let d = null,
    lbl = "";
  try {
    let end = Date.now(),
      out = [];
    for (let k = 0; k < 4; k++) {
      const r = await tmo(
        fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${MK.sym}&interval=${IVB}&limit=1500&endTime=${end}`),
        8000,
      );
      if (!r.ok) throw 0;
      const j = await r.json();
      if (!j.length) break;
      out = j.concat(out);
      end = j[0][0] - 1;
    }
    const seen = new Set();
    d = out
      .filter((x) => !seen.has(x[0]) && seen.add(x[0]))
      .map((x) => ({ time: x[0] / 1000, open: +x[1], high: +x[2], low: +x[3], close: +x[4], volume: +x[5] }));
    lbl = `Historial largo · ${MK.base} ${MK.name} spot (${IVB})`;
  } catch (e) {
    try {
      const r = await fetch("/api/gc?sym=" + MK.yh + "&n=6000&tf=" + tf);
      if (!r.ok) throw 0;
      d = (await r.json()).candles;
      lbl = `Historial largo · ${MK.yh === "si" ? "SI=F" : "GC=F"} (${IVB})`;
    } catch (e2) {
      d = null;
    }
  }
  return d && d.length > 300 ? { d, lbl } : null;
}
$("bhl").onclick = async () => {
  const b = $("bhl");
  b.disabled = true;
  b.textContent = "⏳ Descargando historial…";
  const h = await longHist();
  b.disabled = false;
  b.textContent = "📚 Historial largo";
  if (!h) {
    toast("No pude descargar el historial largo ahora");
    return;
  }
  BH = { ...h, tf, B: backtest(h.d, signals(h.d, minS)) };
  $("bhc").style.display = "";
  render();
};
$("bhc").onclick = () => {
  BH = null;
  $("bhc").style.display = "none";
  render();
};
/* el historial largo es de la temporalidad elegida: al cambiarla, vuelve a los datos del gráfico */
$("tfs").addEventListener("click", () => {
  if (BH) {
    BH = null;
    $("bhc").style.display = "none";
  }
});
/* ---------- Inicio ---------- */
try {
  const t = localStorage.getItem("th");
  if (t) document.documentElement.dataset.theme = t;
} catch (e) {}
setInterval(() => ($("clock").textContent = new Date().toUTCString().slice(17, 25) + " UTC"), 1000);
theme();
jr();
load(true);
[...$("tfs").children].find((b) => b.dataset.m === "15").classList.add("on");
$("lv").click();

/* ---------- Selector de mercado (oro / plata) ---------- */
(function mktUI() {
  const sel = $("mkt");
  if (!sel) return;
  sel.value = MKT;
  sel.onchange = () => {
    try {
      localStorage.setItem("mkt", sel.value);
    } catch (e) {}
    location.reload();
  };
  document.body.classList.toggle("plata", MKT === "plata");
  const o = (v) => document.querySelector(`#sr option[value="${v}"]`);
  if (MKT === "plata") {
    o("gc").textContent = "⚡ SI1! estimado (tiempo real)";
    o("xau").textContent = "⚡ XAG/USDT plata spot (tiempo real)";
    o("live").remove();
    o("api").textContent = "XAG/USD (retraso ~30 s)";
    if (SRC === "live") {
      SRC = "gc";
      $("sr").value = "gc";
    }
    $("mu").innerHTML = '<option value="1000">SIL micro (1.000 oz)</option><option value="5000">SI (5.000 oz)</option>';
    cs.applyOptions({ priceFormat: { type: "price", precision: 3, minMove: 0.001 } });
    document.title = "Plata Analyzer · SI / XAGUSD";
    $("inf").textContent = "📋 Informe SI1!";
    const ih = document.querySelector("#im h2");
    if (ih) ih.textContent = "📋 Informe SI1!";
  }
  const rk = $("rKw"),
    rs = $("rKsw");
  if (rk && rs) {
    rk.style.display = MKT === "plata" ? "none" : "";
    rs.style.display = MKT === "plata" ? "" : "none";
  }
  try {
    strUI();
    pos();
  } catch (e) {}
})();

/* ---------- 🤖 Simulador automático: el servidor simula cada señal de 2★ o más en su temporalidad ---------- */
let AUTO = (() => {
  try {
    return JSON.parse(localStorage.getItem("autosim") || "[]");
  } catch (e) {
    return [];
  }
})();
async function autoLoad() {
  try {
    const r = await fetch("/api/autosim", { cache: "no-store" });
    if (!r.ok) return autoUI(false);
    const j = await r.json(),
      m = new Map(AUTO.map((t) => [t.id, t]));
    (j.trades || []).forEach((t) => m.set(t.id, t)); // el servidor manda; lo viejo se conserva aquí aunque el servidor se reinicie
    AUTO = [...m.values()].sort((a, b) => a.t0 - b.t0).slice(-500);
    try {
      localStorage.setItem("autosim", JSON.stringify(AUTO));
    } catch (e) {}
    autoUI(true);
  } catch (e) {
    autoUI(false);
  }
}
function autoUI(online) {
  const el = $("auto");
  if (!el) return;
  const TFL = { 1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h" },
    nm = (t) => (t.mk === "plata" ? "SI" : "GC") + " " + (TFL[t.tf] || t.tf + "m"),
    dec = (t) => (t.mk === "plata" ? 3 : 1),
    pxs = (t, v) => Number(v + (t.off || 0)).toFixed(dec(t)),
    hm = (s) => new Date(s * 1000).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }),
    grp = {};
  AUTO.forEach((t) => {
    const g = (grp[t.mk + ":" + t.tf] = grp[t.mk + ":" + t.tf] || { t, n: 0, w: 0, R: 0, o: 0 });
    if (t.st === "open") g.o++;
    else {
      g.n++;
      if (t.r > 0) g.w++;
      g.R += t.r || 0;
    }
  });
  const rows = Object.values(grp)
    .sort((a, b) => a.t.mk.localeCompare(b.t.mk) || a.t.tf - b.t.tf)
    .map(
      (g) =>
        `<tr><td>${nm(g.t)}</td><td>${g.n}</td><td><b class="${g.n && g.w / g.n >= 0.5 ? "up" : "dn"}">${g.n ? Math.round((g.w / g.n) * 100) + "%" : "—"}</b></td><td class="${g.R >= 0 ? "up" : "dn"}">${g.R >= 0 ? "+" : ""}${g.R.toFixed(1)}R</td><td>${g.o || ""}</td></tr>`,
    )
    .join("");
  const ST_ = { tp: "✅ Objetivo", sl: "❌ Stop", time: "⏱ Tiempo", open: "⏳ Abierta" },
    last = AUTO.slice(-15)
      .reverse()
      .map(
        (t) =>
          `<tr><td>${hm(t.t0)}</td><td>${nm(t)}</td><td class="${t.dir > 0 ? "up" : "dn"}">${t.kind === "mr" ? "🔄 " : ""}${t.dir > 0 ? "Compra" : "Venta"} ${"★".repeat(t.stars)}</td><td>${pxs(t, t.entry)}</td><td>${ST_[t.st] || t.st}${t.st === "open" ? " · " + Math.round((Date.now() / 1000 - t.t0) / 60) + " min" : ""}</td><td class="${(t.r || 0) >= 0 ? "up" : "dn"}">${t.r == null ? "" : (t.r >= 0 ? "+" : "") + t.r.toFixed(2) + "R"}</td></tr>`,
      )
      .join("");
  el.innerHTML = `<h3>🤖 Simulador automático</h3>
  <div class="mu" style="font-size:12px;margin:2px 0 6px">Cada señal de 2★ o más (5m, 15m y 1h, oro y plata) se simula sola en su propia temporalidad, aunque la app esté cerrada. ${online ? "" : "· <b>sin conexión con el servidor</b>"}</div>
  ${rows ? `<div class="s"><table><tr><th>Mercado</th><th>Cerradas</th><th>Acierto</th><th>Resultado</th><th>Abiertas</th></tr>${rows}</table></div>` : '<div class="mu" style="font-size:12px">Todavía no hay simulaciones: aparecerán con la próxima señal.</div>'}
  ${last ? `<div class="s" style="margin-top:6px"><table><tr><th>Hora</th><th>Mercado</th><th>Señal</th><th>Entrada</th><th>Estado</th><th>R</th></tr>${last}</table></div>` : ""}`;
}
autoUI(true);
setTimeout(autoLoad, 2000);
setInterval(() => {
  if (!document.hidden) autoLoad();
}, 60000);
