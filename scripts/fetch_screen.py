"""발굴 탭 데이터 (data/screen.json).
미국: Yahoo 섹터별 기본 스크리너 11개(시총 100억달러 이상) + 연간 재무 시계열(7일 캐시).
한국: 네이버 증권 시총 상위(코스피 200 · 코스닥 100) + 종목별 지표(매일) + 연간 재무(7일 캐시).
모의투자·필터용. 매수 규칙과 무관."""
import json, os, sys, time, threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.request import Request, urlopen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "screen.json")
CACHE = os.path.join(ROOT, "data", "screen_cache.json")
UA = {"User-Agent": "Mozilla/5.0"}
FUND_DAYS = 7
US_MIN_CAP = 1e10
KR_TAKE = {"KOSPI": 200, "KOSDAQ": 100}
US_SECTORS = {
    "ms_technology": "기술", "ms_communication_services": "커뮤니케이션", "ms_consumer_cyclical": "경기소비재",
    "ms_consumer_defensive": "필수소비재", "ms_healthcare": "헬스케어", "ms_financial_services": "금융",
    "ms_industrials": "산업재", "ms_energy": "에너지", "ms_basic_materials": "소재",
    "ms_real_estate": "부동산", "ms_utilities": "유틸리티",
}
TS_TYPES = ["annualOperatingRevenue", "annualTotalRevenue", "annualOperatingIncome", "annualNetIncomeCommonStockholders",
            "annualStockholdersEquity", "annualTotalLiabilitiesNetMinorityInterest"]
NOW = datetime.now(timezone.utc)
lock = threading.Lock()


def get(url, tries=3):
    for i in range(tries):
        try:
            with urlopen(Request(url, headers=UA), timeout=20) as r:
                return json.load(r)
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(1.5 * (i + 1))


def num(s):
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return float(s)
    s = str(s).replace(",", "").replace("배", "").replace("%", "").replace("원", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def rnd(x, n=2):
    return None if x is None else round(x, n)


def cagr(first, last, years):
    """연평균 증감률(%). 시작·끝이 모두 양수일 때만 계산. 적자 구간이 끼면 None."""
    if first is None or last is None or years <= 0 or first <= 0 or last <= 0:
        return None
    if last / first > 10:  # 시작값이 끝값의 10분의 1 미만이면 기저효과라 계산하지 않는다
        return None
    return (pow(last / first, 1 / years) - 1) * 100


def fresh(entry):
    try:
        return NOW - datetime.fromisoformat(entry["at"]) < timedelta(days=FUND_DAYS)
    except Exception:
        return False


# ---------------- 미국 ----------------
def us_list():
    rows = {}
    for sid, label in US_SECTORS.items():
        d = get(f"https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds={sid}&count=250&formatted=false")
        for q in d["finance"]["result"][0]["quotes"]:
            cap = q.get("marketCap") or 0
            if cap < US_MIN_CAP or q.get("quoteType") != "EQUITY" or q.get("currency") != "USD":
                continue
            sym = q["symbol"]
            if sym in rows:
                continue
            dy = q.get("dividendYield")
            rows[sym] = {
                "c": sym, "n": (q.get("shortName") or q.get("longName") or sym)[:40], "s": label,
                "p": rnd(q.get("regularMarketPrice")), "cap": round(cap / 1e8),  # 억달러
                "per": rnd(q.get("trailingPE"), 1), "fper": rnd(q.get("forwardPE"), 1),
                "pbr": rnd(q.get("priceToBook"), 2), "dy": rnd(dy, 2),
                "w52": rnd(q.get("fiftyTwoWeekChangePercent"), 1),
                "hi": rnd(((q.get("regularMarketPrice") or 0) / q["fiftyTwoWeekHigh"] - 1) * 100, 1) if q.get("fiftyTwoWeekHigh") else None,
            }
        time.sleep(0.3)
    return rows


def us_fund(sym):
    url = (f"https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{sym}"
           f"?type={','.join(TS_TYPES)}&period1={int((NOW - timedelta(days=365 * 5)).timestamp())}&period2={int(NOW.timestamp())}")
    res = get(url)["timeseries"]["result"]
    ser = {}
    for x in res:
        t = x["meta"]["type"][0]
        v = [(i["asOfDate"], i["reportedValue"]["raw"]) for i in (x.get(t) or []) if i and i.get("reportedValue")]
        ser[t] = sorted(v)
    return ser


def summarize(rev, op, ni, eq, li):
    """연도순 리스트(값 또는 None)를 받아 지표 계산. 마지막이 최근 실적."""
    out = {}
    def last(a):
        return a[-1] if a else None
    n_ = last(ni); e_ = last(eq); r_ = last(rev); o_ = last(op); l_ = last(li)
    out["roe"] = rnd(n_ / e_ * 100, 1) if n_ is not None and e_ and e_ > 0 else None
    out["opm"] = rnd(o_ / r_ * 100, 1) if o_ is not None and r_ and r_ > 0 else None
    out["debt"] = rnd(l_ / e_ * 100, 0) if l_ is not None and e_ and e_ > 0 else None
    out["nig"] = rnd(cagr(ni[0], ni[-1], len(ni) - 1), 1) if len(ni) >= 2 else None
    out["revg"] = rnd(cagr(rev[0], rev[-1], len(rev) - 1), 1) if len(rev) >= 2 else None
    out["yrs"] = max(len(ni), len(rev)) - 1 if (ni or rev) else 0
    return out


def us_metrics(ser):
    def vals(t):
        return [v for _, v in ser.get(t, [])][-4:]
    return summarize(vals("annualOperatingRevenue") or vals("annualTotalRevenue"), vals("annualOperatingIncome"),
                     vals("annualNetIncomeCommonStockholders"), vals("annualStockholdersEquity"),
                     vals("annualTotalLiabilitiesNetMinorityInterest"))


# ---------------- 한국 ----------------
def kr_list():
    rows = []
    for mkt, take in KR_TAKE.items():
        got, page = [], 1
        while len(got) < take and page <= 6:
            d = get(f"https://m.stock.naver.com/api/stocks/marketValue/{mkt}?page={page}&pageSize=100")
            for s in d.get("stocks", []):
                if s.get("stockEndType") != "stock":
                    continue
                got.append({"c": s["itemCode"], "n": s["stockName"], "m": mkt,
                            "p": num(s.get("closePrice")), "cap": num(s.get("marketValue"))})  # 시총 억원
            page += 1
        rows += got[:take]
    return rows


def kr_industries():
    d = get("https://m.stock.naver.com/api/stocks/industry?page=1&pageSize=100")
    return {str(g["no"]): g["name"] for g in d.get("groups", [])}


def kr_integ(code):
    d = get(f"https://m.stock.naver.com/api/stock/{code}/integration")
    info = {i.get("code"): i.get("value") for i in d.get("totalInfos", [])}
    return {"per": num(info.get("per")), "pbr": num(info.get("pbr")), "fper": num(info.get("cnsPer")),
            "dy": num(info.get("dividendYieldRatio")), "ind": str(d.get("industryCode") or ""),
            "hi52": num(info.get("highPriceOf52Weeks"))}


def kr_fund(code):
    d = get(f"https://m.stock.naver.com/api/stock/{code}/finance/annual")
    fi = d.get("financeInfo") or {}
    keys = [t["key"] for t in fi.get("trTitleList", []) if t.get("isConsensus") == "N"]
    rows = {r["title"]: r["columns"] for r in fi.get("rowList", [])}
    def ser(title):
        c = rows.get(title) or {}
        return [num((c.get(k) or {}).get("value")) for k in keys]
    return {"keys": keys, "rev": ser("매출액"), "op": ser("영업이익"), "ni": ser("지배주주순이익") if "지배주주순이익" in rows else ser("당기순이익"),
            "roe": ser("ROE"), "debt": ser("부채비율")}


def kr_metrics(f):
    def clean(a):
        # 앞쪽 빈 값은 버리고 연속 구간만
        while a and a[0] is None:
            a = a[1:]
        return a if None not in a else [x for x in a if x is not None]
    rev, op, ni = clean(f["rev"]), clean(f["op"]), clean(f["ni"])
    out = summarize(rev, op, ni, [], [])
    roe = [x for x in f["roe"] if x is not None]
    debt = [x for x in f["debt"] if x is not None]
    out["roe"] = rnd(roe[-1], 1) if roe else None
    out["debt"] = rnd(debt[-1], 0) if debt else None
    return out


def main():
    try:
        cache = json.load(open(CACHE, encoding="utf-8"))
    except Exception:
        cache = {}
    cache.setdefault("us", {}); cache.setdefault("kr", {})
    t0 = time.time()
    out = {"made": NOW.isoformat(timespec="seconds"), "us": [], "kr": [], "errors": []}

    # 미국
    try:
        us = us_list()
        need = [s for s in us if not fresh(cache["us"].get(s, {}))]
        def job(sym):
            try:
                m = us_metrics(us_fund(sym))
                with lock:
                    cache["us"][sym] = {"at": NOW.isoformat(timespec="seconds"), **m}
            except Exception as e:
                with lock:
                    out["errors"].append(f"us {sym}: {e}"[:120])
        with ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(job, need))
        for sym, r in us.items():
            f = cache["us"].get(sym, {})
            r.update({k: f.get(k) for k in ("roe", "opm", "debt", "nig", "revg", "yrs")})
            out["us"].append(r)
        print(f"screen us: {len(us)}종목, 재무 새로 {len(need)}건", file=sys.stderr)
    except Exception as e:
        out["errors"].append(f"us list: {e}"[:200])

    # 한국
    try:
        kr = kr_list()
        try:
            inds = kr_industries()
        except Exception:
            inds = {}
        need = [r["c"] for r in kr if not fresh(cache["kr"].get(r["c"], {}))]
        integ = {}
        def ijob(code):
            try:
                v = kr_integ(code)
                with lock:
                    integ[code] = v
            except Exception as e:
                with lock:
                    out["errors"].append(f"kr {code} 지표: {e}"[:120])
        def fjob(code):
            try:
                m = kr_metrics(kr_fund(code))
                with lock:
                    cache["kr"][code] = {"at": NOW.isoformat(timespec="seconds"), **m}
            except Exception as e:
                with lock:
                    out["errors"].append(f"kr {code} 재무: {e}"[:120])
        with ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(ijob, [r["c"] for r in kr]))
            list(ex.map(fjob, need))
        for r in kr:
            i = integ.get(r["c"], {})
            f = cache["kr"].get(r["c"], {})
            hi = i.get("hi52")
            r.update({"s": inds.get(i.get("ind"), "기타"), "per": i.get("per"), "fper": i.get("fper"),
                      "pbr": i.get("pbr"), "dy": i.get("dy"),
                      "hi": rnd((r["p"] / hi - 1) * 100, 1) if hi and r.get("p") else None})
            r.update({k: f.get(k) for k in ("roe", "opm", "debt", "nig", "revg", "yrs")})
            out["kr"].append(r)
        print(f"screen kr: {len(kr)}종목, 재무 새로 {len(need)}건", file=sys.stderr)
    except Exception as e:
        out["errors"].append(f"kr list: {e}"[:200])

    out["src"] = {"us": "Yahoo Finance 섹터 스크리너 · 연간 재무 시계열", "kr": "네이버 증권 (시총 순위 · 종목 지표 · 연간 재무)"}
    if not out["us"] and not out["kr"]:
        print("screen: 수집 실패, 기존 파일 유지", file=sys.stderr)
        sys.exit(1)
    # 한쪽만 실패하면 직전 값을 이어 쓴다
    try:
        old = json.load(open(OUT, encoding="utf-8"))
        for side in ("us", "kr"):
            if not out[side] and old.get(side):
                out[side] = old[side]; out["errors"].append(f"{side}: 직전 값 유지")
    except Exception:
        pass
    out["errors"] = out["errors"][:30]
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"screen: {time.time() - t0:.0f}s, 오류 {len(out['errors'])}", file=sys.stderr)


if __name__ == "__main__":
    main()
