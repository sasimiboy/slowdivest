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
TS_TYPES = ["annualOperatingRevenue", "annualTotalRevenue", "annualNetIncomeCommonStockholders", "annualStockholdersEquity",
            "trailingOperatingRevenue", "trailingTotalRevenue", "trailingOperatingIncome", "trailingNetIncomeCommonStockholders",
            "quarterlyStockholdersEquity", "quarterlyTotalLiabilitiesNetMinorityInterest", "annualTotalLiabilitiesNetMinorityInterest"]
PRESETS = os.path.join(ROOT, "screen_presets.json")
AUTO = os.path.join(ROOT, "data", "paper_auto.json")
MARKET = os.path.join(ROOT, "data", "market.json")
KST = timezone(timedelta(hours=9))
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


def months(d1, d2):
    return (int(d2[:4]) - int(d1[:4])) * 12 + int(d2[5:7]) - int(d1[5:7])


def growth(series):
    """series: [(YYYY-MM, 값)] 오래된 순, 마지막은 최근 12개월(TTM) 또는 최근 결산.
    반환 (연평균 증가율 %, 기간 년수, 메모). 메모: loss=최근 적자, turn=흑자 전환, base=기저효과."""
    s = [(d, v) for d, v in series if v is not None]
    if len(s) < 2:
        return None, None, None
    (d0, v0), (d1, v1) = s[0], s[-1]
    yrs = months(d0, d1) / 12
    if yrs < 1.5:
        return None, None, None
    if v1 <= 0:
        return None, round(yrs, 1), "loss"
    if v0 <= 0:
        return None, round(yrs, 1), "turn"
    if v1 / v0 > 10:
        return None, round(yrs, 1), "base"
    return round((pow(v1 / v0, 1 / yrs) - 1) * 100, 1), round(yrs, 1), None


def metrics(ni, rev, op_ttm, rev_ttm, roes, roe_now, debt):
    """ni·rev: [(YYYY-MM, 값)] 결산연도들 + 마지막 TTM. roes: 결산연도별 ROE(%)."""
    out = {}
    out["nig"], out["yrs"], out["ngn"] = growth(ni)
    out["revg"], _, _ = growth(rev)
    vals = [v for _, v in ni if v is not None]
    out["prof"] = 1 if len(vals) >= 3 and all(v > 0 for v in vals) else 0
    out["opm"] = rnd(op_ttm / rev_ttm * 100, 1) if op_ttm is not None and rev_ttm and rev_ttm > 0 else None
    out["roe"] = rnd(roe_now, 1)
    allr = [x for x in roes + [roe_now] if x is not None]
    out["roemin"] = rnd(min(allr), 1) if len(allr) >= 3 else None
    out["debt"] = rnd(debt, 0)
    return out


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
                "fx": 1 if q.get("financialCurrency") and q.get("financialCurrency") != "USD" else 0,  # 해외 기업(ADR 등)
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
        v = [(i["asOfDate"][:7], i["reportedValue"]["raw"]) for i in (x.get(t) or []) if i and i.get("reportedValue")]
        ser[t] = sorted(v)
    return ser


def us_metrics(ser):
    g = lambda t: ser.get(t) or []
    ni_a = g("annualNetIncomeCommonStockholders")[-4:]
    rev_a = (g("annualOperatingRevenue") or g("annualTotalRevenue"))[-4:]
    ni_t = g("trailingNetIncomeCommonStockholders")[-1:]
    rev_t = (g("trailingOperatingRevenue") or g("trailingTotalRevenue"))[-1:]
    op_t = g("trailingOperatingIncome")[-1:]
    def join(a, t):
        return a + t if t and (not a or t[0][0] > a[-1][0]) else a
    ni = join(ni_a, ni_t); rev = join(rev_a, rev_t)
    eq_a = dict(g("annualStockholdersEquity"))
    roes = [v / eq_a[d] * 100 for d, v in ni_a if eq_a.get(d) and eq_a[d] > 0]
    eq_q = g("quarterlyStockholdersEquity"); li_q = g("quarterlyTotalLiabilitiesNetMinorityInterest")
    eq_now = eq_q[-1][1] if eq_q else (ni_a and eq_a.get(ni_a[-1][0]))
    ni_now = ni[-1][1] if ni else None
    roe_now = ni_now / eq_now * 100 if ni_now is not None and eq_now and eq_now > 0 else None
    li_now = li_q[-1][1] if li_q else ((g("annualTotalLiabilitiesNetMinorityInterest") or [[None, None]])[-1][1])
    debt = li_now / eq_now * 100 if li_now is not None and eq_now and eq_now > 0 else None
    return metrics(ni, rev, op_t[0][1] if op_t else None, rev[-1][1] if rev_t and rev else None, roes, roe_now, debt)


# ---------------- 한국 ----------------
def kr_list():
    rows = []
    for mkt, take in KR_TAKE.items():
        got, page = [], 1
        while len(got) < take and page <= 6:
            d = get(f"https://m.stock.naver.com/api/stocks/marketValue/{mkt}?page={page}&pageSize=100")
            for s in d.get("stocks", []):
                if s.get("stockEndType") != "stock" or not s["itemCode"].endswith("0"):
                    continue  # 우선주(코드 끝자리 0 아님)는 보통주와 같은 회사라 뺀다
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


def naver_fin(code, kind):
    d = get(f"https://m.stock.naver.com/api/stock/{code}/finance/{kind}")
    fi = d.get("financeInfo") or {}
    keys = [t["key"] for t in fi.get("trTitleList", []) if t.get("isConsensus") == "N"]
    rows = {r["title"]: r["columns"] for r in fi.get("rowList", [])}
    def ser(*titles):
        for t in titles:
            c = rows.get(t)
            if c and any(num((c.get(k) or {}).get("value")) is not None for k in keys):
                return [(k[:4] + "-" + k[4:6], num((c.get(k) or {}).get("value"))) for k in keys]
        return [(k[:4] + "-" + k[4:6], None) for k in keys]
    return ser


def kr_fund(code):
    a = naver_fin(code, "annual"); q = naver_fin(code, "quarter")
    return {"a": {k: a(*t) for k, t in {"rev": ("매출액",), "ni": ("지배주주순이익", "당기순이익"), "roe": ("ROE",)}.items()},
            "q": {k: q(*t) for k, t in {"rev": ("매출액",), "op": ("영업이익",), "ni": ("지배주주순이익", "당기순이익"), "roe": ("ROE",), "debt": ("부채비율",)}.items()}}


def kr_metrics(f):
    def ttm(s):
        v = [x for x in s if x[1] is not None][-4:]
        if len(v) < 4 or months(v[0][0], v[-1][0]) != 9:
            return None
        return (v[-1][0], sum(x[1] for x in v))
    ni_t, rev_t, op_t = ttm(f["q"]["ni"]), ttm(f["q"]["rev"]), ttm(f["q"]["op"])
    def join(a, t):
        a = [x for x in a if x[1] is not None]
        return a + [t] if t and (not a or t[0] > a[-1][0]) else a
    ni = join(f["a"]["ni"], ni_t); rev = join(f["a"]["rev"], rev_t)
    roes = [v for _, v in f["a"]["roe"] if v is not None]
    last = lambda s: next((v for _, v in reversed(s) if v is not None), None)
    return metrics(ni, rev, op_t[1] if op_t else None, rev_t[1] if rev_t else None, roes, last(f["q"]["roe"]), last(f["q"]["debt"]))


def derive(r):
    per, pbr, dy, fper, nig = r.get("per"), r.get("pbr"), r.get("dy"), r.get("fper"), r.get("nig")
    r["peg"] = rnd(per / nig, 2) if per and per > 0 and nig and nig > 0 else None
    r["gp"] = rnd(per * pbr, 1) if per and per > 0 and pbr and pbr > 0 else None
    r["pay"] = rnd(dy * per, 0) if dy and dy > 0 and per and per > 0 else None  # 배당성향(%) = 배당수익률 × PER
    r["fwd"] = 1 if per and per > 0 and fper and 0 < fper < per else 0


FIN_WORDS = ("금융", "은행", "보험", "증권", "카드", "창업투자")


def is_fin(r):
    return any(w in (r.get("s") or "") for w in FIN_WORDS)


def passes(r, f, fields):
    for d in fields:
        lim = f.get(d["id"])
        if lim is None:
            continue
        v = r.get(d["k"])
        if d["op"] == "flag":
            if v != 1:
                return False
            continue
        if d.get("nofin") and is_fin(r):
            continue
        if v is None:
            # 기저효과(10배 넘게 급증)는 크기를 믿을 수 없어 성장률 조건에선 빼지만, '줄지 않음(0% 이상)'은 통과
            if d["k"] == "nig" and r.get("ngn") == "base" and d["op"] == "min" and lim <= 0:
                continue
            return False
        if (d["op"] == "min" and v < lim) or (d["op"] == "max" and v > lim):
            return False
    return True


SORT_KEY = {
    "cap": lambda r: -(r.get("cap") or 0), "per": lambda r: r["per"] if r.get("per") and r["per"] > 0 else 1e9,
    "roe": lambda r: -(r["roe"] if r.get("roe") is not None else -1e9), "nig": lambda r: -(r["nig"] if r.get("nig") is not None else -1e9),
    "revg": lambda r: -(r["revg"] if r.get("revg") is not None else -1e9), "dy": lambda r: -(r.get("dy") or -1),
    "peg": lambda r: r["peg"] if r.get("peg") is not None else 1e9,
}


def screen(rows, preset, fields):
    hit = [r for r in rows if passes(r, preset["f"], fields)]
    return sorted(hit, key=SORT_KEY.get(preset.get("sort"), SORT_KEY["cap"]))


def yahoo_last(sym):
    try:
        d = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=5d&interval=1d", tries=2)
        return d["chart"]["result"][0]["meta"]["regularMarketPrice"]
    except Exception:
        return None


def auto_baskets(out):
    """프리셋별 자동 모의 바스켓: 매달 첫 수집 때 상위 N종목을 같은 금액으로 담고, 직전 달 바스켓은 그 시점 가격으로 닫는다.
    전진 검증(앞으로의 성과 기록)용. 금액 없음."""
    cfg = json.load(open(PRESETS, encoding="utf-8"))
    fields, presets = cfg["fields"], {p["id"]: p for p in cfg["presets"]}
    top, ids = cfg["auto"]["top"], cfg["auto"]["presets"]
    try:
        A = json.load(open(AUTO, encoding="utf-8"))
    except Exception:
        A = {"baskets": []}
    try:
        msym = json.load(open(MARKET, encoding="utf-8"))["symbols"]
    except Exception:
        msym = {}
    bm = {"US": (msym.get("^GSPC") or {}).get("last"), "KR": (msym.get("^KS11") or {}).get("last")}
    today = datetime.now(KST).strftime("%Y-%m-%d"); month = today[:7]
    rows = {"US": out["us"], "KR": out["kr"]}
    price = {m: {r["c"]: r.get("p") for r in rows[m]} for m in rows}
    def px(m, c):
        v = price[m].get(c)
        if v is None and m == "KR":
            try:  # 한국은 네이버(지연 없음)가 우선
                v = num(get(f"https://m.stock.naver.com/api/stock/{c}/basic", tries=2).get("closePrice"))
            except Exception:
                v = None
        if v is None:
            for sym in ([c] if m == "US" else [c + ".KS", c + ".KQ"]):
                v = yahoo_last(sym)
                if v:
                    break
            price[m][c] = v
        return v
    for mkt in ("US", "KR"):
        if not rows[mkt] or not bm[mkt]:
            continue
        for pid in ids:
            mine = [b for b in A["baskets"] if b["mkt"] == mkt and b["pre"] == pid]
            if any(b["m"] == month for b in mine):
                continue
            for b in mine:
                if not b.get("x"):
                    b["x"] = {"d": today, "bm": bm[mkt], "px": {p["c"]: px(mkt, p["c"]) for p in b["picks"]}}
            picks = [{"c": r["c"], "n": r["n"], "p": r["p"]} for r in screen(rows[mkt], presets[pid], fields) if r.get("p")][:top]
            A["baskets"].append({"m": month, "d": today, "mkt": mkt, "pre": pid, "bm": bm[mkt], "picks": picks})
    A["now"] = {"d": today, "bm": bm,
                "px": {f"{b['mkt']}:{p['c']}": px(b["mkt"], p["c"]) for b in A["baskets"] if not b.get("x") for p in b["picks"]}}
    # 사이트에서 직접 검색해 모의 매수한 종목(paper_watch.json): 현재가를 받고, 요청일 이후 첫 가격을 기록해 둔다
    try:
        watch = json.load(open(os.path.join(ROOT, "paper_watch.json"), encoding="utf-8")).get("items", [])
    except Exception:
        watch = []
    fills = A.setdefault("watch", {})
    for it in watch:
        m, c = it.get("mkt"), str(it.get("c", ""))
        if m not in ("US", "KR") or not c:
            continue
        v = px(m, c)
        if v is None:
            continue
        key = f"{m}:{c}"
        A["now"]["px"][key] = v
        if key not in fills or fills[key]["d"] < it.get("since", ""):
            fills[key] = {"d": today, "p": v, "bm": bm}
    A["note"] = "프리셋별 자동 모의 바스켓(같은 금액, 매달 교체). 규칙 밖 전진 검증용."
    json.dump(A, open(AUTO, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))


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
            r.update({k: f.get(k) for k in ("roe", "roemin", "opm", "debt", "nig", "ngn", "revg", "yrs", "prof")})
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
            r.update({k: f.get(k) for k in ("roe", "roemin", "opm", "debt", "nig", "ngn", "revg", "yrs", "prof")})
            out["kr"].append(r)
        print(f"screen kr: {len(kr)}종목, 재무 새로 {len(need)}건", file=sys.stderr)
    except Exception as e:
        out["errors"].append(f"kr list: {e}"[:200])

    for side in ("us", "kr"):
        for r in out[side]:
            derive(r)
    out["src"] = {"us": "Yahoo Finance 섹터 스크리너(가격·PER·PBR·배당) · Yahoo Finance 재무 시계열(연간·최근 12개월)",
                  "kr": "네이버 증권 (시총 순위 · 종목 지표 · 연간·분기 재무)"}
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
    try:
        auto_baskets(out)
    except Exception as e:
        print(f"auto baskets 실패: {e}", file=sys.stderr)
    print(f"screen: {time.time() - t0:.0f}s, 오류 {len(out['errors'])}", file=sys.stderr)


if __name__ == "__main__":
    main()
