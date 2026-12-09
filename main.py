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
CACHE_SECONDS = 4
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
