#!/usr/bin/env python3
"""시세를 받아 규칙 판정에 필요한 지표를 계산해 data/market.json에 저장한다.

데이터 출처: Yahoo Finance(주식·지수·ETF·환율), Upbit(BTC 원화).
내 종목(stocks/*.json)은 재무도 받는다: 미국 SEC EDGAR, 한국 DART (scripts/fund.py).
표준 라이브러리만 사용. 시세 요청의 User-Agent는 "Mozilla/5.0", 개인정보 없음.
SEC는 접속자 연락처를 요구하므로 Secret SEC_USER_AGENT를 그쪽 요청에만 쓴다.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

import fund

UA = {"User-Agent": "Mozilla/5.0"}
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def get_json(url, tries=4):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # 네트워크 오류는 재시도
            last = e
            time.sleep(2 ** i)
    raise RuntimeError(f"{url}: {last}")


def yahoo_daily(symbol):
    now = int(time.time())
    url = ("https://query1.finance.yahoo.com/v8/finance/chart/"
           + urllib.parse.quote(symbol)
           + f"?period1=0&period2={now}&interval=1d&includePrePost=false&events=split")
    res = get_json(url)["chart"]["result"][0]
    meta = res["meta"]
    off = meta.get("gmtoffset", 0)
    q = res["indicators"]["quote"][0]
    rows = []
    for i, t in enumerate(res.get("timestamp", [])):
        c = q["close"][i]
        if c is None:
            continue
        d = datetime.fromtimestamp(t + off, timezone.utc).date().isoformat()
        rows.append({
            "d": d,
            "c": float(c),
            "h": float(q["high"][i] if q["high"][i] is not None else c),
            "l": float(q["low"][i] if q["low"][i] is not None else c),
            "v": float(q["volume"][i] or 0),
        })
    # 같은 날짜 중복(장중 갱신 행) 제거: 마지막 값 사용
    dedup = {}
    for r in rows:
        dedup[r["d"]] = r
    rows = [dedup[k] for k in sorted(dedup)]
    splits = []
    for sp in (res.get("events", {}).get("splits") or {}).values():
        try:
            ratio = float(sp["numerator"]) / float(sp["denominator"])
            sd = datetime.fromtimestamp(sp["date"] + off, timezone.utc).date().isoformat()
            if ratio > 0 and ratio != 1:
                splits.append((sd, ratio))
        except (KeyError, ValueError, ZeroDivisionError):
            pass
    return rows, {"currency": meta.get("currency"), "name": meta.get("shortName") or meta.get("longName") or symbol,
                  "source": "Yahoo Finance", "splits": sorted(splits)}


def upbit_daily(market="KRW-BTC"):
    rows, to = [], None
    for _ in range(40):  # 200일 x 40 = 약 22년
        url = f"https://api.upbit.com/v1/candles/days?market={market}&count=200"
        if to:
            url += "&to=" + urllib.parse.quote(to)
        batch = get_json(url)
        if not batch:
            break
        for b in batch:
            rows.append({"d": b["candle_date_time_kst"][:10], "c": float(b["trade_price"]),
                         "h": float(b["high_price"]), "l": float(b["low_price"]),
                         "v": float(b["candle_acc_trade_price"])})
        if len(batch) < 200:
            break
        to = batch[-1]["candle_date_time_utc"].replace("T", " ")
        time.sleep(0.15)
    dedup = {r["d"]: r for r in rows}
    rows = [dedup[k] for k in sorted(dedup)]
    return rows, {"currency": "KRW", "name": "비트코인 (업비트 원화)", "source": "Upbit", "splits": []}


def sma(vals, n):
    if len(vals) < n:
        return None
    return sum(vals[-n:]) / n


def month_end_closes(rows):
    out = {}
    for r in rows:
        out[r["d"][:7]] = (r["d"], r["c"])
    return [(m, d, c) for m, (d, c) in sorted(out.items())]


def find_ftd(rows, lookback=120, min_dd=0.10):
    """오닐의 추세 확인일(FTD).
    기간 안 최저점 이후: 1일차 = 첫 상승 마감일. 1일차 저가를 깨면 다시 센다.
    4일차 이후 전일 대비 +1.25% 이상 상승 + 거래량 전일보다 증가하면 FTD.
    """
    if len(rows) < lookback + 5:
        return {"status": "데이터 부족"}
    win = rows[-lookback:]
    li = min(range(len(win)), key=lambda i: win[i]["l"])
    low = win[li]
    peak_before = max(r["c"] for r in rows[: len(rows) - lookback + li + 1])
    dd = low["l"] / peak_before - 1
    res = {"low_date": low["d"], "low": low["l"], "low_dd_pct": round(dd * 100, 2)}
    if dd > -min_dd:
        res["status"] = f"최근 {lookback}거래일 안에 고점 대비 {int(min_dd*100)}% 이상 조정 없음"
        return res
    if all(r["v"] == 0 for r in win[li:]):
        res["status"] = "거래량 데이터 없음, 판정 불가"
        return res
    d1 = None
    i = li
    while i < len(win):
        r = win[i]
        prev = win[i - 1] if i > 0 else None
        if d1 is None:
            if prev and r["c"] > prev["c"]:
                d1 = i
            i += 1
            continue
        if r["l"] < win[d1]["l"]:
            d1 = None
            continue  # 같은 날을 새 시작 후보로 다시 본다
        day_no = i - d1 + 1
        chg = r["c"] / prev["c"] - 1
        if day_no >= 4 and chg >= 0.0125 and r["v"] > prev["v"] > 0:
            res.update({"status": "발생", "ftd_date": r["d"], "day_no": day_no,
                        "chg_pct": round(chg * 100, 2), "day1": win[d1]["d"]})
            return res
        i += 1
    res["status"] = "미발생"
    if d1 is not None:
        res["day1"] = win[d1]["d"]
        res["rally_day_no"] = len(win) - d1
    return res


def period_returns(rows):
    """기간 수익률. 기준일은 해당 날짜 이전 마지막 거래일. 라벨과 기준일을 함께 저장한다."""
    last = rows[-1]
    ld = date.fromisoformat(last["d"])
    def base(target):
        cand = [r for r in rows if r["d"] <= target.isoformat()]
        return cand[-1] if cand else None
    def months_back(n):
        y, m = ld.year, ld.month - n
        while m <= 0:
            m += 12
            y -= 1
        day = min(ld.day, [31, 29 if y % 4 == 0 and (y % 100 or y % 400 == 0) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1])
        return date(y, m, day)
    out = []
    for key, label, tgt in (("1w", "1주", ld - timedelta(days=7)), ("1m", "1개월", months_back(1)),
                            ("6m", "6개월", months_back(6)), ("ytd", "연초 대비", date(ld.year - 1, 12, 31)),
                            ("1y", "1년", months_back(12))):
        b = base(tgt)
        if b and b["d"] < last["d"]:
            out.append({"k": key, "label": label, "base_date": b["d"], "base": round(b["c"], 4),
                        "pct": round((last["c"] / b["c"] - 1) * 100, 2)})
    return out


def _ema(vals, n):
    k, out, e = 2 / (n + 1), [], None
    for v in vals:
        e = v if e is None else v * k + e * (1 - k)
        out.append(e)
    return out


def _wilder(vals, n):
    """Wilder 평활 (RSI·ATR·ADX용). 처음 n개 평균에서 시작."""
    if len(vals) < n:
        return []
    out = [sum(vals[:n]) / n]
    for v in vals[n:]:
        out.append((out[-1] * (n - 1) + v) / n)
    return out


def tech(rows):
    """기술적 지표. 일봉 종가·고가·저가·거래량으로 계산 (Yahoo는 분할 반영 값)."""
    if len(rows) < 130:
        return None
    rows = rows[-400:]
    c = [r["c"] for r in rows]
    h = [r.get("h", r["c"]) for r in rows]
    lo = [r.get("l", r["c"]) for r in rows]
    v = [r.get("v", 0) for r in rows]
    last = c[-1]
    r2 = lambda x, n=2: None if x is None else round(x, n)
    # RSI 14
    ch = [c[i] - c[i - 1] for i in range(1, len(c))]
    ag, al = _wilder([max(x, 0) for x in ch], 14), _wilder([max(-x, 0) for x in ch], 14)
    rsi = 100.0 if al[-1] == 0 else 100 - 100 / (1 + ag[-1] / al[-1])
    # MACD 12/26/9
    m = [a - b for a, b in zip(_ema(c, 12), _ema(c, 26))]
    sig = _ema(m, 9)
    hist = [a - b for a, b in zip(m, sig)]
    cross = None
    for i in range(len(hist) - 1, len(hist) - 120, -1):
        if (hist[i] > 0) != (hist[i - 1] > 0):
            cross = {"date": rows[i]["d"], "dir": "상향" if hist[i] > 0 else "하향"}
            break
    # 이동평균
    ma = {}
    for n in (20, 60, 120, 200):
        if len(c) >= n:
            s = sum(c[-n:]) / n
            ma[str(n)] = {"v": r2(s, 4), "gap_pct": r2((last / s - 1) * 100)}
    # 볼린저 20, 2σ
    w = c[-20:]
    mu = sum(w) / 20
    sd = (sum((x - mu) ** 2 for x in w) / 20) ** 0.5
    up, dn = mu + 2 * sd, mu - 2 * sd
    # ATR 14
    tr = [max(h[i] - lo[i], abs(h[i] - c[i - 1]), abs(lo[i] - c[i - 1])) for i in range(1, len(c))]
    atr = _wilder(tr, 14)[-1]
    # ADX 14
    pdm = [max(h[i] - h[i - 1], 0) if h[i] - h[i - 1] > lo[i - 1] - lo[i] else 0 for i in range(1, len(c))]
    ndm = [max(lo[i - 1] - lo[i], 0) if lo[i - 1] - lo[i] > h[i] - h[i - 1] else 0 for i in range(1, len(c))]
    tr14, p14, n14 = _wilder(tr, 14), _wilder(pdm, 14), _wilder(ndm, 14)
    pdi = [100 * p / t if t else 0 for p, t in zip(p14, tr14)]
    ndi = [100 * n / t if t else 0 for n, t in zip(n14, tr14)]
    dx = [100 * abs(a - b) / (a + b) if a + b else 0 for a, b in zip(pdi, ndi)]
    adx = _wilder(dx, 14)[-1]
    # OBV: 20일 변화 방향과 60일 대비
    obv, o = [], 0.0
    for i in range(len(c)):
        if i:
            o += v[i] if c[i] > c[i - 1] else -v[i] if c[i] < c[i - 1] else 0
        obv.append(o)
    vol20 = sum(v[-21:-1]) / 20 if len(v) > 21 else None
    y = rows[-252:]
    hi = max(y, key=lambda r: r.get("h", r["c"]))
    lw = min(y, key=lambda r: r.get("l", r["c"]))
    return {
        "asof": rows[-1]["d"],
        "rsi14": r2(rsi, 1),
        "macd": {"line": r2(m[-1], 4), "signal": r2(sig[-1], 4), "hist": r2(hist[-1], 4), "last_cross": cross},
        "ma": ma,
        "bb20": {"upper": r2(up, 4), "lower": r2(dn, 4), "pct_b": r2((last - dn) / (up - dn) if up > dn else None, 2),
                 "width_pct": r2((up - dn) / mu * 100 if mu else None)},
        "atr14": r2(atr, 4), "atr14_pct": r2(atr / last * 100),
        "adx14": r2(adx, 1), "pdi14": r2(pdi[-1], 1), "ndi14": r2(ndi[-1], 1),
        "obv": {"chg20": "상승" if obv[-1] > obv[-21] else "하락", "chg60": "상승" if obv[-1] > obv[-61] else "하락"},
        "vol": {"last": r2(v[-1], 0), "avg20": r2(vol20, 0), "ratio": r2(v[-1] / vol20 if vol20 else None),
                "prev_date": rows[-2]["d"], "prev_ratio": r2(v[-2] / (sum(v[-22:-2]) / 20) if len(v) > 22 and sum(v[-22:-2]) else None),
                "note": "마지막 봉은 장중이면 거래량이 덜 쌓인 값"},
        "w52": {"high": r2(hi.get("h", hi["c"]), 4), "high_date": hi["d"], "low": r2(lw.get("l", lw["c"]), 4), "low_date": lw["d"],
                "from_high_pct": r2((last / hi.get("h", hi["c"]) - 1) * 100), "from_low_pct": r2((last / lw.get("l", lw["c"]) - 1) * 100)},
    }


def analyze(rows):
    closes = [r["c"] for r in rows]
    last, prev = rows[-1], rows[-2]
    ath_i = max(range(len(rows)), key=lambda i: rows[i]["c"])
    ma200 = sma(closes, 200)
    ma200_prev = sma(closes[:-1], 200)
    # 200일선 아래→위 회복한 가장 최근 날
    cross = None
    for k in range(len(rows) - 1, 200, -1):
        a = sum(closes[k - 200 + 1:k + 1]) / 200
        b = sum(closes[k - 200:k]) / 200
        if closes[k] > a and closes[k - 1] <= b:
            cross = rows[k]["d"]
            break
    me = month_end_closes(rows)
    cur_month = last["d"][:7]
    done = [x for x in me if x[0] != cur_month]  # 마감된 달
    def m10(series):
        if len(series) < 10:
            return None
        s = sum(c for _, _, c in series[-10:]) / 10
        m, d, c = series[-1]
        return {"month": m, "date": d, "close": round(c, 4), "sma10": round(s, 4),
                "above": c > s, "gap_pct": round((c / s - 1) * 100, 3)}
    return {
        "asof": last["d"],
        "last": round(last["c"], 4),
        "prev": round(prev["c"], 4),
        "chg_pct": round((last["c"] / prev["c"] - 1) * 100, 2),
        "ath": round(rows[ath_i]["c"], 4),
        "ath_date": rows[ath_i]["d"],
        "dd_pct": round((last["c"] / rows[ath_i]["c"] - 1) * 100, 2),
        "ma200": round(ma200, 4) if ma200 else None,
        "above_ma200": (last["c"] > ma200) if ma200 else None,
        "ma200_gap_pct": round((last["c"] / ma200 - 1) * 100, 2) if ma200 else None,
        "ma200_last_cross_up": cross,
        "m10_closed": m10(done),
        "m10_provisional": m10(me),
        "ftd": find_ftd(rows),
        "returns": period_returns(rows),
        "history_from": rows[0]["d"],
        "spark": [[r["d"], round(r["c"], 4)] for r in rows[-260:]],
        "tech": tech(rows),
    }


def _read_dir(name):
    d = os.path.join(ROOT, name)
    out = []
    if not os.path.isdir(d):
        return out
    for fn in sorted(os.listdir(d)):
        if not fn.endswith(".json"):
            continue
        try:
            it = json.load(open(os.path.join(d, fn), encoding="utf-8"))
            sym = str(it["symbol"]).strip().upper()
            if not sym or len(sym) > 20:
                raise ValueError("티커 형식")
            out.append((fn, sym, it))
        except Exception as e:
            print(f"ERR {name}/{fn} {e}", file=sys.stderr)
    return out


def _market(sym, it):
    m = (it.get("market") or "").upper()
    if sym.endswith(".KS"):
        return "KS"
    if sym.endswith(".KQ"):
        return "KQ"
    return m if m in ("KS", "KQ", "KR") else "US"


def load_list():
    """규칙용 목록(watchlist.json) + 내 종목(stocks/*.json) + 검색해서 추적하는 종목(track/*.json)."""
    wl = json.load(open(os.path.join(ROOT, "watchlist.json"), encoding="utf-8"))
    items = {it["symbol"]: dict(it) for it in wl["symbols"]}
    mine, track = [], []
    for folder, flag, lst in (("stocks", "mine", mine), ("track", "tracked", track)):
        for fn, sym, it in _read_dir(folder):
            mkt = _market(sym, it)
            if mkt == "KR" and "." not in sym:
                sym_key = sym  # 코스피/코스닥은 수집 때 .KS → .KQ 순서로 확인
            else:
                sym_key = sym
            base = items.get(sym_key, {})
            if folder == "track" and base.get("mine"):
                continue  # 이미 내 종목
            base.update({"symbol": sym_key, "label": it.get("label") or base.get("label"),
                         "kind": it.get("kind") or base.get("kind") or "stock", "market": mkt, flag: True})
            items[sym_key] = base
            lst.append({"symbol": sym_key, "file": fn, "label": base.get("label"), "market": mkt, "kind": base["kind"]})
    return list(items.values()), mine, track


def qual_index():
    """qual/*.json 요약 (최근 분석 목록용)."""
    out = []
    for fn, sym, it in _read_dir("qual"):
        bz = it.get("buffett") or {}
        out.append({"symbol": sym, "label": it.get("label") or sym, "asof": it.get("asof"),
                    "buffett_asof": bz.get("asof"), "by": it.get("by")})
    out.sort(key=lambda x: max(x.get("asof") or "", x.get("buffett_asof") or ""), reverse=True)
    return out


def fetch_rows(item):
    """KR(시장 미정)이면 .KS → .KQ 순서로 시도하고 찾은 티커를 돌려준다."""
    sym = item["symbol"]
    if item.get("source") == "upbit":
        return sym, upbit_daily(sym)
    if item.get("market") == "KR" and "." not in sym:
        last = None
        for suf in (".KS", ".KQ"):
            try:
                return sym + suf, yahoo_daily(sym + suf)
            except Exception as e:
                last = e
        raise RuntimeError(f"코스피·코스닥 모두 시세 없음: {last}")
    if item.get("market") in ("KS", "KQ") and "." not in sym:
        sym = sym + "." + item["market"]
    return sym, yahoo_daily(sym)


def main():
    items, mine, track = load_list()
    kst = datetime.now(timezone(timedelta(hours=9)))
    out = {"generated_at": kst.strftime("%Y-%m-%d %H:%M KST"), "symbols": {}, "mine": mine, "track": track, "errors": []}
    fnd = {"generated_at": out["generated_at"], "stocks": {}, "errors": []}
    resolved = {}
    for item in items:
        try:
            sym, (rows, meta) = fetch_rows(item)
            if len(rows) < (2 if item.get("kind") == "quote" else 30):  # 보유 평가용 시세는 신규 상장도 수집
                raise RuntimeError("데이터가 30일 미만")
            a = analyze(rows)
            a.update({"symbol": sym, "label": item.get("label") or meta["name"], "kind": item.get("kind"),
                      "currency": meta["currency"], "source": meta["source"], "mine": bool(item.get("mine")),
                      "tracked": bool(item.get("tracked")), "market": item.get("market"), "splits": meta.get("splits", [])})
            out["symbols"][sym] = a
            resolved[item["symbol"]] = sym
            print(f"ok {sym} {a['asof']} {a['last']}", file=sys.stderr)
        except Exception as e:
            out["errors"].append({"symbol": item["symbol"], "error": str(e)[:300]})
            print(f"ERR {item['symbol']} {e}", file=sys.stderr)
            continue
        if (item.get("mine") or item.get("tracked")) and item.get("kind") == "stock":
            fnd["stocks"][sym] = fund_one(dict(item, symbol=sym), rows, meta)
        time.sleep(0.3)
    for lst in (mine, track):  # 찾은 티커(.KS/.KQ)로 바꿔 둠
        for m in lst:
            m["symbol"] = resolved.get(m["symbol"], m["symbol"])
            if m["symbol"].endswith((".KS", ".KQ")):
                m["market"] = m["symbol"][-2:]
    try:
        fund.save_dart_cache()
    except Exception as e:
        print(f"DART 캐시 저장 실패: {e}", file=sys.stderr)
    out["qual"] = qual_index()
    path = os.path.join(ROOT, "data", "market.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(ROOT, "data", "fund.json"), "w", encoding="utf-8") as f:
        json.dump(fnd, f, ensure_ascii=False, separators=(",", ":"))
    if not out["symbols"]:
        sys.exit(1)


def fund_one(item, rows, meta):
    """한 종목의 재무 + 추정치. 실패한 부분은 errors에 남기고 나머지는 채운다."""
    sym = item["symbol"]
    res = {"symbol": sym, "errors": []}
    try:
        if item.get("market") in ("KR", "KS", "KQ") or sym.endswith((".KS", ".KQ")):
            res["fin"] = fund.fetch_dart(sym.split(".")[0], rows, meta.get("splits", []))
        else:
            res["fin"] = fund.fetch_sec(sym, rows, meta.get("splits", []))
        print(f"fund ok {sym} {res['fin'].get('ttm', {}).get('eps')}", file=sys.stderr)
    except Exception as e:
        res["errors"].append({"part": "재무", "error": str(e)[:300]})
        print(f"fund ERR {sym} {e}", file=sys.stderr)
    try:
        res["est"] = fund.yahoo_estimates(sym)
    except Exception as e:
        res["errors"].append({"part": "추정치", "error": str(e)[:300]})
        print(f"est ERR {sym} {e}", file=sys.stderr)
    return res


if __name__ == "__main__":
    main()
