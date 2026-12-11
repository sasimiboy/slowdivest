"""구독 채널의 새 영상 목록을 data/youtube.json에 기록.

- 유튜브가 채널마다 공개하는 RSS(최근 15개)를 읽는다. API 키 불필요.
- 자막 수집 시험: 최근 3일 안에 올라온 일반 영상 중 아직 시험하지 않은 것을 한 번에 최대 3개 시도하고
  결과(ok/blocked/none)만 기록한다. 자막 원문은 공개 저장소에 저장하지 않는다.
"""
import json, os, sys, time, urllib.request, datetime as dt
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "youtube.json")
NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015", "m": "http://search.yahoo.com/mrss/"}
UA = {"User-Agent": "Mozilla/5.0"}
KEEP_DAYS = 30
TRY_DAYS, TRY_MAX = 3, 3


def rss(cid):
    req = urllib.request.Request(f"https://www.youtube.com/feeds/videos.xml?channel_id={cid}", headers=UA)
    with urllib.request.urlopen(req, timeout=20) as r:
        root = ET.fromstring(r.read())
    title = (root.findtext("a:title", "", NS) or "").strip()
    vids = []
    for e in root.findall("a:entry", NS):
        link = e.find("a:link", NS)
        href = link.get("href", "") if link is not None else ""
        st = e.find("m:group/m:community/m:statistics", NS)
        desc = (e.findtext("m:group/m:description", "", NS) or "").strip()
        vids.append({
            "id": e.findtext("yt:videoId", "", NS),
            "ch": cid,
            "t": (e.findtext("a:title", "", NS) or "").strip(),
            "at": e.findtext("a:published", "", NS),
            "views": int(st.get("views")) if st is not None and (st.get("views") or "").isdigit() else None,
            "shorts": "/shorts/" in href,
            "desc": desc[:300],
        })
    return title, vids


def try_transcript(vid):
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
    except Exception as e:
        return {"tr": "error", "err": "모듈 없음"}
    try:
        t = YouTubeTranscriptApi().fetch(vid, languages=["ko", "en"])
        return {"tr": "ok", "trlen": sum(len(s.text) for s in t.snippets)}
    except Exception as e:
        name = type(e).__name__
        msg = str(e)
        if name in ("TranscriptsDisabled", "NoTranscriptFound"):
            return {"tr": "none", "err": name}
        if name in ("RequestBlocked", "IpBlocked") or "sorry" in msg or "blocked" in msg.lower() or "429" in msg:
            return {"tr": "blocked", "err": name}
        return {"tr": "error", "err": name}


def main():
    cfg = json.load(open(os.path.join(ROOT, "youtube_channels.json"), encoding="utf-8"))
    try:
        prev = json.load(open(OUT, encoding="utf-8"))
    except Exception:
        prev = {}
    old = {v["id"]: v for v in prev.get("videos", [])}
    now = dt.datetime.now(dt.timezone.utc)
    chans, vids, errors = [], {}, []
    for c in cfg["channels"]:
        try:
            title, vs = rss(c["id"])
            chans.append({"id": c["id"], "name": c.get("name") or title, "title": title, "ok": True})
            for v in vs:
                o = old.get(v["id"], {})
                for k in ("tr", "trlen", "err", "trat"):
                    if k in o:
                        v[k] = o[k]
                vids[v["id"]] = v
        except Exception as e:
            chans.append({"id": c["id"], "name": c.get("name", c["id"]), "ok": False})
            errors.append(f"{c.get('name', c['id'])}: {type(e).__name__}")
            for v in old.values():  # 실패한 채널은 이전 목록 유지
                if v.get("ch") == c["id"]:
                    vids[v["id"]] = v
        time.sleep(0.5)

    def age_days(v):
        try:
            return (now - dt.datetime.fromisoformat(v["at"])).total_seconds() / 86400
        except Exception:
            return 999

    out = sorted((v for v in vids.values() if age_days(v) <= KEEP_DAYS), key=lambda v: v["at"], reverse=True)
    tried = 0
    if "--no-tr" not in sys.argv:
        for v in out:
            if tried >= TRY_MAX:
                break
            if v.get("shorts") or "tr" in v or age_days(v) > TRY_DAYS:
                continue
            v.update(try_transcript(v["id"]))
            v["trat"] = now.strftime("%Y-%m-%dT%H:%MZ")
            tried += 1
            time.sleep(2)
    cnt = {}
    for v in out:
        if "tr" in v:
            cnt[v["tr"]] = cnt.get(v["tr"], 0) + 1
    data = {"at": now.strftime("%Y-%m-%dT%H:%MZ"), "channels": chans, "videos": out, "trtest": cnt, "errors": errors}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"채널 {len(chans)} · 영상 {len(out)} · 자막 시험 {tried}건 {cnt} · 오류 {errors}")


if __name__ == "__main__":
    main()
