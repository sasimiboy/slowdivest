"""장중 시세만 가볍게 받아 data/live.json에 저장 (보유 평가·오늘 손익용).
국내(.KS/.KQ, 코스피·코스닥 지수)는 네이버 모바일 증권, 그 밖은 Yahoo. 업비트 코인은 사이트가 브라우저에서 직접 받는다.
일봉·지표는 하루 두 번 도는 fetch_market.py가 맡고, 이 파일은 현재가와 전일 종가만 둔다."""
import json
import os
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


def main():
    with open(os.path.join(ROOT, "data", "market.json"), encoding="utf-8") as f:
        syms = [s for s, a in json.load(f)["symbols"].items() if a.get("source") != "Upbit"]
    out = {"at": datetime.now(KST).strftime("%Y-%m-%d %H:%M"), "q": {}, "errors": []}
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
    print(f"{len(out['q'])}/{len(syms)} 종목, 오류 {len(out['errors'])}", file=sys.stderr)
    if not out["q"]:
        sys.exit(1)
    with open(os.path.join(ROOT, "data", "live.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
