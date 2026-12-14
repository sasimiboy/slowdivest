#!/usr/bin/env python3
"""발굴 > 테마 흐름: 네이버 증권 테마(약 260개)에서 돈이 막 들어오기 시작한 테마와 그 안의 후보 종목을 고른다.

기준 (화면에도 같은 문장으로 표시. 바꾸면 CRIT 문구도 같이 바꾼다)
  테마 통과 = 아래 셋 모두
    T1 폭     : 구성 종목 중 최근 5거래일 수익률이 플러스인 비율 70% 이상
    T2 강도   : 구성 종목 5거래일 수익률 중앙값 +5% 이상
    T3 거래량 : 구성 종목 '최근 5일 평균 거래량 ÷ 그 전 50일 평균' 중앙값 1.5배 이상
    (데이터가 있는 구성 종목 5개 이상인 테마만)
  단계 표시 : 20거래일 수익률 중앙값 +30% 이하 '초기', 넘으면 '과열'
  종목 후보 = 통과 테마의 구성 종목 중 아래 넷 모두
    S1 이익   : 최근 3개 결산연도 영업이익 모두 흑자 + 최근 4개 분기 영업이익 합 흑자
    S2 규모   : 시가총액 1,000억원 이상
    S3 과열 아님 : 20일선 대비 +40% 이하이고 RSI(14일) 75 이하
    S4 수급   : 최근 20거래일 기관+외국인 순매수 합이 플러스

데이터: 네이버 증권 모바일 API (테마 목록·구성 종목, 일봉 60거래일, 연간·분기 재무, 종목별 투자자 매매)
국내장 마감 뒤 하루 한 번만 새로 계산한다 (같은 거래일 장 마감 뒤 결과가 있으면 건너뜀).
"""
import json
import os
import statistics as st
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_screen import get, num, rnd  # noqa: E402  같은 요청·숫자 처리

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "themes.json")
CACHE = os.path.join(ROOT, "data", "themes_cache.json")
KST = timezone(timedelta(hours=9))
NOW = datetime.now(KST)
API = "https://m.stock.naver.com/api"

T_MIN_N, T_BREADTH, T_MED5, T_VR, T_HOT20 = 5, 70.0, 5.0, 1.5, 30.0
S_CAP, S_GAP20, S_RSI = 1000, 40.0, 75.0
FUND_DAYS = 7

CRIT = {
    "theme": [
        f"T1 폭: 구성 종목 중 최근 5거래일 수익률이 플러스인 비율 {T_BREADTH:.0f}% 이상",
        f"T2 강도: 구성 종목 5거래일 수익률 중앙값 +{T_MED5:.0f}% 이상",
        f"T3 거래량: 구성 종목 '최근 5일 평균 거래량 ÷ 그 전 50일 평균' 중앙값 {T_VR}배 이상",
        f"데이터가 있는 구성 종목 {T_MIN_N}개 이상인 테마만. 20거래일 수익률 중앙값이 +{T_HOT20:.0f}% 이하면 '초기', 넘으면 '과열'",
    ],
    "stock": [
        "S1 이익: 최근 3개 결산연도 영업이익 모두 흑자, 최근 4개 분기 영업이익 합도 흑자",
        f"S2 규모: 시가총액 {S_CAP:,}억원 이상",
        f"S3 과열 아님: 20일선 대비 +{S_GAP20:.0f}% 이하, RSI(14일) {S_RSI:.0f} 이하",
        "S4 수급: 최근 20거래일 기관+외국인 순매수 합이 플러스",
    ],
}


def themes():
    out = []
    for p in range(1, 6):
        d = get(f"{API}/stocks/theme?page={p}&pageSize=100") or {}
        g = d.get("groups") or []
        out += g
        if len(g) < 100:
            break
    return out


def members(no):
    rows, p = [], 1
    while p <= 5:
        d = get(f"{API}/stocks/theme/{no}?page={p}&pageSize=100") or {}
        s = d.get("stocks") or []
        rows += s
        if len(s) < 100:
            break
        p += 1
    return [{"c": s["itemCode"], "n": s["stockName"], "m": (s.get("stockExchangeType") or {}).get("code") or "",
             "cap": num(s.get("marketValue")), "p": num(s.get("closePrice")), "chg": num(s.get("fluctuationsRatio"))}
            for s in rows if s.get("stockEndType") == "stock"]


def rsi(c, n=14):
    if len(c) <= n:
        return None
    gs = [max(c[i] - c[i - 1], 0) for i in range(1, len(c))]
    ls = [max(c[i - 1] - c[i], 0) for i in range(1, len(c))]
    ag, al = sum(gs[:n]) / n, sum(ls[:n]) / n
    for i in range(n, len(gs)):
        ag, al = (ag * (n - 1) + gs[i]) / n, (al * (n - 1) + ls[i]) / n
    return 100 - 100 / (1 + ag / al) if al else 100.0


def price(code):
    """일봉 60거래일 → 5·20일 수익률, 20일선 거리, RSI, 거래량 배율."""
    d = get(f"{API}/stock/{code}/price?pageSize=60&page=1", tries=2) or []
    d = sorted([x for x in d if x.get("localTradedAt")], key=lambda x: x["localTradedAt"])
    c = [num(x.get("closePrice")) for x in d]
    v = [num(x.get("accumulatedTradingVolume")) or 0 for x in d]
    if len(c) < 30 or any(x is None for x in c):
        return None
    base = v[:-5][-50:]
    av = sum(base) / len(base) if base else 0
    ma20 = sum(c[-20:]) / 20
    return {"d": d[-1]["localTradedAt"], "r5": rnd((c[-1] / c[-6] - 1) * 100, 1), "r20": rnd((c[-1] / c[-21] - 1) * 100, 1),
            "g20": rnd((c[-1] / ma20 - 1) * 100, 1), "rsi": rnd(rsi(c), 0), "vr": rnd(sum(v[-5:]) / 5 / av, 2) if av else None}


def fund(code):
    """S1: 연간 영업이익 최근 3개 결산연도 모두 흑자 + 최근 4개 분기 합 흑자 (네이버 재무, 추정치 제외)."""
    def ser(kind):
        d = get(f"{API}/stock/{code}/finance/{kind}") or {}
        fi = d.get("financeInfo") or {}
        keys = [t["key"] for t in fi.get("trTitleList", []) if t.get("isConsensus") == "N"]
        row = next((r["columns"] for r in fi.get("rowList", []) if r.get("title") == "영업이익"), {})
        return [num((row.get(k) or {}).get("value")) for k in keys]
    a, q = ser("annual")[-3:], ser("quarter")[-4:]
    ok_a = len(a) == 3 and all(x is not None and x > 0 for x in a)
    ttm = sum(q) if len(q) == 4 and all(x is not None for x in q) else None
    return {"op": a, "ttm": ttm, "prof": bool(ok_a and ttm is not None and ttm > 0)}


def flows(code):
    """S4: 최근 20거래일 기관+외국인 순매수 합(주) ÷ 같은 기간 거래량(%)."""
    t = [x for x in (get(f"{API}/stock/{code}/trend?pageSize=20", tries=2) or []) if x.get("bizdate")]
    if len(t) < 15:
        return None
    nb = sum((num(x.get("organPureBuyQuant")) or 0) + (num(x.get("foreignerPureBuyQuant")) or 0) for x in t)
    vol = sum(num(x.get("accumulatedTradingVolume")) or 0 for x in t)
    return rnd(nb / vol * 100, 2) if vol else None


def pmap(fn, keys, workers=6):
    out = {}
    def job(k):
        try:
            out[k] = fn(k)
        except Exception:  # noqa: BLE001  한 종목 실패는 건너뜀
            out[k] = None
    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(job, keys))
    return out


def main():
    t0 = time.time()
    try:
        old = json.load(open(OUT, encoding="utf-8"))
    except Exception:  # noqa: BLE001
        old = {}
    probe = price("005930") or {}
    if "--force" not in sys.argv and old.get("asof") == probe.get("d") and old.get("after_close"):
        print(f"themes: {old.get('asof')} 장 마감 뒤 결과가 이미 있어 건너뜀", file=sys.stderr)
        return
    th = themes()
    mem = pmap(lambda no: members(no), [t["no"] for t in th])
    codes = sorted({s["c"] for L in mem.values() if L for s in L})
    px = pmap(price, codes, workers=8)
    rows = []
    for t in th:
        L = [dict(s, **px[s["c"]]) for s in (mem.get(t["no"]) or []) if px.get(s["c"])]
        if len(L) < T_MIN_N:
            continue
        r5 = [s["r5"] for s in L]
        vr = [s["vr"] for s in L if s.get("vr") is not None]
        b5 = sum(1 for x in r5 if x > 0) / len(r5) * 100
        m5, m20 = st.median(r5), st.median([s["r20"] for s in L])
        mvr = st.median(vr) if vr else None
        ok = [b5 >= T_BREADTH, m5 >= T_MED5, mvr is not None and mvr >= T_VR]
        rows.append({"no": t["no"], "n": t["name"], "cnt": len(L), "b5": rnd(b5, 0), "m5": rnd(m5, 1), "m20": rnd(m20, 1),
                     "vr": rnd(mvr, 2) if mvr is not None else None, "stage": "초기" if m20 <= T_HOT20 else "과열",
                     "ok": ok, "pass": all(ok), "_L": L})
    rows.sort(key=lambda r: (-r["pass"], -r["m5"]))
    # 통과 테마 구성 종목만 재무·수급을 본다 (재무는 7일 캐시)
    try:
        cache = json.load(open(CACHE, encoding="utf-8"))
    except Exception:  # noqa: BLE001
        cache = {}
    fc = cache.setdefault("fund", {})
    cand = sorted({s["c"] for r in rows if r["pass"] for s in r["_L"]})
    stale = [c for c in cand if not fc.get(c) or (NOW - datetime.fromisoformat(fc[c]["at"])).days >= FUND_DAYS]
    got = pmap(fund, stale)
    for c, v in got.items():
        if v:
            fc[c] = {"at": NOW.isoformat(timespec="seconds"), **v}
    fl = pmap(flows, cand)
    for r in rows:
        if r["pass"]:
            out = []
            for s in r["_L"]:
                f = fc.get(s["c"]) or {}
                inst = fl.get(s["c"])
                ck = [f.get("prof") if f else None, s["cap"] is not None and s["cap"] >= S_CAP,
                      s["g20"] <= S_GAP20 and (s["rsi"] is None or s["rsi"] <= S_RSI), inst > 0 if inst is not None else None]
                out.append({k: s.get(k) for k in ("c", "n", "m", "cap", "p", "chg", "r5", "r20", "g20", "rsi", "vr")}
                           | {"ttm": f.get("ttm"), "inst": inst, "ck": ck, "all": all(x is True for x in ck)})
            out.sort(key=lambda s: (-s["all"], -sum(1 for x in s["ck"] if x is True), -(s["cap"] or 0)))
            r["stocks"] = out
        del r["_L"]
    after = NOW.hour * 60 + NOW.minute >= 15 * 60 + 40 and probe.get("d") == NOW.strftime("%Y-%m-%d")
    res = {"made": NOW.isoformat(timespec="seconds"), "asof": probe.get("d"), "after_close": after or (probe.get("d") or "") < NOW.strftime("%Y-%m-%d"),
           "crit": CRIT, "n_themes": len(rows), "themes": [r for r in rows if r["pass"]] + [r for r in rows if not r["pass"]][:20],
           "src": "네이버 증권 테마 분류·구성 종목, 일봉 60거래일, 연간·분기 영업이익(추정치 제외), 종목별 기관·외국인 매매 20거래일"}
    json.dump(res, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    npass = sum(1 for r in rows if r["pass"])
    print(f"themes: {len(th)}개 중 계산 {len(rows)}개, 통과 {npass}개, 종목 {len(codes)}개, 재무 새로 {len(stale)}건, {time.time() - t0:.0f}s", file=sys.stderr)


if __name__ == "__main__":
    main()
