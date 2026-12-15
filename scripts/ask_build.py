#!/usr/bin/env python3
"""이슈 대화를 Claude에게 줄 질문 문서로 정리한다.

사용: python3 scripts/ask_build.py <이슈 번호>  (GH_TOKEN, GITHUB_REPOSITORY 필요)
저장소 주인과 봇의 글만 넣는다. 다른 사람의 글은 넣지 않는다.
"""
import datetime
import json
import os
import re
import subprocess
import sys

BOT = "github-actions[bot]"


def gh(path):
    out = subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout
    return json.loads(out)


# 질문에 한글 이름으로 나오는 미국 종목
ALIAS = {"META": ("메타",), "NVDA": ("엔비디아",), "AAPL": ("애플",), "MSFT": ("마이크로소프트",), "GOOGL": ("구글", "알파벳"),
         "AMZN": ("아마존",), "TSLA": ("테슬라",), "AVGO": ("브로드컴",), "TSM": ("TSMC",), "AMD": ("AMD",)}


def repo_root():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def data_brief(root, text):
    """질문에 나온 종목의 시세·지표·재무만 간추린다. 큰 데이터 파일을 Claude가 통째로 읽지 않게."""
    try:
        m = json.load(open(os.path.join(root, "data", "market.json"), encoding="utf-8"))
        f = json.load(open(os.path.join(root, "data", "fund.json"), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return ""
    syms = m.get("symbols", {})
    low = text.lower()
    hit = []
    for k, a in syms.items():
        code = k.split(".")[0].lstrip("^")
        label = str(a.get("label") or "")
        if any(al in text for al in ALIAS.get(k, ())):
            hit.append(k)
            continue
        if (len(code) >= 2 and re.search(r"(?<![A-Za-z0-9])" + re.escape(code.lower()) + r"(?![A-Za-z0-9])", low)) or (label and label.lower() in low):
            hit.append(k)
    out = ["\n## 저장소 숫자 (질문에 나온 종목, data/market.json·data/fund.json에서 발췌)",
           f"시세 기준: {m.get('generated_at')}. 재무 기준: {f.get('generated_at')}."]
    idx = {k: {x: syms[k].get(x) for x in ("label", "last", "asof", "dd_pct", "ma200_gap_pct", "above_ma200")} for k in ("^GSPC", "^NDX", "^KS11", "KRW=X", "^TNX") if k in syms}
    out.append("지수 요약: " + json.dumps(idx, ensure_ascii=False))
    # 시세 목록에 아직 없는 새 종목: 제목의 6자리 코드나 (TICKER)
    for c in re.findall(r"(?<!\d)(\d{6})(?:\.(?:KS|KQ))?(?!\d)", text) + re.findall(r"\(([A-Z]{1,5})\)", text):
        if not any(k.split(".")[0] == c for k in hit):
            hit.append(c)
    for k in hit[:3]:
        a, fs = syms.get(k), f.get("stocks", {}).get(k)
        if not a or not (fs or {}).get("fin"):
            k, a2, fs2 = fetch_now(k)  # 재무 수집이 끝나기 전에 조사가 시작된 경우
            a, fs = a or a2, fs2 if (fs2 or {}).get("fin") else fs
        if a:
            a = {x: v for x, v in a.items() if x not in ("spark", "splits")}
            out.append(f"\n### {k} 시세·기술적 지표\n" + json.dumps(a, ensure_ascii=False))
        if fs:
            out.append(f"### {k} 재무 (DART·SEC 공시에서 수집, 출처: {(fs.get('fin') or {}).get('source', '미확인')})\n" + json.dumps(fs, ensure_ascii=False))
        else:
            out.append(f"### {k} 재무: 수집 실패. 웹에서 찾은 값만 쓰고 출처를 붙인다.")
        sr = screen_row(root, k)
        if sr:
            out.append(f"### {k} 발굴표 지표 (data/screen.json; inst=기관+외국인 {sr.get('instd')}일 순매수 거래량 대비 %, bavg/bworst=과거 약세장 평균·최악 하락률, rs=상대강도 순위)\n" + json.dumps(sr, ensure_ascii=False))
        base = k.split(".")[0]
        if re.fullmatch(r"\d{4}[0-9A-Z]{2}", base):
            out.append(kr_flow_brief(base))
            mf = market_flow_brief(root)
            if mf:
                out.append(mf)
    if not hit:
        out.append("질문에 나온 종목은 아직 수집 전이다. 숫자는 웹에서 찾고 출처를 붙인다.")
    out.append("위 숫자가 있으니 data/ 파일은 읽지 않는다.")
    return "\n".join(out)


def _num(x):
    try:
        return int(str(x or "0").replace(",", "").replace("+", ""))
    except ValueError:
        return 0


def naver(path):
    import urllib.request
    req = urllib.request.Request("https://m.stock.naver.com/api/stock/" + path, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8"))


def kr_flow_brief(code):
    """한국 종목 투자자별 수급(주 단위)과 최근 60일 가격 구조. 출처: 네이버 증권 모바일 API."""
    out = []
    try:
        t = naver(f"{code}/trend?pageSize=30")
        rows = [{"d": x["bizdate"], "close": _num(x["closePrice"]), "frg": _num(x["foreignerPureBuyQuant"]),
                 "inst": _num(x["organPureBuyQuant"]), "ind": _num(x["individualPureBuyQuant"]),
                 "hold": x.get("foreignerHoldRatio"), "vol": _num(x.get("accumulatedTradingVolume"))} for x in t]

        def run(key):  # 최근부터 같은 방향이 며칠 이어졌나 (+면 순매수 연속, -면 순매도 연속)
            n, sign = 0, 0
            for r in rows:
                v = 1 if r[key] > 0 else -1 if r[key] < 0 else 0
                if n == 0:
                    sign = v
                if v != sign or v == 0:
                    break
                n += 1
            return n * sign
        summ = {"days": len(rows), "last_date": rows[0]["d"] if rows else None}
        for k in ("frg", "inst", "ind"):
            summ[k] = {"5d": sum(r[k] for r in rows[:5]), "20d": sum(r[k] for r in rows[:20]), "30d": sum(r[k] for r in rows), "streak": run(k)}
        summ["frg_hold"] = {"now": rows[0]["hold"] if rows else None, "30d_ago": rows[-1]["hold"] if rows else None}
        out.append("### 종목 투자자별 순매수 (주 단위, 네이버 증권 m.stock.naver.com/api/stock/<코드>/trend, 당일분은 장 마감 후 반영)\n"
                   "요약(streak: +n = n일 연속 순매수, -n = n일 연속 순매도): " + json.dumps(summ, ensure_ascii=False)
                   + "\n최근 10일: " + json.dumps(rows[:10], ensure_ascii=False))
    except Exception as e:  # noqa: BLE001
        out.append(f"### 종목 수급: 수집 실패 ({e}). 웹에서 확인한 값만 쓰고 출처를 붙인다.")
    try:
        p = naver(f"{code}/price?pageSize=60&page=1")
        pr = [{"d": x["localTradedAt"][:10], "o": _num(x["openPrice"]), "h": _num(x["highPrice"]), "l": _num(x["lowPrice"]), "c": _num(x["closePrice"])} for x in p]
        lo = min(pr, key=lambda r: r["l"]); hi = max(pr, key=lambda r: r["h"])
        after = [r for r in pr if r["d"] > lo["d"]]
        rh = max(after, key=lambda r: r["h"]) if after else None
        sw = {"60d_low": lo, "60d_high": hi, "high_after_low": rh}
        if rh:
            rng = rh["h"] - lo["l"]
            sw["retrace_from_rebound_high"] = {"38.2%": round(rh["h"] - rng * 0.382), "50%": round(rh["h"] - rng * 0.5), "61.8%": round(rh["h"] - rng * 0.618)}
        out.append("### 최근 60거래일 가격 구조 (네이버 증권 일봉)\n" + json.dumps(sw, ensure_ascii=False)
                   + "\n최근 10일 일봉: " + json.dumps(pr[:10], ensure_ascii=False))
    except Exception as e:  # noqa: BLE001
        out.append(f"### 60일 가격 구조: 수집 실패 ({e})")
    try:
        c = naver(f"{code}/integration").get("consensusInfo")
        if c:
            out.append("### 증권사 컨센서스 (네이버 증권): " + json.dumps(c, ensure_ascii=False))
    except Exception:  # noqa: BLE001
        pass
    return "\n".join(out)


def screen_row(root, key):
    try:
        s = json.load(open(os.path.join(root, "data", "screen.json"), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    base = key.split(".")[0]
    for r in (s.get("kr") or []) + (s.get("us") or []):
        if str(r.get("c")) == base:
            return r
    return None


def market_flow_brief(root):
    try:
        f = json.load(open(os.path.join(root, "data", "flows.json"), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return ""
    k = f.get("KOSPI") or (f.get("markets") or {}).get("KOSPI") or []
    if isinstance(k, list) and k:
        return "### 코스피 투자자별 순매수 최근 10일 (억원, data/flows.json, 출처 네이버 증권): " + json.dumps(k[-10:], ensure_ascii=False)
    return ""


def fetch_now(sym):
    """저장소에 재무가 없는 종목을 이 자리에서 받는다 (DART 첫 수집은 몇 분 걸린다)."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    try:
        import fetch_market as fm
        base = sym.split(".")[0]
        item = {"symbol": sym if "." in sym else base, "kind": "stock",
                "market": "KR" if base.isdigit() or sym.endswith((".KS", ".KQ")) else "US"}
        if "." in sym:
            item["market"] = sym[-2:]
            item["symbol"] = base
        key, (rows, meta) = fm.fetch_rows(item)
        a = fm.analyze(rows)
        a.update({"symbol": key, "label": meta.get("name"), "currency": meta.get("currency"), "source": meta.get("source")})
        fs = fm.fund_one(dict(item, symbol=key), rows, meta)
        print(f"재무 즉시 수집 {key}: {'성공' if fs.get('fin') else fs.get('errors')}", file=sys.stderr)
        return key, a, fs
    except Exception as e:  # noqa: BLE001
        print(f"재무 즉시 수집 실패 {sym}: {e}", file=sys.stderr)
        return sym, None, None


def main():
    n = int(sys.argv[1])
    repo = os.environ["GITHUB_REPOSITORY"]
    owner = repo.split("/")[0]
    issue = gh(f"repos/{repo}/issues/{n}")
    comments = gh(f"repos/{repo}/issues/{n}/comments?per_page=100")
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "ask_guide.md"), encoding="utf-8") as f:
        guide = f.read()
    kst = datetime.datetime.utcnow() + datetime.timedelta(hours=9)
    parts = [guide, "\n---\n", f"오늘(KST): {kst:%Y-%m-%d %H:%M}", f"이슈 #{n} 대화 (위에서 아래로 시간순):\n"]
    if issue["user"]["login"] == owner:
        parts.append(f"[사용자] 제목: {issue['title']}\n{issue.get('body') or ''}\n")
    for c in comments:
        who = c["user"]["login"]
        if who == owner:
            parts.append(f"[사용자]\n{c['body']}\n")
        elif who == BOT:
            parts.append(f"[이전 답변]\n{c['body']}\n")
    parts.append(data_brief(repo_root(), "\n".join(parts[4:])))
    parts.append("\n마지막 [사용자] 글에 답하라. 종목 분석이면 보고서 전체를 report/<키>.md에 쓰고, 최종 응답에는 지침대로 3~6줄 요약만 쓴다. 일반 질문이면 최종 응답에 답 전체를 쓴다.")
    sys.stdout.write("\n".join(parts))


if __name__ == "__main__":
    main()
