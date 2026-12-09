#!/usr/bin/env python3
"""Claude가 바꾼 파일 가운데 반영할 것만 고른다.

허용: track/<코드>.json (정해진 4개 키), qual/<키>.json (JSON 객체, symbol 일치).
허용한 파일 경로를 한 줄에 하나씩 출력한다. 나머지는 경고만 남긴다.
"""
import json
import re
import subprocess
import sys

NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-]{0,14}\.json$")


def changed():
    out = subprocess.run(["git", "status", "--porcelain", "--untracked-files=all"], check=True, capture_output=True, text=True).stdout
    for line in out.splitlines():
        path = line[3:].strip().strip('"')
        if " -> " in path:
            path = path.split(" -> ")[-1]
        yield line[:2], path


def ok_track(path, d):
    if set(d) != {"symbol", "label", "market", "kind"}:
        return "키는 symbol, label, market, kind만"
    if d["market"] not in ("US", "KR", "KS", "KQ") or d["kind"] != "stock":
        return "market 또는 kind 값 오류"
    if not re.fullmatch(r"[A-Za-z0-9.\-]{1,15}", str(d["symbol"])) or len(str(d["label"])) > 40:
        return "symbol 또는 label 형식 오류"
    if path.split("/")[-1] != re.sub(r"[^A-Za-z0-9.\-]", "", str(d["symbol"])) + ".json":
        return "파일 이름과 symbol 불일치"
    return ""


def ok_qual(path, d):
    if not isinstance(d, dict) or "checks" not in d:
        return "checks 없음"
    if str(d.get("symbol", "")) + ".json" != path.split("/")[-1]:
        return "파일 이름과 symbol 불일치"
    for v in (d.get("src") or {}).values():
        if v.get("u") and not str(v["u"]).startswith("https://"):
            return "출처 URL은 https만"
    return ""


def main():
    keep = []
    for st, path in changed():
        top, _, name = path.partition("/")
        if top not in ("track", "qual") or "/" in name or not NAME.match(name) or "D" in st:
            print(f"반영 안 함: {path}", file=sys.stderr)
            continue
        try:
            with open(path, encoding="utf-8") as f:
                d = json.load(f)
        except Exception as e:  # noqa: BLE001
            print(f"반영 안 함(JSON 오류): {path} {e}", file=sys.stderr)
            continue
        why = ok_track(path, d) if top == "track" else ok_qual(path, d)
        if why:
            print(f"반영 안 함({why}): {path}", file=sys.stderr)
            continue
        keep.append(path)
    print("\n".join(keep))


if __name__ == "__main__":
    main()
