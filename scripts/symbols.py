"""검색용 종목 목록 (data/symbols.json). 7일에 한 번만 다시 만든다.
미국: SEC company_tickers.json (티커, 회사명) / 한국: DART corpCode (종목코드, 회사명)."""
import io, json, os, sys, time, zipfile
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fund  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(ROOT, "data", "symbols.json")
MAX_AGE_DAYS = 7


def fresh():
    try:
        d = json.load(open(PATH, encoding="utf-8"))
        made = datetime.fromisoformat(d["made"])
        return datetime.now(timezone.utc) - made < timedelta(days=MAX_AGE_DAYS) and d.get("us") and d.get("kr") and d.get("etf")
    except Exception:
        return False


def main():
    if fresh() and "--force" not in sys.argv:
        print("symbols: 최신 (7일 이내)", file=sys.stderr)
        return
    old = {}
    try:
        old = json.load(open(PATH, encoding="utf-8"))
    except Exception:
        pass
    out = {"made": datetime.now(timezone.utc).isoformat(timespec="seconds"), "us": old.get("us", []), "kr": old.get("kr", []),
           "src": {"us": "SEC company_tickers.json", "kr": "DART corpCode.xml"}}
    try:
        d = fund._get("https://www.sec.gov/files/company_tickers.json", fund.sec_headers())
        seen, us = set(), []
        for v in d.values():
            t = str(v.get("ticker", "")).upper()
            if t and t not in seen:
                seen.add(t)
                us.append([t, v.get("title", "")])
        out["us"] = us
        print(f"symbols: 미국 {len(us)}", file=sys.stderr)
    except Exception as e:
        print(f"symbols ERR 미국 {e}", file=sys.stderr)
    time.sleep(0.5)
    try:
        b = fund._get("https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=" + fund.dart_key(), raw=True)
        z = zipfile.ZipFile(io.BytesIO(b))
        root = ET.fromstring(z.read(z.namelist()[0]))
        kr = []
        for e in root.iter("list"):
            sc = (e.findtext("stock_code") or "").strip()
            if sc:
                kr.append([sc, (e.findtext("corp_name") or "").strip()])
        out["kr"] = sorted(kr)
        print(f"symbols: 한국 {len(kr)}", file=sys.stderr)
    except Exception as e:
        print(f"symbols ERR 한국 {e}", file=sys.stderr)
    # ETF·ETN: 회사 목록(SEC·DART)에는 없어서 따로 붙인다
    n_us = n_kr = 0
    try:
        txt = urlopen(Request("https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt", headers={"User-Agent": "Mozilla/5.0"}), timeout=30).read().decode("utf-8", "replace")
        lines = txt.splitlines()
        head = lines[0].split("|")
        iS, iN, iE, iT = head.index("Symbol"), head.index("Security Name"), head.index("ETF"), head.index("Test Issue")
        have = {t for t, _ in out["us"]}
        for ln in lines[1:]:
            f = ln.split("|")
            if len(f) <= max(iS, iN, iE, iT) or f[iE] != "Y" or f[iT] == "Y":
                continue
            t = f[iS].strip().upper().replace(".", "-")
            if t and t not in have:
                have.add(t); out["us"].append([t, f[iN].strip()[:80]]); n_us += 1
        print(f"symbols: 미국 ETF {n_us}", file=sys.stderr)
    except Exception as e:
        print(f"symbols ERR 미국 ETF {e}", file=sys.stderr)
    try:
        have = {c for c, _ in out["kr"]}
        for mkt in ("KOSPI", "KOSDAQ"):
            for page in range(1, 40):
                d = json.loads(urlopen(Request(f"https://m.stock.naver.com/api/stocks/marketValue/{mkt}?page={page}&pageSize=100", headers={"User-Agent": "Mozilla/5.0"}), timeout=20).read())
                st = d.get("stocks") or []
                for x in st:
                    if x.get("stockEndType") in ("etf", "etn") and x["itemCode"] not in have:
                        have.add(x["itemCode"]); out["kr"].append([x["itemCode"], x["stockName"]]); n_kr += 1
                if len(st) < 100:
                    break
                time.sleep(0.15)
        print(f"symbols: 한국 ETF·ETN {n_kr}", file=sys.stderr)
    except Exception as e:
        print(f"symbols ERR 한국 ETF {e}", file=sys.stderr)
    out["etf"] = {"us": n_us, "kr": n_kr}
    out["src"]["etf"] = "미국: Nasdaq Trader 상장 종목 목록(ETF 표시) · 한국: 네이버 증권 시가총액 목록(ETF·ETN)"
    if out["us"] or out["kr"]:
        with open(PATH, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
