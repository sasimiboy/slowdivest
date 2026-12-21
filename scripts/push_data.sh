#!/usr/bin/env bash
# data/ 변경을 커밋해 main에 올린다. 사용: scripts/push_data.sh "커밋 메시지"
set -u
if git diff --quiet -- data/ && [ -z "$(git ls-files --others --exclude-standard data/)" ]; then
  echo "변경 없음"; exit 0
fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add data/market.json $( [ -d data/ohlc ] && echo data/ohlc ) $(for f in data/fund.json data/symbols.json data/dart_cache.json data/flows.json data/screen.json data/screen_cache.json data/themes.json data/themes_cache.json data/paper_auto.json data/backtest.json; do [ -f "$f" ] && echo "$f"; done)
git commit -q -m "$1"
for i in 1 2 3; do
  git pull --rebase -X theirs origin "${GITHUB_REF_NAME}" && git push origin "HEAD:${GITHUB_REF_NAME}" && exit 0
  git rebase --abort 2>/dev/null || true
  sleep 5
done
exit 1
