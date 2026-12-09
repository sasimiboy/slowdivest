#!/usr/bin/env python3
"""시세를 받아 규칙 판정에 필요한 지표를 계산해 data/market.json에 저장한다.

데이터 출처: Yahoo Finance(주식·지수·ETF·환율), Upbit(BTC 원화).
표준 라이브러리만 사용. 개인정보를 요청에 넣지 않는다(User-Agent "Mozilla/5.0").
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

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
           + f"?period1=0&period2={now}&interval=1d&includePrePost=false")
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
    return rows, {"currency": meta.get("currency"), "name": meta.get("shortName") or meta.get("longName") or symbol,
                  "source": "Yahoo Finance"}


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
    return rows, {"currency": "KRW", "name": "비트코인 (업비트 원화)", "source": "Upbit"}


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
        "history_from": rows[0]["d"],
        "spark": [[r["d"], round(r["c"], 4)] for r in rows[-260:]],
    }


def main():
    wl = json.load(open(os.path.join(ROOT, "watchlist.json"), encoding="utf-8"))
    out = {"generated_at": datetime.now(timezone(timedelta(hours=9))).strftime("%Y-%m-%d %H:%M KST"),
           "symbols": {}, "errors": []}
    for item in wl["symbols"]:
        sym = item["symbol"]
        try:
            if item.get("source") == "upbit":
                rows, meta = upbit_daily(sym)
            else:
                rows, meta = yahoo_daily(sym)
            if len(rows) < 30:
                raise RuntimeError("데이터가 30일 미만")
            a = analyze(rows)
            a.update({"symbol": sym, "label": item.get("label") or meta["name"], "kind": item.get("kind"),
                      "currency": meta["currency"], "source": meta["source"]})
            out["symbols"][sym] = a
            print(f"ok {sym} {a['asof']} {a['last']}", file=sys.stderr)
        except Exception as e:
            out["errors"].append({"symbol": sym, "error": str(e)[:300]})
            print(f"ERR {sym} {e}", file=sys.stderr)
        time.sleep(0.3)
    path = os.path.join(ROOT, "data", "market.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    if not out["symbols"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
