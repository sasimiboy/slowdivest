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
            "quarterlyStockholdersEquity", "quarterlyTotalLiabilitiesNetMinorityInterest", "annualTotalLiabilitiesNetMinorityInterest",
            "quarterlyNetIncomeCommonStockholders", "quarterlyOperatingRevenue", "quarterlyTotalRevenue"]
FUND_VER = 2  # 재무 캐시 형식 버전. 올리면 다음 수집 때 전부 새로 받음
HIST_HOURS = 20  # 주가·거래량 지표 캐시 시간
HIST_VER = 2      # 주가 지표 항목이 바뀌면 올림 (2 = 한국 기관·외국인 순매수 추가)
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


def yoy_q(series):
    """분기 시계열에서 최근 분기의 1년 전 같은 분기 대비 증가율(%). 1년 전이 적자거나 없으면 None."""
    s = [(d, v) for d, v in series if v is not None]
    if len(s) < 2:
        return None, None
    d1, v1 = s[-1]
    base = next((v for d, v in s if months(d, d1) == 12), None)
    if base is None:
        return None, None
    if base <= 0:
        return None, ("turn" if v1 > 0 else "loss")
    return rnd((v1 / base - 1) * 100, 1), None


def yoy_min(series):
    """연간 시계열(결산연도만)의 해마다 증가율 중 가장 낮은 값(%). 2개 해 이상 증가율이 있어야 함. 중간에 적자면 None."""
    s = [v for _, v in series if v is not None]
    if len(s) < 3 or any(v <= 0 for v in s[:-1]):
        return None, len(s) - 1 if s else 0
    return rnd(min((b / a - 1) * 100 for a, b in zip(s, s[1:])), 1), len(s) - 1


def canslim_fund(ni_q, rev_q, ni_a):
    """CAN SLIM C·A: 최근 분기 순이익·매출 증가율(1년 전 같은 분기 대비), 연간 순이익 해마다 최소 증가율.
    오닐은 주당순이익(EPS)을 보지만 무료 데이터에서 분기 EPS를 안정적으로 못 받아 지배주주 순이익으로 대신함."""
    qng, qn = yoy_q(ni_q)
    qrg, _ = yoy_q(rev_q)
    ang, an = yoy_min(ni_a)
    return {"qng": qng, "qngn": qn, "qrg": qrg, "ang": ang, "angy": an}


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


def fresh(entry, hours=None):
    try:
        if hours is None and entry.get("v") != FUND_VER:
            return False
        return NOW - datetime.fromisoformat(entry["at"]) < (timedelta(hours=hours) if hours else timedelta(days=FUND_DAYS))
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
    m = metrics(ni, rev, op_t[0][1] if op_t else None, rev[-1][1] if rev_t and rev else None, roes, roe_now, debt)
    m.update(canslim_fund(g("quarterlyNetIncomeCommonStockholders"), g("quarterlyOperatingRevenue") or g("quarterlyTotalRevenue"), ni_a))
    return m


# ---------------- 주가·거래량 지표 (CAN SLIM N·S·L·I) ----------------
def hist_metrics(c, v):
    """c·v: 오래된 순 종가·거래량(약 1년).
    rsr: 오닐 IBD 상대강도 근사 = 최근 3개월 수익률 ×0.4 + 6·9·12개월 수익률 ×0.2씩 (%). 순위(rs)는 나중에 시장별로 매김.
    vr: 최근 10일 평균 거래량 ÷ 50일 평균. ud: 최근 50일 중 오른 날 거래량 합 ÷ 내린 날 거래량 합(매집·분산)."""
    pts = [(a, b) for a, b in zip(c, v) if a]
    if len(pts) < 130:
        return {}
    c = [a for a, _ in pts]; v = [b or 0 for _, b in pts]
    def r(n):
        return c[-1] / c[max(0, len(c) - 1 - n)] - 1
    rsr = (0.4 * r(63) + 0.2 * r(126) + 0.2 * r(189) + 0.2 * r(252)) * 100
    v50 = v[-50:]; v10 = v[-10:]
    a50 = sum(v50) / len(v50) if v50 else 0
    up = sum(v[i] for i in range(len(c) - 50, len(c)) if c[i] > c[i - 1])
    dn = sum(v[i] for i in range(len(c) - 50, len(c)) if c[i] < c[i - 1])
    return {"rsr": rnd(rsr, 1), "vr": rnd(sum(v10) / len(v10) / a50, 2) if a50 else None, "ud": rnd(up / dn, 2) if dn else None,
            "w52": rnd(r(252) * 100, 1)}


def us_hist(sym):
    d = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=1y&interval=1d", tries=2)["chart"]["result"][0]
    q = d["indicators"]["quote"][0]
    return hist_metrics(q.get("close") or [], q.get("volume") or [])


def kr_hist(code):
    rows = []
    for page in range(1, 6):  # 한 쪽 60거래일, 5쪽 = 약 300거래일
        d = get(f"https://m.stock.naver.com/api/stock/{code}/price?pageSize=60&page={page}", tries=2)
        if not d:
            break
        rows += d
        if len(d) < 60:
            break
    rows = sorted(rows, key=lambda x: x["localTradedAt"])
    out = hist_metrics([num(x.get("closePrice")) for x in rows], [x.get("accumulatedTradingVolume") for x in rows])
    out.update(kr_inst(code))
    return out


def kr_inst(code):
    """CAN SLIM I (한국): 최근 60거래일(약 한 분기) 기관+외국인 순매수 합 ÷ 같은 기간 거래량 (%).
    오닐의 I는 '최근 분기에 기관 보유가 늘었는가'. 네이버 종목별 매매 동향은 한 번에 60거래일까지 준다.
    inst > 0 = 그 기간 기관·외국인이 순매수. instf = 외국인 보유 비율 변화(%p, 참고)."""
    t = get(f"https://m.stock.naver.com/api/stock/{code}/trend?pageSize=60", tries=2) or []
    t = [x for x in t if x.get("bizdate")]
    if len(t) < 40:
        return {}
    t.sort(key=lambda x: x["bizdate"])
    nb = sum((num(x.get("organPureBuyQuant")) or 0) + (num(x.get("foreignerPureBuyQuant")) or 0) for x in t)
    vol = sum(num(x.get("accumulatedTradingVolume")) or 0 for x in t)
    f0, f1 = num(t[0].get("foreignerHoldRatio")), num(t[-1].get("foreignerHoldRatio"))
    return {"inst": rnd(nb / vol * 100, 1) if vol else None, "instd": len(t),
            "instf": rnd(f1 - f0, 2) if f0 is not None and f1 is not None else None}


# ---------------- 한국 CAN SLIM A: DART 연간 순이익 3년 ----------------
DART_A_DAYS = 20  # 연간 실적은 1년에 한 번 바뀜
DART_A_VER = 3    # 2 = 최근 3개 사업보고서 모두 조회, 3 = 최근 연도가 있는 재무제표(연결/별도) 선택


def dart_annual(rows, cache, errors):
    """네이버는 실적 연도를 3개(증가율 2개)만 줘서, DART '다중회사 주요계정'으로 연간 당기순이익을 받아
    최근 4개 연도(해마다 증가율 3개)로 A를 다시 계산한다. 키(DART_API_KEY)가 없으면 네이버 값(2년) 유지."""
    if not os.environ.get("DART_API_KEY", "").strip():
        print("screen kr A: DART 키 없음, 네이버 2년 기준 유지", file=sys.stderr)
        return 0
    import fund  # scripts/fund.py: 회사 고유번호 목록·캐시
    da = cache.setdefault("dart_a", {})
    need = [r["c"] for r in rows if not fresh(da.get(r["c"], {}), DART_A_DAYS * 24) or da.get(r["c"], {}).get("v") != DART_A_VER]
    if need:
        corp = {}
        for c in need:
            try:
                corp[fund.dart_corp(c)[0]] = c
            except Exception as e:
                errors.append(f"kr {c} DART 고유번호: {e}"[:120])
        k = os.environ["DART_API_KEY"].strip()
        kst = datetime.now(KST)
        y = kst.year - 1 if kst.month >= 4 else kst.year - 2  # 사업보고서는 3월 말까지 나옴
        got = {}
        ids = list(corp)
        per = {}
        for by in (y, y - 1, y - 2):
            for i in range(0, len(ids), 50):
                part = ids[i:i + 50]
                try:
                    d = get(f"https://opendart.fss.or.kr/api/fnlttMultiAcnt.json?crtfc_key={k}&corp_code={','.join(part)}&bsns_year={by}&reprt_code=11011")
                except Exception as e:
                    errors.append(f"DART 주요계정 {by}: {type(e).__name__}"[:120]); continue
                if d.get("status") not in ("000", "013"):
                    errors.append(f"DART 주요계정 {by}: {d.get('status')} {d.get('message')}"[:120]); continue
                per[by] = per.get(by, 0) + len({it.get("corp_code") for it in d.get("list") or []})
                for it in d.get("list") or []:
                    if it.get("sj_div") != "IS" or it.get("account_nm") not in ("당기순이익", "당기순이익(손실)"):
                        continue
                    g = got.setdefault(it.get("corp_code"), {}).setdefault(it.get("fs_div"), {})
                    for col, yy in (("thstrm_amount", by), ("frmtrm_amount", by - 1), ("bfefrmtrm_amount", by - 2)):
                        v = num(it.get(col))
                        if v is not None and (yy not in g or col == "thstrm_amount"):
                            g[yy] = v
                time.sleep(0.3)
        for cc, code in corp.items():
            fs = got.get(cc, {})
            # 최근 연도가 있는 쪽을 씀 (연결 → 별도로 바뀐 회사). 같으면 연결 우선. 연결·별도를 섞지는 않음
            pick = max((x for x in ("CFS", "OFS") if fs.get(x)), key=lambda x: (max(fs[x]), x == "CFS"), default=None)
            g = fs.get(pick) if pick else None
            # 못 받은 회사도 기록해 둬 다음 실행마다 다시 묻지 않게 함 (20일 뒤 재시도)
            da[code] = {"at": NOW.isoformat(timespec="seconds"), "v": DART_A_VER, "ni": sorted([[yy, v] for yy, v in (g or {}).items()]), "fs": ("연결" if pick == "CFS" else "별도") if g else ""}
        print(f"screen kr A: 사업보고서 연도별 응답 회사 수 {per}", file=sys.stderr)
        try:
            fund.save_dart_cache()
        except Exception:
            pass
    n = 0
    for r in rows:
        e = da.get(r["c"])
        if not e or not e["ni"]:
            continue
        ser = [(f"{yy}-12", v) for yy, v in e["ni"]][-4:]
        if len(ser) >= 4:
            ang, an = yoy_min(ser)
            r["ang"], r["angy"], r["angsrc"] = ang, an, "DART " + e.get("fs", "")
            n += 1
    print(f"screen kr A: DART 새로 {len(need)}건, 4개 연도 적용 {n}건", file=sys.stderr)
    return n


# ---------------- 신고가 돌파 (한국 전용) ----------------
# 검증(2018~2026, 한국 시총 상위 293종목, Yahoo 일봉): 52주 종가 고점을 거래량 50일 평균 1.5배 이상으로 처음 넘은 날
# (직전 돌파에서 20거래일이 지난 뒤의 돌파)부터 3거래일 안에 사면 이후 20일 동안 전체 종목보다 평균 +0.6~1.4%p
# (코스피 200일선 위 +1.8~2.0%p). 거래량 없이 넘은 돌파와, 아직 넘지 못한 '고점 −5% 이내'는 초과 수익이 확인되지 않았다.
# 네이버 일봉 종가는 시간외 가격이 섞이는 날이 있어 검증과 같은 Yahoo 정규장 종가를 쓴다.
NH_WAIT = 0.95     # 돌파 대기: 종가 ÷ 직전 52주 종가 고점
NH_VOL = 1.5       # 돌파일 거래량 ÷ 직전 50일 평균
NH_FRESH = 3       # 돌파 확인: 첫 돌파 뒤 0~3거래일
NH_OLD = 10        # 4~10거래일: 효과 약해짐 표시
NH_STOP = 0.92     # 무효선: 돌파일 종가 −8%


def kr_nh(code, mkt):
    ys = code + (".KQ" if mkt == "KOSDAQ" else ".KS")
    d = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{ys}?range=2y&interval=1d", tries=2)["chart"]["result"][0]
    q = d["indicators"]["quote"][0]
    rows = [(t, c, v or 0) for t, c, v in zip(d.get("timestamp") or [], q.get("close") or [], q.get("volume") or []) if c]
    kst = NOW + timedelta(hours=9)
    if rows and datetime.fromtimestamp(rows[-1][0] + 32400, timezone.utc).date() == kst.date() and (kst.hour, kst.minute) < (15, 45):
        rows = rows[:-1]  # 장중 수집이면 오늘 미완성 봉(거래량이 덜 쌓임)은 빼고 어제 종가까지로 판정
    if len(rows) < 252 + 50 + NH_OLD:
        return None  # 상장 1년 남짓 미만: 52주 고점이 '상장 뒤 최고'일 뿐이라 제외
    ts = [datetime.fromtimestamp(t + 32400, timezone.utc).date().isoformat() for t, _, _ in rows]
    C = [c for _, c, _ in rows]; V = [v for _, _, v in rows]; t = len(C) - 1
    ret = [C[k] / C[k - 1] - 1 for k in range(t - 251, t + 1)]
    def sd(a):
        m = sum(a) / len(a); return (sum((x - m) ** 2 for x in a) / len(a)) ** 0.5
    s20, s252 = sd(ret[-20:]), sd(ret)
    if s252 == 0 or s20 < s252 / 3:
        return None  # 매각·공개매수 등으로 가격이 묶인 종목
    # 검증과 같은 정의: 처음부터 훑으며 신고가가 나온 날을 돌파로 세고, 직전 돌파에서 20거래일이 지나야 새 돌파로 센다
    last, ev = -99, None
    for j in range(252, t + 1):
        if C[j] > max(C[j - 252:j]) and j - last > 20:
            last = j
            if t - j <= NH_OLD:
                v50 = sum(V[j - 50:j]) / 50
                ev = {"age": t - j, "j": j, "vx": round(V[j] / v50, 2) if v50 else None}
    base = {"c": round(C[t]), "asof": ts[t]}
    if ev:
        j = ev["j"]; bp = C[j]; stop = bp * NH_STOP
        if min(C[j:t + 1]) < stop:
            return None  # 돌파 뒤 무효선 이탈
        vol_ok = ev["vx"] is not None and ev["vx"] >= NH_VOL
        if vol_ok and ev["age"] <= NH_FRESH:
            st = "bo"
        elif vol_ok:
            st = "old"
        elif ev["age"] <= NH_FRESH:
            st = "nv"
        else:
            st = None
        if st:
            return {**base, "st": st, "d": ts[j], "age": ev["age"], "bp": round(bp), "stop": round(stop), "vx": ev["vx"]}
    H = max(C[t - 252:t])
    if NH_WAIT <= C[t] / H < 1:
        return {**base, "st": "wait", "hp": round(H), "gap": rnd((H / C[t] - 1) * 100, 1)}
    return None


def add_nh(rows, errors):
    """매 수집마다 새로 계산(돌파는 그날그날 바뀌므로 캐시하지 않음)."""
    def job(r):
        try:
            r["nh"] = kr_nh(r["c"], r.get("m"))
        except Exception as e:
            r["nh"] = None
            with lock:
                errors.append(f"kr {r['c']} 신고가: {e}"[:120])
    with ThreadPoolExecutor(max_workers=6) as ex:
        list(ex.map(job, rows))
    return sum(1 for r in rows if r.get("nh"))


def add_hist(side, rows, key, fn, cache, errors):
    """주가·거래량 지표를 붙임. 20시간 캐시."""
    hc = cache.setdefault("hist_" + side, {})
    need = [r[key] for r in rows if not fresh(hc.get(r[key], {}), HIST_HOURS) or hc.get(r[key], {}).get("hv") != HIST_VER]
    def job(k):
        try:
            m = fn(k)
            with lock:
                hc[k] = {"at": NOW.isoformat(timespec="seconds"), "hv": HIST_VER, **m}
        except Exception as e:
            with lock:
                errors.append(f"{side} {k} 주가: {e}"[:120])
    with ThreadPoolExecutor(max_workers=6) as ex:
        list(ex.map(job, need))
    for r in rows:
        h = hc.get(r[key], {})
        for k in ("rsr", "vr", "ud", "inst", "instf", "instd"):
            if k in h or k in ("rsr", "vr", "ud"):
                r[k] = h.get(k)
        if r.get("w52") is None:
            r["w52"] = h.get("w52")
    return len(need)


def rank_rs(rows):
    """CAN SLIM L: 상대강도 순위 1~99 (시장 안에서 rsr 백분위). 오닐 기준 80 이상."""
    vals = sorted(r["rsr"] for r in rows if r.get("rsr") is not None)
    n = len(vals)
    import bisect
    for r in rows:
        x = r.get("rsr")
        r["rs"] = max(1, min(99, round(bisect.bisect_left(vals, x) / (n - 1) * 98 + 1))) if x is not None and n > 1 else None


# ---------------- 하락장 방어 (과거 하락장에서 지수보다 덜 빠졌는가) ----------------
BEAR = {"us": ("^GSPC", 0.15, 0.25, "S&P 500"), "kr": ("^KS11", 0.20, 0.30, "코스피")}  # 지수, 하락 기준, 반등 기준
BEAR_DAYS = 30  # 종목별 결과 캐시(과거 구간은 바뀌지 않음. 하락장 구간이 바뀌면 다시 계산)


def weekly(ysym):
    d = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{ysym}?period1=1104537600&period2={int(NOW.timestamp())}&interval=1wk", tries=2)["chart"]["result"][0]
    adj = (d.get("indicators", {}).get("adjclose") or [{}])[0].get("adjclose") or []
    return {datetime.fromtimestamp(t, timezone.utc).date().isoformat(): x for t, x in zip(d.get("timestamp") or [], adj) if x}


def bear_episodes(series, down, up):
    """지수 주봉(수정주가)에서 고점 대비 down 이상 빠진 구간을 찾는다. 저점에서 up 이상 반등해야 그 하락장이 끝난 것으로 봄."""
    s = sorted(series.items())
    eps, pk, tr, falling = [], s[0], None, False
    for d, x in s:
        if not falling:
            if x > pk[1]:
                pk = (d, x)
            elif x <= pk[1] * (1 - down):
                falling, tr = True, (d, x)
        else:
            if x < tr[1]:
                tr = (d, x)
            elif x >= tr[1] * (1 + up):
                eps.append((pk, tr)); falling, pk = False, (d, x)
    if falling:
        eps.append((pk, tr))  # 진행 중인 하락장도 포함(저점은 지금까지의 최저)
    return [{"from": p[0], "to": t[0], "idx": rnd((t[1] / p[1] - 1) * 100, 1)} for p, t in eps]


def near(series, keys, d, days=6):
    """주봉 날짜 기준이 종목마다 다를 수 있어(상장일 요일 기준) 가장 가까운 주의 값을 쓴다. 상장 전이면 None."""
    import bisect
    i = bisect.bisect_left(keys, d)
    best = None
    for j in (i - 1, i):
        if 0 <= j < len(keys):
            gap = abs((datetime.fromisoformat(keys[j]) - datetime.fromisoformat(d)).days)
            if gap <= days and (best is None or gap < best[0]):
                best = (gap, series[keys[j]])
    return best[1] if best else None


def bear_metrics(series, eps):
    keys = sorted(series)
    got = []
    for e in eps:
        a, b = near(series, keys, e["from"]), near(series, keys, e["to"])
        if a and b:
            got.append(((b / a - 1) * 100, e["idx"]))
    if not got:
        return {"bn": 0}
    n = len(got)
    sm, im = sum(a for a, _ in got) / n, sum(b for _, b in got) / n
    worst, iworst = min(a for a, _ in got), min(b for _, b in got)
    return {"bn": n, "bavg": rnd(sm, 1), "bidx": rnd(im, 1), "bcap": rnd(sm / im * 100, 0) if im < 0 else None,
            "bwin": sum(1 for a, b in got if a > b), "bwr": rnd(sum(1 for a, b in got if a > b) / n * 100, 0),
            "bworst": rnd(worst, 1), "biworst": rnd(iworst, 1), "bwd": rnd(worst - iworst, 1),
            "beps": [rnd(a, 1) for a, _ in got] if n == len(eps) else None, "bv": 2}


def add_bear(side, rows, cache, errors):
    idx, down, up, name = BEAR[side]
    eps = bear_episodes(weekly(idx), down, up)
    sig = "|".join(f"{e['from']}>{e['to']}" for e in eps)
    bc = cache.setdefault("bear_" + side, {})
    ysym = (lambda r: r["c"]) if side == "us" else (lambda r: r["c"] + (".KS" if r.get("m") == "KOSPI" else ".KQ"))
    need = [r for r in rows if bc.get(r["c"], {}).get("sig") != sig or bc.get(r["c"], {}).get("bv") != 2 or not fresh(bc.get(r["c"], {}), BEAR_DAYS * 24)]
    def job(r):
        try:
            m = bear_metrics(weekly(ysym(r)), eps)
            with lock:
                bc[r["c"]] = {"at": NOW.isoformat(timespec="seconds"), "sig": sig, **m}
        except Exception as e:
            with lock:
                errors.append(f"{side} {r['c']} 하락장: {e}"[:120])
    with ThreadPoolExecutor(max_workers=6) as ex:
        list(ex.map(job, need))
    for r in rows:
        h = bc.get(r["c"], {})
        for k in ("bn", "bavg", "bidx", "bcap", "bwin", "bwr", "bworst", "biworst", "bwd", "beps"):
            r[k] = h.get(k)
    return {"index": name, "down": int(down * 100), "up": int(up * 100), "eps": eps}, len(need)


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
    m = metrics(ni, rev, op_t[1] if op_t else None, rev_t[1] if rev_t else None, roes, last(f["q"]["roe"]), last(f["q"]["debt"]))
    m.update(canslim_fund(f["q"]["ni"], f["q"]["rev"], [x for x in f["a"]["ni"] if x[1] is not None]))
    return m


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
        if d.get("kronly") and not r.get("m"):
            continue  # 한국에만 있는 데이터(기관·외국인 순매수): 미국 종목은 판정에서 뺌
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
    "rs": lambda r: -(r["rs"] if r.get("rs") is not None else -1),
    "bcap": lambda r: r["bcap"] if r.get("bcap") is not None else 1e9,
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
                    cache["us"][sym] = {"at": NOW.isoformat(timespec="seconds"), "v": FUND_VER, **m}
            except Exception as e:
                with lock:
                    out["errors"].append(f"us {sym}: {e}"[:120])
        with ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(job, need))
        for sym, r in us.items():
            f = cache["us"].get(sym, {})
            r.update({k: f.get(k) for k in ("roe", "roemin", "opm", "debt", "nig", "ngn", "revg", "yrs", "prof", "qng", "qngn", "qrg", "ang", "angy")})
            out["us"].append(r)
        nh = add_hist("us", out["us"], "c", us_hist, cache, out["errors"])
        print(f"screen us: {len(us)}종목, 재무 새로 {len(need)}건, 주가 새로 {nh}건", file=sys.stderr)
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
                    cache["kr"][code] = {"at": NOW.isoformat(timespec="seconds"), "v": FUND_VER, **m}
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
            r.update({k: f.get(k) for k in ("roe", "roemin", "opm", "debt", "nig", "ngn", "revg", "yrs", "prof", "qng", "qngn", "qrg", "ang", "angy")})
            out["kr"].append(r)
        nh = add_hist("kr", out["kr"], "c", kr_hist, cache, out["errors"])
        print(f"screen kr: {len(kr)}종목, 재무 새로 {len(need)}건, 주가 새로 {nh}건", file=sys.stderr)
        try:
            nn = add_nh(out["kr"], out["errors"])
            print(f"screen kr 신고가: 대기·돌파 {nn}종목", file=sys.stderr)
        except Exception as e:
            out["errors"].append(f"kr 신고가: {e}"[:200])
        try:
            dart_annual(out["kr"], cache, out["errors"])
        except Exception as e:
            out["errors"].append(f"kr DART 연간: {e}"[:200])
    except Exception as e:
        out["errors"].append(f"kr list: {e}"[:200])

    out["bear"] = {}
    for side in ("us", "kr"):
        if not out[side]:
            continue
        try:
            out["bear"][side], nb = add_bear(side, out[side], cache, out["errors"])
            print(f"screen {side} 하락장: 구간 {len(out['bear'][side]['eps'])}개, 새로 계산 {nb}건", file=sys.stderr)
        except Exception as e:
            out["errors"].append(f"{side} 하락장: {e}"[:200])
    for side in ("us", "kr"):
        for r in out[side]:
            derive(r)
        rank_rs(out[side])
    out["src"] = {"us": "Yahoo Finance 섹터 스크리너(가격·PER·PBR·배당) · Yahoo Finance 재무 시계열(연간·분기·최근 12개월) · Yahoo Finance 일봉 1년(상대강도·거래량) · Yahoo Finance 주봉 2005년~(하락장 성적)",
                  "kr": "네이버 증권 (시총 순위 · 종목 지표 · 연간·분기 재무 · 일봉 약 300거래일) · DART 다중회사 주요계정(연간 당기순이익 4개 연도, CAN SLIM A) · Yahoo Finance 일봉 2년(신고가 돌파, 정규장 종가) · Yahoo Finance 주봉 2005년~(하락장 성적)"}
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
