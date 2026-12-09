"""검색용 종목 목록 (data/symbols.json). 7일에 한 번만 다시 만든다.
미국: SEC company_tickers.json (티커, 회사명) / 한국: DART corpCode (종목코드, 회사명)."""
import io, json, os, sys, time, zipfile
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
        return datetime.now(timezone.utc) - made < timedelta(days=MAX_AGE_DAYS) and d.get("us") and d.get("kr")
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
    if out["us"] or out["kr"]:
        with open(PATH, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
