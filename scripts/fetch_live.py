"""장중 시세만 가볍게 받아 data/live.json에 저장 (보유 평가·오늘 손익용).
국내(.KS/.KQ, 코스피·코스닥 지수)는 네이버 모바일 증권, 그 밖은 Yahoo. 업비트 코인은 사이트가 브라우저에서 직접 받는다.
일봉·지표는 하루 두 번 도는 fetch_market.py가 맡고, 이 파일은 현재가와 전일 종가만 둔다."""
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KST = timezone(timedelta(hours=9))
UA = {"User-Agent": "Mozilla/5.0"}
NAVER_IDX = {"^KS11": "KOSPI", "^KQ11": "KOSDAQ"}


def get_json(url):
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=15) as r:
                return json.load(r)
        except Exception:
            if i == 2:
                raise
            time.sleep(1 + i)


def fnum(s):
    return float(str(s).replace(",", ""))


def naver(sym):
    if sym in NAVER_IDX:
        d = get_json(f"https://m.stock.naver.com/api/index/{NAVER_IDX[sym]}/basic")
    else:
        d = get_json(f"https://m.stock.naver.com/api/stock/{sym.split('.')[0]}/basic")
    p = fnum(d["closePrice"])
    prev = p - fnum(d["compareToPreviousClosePrice"]) if d.get("compareToPreviousClosePrice") not in (None, "") else None
    t = d.get("localTradedAt") or ""
    return {"p": p, "prev": round(prev, 4) if prev else None, "chg": fnum(d.get("fluctuationsRatio") or 0),
            "t": t[:16].replace("T", " "), "st": d.get("marketStatus") or "", "src": "naver"}


def yahoo(sym):
    m = get_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(sym)}?range=1d&interval=5m")["chart"]["result"][0]["meta"]
    p, prev = m.get("regularMarketPrice"), m.get("chartPreviousClose") or m.get("previousClose")
    ts = m.get("regularMarketTime")
    tz = timezone(timedelta(seconds=m.get("gmtoffset") or 0))
    t = datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d %H:%M") if ts else ""
    tp = m.get("currentTradingPeriod", {}).get("regular", {})
    now = time.time()
    st = "OPEN" if tp and tp.get("start", 0) <= now <= tp.get("end", 0) else "CLOSE"
    return {"p": p, "prev": prev, "chg": round((p / prev - 1) * 100, 2) if p and prev else None, "t": t,
            "st": st, "tz": m.get("exchangeTimezoneName") or "", "src": "yahoo"}


# 모의투자 종목: 사이트가 요청할 때 넘긴 목록(EXTRA_SYMS="KR:005930,US:AAPL") + 직전 파일의 목록(7일 유지)
RX = {"KR": re.compile(r"^[0-9A-Z]{6}$"), "US": re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")}
X_DAYS, X_MAX = 7, 80


def extras(prev):
    today = datetime.now(KST).date()
    keep = {}
    for k, d in (prev.get("x") or {}).items():
        try:
            if (today - datetime.strptime(d, "%Y-%m-%d").date()).days <= X_DAYS:
                keep[k] = d
        except Exception:
            pass
    for k in (os.environ.get("EXTRA_SYMS") or "").split(","):
        k = k.strip().upper()
        m, _, c = k.partition(":")
        if m in RX and RX[m].match(c):
            keep[f"{m}:{c}"] = today.isoformat()
    return dict(sorted(keep.items(), key=lambda kv: kv[1], reverse=True)[:X_MAX])


def main():
    with open(os.path.join(ROOT, "data", "market.json"), encoding="utf-8") as f:
        syms = [s for s, a in json.load(f)["symbols"].items() if a.get("source") != "Upbit"]
    try:
        with open(os.path.join(ROOT, "data", "live.json"), encoding="utf-8") as f:
            prev = json.load(f)
    except Exception:
        prev = {}
    x = extras(prev)
    out = {"at": datetime.now(KST).strftime("%Y-%m-%d %H:%M"), "q": {}, "x": x, "pq": {}, "errors": []}
    for s in syms:
        try:
            kr = s.endswith((".KS", ".KQ")) or s in NAVER_IDX
            q = None
            if kr:
                try:
                    q = naver(s)
                except Exception as e:
                    out["errors"].append({"symbol": s, "error": "naver: " + str(e)[:120]})
            if q is None:
                q = yahoo(s)
            if q.get("p"):
                out["q"][s] = q
        except Exception as e:
            out["errors"].append({"symbol": s, "error": str(e)[:160]})
        time.sleep(0.15)
    for k in x:
        m, _, c = k.partition(":")
        try:
            q = naver(c) if m == "KR" else yahoo(c)
            if q.get("p"):
                out["pq"][k] = q
        except Exception as e:
            out["errors"].append({"symbol": k, "error": str(e)[:160]})
        time.sleep(0.15)
    print(f"{len(out['q'])}/{len(syms)} 종목, 모의투자 {len(out['pq'])}/{len(x)}, 오류 {len(out['errors'])}", file=sys.stderr)
    if not out["q"]:
        sys.exit(1)
    with open(os.path.join(ROOT, "data", "live.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
