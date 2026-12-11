"""재무 데이터 수집과 계산 (GPT 방식 탭 전용).

출처
- 미국: SEC EDGAR XBRL companyfacts / submissions (공시 원본). User-Agent는 저장소 Secret SEC_USER_AGENT.
- 한국: DART Open API 단일회사 전체 재무제표 (공시 원본). 키는 저장소 Secret DART_API_KEY.
- 예상 EPS: Yahoo Finance 애널리스트 평균 (추정치, 공시 아님).

원칙
- 남이 계산한 PER을 가져오지 않는다. 분기 EPS 원자료와 종가로 직접 계산한다.
- 모든 값에 기간(분기·누적·최근 4개 분기)과 기준일, 공시일을 붙인다.
- 분기 값이 없으면 누적값의 차이로 만들고 derived=True로 표시한다.
- 주식분할은 Yahoo 분할 기록으로 보정한다(분할 이전에 공시된 EPS만 나눈다).
"""
import io
import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
import os
import time
import urllib.parse
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta
from http.cookiejar import CookieJar

MOZ = "Mozilla/5.0"


def _get(url, headers=None, tries=3, raw=False, opener=None):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=headers or {"User-Agent": MOZ})
            op = opener.open if opener else urllib.request.urlopen
            with op(req, timeout=60) as r:
                b = r.read()
                return b if raw else json.loads(b)
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (400, 401, 403, 404):
                break
            time.sleep(2 ** i)
        except Exception as e:
            last = e
            time.sleep(2 ** i)
    raise RuntimeError(f"{url.split('?')[0]}: {last}")


def d_(s):
    return date.fromisoformat(s[:10])


# ---------------------------------------------------------------- 공통 계산
def build_quarters(facts):
    """기간 값 목록 → 분기 값 {end: {val, filed, derived}}.
    facts: [{start, end, val, filed}] (같은 기간은 가장 늦게 공시된 값만 남긴 상태)
    3개월짜리는 그대로, 없으면 같은 시작일의 누적값 차이로 만든다."""
    q = {}
    for f in facts:
        n = (d_(f["end"]) - d_(f["start"])).days
        if 80 <= n <= 100:
            q[f["end"]] = {"val": f["val"], "filed": f["filed"], "first": f.get("first", f["filed"]), "derived": False, "start": f["start"]}
    by_start = {}
    for f in facts:
        by_start.setdefault(f["start"], []).append(f)
    for s, lst in by_start.items():
        lst = sorted(lst, key=lambda x: x["end"])
        prev = None
        for f in lst:
            n = (d_(f["end"]) - d_(s)).days
            if n < 80 or n > 380:
                continue
            if prev is None:
                if 80 <= n <= 100 and f["end"] not in q:
                    q[f["end"]] = {"val": f["val"], "filed": f["filed"], "first": f.get("first", f["filed"]), "derived": False, "start": s}
                prev = f
                continue
            gap = (d_(f["end"]) - d_(prev["end"])).days
            if 80 <= gap <= 100 and f["end"] not in q:
                q[f["end"]] = {"val": f["val"] - prev["val"], "filed": f["filed"], "first": f.get("first", f["filed"]), "derived": True, "start": prev["end"]}
            prev = f
    return dict(sorted(q.items()))


def ttm_series(q):
    """분기 dict → [(end, ttm, known_date, derived_any)] 연속된 4개 분기만."""
    ends = sorted(q)
    out = []
    for i in range(3, len(ends)):
        w = ends[i - 3:i + 1]
        ok = all(80 <= (d_(w[k + 1]) - d_(w[k])).days <= 100 for k in range(3))
        if not ok:
            continue
        out.append({"end": w[-1], "val": sum(q[e]["val"] for e in w),
                    "filed": max(q[e]["filed"] for e in w),
                    "first": max(q[e].get("first", q[e]["filed"]) for e in w),
                    "derived": any(q[e]["derived"] for e in w)})
    return out


def split_factor_after(splits, filed):
    """filed 이후에 일어난 분할 배수의 곱 (그 전에 공시된 주당 값은 이만큼 나눠야 함)."""
    f = 1.0
    for sd, ratio in splits:
        if sd > filed:
            f *= ratio
    return f


def pctile(sorted_vals, p):
    if not sorted_vals:
        return None
    k = (len(sorted_vals) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (k - lo)


def per_history(rows, eps_ttm, years=5):
    """일별 PER = 종가 / 그날까지 공시된 최근 4개 분기 EPS. EPS ≤ 0인 날은 제외."""
    if not eps_ttm or not rows:
        return None
    last = d_(rows[-1]["d"])
    start = last - timedelta(days=int(365.25 * years))
    kd = lambda x: x.get("first", x["filed"])  # 시장이 처음 알게 된 날(최초 공시일)
    known = sorted(eps_ttm, key=kd)
    vals, j, cur, first = [], 0, None, None
    for r in rows:
        dd = r["d"]
        while j < len(known) and kd(known[j]) <= dd:
            cur = known[j]
            j += 1
        if d_(dd) < start or cur is None or cur["val"] <= 0:
            continue
        vals.append(r["c"] / cur["val"])
        first = first or dd
    if len(vals) < 120:
        return {"years": years, "n_days": len(vals), "note": "표본 부족(120거래일 미만)"}
    s = sorted(vals)
    return {"years": years, "n_days": len(vals), "from": first,
            "p10": pctile(s, .1), "p25": pctile(s, .25), "p50": pctile(s, .5), "p75": pctile(s, .75), "p90": pctile(s, .9),
            "min": s[0], "max": s[-1], "_sorted": s}


def derive_gross(series):
    """매출총이익 태그가 없거나 오래됐으면 매출 − 매출원가로 분기별 계산. 같은 종료일만 짝지음."""
    rv, co, gr = series.get("revenue") or {}, series.get("cost") or {}, series.get("gross") or {}
    if not rv or not co or (gr and max(gr) >= max(rv)):
        return None
    out = {}
    for e, r in rv.items():
        c = co.get(e)
        if not c:
            continue
        out[e] = {"val": r["val"] - c["val"], "filed": max(r["filed"], c["filed"]),
                  "first": max(r.get("first", r["filed"]), c.get("first", c["filed"])),
                  "derived": r["derived"] or c["derived"], "start": r.get("start")}
    if not out:
        return None
    series["gross"] = out
    return "매출 − 매출원가(" + "CostOfRevenue 계열" + ")로 계산"


def summarize(series, inst, rows, splits, extra):
    """원천별로 모은 값 → 화면용 요약. series: {metric: quarters dict}, inst: {metric: [(end, val, filed)]}"""
    out = {"quarters": {}, "ttm": {}, "ttm_prev": {}, "bs": {}, "notes": []}
    # 분기 표 (최근 8개)
    for m in ("revenue", "gross", "op", "net", "eps", "ocf", "capex"):
        qd = series.get(m) or {}
        out["quarters"][m] = [[e, v["val"], v.get("first", v["filed"]), v["derived"]] for e, v in list(qd.items())[-8:]]
    # 최근 4개 분기 합 (TTM)과 1년 전 TTM
    for m in ("revenue", "gross", "op", "net", "eps", "ocf", "capex"):
        ts = ttm_series(series.get(m) or {})
        if ts:
            t = ts[-1]
            out["ttm"][m] = {"end": t["end"], "val": t["val"], "filed": t["filed"], "first": t.get("first", t["filed"]), "derived": t["derived"]}
            prev = [x for x in ts if abs((d_(t["end"]) - d_(x["end"])).days - 365) <= 15]
            if prev:
                out["ttm_prev"][m] = {"end": prev[-1]["end"], "val": prev[-1]["val"]}
        if m == "eps":
            out["_eps_ttm_series"] = ts
    for m, lst in inst.items():
        if lst:
            e, v, f = lst[-1]
            out["bs"][m] = {"end": e, "val": v, "filed": f}
    if "liab" not in out["bs"] and "assets" in out["bs"] and "equity" in out["bs"] and out["bs"]["assets"]["end"] == out["bs"]["equity"]["end"]:
        b = out["bs"]
        b["liab"] = {"end": b["assets"]["end"], "val": b["assets"]["val"] - b["equity"]["val"], "filed": b["assets"]["filed"], "derived": True}
        out["notes"].append("총부채 = 총자산 − 자본으로 계산 (부채 합계 항목이 공시에 없음)")
    t, b = out["ttm"], out["bs"]
    if "ocf" in t and "capex" in t and t["ocf"]["end"] == t["capex"]["end"]:
        t["fcf"] = {"end": t["ocf"]["end"], "val": t["ocf"]["val"] - abs(t["capex"]["val"]), "filed": max(t["ocf"]["filed"], t["capex"]["filed"]), "derived": True}
    # 비율
    r = {}
    def ratio(a, b_):
        return a / b_ if b_ not in (0, None) else None
    if "revenue" in t:
        if "op" in t and t["op"]["end"] == t["revenue"]["end"]:
            r["op_margin"] = ratio(t["op"]["val"], t["revenue"]["val"])
        if "gross" in t and t["gross"]["end"] == t["revenue"]["end"]:
            r["gross_margin"] = ratio(t["gross"]["val"], t["revenue"]["val"])
        if "net" in t and t["net"]["end"] == t["revenue"]["end"]:
            r["net_margin"] = ratio(t["net"]["val"], t["revenue"]["val"])
        if "revenue" in out["ttm_prev"]:
            r["rev_yoy"] = ratio(t["revenue"]["val"], out["ttm_prev"]["revenue"]["val"]) - 1
    if "eps" in t and "eps" in out["ttm_prev"] and out["ttm_prev"]["eps"]["val"] > 0:
        r["eps_yoy"] = t["eps"]["val"] / out["ttm_prev"]["eps"]["val"] - 1
    if "net" in t and "equity" in b and b["equity"]["val"] > 0:
        r["roe"] = t["net"]["val"] / b["equity"]["val"]
    if "liab" in b and "equity" in b and b["equity"]["val"] > 0:
        r["debt_to_equity"] = b["liab"]["val"] / b["equity"]["val"]
    if "cur_assets" in b and "cur_liab" in b and b["cur_liab"]["val"] > 0:
        r["current_ratio"] = b["cur_assets"]["val"] / b["cur_liab"]["val"]
    if "fcf" in t and "net" in t and t["net"]["val"] > 0 and t["fcf"]["end"] == t["net"]["end"]:
        r["fcf_to_net"] = t["fcf"]["val"] / t["net"]["val"]
    out["ratios"] = r
    # PER (직접 계산)
    ts = out.pop("_eps_ttm_series", [])
    last = rows[-1] if rows else None
    if last and "eps" in t:
        e = t["eps"]["val"]
        out["per_now"] = {"price": last["c"], "price_date": last["d"], "eps": e, "eps_end": t["eps"]["end"],
                          "per": last["c"] / e if e > 0 else None}
        for yrs in (5, 10):
            h = per_history(rows, ts, yrs)
            h5 = out.get("per_hist_5y")
            if yrs == 10 and h and h5 and h.get("from") == h5.get("from"):
                continue  # 10년치 EPS가 없으면 5년과 같은 표본이라 생략
            if h:
                s = h.pop("_sorted", None)
                if s and out["per_now"]["per"]:
                    import bisect
                    h["now_pctile"] = bisect.bisect_left(s, out["per_now"]["per"]) / len(s)
                out[f"per_hist_{yrs}y"] = h
    out.update(extra)
    return out


# ---------------------------------------------------------------- 미국 (SEC)
SEC_CONCEPTS = {
    "revenue": ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"],
    "gross": ["GrossProfit"],
    "cost": ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"],
    "op": ["OperatingIncomeLoss"],
    "net": ["NetIncomeLoss", "ProfitLoss"],
    "eps": ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted", "EarningsPerShareBasic"],
    "ocf": ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets",
              "PaymentsToAcquirePropertyPlantAndEquipmentAndIntangibleAssets", "PaymentsForCapitalImprovements"],
}
SEC_INSTANT = {
    "assets": ["Assets"], "liab": ["Liabilities"],
    "equity": ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    "cur_assets": ["AssetsCurrent"], "cur_liab": ["LiabilitiesCurrent"],
}
_sec_map = None


def sec_headers():
    ua = os.environ.get("SEC_USER_AGENT", "").strip()
    if not ua:
        raise RuntimeError("SEC_USER_AGENT Secret이 없어 미국 재무를 받지 않음")
    return {"User-Agent": ua, "Accept-Encoding": "identity"}


def sec_cik(ticker):
    global _sec_map
    if _sec_map is None:
        d = _get("https://www.sec.gov/files/company_tickers.json", sec_headers())
        _sec_map = {v["ticker"].upper(): int(v["cik_str"]) for v in d.values()}
        time.sleep(0.2)
    cik = _sec_map.get(ticker.upper().replace(".", "-"))
    if not cik:
        raise RuntimeError(f"SEC 티커 목록에 {ticker} 없음")
    return cik


def _sec_units(fact, per_share):
    u = fact.get("units", {})
    if per_share:
        return u.get("USD/shares") or []
    return u.get("USD") or []


def _dedupe_duration(lst):
    best, first = {}, {}
    for f in lst:
        if "start" not in f or f.get("form") not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F", "40-F", "6-K"):
            continue
        k = (f["start"], f["end"])
        if k not in best or f["filed"] > best[k]["filed"]:
            best[k] = f
        if k not in first or f["filed"] < first[k]:
            first[k] = f["filed"]
    return [{"start": f["start"], "end": f["end"], "val": float(f["val"]), "filed": f["filed"], "first": first[k]} for k, f in best.items()]


def fetch_sec(ticker, rows, splits):
    h = sec_headers()
    cik = sec_cik(ticker)
    cf = _get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json", h)
    time.sleep(0.2)
    sub = _get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json", h)
    gaap = cf.get("facts", {}).get("us-gaap", {})
    series, used = {}, {}
    for m, names in SEC_CONCEPTS.items():
        best = None
        for nm in names:
            if nm not in gaap:
                continue
            facts = _dedupe_duration(_sec_units(gaap[nm], m == "eps"))
            if not facts:
                continue
            if m == "eps":  # 분할 보정: 분할 전에 공시된 주당 값만 나눔
                for f in facts:
                    f["val"] = f["val"] / split_factor_after(splits, f["filed"])
            q = build_quarters(facts)
            if not q:
                continue
            le = max(q)
            if best is None or le > best[0]:
                best = (le, nm, q)
        if best:
            series[m], used[m] = best[2], best[1]
    gross_note = derive_gross(series)
    if gross_note:
        used["gross"] = gross_note
    inst = {}
    for m, names in SEC_INSTANT.items():
        best = None
        for nm in names:
            if nm not in gaap:
                continue
            pts = {}
            for f in _sec_units(gaap[nm], False):
                if "start" in f or f.get("form") not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F", "40-F"):
                    continue
                if f["end"] not in pts or f["filed"] > pts[f["end"]][2]:
                    pts[f["end"]] = (f["end"], float(f["val"]), f["filed"])
            lst = [pts[k] for k in sorted(pts)]
            if lst and (best is None or lst[-1][0] > best[0]):
                best = (lst[-1][0], nm, lst)
        if best:
            inst[m], used[m] = best[2], best[1]
    rec = sub.get("filings", {}).get("recent", {})
    forms = list(zip(rec.get("form", []), rec.get("filingDate", []), rec.get("accessionNumber", [])))
    cutoff = (date.today() - timedelta(days=365)).isoformat()
    late = [{"form": f, "date": d} for f, d, _ in forms if f.startswith("NT ") and d >= cutoff]
    recent = [{"form": f, "date": d} for f, d, _ in forms[:12]]
    fye = sub.get("fiscalYearEnd")  # "0125" 같은 MMDD
    extra = {"source": "SEC EDGAR (XBRL companyfacts, submissions)", "currency": "USD", "cik": cik,
             "company": cf.get("entityName"), "fiscal_year_end_mmdd": fye, "concepts": used,
             "filings_recent": recent, "late_filings_12m": late,
             "eps_kind": "희석 EPS (GAAP)" if used.get("eps") == "EarningsPerShareDiluted" else used.get("eps")}
    return summarize(series, inst, rows, splits, extra)


# ---------------------------------------------------------------- 한국 (DART)
_dart_map = None
DART_IDS = {
    "revenue": ["ifrs-full_Revenue", "ifrs-full_RevenueFromContractsWithCustomers"],
    "gross": ["ifrs-full_GrossProfit"],
    "op": ["dart_OperatingIncomeLoss", "ifrs-full_ProfitLossFromOperatingActivities"],
    "net": ["ifrs-full_ProfitLossAttributableToOwnersOfParent", "ifrs-full_ProfitLoss"],
    "eps": ["ifrs-full_DilutedEarningsLossPerShare", "ifrs-full_BasicEarningsLossPerShare"],
    "ocf": ["ifrs-full_CashFlowsFromUsedInOperatingActivities"],
    "capex": ["ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "ifrs-full_PurchaseOfPropertyPlantAndEquipment"],
}
DART_INSTANT = {
    "assets": ["ifrs-full_Assets"], "liab": ["ifrs-full_Liabilities"],
    "equity": ["ifrs-full_EquityAttributableToOwnersOfParent", "ifrs-full_Equity"],
    "cur_assets": ["ifrs-full_CurrentAssets"], "cur_liab": ["ifrs-full_CurrentLiabilities"],
}
REPRT = [("11013", "03-31", 1), ("11012", "06-30", 2), ("11014", "09-30", 3), ("11011", "12-31", 4)]


def dart_key():
    k = os.environ.get("DART_API_KEY", "").strip()
    if not k:
        raise RuntimeError("DART_API_KEY Secret이 없어 한국 재무를 받지 않음")
    return k


def dart_corp(stock_code):
    global _dart_map
    cc = _cache().setdefault("_corp", {})
    if stock_code in cc:
        return tuple(cc[stock_code])
    if _dart_map is None:
        b = _get("https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=" + dart_key(), raw=True)
        z = zipfile.ZipFile(io.BytesIO(b))
        root = ET.fromstring(z.read(z.namelist()[0]))
        _dart_map = {}
        for e in root.iter("list"):
            sc = (e.findtext("stock_code") or "").strip()
            if sc:
                _dart_map[sc] = ((e.findtext("corp_code") or "").strip(), (e.findtext("corp_name") or "").strip())
    if stock_code not in _dart_map:
        raise RuntimeError(f"DART 회사 목록에 {stock_code} 없음")
    cc[stock_code] = list(_dart_map[stock_code])
    return _dart_map[stock_code]


def _num(s):
    s = (s or "").replace(",", "").strip()
    if s in ("", "-"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _pick(lst, ids, sj):
    for i in ids:
        for x in lst:
            if x.get("account_id") == i and x.get("sj_div") in sj:
                return x
    return None


# DART 응답 캐시: 지난 보고서는 바뀌지 않으므로 한 번 받은 것은 다시 받지 않는다.
# 필요한 계정만 남겨 data/dart_cache.json에 저장 (공개 공시 숫자만, 개인정보 없음)
DART_CACHE_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "dart_cache.json")
_dart_cache = None
_dart_lock = threading.Lock()
_KEEP_IDS = {i for ids in list(DART_IDS.values()) + list(DART_INSTANT.values()) for i in ids}
RECENT_DAYS = 130  # 기간 끝난 지 이 일수 안이면 정정·지연 제출 가능성이 있어 매번 다시 받음


def _cache():
    global _dart_cache
    if _dart_cache is None:
        try:
            _dart_cache = json.load(open(DART_CACHE_PATH, encoding="utf-8"))
        except Exception:
            _dart_cache = {}
    return _dart_cache


def save_dart_cache():
    if _dart_cache is None:
        return
    with open(DART_CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(_dart_cache, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _dart_report(key, corp, y, code, end):
    ck = f"{corp}|{y}|{code}"
    old = (date.today() - d_(end)).days > RECENT_DAYS
    c = _cache()
    with _dart_lock:
        hit = c.get(ck)
    if hit is not None and old:
        return hit or None  # {} = 그 보고서 없음(확정)
    res = {}
    for fs in ("CFS", "OFS"):
        try:
            d = _get("https://opendart.fss.or.kr/api/fnlttSinglAcntAll.json?" + urllib.parse.urlencode(
                {"crtfc_key": key, "corp_code": corp, "bsns_year": y, "reprt_code": code, "fs_div": fs}))
        except Exception:
            if hit:
                return hit  # 받지 못하면 지난번 값
            raise
        if d.get("status") == "000" and d.get("list"):
            lst = [{k: x.get(k) for k in ("account_id", "sj_div", "thstrm_amount", "thstrm_add_amount")}
                   for x in d["list"] if x.get("account_id") in _KEEP_IDS]
            res = {"fs": fs, "rcept_no": d["list"][0].get("rcept_no", ""), "list": lst}
            break
    with _dart_lock:
        if res or (date.today() - d_(end)).days > 200:  # 오래된 기간인데 없으면 '없음'으로 확정
            c[ck] = res
    return res or None


def fetch_dart(stock_code, rows, splits, years=6):
    key = dart_key()
    corp, name = dart_corp(stock_code)
    this_year = date.today().year
    facts = {m: [] for m in DART_IDS}
    inst = {m: [] for m in DART_INSTANT}
    fs_used = set()
    jobs = []
    for y in range(this_year - years, this_year + 1):
        for code, mmdd, qn in REPRT:
            end = f"{y}-{mmdd}"
            if end <= date.today().isoformat():
                jobs.append((y, code, mmdd, qn, end))
    # 지난 보고서는 캐시에서, 없는 것과 최근 것만 병렬로 받음
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=4) as ex:
        got = list(ex.map(lambda j: _dart_report(key, corp, j[0], j[1], j[4]), jobs))
    print(f"DART {stock_code}: 보고서 {len(jobs)}건, {time.time() - t0:.0f}초", file=sys.stderr)
    for (y, code, mmdd, qn, end), d in zip(jobs, got):
            if not d:
                continue
            fs_used.add(d["fs"])
            lst = d["list"]
            filed = (d.get("rcept_no") or "")[:8]
            filed = f"{filed[:4]}-{filed[4:6]}-{filed[6:8]}" if len(filed) == 8 else end
            ystart = f"{y}-01-01"
            qstart = (d_(end) - timedelta(days=89)).replace(day=1).isoformat()
            for m, ids in DART_IDS.items():
                if m in ("ocf", "capex"):
                    x = _pick(lst, ids, ("CF",))
                    v = _num(x.get("thstrm_amount")) if x else None
                    if v is not None:  # 현금흐름표는 연초부터 누적
                        facts[m].append({"start": ystart, "end": end, "val": abs(v) if m == "capex" else v, "filed": filed})
                    continue
                x = _pick(lst, ids, ("IS", "CIS"))
                if not x:
                    continue
                v3 = _num(x.get("thstrm_amount"))
                if qn == 4:  # 사업보고서: 연간
                    if v3 is not None:
                        facts[m].append({"start": ystart, "end": end, "val": v3, "filed": filed})
                else:  # 분기·반기: thstrm_amount = 3개월, thstrm_add_amount = 누적
                    if v3 is not None:
                        facts[m].append({"start": qstart, "end": end, "val": v3, "filed": filed})
                    va = _num(x.get("thstrm_add_amount"))
                    if va is not None and qn > 1:
                        facts[m].append({"start": ystart, "end": end, "val": va, "filed": filed})
            for m, ids in DART_INSTANT.items():
                x = _pick(lst, ids, ("BS",))
                v = _num(x.get("thstrm_amount")) if x else None
                if v is not None:
                    inst[m].append((end, v, filed))
    series = {}
    for m, lst in facts.items():
        best, first = {}, {}
        for f in lst:
            k = (f["start"], f["end"])
            if k not in best or f["filed"] > best[k]["filed"]:
                best[k] = f
            if k not in first or f["filed"] < first[k]:
                first[k] = f["filed"]
        vals = []
        for k, f in best.items():
            g = dict(f, first=first[k])
            if m == "eps":
                g["val"] = g["val"] / split_factor_after(splits, g["filed"])
            vals.append(g)
        series[m] = build_quarters(vals)
    extra = {"source": "DART Open API (단일회사 전체 재무제표)", "currency": "KRW", "corp_code": corp, "company": name,
             "fiscal_year_end_mmdd": "1231", "fs_div": "연결" if "CFS" in fs_used else "별도",
             "eps_kind": "희석 EPS (지배주주)", "late_filings_12m": None, "filings_recent": None}
    out = summarize(series, inst, rows, splits, extra)
    out["notes"].append("12월 결산 기준으로 계산. 다른 결산월 회사는 분기 배치가 어긋날 수 있음")
    out["notes"].append("공시 지연 여부는 한국 종목에서 자동 확인하지 않음")
    return out


# ---------------------------------------------------------------- 추정치 (Yahoo)
_yh = None


def yahoo_estimates(symbol):
    global _yh
    if _yh is None:
        jar = CookieJar()
        op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        try:
            op.open(urllib.request.Request("https://fc.yahoo.com", headers={"User-Agent": MOZ}), timeout=30)
        except Exception:
            pass  # 404여도 쿠키는 설정됨
        crumb = op.open(urllib.request.Request("https://query1.finance.yahoo.com/v1/test/getcrumb",
                                               headers={"User-Agent": MOZ}), timeout=30).read().decode().strip()
        if not crumb or "{" in crumb:
            raise RuntimeError("Yahoo crumb 발급 실패")
        _yh = (op, crumb)
    op, crumb = _yh
    url = ("https://query2.finance.yahoo.com/v10/finance/quoteSummary/" + urllib.parse.quote(symbol)
           + "?modules=earningsTrend&crumb=" + urllib.parse.quote(crumb))
    d = _get(url, opener=op)
    res = (d.get("quoteSummary", {}).get("result") or [None])[0]
    if not res:
        raise RuntimeError("Yahoo 추정치 없음")
    out = []
    for t in res.get("earningsTrend", {}).get("trend", []):
        if t.get("period") not in ("0y", "+1y"):
            continue
        ee = t.get("earningsEstimate", {})
        avg = (ee.get("avg") or {}).get("raw")
        if avg is None:
            continue
        out.append({"period": t["period"], "end": t.get("endDate"), "eps": avg,
                    "low": (ee.get("low") or {}).get("raw"), "high": (ee.get("high") or {}).get("raw"),
                    "analysts": (ee.get("numberOfAnalysts") or {}).get("raw")})
    return {"source": "Yahoo Finance 애널리스트 평균 (추정치)", "items": out}
