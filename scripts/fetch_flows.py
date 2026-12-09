"""코스피·코스닥 투자자별 순매수(외국인·기관·개인, 억원) 일별 수집 → data/flows.json

출처: 네이버 증권 모바일 API (m.stock.naver.com/api/index/<시장>/trend?bizdate=YYYYMMDD).
이미 받은 날짜는 다시 받지 않고, 최근 2영업일만 새로 받는다. 표준 라이브러리만 사용.
User-Agent는 "Mozilla/5.0", 개인정보 없음.
"""
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(ROOT, "data", "flows.json")
UA = {"User-Agent": "Mozilla/5.0"}
MARKETS = ("KOSPI", "KOSDAQ")
KEEP = 70  # 영업일


def num(s):
    s = str(s or "0").replace(",", "").replace("+", "").strip()
    try:
        return int(s)
    except ValueError:
        return 0


def get(mkt, d):
    url = f"https://m.stock.naver.com/api/index/{mkt}/trend?bizdate={d}"
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=15) as r:
        j = json.loads(r.read().decode("utf-8"))
    return {"date": f"{d[:4]}-{d[4:6]}-{d[6:]}", "ind": num(j.get("personalValue")),
            "frg": num(j.get("foreignValue")), "inst": num(j.get("institutionalValue"))}


def main():
    kst = datetime.now(timezone(timedelta(hours=9)))
    try:
        old = json.load(open(PATH, encoding="utf-8"))
    except Exception:
        old = {}
    out = {"generated_at": kst.strftime("%Y-%m-%d %H:%M KST"), "unit": "억원",
           "source": "네이버 증권 (투자자별 매매동향, 순매수)", "markets": {}, "errors": []}
    for mkt in MARKETS:
        have = {r["date"]: r for r in (old.get("markets", {}).get(mkt) or [])}
        rows, day, tries = [], kst.date(), 0
        recent = 0
        while len(rows) < KEEP and tries < KEEP * 2:
            tries += 1
            if day.weekday() < 5:
                key = day.isoformat()
                if key in have and recent >= 2:
                    rows.append(have[key])
                else:
                    try:
                        r = get(mkt, day.strftime("%Y%m%d"))
                        if r["ind"] or r["frg"] or r["inst"]:
                            rows.append(r)
                        time.sleep(0.15)
                    except Exception as e:
                        out["errors"].append({"market": mkt, "date": key, "error": str(e)[:200]})
                        if key in have:
                            rows.append(have[key])
                recent += 1
            day -= timedelta(days=1)
        rows.sort(key=lambda r: r["date"])
        out["markets"][mkt] = rows
        print(f"{mkt}: {len(rows)}일, 마지막 {rows[-1] if rows else None}", file=sys.stderr)
    if not any(out["markets"].values()):
        sys.exit(1)
    with open(PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
