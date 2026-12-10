"""Oro Analyzer - backend (FastAPI).
Sirve la app y entrega velas reales de oro en /api/candles?tf=15
Proveedores: Yahoo Finance (GC=F, sin clave) o Twelve Data (XAU/USD, con clave en .env)."""
import os, time
from datetime import datetime, timezone

import httpx
import yfinance as yf
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

load_dotenv()
TD_KEY = os.getenv("TWELVE_DATA_KEY", "").strip()
PROVIDER = "twelvedata" if TD_KEY else "yahoo"
CACHE_SECONDS = 25
MAX_BARS = 1500
BASE = os.path.dirname(__file__)

# tf (minutos) -> (intervalo Yahoo, periodo Yahoo, intervalo Twelve Data)
TF = {
    "1":    ("1m",  "7d",   "1min"),
    "5":    ("5m",  "60d",  "5min"),
    "15":   ("15m", "60d",  "15min"),
    "60":   ("60m", "730d", "1h"),
    "240":  ("60m", "730d", "4h"),   # Yahoo no tiene 4h: se agrupa desde 1h
    "1440": ("1d",  "5y",   "1day"),
}

app = FastAPI(title="Oro Analyzer")
_cache: dict = {}


def from_yahoo(tf: str):
    interval, period, _ = TF[tf]
    df = yf.Ticker("GC=F").history(period=period, interval=interval)
    if df.empty:
        raise ValueError("Yahoo no devolvio datos (mercado cerrado o limite de uso)")
    if tf == "240":
        df = df.resample("4h").agg({"Open": "first", "High": "max", "Low": "min",
                                    "Close": "last", "Volume": "sum"}).dropna()
    return [{"time": int(ts.timestamp()), "open": float(r.Open), "high": float(r.High),
             "low": float(r.Low), "close": float(r.Close), "volume": float(r.Volume)}
            for ts, r in df.tail(MAX_BARS).iterrows()], "GC=F"


def from_twelvedata(tf: str):
    r = httpx.get("https://api.twelvedata.com/time_series", timeout=15, params={
        "symbol": "XAU/USD", "interval": TF[tf][2], "outputsize": MAX_BARS,
        "timezone": "UTC", "apikey": TD_KEY})
    j = r.json()
    if j.get("status") == "error" or "values" not in j:
        raise ValueError(j.get("message", "Respuesta invalida de Twelve Data"))
    out = []
    for v in reversed(j["values"]):  # vienen del mas nuevo al mas viejo
        t = datetime.strptime(v["datetime"][:19].ljust(19, "0") if len(v["datetime"]) < 19
                              else v["datetime"][:19], "%Y-%m-%d %H:%M:%S") \
            if len(v["datetime"]) > 10 else datetime.strptime(v["datetime"], "%Y-%m-%d")
        out.append({"time": int(t.replace(tzinfo=timezone.utc).timestamp()),
                    "open": float(v["open"]), "high": float(v["high"]), "low": float(v["low"]),
                    "close": float(v["close"]), "volume": float(v.get("volume") or 0)})
    return out, "XAU/USD"


@app.get("/api/candles")
def candles(tf: str = "15"):
    if tf not in TF:
        raise HTTPException(400, f"tf debe ser uno de {list(TF)}")
    hit = _cache.get(tf)
    if hit and time.time() - hit[0] < CACHE_SECONDS:
        return hit[1]
    try:
        data, symbol = from_twelvedata(tf) if PROVIDER == "twelvedata" else from_yahoo(tf)
    except Exception as e:
        raise HTTPException(502, f"Error de datos ({PROVIDER}): {e}")
    payload = {"provider": PROVIDER, "symbol": symbol, "candles": data}
    _cache[tf] = (time.time(), payload)
    return payload


@app.get("/")
def index():
    return FileResponse(os.path.join(BASE, "index.html"))


# --- Archivos PWA (instalable en el celular) ---
STATIC = {"/manifest.json": ("manifest.json", "application/manifest+json"),
          "/sw.js": ("sw.js", "application/javascript"),
          "/icon-192.png": ("icon-192.png", "image/png"),
          "/icon-512.png": ("icon-512.png", "image/png")}

def _serve(path):
    name, mime = STATIC[path]
    return FileResponse(os.path.join(BASE, name), media_type=mime)

for _p in STATIC:
    app.add_api_route(_p, (lambda p=_p: _serve(p)), methods=["GET"], include_in_schema=False)


# --- GC1! (futuro del oro COMEX) para ajustar el precio en vivo de PAXG ---
_gc_cache: dict = {}

@app.get("/api/gc")
def gc(tf: str = "15", n: int = 400):
    """Velas de GC=F (Yahoo Finance, ~10 min de retraso): base GC - PAXG e historial largo para backtesting."""
    if tf not in ("1", "5", "15", "60", "240", "1440"):
        raise HTTPException(400, "tf debe ser 1, 5, 15, 60, 240 o 1440")
    n = max(50, min(int(n), 6000))
    hit = _gc_cache.get(tf)
    if not (hit and time.time() - hit[0] < 240):
        try:
            interval, period, _ = TF[tf]
            df = yf.Ticker("GC=F").history(period=period, interval=interval)
            if df.empty:
                raise ValueError("sin datos")
            if tf == "240":
                df = df.resample("4h").agg({"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}).dropna()
            data = [{"time": int(ts.timestamp()), "open": float(r.Open), "high": float(r.High), "low": float(r.Low),
                     "close": float(r.Close), "volume": float(r.Volume)} for ts, r in df.iterrows()]
            hit = (time.time(), data)
            _gc_cache[tf] = hit
        except Exception as e:
            if not hit:
                raise HTTPException(502, f"Error leyendo GC=F: {e}")
    return {"symbol": "GC=F", "candles": hit[1][-n:]}


# =====================================================================
# INFORME GC1!: análisis multi-temporalidad (15m / 1h / 4h) + IA opcional
# =====================================================================
import json

ANT_KEY = os.getenv("ANTHROPIC_API_KEY", "").strip()
ANT_MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
ANT_VER = os.getenv("ANTHROPIC_VERSION", "2023-06-01")
_multi_cache: dict = {}
_ia_cache: dict = {}


def _multi():
    """Velas de 15m, 1h y 4h. Prioriza GC=F (futuro real); si falla, XAU/USD de Twelve Data."""
    hit = _multi_cache.get("m")
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    out, src = {}, None
    try:
        for tf in ("5", "15", "60", "240"):
            out[tf], _ = from_yahoo(tf)
        src = "GC1! · Yahoo GC=F (~10 min de retraso)"
    except Exception:
        if not TD_KEY:
            raise
        for tf in ("5", "15", "60", "240"):
            out[tf], _ = from_twelvedata(tf)
        src = "XAU/USD · Twelve Data (GC1! no disponible ahora)"
    res = (out, src)
    _multi_cache["m"] = (time.time(), res)
    return res


def _ema(v, n):
    k, e, o = 2 / (n + 1), v[0], []
    for x in v:
        e = x * k + e * (1 - k)
        o.append(e)
    return o


def _rsi(c, n=14):
    g = l = 0.0
    r = 50.0
    for i in range(1, len(c)):
        d = c[i] - c[i - 1]
        u, w = max(d, 0), max(-d, 0)
        if i <= n:
            g += u / n; l += w / n
        else:
            g = (g * (n - 1) + u) / n; l = (l * (n - 1) + w) / n
        r = 100 - 100 / (1 + g / l) if l else 100.0
    return r


def _atr(d, n=14):
    a = 0.0
    for i, x in enumerate(d):
        tr = x["high"] - x["low"] if i == 0 else max(x["high"] - x["low"], abs(x["high"] - d[i - 1]["close"]), abs(x["low"] - d[i - 1]["close"]))
        a = a + tr / n if i < n else (a * (n - 1) + tr) / n
    return a


def _pivots(d, k):
    hi, lo = [], []
    for i in range(k, len(d) - k):
        w = d[i - k:i + k + 1]
        if d[i]["high"] == max(x["high"] for x in w):
            hi.append(d[i]["high"])
        if d[i]["low"] == min(x["low"] for x in w):
            lo.append(d[i]["low"])
    return hi, lo


def _estado(d):
    c = [x["close"] for x in d]
    e20, e50, e200 = _ema(c, 20)[-1], _ema(c, 50)[-1], _ema(c, 200)[-1]
    p = c[-1]
    sc = (1 if p > e20 else -1) + (1 if e20 > e50 else -1) + (1 if e50 > e200 else -1)
    hi, lo = _pivots(d[-150:], 3)
    est = "mixta"
    if len(hi) >= 2 and len(lo) >= 2:
        if hi[-1] > hi[-2] and lo[-1] > lo[-2]:
            est = "máximos y mínimos crecientes"
        elif hi[-1] < hi[-2] and lo[-1] < lo[-2]:
            est = "máximos y mínimos decrecientes"
    return {"tendencia": "alcista" if sc >= 2 else "bajista" if sc <= -2 else "lateral", "puntaje": sc,
            "estructura": est, "rsi": round(_rsi(c), 1), "atr": round(_atr(d), 2),
            "ema20": round(e20, 2), "ema50": round(e50, 2), "ema200": round(e200, 2),
            "max": round(max(x["high"] for x in d[-30:]), 2), "min": round(min(x["low"] for x in d[-30:]), 2)}


def _cluster(v, tol):
    v, out = sorted(v), []
    for x in v:
        if out and x - out[-1][-1] <= tol:
            out[-1].append(x)
        else:
            out.append([x])
    return [(sum(g) / len(g), len(g)) for g in out]


def construir_informe():
    m, fuente = _multi()
    d5, d15, d60, d240 = m["5"], m["15"], m["60"], m["240"]
    if min(len(d5), len(d15), len(d60), len(d240)) < 60:
        raise ValueError("pocos datos para analizar")
    p = d5[-1]["close"]
    st = {"5m": _estado(d5), "15m": _estado(d15), "1h": _estado(d60), "4h": _estado(d240)}
    a60, a15 = st["1h"]["atr"], st["15m"]["atr"]
    # Niveles: pivotes de 1h y 4h + máximo/mínimo de las últimas 24 h
    h1, l1 = _pivots(d60[-200:], 3)
    h4, l4 = _pivots(d240[-120:], 2)
    last24 = d60[-24:]
    cand = h1 + l1 + h4 + l4 + [max(x["high"] for x in last24), min(x["low"] for x in last24)]
    lv = _cluster(cand, 0.3 * a60)
    lejos = 5 * a60  # ignora niveles demasiado lejanos
    res = sorted([x for x in lv if p + 0.1 * a15 < x[0] < p + lejos], key=lambda x: x[0])[:3]
    sop = sorted([x for x in lv if p - lejos < x[0] < p - 0.1 * a15], key=lambda x: -x[0])[:3]
    R = [round(x[0], 1) for x in res] + [round(p + k * a60, 1) for k in (2, 3, 4)]
    S = [round(x[0], 1) for x in sop] + [round(p - k * a60, 1) for k in (2, 3, 4)]
    R, S = R[:3], S[:3]
    w = 2 * st["4h"]["puntaje"] + 1.5 * st["1h"]["puntaje"] + st["15m"]["puntaje"] + 0.5 * st["5m"]["puntaje"]
    sesgo = "alcista" if w >= 3 else "bajista" if w <= -3 else "neutral"
    b = round(0.6 * a60, 1)

    def esc(nombre, lado, gatillo, ent, sl, tp1, tp2):
        rr = abs(tp1 - ent) / max(abs(ent - sl), 1e-9)
        return {"nombre": nombre, "lado": lado, "gatillo": gatillo, "entrada": round(ent, 1), "sl": round(sl, 1),
                "tp1": round(tp1, 1), "tp2": round(tp2, 1), "rr": round(rr, 1),
                "riesgo_gc": round(abs(ent - sl) * 100), "riesgo_mgc": round(abs(ent - sl) * 10)}

    largo_s = esc("Alcista", "compra", f"Rebote en el soporte {S[0]} con vela de rechazo en 5m/15m", S[0], S[0] - b, R[0], R[1])
    corto_s = esc("Bajista", "venta", f"Cierre de vela 1h por debajo de {S[0]} y retest", S[0], S[0] + b, S[1], S[2])
    corto_r = esc("Bajista", "venta", f"Rechazo en la resistencia {R[0]} con vela bajista en 5m/15m", R[0], R[0] + b, S[0], S[1])
    largo_r = esc("Alcista", "compra", f"Cierre de vela 1h por encima de {R[0]} y retest", R[0], R[0] - b, R[1], R[2])
    escenarios = [largo_s, corto_s] if sesgo != "bajista" else [corto_r, largo_r]
    h = datetime.now(timezone.utc).hour
    sesion = "Asia (poco volumen)" if h < 7 or h >= 21 else "Londres" if h < 12 else "Londres + Nueva York (más volatilidad)" if h < 16 else "Nueva York"
    notas = [f"Zona de ruido entre {S[0]} y {R[0]}: mejor esperar confirmación.",
             f"Sesión actual: {sesion}.",
             "Revisa el calendario económico (Fed, CPI, NFP) antes de entrar."]
    return {"fuente": fuente, "precio": round(p, 1), "hora": d5[-1]["time"], "sesgo": sesgo,
            "tfs": st, "resistencias": R, "soportes": S, "escenarios": escenarios, "notas": notas,
            "ia_disponible": bool(ANT_KEY)}


def _velas_txt(d, n):
    return "\n".join(f'{datetime.fromtimestamp(x["time"], timezone.utc):%m-%d %H:%M} {x["open"]:.1f} {x["high"]:.1f} {x["low"]:.1f} {x["close"]:.1f}' for x in d[-n:])


def analisis_ia(inf):
    hit = _ia_cache.get("t")
    if hit and time.time() - hit[0] < 120:
        return hit[1]
    m, _ = _multi()
    sistema = ("Eres un analista técnico de futuros de oro (GC, COMEX). Respondes en español, claro y conciso (máx. 350 palabras). "
               "Estructura: 1) Contexto (4h, 1h, 15m, 5m), 2) Niveles clave, 3) Escenarios alcista y bajista con gatillo, entrada, SL y TP, "
               "4) Riesgo (en GC cada $1 = $100 por contrato; en MGC $10). Basa todo SOLO en los datos dados; no inventes noticias ni eventos. "
               "Termina con: 'Análisis técnico de apoyo, no es asesoría financiera.'")
    usuario = ("Datos calculados:\n" + json.dumps({k: inf[k] for k in ("fuente", "precio", "sesgo", "tfs", "resistencias", "soportes", "escenarios")}, ensure_ascii=False) +
               "\n\nVelas 4h (UTC, O H L C):\n" + _velas_txt(m["240"], 30) +
               "\n\nVelas 1h:\n" + _velas_txt(m["60"], 48) +
               "\n\nVelas 15m:\n" + _velas_txt(m["15"], 40) +
               "\n\nVelas 5m:\n" + _velas_txt(m["5"], 36) +
               "\n\nDame el análisis para operar hoy.")
    r = httpx.post("https://api.anthropic.com/v1/messages", timeout=60, headers={
        "x-api-key": ANT_KEY, "anthropic-version": ANT_VER, "content-type": "application/json"},
        json={"model": ANT_MODEL, "max_tokens": 1500, "system": sistema, "messages": [{"role": "user", "content": usuario}]})
    j = r.json()
    if r.status_code != 200:
        raise ValueError((j.get("error") or {}).get("message", f"HTTP {r.status_code}"))
    txt = "".join(b.get("text", "") for b in j.get("content", []) if b.get("type") == "text")
    _ia_cache["t"] = (time.time(), txt)
    return txt


@app.get("/api/analisis")
def analisis(ia: int = 0):
    try:
        inf = construir_informe()
    except Exception as e:
        raise HTTPException(502, f"No pude armar el informe: {e}")
    if ia:
        if not ANT_KEY:
            raise HTTPException(400, "Falta ANTHROPIC_API_KEY en Render")
        try:
            inf["ia_texto"] = analisis_ia(inf)
        except Exception as e:
            raise HTTPException(502, f"Error de la IA: {e}")
    return inf
