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


FUT = {"gc": "GC=F", "si": "SI=F"}      # oro y plata (futuros COMEX)
SPOT = {"gc": "XAU/USD", "si": "XAG/USD"}


def from_yahoo(tf: str, sym: str = "gc"):
    interval, period, _ = TF[tf]
    df = yf.Ticker(FUT[sym]).history(period=period, interval=interval)
    if df.empty:
        raise ValueError("Yahoo no devolvio datos (mercado cerrado o limite de uso)")
    if tf == "240":
        df = df.resample("4h").agg({"Open": "first", "High": "max", "Low": "min",
                                    "Close": "last", "Volume": "sum"}).dropna()
    return [{"time": int(ts.timestamp()), "open": float(r.Open), "high": float(r.High),
             "low": float(r.Low), "close": float(r.Close), "volume": float(r.Volume)}
            for ts, r in df.tail(MAX_BARS).iterrows()], FUT[sym]


def from_twelvedata(tf: str, sym: str = "gc"):
    r = httpx.get("https://api.twelvedata.com/time_series", timeout=15, params={
        "symbol": SPOT[sym], "interval": TF[tf][2], "outputsize": MAX_BARS,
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
    return out, SPOT[sym]


@app.get("/api/candles")
def candles(tf: str = "15", sym: str = "gc"):
    if tf not in TF:
        raise HTTPException(400, f"tf debe ser uno de {list(TF)}")
    if sym not in FUT:
        raise HTTPException(400, "sym debe ser gc (oro) o si (plata)")
    hit = _cache.get((tf, sym))
    if hit and time.time() - hit[0] < CACHE_SECONDS:
        return hit[1]
    prov = PROVIDER
    try:
        data, symbol = from_twelvedata(tf, sym) if prov == "twelvedata" else from_yahoo(tf, sym)
    except Exception as e:
        # p. ej. la plata (XAG/USD) no entra en el plan gratis de Twelve Data: usamos Yahoo
        if prov != "twelvedata":
            raise HTTPException(502, f"Error de datos ({prov}): {e}")
        try:
            prov = "yahoo"
            data, symbol = from_yahoo(tf, sym)
        except Exception as e2:
            raise HTTPException(502, f"Error de datos (twelvedata: {e} · yahoo: {e2})")
    payload = {"provider": prov, "symbol": symbol, "candles": data}
    _cache[(tf, sym)] = (time.time(), payload)
    return payload


@app.get("/")
def index():
    return FileResponse(os.path.join(BASE, "index.html"), headers={"Cache-Control": "no-cache"})


# --- Archivos PWA (instalable en el celular) ---
STATIC = {"/manifest.json": ("manifest.json", "application/manifest+json"),
          "/sw.js": ("sw.js", "application/javascript"),
          "/icon-192.png": ("icon-192.png", "image/png"),
          "/icon-512.png": ("icon-512.png", "image/png"),
          "/app.js": ("app.js", "application/javascript; charset=utf-8"),
          "/app.css": ("app.css", "text/css; charset=utf-8")}

def _serve(path):
    name, mime = STATIC[path]
    return FileResponse(os.path.join(BASE, name), media_type=mime)

for _p in STATIC:
    app.add_api_route(_p, (lambda p=_p: _serve(p)), methods=["GET"], include_in_schema=False)


# --- GC1! (futuro del oro COMEX) para ajustar el precio en vivo de PAXG ---
_gc_cache: dict = {}

@app.get("/api/gc")
def gc(tf: str = "15", n: int = 400, sym: str = "gc"):
    """Velas de GC=F (Yahoo Finance, ~10 min de retraso): base GC - PAXG e historial largo para backtesting."""
    if tf not in ("1", "5", "15", "60", "240", "1440"):
        raise HTTPException(400, "tf debe ser 1, 5, 15, 60, 240 o 1440")
    if sym not in FUT:
        raise HTTPException(400, "sym debe ser gc (oro) o si (plata)")
    n = max(50, min(int(n), 6000))
    hit = _gc_cache.get((tf, sym))
    if not (hit and time.time() - hit[0] < 240):
        try:
            interval, period, _ = TF[tf]
            df = yf.Ticker(FUT[sym]).history(period=period, interval=interval)
            if df.empty:
                raise ValueError("sin datos")
            if tf == "240":
                df = df.resample("4h").agg({"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}).dropna()
            data = [{"time": int(ts.timestamp()), "open": float(r.Open), "high": float(r.High), "low": float(r.Low),
                     "close": float(r.Close), "volume": float(r.Volume)} for ts, r in df.iterrows()]
            hit = (time.time(), data)
            _gc_cache[(tf, sym)] = hit
        except Exception as e:
            if not hit:
                raise HTTPException(502, f"Error leyendo {FUT[sym]}: {e}")
    return {"symbol": FUT[sym], "candles": hit[1][-n:]}


# =====================================================================
# INFORME GC1!: análisis multi-temporalidad (15m / 1h / 4h) + IA opcional
# =====================================================================
import json

ANT_KEY = os.getenv("ANTHROPIC_API_KEY", "").strip()
ANT_MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
ANT_VER = os.getenv("ANTHROPIC_VERSION", "2023-06-01")
_multi_cache: dict = {}
_ia_cache: dict = {}


BSYM = {"gc": "XAUUSDT", "si": "XAGUSDT"}
BIV = {"5": "5m", "15": "15m", "60": "1h", "240": "4h"}
_boff: dict = {}


def from_binance(tf: str, sym: str = "gc"):
    """Velas en tiempo real de Binance Futuros (XAU/USDT u XAG/USDT), solo velas cerradas + la actual."""
    r = httpx.get("https://fapi.binance.com/fapi/v1/klines", timeout=10,
                  params={"symbol": BSYM[sym], "interval": BIV[tf], "limit": 500})
    r.raise_for_status()
    return [{"time": int(x[0] // 1000), "open": float(x[1]), "high": float(x[2]), "low": float(x[3]),
             "close": float(x[4]), "volume": float(x[5])} for x in r.json()]


def futuro_offset(sym: str, b15):
    """Diferencia entre el futuro (GC=F / SI=F, con retraso) y Binance: mediana de las velas de 15m comunes.
    Cambia muy despacio, así que el retraso de Yahoo no afecta al precio, que sale de Binance en tiempo real."""
    hit = _boff.get(sym)
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    try:
        y, _ = from_yahoo("15", sym)
        bm = {x["time"]: x["close"] for x in b15}
        dif = sorted(x["close"] - bm[x["time"]] for x in y[-24:] if x["time"] in bm)
        off = dif[len(dif) // 2] if len(dif) >= 4 else (hit[1] if hit else None)
    except Exception:
        off = hit[1] if hit else None
    _boff[sym] = (time.time(), off)
    return off


def _multi(sym="gc"):
    """Velas de 5m, 15m, 1h y 4h. Prioriza Binance en tiempo real ajustado al futuro (GC1!/SI1! estimado);
    si falla, Yahoo (futuro con ~10 min de retraso) y por último Twelve Data."""
    hit = _multi_cache.get(sym)
    if hit and time.time() - hit[0] < 30:
        return hit[1]
    out, src = {}, None
    fu = "GC1!" if sym == "gc" else "SI1!"
    try:
        for tf in ("5", "15", "60", "240"):
            out[tf] = from_binance(tf, sym)
        off = futuro_offset(sym, out["15"])
        base = "XAU/USDT" if sym == "gc" else "XAG/USDT"
        if off is not None:
            for tf in out:
                out[tf] = [{**x, "open": x["open"] + off, "high": x["high"] + off, "low": x["low"] + off,
                            "close": x["close"] + off} for x in out[tf]]
            src = f"{fu} estimado · Binance {base} en tiempo real (ajuste {off:+.{1 if sym == 'gc' else 3}f})"
        else:
            src = f"{base} · Binance en tiempo real (sin ajuste a {fu})"
    except Exception:
        out = {}
        try:
            for tf in ("5", "15", "60", "240"):
                out[tf], _ = from_yahoo(tf, sym)
            src = f"{fu} · Yahoo {FUT[sym]} (~10 min de retraso: Binance no respondió)"
        except Exception:
            if not TD_KEY:
                raise
            for tf in ("5", "15", "60", "240"):
                out[tf], _ = from_twelvedata(tf, sym)
            src = f"{SPOT[sym]} · Twelve Data (futuro no disponible ahora)"
    res = (out, src)
    _multi_cache[sym] = (time.time(), res)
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
            "estructura": est, "rsi": round(_rsi(c), 1), "atr": round(_atr(d), 4),
            "ema20": round(e20, 4), "ema50": round(e50, 4), "ema200": round(e200, 4),
            "max": round(max(x["high"] for x in d[-30:]), 4), "min": round(min(x["low"] for x in d[-30:]), 4)}


def _cluster(v, tol):
    v, out = sorted(v), []
    for x in v:
        if out and x - out[-1][-1] <= tol:
            out[-1].append(x)
        else:
            out.append([x])
    return [(sum(g) / len(g), len(g)) for g in out]


def construir_informe(sym="gc"):
    m, fuente = _multi(sym)
    nd, kb, km = (1, 100, 10) if sym == "gc" else (3, 5000, 1000)  # decimales y $ por punto (GC/MGC o SI/SIL)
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
    R = [round(x[0], nd) for x in res] + [round(p + k * a60, nd) for k in (2, 3, 4)]
    S = [round(x[0], nd) for x in sop] + [round(p - k * a60, nd) for k in (2, 3, 4)]
    R, S = R[:3], S[:3]
    w = 2 * st["4h"]["puntaje"] + 1.5 * st["1h"]["puntaje"] + st["15m"]["puntaje"] + 0.5 * st["5m"]["puntaje"]
    sesgo = "alcista" if w >= 3 else "bajista" if w <= -3 else "neutral"
    b = round(0.6 * a60, nd)

    def esc(nombre, lado, gatillo, ent, sl, tp1, tp2):
        rr = abs(tp1 - ent) / max(abs(ent - sl), 1e-9)
        return {"nombre": nombre, "lado": lado, "gatillo": gatillo, "entrada": round(ent, nd), "sl": round(sl, nd),
                "tp1": round(tp1, nd), "tp2": round(tp2, nd), "rr": round(rr, nd),
                "riesgo_gc": round(abs(ent - sl) * kb), "riesgo_mgc": round(abs(ent - sl) * km)}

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
    return {"fuente": fuente, "precio": round(p, nd), "hora": d5[-1]["time"], "sesgo": sesgo,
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
def analisis(ia: int = 0, sym: str = "gc"):
    if sym not in FUT:
        raise HTTPException(400, "sym debe ser gc (oro) o si (plata)")
    try:
        inf = construir_informe(sym)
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


# =====================================================================
# CALENDARIO ECONÓMICO (Forex Factory, feed público semanal)
# =====================================================================
_tend_cache: dict = {}


def tendencia_diaria(sym: str = "gc"):
    """Media de 200 días del futuro (regla de Paul Tudor Jones): por encima, solo compras; por debajo, solo ventas."""
    hit = _tend_cache.get(sym)
    if hit and time.time() - hit[0] < 3600:
        return hit[1]
    c, _ = from_yahoo("1440", sym)
    cl = [x["close"] for x in c if x.get("close")]
    if len(cl) < 200:
        raise ValueError("pocos días de datos")
    ma = sum(cl[-200:]) / 200
    res = {"sym": FUT[sym], "cierre": round(cl[-1], 4), "ma200": round(ma, 4), "dir": 1 if cl[-1] > ma else -1,
           "dist": round((cl[-1] / ma - 1) * 100, 2)}
    _tend_cache[sym] = (time.time(), res)
    return res


@app.get("/api/tendencia")
def tendencia(sym: str = "gc"):
    if sym not in FUT:
        raise HTTPException(400, "sym debe ser gc (oro) o si (plata)")
    try:
        return tendencia_diaria(sym)
    except Exception as e:
        raise HTTPException(502, f"No pude calcular la media de 200 días: {e}")


_cal_cache: dict = {}


@app.get("/api/calendario")
def calendario():
    """Eventos de esta semana en USD de impacto alto y medio (los que mueven el oro)."""
    hit = _cal_cache.get("c")
    if hit and time.time() - hit[0] < 1800:
        return hit[1]
    try:
        r = httpx.get("https://nfs.faireconomy.media/ff_calendar_thisweek.json", timeout=15,
                      headers={"User-Agent": "Mozilla/5.0 (OroAnalyzer)"})
        r.raise_for_status()
        ev = []
        for e in r.json():
            if e.get("country") != "USD" or e.get("impact") not in ("High", "Medium"):
                continue
            try:
                t = int(datetime.fromisoformat(e["date"]).timestamp())
            except Exception:
                continue
            ev.append({"t": t, "titulo": e.get("title", ""), "impacto": e.get("impact"),
                       "pronostico": e.get("forecast", ""), "anterior": e.get("previous", "")})
        ev.sort(key=lambda x: x["t"])
        payload = {"fuente": "Forex Factory", "eventos": ev}
        _cal_cache["c"] = (time.time(), payload)
        return payload
    except Exception as e:
        if hit:
            return hit[1]
        raise HTTPException(502, f"No pude leer el calendario: {e}")


# =====================================================================
# ACCESO CON CONTRASEÑA (opcional): se activa con la variable APP_PASSWORD
# =====================================================================
import hashlib
import hmac
from urllib.parse import parse_qs
from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

APP_PASSWORD = os.getenv("APP_PASSWORD", "").strip()
_COOKIE = "oro_auth"
_LIBRES = {"/login", "/manifest.json", "/sw.js", "/icon-192.png", "/icon-512.png"}


def _token():
    return hmac.new(APP_PASSWORD.encode(), b"oro-analyzer", hashlib.sha256).hexdigest()


_LOGIN = """<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Oro Analyzer · Acceso</title><link rel="manifest" href="/manifest.json"><meta name="theme-color" content="#0A0E17">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0A0E17;color:#E2E8F0;font:15px system-ui,sans-serif}
form{background:#111827;border:1px solid #1E293B;border-radius:14px;padding:28px;width:min(340px,90vw);display:grid;gap:14px}
h1{margin:0;font-size:18px}.logo{width:40px;height:40px;border-radius:10px;display:grid;place-items:center;font-weight:800;color:#0A0E17;background:linear-gradient(135deg,#F3D27A,#C9962B)}
input{padding:11px 12px;border-radius:8px;border:1px solid #1E293B;background:#0F1623;color:#E2E8F0;font:inherit}
button{padding:11px;border:0;border-radius:8px;background:#3B82F6;color:#fff;font-weight:700;font:inherit;cursor:pointer}
p{margin:0;color:#EF4444;font-size:13px}</style></head><body><form method="post" action="/login">
<div class="logo">Au</div><h1>Oro Analyzer</h1>%ERR%<input type="password" name="password" placeholder="Contraseña" autofocus autocomplete="current-password">
<button>Entrar</button></form></body></html>"""


@app.middleware("http")
async def _proteger(request: Request, call_next):
    if not APP_PASSWORD or request.url.path in _LIBRES:
        return await call_next(request)
    if hmac.compare_digest(request.cookies.get(_COOKIE, ""), _token()):
        return await call_next(request)
    if request.url.path.startswith("/api/"):
        return JSONResponse({"detail": "Falta iniciar sesión"}, status_code=401)
    return RedirectResponse("/login", status_code=303)


@app.get("/login", include_in_schema=False)
def login_form():
    if not APP_PASSWORD:
        return RedirectResponse("/", status_code=303)
    return HTMLResponse(_LOGIN.replace("%ERR%", ""))


@app.post("/login", include_in_schema=False)
async def login(request: Request):
    pw = parse_qs((await request.body()).decode()).get("password", [""])[0]
    if APP_PASSWORD and hmac.compare_digest(pw, APP_PASSWORD):
        r = RedirectResponse("/", status_code=303)
        r.set_cookie(_COOKIE, _token(), max_age=400 * 86400, httponly=True, secure=True, samesite="lax")
        return r
    return HTMLResponse(_LOGIN.replace("%ERR%", "<p>Contraseña incorrecta</p>"), status_code=401)


@app.get("/logout", include_in_schema=False)
def logout():
    r = RedirectResponse("/login", status_code=303)
    r.delete_cookie(_COOKIE)
    return r


# =====================================================================
# BOT DE TELEGRAM (se activa con la variable TELEGRAM_TOKEN) · ver bot.py
# =====================================================================
try:  # si el bot fallara por cualquier motivo, la app sigue funcionando igual
    import bot as _bot

    _bot.setup(app, from_yahoo=from_yahoo, calendario=calendario, informe=construir_informe, tendencia=tendencia_diaria)
except Exception as _e:  # pragma: no cover
    print("Bot de Telegram desactivado:", _e)
