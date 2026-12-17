"""Oro Analyzer · bot de Telegram.

Vigila el oro (XAU/USDT de Binance Futuros) desde el servidor aunque la app esté cerrada y avisa por Telegram:
  - entradas de calidad (★★ o ★★★) con entrada, SL y TP
  - «preparado» cuando una señal espera retroceso a la EMA 20
  - noticias de alto impacto 15 min antes
  - resumen al abrir Londres (07:00 UTC) y Nueva York (13:30 UTC), de lunes a viernes

Usa la MISMA lógica que la app (app.js): confluencia de 5 factores, perfiles por temporalidad,
filtros, calidad de 6 comprobaciones y predicción calibrada.

Variables de entorno (Render → Environment):
  TELEGRAM_TOKEN    token que da @BotFather (obligatorio para activar el bot)
  TELEGRAM_CHAT_ID  tu chat (el bot te lo dice al vincular; ponlo para que no se pierda al actualizar)
  TG_TFS            temporalidades a vigilar, en minutos, separadas por coma (por defecto: 15)
  TG_MIN            estrellas mínimas para avisar: 2 o 3 (por defecto: 2)
"""
import asyncio
import hashlib
import hmac
import json
import math
import os
import time
from datetime import datetime, timezone

import httpx
from fastapi import HTTPException

TOKEN = os.getenv("TELEGRAM_TOKEN", "").strip()
API = f"https://api.telegram.org/bot{TOKEN}"
STATE_FILE = os.path.join(os.path.dirname(__file__), ".bot_state.json")
IVL = {1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h", 1440: "1d"}
TFN = {1: "1m", 5: "5m", 15: "15m", 60: "1h", 240: "4h", 1440: "1D"}
UPKS = {1: 5, 5: 3, 15: 4, 60: 4, 240: 6, 1440: 5}
HN = 10
MIN_CONF = 4
def acierto_txt():
    r = RRv()
    return "~6–7 de cada 10 (objetivo 1:1)" if r <= 1 else "~6 de cada 10 (objetivo 1:1,5)" if r <= 1.5 else "~5 de cada 10 (objetivo 1:2)" if r <= 2 else "~3 de cada 10 (objetivo 1:3)"


def RRv():
    """Objetivo en veces el riesgo (TP1). 1 = modo preciso: medido en oro 15m con todos los filtros, acierta ~67%."""
    try:
        return float(ST.get("rr", 1.0))
    except Exception:
        return 1.0



# Perfiles recomendados (iguales a la app)
PROFILES = {
    5: dict(entry="brk", stop="str", noAsia=True, htf=True, adx=True, nombre="ruptura, stop por estructura, todos los filtros"),
    15: dict(entry="ret", stop="atr", noAsia=True, htf=False, adx=False, vol=True, mr=True,
             nombre="retroceso a la EMA 20, stop 1.5×ATR, sin Asia, filtro de volatilidad + rebotes"),
    60: dict(entry="brk", stop="str", noAsia=True, htf=False, adx=False, nombre="ruptura, stop por estructura, sin Asia"),
}


def eff(tf):
    p = PROFILES.get(tf, dict(entry="brk", stop="atr", noAsia=tf <= 60, htf=False, adx=False, nombre="ruptura, stop 1.5×ATR"))
    if p.get("mr") and CUR.get() != "oro":  # los rebotes solo funcionaron en oro
        p = {**p, "mr": False, "nombre": "retroceso a la EMA 20, stop 1.5×ATR, sin Asia, filtro de volatilidad"}
    return p


def vol_pct(A, W=900):
    """Posición del ATR actual entre el de las ~900 velas anteriores (0 = más bajo, 1 = más alto). Igual que app.js."""
    import bisect
    out, win = [], []
    for i, v in enumerate(A):
        bisect.insort(win, v)
        if i - W - 1 >= 0:
            win.pop(bisect.bisect_left(win, A[i - W - 1]))
        out.append(bisect.bisect_left(win, v) / len(win))
    return out


# ------------------------------------------------------------------ indicadores (idénticos a app.js)
def ema(a, n):
    k, out, e = 2 / (n + 1), [], a[0]
    for i, x in enumerate(a):
        if i:
            e = x * k + e * (1 - k)
        out.append(e)
    return out


def rsi(c, n=14):
    o = [50.0] * len(c)
    g = l = 0.0
    for i in range(1, len(c)):
        d = c[i] - c[i - 1]
        u, w = max(d, 0), max(-d, 0)
        if i <= n:
            g += u / n
            l += w / n
        else:
            g = (g * (n - 1) + u) / n
            l = (l * (n - 1) + w) / n
        o[i] = 100 - 100 / (1 + g / l) if l else 100.0
    return o


def atr(d, n=14):
    o, a = [], 0.0
    for i, x in enumerate(d):
        tr = x["high"] - x["low"] if i == 0 else max(x["high"] - x["low"], abs(x["high"] - d[i - 1]["close"]), abs(x["low"] - d[i - 1]["close"]))
        a = a + tr / n if i < n else (a * (n - 1) + tr) / n
        o.append(a)
    return o


def macd_h(c):
    e12, e26 = ema(c, 12), ema(c, 26)
    m = [a - b for a, b in zip(e12, e26)]
    s = ema(m, 9)
    return [a - b for a, b in zip(m, s)]


def bb_mid(c, n=20):
    return [c[i] if i < n else sum(c[i - n + 1:i + 1]) / n for i in range(len(c))]


def adx(d, n=14):
    L = len(d)
    o = [0.0] * L
    tr = pd = md = ad = 0.0
    for i in range(1, L):
        u = d[i]["high"] - d[i - 1]["high"]
        w = d[i - 1]["low"] - d[i]["low"]
        t = max(d[i]["high"] - d[i]["low"], abs(d[i]["high"] - d[i - 1]["close"]), abs(d[i]["low"] - d[i - 1]["close"]))
        P = u if (u > w and u > 0) else 0
        M = w if (w > u and w > 0) else 0
        if i <= n:
            tr += t; pd += P; md += M
        else:
            tr = tr - tr / n + t; pd = pd - pd / n + P; md = md - md / n + M
        a = 100 * pd / tr if tr else 0
        b = 100 * md / tr if tr else 0
        dx = 100 * abs(a - b) / (a + b) if a + b else 0
        ad = (ad * (i - 1) + dx) / i if i < 2 * n else (ad * (n - 1) + dx) / n
        o[i] = ad
    return o


def htf(d, sec, k):
    s2, b, idx = sec * k, [], []
    for x in d:
        t = math.floor(x["time"] / s2) * s2
        if b and b[-1][0] == t:
            b[-1][1] = x["close"]
        else:
            b.append([t, x["close"]])
        idx.append(len(b) - 1)
    c = [x[1] for x in b]
    e1, e2 = ema(c, 20), ema(c, 50)
    return [(1 if e1[j - 1] > e2[j - 1] else -1) if j > 0 else 0 for j in idx]


def sign(x):
    return (x > 0) - (x < 0)


def utc_hour(t):
    return datetime.fromtimestamp(t, timezone.utc).hour


# ------------------------------------------------------------------ señales (idénticas a app.js)
def signals(d, tf):
    """Señales sobre velas CERRADAS. Devuelve (señales, preparado)."""
    E = eff(tf)
    c = [x["close"] for x in d]
    e20, e50, e200 = ema(c, 20), ema(c, 50), ema(c, 200)
    R, A, H, B = rsi(c), atr(d), macd_h(c), bb_mid(c)
    X = adx(d) if E["adx"] else None
    T = htf(d, tf * 60, UPKS[tf]) if E["htf"] and tf in UPKS else None
    VP = vol_pct(A) if E.get("vol") else None
    L, out, last, pend = len(d), [], -99, None
    for i in range(210, L):
        if i - last < 6:
            continue
        b = s = 0
        if e20[i] > e50[i] and c[i] > e200[i]: b += 1
        if e20[i] < e50[i] and c[i] < e200[i]: s += 1
        if 50 < R[i] < 70 and R[i] > R[i - 1]: b += 1
        if 30 < R[i] < 50 and R[i] < R[i - 1]: s += 1
        if H[i] > 0 and H[i] > H[i - 1]: b += 1
        if H[i] < 0 and H[i] < H[i - 1]: s += 1
        if c[i] > B[i]: b += 1
        if c[i] < B[i]: s += 1
        w = d[i - 10:i]
        if c[i] > max(q["high"] for q in w): b += 1
        if c[i] < min(q["low"] for q in w): s += 1
        dr = 1 if (b >= MIN_CONF and b > s) else -1 if (s >= MIN_CONF and s > b) else 0
        if not dr:
            continue
        h = utc_hour(d[i]["time"])
        if E["noAsia"] and tf <= 60 and (h < 7 or h >= 20):
            continue
        if X and X[i] < 20:
            continue
        if T and T[i] != dr:
            continue
        if VP and VP[i] < 0.5:  # volatilidad baja: medido, ahí la estrategia pierde
            continue
        j, e, fill = i, c[i], False
        if E["entry"] == "ret":
            j, inv = -1, False
            for k in range(i + 1, min(L - 1, i + 6) + 1):
                lv = e20[k - 1]
                if (dr > 0 and d[k]["low"] <= lv) or (dr < 0 and d[k]["high"] >= lv):
                    j = k
                    e = min(d[k]["open"], lv) if dr > 0 else max(d[k]["open"], lv)
                    break
                if (dr > 0 and d[k]["close"] < e50[k]) or (dr < 0 and d[k]["close"] > e50[k]):
                    inv = True
                    break
            if j < 0:
                last = i
                if not inv and i + 6 > L - 1:
                    pend = dict(dir=dr, i=i, time=d[i]["time"], lv=e20[L - 1], left=i + 6 - L + 1, score=max(b, s), h=h)
                continue
            fill = True
        rk = 1.5 * A[i]
        if E["stop"] == "str":
            ww = d[max(0, j - 10):j + 1]
            ext = min(q["low"] for q in ww) if dr > 0 else max(q["high"] for q in ww)
            rk = min(max(abs(e - ext) + 0.1 * A[i], 0.5 * A[i]), 3 * A[i])
        last = j
        out.append(dict(i=j, si=i, time=d[j]["time"], dir=dr, entry=e, sl=e - dr * rk, tp1=e + dr * RRv() * rk,
                        tp2=e + dr * (RRv() + 1) * rk, risk=rk, score=max(b, s), h=h, fill=fill))
    if E.get("mr"):  # 🔄 rebote a la media (igual que app.js)
        R2 = rsi(c, 2)
        X2 = X or adx(d)
        lm = -99
        for i in range(30, L):
            if i - lm < 3 or X2[i] > 20:
                continue
            h = utc_hour(d[i]["time"])
            if h < 7 or h >= 20:
                continue
            if VP and VP[i] < 0.5:
                continue
            m = B[i]
            sd = math.sqrt(sum((c[j] - m) ** 2 for j in range(i - 19, i + 1)) / 20)
            dr = 1 if (c[i] < m - 2 * sd and R2[i] < 5) else -1 if (c[i] > m + 2 * sd and R2[i] > 95) else 0
            if not dr:
                continue
            e, rk = c[i], 1.5 * A[i]
            tp = max(m, e + 0.3 * A[i]) if dr > 0 else min(m, e - 0.3 * A[i])
            lm = i
            out.append(dict(i=i, si=i, time=d[i]["time"], dir=dr, entry=e, sl=e - dr * rk, tp1=tp, tp2=tp, risk=rk,
                            score=5, h=h, fill=False, kind="mr", hold=12))
        out.sort(key=lambda g: g["i"])
    return out, pend


def levels(d):
    hi, lo = [], []
    for i in range(5, len(d) - 5):
        h = l = True
        for k in range(1, 6):
            if d[i]["high"] <= d[i - k]["high"] or d[i]["high"] <= d[i + k]["high"]: h = False
            if d[i]["low"] >= d[i - k]["low"] or d[i]["low"] >= d[i + k]["low"]: l = False
        if h: hi.append(d[i]["high"])
        if l: lo.append(d[i]["low"])
    p, o = d[-1]["close"], []
    o += sorted([x for x in hi[-40:] if x > p])[:2]
    o += sorted([x for x in lo[-40:] if x < p], reverse=True)[:2]
    sg = d[-150:]
    Hh, Ll = max(x["high"] for x in sg), min(x["low"] for x in sg)
    o += [Ll + (Hh - Ll) * r for r in (0.382, 0.5, 0.618)]
    return o


def predict_dir(d):
    """Dirección de la predicción calibrada (0 si no hay ventaja), como en la app."""
    c = [x["close"] for x in d]
    F = dict(c=c, e20=ema(c, 20), e50=ema(c, 50), e200=ema(c, 200), R=rsi(c), H=macd_h(c), A=atr(d), B=bb_mid(c))

    def sc(i):
        y = c[i - 19:i + 1]
        m = sum(y) / 20
        sl = sum((k - 9.5) * (v - m) for k, v in enumerate(y)) / 665
        H = F["H"]
        R = F["R"][i]
        fs = [1 if F["e20"][i] > F["e50"][i] else -1,
              1 if c[i] > F["e200"][i] else -1,
              0.5 * sign(H[i]) + 0.5 * sign(H[i] - H[i - 1]),
              -0.5 if R > 70 else 0.5 if R < 30 else (R - 50) / 25,
              max(-1, min(1, sl * 20 / F["A"][i])),
              0.5 if c[i] > F["B"][i] else -0.5]
        return sum(fs) / 5.5

    L = len(d)
    s = sc(L - 1)
    dr = 0 if abs(s) < 0.25 else sign(s)
    if not dr:
        return 0, None
    cs = []
    for i in range(max(210, L - 700), L - HN):
        v = sc(i)
        if abs(v) < 0.25:
            continue
        cs.append((v, sign(c[i + HN] - c[i]) == sign(v)))
    sim = [x for x in cs if sign(x[0]) == sign(s) and abs(abs(x[0]) - abs(s)) <= 0.15]
    if len(sim) < 20:
        sim = [x for x in cs if sign(x[0]) == sign(s)]
    if len(sim) < 20:
        return dr, None
    conf = sum(1 for x in sim if x[1]) / len(sim) * 100
    return (0 if conf < 50 else dr), conf


def quality(d, g, tf, pdir):
    if g.get("kind") == "mr":
        ck = [(True, "🔄 Rebote: fuera de la banda de Bollinger"), (True, "RSI(2) extremo"), (True, "Mercado lateral (ADX ≤ 20)"),
              (True, "Volatilidad alta (filtro medido)"), (True, "Sesión de Londres o Nueva York"), (pdir == g["dir"], "La predicción va a favor")]
        k = sum(1 for x in ck if x[0])
        return dict(ck=ck, k=k, st=3 if k >= 6 else 2, lab="Excelente" if k >= 6 else "Buena")
    i = g["i"]
    A = atr(d)[i]
    T = htf(d, tf * 60, UPKS[tf]) if tf in UPKS else None
    X = adx(d)
    lv = levels(d)
    h = g["h"]
    ck = [(g["score"] >= 5, "Confluencia completa (5/5)"),
          (bool(T) and T[i] == g["dir"], "A favor de la temporalidad mayor"),
          (7 <= h < 20, "Sesión de Londres o Nueva York"),
          (X[i] >= 20, "Mercado con tendencia (ADX ≥ 20)"),
          (any(abs(p - g["entry"]) <= 0.6 * A for p in lv), "Cerca de un nivel clave"),
          (pdir == g["dir"], "La predicción va a favor")]
    k = sum(1 for x in ck if x[0])
    st = 3 if k >= 5 else 2 if k >= 4 else 1
    return dict(ck=ck, k=k, st=st, lab="Excelente" if st == 3 else "Buena" if st == 2 else "Débil")


# ------------------------------------------------------------------ estado
def _load():
    try:
        with open(STATE_FILE) as fh:
            return json.load(fh)
    except Exception:
        return {}


ST = _load()
ST.setdefault("sent", [])
ST.setdefault("offset", 0)
ST.setdefault("pausa", 0)
ST.setdefault("tfs", [int(x) for x in os.getenv("TG_TFS", "15").replace(" ", "").split(",") if x.isdigit() and int(x) in IVL] or [15])
ST.setdefault("min", 3 if os.getenv("TG_MIN", "2").strip() == "3" else 2)
ENV_CHAT = os.getenv("TELEGRAM_CHAT_ID", "").strip()
RIESGO = float(os.getenv("TG_RIESGO", "250") or 250)          # $ máximos por operación
# ---- mercados: oro y plata (cada tarea del bot fija el suyo con CUR.set) ----
import contextvars
CUR = contextvars.ContextVar("mercado", default="oro")
TDX = contextvars.ContextVar("tendencia", default=None)
_CG = os.getenv("TG_CONTRATO", "MGC").strip().upper()
_CS = os.getenv("TG_CONTRATO_PLATA", "SIL").strip().upper()
MKB = {
    "oro": {"sym": "XAUUSDT", "yh": "gc", "fut": "GC1!", "base": "XAU/USDT", "nd": 1,
            "k": 100 if _CG == "GC" else 10, "cn": "GC" if _CG == "GC" else "MGC"},
    "plata": {"sym": "XAGUSDT", "yh": "si", "fut": "SI1!", "base": "XAG/USDT", "nd": 3,
              "k": 5000 if _CS == "SI" else 1000, "cn": "SI" if _CS == "SI" else "SIL"},
}
def MKC():
    return MKB[CUR.get()]
class _Dyn:  # se comporta como el valor del mercado actual dentro de f-strings y operaciones
    def __init__(self, key): self.key = key
    def __str__(self): return str(MKC()[self.key])
    def __format__(self, spec): return format(MKC()[self.key], spec)
    def __rmul__(self, o): return o * MKC()[self.key]
    def __mul__(self, o): return MKC()[self.key] * o
    def __eq__(self, o): return MKC()[self.key] == o
    __hash__ = None
CONTRATO = _Dyn("k")
CNOM = _Dyn("cn")
def mtag(mk=None):
    """sufijo para claves internas: vacío en oro (compatibilidad), ':ag' en plata."""
    return "" if (mk or CUR.get()) == "oro" else ":ag"
MAXPERD = int(os.getenv("TG_MAXPERD", "0") or 0)               # pérdidas reales para parar el día (0 = sin límite)
ST.setdefault("real", {"d": "", "l": 0, "w": 0})
ST.setdefault("mk", ["oro", "plata"])


def ny_now(t=None):
    from zoneinfo import ZoneInfo
    return datetime.fromtimestamp(t or time.time(), ZoneInfo("America/New_York"))


def trade_day(t=None):  # día de trading: 18:00 NY → 18:00 NY (igual que la app)
    from datetime import timedelta
    return (ny_now(t) + timedelta(hours=6)).strftime("%Y-%m-%d")


def real():
    r = ST["real"]
    if r.get("d") != trade_day():
        r.update(d=trade_day(), l=0, w=0)
    return r


def danger(t=None):
    if weekend(t):
        return None
    n = ny_now(t)
    m = n.hour * 60 + n.minute
    if n.weekday() == 4 and 720 <= m < 1020:
        return "viernes por la tarde (poco volumen)"
    if 595 <= m < 645:
        return "apertura de Nueva York y datos de las 10:00"
    if 765 <= m < 815:
        return "cierre de COMEX (movimientos falsos)"
    return None


def weekend(t=None):
    """Del viernes 17:00 al domingo 18:00 de Nueva York el GC (y Lucid) está cerrado;
    el XAU/USDT de Binance sigue moviéndose, así que lo usamos para estudiar y simular."""
    n = ny_now(t)
    wd, m = n.weekday(), n.hour * 60 + n.minute
    return (wd == 4 and m >= 1020) or wd == 5 or (wd == 6 and m < 1080)


STUDY = ("🛑 <b>Fin de semana: GC y Lucid están cerrados</b> (abren el domingo 18:00 de Nueva York). "
         "Esto es solo el precio de Binance, no es una entrada real.\n")


def study(txt):
    if not weekend():
        return txt
    return STUDY + txt


def stopped():
    return MAXPERD > 0 and real()["l"] >= MAXPERD


def size_line(entry, sl):
    r1 = abs(entry - sl) * CONTRATO
    n = int(RIESGO // r1) if r1 > 0 else 0
    return n, r1
if ENV_CHAT:
    ST["chat"] = ENV_CHAT
INFO = {"bot": None, "error": None, "ultima": None, "precios": {}}


def _save():
    ST["sent"] = ST["sent"][-500:]
    ST["auto"] = ST.get("auto", [])[-400:]
    ST["auto_seen"] = ST.get("auto_seen", [])[-600:]
    try:
        with open(STATE_FILE, "w") as fh:
            json.dump(ST, fh)
    except Exception:
        pass


def link_code():
    return hmac.new(TOKEN.encode(), b"vincular-oro", hashlib.sha256).hexdigest()[:10]


def fmt(x, n=None):
    return f"{x:,.{MKC()['nd'] if n is None else n}f}"


# ------------------------------------------------------------------ Telegram
async def tg(cli, method, **params):
    r = await cli.post(f"{API}/{method}", json=params, timeout=40)
    j = r.json()
    if not j.get("ok"):
        raise RuntimeError(j.get("description", "error de Telegram"))
    return j["result"]


async def send(cli, text, force=False, kb=None):
    if not ST.get("chat"):
        return False
    if not force and ST.get("pausa", 0) > time.time():
        return False
    extra = {"reply_markup": {"inline_keyboard": kb}} if kb else {}
    await tg(cli, "sendMessage", chat_id=ST["chat"], text=text, parse_mode="HTML", disable_web_page_preview=True, **extra)
    return True


# ------------------------------------------------------------------ seguir la operación
def follow_kb(tf, g):
    """Botones bajo una entrada confirmada. Guarda los datos de la señal para poder seguirla."""
    k = f"{tf}:{g['time']}{mtag()}"
    sig = ST.setdefault("sig", {})
    sig[k] = {"tf": tf, "dir": g["dir"], "entry": g["entry"], "sl": g["sl"], "tp1": g["tp1"], "t": g["time"], "mk": CUR.get(),
              "mr": g.get("kind") == "mr", "hold": g.get("hold")}
    for old in list(sig)[:-20]:  # guardamos solo las últimas 20
        sig.pop(old, None)
    return [[{"text": "✅ Entré", "callback_data": f"in:{k}"}, {"text": "❌ No entré", "callback_data": f"no:{k}"}]]


async def on_button(cli, q):
    data = q.get("data") or ""
    msg = q.get("message") or {}
    if str((msg.get("chat") or {}).get("id")) != str(ST.get("chat")):
        return
    try:
        await tg(cli, "answerCallbackQuery", callback_query_id=q["id"])
        await tg(cli, "editMessageReplyMarkup", chat_id=ST["chat"], message_id=msg["message_id"], reply_markup={"inline_keyboard": []})
    except Exception:
        pass
    act, _, k = data.partition(":")
    sg = ST.get("sig", {}).get(k)
    if act == "no" or not sg:
        if act == "in" and not sg:
            await send(cli, "No encontré esa señal (el servidor se reinició). Usa /preciso para ver la situación.", True)
        return
    W, Lo = [], []
    CUR.set(sg.get("mk", "oro"))
    try:
        W, Lo, _ = await long_stats(cli, sg["tf"])
    except Exception:
        pass
    lim = pct(W, .8) * sg["tf"] if len(W) + len(Lo) >= 8 else (150 if sg["tf"] <= 5 else 450)
    if sg.get("mr"):
        lim = sg["hold"] * sg["tf"]  # rebote: se cierra por tiempo
    ST["open"] = {**sg, "t0": int(time.time()), "last": int(time.time() * 1000), "be": False, "tw": False, "pw": False, "lim": lim}
    _save()
    await send(cli, f"👀 <b>Vigilando tu {'compra' if sg['dir'] > 0 else 'venta'}</b> ({MKC()['fut']} {TFN[sg['tf']]}).\n"
                    f"Te aviso si va +1R (para mover el stop a la entrada), si llega al TP1, si toca el SL, "
                    f"o si pasan ~{tmin(lim // sg['tf'], sg['tf'])} sin resultado.\n/cerre si la cierras tú antes.", True)


async def check_open(cli, deps):
    o = ST.get("open")
    if not o:
        return
    CUR.set(o.get("mk", "oro"))
    r = await cli.get("https://fapi.binance.com/fapi/v1/klines",
                      params={"symbol": MKC()["sym"], "interval": "1m", "startTime": o["last"], "limit": 500}, timeout=20)
    r.raise_for_status()
    now_ms = time.time() * 1000
    rows = [x for x in r.json() if x[6] < now_ms]
    if not rows:
        return
    off = _off["v"]
    dr, e, sl, tp = o["dir"], o["entry"], o["sl"], o["tp1"]
    rk = abs(e - sl)
    lado = ("compra" if dr > 0 else "venta") + ("" if CUR.get() == "oro" else " de plata")
    done = None
    for x in rows:
        hi, lo = float(x[2]), float(x[3])
        if (lo <= sl) if dr > 0 else (hi >= sl):
            done = "sl"; break
        if (hi >= tp) if dr > 0 else (lo <= tp):
            done = "tp"; break
        if not o["be"] and ((hi >= e + rk) if dr > 0 else (lo <= e - rk)):
            o["be"] = True
            await send(cli, f"✅ <b>Tu {lado} va +1R</b> ({px(e + dr * rk, off)}). Mueve el stop a la entrada ({px(e, off)}): "
                            f"así ya no puedes perder en esta operación.", True)
    o["last"] = rows[-1][6] + 1
    mins = (time.time() - o["t0"]) / 60
    if done:
        ST.pop("open", None)
        rr = real()
        if done == "tp":
            rr["w"] += 1
            await send(cli, f"🎯 <b>Tu {lado} llegó al TP1</b> ({px(tp, off)}) en {tmin(int(mins), 1)}: +{abs(tp - e) / rk:.1f}R. "
                            f"Cierra o asegura la ganancia. Anotada como ganada ✓.", True)
        else:
            if o["be"]:
                await send(cli, f"↩️ Tu {lado} volvió a la entrada. Si moviste el stop, sales sin pérdida; si no, tocó el SL ({px(sl, off)}). "
                                f"Si perdiste, escribe /perdi.", True)
            else:
                rr["l"] += 1
                await send(cli, f"🛑 <b>Tu {lado} tocó el stop</b> ({px(sl, off)}): −1R. Anotada como pérdida."
                                + (f"\n⛔ Llevas {rr['l']} pérdidas hoy: <b>para por hoy</b>." if stopped() else " Respira antes de la siguiente."), True)
    elif not o["tw"] and mins >= o["lim"]:
        o["tw"] = True
        if o.get("mr"):
            ST.pop("open", None)
            await send(cli, f"⌛ <b>Cierra tu rebote ahora</b>: ya pasaron {tmin(int(mins), 1)} sin llegar al objetivo ni al SL. "
                            f"Es la regla de salida por tiempo. Anota el resultado con /gane o /perdi.", True)
        else:
            await send(cli, f"⌛ <b>Tu {lado} lleva {tmin(int(mins), 1)}</b> sin llegar al TP1 ni al SL. Es más de lo normal: "
                            f"la probabilidad de llegar baja. Valora cerrar{' (ya está protegida en la entrada)' if o['be'] else ''}.", True)
    elif mins >= 3 * o["lim"]:
        ST.pop("open", None)
        await send(cli, f"Dejo de vigilar tu {lado} ({tmin(int(mins), 1)} abierta). Usa /preciso si sigues dentro.", True)
    elif not o["pw"] and mins >= 10:
        try:
            d = await klines(cli, o["tf"])
            pdir, _ = await asyncio.to_thread(predict_dir, d)
            if pdir == -dr:
                o["pw"] = True
                await send(cli, f"⚠️ La predicción de {TFN[o['tf']]} ahora va <b>en contra</b> de tu {lado}. Vigílala de cerca.", True)
        except Exception:
            pass
    _save()


AYUDA = ("<b>Comandos</b>\n/estado — situación ahora\n/preciso — entrada precisa y cuánto tiempo mantener (/preciso 5 para 5m)\n/perdi — anotar una pérdida real\n/cerre — dejar de vigilar tu operación\n/gane — anotar una ganancia real\n/resumen — resumen del mercado\n/mercado oro plata — qué mercados vigilar\n/tendencia — media de 200 días (solo a favor)\n/objetivo 1|1.5|2 — tamaño del objetivo\n/auto — resultados del simulador automático\n/semana — cómo salieron las señales de los últimos 7 días\n/minimo 2 o /minimo 3 — estrellas mínimas\n"
         "/tf 5 15 60 — temporalidades a vigilar\n/pausa 2 — silenciar 2 horas (sin número: hasta /reanudar)\n/reanudar — volver a avisar\n/ayuda — esta lista")


async def handle(cli, msg, deps):
    chat = str(msg["chat"]["id"])
    text = (msg.get("text") or "").strip()
    cmd, *args = (text.split() or [""])
    cmd = cmd.split("@")[0].lower()
    if cmd == "/start":
        if args and hmac.compare_digest(args[0], link_code()):
            ST["chat"] = chat
            _save()
            extra = "" if ENV_CHAT == chat else (f"\n\n📌 Para que no se pierda cuando el servidor se actualice, agrega en Render → Environment la variable "
                                                 f"<code>TELEGRAM_CHAT_ID</code> con el valor <code>{chat}</code>.")
            await tg(cli, "sendMessage", chat_id=chat, parse_mode="HTML",
                     text=f"✅ <b>Telegram vinculado con Oro Analyzer.</b>\nTe avisaré de entradas {'★★★' if ST['min'] == 3 else '★★ o mejores'} en "
                          f"{', '.join(TFN[t] for t in ST['tfs'])}, noticias de alto impacto y resúmenes de sesión.{extra}\n\n{AYUDA}")
        elif ST.get("chat") != chat:
            await tg(cli, "sendMessage", chat_id=chat, text="Para vincular este chat, abre la app Oro Analyzer y toca «Vincular Telegram».")
        return
    if ST.get("chat") != chat:
        return  # solo responde al chat vinculado
    if cmd == "/ayuda" or cmd == "/help":
        await send(cli, AYUDA, True)
    elif cmd == "/minimo" and args and args[0] in ("2", "3"):
        ST["min"] = int(args[0]); _save()
        await send(cli, f"Listo: avisaré de entradas {'★★★ (excelentes)' if ST['min'] == 3 else '★★ o mejores'}.", True)
    elif cmd == "/tf":
        tfs = [int(a) for a in args if a.isdigit() and int(a) in (1, 5, 15, 60, 240)]
        if tfs:
            ST["tfs"] = sorted(set(tfs)); _save()
        await send(cli, f"Vigilando: {', '.join(TFN[t] for t in ST['tfs'])}. (Opciones: 1 5 15 60 240)", True)
    elif cmd == "/pausa":
        hrs = float(args[0]) if args and args[0].replace(".", "", 1).isdigit() else 24 * 365
        ST["pausa"] = time.time() + hrs * 3600; _save()
        await send(cli, "🔕 Avisos en pausa " + (f"por {args[0]} h." if args else "hasta que escribas /reanudar."), True)
    elif cmd == "/reanudar":
        ST["pausa"] = 0; _save()
        await send(cli, "🔔 Avisos reanudados.", True)
    elif cmd in ("/perdi", "/perdí"):
        r = real(); r["l"] += 1; _save()
        await send(cli, (f"⛔ Llevas {r['l']} pérdidas reales hoy. <b>No te enviaré más entradas hasta mañana</b> (18:00 Nueva York). Descansa."
                         if stopped() else f"Anotada. Llevas {r['l']} pérdida{'s' if r['l'] != 1 else ''} hoy{f' (paro a las {MAXPERD})' if MAXPERD > 0 else ''}. Respira antes de la siguiente."), True)
    elif cmd in ("/gane", "/gané"):
        r = real(); r["w"] += 1; _save()
        await send(cli, f"✅ Anotada. Hoy: {r['w']} ganada{'s' if r['w'] != 1 else ''}, {r['l']} perdida{'s' if r['l'] != 1 else ''}.", True)
    elif cmd in ("/auto", "/simulador"):
        await send(cli, auto_txt(), True)
    elif cmd == "/objetivo":
        if args and args[0].replace(",", ".") in ("1", "1.5", "2", "3"):
            ST["rr"] = float(args[0].replace(",", ".")); _save()
        await send(cli, f"🎯 Objetivo (TP1): <b>{RRv():g} vez el riesgo</b>.\n"
                        "/objetivo 1 → preciso: acierta más (~67% en las pruebas), ganancias pequeñas y rápidas\n"
                        "/objetivo 2 → acierta menos (~55%), cada ganancia vale el doble", True)
    elif cmd == "/tendencia":
        if args and args[0].lower() in ("on", "si", "sí", "off", "no"):
            ST["ma200"] = args[0].lower() in ("on", "si", "sí"); _save()
        L = [f"📈 Filtro de la media de 200 días: <b>{'activado' if ST.get('ma200', True) else 'desactivado'}</b> (/tendencia on|off)"]
        for mk in mercados():
            CUR.set(mk)
            try:
                t = await asyncio.to_thread(deps["tendencia"], MKC()["yh"])
                L.append(f"{MKC()['fut'][:2]}: {fmt(t['cierre'])} vs media {fmt(t['ma200'])} ({t['dist']:+.1f}%) → "
                         f"<b>{'solo compras' if t['dir'] > 0 else 'solo ventas'}</b>")
            except Exception as e:
                L.append(f"{mk}: sin datos ({e})")
        CUR.set("oro")
        await send(cli, "\n".join(L), True)
    elif cmd == "/mercado":
        ms = [a.lower() for a in args if a.lower() in MKB]
        if ms:
            ST["mk"] = [m for m in ("oro", "plata") if m in ms]; _save()
        await send(cli, f"Mercados vigilados: <b>{' y '.join(mercados())}</b>.\nCámbialo con /mercado oro, /mercado plata o /mercado oro plata.", True)
    elif cmd in ("/preciso", "/precision", "/precisión"):
        tfs = [int(a) for a in args if a.isdigit() and int(a) in (1, 5, 15, 60, 240)] or ST["tfs"]
        ms = [a.lower() for a in args if a.lower() in MKB] or mercados()
        await send(cli, "🔍 Calculando…", True)
        for mk in ms:
            CUR.set(mk)
            for tf in tfs[:3]:
                try:
                    await send(cli, await preciso_txt(cli, deps, tf), True)
                except Exception as e:
                    await send(cli, f"{mk} {TFN[tf]}: no pude calcular ({e})", True)
        CUR.set("oro")
    elif cmd in ("/cerre", "/cerré"):
        o = ST.pop("open", None); _save()
        await send(cli, "Listo, dejo de vigilarla. Si fue pérdida, escribe /perdi; si fue ganancia, /gane." if o else "No estaba vigilando ninguna operación.", True)
    elif cmd == "/estado":
        o = ST.get("open")
        await send(cli, await estado_txt(cli, deps) + (f"\n👀 Vigilando tu {'compra' if o['dir'] > 0 else 'venta'} {TFN[o['tf']]} desde hace {tmin(int((time.time() - o['t0']) / 60), 1)}" if o else ""), True)
    elif cmd == "/semana":
        await send(cli, "🔍 Revisando la semana…", True)
        await send(cli, await semana_txt(cli), True)
    elif cmd == "/resumen":
        await send(cli, await resumen_txt(deps), True)
    else:
        await send(cli, AYUDA, True)


# ------------------------------------------------------------------ mercado
async def klines(cli, tf, limit=1000):
    r = await cli.get("https://fapi.binance.com/fapi/v1/klines", params={"symbol": MKC()["sym"], "interval": IVL[tf], "limit": limit}, timeout=20)
    r.raise_for_status()
    now_ms = time.time() * 1000
    d = [dict(time=x[0] // 1000, open=float(x[1]), high=float(x[2]), low=float(x[3]), close=float(x[4]), volume=float(x[5]))
         for x in r.json() if x[6] < now_ms]  # solo velas cerradas
    if len(d) < 260:
        raise RuntimeError(f"pocos datos de {MKC()['base']}")
    return d


_OFFS = {k: {"t": 0, "v": None} for k in MKB}


class _OffProxy:
    def __getitem__(self, k): return _OFFS[CUR.get()][k]
    def __setitem__(self, k, v): _OFFS[CUR.get()][k] = v


_off = _OffProxy()


def gc_offset(deps, d15):
    """Diferencia reciente GC=F − XAU/USDT (mediana de las últimas ~3 h)."""
    _off["t"] = time.time()
    try:
        gc, _ = deps["from_yahoo"]("15", MKC()["yh"])
        m = {x["time"]: x for x in d15}
        lastT = gc[-1]["time"]
        df = []
        for x in gc:
            p = m.get(x["time"])
            if p and x["time"] >= lastT - 3 * 3600:
                df += [x["open"] - p["open"], x["close"] - p["close"]]
        if len(df) >= 4:
            df.sort()
            _off["v"] = df[len(df) // 2]
    except Exception:
        pass
    return _off["v"]


async def offset_for(cli, deps, tf, d):
    """Ajuste a GC1! (se recalcula cada 5 min con velas de 15m)."""
    if time.time() - _off["t"] >= 300:
        d15 = d if tf == 15 else await klines(cli, 15)
        await asyncio.to_thread(gc_offset, deps, d15)
    return _off["v"]


def news_block(cal):
    now = time.time()
    for e in cal:
        if e["impacto"] == "High" and e["t"] - now <= 1800 and now - e["t"] <= 900:
            return e
    return None


async def get_cal(deps):
    try:
        return (await asyncio.to_thread(deps["calendario"]))["eventos"]
    except Exception:
        return []


async def get_tend(deps):
    """Media de 200 días del futuro del mercado actual (regla de Paul Tudor Jones). None si está apagada o falla."""
    if not ST.get("ma200", True) or "tendencia" not in deps:
        return None
    try:
        return await asyncio.to_thread(deps["tendencia"], MKC()["yh"])
    except Exception:
        return None


def px(v, off):
    return fmt(v + off) if off is not None else fmt(v)


def mk_label(off):
    m = MKC()
    return m["fut"] if off is not None else m["base"]


def mr_msg(tf, g, Q, off):
    n, r1 = size_line(g["entry"], g["sl"])
    ic, lado = ("🟢", "COMPRA AHORA") if g["dir"] > 0 else ("🔴", "VENDE AHORA")
    return "\n".join([
        f"{ic} <b>🔄 REBOTE: {lado}</b> · {mk_label(off)} {TFN[tf]} {'★' * Q['st']}{'☆' * (3 - Q['st'])}",
        f"Entrada <b>{px(g['entry'], off)}</b> · SL <b>{px(g['sl'], off)}</b> · Objetivo <b>{px(g['tp1'], off)}</b> (la media)",
        f"📏 Máximo <b>{n} {CNOM}</b> (riesgo ${fmt(n * r1, 0)})",
        f"⌛ <b>Máximo {tmin(g['hold'], tf)}</b>: si no llega al objetivo ni al SL, cierra al precio que haya.",
        "🎲 Rebote hacia la media: en las pruebas acertó ~56% de las veces. No es algo seguro.",
        "⚠️ Apoyo al análisis, no es asesoría."])


def entry_msg(tf, g, Q, off, d):
    if g.get("kind") == "mr":
        return mr_msg(tf, g, Q, off)
    side = "▲ Señal de compra" if g["dir"] > 0 else "▼ Señal de venta"
    n, r1 = size_line(g["entry"], g["sl"])
    ok = [t for v, t in Q["ck"] if v]
    lines = [f"<b>{side} {'★' * Q['st']}{'☆' * (3 - Q['st'])} {Q['lab']}</b> · {mk_label(off)} {TFN[tf]}",
             f"Entrada <b>{px(g['entry'], off)}</b> · SL <b>{px(g['sl'], off)}</b>",
             f"TP1 <b>{px(g['tp1'], off)}</b> · TP2 {px(g['tp2'], off)}",
             "✔ " + " · ".join(ok[:4]),
             f"📏 Máximo <b>{n} {CNOM}</b> para no pasar de ${fmt(RIESGO, 0)} (1 {CNOM} ≈ ${fmt(r1, 0)})",
             f"🎲 No es una orden ni algo seguro: en las pruebas acertó {acierto_txt()}; rachas de pérdidas son normales.",
             f"<i>Perfil {TFN[tf]}: {eff(tf)['nombre']}.</i>"]
    if off is not None:
        lines.append(f"<i>{MKC()['base']} {fmt(d[-1]['close'])} · ajuste {MKC()['fut']} {off:+.{MKC()['nd']}f}</i>")
    lines.append("⚠️ Apoyo al análisis, no es asesoría. Opera con tu propio criterio.")
    return "\n".join(lines)


def pend_msg(tf, p, off, d):
    side = "COMPRA" if p["dir"] > 0 else "VENTA"
    A = atr(d)[-1]
    E = eff(tf)
    rk = 1.5 * A
    if E["stop"] == "str":
        ww = d[-11:]
        ext = min(q["low"] for q in ww) if p["dir"] > 0 else max(q["high"] for q in ww)
        rk = min(max(abs(p["lv"] - ext) + 0.1 * A, 0.5 * A), 3 * A)
    sl, tp = p["lv"] - p["dir"] * rk, p["lv"] + p["dir"] * RRv() * rk
    n, r1 = size_line(p["lv"], sl)
    return (f"<b>⏳ POSIBLE {side} (esperando retroceso)</b> · {mk_label(off)} {TFN[tf]}\n"
            f"Señal confirmada. Entrada si el precio vuelve a <b>{px(p['lv'], off)}</b> (EMA 20).\n"
            f"SL ≈ {px(sl, off)} · TP1 ≈ {px(tp, off)}\n"
            f"📏 Máximo {n} {CNOM} (1 {CNOM} ≈ ${fmt(r1, 0)})\n"
            f"<b>Todavía no entres.</b> Te mando «✅ CONFIRMADO» si llega a la entrada, o «❌ CANCELADO» si se anula "
            f"({p['left']} vela{'s' if p['left'] != 1 else ''} o si cruza la EMA 50).\n"
            f"🎲 No es una orden ni algo seguro.")


async def hold_txt(cli, tf):
    """Cuánto mantener, según cuánto tardaron las señales ganadoras en el historial."""
    try:
        W, Lo, _ = await long_stats(cli, tf)
    except Exception:
        return ""
    if len(W) + len(Lo) < 8:
        return ""
    return (f"⌛ <b>Mantén ~{tmin(pct(W, .5), tf)}</b> (lo normal para llegar al TP1). "
            f"Si en <b>{tmin(pct(W, .8), tf)}</b> no tocó ni el SL ni el TP1, valora cerrar.")


def go_msg(tf, g, Q, off, d, hold):
    lado = "COMPRA AHORA" if g["dir"] > 0 else "VENDE AHORA"
    ic = "🟢" if g["dir"] > 0 else "🔴"
    n, r1 = size_line(g["entry"], g["sl"])
    L = [f"{ic} <b>CONFIRMADO: {lado}</b> · {mk_label(off)} {TFN[tf]} {'★' * Q['st']}{'☆' * (3 - Q['st'])}",
         f"Entrada <b>{px(g['entry'], off)}</b> · SL <b>{px(g['sl'], off)}</b> · TP1 <b>{px(g['tp1'], off)}</b>",
         f"📏 Máximo <b>{n} {CNOM}</b> (riesgo ${fmt(n * r1, 0)})"]
    if hold:
        L.append(hold)
    L.append(f"🎲 No es algo seguro: en las pruebas acertó {acierto_txt()}. Si el precio ya se alejó de la entrada, no lo persigas.")
    return "\n".join(L)


async def verdict(d, g, tf, blk):
    """¿Se puede entrar con esta señal? Devuelve (ok, motivo, Q)."""
    pdir, _ = await asyncio.to_thread(predict_dir, d)
    Q = await asyncio.to_thread(quality, d, g, tf, pdir)
    if blk:
        why = f"noticia ({blk['titulo']})" if isinstance(blk, dict) else (f"hora peligrosa: {blk}" if isinstance(blk, str) else "llegaste a tus pérdidas máximas de hoy")
        return False, why, Q
    if Q["st"] < ST["min"]:
        return False, f"la entrada quedó floja ({Q['k']}/6 comprobaciones)", Q
    if pdir == -g["dir"] and g.get("kind") != "mr":
        return False, "la predicción ahora va en contra", Q
    if TDX.get() and TDX.get()["dir"] == -g["dir"]:
        t = TDX.get()
        return False, (f"va contra la tendencia diaria: {MKC()['fut'][:2]} está {'por encima' if t['dir'] > 0 else 'por debajo'} "
                       f"de su media de 200 días ({t['dist']:+.1f}%)"), Q
    k, r1 = size_line(g["entry"], g["sl"])
    if k < 1:
        return False, f"el stop quedó grande: 1 {CNOM} arriesga ${fmt(r1, 0)}, más que tu máximo ${fmt(RIESGO, 0)}", Q
    return True, "", Q


async def check_tf(cli, tf, deps, cal, warm):
    d = await klines(cli, tf)
    off = await offset_for(cli, deps, tf, d)
    S, P = await asyncio.to_thread(signals, d, tf)
    INFO["precios"][TFN[tf]] = d[-1]["close"]
    n = len(d) - 1
    wk = weekend()
    TDX.set(await get_tend(deps))
    if wk:  # GC y Lucid cerrados: sin avisos de entrada hasta el domingo 18:00 de Nueva York
        ST.setdefault("pend", {}).pop(str(tf) + mtag(), None)
        return
    blk = news_block(cal) or danger() or stopped()
    PD = ST.setdefault("pend", {})
    pk = str(tf) + mtag()
    wp = PD.get(pk)  # «preparado» que avisamos y sigue sin resolver
    g = S[-1] if S else None
    if g and g["i"] == n:
        key = f"e:{tf}:{g['time']}{mtag()}"
        if key not in ST["sent"]:
            ST["sent"].append(key)
            if not warm:
                ok, why, Q = await verdict(d, g, tf, blk)
                was = bool(wp and g.get("si") is not None and d[g["si"]]["time"] == wp["time"])
                if ok:
                    ht = "" if g.get("kind") == "mr" else await hold_txt(cli, tf)
                    await send(cli, study(go_msg(tf, g, Q, off, d, ht) if was else entry_msg(tf, g, Q, off, d) + ("\n" + ht if ht else "")),
                               kb=None if ST.get("open") else follow_kb(tf, g))
                elif was:
                    await send(cli, study(f"⚠️ <b>NO ENTRES</b> · {mk_label(off)} {TFN[tf]}: el precio llegó a la entrada de la {'compra' if g['dir'] > 0 else 'venta'} preparada, "
                                    f"pero ahora no la confirmo: {why}."))
                if was:
                    PD.pop(pk, None)
    if wp and pk in PD and not (P and P["time"] == wp["time"]):
        # el «preparado» desapareció sin entrada: se canceló (cruzó la EMA 50 o pasaron 6 velas)
        filled = any(d[x["si"]]["time"] == wp["time"] for x in S if x.get("si") is not None)
        PD.pop(pk, None)
        if not warm and not filled:
            await send(cli, study(f"❌ <b>CANCELADO</b> · {mk_label(off)} {TFN[tf]}: la {'compra' if wp['dir'] > 0 else 'venta'} preparada no llegó a su entrada "
                            f"(o cruzó la EMA 50). <b>No entres.</b>"))
    if P:
        key = f"p:{tf}:{P['time']}{mtag()}"
        if key not in ST["sent"]:
            ST["sent"].append(key)
            if not warm and not blk:
                pdir, _ = await asyncio.to_thread(predict_dir, d)
                tdir = (TDX.get() or {}).get("dir")
                if pdir != -P["dir"] and tdir != -P["dir"]:
                    await send(cli, study(pend_msg(tf, P, off, d)))
                    PD[pk] = {"time": P["time"], "dir": P["dir"]}
    _save()


# ------------------------------------------------------------------ /preciso
def outcome(d, g, upto=None):
    """Recorre las velas tras la entrada hasta tocar SL o TP1. Devuelve ('tp'|'sl'|None, velas)."""
    L = len(d) if upto is None else upto
    dr, sl, tp = g["dir"], g["sl"], g["tp1"]
    for j in range(g["i"] + 1, L):
        q = d[j]
        if (q["low"] <= sl) if dr > 0 else (q["high"] >= sl):
            return "sl", j - g["i"]   # si toca ambos en la misma vela, contamos pérdida (prudente)
        if (q["high"] >= tp) if dr > 0 else (q["low"] <= tp):
            return "tp", j - g["i"]
    return None, L - 1 - g["i"]


def pct(a, q):
    a = sorted(a)
    return a[min(len(a) - 1, max(0, int(round(q * (len(a) - 1)))))] if a else None


def tmin(bars, tf):
    m = bars * tf
    return f"{m} min" if m < 90 else f"{m / 60:.1f} h".replace(".0 h", " h")


_HS = {}


async def long_stats(cli, tf):
    """Tiempos de las señales en ~4 páginas de historial (6000 velas), cacheado 1 h."""
    c = _HS.get((CUR.get(), tf))
    if c and time.time() - c[0] < 3600:
        return c[1], c[2], c[3]
    rows, end = [], None
    for _ in range(4):
        pr = {"symbol": MKC()["sym"], "interval": IVL[tf], "limit": 1500}
        if end: pr["endTime"] = end
        r = await cli.get("https://fapi.binance.com/fapi/v1/klines", params=pr, timeout=20)
        r.raise_for_status()
        j = r.json()
        if not j: break
        rows = j + rows
        end = j[0][0] - 1
        if len(j) < 1500: break
    now_ms = time.time() * 1000
    seen, d = set(), []
    for x in rows:
        if x[0] in seen or x[6] >= now_ms: continue
        seen.add(x[0])
        d.append(dict(time=x[0] // 1000, open=float(x[1]), high=float(x[2]), low=float(x[3]), close=float(x[4]), volume=float(x[5])))
    d.sort(key=lambda q: q["time"])
    S, _ = await asyncio.to_thread(signals, d, tf)
    W, Lo = hold_stats(d, S, tf)
    days = round(len(d) * tf / 1440)
    _HS[(CUR.get(), tf)] = (time.time(), W, Lo, days)
    return W, Lo, days


def hold_stats(d, S, tf):
    W, Lo = [], []
    for g in S[:-1] if S else []:
        r, b = outcome(d, g)
        if r == "tp": W.append(b)
        elif r == "sl": Lo.append(b)
    return W, Lo


async def preciso_txt(cli, deps, tf):
    d = await klines(cli, tf, 1500)
    off = await offset_for(cli, deps, tf, d)
    S, P = await asyncio.to_thread(signals, d, tf)
    pdir, conf = await asyncio.to_thread(predict_dir, d)
    try:
        W, Lo, days = await long_stats(cli, tf)
    except Exception:
        W, Lo = hold_stats(d, S, tf); days = round(len(d) * tf / 1440)
    n = len(d) - 1
    tot = len(W) + len(Lo)
    head = f"<b>🎯 Preciso · {mk_label(off)} {TFN[tf]}</b> · {px(d[-1]['close'], off)}"
    if tot >= 8:
        wr = len(W) / tot * 100
        t50, t25, t75 = pct(W, .5), pct(W, .25), pct(W, .75)
        tl = pct(Lo, .5) if Lo else None
        stats = (f"⏱ En las últimas {tot} señales (~{days} días): ganaron {len(W)} ({wr:.0f}%).\n"
                 f"Las ganadoras llegaron al TP1 en <b>~{tmin(t50, tf)}</b> (normalmente entre {tmin(t25, tf)} y {tmin(t75, tf)})."
                 + (f" Las perdedoras tocaron el stop en ~{tmin(tl, tf)}." if tl else ""))
        tlimit = pct(W, .8)
    else:
        stats, tlimit = f"⏱ Pocas señales recientes ({tot}) para medir el tiempo con precisión.", None
    pred = ("🔮 Predicción próximas " + tmin(HN, tf) + ": " +
            ("sin ventaja clara" if not pdir else f"{'alcista' if pdir > 0 else 'bajista'} ({conf:.0f}% de aciertos en casos parecidos)" if conf else ('alcista' if pdir > 0 else 'bajista')))
    cal = await get_cal(deps)
    td = await get_tend(deps)
    blk = news_block(cal)
    why = (f"noticia: {blk['titulo']}" if blk else None) or (f"hora peligrosa: {danger()}" if danger() else None) or \
          (f"llevas {real()['l']} pérdidas reales hoy" if stopped() and not weekend() else None)
    g = S[-1] if S else None
    out = [head] + ([STUDY.strip()] if weekend() else [])
    # 1) ¿Hay una señal en curso (abierta, sin tocar SL ni TP)?
    if g and 2 < n - g["i"] <= 40:
        r, b = outcome(d, g)
        if r is None:
            lado = "COMPRA" if g["dir"] > 0 else "VENTA"
            out.append(f"📍 <b>{lado} en curso</b> desde hace {tmin(b, tf)}: entrada {px(g['entry'], off)} · SL {px(g['sl'], off)} · TP1 {px(g['tp1'], off)}")
            if tlimit:
                rest = tlimit - b
                out.append(f"⌛ Si estás dentro: mantén mientras no toque el SL, como mucho <b>~{tmin(max(rest, 1), tf)} más</b>. "
                           + ("Ya pasó el tiempo normal: si no avanza, valora cerrar o subir el stop a la entrada." if rest <= 0 else
                              "Si para entonces no llegó al TP1, la probabilidad de llegar baja: valora cerrar."))
            if pdir == -g["dir"]:
                out.append("⚠️ La predicción ya va en contra de esta operación.")
    # 2) Qué hacer ahora
    if why:
        out.append(f"⏸ <b>Ahora: ESPERA</b> ({why}).")
    elif g and g["i"] >= n - 2 and outcome(d, g)[0] is None:
        Q = await asyncio.to_thread(quality, d, g, tf, pdir)
        k, r1 = size_line(g["entry"], g["sl"])
        if td and td["dir"] == -g["dir"]:
            out.append(f"⏸ <b>Ahora: ESPERA</b>. Hay {'compra' if g['dir'] > 0 else 'venta'}, pero va contra la media de 200 días.")
        elif Q["st"] < 2 or (pdir == -g["dir"] and g.get("kind") != "mr"):
            out.append(f"⏸ <b>Ahora: ESPERA</b>. Hay señal pero es floja ({Q['k']}/6) o la predicción va en contra.")
        elif k < 1:
            out.append(f"⏸ <b>Ahora: ESPERA</b>. El stop está a {fmt(abs(g['entry'] - g['sl']))} pts: 1 {CNOM} arriesga ${fmt(r1, 0)}, más que tu máximo ${fmt(RIESGO, 0)}.")
        else:
            lado = "▲ SEÑAL DE COMPRA" if g["dir"] > 0 else "▼ SEÑAL DE VENTA"
            out.append(f"<b>{lado} {'★' * Q['st']}{'☆' * (3 - Q['st'])}</b>\nEntrada <b>{px(g['entry'], off)}</b> · SL <b>{px(g['sl'], off)}</b> · TP1 <b>{px(g['tp1'], off)}</b>\n"
                       f"📏 Máximo {k} {CNOM} (riesgo ${fmt(k * r1, 0)})"
                       + (f"\n⌛ Tiempo objetivo: ~{tmin(pct(W, .5), tf)}. Límite: si en <b>{tmin(tlimit, tf)}</b> no tocó ni SL ni TP1, valora cerrar." if tlimit else ""))
    elif P:
        out.append(f"⏳ <b>Posible {'compra' if P['dir'] > 0 else 'venta'}</b> solo si el precio vuelve a {px(P['lv'], off)} (EMA 20); se cancela en {P['left']} velas.")
    else:
        out.append("⏸ <b>Ahora: sin entrada.</b> No hay señal reciente que cumpla las condiciones.")
    if td:
        out.append(f"📈 Tendencia diaria: {MKC()['fut'][:2]} {td['dist']:+.1f}% respecto a su media de 200 días → "
                   f"<b>{'solo compras' if td['dir'] > 0 else 'solo ventas'}</b>")
    out += [stats, pred, "🎲 Estimaciones con datos pasados, no garantías. No es asesoría."]
    return "\n".join(out)


async def check_news(cli, cal, warm):
    now = time.time()
    for e in cal:
        if e["impacto"] != "High" or not (0 < e["t"] - now <= 900):
            continue
        key = f"n:{e['t']}:{e['titulo']}"
        if key in ST["sent"]:
            continue
        ST["sent"].append(key)
        if not warm:
            mins = max(1, round((e["t"] - now) / 60))
            hora = datetime.fromtimestamp(e["t"], timezone.utc).strftime("%H:%M UTC")
            await send(cli, f"📅 <b>{e['titulo']}</b> en {mins} min ({hora}).\nPronóstico {e.get('pronostico') or '—'} · anterior {e.get('anterior') or '—'}\n"
                            f"Cuidado con la volatilidad: lo prudente es no abrir operaciones hasta 15 min después.")


async def resumen_txt(deps):
    try:
        inf = await asyncio.to_thread(deps["informe"])
    except Exception as e:
        return f"No pude armar el resumen ahora ({e})."
    tf = " · ".join(f"{k} {v['tendencia']}" for k, v in inf["tfs"].items())
    cal = await get_cal(deps)
    now = time.time()
    prox = [e for e in cal if e["impacto"] == "High" and now < e["t"] < now + 86400][:3]
    news = "\n".join(f"• {datetime.fromtimestamp(e['t'], timezone.utc).strftime('%H:%M UTC')} {e['titulo']}" for e in prox) or "• Sin noticias de alto impacto en 24 h"
    return (f"<b>📋 Resumen GC1!</b> · {inf['precio']:,.1f} · sesgo <b>{inf['sesgo']}</b>\n{tf}\n"
            f"Resistencias: {' · '.join(fmt(x) for x in inf['resistencias'])}\nSoportes: {' · '.join(fmt(x) for x in inf['soportes'])}\n"
            f"<b>Noticias</b>\n{news}\n<i>{inf['fuente']}</i>")


async def estado_txt(cli, deps):
    cal = await get_cal(deps)
    out = []
    for mk, tf in [(m, t) for m in mercados() for t in ST["tfs"]]:
        CUR.set(mk)
        try:
            d = await klines(cli, tf)
            off = await offset_for(cli, deps, tf, d)
            S, P = await asyncio.to_thread(signals, d, tf)
            g = S[-1] if S else None
            line = f"<b>{TFN[tf]}</b> · {mk_label(off)} {px(d[-1]['close'], off)}"
            if P:
                line += f"\n⏳ Preparado para {'comprar' if P['dir'] > 0 else 'vender'} si vuelve a {px(P['lv'], off)}"
            elif g:
                line += f"\nÚltima señal: {'compra' if g['dir'] > 0 else 'venta'} hace {len(d) - 1 - g['i']} velas"
            out.append(line)
        except Exception as e:
            out.append(f"<b>{TFN[tf]}</b> · sin datos ({e})")
    CUR.set("oro")
    blk = news_block(cal)
    h = datetime.now(timezone.utc).hour
    pausa = ST.get("pausa", 0) > time.time()
    return ("<b>Estado</b>\n" + "\n".join(out) +
            (f"\n📅 {blk['titulo']}: ventana de noticia, señales en pausa" if blk else "") +
            (f"\n⚠️ Hora peligrosa: {danger()} — sin avisos" if danger() else "") +
            (f"\n⛔ {real()['l']} pérdidas reales hoy: sin avisos hasta mañana" if stopped() else "") +
            ("\n🌙 Sesión de Asia: señales en pausa hasta 07:00 UTC" if (h < 7 or h >= 20) else "") +
            f"\nAvisos: {'🔕 en pausa' if pausa else '🔔 activos'} · mínimo {'★★★' if ST['min'] == 3 else '★★'}")


async def semana_txt(cli):
    """Cómo salieron las señales de los últimos 7 días (TP1 antes que SL), por temporalidad."""
    since = time.time() - 7 * 86400
    L = ["<b>📊 Las señales de los últimos 7 días</b> (Binance, con las reglas de cada perfil)"]
    tot_w = tot_l = 0
    for mk, tf in [(m, t) for m in mercados() for t in sorted(set(ST["tfs"]) | {5, 15})]:
        CUR.set(mk)
        try:
            d = await klines(cli, tf, 1500)
        except Exception as e:
            L.append(f"{TFN[tf]}: sin datos ({e})"); continue
        S, _ = await asyncio.to_thread(signals, d, tf)
        S = [g for g in S if g["time"] >= since]
        w = l = o = 0
        rs = []
        for g in S:
            r, b = outcome(d, g)
            if r == "tp": w += 1; rs.append("✅")
            elif r == "sl": l += 1; rs.append("❌")
            else: o += 1; rs.append("⏳")
        tot_w += w; tot_l += l
        nm = f"{MKC()['fut'][:2]} {TFN[tf]}"
        if not S:
            L.append(f"<b>{nm}</b>: ninguna señal."); continue
        R = w * RRv() - l
        L.append(f"<b>{nm}</b>: {len(S)} señal{'es' if len(S) != 1 else ''} · {w} ganada{'s' if w != 1 else ''} · {l} perdida{'s' if l != 1 else ''}" + (f" · {o} abiertas" if o else "")
                 + f" · resultado {R:+.0f}R\n{''.join(rs[-20:])}")
    CUR.set("oro")
    L.append(f"<i>R = lo que arriesgas en una operación. Ganar 1 = +{RRv():g}R, perder 1 = −1R.</i>")
    if tot_w + tot_l:
        L.append(f"Acierto total: {tot_w / (tot_w + tot_l) * 100:.0f}% ({tot_w} de {tot_w + tot_l}).")
    L.append("💡 Manda esta captura a Claude en el chat para revisar la estrategia.")
    return "\n".join(L)


async def check_summary(cli, deps, warm):
    now = datetime.now(timezone.utc)
    if now.weekday() == 5 and now.hour == 10 and now.minute < 10:
        key = f"w:{now.date()}"
        if key not in ST["sent"]:
            ST["sent"].append(key)
            if not warm:
                await send(cli, await semana_txt(cli))
    if now.weekday() >= 5:
        return
    for slot, (hh, mm) in {"lon": (7, 0), "ny": (13, 30)}.items():
        t = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if 0 <= (now - t).total_seconds() < 600:
            key = f"r:{now.date()}:{slot}"
            if key not in ST["sent"]:
                ST["sent"].append(key)
                if not warm:
                    titulo = "🇬🇧 Apertura de Londres" if slot == "lon" else "🇺🇸 Apertura de Nueva York"
                    await send(cli, f"<b>{titulo}</b>\n" + await resumen_txt(deps))


# ------------------------------------------------------------------ bucles
async def updates_loop(deps):
    async with httpx.AsyncClient() as cli:
        while True:
            try:
                res = await tg(cli, "getUpdates", offset=ST["offset"], timeout=25, allowed_updates=["message", "callback_query"])
                if (INFO["error"] or "").startswith("Telegram"):
                    INFO["error"] = None  # volvió a funcionar: no dejamos un error viejo a la vista
                for u in res:
                    ST["offset"] = u["update_id"] + 1
                    try:
                        if "message" in u:
                            await handle(cli, u["message"], deps)
                        elif "callback_query" in u:
                            await on_button(cli, u["callback_query"])
                    except Exception as e:
                        INFO["error"] = f"comando: {e}"
                _save()
            except Exception as e:
                INFO["error"] = f"Telegram: {type(e).__name__} {e}".strip()
                await asyncio.sleep(30)  # espera antes de reintentar (token mal puesto, red, etc.)


WARMED = set()

# ------------------------------------------------------------------ 🤖 simulador automático
AUTO_TFS = [int(x) for x in os.getenv("AUTO_TFS", "5,15,60").replace(" ", "").split(",") if x.isdigit() and int(x) in IVL] or [5, 15, 60]
AUTO_MAXBARS = 96  # una operación de tendencia sin resultado se cierra tras 96 velas (8 h en 5m, 24 h en 15m)
ST.setdefault("auto", [])
ST.setdefault("auto_seen", [])


async def auto_tf(cli, tf, deps, cal, warm):
    """Simula sola cada señal que cumpliría las reglas del aviso (2★ o más, filtros incluidos), en su temporalidad."""
    d = await klines(cli, tf)
    S, _ = await asyncio.to_thread(signals, d, tf)
    g = S[-1] if S else None
    n = len(d) - 1
    if not g or g["i"] != n:
        return
    key = f"{CUR.get()}:{tf}:{g['time']}"
    if key in ST["auto_seen"]:
        return
    ST["auto_seen"].append(key)
    if warm:
        return
    TDX.set(await get_tend(deps))
    blk = news_block(cal) or danger()
    ok, why, Q = await verdict(d, g, tf, blk)
    if not ok or Q["st"] < 2:
        return
    ST["auto"].append({
        "id": key, "mk": CUR.get(), "tf": tf, "dir": g["dir"], "kind": g.get("kind", "tend"), "stars": Q["st"],
        "entry": g["entry"], "sl": g["sl"], "tp": g["tp1"], "risk": abs(g["entry"] - g["sl"]), "off": _off["v"],
        "t0": int(d[n]["time"]) + tf * 60, "last": (int(d[n]["time"]) + tf * 60) * 1000,
        "lim": (g.get("hold") or AUTO_MAXBARS) * tf * 60, "st": "open", "t1": None, "r": None})


async def auto_update(cli):
    """Cierra las simulaciones abiertas con velas de 1 minuto: objetivo, stop o tiempo."""
    now = time.time()
    for mk in MKB:
        op = [t for t in ST["auto"] if t["st"] == "open" and t["mk"] == mk]
        if not op:
            continue
        CUR.set(mk)
        r = await cli.get("https://fapi.binance.com/fapi/v1/klines", timeout=20,
                          params={"symbol": MKC()["sym"], "interval": "1m", "startTime": min(t["last"] for t in op), "limit": 1000})
        r.raise_for_status()
        rows = [x for x in r.json() if x[6] < now * 1000]
        for t in op:
            dr, e, sl, tp, rk = t["dir"], t["entry"], t["sl"], t["tp"], t["risk"] or 1e-9
            for x in rows:
                if x[0] < t["last"]:
                    continue
                hi, lo, cl = float(x[2]), float(x[3]), float(x[4])
                if (lo <= sl) if dr > 0 else (hi >= sl):
                    t.update(st="sl", r=-1.0, t1=int(x[0] // 1000) + 60)
                elif (hi >= tp) if dr > 0 else (lo <= tp):
                    t.update(st="tp", r=round(abs(tp - e) / rk, 2), t1=int(x[0] // 1000) + 60)
                elif x[0] // 1000 + 60 - t["t0"] >= t["lim"]:
                    t.update(st="time", r=round((cl - e) * dr / rk, 2), t1=int(x[0] // 1000) + 60)
                t["last"] = x[6] + 1
                if t["st"] != "open":
                    break
    CUR.set("oro")


def auto_stats():
    res = {}
    for t in ST["auto"]:
        k = f"{t['mk']}:{t['tf']}"
        a = res.setdefault(k, {"mk": t["mk"], "tf": t["tf"], "n": 0, "ganadas": 0, "R": 0.0, "abiertas": 0})
        if t["st"] == "open":
            a["abiertas"] += 1
            continue
        a["n"] += 1
        a["ganadas"] += 1 if (t["r"] or 0) > 0 else 0
        a["R"] = round(a["R"] + (t["r"] or 0), 2)
    for a in res.values():
        a["acierto"] = round(a["ganadas"] / a["n"] * 100) if a["n"] else None
    return sorted(res.values(), key=lambda a: (a["mk"], a["tf"]))


def auto_txt():
    st = auto_stats()
    if not st:
        return "🤖 El simulador automático aún no tiene operaciones. Cada señal de 2★ o más (5m, 15m y 1h) se simula sola."
    L = ["<b>🤖 Simulador automático</b> (señales de 2★ o más, simuladas en su temporalidad)"]
    for a in st:
        nm = f"{'GC' if a['mk'] == 'oro' else 'SI'} {TFN[a['tf']]}"
        L.append(f"<b>{nm}</b>: {a['n']} cerradas · acierto {a['acierto'] if a['acierto'] is not None else '—'}% · {a['R']:+.1f}R"
                 + (f" · {a['abiertas']} abierta{'s' if a['abiertas'] != 1 else ''}" if a["abiertas"] else ""))
    L.append("<i>R = veces el riesgo. Sin comisiones. Detalle en la app, en el Diario.</i>")
    return "\n".join(L)



def mercados():
    return [m for m in ST.get("mk", ["oro"]) if m in MKB] or ["oro"]


async def market_loop(deps):
    warm = True  # la primera vuelta solo registra lo que ya había, para no repetir avisos tras reiniciar
    async with httpx.AsyncClient() as cli:
        while True:
            if not ST.get("chat"):  # sin chat vinculado no hay a quién avisar: no gasta recursos
                await asyncio.sleep(30)
                continue
            try:
                cal = await get_cal(deps)
                await check_news(cli, cal, warm)
                errs = 0
                for mk in mercados():
                    CUR.set(mk)
                    w = warm or mk not in WARMED
                    WARMED.add(mk)
                    for tf in list(ST["tfs"]):
                        try:
                            await check_tf(cli, tf, deps, cal, w)
                        except Exception as e:
                            errs += 1
                            INFO["error"] = f"{TFN.get(tf, tf)}{'' if mk == 'oro' else ' plata'}: {type(e).__name__} {e}".strip()
                CUR.set("oro")
                if not weekend():
                    for mk in ("oro", "plata"):
                        CUR.set(mk)
                        for tf in AUTO_TFS:
                            try:
                                await auto_tf(cli, tf, deps, cal, warm)
                            except Exception as e:
                                errs += 1
                                INFO["error"] = f"{TFN.get(tf, tf)} simulador: {type(e).__name__} {e}".strip()
                    CUR.set("oro")
                try:
                    await auto_update(cli)
                except Exception as e:
                    INFO["error"] = f"seguimiento simulador: {type(e).__name__} {e}".strip()
                try:
                    await check_open(cli, deps)
                except Exception as e:
                    errs += 1
                    INFO["error"] = f"seguimiento: {type(e).__name__} {e}".strip()
                await check_summary(cli, deps, warm)
                INFO["ultima"] = int(time.time())
                if (INFO["error"] or "").startswith(("mercado", "seguimiento", "1m", "5m", "15m", "1h", "4h")) and not errs:
                    INFO["error"] = None
                _save()
            except Exception as e:
                INFO["error"] = f"mercado: {e}"
            warm = False
            await asyncio.sleep(60 - time.time() % 60 + 3)  # justo después de cada cierre de minuto


async def _get_me():
    try:
        async with httpx.AsyncClient() as cli:
            INFO["bot"] = (await tg(cli, "getMe"))["username"]
    except Exception as e:
        INFO["error"] = f"Token de Telegram: {e}"


def setup(app, **deps):
    @app.get("/api/telegram/estado")
    async def tg_estado():
        if not TOKEN:
            return {"configurado": False}
        if not INFO["bot"]:
            await _get_me()
        return {"configurado": True, "bot": INFO["bot"], "vinculado": bool(ST.get("chat")), "fijo": bool(ENV_CHAT),
                "link": f"https://t.me/{INFO['bot']}?start={link_code()}" if INFO["bot"] else None,
                "tfs": [TFN[t] for t in ST["tfs"]], "min": ST["min"], "pausa": ST.get("pausa", 0) > time.time(),
                "ultima": INFO["ultima"], "error": INFO["error"]}

    @app.get("/api/autosim")
    async def autosim():
        return {"tfs": [TFN[t] for t in AUTO_TFS], "stats": auto_stats(), "trades": ST.get("auto", [])[-200:]}

    @app.post("/api/telegram/prueba")
    async def tg_prueba():
        if not TOKEN or not ST.get("chat"):
            raise HTTPException(400, "Telegram no está vinculado")
        async with httpx.AsyncClient() as cli:
            await send(cli, "✅ Prueba de Oro Analyzer: los avisos llegan a este chat.\n" + AYUDA, True)
        return {"ok": True}

    async def _start():
        if not TOKEN:
            return
        await _get_me()
        asyncio.create_task(updates_loop(deps))
        asyncio.create_task(market_loop(deps))

    app.router.on_startup.append(_start)
