#!/usr/bin/env python3
"""이슈 대화를 Claude에게 줄 질문 문서로 정리한다.

사용: python3 scripts/ask_build.py <이슈 번호>  (GH_TOKEN, GITHUB_REPOSITORY 필요)
저장소 주인과 봇의 글만 넣는다. 다른 사람의 글은 넣지 않는다.
"""
import datetime
import json
import os
import subprocess
import sys

BOT = "github-actions[bot]"


def gh(path):
    out = subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout
    return json.loads(out)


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
    parts.append("\n마지막 [사용자] 글에 답하라. 종목 분석이면 보고서 전체를 report/<키>.md에 쓰고, 최종 응답에는 지침대로 3~6줄 요약만 쓴다. 일반 질문이면 최종 응답에 답 전체를 쓴다.")
    sys.stdout.write("\n".join(parts))


if __name__ == "__main__":
    main()
