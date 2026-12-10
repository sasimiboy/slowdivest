"""우리 규칙의 지수 신호를 과거 데이터로 검증 (data/backtest.json).
규칙 값은 app.js의 IDX·BTC와 같아야 한다. 규칙을 바꾸지 않는다: 12/31 점검용 근거 자료.
데이터: Yahoo Finance 일봉 종가(가격지수, 배당 제외)."""
import hashlib, json, os, sys, time
from datetime import datetime, timedelta, timezone
from urllib.request import Request, urlopen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "backtest.json")
MAX_AGE_DAYS = 6
IDX = {
    "sp500": {"sym": "^GSPC", "label": "S&P500", "t1": -20, "t2": -10, "t3": -20, "p2": "m10", "from": 1950, "bear_from": 1955, "wins": [1950, 1980, 2000, 2010]},
    "ndx": {"sym": "^NDX", "label": "나스닥100", "t1": -20, "t2": -10, "t3": -20, "p2": "m10", "from": 1986, "wins": [1990, 2000, 2010]},
    "kospi": {"sym": "^KS11", "label": "코스피", "t1": -40, "t2": -20, "t3": -35, "p2": "dd30", "from": 1997, "wins": [1998, 2005, 2010],
              # Yahoo 데이터는 1996-12부터라 그 전 고점(1994-11-08 1,138.75)을 시작 고점으로 넣는다
              "seed_ath": ("1994-11-08", 1138.75)},
}
BTC = {"sym": "BTC-USD", "label": "비트코인(달러)", "t2": -70}


def get(url):
    for i in range(3):
        try:
            with urlopen(Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=30) as r:
                return json.load(r)
        except Exception:
            if i == 2:
                raise
            time.sleep(2)


def load(sym):
    d = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym.replace('^', '%5E')}?period1=-1500000000&period2={int(time.time()) + 86400}&interval=1d")
    r = d["chart"]["result"][0]
    q = r["indicators"]["quote"][0]
    rows = []
    for t, c, l, v in zip(r["timestamp"], q["close"], q["low"], q["volume"]):
        if c is None:
            continue
        rows.append({"d": datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d"), "c": c, "l": l if l else c, "v": v or 0})
    # 같은 날짜 중복 제거(마지막 값)
    out = {}
    for x in rows:
        out[x["d"]] = x
    return [out[k] for k in sorted(out)]


def add_ma200(rows):
    s = 0.0
    for i, r in enumerate(rows):
        s += r["c"]
        if i >= 200:
            s -= rows[i - 200]["c"]
        r["ma"] = s / 200 if i >= 199 else None


def fwd(rows, i, n):
    return round((rows[i + n]["c"] / rows[i]["c"] - 1) * 100, 1) if i + n < len(rows) else None


def irr_monthly(flows, final):
    """flows: 매달 1씩 넣음(개수), final: 마지막 평가액 → 연 환산 수익률(%)."""
    n = flows
    def npv(r):
        return sum(-1 / (1 + r) ** i for i in range(n)) + final / (1 + r) ** (n - 1)
    lo, hi = -0.05, 0.05
    for _ in range(80):
        mid = (lo + hi) / 2
        if npv(mid) > 0:
            lo = mid
        else:
            hi = mid
    return round(((1 + mid) ** 12 - 1) * 100, 1)


# ---------------- 1. 월 적립 규칙 ----------------
def month_ends(rows):
    m = {}
    for i, r in enumerate(rows):
        m[r["d"][:7]] = i
    return [m[k] for k in sorted(m)]


def monthly(rows, R, start_year, end_i=None):
    me = month_ends(rows)
    if end_i is not None:
        me = [i for i in me if i <= end_i]
    ath, ath_i = R.get("seed_ath", (None, 0))[1] or 0, 0
    run_ath = []
    a = ath
    for r in rows:
        a = max(a, r["c"]); run_ath.append(a)
    sim = {"rule": [0.0, 0.0], "dca": 0.0}  # rule: [보유 단위, 현금]
    n = 0; cash_m = 0; streak = 0; max_streak = 0; worst = 0.0; worst_d = None; buys = 0
    for k, i in enumerate(me):
        if int(rows[i]["d"][:4]) < start_year or i == me[-1] and rows[i]["d"][:7] == datetime.now(timezone.utc).strftime("%Y-%m"):
            continue
        if R["p2"] == "m10":
            if k < 9:
                continue
            sma = sum(rows[j]["c"] for j in me[k - 9:k + 1]) / 10
            go = rows[i]["c"] > sma
        else:
            go = rows[i]["c"] / run_ath[i] - 1 <= -0.30
        n += 1
        px = rows[i]["c"]
        sim["dca"] += 1 / px
        u, c = sim["rule"]
        c += 1
        if go:
            u += c / px; c = 0; buys += 1; streak = 0
        else:
            cash_m += 1; streak += 1; max_streak = max(max_streak, streak)
        sim["rule"] = [u, c]
        val = u * px + c
        pl = val / n - 1
        if pl < worst:
            worst, worst_d = pl, rows[i]["d"]
    if n < 24:
        return None
    last = rows[me[-1]]["c"] if end_i is not None or rows[me[-1]]["d"][:7] != datetime.now(timezone.utc).strftime("%Y-%m") else rows[me[-2]]["c"]
    u, c = sim["rule"]
    rule_v, dca_v = u * last + c, sim["dca"] * last
    wins = None
    if end_i is None:
        # 끝 시점에 따라 결과가 달라지므로, 각 연말에서 끊어 봤을 때 규칙이 단순 적립을 앞선 해의 수를 센다
        ye = [i for k, i in enumerate(me[:-1]) if rows[i]["d"][5:7] == "12" and int(rows[i]["d"][:4]) >= start_year + 5]
        res = [monthly(rows, R, start_year, i) for i in ye]
        res = [x for x in res if x]
        wins = [sum(1 for x in res if x["rule_irr"] > x["dca_irr"] + 0.05), sum(1 for x in res if x["rule_irr"] < x["dca_irr"] - 0.05), len(res)]
    return {"start": start_year, "months": n, "wins": wins, "cash_share": round(cash_m / n * 100), "max_cash_months": max_streak,
            "cash_left": round(c / n * 100, 1),
            "rule_mult": round(rule_v / n, 2), "dca_mult": round(dca_v / n, 2),
            "rule_irr": irr_monthly(n, rule_v), "dca_irr": irr_monthly(n, dca_v),
            "rule_worst": round(worst * 100, 1), "rule_worst_d": worst_d}


# ---------------- 2. 급등일 규칙 ----------------
def surge(rows, start_year):
    xs = [(rows[i + 1]["c"] / rows[i]["c"] - 1) * 100 for i in range(1, len(rows) - 1)
          if int(rows[i]["d"][:4]) >= start_year and rows[i]["c"] / rows[i - 1]["c"] - 1 > 0.03]
    base = [(rows[i + 1]["c"] / rows[i]["c"] - 1) * 100 for i in range(1, len(rows) - 1) if int(rows[i]["d"][:4]) >= start_year]
    if not xs:
        return None
    return {"from": start_year, "n": len(xs), "next_avg": round(sum(xs) / len(xs), 2), "next_down": round(sum(1 for x in xs if x < 0) / len(xs) * 100),
            "base_avg": round(sum(base) / len(base), 3)}


# ---------------- 3. 하락장 1·2·3차 ----------------
def bear(rows, R, start_year):
    add_ma200(rows)
    eps = []
    ath = R.get("seed_ath", (None, 0))[1] or 0
    ep = None
    for i, r in enumerate(rows):
        c = r["c"]
        if ep is None:
            if c > ath:
                ath = c; ath_d = r["d"]
            if int(r["d"][:4]) >= start_year and c <= ath * (1 + R["t1"] / 100):
                ep = {"ath": round(ath, 2), "ath_d": ath_d if ath != (R.get("seed_ath", (None, 0))[1]) else R["seed_ath"][0],
                      "b": [{"k": 1, "d": r["d"], "p": round(c, 2), "i": i, "how": f"고점 대비 {R['t1']}%"}],
                      "low": c, "low_d": r["d"], "lowi": i, "d1": None, "cross": None}
            continue
        # 진행 중인 하락장
        if c > ep["ath"]:
            eps.append(ep); ep = None; ath = c; ath_d = r["d"]
            continue
        if r["l"] < ep["low"]:
            ep["low"], ep["low_d"], ep["lowi"], ep["d1"] = r["l"], r["d"], i, None
        prev = rows[i - 1]
        # FTD (fetch_market.find_ftd와 같은 정의): 최저점 뒤 첫 상승일=1일차, 1일차 저가를 깨면 다시, 4일차 이후 +1.25% & 거래량 증가
        ftd = False
        if ep["d1"] is None:
            if i > ep["lowi"] and c > prev["c"]:
                ep["d1"] = i
        else:
            if r["l"] < rows[ep["d1"]]["l"]:
                ep["d1"] = i if c > prev["c"] else None
            elif i - ep["d1"] + 1 >= 4 and c / prev["c"] - 1 >= 0.0125 and r["v"] > prev["v"] > 0:
                ftd = True
        if r["ma"] and prev.get("ma") and c > r["ma"] and prev["c"] <= prev["ma"]:
            ep["cross"] = r["d"]
        b1 = ep["b"][0]["p"]
        n = len(ep["b"])
        if n == 1:
            if c <= b1 * (1 + R["t2"] / 100):
                ep["b"].append({"k": 2, "d": r["d"], "p": round(c, 2), "i": i, "how": f"1차 대비 {R['t2']}%"})
            elif ftd:
                ep["b"].append({"k": 2, "d": r["d"], "p": round(c, 2), "i": i, "how": "FTD"})
        elif n == 2:
            if c <= b1 * (1 + R["t3"] / 100):
                ep["b"].append({"k": 3, "d": r["d"], "p": round(c, 2), "i": i, "how": f"1차 대비 {R['t3']}%"})
            elif r["ma"] and c > r["ma"] and ep["cross"] and ep["cross"] >= ep["b"][0]["d"]:
                ep["b"].append({"k": 3, "d": r["d"], "p": round(c, 2), "i": i, "how": "200일선 회복"})
    if ep:
        ep["open"] = True; eps.append(ep)
    out = []
    for e in eps:
        b1i = e["b"][0]["i"]
        bottom_i = min(range(b1i, len(rows) if e.get("open") else next((j for j in range(b1i, len(rows)) if rows[j]["c"] > e["ath"]), len(rows))), key=lambda j: rows[j]["c"])
        buys = [{"k": b["k"], "d": b["d"], "p": b["p"], "how": b["how"], "y1": fwd(rows, b["i"], 252), "y3": fwd(rows, b["i"], 756),
                 "now": round((rows[-1]["c"] / b["p"] - 1) * 100, 1)} for b in e["b"]]
        avg = len(buys) / sum(1 / b["p"] for b in buys)
        rec = next((rows[j]["d"] for j in range(b1i, len(rows)) if rows[j]["c"] > e["ath"]), None)
        out.append({"ath": e["ath"], "ath_d": e["ath_d"], "buys": buys, "avg": round(avg, 2),
                    "bottom": round(rows[bottom_i]["c"], 2), "bottom_d": rows[bottom_i]["d"],
                    "after1_dd": round((rows[bottom_i]["c"] / e["b"][0]["p"] - 1) * 100, 1),
                    "avg_vs_bottom": round((avg / rows[bottom_i]["c"] - 1) * 100, 1),
                    "recover_d": rec, "open": bool(e.get("open"))})
    return out


def btc_bear(rows):
    add_ma200(rows)
    eps, ath, ep = [], 0, None
    for i, r in enumerate(rows):
        c = r["c"]
        if ep is None:
            if c > ath:
                ath, ath_d = c, r["d"]
            if c <= ath * (1 + BTC["t2"] / 100):
                ep = {"ath": round(ath, 2), "ath_d": ath_d, "b": [{"k": 2, "d": r["d"], "p": round(c, 2), "i": i, "how": "고점 대비 −70%"}]}
            continue
        if c > ep["ath"]:
            eps.append(ep); ep = None; ath, ath_d = c, r["d"]
            continue
        if len(ep["b"]) == 1 and r["ma"] and c > r["ma"]:
            ep["b"].append({"k": 3, "d": r["d"], "p": round(c, 2), "i": i, "how": "200일선 위"})
    if ep:
        ep["open"] = True; eps.append(ep)
    return [{"ath": e["ath"], "ath_d": e["ath_d"], "open": bool(e.get("open")),
             "buys": [{"k": b["k"], "d": b["d"], "p": b["p"], "how": b["how"], "y1": fwd(rows, b["i"], 365), "y3": fwd(rows, b["i"], 365 * 3),
                       "now": round((rows[-1]["c"] / b["p"] - 1) * 100, 1)} for b in e["b"]]} for e in eps]


def baseline(rows, start_year):
    """아무 날에나 샀을 때 1년·3년 뒤 평균 수익률(비교 기준)."""
    idx = [i for i, r in enumerate(rows) if int(r["d"][:4]) >= start_year]
    y1 = [fwd(rows, i, 252) for i in idx if i + 252 < len(rows)]
    y3 = [fwd(rows, i, 756) for i in idx if i + 756 < len(rows)]
    return {"y1": round(sum(y1) / len(y1), 1), "y3": round(sum(y3) / len(y3), 1),
            "y1_up": round(sum(1 for x in y1 if x > 0) / len(y1) * 100)}


def main():
    me = hashlib.sha1(open(__file__, "rb").read()).hexdigest()[:10]
    try:
        old = json.load(open(OUT, encoding="utf-8"))
        made = datetime.fromisoformat(old["made"])
        if old.get("code") == me and datetime.now(timezone.utc) - made < timedelta(days=MAX_AGE_DAYS) and "--force" not in sys.argv:
            print("backtest: 최신", file=sys.stderr); return
    except Exception:
        pass
    out = {"made": datetime.now(timezone.utc).isoformat(timespec="seconds"), "code": me, "idx": {}}
    for key, R in IDX.items():
        rows = load(R["sym"])
        out["idx"][key] = {"label": R["label"], "data_from": rows[0]["d"], "data_to": rows[-1]["d"],
                           "rule": {k: R[k] for k in ("t1", "t2", "t3", "p2")},
                           "monthly": [x for x in (monthly(rows, R, y) for y in R["wins"]) if x],
                           "surge": surge(rows, R["from"]), "bear": bear(rows, R, R.get("bear_from", R["from"])),
                           "base": baseline(rows, R.get("bear_from", R["from"]))}
        time.sleep(0.5)
    rows = load(BTC["sym"])
    out["btc"] = {"label": BTC["label"], "data_from": rows[0]["d"], "bear": btc_bear(rows)}
    out["src"] = "Yahoo Finance 일봉 종가(가격지수, 배당 제외). 코스피 1996년 이전 고점은 1994-11-08 1,138.75를 넣음."
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("backtest: 저장", file=sys.stderr)


if __name__ == "__main__":
    main()
