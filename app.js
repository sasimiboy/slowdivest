'use strict';
{
// =====================================================================
// 관점은 서로 독립: 각 관점 함수는 공통 데이터(시세·재무·보유 내역·매수안 입력)만 읽고
// 다른 관점의 판정 결과는 읽지 않는다. 관점을 합친 점수는 만들지 않는다.
// =====================================================================

// ---------- 우리 규칙 상수 (투자 원칙 P1–P9, 2026-12-01 기준) ----------
const IDX = {
  sp500: {sym: '^GSPC', label: 'S&P500', t1: -20, t2: -10, t3: -20, p2: 'm10'},
  ndx:   {sym: '^NDX',  label: '나스닥100', t1: -20, t1note: '1차 기준은 원칙에 S&P500(−20%)만 적혀 있어 같은 값을 참고로 씀', t2: -10, t3: -20, p2: 'm10'},
  kospi: {sym: '^KS11', label: '코스피', t1: -40, t2: -20, t3: -35, p2: 'dd30'},
};
const BTC = {sym: 'KRW-BTC', cap: 7, t2: -70};
const TYPES = {
  idx_sp:    {l: 'S&P500 지수형', eq: 1, idx: 'sp500'},
  idx_ndx:   {l: '나스닥100 지수형', eq: 1, idx: 'ndx'},
  idx_kospi: {l: '코스피200 지수형', eq: 1, idx: 'kospi'},
  mix50:     {l: '주식·채권 혼합50', eq: 0.5},
  stock:     {l: '개별주', eq: 1, sat: 1},
  theme:     {l: '테마·섹터 ETF', eq: 1, sat: 1},
  lev:       {l: '레버리지·인버스', eq: 1, sat: 1, lev: 1},
  btc:       {l: '비트코인', eq: 0, np: 1},
  alt:       {l: '알트코인 (이더리움 등)', eq: 0, np: 1},
  gold:      {l: '금·원자재', eq: 0, np: 1},
  bond:      {l: '채권', eq: 0},
  cash:      {l: '현금·예수금', eq: 0},
};
const isIdx = t => t === 'idx_sp' || t === 'idx_ndx' || t === 'idx_kospi';
const TRACK2TYPE = {sp500: 'idx_sp', ndx: 'idx_ndx', kospi: 'idx_kospi'};
const WL_TRACK = {'069500.KS': 'kospi', '360750.KS': 'sp500', '133690.KS': 'ndx', 'SPY': 'sp500', 'QQQ': 'ndx'};

// 저장소 (사이트 주소에서 추정, 실패하면 기본값)
const REPO = (() => {
  const h = location.hostname, seg = location.pathname.split('/').filter(Boolean)[0];
  if (h.endsWith('.github.io') && seg) return h.split('.')[0] + '/' + seg;
  return 'sasimiboy/slowdivest';
})();

// ---------- 유틸 ----------
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const won = n => Math.round(n).toLocaleString('ko-KR') + '원';
const num = (n, d = 2) => Number(n).toLocaleString('ko-KR', {maximumFractionDigits: d});
const pct = (n, d = 1) => (n > 0 ? '+' : '') + Number(n).toFixed(d) + '%';
const fin = v => v !== null && v !== undefined && isFinite(v);
const store = {
  get(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return false; } if (k === 'sd.holds' || k === 'sd.holds2' || k === 'sd.herplan' || k === 'sd.tr' || k === 'sd.trdone' || k === 'sd.paper' || k === 'sd.pfs' || k === 'sd.ghtok') { try { Vault.dirty(); } catch (e) {} } return true; },
};
// ---------- GitHub 연결 (토큰은 이 브라우저에만 저장) ----------
const GH = {
  tok: () => store.get('sd.ghtok', ''),
  ok: () => !!store.get('sd.ghok', false) && !!GH.tok(),
  async api(path, opt = {}) {
    const h = {Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'};
    const t = GH.tok(); if (t && opt.auth !== false) h.Authorization = 'Bearer ' + t;
    if (opt.body) h['Content-Type'] = 'application/json';
    const r = await fetch('https://api.github.com/' + path, {method: opt.method || 'GET', headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined, cache: 'no-store'});
    if (!r.ok) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; }
    return r.status === 204 ? null : r.json();
  },
  async sha(path) { try { return (await GH.api(`repos/${REPO}/contents/${path}`)).sha; } catch (e) { if (e.status === 404) return null; throw e; } },
  async put(path, obj, msg) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj) + '\n');
    const content = btoa(Array.from(bytes, c => String.fromCharCode(c)).join(''));
    const sha = await GH.sha(path);
    return GH.api(`repos/${REPO}/contents/${path}`, {method: 'PUT', body: {message: msg, content, ...(sha ? {sha} : {})}});
  },
  async del(path, msg) {
    const sha = await GH.sha(path); if (!sha) return null;
    return GH.api(`repos/${REPO}/contents/${path}`, {method: 'DELETE', body: {message: msg, sha}});
  },
};
const ghErr = e => !e.status && /fetch|Load failed|NetworkError/i.test(e.message || '') ? 'GitHub 서버에 닿지 못했습니다. 회사·공용 와이파이가 막고 있을 수 있으니 모바일 데이터로 바꿔 다시 해 보세요.' : e.status === 401 ? '토큰이 틀렸거나 만료됐습니다. 오른쪽 위 설정에서 다시 넣으세요.' : e.status === 403 || e.status === 404 ? '토큰 권한이 부족합니다(Contents·Issues 쓰기 필요).' : e.status === 422 ? 'GitHub가 요청을 거부했습니다(이미 있는 파일 등).' : '연결 실패: ' + (e.message || e);
const TAG = {ok: '통과', bad: '위반', warn: '주의', na: '해당 없음', un: '미확인'};
const tag = s => `<span class="tag ${s}">${TAG[s]}</span>`;
const row = (s, title, detail) => `<div class="r">${tag(s)}<div><b>${esc(title)}</b>${detail ? `<span class="d">${esc(detail)}</span>` : ''}</div></div>`;
const info = (k, v, d) => `<div class="r info"><span class="k">${esc(k)}</span><div><b>${esc(v)}</b>${d ? `<span class="d">${esc(d)}</span>` : ''}</div></div>`;
const tally = list => { const c = list.filter(x => x.s !== 'na'); return {ok: c.filter(x => x.s === 'ok').length, n: c.length}; };
const scoreBox = (cls, label, big, foot) => `<div class="score ${cls}"><span>${esc(label)}</span><b>${esc(big)}</b><span>${esc(foot)}</span></div>`;
const tallyTxt = t => t.n ? `${t.ok} / ${t.n}` : '—';
function money(v, cur) {
  if (!fin(v)) return '—';
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  if (cur === 'USD') return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : `${s}$${num(a)}`;
  if (cur === 'KRW') return a >= 1e12 ? `${s}${(a / 1e12).toFixed(2)}조원` : a >= 1e8 ? `${s}${num(a / 1e8, 0)}억원` : `${s}${num(a, 0)}원`;
  return s + num(a);
}
const eps = (v, cur) => !fin(v) ? '—' : cur === 'KRW' ? num(v, 0) + '원' : (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(2);
const px = (v, cur) => !fin(v) ? '—' : cur === 'KRW' ? won(v) : cur === 'USD' ? '$' + num(v) : num(v);
function monthsBetween(a, b) { const d1 = new Date(a), d2 = new Date(b); return Math.round((d2 - d1) / (1000 * 3600 * 24 * 30.44)); }

// ---------- 상태 ----------
let M = null, F = null, FL = null;
let holds = store.get('sd.holds', []);
// 그분 자산: 따로 저장(sd.holds2). 규칙 점검·신호는 내 자산(holds)만 쓴다
let holds2 = store.get('sd.holds2', []);
let who = store.get('sd.who', 'me') === 'her' ? 'her' : 'me';
const HL = () => who === 'her' ? holds2 : holds;
const setHL = a => { if (who === 'her') holds2 = a; else holds = a; };
const HKEY = () => who === 'her' ? 'sd.holds2' : 'sd.holds';
let tr = store.get('sd.tr', {});
// 2·3차를 이미 샀다고 표시한 것 (1차 기록 날짜가 바뀌면 무효). 이 기기에만 저장
let trDone = store.get('sd.trdone', {});
const stageDone = (key, n) => { const T = tr[key], d = trDone[key]; return !!(T && d && d.base === (T.date || '') && d['s' + n]); };
function markStage(key, n, on) {
  const T = tr[key] || {}, d = trDone[key] && trDone[key].base === (T.date || '') ? trDone[key] : {base: T.date || ''};
  if (on) d['s' + n] = new Date().toISOString().slice(0, 10); else delete d['s' + n];
  trDone[key] = d; store.set('sd.trdone', trDone);
}
const DRAFT0 = {pick: '', type: 'idx_sp', amt: 500000, why: 'monthly', theme: '', sidecar: false, event: true, cyclical: false, reason: false, hold10: true, forecast: false, sellwin: false};
let draft = Object.assign({}, DRAFT0, store.get('sd.draft', {}));
const mk = sym => M && M.symbols ? M.symbols[sym] : null;
const mineList = () => (M && Array.isArray(M.mine) ? M.mine : []).map(x => typeof x === 'string' ? {symbol: x} : x);
const trackList = () => (M && Array.isArray(M.track) ? M.track : []);
// 개별주 전체 (내 종목 + 대시보드에서 추적 요청한 종목)
const stockList = () => mineList().filter(m => m.kind === 'stock').map(m => ({...m, own: 'mine'}))
  .concat(trackList().filter(m => m.kind === 'stock').map(m => ({...m, own: 'track'})));
const fundOf = sym => F && F.stocks ? F.stocks[sym] || null : null;
const TODAY = () => new Date(new Date().toLocaleString('en-US', {timeZone: 'Asia/Seoul'}));
function daysAgo(d) { if (!d) return null; return Math.max(0, Math.floor((TODAY() - new Date(d + 'T00:00:00')) / 864e5)); }
const agoTxt = d => { const n = daysAgo(d); return n == null ? '—' : n === 0 ? '오늘' : n + '일 전'; };
function stockOptions(list, sel) {
  if (!list.length) return '<option value="">개별주 없음</option>';
  const g = (own, l) => { const x = list.filter(m => m.own === own); return x.length ? `<optgroup label="${l}">${x.map(m => `<option value="${esc(m.symbol)}"${m.symbol === sel ? ' selected' : ''}>${esc(m.label || m.symbol)} (${esc(m.symbol)})</option>`).join('')}</optgroup>` : ''; };
  return g('mine', '내 종목') + g('track', '추적 종목');
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {
    const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; } ta.remove(); return ok;
  }
}

// ---------- 라우팅 ----------
const VIEWS = ['home', 'stock', 'mine', 'rules', 'read', 'find', 'paper'];
const OLD = {market: 'home', signals: 'rules', portfolio: 'mine', check: 'rules', compare: 'rules', ours: 'rules', buffett: 'stock', judge: 'stock', gpt: 'stock'};
let view = 'home';
const curView = () => view;
function route() {
  let h = (location.hash || '#home').slice(1);
  if (!VIEWS.includes(h)) h = OLD[h] || 'home';
  view = h;
  VIEWS.forEach(id => { document.getElementById(id).hidden = id !== h; });
  $$('#tabs a').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + h));
  if (typeof mountBuy === 'function') mountBuy();
  if ((h === 'find' || h === 'paper') && typeof renderFind === 'function') renderFind();
  if (h === 'read' && typeof renderRead === 'function') { renderRead(); if (READ_OPEN) return; }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------- 데이터 ----------
async function getJSON(path) {
  const r = await fetch(path + '?t=' + Date.now(), {cache: 'no-store'});
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
async function load() {
  try { M = await getJSON('data/market.json'); } catch (e) { M = null; }
  try { F = await getJSON('data/fund.json'); } catch (e) { F = null; }
  try { FL = await getJSON('data/flows.json'); } catch (e) { FL = null; }
  await loadLive();
  syncHoldValues();
  renderAll();
  liveRefresh();
}
// 페이지를 열어 둔 동안 5분마다 현재가만 다시 받아 자산 화면을 갱신
setInterval(async () => { if (document.hidden || !M) return; await loadLive(); syncHoldValues(); if (curView() === 'mine') renderHolds(); liveRefresh(); }, 300000);
// 다른 앱에 갔다가 돌아왔을 때도 같은 기준으로 확인
document.addEventListener('visibilitychange', () => { if (!document.hidden && M) liveRefresh(); });
function renderAll() {
  renderHome(); renderStocks(); renderHolds();
  renderOurs(); renderBuffett();
  renderBuyForms(); renderBuy(); renderStock();
  if (curView() === 'find' || curView() === 'paper') renderFind();
}

// ---------- 차트 ----------
function spark(a, lines) {
  const pts = a.spark || [];
  if (pts.length < 2) return '';
  const vals = pts.map(p => p[1]).concat(lines.map(l => l.v));
  const lo = Math.min(...vals), hi = Math.max(...vals), W = 300, H = 70, pad = 4;
  const x = i => pad + i / (pts.length - 1) * (W - pad * 2);
  const y = v => H - pad - (v - lo) / (hi - lo || 1) * (H - pad * 2);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p[1]).toFixed(1)).join('');
  const ls = lines.map(l => `<line x1="${pad}" x2="${W - pad}" y1="${y(l.v)}" y2="${y(l.v)}" stroke="${l.c}" stroke-dasharray="4 3" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join('');
  return `<div class="spark"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="최근 1년 종가">${ls}<path d="${d}" fill="none" stroke="var(--c, var(--ink))" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg></div>`;
}
function card(title, a, body, lines, cur) {
  if (!a) return `<article class="card"><h3>${esc(title)}</h3><p class="sub">시세 없음</p></article>`;
  const cls = 'pc ' + (a.chg_pct > 0 ? 'up' : a.chg_pct < 0 ? 'dn' : '');
  return `<article class="card"><h3>${esc(title)}<small>${esc(a.asof)}</small></h3>
    <div class="px">${px(a.last, cur)}</div><div class="chg ${cls}">${pct(a.chg_pct, 2)} · 고점 대비 ${pct(a.dd_pct)}</div>
    ${spark(a, lines || [])}<div class="rows">${body}</div></article>`;
}

// =====================================================================
// 시세 (판정 없음)
// =====================================================================
function mktBody(a) {
  const rets = (a.returns || []).map(r => `<span class="chip"><b>${esc(r.label)}</b> ${pct(r.pct, 2)}<i>${esc(r.base_date)} 대비</i></span>`).join('');
  return info('고점', `${num(a.ath)} (${a.ath_date})`) + (fin(a.ma200) ? info('200일선', `${num(a.ma200)} · 현재 ${pct(a.ma200_gap_pct)}`) : '') + (rets ? `<div class="chips">${rets}</div>` : '');
}
function renderMarket() {
  if (!$('#mkIdx')) return;
  $('#mkMeta').textContent = M ? `시세 기준 ${M.generated_at} 수집 · 출처 Yahoo Finance, Upbit` + (M.errors && M.errors.length ? ` · 수집 실패 ${M.errors.map(e => e.symbol).join(', ')}` : '') : '시세 파일을 불러오지 못했습니다.';
  if (!M) { $('#mkIdx').innerHTML = ''; $('#mkMine').innerHTML = ''; return; }
  const base = ['^GSPC', '^NDX', '^KS11', 'KRW-BTC', 'KRW=X'];
  $('#mkIdx').innerHTML = base.map(s => { const a = mk(s); return a ? card(a.label, a, mktBody(a), [], s === 'KRW-BTC' ? 'KRW' : null) : ''; }).join('');
  const ml = mineList();
  $('#mkMine').innerHTML = ml.length ? ml.map(m => { const a = mk(m.symbol); return card(m.label || m.symbol, a, a ? mktBody(a) : '', [], a && a.currency); }).join('') : '<p class="sub">종목 검색에서 고르세요.</p>';
}

// =====================================================================
// 내 종목: 목록 관리 (GitHub 파일) + 보유 내역
// =====================================================================
function renderStocks() {
  const ml = mineList();
  const head = '<thead><tr><th>티커</th><th>이름</th><th>시장</th><th>종류</th><th class="n">현재가</th><th>시세</th><th>재무</th><th></th></tr></thead>';
  const body = ml.length ? ml.map(m => {
    const a = mk(m.symbol), f = F && F.stocks ? F.stocks[m.symbol] : null;
    const finOk = f && f.fin && f.fin.ttm && f.fin.ttm.eps;
    const finTxt = m.kind !== 'stock' ? '해당 없음' : !f ? '대기' : finOk ? '수집됨' : '실패';
    const del = !m.file ? '' : GH.ok() ? `<button class="sm" data-delstock="${esc(m.file)}">삭제</button>` : `<a class="btn sm" target="_blank" rel="noopener" href="https://github.com/${REPO}/delete/main/stocks/${encodeURIComponent(m.file)}">GitHub에서 삭제</a>`;
    return `<tr><td>${esc(m.symbol)}</td><td>${esc(m.label || '')}</td><td>${esc(m.market || '')}</td><td>${m.kind === 'etf' ? 'ETF' : '개별주'}</td><td class="n">${a ? px(a.last, a.currency) + `<br><span class="sub">${esc(a.asof)}</span>` : '—'}</td><td>${a ? '수집됨' : '실패'}</td><td>${finTxt}</td><td>${del}</td></tr>`;
  }).join('') : '<tr class="empty"><td colspan="8">등록된 종목 없음</td></tr>';
  $('#stockTable').innerHTML = head + '<tbody>' + body + '</tbody>';
  stockPreview();
}
function stockPreview() {
  const raw = $('#s_tic').value.trim().toUpperCase(), mkt = $('#s_mkt').value, name = $('#s_name').value.trim(), kind = $('#s_kind').value;
  const go = $('#s_go');
  let err = '', sym = '';
  if (!raw) err = '티커를 넣으세요.';
  else if (mkt === 'US' && !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(raw)) err = '미국 티커는 영문으로 시작합니다. 예: META, BRK-B';
  else if (mkt !== 'US' && !/^[0-9A-Z]{6}$/.test(raw)) err = '한국 종목코드는 6자리입니다. 예: 005930';
  else sym = mkt === 'US' ? raw : `${raw}.${mkt}`;
  if (sym && mineList().some(m => m.symbol === sym)) err = `${sym}은(는) 이미 목록에 있습니다.`;
  if (err) { $('#s_preview').textContent = err; go.setAttribute('aria-disabled', 'true'); go.removeAttribute('href'); return; }
  const body = JSON.stringify({symbol: sym, label: name || sym, market: mkt === 'US' ? 'US' : 'KR', kind}, null, 0) + '\n';
  const file = sym + '.json';
  go.href = `https://github.com/${REPO}/new/main/stocks?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(body)}`;
  go.textContent = GH.ok() ? '추가하기' : 'GitHub에서 추가하기';
  go.dataset.file = file; go.dataset.body = body;
  go.removeAttribute('aria-disabled');
  $('#s_preview').textContent = `저장될 파일: stocks/${file} · 내용 ${body.trim()}`;
}
['#s_tic', '#s_mkt', '#s_name', '#s_kind'].forEach(s => $(s).addEventListener('input', stockPreview));
$('#s_go').addEventListener('click', async e => {
  const go = $('#s_go');
  if (go.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
  if (!GH.ok()) return;
  e.preventDefault();
  go.setAttribute('aria-disabled', 'true');
  try {
    await GH.put('stocks/' + go.dataset.file, JSON.parse(go.dataset.body), `종목 추가: ${go.dataset.file}`);
    $('#s_preview').textContent = `stocks/${go.dataset.file}를 추가했습니다. 1~2분 뒤 시세, 몇 분 더 지나면 재무가 붙습니다.`;
  } catch (err) { $('#s_preview').textContent = ghErr(err); go.removeAttribute('aria-disabled'); }
});
$('#stockTable').addEventListener('click', async e => {
  const b = e.target.closest('[data-delstock]'); if (!b) return;
  if (!confirm(`stocks/${b.dataset.delstock} 를 지울까요? 보유 내역(금액)은 그대로입니다.`)) return;
  b.disabled = true;
  try { await GH.del('stocks/' + b.dataset.delstock, `종목 삭제: ${b.dataset.delstock}`); b.textContent = '삭제됨'; }
  catch (err) { b.disabled = false; alert(ghErr(err)); }
});

const ACCT_ORDER = ['IRP', '연금저축', 'ISA', '일반', '해외직투', '코인'];
const ACCT_NOTE = {예수금: '모든 계좌의 현금을 한곳에 모음', IRP: '퇴직연금', 연금저축: '연금저축·개인연금', ISA: '절세 계좌', 일반: '국내 일반 계좌', 해외직투: '미국 주식', 코인: '업비트'};
const TYPE_TAG = {idx_sp: ['S&P500', 'idx'], idx_ndx: ['나스닥100', 'idx'], idx_kospi: ['코스피200', 'idx'], mix50: ['주식·채권 50', 'idx'], stock: ['개별주', 'sat'], theme: ['테마', 'sat'], lev: ['레버리지', 'lev'], btc: ['비트코인', 'alt'], alt: ['알트코인', 'alt'], gold: ['금', 'alt'], bond: ['채권', 'safe'], cash: ['현금', 'safe']};
// 이름 뒤 괄호에 계좌가 적혀 있으면 계좌별로 묶을 때는 뺀다
const holdLabel = h => String(h.name).replace(/\s*\(([^)]*(토스|ISA|연금|IRP|미래에셋|삼성|하나|카카오페이|KB|업비트|키움)[^)]*)\)\s*$/, '');
const holdWhere = h => { const m = String(h.name).match(/\s*\(([^)]*(토스|ISA|연금|IRP|미래에셋|삼성|하나|카카오페이|KB|업비트|키움)[^)]*)\)\s*$/); return m && m[1] !== h.account ? m[1] : ''; };
// 수량·평균단가가 있으면 시세로 평가액과 손익을 계산한다. 달러 종목 손익률은 달러 기준(환율 효과 제외)
// 장중 시세: data/live.json(사이트를 열 때 10분 넘었으면 요청 + Actions 예약 실행) + 업비트(브라우저에서 직접). 일봉(market.json)보다 새것이면 덮어쓴다
let LV = {}, LVat = '', LVP = {};  // LVP: 모의투자 종목 현재가 ('KR:005930' 형식, live.json의 pq)
function qt(sym) {
  const a = M && M.symbols && M.symbols[sym], l = LV[sym];
  if (l && fin(l.p) && (!a || (l.t || '').slice(0, 10) >= (a.asof || ''))) return {last: l.p, chg: l.chg, asof: (l.t || '').slice(0, 10), t: l.t, st: l.st, tz: l.tz || '', src: l.src, currency: a ? a.currency : (sym.startsWith('KRW-') ? 'KRW' : '')};
  return a ? {last: a.last, chg: a.chg_pct, asof: a.asof, t: a.asof, st: 'CLOSE', tz: '', src: 'day', currency: a.currency} : null;
}
// live.json 읽기: 토큰이 있으면 GitHub API(캐시 없음), 없으면 raw(최대 5분 캐시)
async function liveFile() {
  try {
    const t = GH.tok();
    const r = t ? await fetch(`https://api.github.com/repos/${REPO}/contents/data/live.json?t=${Date.now()}`, {headers: {Accept: 'application/vnd.github.raw+json', Authorization: 'Bearer ' + t}, cache: 'no-store'})
      : await fetch(`https://raw.githubusercontent.com/${REPO}/main/data/live.json?t=${Date.now()}`, {cache: 'no-store'});
    if (r.ok) return await r.json();
  } catch (e) {}
  return null;
}
// 사이트를 열 때 장중인데 현재가가 10분보다 오래됐으면 Actions에 바로 수집을 요청한다 (예약 실행은 GitHub 사정으로 몇 시간씩 밀림)
const kstNow = () => new Date(Date.now() + 9 * 3600e3);
function liveWindow() {
  const k = kstNow(), d = k.getUTCDay(), m = k.getUTCHours() * 60 + k.getUTCMinutes();
  const kr = d >= 1 && d <= 5 && m >= 8 * 60 + 50 && m <= 15 * 60 + 40;
  const us = (d >= 1 && d <= 5 && m >= 22 * 60) || (d >= 2 && d <= 6 && m <= 7 * 60);
  return kr || us;
}
const liveAge = () => { if (!LVat) return 1e9; const t = Date.parse(LVat.replace(' ', 'T').slice(0, 16) + ':00+09:00'); return isFinite(t) ? (Date.now() - t) / 60000 : 1e9; };
let livePoll = null, liveWait = false;
function renderHomeMeta() {
  const el = $('#homeMeta'); if (!el) return;
  el.textContent = M ? `현재가 ${LVat ? LVat.slice(5) : '—'} ${liveWait ? '기준 · 지금 새로 받는 중' : '(장중엔 열어 둔 동안 5분마다 새로 받음)'} · 지표·재무 ${String(M.generated_at).slice(5, 16)} (하루 두 번)` : '데이터를 불러오는 중…';
}
// 모의투자에서 보유 중인 종목 (청산·가격 대기 제외). 수집 스크립트가 형식을 다시 검사한다
function paperSyms() {
  try { return [...new Set(paper().filter(p => !p.xd && p.c).map(p => (p.mkt === 'US' ? 'US:' : 'KR:') + String(p.c).toUpperCase()))].slice(0, 80); } catch (e) { return []; }
}
async function liveRefresh(force) {
  if (!GH.tok() || livePoll) return;
  const ps = paperSyms(), missing = ps.some(k => !LVP[k]);
  if (!force && !missing && (!liveWindow() || liveAge() < 4)) return;  // 처음 담은 종목은 장 밖이어도 한 번 받음
  const last = store.get('sd.livereq', 0);
  if (!force && Date.now() - last < 3 * 60000) return;
  try { await GH.api(`repos/${REPO}/dispatches`, {method: 'POST', body: {event_type: 'live', client_payload: {syms: ps.join(',')}}}); } catch (e) { return; }
  try { localStorage.setItem('sd.livereq', JSON.stringify(Date.now())); } catch (e) {}
  const was = LVat, t0 = Date.now();
  // 받는 동안(약 1분) 화면 숫자가 언제 기준인지 알려 줌: 새로고침 직후 옛 숫자를 현재가로 오해하지 않게
  liveWait = true; renderHomeMeta();
  toast(`현재가 받는 중 (약 1분). 지금 화면은 ${LVat ? LVat.slice(5, 16) : '이전'} 기준입니다.`);
  livePoll = setInterval(async () => {
    const d = await liveFile();
    if (d && d.q && d.at && d.at !== was) {
      clearInterval(livePoll); livePoll = null;
      liveWait = false; Object.assign(LV, d.q); Object.assign(LVP, d.pq || {}); LVat = d.at; syncHoldValues(); renderAll();
      toast(`현재가를 새로 받았습니다 (${d.at.slice(11, 16)} 기준)`);
    } else if (Date.now() - t0 > 4 * 60000) { clearInterval(livePoll); livePoll = null; liveWait = false; renderHomeMeta(); toast('현재가를 새로 받지 못했습니다. 화면은 ' + (LVat ? LVat.slice(5, 16) : '이전') + ' 기준입니다.'); }
  }, 15000);
}
async function loadLive() {
  const tasks = [];
  tasks.push((async () => {
    let d = await liveFile();
    if (!d) try { d = await getJSON('data/live.json'); } catch (e) {}
    if (d && d.q) { Object.assign(LV, d.q); Object.assign(LVP, d.pq || {}); LVat = d.at || ''; }
  })());
  const coins = [...new Set([...holds, ...holds2].map(h => h.symbol).filter(x => x && x.startsWith('KRW-')).concat(Object.keys((M && M.symbols) || {}).filter(x => x.startsWith('KRW-'))))];
  if (coins.length) tasks.push((async () => {
    try {
      const r = await fetch('https://api.upbit.com/v1/ticker?markets=' + coins.join(','));
      if (!r.ok) return;
      (await r.json()).forEach(x => {
        const d = new Date(x.trade_timestamp + 9 * 3600e3).toISOString();
        LV[x.market] = {p: x.trade_price, prev: x.prev_closing_price, chg: Math.round(x.signed_change_rate * 10000) / 100, t: d.slice(0, 10) + ' ' + d.slice(11, 16), st: 'OPEN', src: 'upbit'};
      });
    } catch (e) {}
  })());
  await Promise.all(tasks);
}
const fxNow = () => { const a = qt('KRW=X'); return a && fin(a.last) ? a.last : null; };
function holdCalc(h) {
  if (h.type === 'cash' && h.cur === 'USD' && h.amt !== undefined && h.amt !== '') {  // 달러 예수금: 달러 금액 × 환율
    const fx = fxNow(), n = +h.amt || 0;
    return {v: fx ? n * fx : (+h.value || 0), vN: n, cN: null, live: !!fx, asof: '', usd: true};
  }
  const usd = h.cur === 'USD', fx = fxNow(), q = +h.qty || 0, a = M && h.symbol && qt(h.symbol);
  // 원화로 기록한 해외주식(예: KB 해외직투 원화 평단): 달러 시세 × 환율로 원화 평가
  const xw = !usd && a && a.currency === 'USD';
  const live = q > 0 && a && fin(a.last) && (!(usd || xw) || fx);
  const v = live ? q * a.last * (usd || xw ? fx : 1) : (+h.value || 0);
  const vN = usd ? (live ? q * a.last : (fx ? v / fx : null)) : v;
  const cN = +h.cost > 0 ? +h.cost : q > 0 && +h.avg > 0 ? q * +h.avg : null;
  const r = {v, vN, cN, live, asof: live ? a.asof : '', usd};
  if (cN && vN != null) { r.plN = vN - cN; r.pct = r.plN / cN * 100; r.c = usd ? cN * fx : cN; r.pl = usd ? r.plN * fx : r.plN; }
  return r;
}
function syncHoldValues() {
  for (const [k, list] of [['sd.holds', holds], ['sd.holds2', holds2]]) {
    let ch = false;
    list.forEach(h => { const c = holdCalc(h); if (c.live && Math.round(c.v) !== +h.value) { h.value = Math.round(c.v); ch = true; } });
    if (ch) { const vp = typeof Vault !== 'undefined' && Vault.applying; try { if (typeof Vault !== 'undefined') Vault.applying = true; store.set(k, list); } finally { if (typeof Vault !== 'undefined') Vault.applying = vp; } }  // 시세로 다시 계산되는 값이라 동기화 커밋은 하지 않음
  }
}
const plCls = x => x > 0 ? 'up' : x < 0 ? 'dn' : 'eq';
const sgn = x => x > 0 ? '+' : x < 0 ? '−' : '';
const plWon = x => sgn(x) + won(Math.abs(x));
const plUsd = x => sgn(x) + '$' + num(Math.abs(x), 2);
const plPct = x => sgn(x) + Math.abs(x).toFixed(1) + '%';
function plSum(list) {
  let c = 0, pl = 0, miss = 0;
  list.forEach(h => { if (h.type === 'cash') return; const r = holdCalc(h); if (r.c) { c += r.c; pl += r.pl; } else miss++; });
  return {c, pl, pct: c ? pl / c * 100 : null, miss};
}
// 전일 대비 등락액(원화): 시세가 붙은 종목만. 달러 종목은 환율 변동 제외
function holdDay(h) {
  const a = h.symbol && qt(h.symbol), c = holdCalc(h);
  if (!c.live || !a || !fin(a.chg)) return null;
  return {d: c.v - c.v / (1 + a.chg / 100), chg: a.chg};
}
const dayTxt = x => x ? `<span class="hday pl ${plCls(x.d)}">전일 대비 ${esc(plWon(x.d))} (${esc(sgn(x.chg) + Math.abs(x.chg).toFixed(2) + '%')})</span>` : '';
function renderHolds() {
  const holds = HL(); renderWho(); renderHerPlan(); renderSig(); hxOpts();
  const total = holds.reduce((s, h) => s + (+h.value || 0), 0);
  const groups = [['지수형', h => isIdx(h.type) || h.type === 'mix50', 'var(--rose)'], ['개별·테마', h => h.type === 'stock' || h.type === 'theme', '#c77dff'], ['레버리지', h => h.type === 'lev', 'var(--bad)'], ['코인·금', h => h.type === 'btc' || h.type === 'alt' || h.type === 'gold', 'var(--warn)'], ['채권·현금', h => h.type === 'bond' || h.type === 'cash', 'var(--dusk)']];
  const g = groups.map(([n, f, c]) => [n, total ? holds.filter(f).reduce((s, h) => s + (+h.value || 0), 0) / total * 100 : 0, c]);
  const accts = {};
  holds.forEach((h, i) => { const k = h.type === 'cash' ? '예수금' : h.account || '일반'; (accts[k] = accts[k] || []).push(i); });  // 예수금은 계좌와 상관없이 따로 모은다
  const keys = Object.keys(accts).sort((x, y) => (ACCT_ORDER.indexOf(x) + 99) % 99 - (ACCT_ORDER.indexOf(y) + 99) % 99);
  const sum = k => accts[k].reduce((s, i) => s + (+holds[i].value || 0), 0);
  const P = plSum(holds);
  const plLine = s => s.pct == null ? '<span class="pl eq">원금 미입력</span>' : `<span class="pl ${plCls(s.pl)}">${esc(plWon(s.pl))} (${esc(plPct(s.pct))})</span>`;
  // 오늘 손익: 시세가 붙은 종목의 전일 대비 (달러 종목은 환율 변동 제외)
  let td = 0, tdBase = 0;
  const basis = {};
  holds.forEach(h => { const a = h.symbol && qt(h.symbol), c = holdCalc(h); if (c.live && a && fin(a.chg)) { const p = c.v / (1 + a.chg / 100); td += c.v - p; tdBase += p;
    const g = h.symbol.startsWith('KRW-') ? '코인' : /\.(KS|KQ)$/.test(h.symbol) ? '국내' : '미국'; if (!basis[g] || (a.t || '') > basis[g].t) basis[g] = a; } });
  const bTxt = ['국내', '미국', '코인'].filter(g => basis[g]).map(g => { const a = basis[g], t = String(a.t || ''), md = t.slice(5, 10).replace('-', '/').replace(/^0/, ''), hm = t.slice(11, 16);
    return `${g} ${md}${hm ? ' ' + hm : ''}${g === '미국' && hm ? '(뉴욕)' : ''} ${a.st === 'OPEN' ? (g === '코인' ? '' : '장중') : '종가'}`.trim(); }).join(' · ');
  const arr = x => x > 0 ? '↑' : x < 0 ? '↓' : '';
  const kc = (l, v, sub, cls) => `<div class="kcard"><span class="kl">${l}</span><b class="kv ${cls || ''}">${v}</b><span class="ks">${sub}</span></div>`;
  $('#pfMix').innerHTML = holds.length ? `<div class="kgrid">`
    + kc('총 평가액', esc(won(total)), `${keys.filter(k => k !== '예수금').length}개 계좌 · ${holds.length}개 항목`)
    + kc('원금', P.c ? esc(won(P.c)) : '—', P.c ? `현금 제외${P.miss ? ` · 미입력 ${P.miss}개 제외` : ''}` : '수량·평균단가를 넣으면 계산')
    + kc('총 손익', P.c ? esc(plWon(P.pl)) : '—', P.c ? `<em class="pl ${plCls(P.pl)}">${arr(P.pl)} ${esc(plPct(P.pct))}</em> 원금 대비` : '', P.c ? 'pl ' + plCls(P.pl) : '')
    + kc('오늘 손익', tdBase ? esc(plWon(td)) : '—', tdBase ? `<em class="pl ${plCls(td)}">${arr(td)} ${esc(plPct(td / tdBase * 100))}</em> 전일 대비<span class="kbasis">${esc(bTxt)}</span>` : '시세 대기', tdBase ? 'pl ' + plCls(td) : '')
    + `</div><p class="knote">달러 종목 수익률은 달러 기준(환율 효과 제외) · 일봉 ${esc(M ? M.generated_at : '')} 수집${LVat ? ` · 장중 시세 ${esc(LVat)} KST 수집` : ''} · 코인은 업비트 실시간</p>`
    + `<div class="mixbar">${g.map(([n, v, c]) => `<i style="width:${v}%;background:${c}" title="${esc(n)} ${v.toFixed(1)}%"></i>`).join('')}</div><div class="legend">${g.filter(x => x[1] > 0).map(([n, v, c]) => `<span><i style="background:${c}"></i>${esc(n)} <b>${v.toFixed(1)}%</b></span>`).join('')}</div>`
    + `<div class="acctchips">${keys.map(k => `<a class="acctchip" href="#acct-${esc(k)}" data-acct="${esc(k)}"><span>${esc(k)}</span><b>${esc(won(sum(k)))}</b><i>${(sum(k) / total * 100).toFixed(1)}%</i></a>`).join('')}</div>` : '';
  if (!holds.length) { $('#holdTable').innerHTML = '<div class="emptyc"><b>보유 내역이 없습니다</b><p class="sub">보유 추가 또는 파일 불러오기로 넣습니다.</p></div>'; return; }
  $('#holdTable').innerHTML = keys.map(k => {
    const st = sum(k), rows = accts[k].slice().sort((x, y) => (+holds[y].value || 0) - (+holds[x].value || 0)), S = plSum(accts[k].map(i => holds[i]));
    const ds = accts[k].map(i => holdDay(holds[i])).filter(Boolean), dsum = ds.reduce((t, x) => t + x.d, 0);
    return `<section class="acct" id="acct-${esc(k)}"><header><div><h3>${esc(k)}</h3><span class="sub">${esc(ACCT_NOTE[k] || '')} · ${rows.length}개 · 전체의 ${(st / total * 100).toFixed(1)}%</span></div><div class="acctsum"><b>${esc(won(st))}</b>${S.c ? `<span class="pl ${plCls(S.pl)}">${esc(plWon(S.pl))} (${esc(plPct(S.pct))})</span>` : ''}${ds.length ? `<span class="hday pl ${plCls(dsum)}">전일 대비 ${esc(plWon(dsum))}</span>` : ''}</div></header>`
      + rows.map(i => {
        const h = holds[i], r = holdCalc(h), v = r.v, w = total ? v / total * 100 : 0, tg = TYPE_TAG[h.type] || [(TYPES[h.type] || {}).l || h.type, 'safe'];
        const need = (TYPES[h.type] || {}).sat && !h.reason ? '<span class="hwarn">산 이유 미기록</span>' : '';
        const qtxt = +h.qty > 0 ? `${num(+h.qty, 6)}${h.type === 'btc' || h.type === 'alt' ? '개' : '주'}` + (+h.avg > 0 ? ` · 평균 ${r.usd ? '$' + num(+h.avg, 2) : won(+h.avg)}` : '') : '';
        const main = r.usd && r.vN != null ? '$' + num(r.vN, 2) : won(v);
        const plt = h.type === 'cash' ? '<span class="pl eq">현금</span>' : r.pct == null ? '<span class="pl eq">원금 미입력</span>'
          : `<span class="pl ${plCls(r.plN)}">${esc(r.usd ? plUsd(r.plN) : plWon(r.plN))} (${esc(plPct(r.pct))})</span>`;
        return `<button class="hrow" data-edit="${i}"><span class="hname"><b>${esc(holdLabel(h))}</b><span class="hmeta"><span class="htag ${tg[1]}">${esc(tg[0])}</span>${h.type === 'cash' ? `<span class="hwhere">${esc([h.account || '일반', holdWhere(h)].filter(Boolean).join(' · '))}</span>` : holdWhere(h) ? `<span class="hwhere">${esc(holdWhere(h))}</span>` : ''}${sigBadge(h)}${qtxt ? `<span>${esc(qtxt)}</span>` : h.symbol ? `<span>${esc(h.symbol)}</span>` : ''}<span>비중 ${w.toFixed(1)}%</span>${need}</span></span>`
          + `<span class="hval"><b>${esc(main)}</b>${plt}${r.usd ? `<span class="hsub">${esc(won(v))}</span>` : ''}${dayTxt(holdDay(h))}</span></button>`;
      }).join('') + '</section>';
  }).join('');
}
$('#pfMix').addEventListener('click', e => { const a = e.target.closest('[data-acct]'); if (!a) return; e.preventDefault(); const t = document.getElementById('acct-' + a.dataset.acct); if (t) t.scrollIntoView({behavior: 'smooth', block: 'start'}); });

// 내 자산 / 그분 자산 전환
function renderWho() {
  const her = who === 'her';
  $$('#whoSeg [data-who]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.who === who)));
  $('#mineTitle').textContent = her ? '그분 자산' : '내 자산';
  $('#mineSub').textContent = her ? '현황만 봅니다. 우리 규칙 점검은 적용하지 않습니다. 동기화를 켜면 같은 암호로 함께 암호화됩니다.' : '금액은 이 브라우저(동기화를 켜면 암호화해 저장소)에만 저장됩니다. 공개되는 건 티커뿐입니다.';
  $$('.mineRules').forEach(el => { el.hidden = her; });
  const hp = $('#herPlan'); if (hp) hp.hidden = !her;
}
// ---------- 그분 자산: 공격형 재정비 ----------
// 목표 비중·체크리스트는 sd.herplan (동기화 시 함께 암호화). 판정에는 매수가를 쓰지 않는다 (지금 현금이라면 살까)
const HP_DEF = {t: {core: 35, atk: 50, risk: 10, cash: 5}, cap: 10, done: {}};
const HP_B = [
  ['core', '코어 · 지수', t => isIdx(t) || t === 'mix50', 'var(--rose)', '시장 전체. 버티는 바닥'],
  ['atk', '공격 · 개별주·테마', t => t === 'stock' || t === 'theme', '#c77dff', '수익을 노리는 칸. 종목마다 산 이유·정리 조건'],
  ['risk', '고위험 · 레버리지·코인', t => t === 'lev' || t === 'btc' || t === 'alt', 'var(--bad)', '잃어도 되는 만큼만'],
  ['cash', '현금·채권·금', t => t === 'bond' || t === 'cash' || t === 'gold', 'var(--dusk)', '기회가 왔을 때 쓸 돈'],
];
// 레버리지·인버스의 기초 자산. sw: 공격적으로 가져가고 싶을 때 갈아탈 본주/지수, inv: 반대 방향 짝
const LEV_BASE = {SOXL: {b: '미국 반도체 지수', inv: 'SOXS'}, SOXS: {b: '미국 반도체 지수 (반대 방향)', inv: 'SOXL'}, TQQQ: {b: '나스닥100', sw: 'QQQM', inv: 'SQQQ'}, SQQQ: {b: '나스닥100 (반대 방향)', inv: 'TQQQ'},
  TSLL: {b: '테슬라', sw: 'TSLA'}, NVDL: {b: '엔비디아', sw: 'NVDA'}, PLTU: {b: '팔란티어', sw: 'PLTR'}, METU: {b: '메타', sw: 'META'}, GDXU: {b: '금광주'}, BITX: {b: '비트코인', sw: '비트코인 현물'}};
const hpGet = () => { const x = store.get('sd.herplan', null) || {}; return {t: {...HP_DEF.t, ...(x.t || {})}, cap: fin(x.cap) ? x.cap : HP_DEF.cap, done: x.done || {}}; };
const hpSet = x => store.set('sd.herplan', x);
const wonM = n => (Math.abs(n) >= 1e8 ? num(n / 1e8, 2) + '억' : num(Math.round(n / 1e4), 0) + '만') + '원';
function hpScreen(sym) {
  if (!SC || !sym) return null;
  const c = String(sym).split('.')[0];
  return (/\.(KS|KQ)$/.test(sym) ? SC.kr : SC.us).find(r => r.c === c) || null;
}
function hpGroups(list, total) {
  const m = new Map();
  list.forEach(h => {
    if (h.type === 'cash') return;
    const k = h.symbol || holdLabel(h), v = holdCalc(h).v;
    const g = m.get(k) || {k, name: holdLabel(h), sym: h.symbol || '', type: h.type, v: 0, where: [], reason: '', n: 0};
    g.v += v; g.n++; const w = holdWhere(h) || h.account; if (w && !g.where.includes(w)) g.where.push(w); if (h.reason) g.reason = h.reason;
    m.set(k, g);
  });
  const gs = [...m.values()]; gs.forEach(g => { g.w = total ? g.v / total * 100 : 0; }); return gs;
}
function hpJudge(g, held, P) {
  const why = []; let lv = 'keep';
  const up = x => { if (x === 'cut' || (x === 'check' && lv === 'keep')) lv = x; };
  const tic = g.sym.toUpperCase();
  if (g.type === 'lev') {
    const L = LEV_BASE[tic] || {};
    up('cut'); why.push('매일 배율을 다시 맞추는 상품이라 오래 들고 있으면 기초 자산' + (L.b ? `(${L.b})` : '') + '의 배수 수익과 어긋남');
    if (L.inv && held.has(L.inv)) why.push(`반대 방향인 ${L.inv}도 보유 중 — 서로 상쇄되어 비용만 남음. 가장 먼저 정리`);
    if (L.sw) why.push(held.has(L.sw) ? `공격적으로 가져가려면 이미 보유한 ${L.sw}(본주·지수)로 합치는 안` : `공격적으로 가져가려면 ${L.sw}(본주·지수)로 갈아타는 안`);
  } else if (g.type === 'alt') {
    up('check'); why.push('고위험 칸 안에서만. 비트코인 외 코인은 한도를 정하고 넘는 만큼 줄이기');
  } else if (g.type === 'btc') {
    why.push('고위험 칸 한도 안이면 유지');
  } else if (g.type === 'stock') {
    const r = hpScreen(g.sym), K = [['roe', 'ROE', 10, '%'], ['opm', '영업이익률', 10, '%'], ['revg', '매출 증가', 0, '%']];
    if (!r || K.every(([k]) => !fin(r[k]))) { up('check'); why.push('재무 데이터 없음 — 종목 탭에서 직접 확인'); }
    else {
      const f = K.filter(([k, , m]) => fin(r[k]) && r[k] < m).map(([k, n, m]) => `${n} ${num(r[k], 1)}%(기준 ${m}%${m ? '' : ' 이상'})`);
      const nd = K.filter(([k]) => !fin(r[k])).map(([, n]) => n);
      if (!f.length) { g.good = true; why.push(`수익성·성장 기준 통과 (ROE ${num(r.roe, 1)}% · 영업이익률 ${num(r.opm, 1)}% · 매출 ${pct(r.revg)})` + (nd.length ? ` · ${nd.join('·')} 데이터 없음` : '')); }
      else { up(f.length >= 2 ? 'cut' : 'check'); why.push((f.length >= 2 ? '정리 검토: ' : '점검: ') + f.join(', ')); }
      if (fin(r.per) && r.per > 60) why.push(`PER ${num(r.per, 0)}배 — 기대가 많이 반영된 가격. 비중을 크게 두지 않기`);
    }
  } else if (g.type === 'theme') {
    if (/커버드콜/.test(g.name)) { up('check'); why.push('커버드콜은 상승폭을 일부 포기하고 분배금을 받는 구조 — 공격 전략과 방향이 다름'); }
    else why.push('테마 ETF — 같은 테마 개별주와 겹치는지 확인');
  } else if (isIdx(g.type) || g.type === 'mix50') {
    why.push('코어 유지');
  }
  if (g.good && g.w < 1) why.push(`비중 ${g.w.toFixed(1)}% — 기준을 통과한 소액. 공격 칸을 늘릴 때 우선 후보`);
  else if (g.type !== 'lev' && !(isIdx(g.type) || g.type === 'mix50') && g.w < 1) { up('check'); why.push(`비중 ${g.w.toFixed(1)}% — 결과에 영향이 거의 없는 소액. 정리하거나 다른 종목으로 합치기`); }
  if ((g.type === 'stock' || g.type === 'theme') && g.w > P.cap) { up('check'); why.push(`한 종목 상한 ${P.cap}% 초과`); }
  if ((g.type === 'stock' || g.type === 'theme') && !g.reason && lv !== 'cut') why.push('산 이유 미기록 — 한 줄로 적어 보고 못 쓰면 정리 후보');
  return {lv, why};
}
function renderHerPlan() {
  const box = $('#herPlan'); if (!box) return;
  if (who !== 'her' || !holds2.length) { box.innerHTML = ''; return; }
  if (!SC) loadScreen();
  const P = hpGet(), total = holds2.reduce((s, h) => s + holdCalc(h).v, 0);
  const cur = {}; HP_B.forEach(([k, , f]) => { cur[k] = holds2.filter(h => f(h.type)).reduce((s, h) => s + holdCalc(h).v, 0); });
  const tsum = HP_B.reduce((s, [k]) => s + (+P.t[k] || 0), 0);
  const gs = hpGroups(holds2, total), held = new Set(gs.map(g => g.sym.toUpperCase()));
  const J = gs.map(g => ({g, ...hpJudge(g, held, P)}));
  const LV = {cut: ['정리 후보', 'bad'], check: ['점검', 'warn'], keep: ['유지', 'ok']};
  const order = {cut: 0, check: 1, keep: 2};
  // 정리 순서: 반대 방향 짝 → 본주로 바꿀 수 있는 레버리지 → 큰 것부터
  const cutL = J.filter(x => x.g.type === 'lev').map(x => { const L = LEV_BASE[x.g.sym.toUpperCase()] || {}; return {...x, pr: L.inv && held.has(L.inv) && (L.b || '').includes('반대') ? 0 : L.sw ? 1 : 2}; }).sort((a, b) => a.pr - b.pr || b.g.v - a.g.v);
  const riskOver = cur.risk - total * (+P.t.risk || 0) / 100;
  const rows = HP_B.map(([k, n, , c, d]) => {
    const w = total ? cur[k] / total * 100 : 0, t = +P.t[k] || 0, diff = total * t / 100 - cur[k];
    return `<div class="hp-b"><div class="hp-bh"><b>${esc(n)}</b><span class="sub">${esc(d)}</span></div>`
      + `<div class="hp-bar"><i style="width:${Math.min(w, 100)}%;background:${c}"></i><s style="left:${Math.min(t, 100)}%" title="목표 ${t}%"></s></div>`
      + `<div class="hp-bn"><span>지금 <b>${w.toFixed(1)}%</b></span><label>목표 <input type="number" min="0" max="100" step="1" data-hpt="${k}" value="${t}" aria-label="${esc(n)} 목표 비중">%</label>`
      + `<span class="${Math.abs(diff) < total * 0.02 ? 'eq' : diff > 0 ? 'up' : 'dn'}">${Math.abs(diff) < total * 0.02 ? '목표 근처' : (diff > 0 ? '+' : '−') + wonM(Math.abs(diff)) + (diff > 0 ? ' 늘리기' : ' 줄이기')}</span></div></div>`;
  }).join('');
  const item = x => `<li class="hp-i"><div class="hp-ih"><span class="tag ${LV[x.lv][1]}">${LV[x.lv][0]}</span><b>${esc(x.g.name)}</b><span class="sub">${esc(x.g.where.join(' · '))}</span><span class="hp-iv">${esc(wonM(x.g.v))} · ${x.g.w.toFixed(1)}%</span></div><ul>${x.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></li>`;
  const cnt = k => J.filter(x => x.lv === k).length;
  const steps = [
    ['s1', '레버리지·인버스·알트코인 신규 매수 멈추기', '손실을 더 키우지 않는 가장 쉬운 단계'],
    ['s2', `고위험 칸을 목표(${+P.t.risk || 0}%)까지 줄일 순서와 기한 정하기`, riskOver > 0 ? `지금 약 ${wonM(riskOver)} 초과. 순서 예: ${cutL.slice(0, 4).map(x => x.g.sym).join(' → ')}${cutL.length > 4 ? ' …' : ''}` : '이미 목표 안'],
    ['s3', '개별주 ‘점검’·‘정리 후보’마다 산 이유 한 줄 쓰기', '못 쓰면 정리. 쓸 수 있으면 정리 조건(숫자)까지 적기'],
    ['s4', '공격 칸 후보를 발굴 탭에서 고르고 모의투자로 먼저 담기', '한 달 지켜보고 실제로 옮기기. 아래 버튼이 프리셋을 열어 줌'],
    ['s5', '매달 첫 영업일에 이 화면으로 비중 점검', '목표에서 5%p 넘게 벗어난 칸만 조정'],
  ];
  box.innerHTML = `<div class="sechead"><h2>공격형 재정비</h2><span class="sub">그분이 정할 목표 · 우리 12/31 규칙과 별개</span></div>`
    + `<div class="panel"><p class="lensnote">레버리지 없이도 공격적으로 갈 수 있습니다: 개별주 비중을 높이고, 대신 종목마다 이유와 정리 조건을 둡니다. 목표 비중은 기본 제안값이며 바로 고칠 수 있습니다.</p>`
    + rows + `<div class="hp-foot"><label>한 종목 상한 <input type="number" min="1" max="50" step="1" data-hpcap value="${P.cap}" aria-label="한 종목 상한">%</label>`
    + `${tsum !== 100 ? `<span class="dn">목표 합계 ${tsum}% — 100%로 맞춰 주세요</span>` : '<span class="sub">목표 합계 100%</span>'}<button type="button" class="ghost" data-hpreset>기본값</button></div></div>`
    + `<div class="sechead"><h2>종목별 판정</h2><span class="sub">정리 후보 ${cnt('cut')} · 점검 ${cnt('check')} · 유지 ${cnt('keep')} · 매수가는 판정에 쓰지 않음 (지금 현금이라면 살까)</span></div>`
    + `<div class="panel"><ul class="hp-list">${J.filter(x => x.lv !== 'keep').sort((a, b) => order[a.lv] - order[b.lv] || b.g.v - a.g.v).map(item).join('')}</ul>`
    + `<details class="hp-keep"><summary>유지 ${cnt('keep')}개 보기</summary><ul class="hp-list">${J.filter(x => x.lv === 'keep').sort((a, b) => b.g.v - a.g.v).map(item).join('')}</ul></details>`
    + `<p class="knote">개별주 기준: ROE 10% 이상 · 영업이익률 10% 이상 · 매출 감소 아님 (최근 12개월, 발굴 데이터 ${esc(SC && SC.made ? SC.made.slice(0, 10) : '불러오는 중')}). 하나 미달은 점검, 둘 이상은 정리 검토.</p></div>`
    + `<div class="sechead"><h2>순서</h2><span class="sub">한 번에 하나씩 · 체크는 동기화 시 다른 기기에도 따라감</span></div>`
    + `<div class="panel"><ol class="hp-steps">${steps.map(([id, t, d]) => `<li class="${P.done[id] ? 'done' : ''}"><label><input type="checkbox" data-hps="${id}" ${P.done[id] ? 'checked' : ''}><span><b>${esc(t)}</b><span class="sub">${esc(d)}${P.done[id] ? ` · ${esc(P.done[id])} 완료` : ''}</span></span></label>`
      + (id === 's4' ? `<div class="hp-go">${[['quality', '우량 (수익성)'], ['growth', '고성장'], ['garp', '합리적 성장']].map(([p, n]) => ['KR', 'US'].map(m => `<button type="button" class="ghost" data-hpfind="${m}:${p}">${m === 'KR' ? '한국' : '미국'} ${n}</button>`).join('')).join('')}</div>` : '') + '</li>').join('')}</ol></div>`;
}
$('#herPlan') && $('#herPlan').addEventListener('change', e => {
  const P = hpGet(), t = e.target;
  if (t.dataset.hpt) { const v = Math.max(0, Math.min(100, Math.round(+t.value || 0))); P.t[t.dataset.hpt] = v; }
  else if ('hpcap' in t.dataset) { P.cap = Math.max(1, Math.min(50, Math.round(+t.value || HP_DEF.cap))); }
  else if (t.dataset.hps) { if (t.checked) P.done[t.dataset.hps] = new Date().toISOString().slice(0, 10); else delete P.done[t.dataset.hps]; }
  else return;
  hpSet(P); renderHerPlan();
});
$('#herPlan') && $('#herPlan').addEventListener('click', e => {
  if (e.target.closest('[data-hpreset]')) { const P = hpGet(); P.t = {...HP_DEF.t}; P.cap = HP_DEF.cap; hpSet(P); renderHerPlan(); return; }
  const b = e.target.closest('[data-hpfind]'); if (!b) return;
  const [m, id] = b.dataset.hpfind.split(':'), p = SP && SP.presets.find(x => x.id === id);
  fst = {mkt: m, preset: id, f: p ? {...p.f} : null, ind: '', sort: p ? p.sort : null}; store.set('sd.find2', fst);
  location.hash = '#find';
});
$('#whoSeg').addEventListener('click', e => { const b = e.target.closest('[data-who]'); if (!b || b.dataset.who === who) return; who = b.dataset.who; store.set('sd.who', who); $('#pfMsg').textContent = ''; renderHolds(); });
const dlg = $('#holdDlg');
let editIdx = -1;
$('#f_type').innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${esc(v.l)}</option>`).join('');
function openEdit(i) {
  editIdx = i;
  const h = i >= 0 ? HL()[i] : {type: 'idx_sp', account: '일반', hold10: true};
  $('#dlgTitle').textContent = i >= 0 ? '보유 수정' : '보유 추가';
  $('#f_name').value = h.name || ''; $('#f_type').value = h.type; $('#f_value').value = h.value ?? '';
  $('#f_symbol').value = h.symbol || ''; $('#f_qty').value = h.qty ?? ''; $('#f_avg').value = h.avg ?? ''; $('#f_cur').value = h.cur || 'KRW'; $('#f_cost').value = h.cost ?? ''; $('#f_theme').value = h.theme || ''; $('#f_account').value = h.account || '일반';
  $('#f_ter').value = h.ter ?? ''; $('#f_reason').value = h.reason || ''; $('#f_exit').value = h.exit || '';
  $('#f_cyclical').checked = !!h.cyclical; $('#f_hold10').checked = !!h.hold10; $('#f_understand').checked = !!h.understand;
  $('#dlgDel').hidden = i < 0;
  dlg.showModal();
}
dlg.addEventListener('close', () => {
  const v = dlg.returnValue;
  if (v === 'save') {
    const h = {name: $('#f_name').value.trim(), type: $('#f_type').value, value: Math.max(0, +$('#f_value').value || 0), symbol: $('#f_symbol').value.trim(),
      theme: $('#f_theme').value.trim(), account: $('#f_account').value, ter: $('#f_ter').value === '' ? '' : +$('#f_ter').value,
      qty: $('#f_qty').value === '' ? '' : Math.max(0, +$('#f_qty').value), avg: $('#f_avg').value === '' ? '' : Math.max(0, +$('#f_avg').value), cur: $('#f_cur').value, cost: $('#f_cost').value === '' ? '' : Math.max(0, +$('#f_cost').value),
      reason: $('#f_reason').value.trim(), exit: $('#f_exit').value.trim(), cyclical: $('#f_cyclical').checked, hold10: $('#f_hold10').checked, understand: $('#f_understand').checked};
    if (!h.name) return;
    if (h.type === 'cash' && h.cur === 'USD') { const fx = fxNow(), o = editIdx >= 0 ? HL()[editIdx] : null; h.amt = fx ? r2(h.value / fx) : (o && o.amt !== undefined ? o.amt : ''); }
    { const c = holdCalc(h); if (c.live) h.value = Math.round(c.v); }
    if (editIdx >= 0) HL()[editIdx] = h; else HL().push(h);
    saveHolds('저장했습니다.');
  } else if (v === 'delete' && editIdx >= 0) {
    const n = HL()[editIdx].name; HL().splice(editIdx, 1); saveHolds(`${n}을(를) 삭제했습니다.`);
  }
});
function saveHolds(msg) {
  const ok = store.set(HKEY(), HL());
  $('#pfMsg').textContent = ok ? msg : '이 브라우저에 저장하지 못했습니다(비공개 모드일 수 있음). 내보내기로 파일을 남겨 두세요.';
  renderHolds(); renderOurs(); renderBuffett(); renderBuyForms(); renderBuy();
}
// 매매 기록: 체결 내역으로 보유 수량·평균단가·원금과 같은 증권사·계좌의 예수금을 함께 고친다
const r2 = x => Math.round(x * 100) / 100, r6 = x => Math.round(x * 1e6) / 1e6;
let hxSide = 'sell';
$('#hxType').innerHTML = Object.entries(TYPES).filter(([k]) => k !== 'cash').map(([k, v]) => `<option value="${k}"${k === 'stock' ? ' selected' : ''}>${esc(v.l)}</option>`).join('');
function hxOpts() {
  const L = HL(), sel = $('#hxHold'), prevName = sel.selectedOptions[0] && sel.selectedOptions[0].dataset.name, prev = sel.value;
  sel.innerHTML = L.map((h, i) => h.type === 'cash' ? '' : `<option value="${i}" data-name="${esc(h.name)}">${esc(h.name)}${+h.qty > 0 ? ' · ' + num(+h.qty, 6) + (h.type === 'btc' || h.type === 'alt' ? '개' : '주') : ''}</option>`).join('') + '<option value="new">+ 새 종목 매수</option>';
  const keep = [...sel.options].find(o => prevName ? o.dataset.name === prevName : o.value === prev);
  if (keep) sel.value = keep.value;
  hxSync();
}
function hxSync() {
  const v = $('#hxHold').value, isNew = v === 'new', h = isNew ? null : HL()[+v];
  if (isNew) hxSide = 'buy';
  $$('#hxForm [data-side]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.side === hxSide)));
  $('#hxNew').hidden = !isNew;
  const usd = isNew ? $('#hxCur').value === 'USD' : !!h && h.cur === 'USD';
  $('#hxPx').placeholder = `체결가 ${usd ? '$' : '원'}`;
  $('#hxFee').placeholder = `수수료 ${usd ? '$' : '원'}`;
}
$('#hxForm').addEventListener('click', e => {
  const b = e.target.closest('[data-side]'); if (!b) return;
  hxSide = b.dataset.side;
  if (hxSide === 'sell' && $('#hxHold').value === 'new') { const o = $('#hxHold').options[0]; if (o && o.value !== 'new') $('#hxHold').value = o.value; }
  hxSync();
});
$('#hxHold').addEventListener('change', hxSync);
$('#hxCur').addEventListener('change', hxSync);
$('#hxForm').addEventListener('submit', e => {
  e.preventDefault();
  const msg = t => { $('#hxMsg').textContent = t; };
  const L = HL(), sel = $('#hxHold').value, n = +$('#hxQty').value, p = +$('#hxPx').value, fee = Math.max(0, +$('#hxFee').value || 0);
  if (!(n > 0) || !(p > 0)) return msg('수량과 체결가를 넣어 주세요.');
  const snap = JSON.stringify(L);
  let h;
  if (sel === 'new') {
    const name = $('#hxName').value.trim();
    if (!name) return msg('새 종목 이름을 넣어 주세요. 증권사를 괄호로 붙이면 같은 증권사 예수금과 연결됩니다. 예: PLTR (토스)');
    h = {name, type: $('#hxType').value, value: 0, symbol: $('#hxSym').value.trim(), theme: '', account: $('#hxAcct').value, ter: '', qty: 0, avg: '', cur: $('#hxCur').value, cost: '', reason: '', exit: '', cyclical: false, hold10: false, understand: false};
  } else {
    h = L[+sel];
    if (!h) return msg('종목을 골라 주세요.');
  }
  const usd = h.cur === 'USD', fx = fxNow(), q = +h.qty || 0, where = holdWhere(h), acct = h.account, gross = n * p;
  const toW = x => usd ? (fx ? x * fx : 0) : x;
  if (hxSide === 'sell') {
    if (!(q > 0)) return msg('이 종목은 수량이 기록돼 있지 않아 매도를 계산할 수 없습니다. 먼저 보유 수정에서 수량을 넣어 주세요.');
    if (n > q + 1e-9) return msg(`보유 수량(${num(q, 6)})보다 많이 팔 수 없습니다.`);
    const rem = r6(q - n);
    if (rem <= 1e-6) L.splice(L.indexOf(h), 1);
    else {
      const k = rem / q, live = holdCalc(h).live;
      h.qty = rem;
      if (+h.cost > 0) h.cost = r2(+h.cost * k);
      if (!live) h.value = Math.round((+h.value || 0) * k);
    }
  } else {
    if (sel === 'new') L.push(h);
    const nq = r6(q + n), live0 = holdCalc(h).live;
    if (+h.avg > 0 && q > 0) h.avg = Math.round((q * +h.avg + gross) / nq * 10000) / 10000;
    else if (!(+h.cost > 0)) h.avg = p;
    if (+h.cost > 0) h.cost = r2(+h.cost + gross);
    h.qty = nq;
    if (!live0) h.value = Math.round((+h.value || 0) + toW(gross));
  }
  if (L.includes(h)) { const c = holdCalc(h); if (c.live) h.value = Math.round(c.v); }
  let cashTxt = '';
  if ($('#hxCash').checked) {
    const amt = hxSide === 'sell' ? gross - fee : -(gross + fee);
    const isUsdCash = x => x.cur === 'USD' && x.amt !== undefined && x.amt !== '';
    let c = L.find(x => x.type === 'cash' && x.account === acct && holdWhere(x) === where && (usd ? isUsdCash(x) : !isUsdCash(x) && x.name.indexOf('달러') < 0));
    if (!c) {
      c = {name: `${usd ? '달러' : '원화'} 예수금${where ? ` (${where})` : ''}`, type: 'cash', value: 0, symbol: '', theme: '', account: acct, ter: '', qty: '', avg: '', cur: usd ? 'USD' : 'KRW', cost: '', reason: '', exit: '', cyclical: false, hold10: false, understand: false};
      if (usd) c.amt = 0;
      L.push(c);
    }
    let short = false;
    if (usd) { let na = r2((+c.amt || 0) + amt); if (na < 0) { short = true; na = 0; } c.amt = na; if (fx) c.value = Math.round(na * fx); }
    else { let nv = Math.round((+c.value || 0) + amt); if (nv < 0) { short = true; nv = 0; } c.value = nv; }
    cashTxt = ` · ${c.name} ${amt >= 0 ? '+' : '−'}${usd ? '$' + num(Math.abs(amt), 2) : won(Math.abs(amt))}` + (short ? ' (예수금이 부족해 0으로 두었습니다)' : '');
  }
  setHL(L);
  const line = `${holdLabel(h)}${where ? ` (${where})` : ''} ${hxSide === 'sell' ? '매도' : '매수'} ${num(n, 6)} @ ${usd ? '$' + num(p, 4) : won(p)}${cashTxt}`;
  saveHolds('기록했습니다: ' + line);
  $('#hxQty').value = ''; $('#hxPx').value = ''; $('#hxFee').value = ''; msg('');
  if (sel === 'new') { $('#hxName').value = ''; $('#hxSym').value = ''; }
  toast('기록했습니다: ' + line, {label: '되돌리기', fn: () => { setHL(JSON.parse(snap)); saveHolds('방금 기록을 되돌렸습니다.'); }});
});
$('#addHold').addEventListener('click', () => openEdit(-1));
$('#holdTable').addEventListener('click', e => { const b = e.target.closest('[data-edit]'); if (b) openEdit(+b.dataset.edit); });
$('#exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({app: 'slowdivest', v: 1, saved: new Date().toLocaleString('ko-KR'), owner: who, holds: HL(), ...(who === 'me' ? {tr} : {})}, null, 2)], {type: 'application/json'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = who === 'her' ? 'slowdivest-그분자산.json' : 'slowdivest-보유내역.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  $('#pfMsg').textContent = '파일로 내보냈습니다. 이 파일에는 보유 금액이 들어 있으니 공유하지 마세요.';
});
$('#importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.holds)) throw new Error('형식');
    setHL(d.holds.filter(h => h && typeof h.name === 'string' && TYPES[h.type]).map(h => ({...h, value: Math.max(0, +h.value || 0)})));
    if (who === 'me' && d.tr && typeof d.tr === 'object') { tr = d.tr; store.set('sd.tr', tr); }
    syncHoldValues();
    saveHolds(`${HL().length}개 종목을 불러왔습니다.`);
  } catch (err) { $('#pfMsg').textContent = '불러오지 못했습니다. slowdivest에서 내보낸 파일인지 확인하세요.'; }
  e.target.value = '';
});
$('#clearBtn').addEventListener('click', () => {
  const b = $('#clearBtn');
  if (b.dataset.armed) { setHL([]); saveHolds('전체 삭제했습니다.'); delete b.dataset.armed; b.textContent = '전체 삭제'; return; }
  b.dataset.armed = '1'; b.textContent = '한 번 더 누르면 삭제';
  setTimeout(() => { delete b.dataset.armed; b.textContent = '전체 삭제'; }, 4000);
});

// =====================================================================
// 매수안 입력 (공통 입력, 판정은 관점별)
// =====================================================================
const BF = {
  pick: {l: '상품'}, type: {l: '유형'}, amt: {l: '매수 금액(원)'},
  why: {l: '매수 이유', opts: [['monthly', '월급 적립'], ['tranche', '하락장 추가 매수'], ['btc', '비트코인 단계 매수'], ['other', '규칙에 없는 이유']]},
  theme: {l: '테마 (개별·테마·레버리지)'},
  sidecar: {c: '오늘 해당 시장에 매수 사이드카가 발동했다'},
  event: {c: '앞둔 큰 이벤트(실적·FOMC)가 없거나, 결과별 행동을 정해 두었다'},
  cyclical: {c: '사이클 자산이다'}, reason: {c: '산 이유를 기록했다'},
  hold10: {c: '10년 보유할 생각이 있다'}, forecast: {c: '근거가 금리·환율·지수 전망 같은 예측이다'}, sellwin: {c: '잘 되는 종목을 팔아 마련한 돈이다'},
};
const BF_LENS = {us: ['pick', 'type', 'amt', 'why', 'theme', 'sidecar', 'event', 'cyclical', 'reason'], bz: ['pick', 'type', 'amt', 'hold10', 'forecast', 'sellwin']};
function pickOptions() {
  const wl = M ? Object.values(M.symbols).filter(a => a.kind === 'etf' || a.kind === 'stock') : [];
  return [['', '직접 입력']].concat(wl.map(a => ['m:' + a.symbol, `${a.label} (${a.symbol})${a.tracked && !a.mine ? ' · 추적' : ''}`])).concat(holds.map((h, i) => ['h:' + i, '보유: ' + h.name]));
}
function renderBuyForms() {
  const po = pickOptions(), to = Object.entries(TYPES).map(([k, v]) => [k, v.l]);
  $$('.buyform').forEach(f => {
    const lens = f.dataset.lens;
    f.innerHTML = BF_LENS[lens].map(k => {
      const d = BF[k];
      if (d.c) return `<label class="chk"><input type="checkbox" data-k="${k}"${draft[k] ? ' checked' : ''}>${esc(d.c)}</label>`;
      if (k === 'pick' || k === 'type' || d.opts) {
        const o = k === 'pick' ? po : k === 'type' ? to : d.opts;
        return `<label>${esc(d.l)}<select data-k="${k}">${o.map(([v, l]) => `<option value="${esc(v)}"${String(draft[k]) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
      }
      if (k === 'amt') return `<label>${esc(d.l)}<input type="number" min="0" step="1" inputmode="numeric" data-k="amt" value="${esc(draft.amt)}"></label>`;
      return `<label>${esc(d.l)}<input maxlength="30" data-k="${k}" value="${esc(draft[k])}"></label>`;
    }).join('') + '<p class="sub wide">상품·금액은 우리 규칙과 버핏 점검이 함께 씁니다. 판정은 따로 합니다.</p>';
  });
}
document.addEventListener('input', onDraft);
document.addEventListener('change', onDraft);
function onDraft(e) {
  const el = e.target;
  if (!el.dataset || !el.dataset.k || !el.closest('.buyform')) return;
  const k = el.dataset.k;
  draft[k] = el.type === 'checkbox' ? el.checked : k === 'amt' ? Math.max(0, +el.value || 0) : el.value;
  if (k === 'pick' && e.type === 'change') applyPick();
  store.set('sd.draft', draft);
  // 다른 탭의 같은 입력칸을 맞춤 (판정 결과는 공유하지 않음)
  $$('.buyform [data-k]').forEach(x => {
    if (x === el) return;
    const v = draft[x.dataset.k];
    if (x.type === 'checkbox') x.checked = !!v; else if (String(x.value) !== String(v)) x.value = v;
  });
  renderBuy();
}
function applyPick() {
  const v = draft.pick || '';
  if (v.startsWith('m:')) {
    const s = v.slice(2), t = WL_TRACK[s], a = mk(s);
    if (t) draft.type = TRACK2TYPE[t]; else if (a && a.kind === 'stock') draft.type = 'stock';
  }
  if (v.startsWith('h:')) {
    const h = holds[+v.slice(2)];
    if (h) Object.assign(draft, {type: h.type, theme: h.theme || '', cyclical: !!h.cyclical, reason: !!(h.reason || '').trim(), hold10: !!h.hold10});
  }
}
function renderBuy() { renderOursBuy(); renderBuffettBuy(); }

// =====================================================================
// 관점 1: 우리 규칙
// =====================================================================
function idxSignal(key) {
  const R = IDX[key], a = mk(R.sym), out = [];
  if (!a) return {a: null, out: [{s: 'warn', t: '시세 없음', d: ''}]};
  out.push({s: a.chg_pct > 3 ? 'bad' : 'ok', t: `급등일: 오늘 ${pct(a.chg_pct, 2)}`, d: a.chg_pct > 3 ? '+3% 초과, 오늘은 새로 사지 않음' : '+3% 이하. 사이드카는 직접 확인'});
  if (R.p2 === 'm10') {
    const c = a.m10_closed, p = a.m10_provisional;
    const edge = c && Math.abs(c.gap_pct) < 0.1;
    if (c) out.push({s: c.above ? 'ok' : 'bad', t: `월 적립: ${c.month} 월말 종가 ${num(c.close)}, 10개월선 ${num(c.sma10)}보다 ${c.above ? '위' : '아래'} (${pct(c.gap_pct, 3)})`,
      d: (edge ? '경계값(차이 0.1% 미만)이지만 규칙 문구대로 판정. ' : '') + (c.above ? '그달 적립금과 모아둔 현금을 함께 매수' : '현금으로 모아두고, 10개월선 위로 올라온 달에 한 번에 매수') + (p && p.month !== c.month ? ` · 이번 달(${p.month}) 잠정 ${p.above ? '위' : '아래'} ${pct(p.gap_pct, 2)}` : '')});
  } else {
    out.push({s: a.dd_pct <= -30 ? 'ok' : 'bad', t: `월 적립: 고점 대비 ${pct(a.dd_pct)} (기준 −30%)`, d: a.dd_pct <= -30 ? '적립금과 모아둔 현금으로 매수 가능' : '−30%가 될 때까지 현금으로 모아둠'});
  }
  const hit1 = a.dd_pct <= R.t1;
  out.push({s: hit1 ? 'ok' : 'na', t: `하락장 1차: 고점 ${num(a.ath)} (${a.ath_date}) 대비 ${pct(a.dd_pct)}, 기준 ${R.t1}%`, d: (hit1 ? '1차 조건 도달' : `1차 가격 ${num(a.ath * (1 + R.t1 / 100), 0)}까지 ${pct((a.ath * (1 + R.t1 / 100) / a.last - 1) * 100)}`) + (R.t1note ? ' · ' + R.t1note : '')});
  const T = tr[key];
  if (T && T.price) {
    const p2 = T.price * (1 + R.t2 / 100), p3 = T.price * (1 + R.t3 / 100);
    out.push({s: a.last <= p2 ? 'ok' : 'na', t: `하락 경로 2차 ${num(p2, 0)} (1차 대비 ${R.t2}%)`, d: a.last <= p2 ? '도달' : `현재가 대비 ${pct((p2 / a.last - 1) * 100)}`});
    out.push({s: a.last <= p3 ? 'ok' : 'na', t: `하락 경로 3차 ${num(p3, 0)} (1차 대비 ${R.t3}%)`, d: a.last <= p3 ? '도달' : `현재가 대비 ${pct((p3 / a.last - 1) * 100)}`});
    const ftdAfter = a.ftd && a.ftd.ftd_date && T.date && a.ftd.ftd_date >= T.date;
    out.push({s: ftdAfter ? 'ok' : 'na', t: `반등 경로 2차 FTD: ${ftdAfter ? a.ftd.ftd_date + ' 발생' : '1차 이후 미발생'}`, d: `1차 ${T.date || '날짜 미입력'}`});
    const crossAfter = a.above_ma200 && a.ma200_last_cross_up && T.date && a.ma200_last_cross_up >= T.date;
    out.push({s: crossAfter ? 'ok' : 'na', t: `반등 경로 3차 200일선 회복: ${crossAfter ? a.ma200_last_cross_up : '아직'}`, d: `200일선 ${num(a.ma200, 0)}, 현재 ${pct(a.ma200_gap_pct)}`});
  } else {
    const f = a.ftd || {};
    out.push({s: 'na', t: `FTD: ${f.status || '-'}${f.ftd_date ? ' ' + f.ftd_date : ''}`, d: f.low_date ? `최근 저점 ${f.low_date} (고점 대비 ${pct(f.low_dd_pct)})` : ''});
    out.push({s: 'na', t: `200일선 ${a.above_ma200 ? '위' : '아래'} (${pct(a.ma200_gap_pct)})`, d: `200일선 ${num(a.ma200, 0)} · 1차를 집행했다면 아래 기록 칸에 가격을 적어야 2·3차가 계산됨`});
  }
  return {a, out, lines: [{v: a.ath, c: 'var(--mute)'}, {v: a.ath * (1 + R.t1 / 100), c: 'var(--rose)'}]};
}

function usPortfolio(H) {
  const total = H.reduce((s, h) => s + (+h.value || 0), 0);
  const share = f => total ? H.filter(f).reduce((s, h) => s + (+h.value || 0), 0) / total * 100 : 0;
  const us = [];
  if (!total) return {us, total};
  const lev = share(h => h.type === 'lev');
  us.push({s: lev <= 5 ? 'ok' : 'bad', t: `레버리지 합계 ${lev.toFixed(1)}% (기준 5% 이하)`});
  const noExit = H.filter(h => h.type === 'lev' && !(h.exit || '').trim());
  us.push({s: H.some(h => h.type === 'lev') ? (noExit.length ? 'bad' : 'ok') : 'na', t: '레버리지 정리 조건을 숫자로 기록', d: noExit.length ? '미기록: ' + noExit.map(h => h.name).join(', ') : ''});
  const themes = {};
  H.filter(h => TYPES[h.type] && TYPES[h.type].sat).forEach(h => { const k = (h.theme || '').trim() || '(테마 미지정: ' + h.name + ')'; themes[k] = (themes[k] || 0) + (+h.value || 0); });
  const over = Object.entries(themes).filter(([, v]) => v / total * 100 > 10);
  us.push({s: Object.keys(themes).length ? (over.length ? 'bad' : 'ok') : 'na', t: '테마당 10% 이하', d: Object.entries(themes).map(([k, v]) => `${k} ${(v / total * 100).toFixed(1)}%`).join(' · ')});
  const noReason = H.filter(h => (h.type === 'stock' || h.type === 'theme') && !(h.reason || '').trim());
  us.push({s: H.some(h => h.type === 'stock' || h.type === 'theme') ? (noReason.length ? 'bad' : 'ok') : 'na', t: '개별·테마는 산 이유를 기록', d: noReason.length ? '미기록: ' + noReason.map(h => h.name).join(', ') : ''});
  const cycLev = H.filter(h => h.type === 'lev' && h.cyclical);
  us.push({s: H.some(h => h.type === 'lev') ? (cycLev.length ? 'bad' : 'ok') : 'na', t: '사이클 자산에 레버리지 없음', d: cycLev.map(h => h.name).join(', ')});
  const eq = H.reduce((s, h) => s + (+h.value || 0) * (TYPES[h.type] ? TYPES[h.type].eq : 0), 0) / total * 100;
  us.push({s: eq >= 85 && eq <= 90 ? 'ok' : 'warn', t: `주식 비중 ${eq.toFixed(1)}% (기준 85–90%)`, d: '주식 = 지수형·개별·테마·레버리지 + 혼합50의 절반. 비트코인·금은 제외. 벗어나면 연 1회 되돌림'});
  const btc = share(h => h.type === 'btc');
  us.push({s: H.some(h => h.type === 'btc') ? (btc <= BTC.cap ? 'ok' : 'bad') : 'na', t: `비트코인 비중 ${btc.toFixed(1)}% (상한 ${BTC.cap}%)`, d: btc > BTC.cap ? `초과분 약 ${won((btc - BTC.cap) / 100 * total)} 매도 대상` : ''});
  return {us, total, eq, lev, btc};
}
function usHold(h, H) {
  const P = usPortfolio(H), t = TYPES[h.type] || {}, us = [];
  if (isIdx(h.type)) us.push({s: 'ok', t: '핵심 지수'});
  if (t.lev) { us.push({s: (h.exit || '').trim() ? 'ok' : 'bad'}); us.push({s: P.lev <= 5 ? 'ok' : 'bad'}); us.push({s: h.cyclical ? 'bad' : 'ok'}); }
  if (h.type === 'stock' || h.type === 'theme') us.push({s: (h.reason || '').trim() ? 'ok' : 'bad'});
  if (t.sat) {
    const k = (h.theme || '').trim();
    const v = H.filter(x => TYPES[x.type] && TYPES[x.type].sat && (k ? (x.theme || '').trim() === k : x === h)).reduce((s, x) => s + (+x.value || 0), 0);
    us.push({s: P.total && v / P.total * 100 > 10 ? 'bad' : 'ok'});
  }
  if (h.type === 'btc') us.push({s: P.btc <= BTC.cap ? 'ok' : 'bad'});
  return tally(us);
}
function holdScoreTable(fn) {
  const total = holds.reduce((s, h) => s + (+h.value || 0), 0);
  return `<div class="scroll"><table class="tbl"><thead><tr><th>이름</th><th>유형</th><th class="n">비중</th><th class="n">통과</th></tr></thead><tbody>${holds.map(h => { const t = fn(h, holds); return `<tr><td>${esc(h.name)}</td><td>${esc((TYPES[h.type] || {}).l || '')}</td><td class="n">${(total ? (+h.value || 0) / total * 100 : 0).toFixed(1)}%</td><td class="n">${tallyTxt(t)}</td></tr>`; }).join('')}</tbody></table></div>`;
}
const US_RULES = [
  ['목표', '연 15%. 나스닥100 비중을 높이는 방향, 레버리지는 쓰지 않음'],
  ['급등일', '해당 지수가 당일 +3% 초과 상승하거나 매수 사이드카가 뜬 날은 사지 않음'],
  ['월급 적립', '월급은 핵심 지수에만. S&P 45%, 나스닥 25~30%는 월말 10개월선 위일 때. 코스피200 20~25%는 고점 대비 −30% 이하일 때. 아니면 현금으로 모았다가 한 번에'],
  ['하락장 매수', '1차 코스피 −40%, S&P −20%. 하락 경로 2·3차 코스피 −20/−35%, S&P·나스닥 −10/−20%(1차 가격 대비). 반등 경로 2차 FTD, 3차 200일선 회복. 먼저 오는 쪽에서 한 번만'],
  ['레버리지', '레버리지 합계 5% 이하, 정리 조건은 숫자로'],
  ['개별·테마·비트코인', '산 이유를 적고 깨지면 판다. 테마당 10%. 비트코인 7% 이하 3단계(지금 / 고점 −70% / 200일선), 2027-12-01 재평가'],
  ['이벤트 대비', '실적·FOMC 전에 결과별 행동을 정함'],
  ['사이클 자산', '사이클 자산에는 레버리지 금지'],
  ['비중', '주식 85~90%, 연 1회 비중 되돌리기'],
  ['규칙 밖 매매', '규칙 밖 매매는 하지 않음. 규칙 변경은 12/31에만'],
];

// ---------- 오늘 결론 (우리 규칙: 사는지 안 사는지) ----------
function sigVerdict(key) {
  const R = IDX[key], a = mk(R.sym), T = tr[key], acts = [];
  if (!a) return {key, label: R.label, acts: [], m: null};
  if (a.chg_pct > 3) acts.push({t: '오늘은 사지 않음', tone: 'warn', why: `오늘 ${pct(a.chg_pct, 2)} 급등일`});
  else if (T && T.price) {
    const p2 = T.price * (1 + R.t2 / 100), p3 = T.price * (1 + R.t3 / 100);
    const ftd = a.ftd && a.ftd.ftd_date && T.date && a.ftd.ftd_date >= T.date;
    const cross = a.above_ma200 && a.ma200_last_cross_up && T.date && a.ma200_last_cross_up >= T.date;
    if ((a.last <= p3 || cross) && !stageDone(key, 3)) acts.push({t: '하락장 3차 매수', tone: 'good', why: a.last <= p3 ? `1차 대비 ${R.t3}% 도달` : '200일선 회복', stage: 3});
    else if ((a.last <= p2 || ftd) && !stageDone(key, 2) && !stageDone(key, 3)) acts.push({t: '하락장 2차 매수', tone: 'good', why: a.last <= p2 ? `1차 대비 ${R.t2}% 도달` : `FTD ${a.ftd.ftd_date}`, stage: 2});
  } else if (a.dd_pct <= R.t1) acts.push({t: '하락장 1차 매수', tone: 'good', why: `고점 대비 ${pct(a.dd_pct)}`});
  // 월 적립(월급날 한 번): 지금 기준으로 그 몫을 살지 현금으로 둘지
  let m;
  if (R.p2 === 'm10') { const c = a.m10_closed; if (c) m = {buy: c.above, why: `${c.month} 월말 10개월선 ${c.above ? '위' : '아래'} ${pct(c.gap_pct, Math.abs(c.gap_pct) < 0.01 ? 3 : 2)}`}; }
  else m = {buy: a.dd_pct <= -30, why: `고점 대비 ${pct(a.dd_pct)} (기준 −30%)`};
  return {key, label: R.label, acts, m};
}
function verdictBar() {
  if (!M) return '';
  const V = ['sp500', 'ndx', 'kospi'].map(sigVerdict);
  const buys = V.flatMap(v => v.acts.filter(x => x.tone === 'good').map(x => `${v.label} ${x.t}${x.stage ? ' (1회)' : ''}`));
  const holds = V.flatMap(v => v.acts.filter(x => x.tone === 'warn').map(x => `${v.label} ${x.t}`));
  const head = buys.length ? `오늘 살 것: ${buys.join(', ')}` : holds.length ? holds.join(', ') : '오늘 새로 살 것은 없습니다';
  const mb = V.filter(v => v.m && v.m.buy), mc = V.filter(v => v.m && !v.m.buy);
  const acc = `<div class="vacc"><span class="eyebrow">이번 달 적립금 (월급날 한 번)</span><p>${mb.length ? `<b>${mb.map(v => v.label).join('·')} 몫은 삽니다</b>` : ''}${mb.length && mc.length ? ' · ' : ''}${mc.length ? `<b>${mc.map(v => v.label).join('·')} 몫은 현금으로 모읍니다</b>` : ''}</p><small>${V.filter(v => v.m).map(v => `${esc(v.label)} ${esc(v.m.why)}`).join(' · ')}. S&P·나스닥은 다음 판정이 이번 달 말 종가입니다.</small></div>`;
  const act = V.filter(v => v.acts.length);
  return `<div class="vbar"><div class="vbh"><span class="eyebrow">오늘 결론 · 우리 규칙</span><b>${esc(head)}</b></div>`
    + (act.length ? `<div class="vbl">${act.map(v => `<div class="vbi"><span class="vbn">${esc(v.label)}</span><div class="vba">${v.acts.map(x => `<span class="vact ${x.tone}">${esc(x.t)}</span><small>${esc(x.why || '')}</small>${x.stage ? `<button type="button" class="mini vdone" data-stage="${v.key}:${x.stage}">샀음</button>` : ''}`).join('')}</div></div>`).join('')}</div>` : '')
    + acc
    + (act.some(v => v.acts.some(x => x.stage)) ? '<p class="vnote">2·3차는 조건이 처음 온 날 한 번만 삽니다. 샀다면 \'샀음\'을 누르면 이 기기에서 더 이상 뜨지 않습니다(원칙 탭 1차 기록 칸에서 되돌릴 수 있음).</p>' : '') + '</div>';
}

// ---------- 오늘 장 분위기 (참고: 거래량·투자자별 순매수) ----------
const KST = () => { const s = M && M.generated_at || ''; const m = s.match(/(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/); return m ? {d: m[1], h: +m[2] + +m[3] / 60} : null; };
function volInfo(sym, us) {
  const a = mk(sym), v = a && a.tech && a.tech.vol; if (!v || !fin(v.ratio)) return null;
  const k = KST();
  // 장중이면 마지막 날 거래량이 덜 쌓였으므로 직전 거래일 값을 씀
  const live = k && (us ? (k.h >= 22.5 || k.h < 6) : (a.asof === k.d && k.h >= 9 && k.h < 15.6));
  const r = live && fin(v.prev_ratio) ? v.prev_ratio : v.ratio, d = live && v.prev_date ? v.prev_date : a.asof;
  return {r, d, word: r >= 1.5 ? '평소보다 많음' : r >= 1.15 ? '조금 많음' : r <= 0.7 ? '평소보다 적음' : '보통', tone: r >= 1.5 ? 'warn' : r <= 0.7 ? 'mute' : 'info'};
}
function flowInfo(mkt) {
  const rows = FL && FL.markets && FL.markets[mkt]; if (!rows || rows.length < 6) return null;
  const last = rows[rows.length - 1], base = rows.slice(-21, -1);
  const avgAbs = k => base.reduce((s, r) => s + Math.abs(r[k]), 0) / base.length;
  const streak = k => { const sg = Math.sign(last[k]); let n = 0; for (let i = rows.length - 1; i >= 0 && Math.sign(rows[i][k]) === sg && sg; i--) n++; return n; };
  const sum5 = k => rows.slice(-5).reduce((s, r) => s + r[k], 0);
  const W = {frg: '외국인', inst: '기관', ind: '개인'};
  const who = ['frg', 'inst', 'ind'].map(k => ({k, n: W[k], v: last[k], x: avgAbs(k) ? Math.abs(last[k]) / avgAbs(k) : null, st: streak(k), s5: sum5(k)}));
  return {date: last.date, who};
}
const eok = v => (v > 0 ? '+' : v < 0 ? '−' : '') + num(Math.abs(v), 0) + '억';
function flowSentence(f) {
  const F0 = f.who[0], big = f.who.filter(w => w.x != null && w.x >= 1.5);
  const s = [];
  s.push(`외국인 ${F0.v >= 0 ? '순매수' : '순매도'} ${eok(F0.v)}${F0.st >= 3 ? `, ${F0.st}일 연속 ${F0.v >= 0 ? '매수' : '매도'}` : ''}.`);
  if (big.length) s.push(big.map(w => `${w.n} 규모가 평소(20일 평균)의 ${w.x.toFixed(1)}배`).join(', ') + '.');
  const buyer = f.who.filter(w => w.v > 0).sort((a, b) => b.v - a.v)[0];
  if (buyer && F0.v < 0) s.push(`판 물량은 주로 ${buyer.n}이 받았습니다.`);
  return s.join(' ');
}
// VIX(미국 공포 지수): 참고 정보. 1990년 이후 같은 구간에서 S&P 500이 이후 어땠는지 함께 보여 줌. 판정에 안 씀
function vixCard() {
  const X = M && M.vix; if (!X || !X.bands) return '';
  const b = X.bands.find(b => X.last >= b.lo && (b.hi == null || X.last < b.hi)); if (!b || !b.m12) return '';
  const tone = X.last >= 20 ? 'warn' : X.last < 15 ? 'mute' : 'info';
  const range = b.hi == null ? `${b.lo} 이상` : `${b.lo}~${b.hi}`;
  const cmp = (v, w, u) => { const d = v - w; return Math.abs(d) < 1.5 ? `평소(${u(w)})와 비슷했` : `평소(${u(w)})보다 ${d > 0 ? '높았' : '낮았'}`; };
  const pc = v => pct(v), pp = v => v + '%';
  const one = `과거 VIX ${range}일 때 S&P 500을 샀다면 1년 뒤 평균 ${pct(b.m12.avg)}로 ${cmp(b.m12.avg, X.all.m12.avg, pc)}고, 오른 확률은 ${b.m12.up}%로 ${cmp(b.m12.up, X.all.m12.up, pp)}습니다. 1년 뒤 수익이 가장 나빴던 경우는 ${pct(b.m12.min)}.`;
  const row = (k, lab) => b[k] ? `<tr><td>${lab}</td><td class="${b[k].avg >= 0 ? 'up' : 'dn'}">${pct(b[k].avg)}</td><td class="sub">${pct(X.all[k].avg)}</td><td>${b[k].up}%</td><td class="sub">${X.all[k].up}%</td></tr>` : '';
  return `<article class="mcard vixcard"><header><b>VIX 공포 지수</b><span class="${X.chg > 0 ? 'dn' : 'up'}">${num(X.last, 2)} <small>${X.chg > 0 ? '+' : ''}${num(X.chg, 2)} · ${esc(X.asof.slice(5).replace('-', '/'))}</small></span></header>`
    + `<div class="mvol"><span>수준</span><span class="vact ${tone}">${esc(b.w)}</span><small>${X.from.slice(0, 4)}년 이후 ${X.n.toLocaleString()}거래일 중 이보다 높았던 날은 ${num(100 - X.pctl, 1)}%뿐</small></div>`
    + `<p class="msent">${esc(one)} <b>매매 신호로 쓰지 않습니다.</b></p>`
    + `<table class="ftab vixtab"><thead><tr><th rowspan="2">산 뒤</th><th colspan="2">평균 수익</th><th colspan="2">오른 확률</th></tr><tr><th>이 구간</th><th>평소</th><th>이 구간</th><th>평소</th></tr></thead><tbody>${row('m1', '1개월')}${row('m3', '3개월')}${row('m12', '1년')}</tbody></table>`
    + `<p class="vixworst">최악 (VIX ${range}일 때 산 경우) · 1개월 <b class="dn">${pct(b.m1.min)}</b> · 3개월 <b class="dn">${pct(b.m3.min)}</b> · 1년 <b class="dn">${pct(b.m12.min)}</b></p>`
    + `<small class="msrc">VIX = S&P 500 옵션 가격에 담긴 앞으로 30일 예상 변동성. 평소 = 1990년 이후 아무 날에나 샀을 때. 기간이 겹치는 날들이라 표본 수(${b.days.toLocaleString()}일)만큼 믿을 만하지는 않음 · ${esc(X.src)}</small></article>`;
}
function moodHTML() {
  if (!M) return '';
  const k = KST();
  const cards = [['^KS11', '코스피', 'KOSPI', false], [null, '코스닥', 'KOSDAQ', false], ['^GSPC', 'S&P500', null, true], ['^NDX', '나스닥100', null, true]].map(([sym, label, mkt, us]) => {
    const a = sym ? mk(sym) : null, v = sym ? volInfo(sym, us) : null, f = mkt ? flowInfo(mkt) : null;
    if (!a && !f) return '';
    const flive = f && k && f.date === k.d && k.h >= 9 && k.h < 15.6;
    const rows = f ? `<table class="ftab"><thead><tr><th></th><th>오늘</th><th>평소 대비</th><th>5일 합</th></tr></thead><tbody>${f.who.map(w => `<tr><td>${w.n}</td><td class="${w.v > 0 ? 'up' : w.v < 0 ? 'dn' : ''}">${eok(w.v)}</td><td>${w.x == null ? '—' : w.x >= 1.5 ? `<b class="hi">${w.x.toFixed(1)}배</b>` : w.x.toFixed(1) + '배'}</td><td class="${w.s5 > 0 ? 'up' : w.s5 < 0 ? 'dn' : ''}">${eok(w.s5)}</td></tr>`).join('')}</tbody></table>` : '';
    return `<article class="mcard"><header><b>${esc(label)}</b>${a ? `<span class="pc ${a.chg_pct > 0 ? 'up' : a.chg_pct < 0 ? 'dn' : ''}">${pct(a.chg_pct, 2)} <small>${esc(a.asof.slice(5).replace('-', '/'))}</small></span>` : ''}</header>`
      + (v ? `<div class="mvol"><span>거래량</span><span class="vact ${v.tone}">${esc(v.word)}</span><small>20일 평균의 ${v.r.toFixed(2)}배 · ${esc(v.d)}</small></div>` : '')
      + (f ? `<p class="msent">${esc(flowSentence(f))}</p>${rows}<small class="msrc">투자자별 순매수(억원) · 평소 대비 = 오늘 규모 ÷ 최근 20거래일 평균 규모 · ${esc(f.date)}${flive ? ' 장중 잠정' : ''} · 네이버 증권</small>` : (us ? '<p class="msent sub">미국은 투자자별 일일 매매가 공개되지 않아 거래량만 봅니다.</p>' : ''))
      + '</article>';
  }).join('') + vixCard();
  return `<section class="mood"><div class="sechead"><h2>오늘 장 분위기</h2><span class="sub">참고용. 매수 규칙에는 넣지 않습니다(넣을지는 12/31 검토 안건).</span></div><div class="mgrid">${cards}</div></section>`;
}

// ---------- 지수 신호 (가로형) ----------
// 상태는 "통과/위반"이 아니라 지금 할 행동으로 표시한다.
// go = 지금 해당 행동을 함, hold = 오늘은 하지 않음, wait = 조건 대기, info = 참고
const SIG_TONE = {go: 'good', hold: 'warn', wait: 'mute', info: 'info'};
const scell = (q, st, word, big, why) => `<div class="sc ${SIG_TONE[st]}"><span class="sq">${esc(q)}</span><span class="sst">${esc(word)}</span><b class="sbig">${esc(big)}</b><p>${esc(why)}</p></div>`;
function sigCells(key) {
  const R = IDX[key], a = mk(R.sym), T = tr[key], c = [];
  if (!a) return {a, c: [scell('시세', 'wait', '시세 없음', '—', '이번 수집에서 시세를 받지 못했습니다.')]};
  // 1. 급등일
  const surge = a.chg_pct > 3;
  c.push(scell('오늘 사도 되나', surge ? 'hold' : 'go', surge ? '오늘은 매수 보류' : '오늘 매수 가능', `오늘 ${pct(a.chg_pct, 2)}`,
    surge ? '하루에 +3%를 넘게 오른 급등일입니다. 규칙상 이런 날은 새로 사지 않습니다.' : '하루 +3%를 넘지 않아 급등일이 아닙니다. 매수 사이드카가 떴는지는 직접 확인하세요.'));
  // 2. 월 적립
  if (R.p2 === 'm10') {
    const m = a.m10_closed, p = a.m10_provisional;
    if (m) {
      const edge = Math.abs(m.gap_pct) < 0.1;
      c.push(scell('이번 달 적립금', m.above ? 'go' : 'hold', m.above ? '적립 매수' : '현금으로 모으기',
        `10개월선 ${m.above ? '위' : '아래'} ${pct(m.gap_pct, Math.abs(m.gap_pct) < 0.01 ? 3 : 2)}`,
        (edge ? `${m.month} 월말 종가(${num(m.close)})와 10개월 평균(${num(m.sma10)})이 거의 같지만, 규칙 문구("위일 때만")대로 ${m.above ? '위라서 삽니다' : '아래라서 현금으로 모읍니다'}. 다음 판정은 이번 달 말 종가.` : `${m.month} 월말 종가가 최근 10개월 평균보다 ${m.above ? '높습니다. 상승 추세로 보고 그달 적립금과 모아둔 현금을 삽니다.' : '낮습니다. 하락 추세로 보고 적립금을 현금으로 모았다가, 평균 위로 올라온 달에 한 번에 삽니다.'}`) + (p && p.month !== m.month ? ` 이번 달(${p.month})은 지금까지 ${p.above ? '위' : '아래'}(${pct(p.gap_pct, 1)}).` : '')));
    }
  } else {
    const ok = a.dd_pct <= -30;
    c.push(scell('이번 달 적립금', ok ? 'go' : 'hold', ok ? '적립 매수' : '현금으로 모으기', `고점 대비 ${pct(a.dd_pct)}`,
      ok ? '고점에서 30% 넘게 내려왔습니다. 코스피는 이때만 적립금과 모아둔 현금으로 삽니다.' : `코스피 적립은 고점 대비 −30% 이하일 때만 삽니다. ${Math.abs(-30 - a.dd_pct).toFixed(1)}%p 더 내려가야 합니다. 그때까지 현금으로 모읍니다.`));
  }
  // 3. 하락장 1차
  const p1 = a.ath * (1 + R.t1 / 100), hit1 = a.dd_pct <= R.t1;
  if (T && T.price) {
    c.push(scell('하락장 1차', 'info', '1차 집행함', num(T.price, 0), `${T.date || '날짜 미입력'}에 1차를 샀다고 기록돼 있습니다. 이제 2·3차 조건을 봅니다.`));
  } else {
    c.push(scell('하락장 1차', hit1 ? 'go' : 'wait', hit1 ? '1차 매수 구간' : '대기', `기준 ${num(p1, 0)}`,
      hit1 ? `고점 ${num(a.ath, 0)}에서 ${R.t1}% 이상 내려왔습니다. 하락장 1차 매수 조건입니다.` : `고점 ${num(a.ath, 0)}(${a.ath_date})에서 ${R.t1}% 내려온 가격입니다. 지금은 고점 대비 ${pct(a.dd_pct)}라 ${Math.abs((p1 / a.last - 1) * 100).toFixed(1)}% 더 내려가야 합니다.` + (R.t1note ? ' (' + R.t1note + ')' : '')));
  }
  // 4. 2·3차
  if (T && T.price) {
    const p2 = T.price * (1 + R.t2 / 100), p3 = T.price * (1 + R.t3 / 100);
    const ftd = a.ftd && a.ftd.ftd_date && T.date && a.ftd.ftd_date >= T.date;
    const cross = a.above_ma200 && a.ma200_last_cross_up && T.date && a.ma200_last_cross_up >= T.date;
    const hit2 = a.last <= p2 || ftd, hit3 = a.last <= p3 || cross;
    c.push(scell('2차 매수', hit2 ? 'go' : 'wait', hit2 ? '2차 조건 도달' : '대기', `${num(p2, 0)} 또는 FTD`,
      hit2 ? (a.last <= p2 ? `1차보다 ${R.t2}% 내려왔습니다(하락 경로).` : `1차 이후 FTD(반등 확인일)가 ${a.ftd.ftd_date}에 나왔습니다(반등 경로).`) + ' 먼저 온 쪽으로 한 번만 삽니다.'
        : `더 빠지면 1차보다 ${R.t2}%인 ${num(p2, 0)}에서(지금보다 ${Math.abs((p2 / a.last - 1) * 100).toFixed(1)}% 아래), 반등하면 FTD가 나온 날에 삽니다. 먼저 오는 쪽 한 번만.`));
    c.push(scell('3차 매수', hit3 ? 'go' : 'wait', hit3 ? '3차 조건 도달' : '대기', `${num(p3, 0)} 또는 200일선`,
      hit3 ? (a.last <= p3 ? `1차보다 ${R.t3}% 내려왔습니다(하락 경로).` : `1차 이후 200일선을 다시 넘었습니다(${a.ma200_last_cross_up}, 반등 경로).`) + ' 먼저 온 쪽으로 한 번만 삽니다.'
        : `더 빠지면 ${num(p3, 0)}에서(지금보다 ${Math.abs((p3 / a.last - 1) * 100).toFixed(1)}% 아래), 반등하면 200일선(${num(a.ma200, 0)}, 지금 ${pct(a.ma200_gap_pct)})을 다시 넘은 날에 삽니다.`));
  } else {
    c.push(scell('2·3차 매수', 'wait', '1차 이후 계산', '—', '2·3차 가격은 1차를 산 가격에서 정해집니다. 1차를 사면 아래 기록 칸에 날짜와 지수 가격을 적으세요.'));
    c.push(scell('추세 참고', 'info', a.above_ma200 ? '200일선 위' : '200일선 아래', `200일선 ${pct(a.ma200_gap_pct)}`,
      `200일 평균 ${num(a.ma200, 0)}. ` + (a.ftd && a.ftd.status ? `FTD 상태: ${a.ftd.status}${a.ftd.ftd_date ? ' (' + a.ftd.ftd_date + ')' : ''}.` : '') + ' 판정에는 쓰지 않는 참고값입니다.'));
  }
  return {a, c};
}
function btcCells() {
  const b = mk(BTC.sym); if (!b) return {a: null, c: []};
  const total = holds.reduce((s, h) => s + (+h.value || 0), 0), share = total ? holds.filter(h => h.type === 'btc').reduce((s, h) => s + (+h.value || 0), 0) / total * 100 : null;
  const p2 = b.ath * (1 + BTC.t2 / 100), hit2 = b.dd_pct <= BTC.t2;
  return {a: b, c: [
    scell('비중 상한', share == null ? 'info' : share <= BTC.cap ? 'go' : 'hold', share == null ? `상한 ${BTC.cap}%` : share <= BTC.cap ? '상한 안' : '상한 초과, 추가 매수 안 함', share == null ? '—' : `내 비중 ${share.toFixed(1)}%`, `비트코인은 전체 자산의 ${BTC.cap}%까지만. 세 번에 나눠 삽니다.`),
    scell('2차 매수', hit2 ? 'go' : 'wait', hit2 ? '2차 조건 도달' : '대기', `기준 ${won(p2)}`, hit2 ? `고점에서 ${BTC.t2}% 넘게 내려왔습니다.` : `고점 ${won(b.ath)}(${b.ath_date})에서 ${BTC.t2}% 내려온 가격입니다. 지금 고점 대비 ${pct(b.dd_pct)}.`),
    scell('3차 매수', b.above_ma200 ? 'go' : 'wait', b.above_ma200 ? '3차 조건 도달' : '대기', `200일선 ${pct(b.ma200_gap_pct)}`, b.above_ma200 ? `200일 평균(${won(b.ma200)}) 위에 있습니다.` : `200일 평균 ${won(b.ma200)}을 다시 넘으면 삽니다.`),
    scell('재평가', 'info', '2027-12-01', '—', '이날 비트코인 원칙 자체를 다시 봅니다.'),
  ]};
}
function sigRow(title, a, c, cur, lines) {
  if (!a) return `<article class="sigrow"><div class="sh"><h3>${esc(title)}</h3><p class="sub">시세 없음</p></div></article>`;
  return `<article class="sigrow"><div class="sh"><div class="sht"><h3>${esc(title)}</h3><small>${esc(a.asof)}</small></div><div class="px">${px(a.last, cur)}</div><div class="chg ${a.chg_pct >= 0 ? 'up' : 'dn'}">${pct(a.chg_pct, 2)} 오늘 · 고점 대비 ${pct(a.dd_pct)}</div>${spark(a, lines || [])}</div><div class="scs">${c.join('')}</div></article>`;
}
function renderOurs() {
  $('#usMeta').textContent = M ? `시세 기준 ${M.generated_at}. 이 화면은 투자 원칙(노션) 문구대로만 판정합니다.` : '시세 없음';
  const rows = ['sp500', 'ndx', 'kospi'].map(key => { const {a, c} = sigCells(key), R = IDX[key]; return sigRow(R.label, a, c, undefined, a ? [{v: a.ath, c: 'var(--mute)'}, {v: a.ath * (1 + R.t1 / 100), c: 'var(--rose)'}] : []); });
  { const {a, c} = btcCells(); rows.push(sigRow('비트코인 (원화)', a, c, 'KRW', a ? [{v: a.ath, c: 'var(--mute)'}, {v: a.ath * (1 + BTC.t2 / 100), c: 'var(--rose)'}] : [])); }
  const legend = `<div class="siglegend"><span class="good">지금 할 행동</span><span class="warn">오늘·이번 달은 하지 않음</span><span class="mute">조건 대기</span><span class="info">참고</span></div>`;
  $('#usCards').innerHTML = verdictBar() + moodHTML() + `<div class="sechead"><h2>규칙별 자세히</h2><span class="sub">위 결론이 어떤 조건에서 나왔는지</span></div>` + legend + rows.join('');
  const P = usPortfolio(holds), tu = tally(P.us);
  $('#usPfScore').innerHTML = holds.length ? scoreBox('us', '우리 규칙 통과', tallyTxt(tu), '레버리지·테마·산 이유·사이클·비중·비트코인') : '';
  $('#usPf').innerHTML = holds.length ? `<div class="col us">${P.us.map(o => row(o.s, o.t, o.d)).join('')}</div><h3 class="mt3">종목별</h3>${holdScoreTable(usHold)}` : '<p class="sub">위에 보유 내역을 넣으면 점검합니다.</p>';
  $('#usRules').innerHTML = `<div class="col us">${US_RULES.map(([k, v]) => info(k, v)).join('')}</div>`;
  renderTr();
}
function renderOursBuy() {
  const type = draft.type, amt = +draft.amt || 0, why = draft.why, t = TYPES[type] || {};
  const key = t.idx, R = key ? IDX[key] : null, a = R ? mk(R.sym) : (type === 'btc' ? mk(BTC.sym) : null);
  const us = [];
  if (R) {
    if (!a) us.push({s: 'warn', t: '급등일', d: '시세 없음'});
    else us.push({s: a.chg_pct > 3 ? 'bad' : 'ok', t: `급등일: ${R.label} 오늘 ${pct(a.chg_pct, 2)}`, d: '+3% 초과면 오늘은 사지 않음'});
  } else us.push({s: 'na', t: '급등일', d: '지수형이 아니어서 자동 판정 대상 아님'});
  us.push({s: draft.sidecar ? 'bad' : 'ok', t: '매수 사이드카 없음', d: '직접 확인한 값'});
  if (why === 'monthly') {
    us.push({s: isIdx(type) ? 'ok' : 'bad', t: '새 돈은 핵심 지수에만', d: isIdx(type) ? '' : '위성 종목(개별·테마·레버리지)에는 새 돈을 넣지 않음'});
    if (R && a) {
      if (R.p2 === 'm10') { const c = a.m10_closed; const edge = c && Math.abs(c.gap_pct) < 0.1; us.push({s: c && c.above ? 'ok' : 'bad', t: `월 적립 10개월선: ${c ? c.month + ' 월말 ' + (c.above ? '위' : '아래') + ' ' + pct(c.gap_pct, 3) : '데이터 없음'}`, d: (edge ? '경계값(차이 0.1% 미만), 규칙 문구대로 판정. ' : '') + (c && !c.above ? '현금으로 모아두고, 10개월선 위로 올라온 달에 한 번에 매수' : '')}); }
      else us.push({s: a.dd_pct <= -30 ? 'ok' : 'bad', t: `월 적립 · 코스피 고점 대비 ${pct(a.dd_pct)} (기준 −30%)`, d: a.dd_pct <= -30 ? '' : '−30%가 될 때까지 현금으로 모아둠'});
    }
  } else if (why === 'tranche') {
    us.push({s: isIdx(type) ? 'ok' : 'bad', t: '추가 매수는 지수에만', d: isIdx(type) ? '' : '레버리지·개별 종목은 추가 매수하지 않음'});
    if (R && a) {
      const T = tr[key];
      if (!T || !T.price) us.push({s: a.dd_pct <= R.t1 ? 'ok' : 'bad', t: `하락장 1차: 고점 대비 ${pct(a.dd_pct)} (기준 ${R.t1}%)`, d: R.t1note || ''});
      else {
        const p2 = T.price * (1 + R.t2 / 100);
        const ftd = a.ftd && a.ftd.ftd_date && T.date && a.ftd.ftd_date >= T.date;
        us.push({s: a.last <= p2 || ftd ? 'ok' : 'bad', t: `하락장 2차: 하락 경로 ${num(p2, 0)} ${a.last <= p2 ? '도달' : '미도달'} · 반등 경로 FTD ${ftd ? '발생' : '미발생'}`, d: '먼저 오는 쪽에서 한 번만. 3차는 위 지수 신호 참고'});
      }
    }
  } else if (why === 'btc') {
    us.push({s: type === 'btc' ? 'ok' : 'bad', t: '비트코인 단계 매수', d: type === 'btc' ? (a ? `2차 조건 고점 대비 ${BTC.t2}% (현재 ${pct(a.dd_pct)}) · 3차 200일선 회복 (${a.above_ma200 ? '회복' : '전'})` : '') : '비트코인이 아닌 상품'});
  } else {
    us.push({s: 'bad', t: '규칙 밖 매매', d: '규칙에 없는 이유로는 사지 않음'});
  }
  us.push({s: draft.event ? 'ok' : 'bad', t: '이벤트 대비', d: draft.event ? '' : '결과별 행동을 먼저 정함'});
  if (t.sat) us.push({s: draft.reason ? 'ok' : 'bad', t: '산 이유 기록'});
  if (t.lev && draft.cyclical) us.push({s: 'bad', t: '사이클 자산에 레버리지'});
  const after = holds.concat([{name: '이번 매수', type, value: amt, theme: (draft.theme || '').trim(), cyclical: draft.cyclical, reason: draft.reason ? 'y' : '', exit: ''}]);
  const P = usPortfolio(after);
  if (holds.length && P.total) {
    if (t.lev) us.push({s: P.lev <= 5 ? 'ok' : 'bad', t: `매수 후 레버리지 ${P.lev.toFixed(1)}% (5% 이하)`});
    if (t.sat) { const th = P.us.find(x => x.t.startsWith('테마당')); if (th) us.push({s: th.s, t: '매수 후 ' + th.t, d: th.d}); }
    if (type === 'btc') us.push({s: P.btc <= BTC.cap ? 'ok' : 'bad', t: `매수 후 비트코인 ${P.btc.toFixed(1)}% (7% 이하)`});
    us.push({s: P.eq >= 85 && P.eq <= 90 ? 'ok' : 'warn', t: `매수 후 주식 비중 ${P.eq.toFixed(1)}% (85–90%)`});
  } else us.push({s: 'na', t: '매수 후 비중 점검', d: '내 자산에 보유 내역을 넣으면 계산'});
  const tu = tally(us), bad = us.filter(x => x.s === 'bad').length;
  $('#usBuyScore').innerHTML = scoreBox('us', '우리 규칙 통과', tallyTxt(tu), '위반 ' + bad + '개');
  $('#usBuy').innerHTML = `<p><b>${bad ? '우리 규칙상 지금은 사지 않습니다.' : '우리 규칙상 살 수 있습니다.'}</b></p><div class="col us">${us.map(o => row(o.s, o.t, o.d)).join('')}</div>`;
}
function renderTr() {
  $('#trForm').innerHTML = Object.entries(IDX).map(([k, R]) => {
    const T = tr[k] || {};
    return `<fieldset><legend>${esc(R.label)} 1차</legend>
      <label>날짜<input type="date" id="tr_${k}_d" value="${esc(T.date || '')}"></label>
      <label>지수 가격<input type="number" step="0.01" min="0" id="tr_${k}_p" value="${esc(T.price || '')}"></label>
      ${T.price ? `<label class="fchk"><input type="checkbox" id="tr_${k}_s2"${stageDone(k, 2) ? ' checked' : ''}> 2차 샀음</label><label class="fchk"><input type="checkbox" id="tr_${k}_s3"${stageDone(k, 3) ? ' checked' : ''}> 3차 샀음</label>` : ''}</fieldset>`;
  }).join('') + '<div class="actions wide"><button class="primary" id="trSave" type="button">1차 기록 저장</button><span class="msg" id="trMsg" role="status"></span></div>';
  $('#trSave').addEventListener('click', () => {
    for (const k of Object.keys(IDX)) {
      const d = $(`#tr_${k}_d`).value, p = +$(`#tr_${k}_p`).value;
      if (p > 0) tr[k] = {date: d, price: p}; else delete tr[k];
      for (const n of [2, 3]) { const cb = $(`#tr_${k}_s${n}`); if (cb && tr[k]) markStage(k, n, cb.checked); }
    }
    const ok = store.set('sd.tr', tr);
    renderOurs(); renderOursBuy();
    $('#trMsg').textContent = ok ? '저장했습니다. 위 지수 신호에 2·3차 가격이 표시됩니다.' : '저장하지 못했습니다.';
  });
}

// =====================================================================
// 관점 2: 버핏 (서한 원칙만)
// =====================================================================
function bzPortfolio(H) {
  const total = H.reduce((s, h) => s + (+h.value || 0), 0);
  const share = f => total ? H.filter(f).reduce((s, h) => s + (+h.value || 0), 0) / total * 100 : 0;
  const bz = [];
  if (!total) return {bz, total};
  const lev = share(h => h.type === 'lev');
  bz.push({s: lev === 0 ? 'ok' : 'bad', t: `빌린 돈·레버리지 0% (현재 ${lev.toFixed(1)}%)`, d: '"with no aid from leverage" (1987), "borrowed money has no place in the investor\'s tool kit" (2014)'});
  const np = share(h => TYPES[h.type] && TYPES[h.type].np);
  bz.push({s: np === 0 ? 'ok' : 'warn', t: `비생산 자산(금·비트코인) ${np.toFixed(1)}%`, d: '현금흐름이 없는 자산은 피함 (2011, 2018)'});
  const ix = share(h => isIdx(h.type) || h.type === 'mix50');
  bz.push({s: ix >= 90 ? 'ok' : 'warn', t: `저비용 지수형 비중 ${ix.toFixed(1)}%`, d: '참고선: 비전문가 권고 S&P 지수 90% + 단기국채 10% (2013)'});
  const not10 = H.filter(h => !['cash', 'bond'].includes(h.type) && (h.type === 'lev' || !h.hold10));
  bz.push({s: not10.length ? 'warn' : 'ok', t: '모든 보유를 10년 들고 갈 수 있다', d: not10.length ? '해당 안 됨: ' + not10.map(h => h.name).join(', ') + ' ("ten minutes", 1996)' : '"ten minutes" (1996)'});
  const noUnd = H.filter(h => (h.type === 'stock' || h.type === 'theme') && !h.understand);
  bz.push({s: H.some(h => h.type === 'stock' || h.type === 'theme') ? (noUnd.length ? 'warn' : 'ok') : 'na', t: '개별·테마는 능력 범위 안', d: noUnd.length ? '설명 못 함 표시: ' + noUnd.map(h => h.name).join(', ') + ' (1989, 1999)' : '(1989, 1999)'});
  const withTer = H.filter(h => h.ter !== '' && h.ter != null && !isNaN(+h.ter));
  const terV = withTer.reduce((s, h) => s + (+h.value || 0), 0);
  const ter = terV ? withTer.reduce((s, h) => s + (+h.value || 0) * +h.ter, 0) / terV : null;
  bz.push({s: 'na', t: ter == null ? '가중 평균 보수: 입력 없음' : `가중 평균 보수 ${ter.toFixed(3)}% (입력한 종목 ${withTer.length}개 기준)`, d: '보수 1%가 77년 결과를 절반으로 (2018). 버핏은 기준 숫자를 주지 않음'});
  return {bz, total};
}
function bzHold(h) {
  const t = TYPES[h.type] || {}, bz = [];
  if (!['cash', 'bond'].includes(h.type)) {
    bz.push({s: t.lev ? 'bad' : 'ok'});
    bz.push({s: t.np ? 'bad' : 'ok'});
    bz.push({s: !t.lev && h.hold10 ? 'ok' : 'bad'});
    bz.push({s: isIdx(h.type) || h.type === 'mix50' ? 'ok' : (h.understand ? 'warn' : 'bad')});
  }
  return tally(bz);
}
const BZ_RULES = [
  ['가격 신호', '가격 움직임으로 사고팔지 않음 (1987). 예측은 쓸모없는 것보다 나쁨 (2022)'],
  ['꾸준한 매수', '비전문가는 저비용 지수를 오래 나눠 삼 (1993, 1996, 2013). 들락날락은 실수 (2012)'],
  ['하락', '계속 살 사람에게 하락은 이득 (1997). 현금은 탄약 (1980)'],
  ['레버리지', '0%. "times zero" (2022)'],
  ['비생산 자산', '금·코인처럼 현금흐름 없는 자산은 피함 (2011, 2018)'],
  ['보유 기간', '10년 들 생각 없으면 10분도 갖지 말 것 (1996). 잘 되는 건 팔지 않음 (1988)'],
  ['능력 범위', '설명할 수 있는 사업만 (1989, 1999)'],
  ['비용', '보수 1%가 결과를 절반으로 (2018)'],
  ['성과 평가', '최소 5년, 비교 대상은 S&P (1983)'],
];
function renderBuffett() {
  const P = bzPortfolio(holds), tb = tally(P.bz);
  $('#bzPfScore').innerHTML = holds.length ? scoreBox('bz', '버핏 관점 통과', tallyTxt(tb), '서한 기준') : '';
  $('#bzPf').innerHTML = holds.length ? `<div class="col bz">${P.bz.map(o => row(o.s, o.t, o.d)).join('')}</div><h3 class="mt3">종목별</h3>${holdScoreTable(bzHold)}` : '<p class="sub">위에 보유 내역을 넣으면 점검합니다.</p>';
  const br = $('#bzRules'); if (br) br.innerHTML = `<div class="col bz">${BZ_RULES.map(([k, v]) => info(k, v)).join('')}</div>`;
}
function renderBuffettBuy() {
  const type = draft.type, t = TYPES[type] || {}, bz = [];
  bz.push({s: t.lev ? 'bad' : 'ok', t: '빌린 돈·레버리지 아님', d: '(1987, 1989, 2014, 2022)'});
  bz.push({s: t.np ? 'bad' : 'ok', t: '생산 자산', d: '금·비트코인처럼 현금흐름 없는 자산은 피함 (2011, 2018)'});
  bz.push({s: !t.lev && draft.hold10 ? 'ok' : 'bad', t: '10년 보유', d: '"10년 들 생각 없으면 10분도 갖지 마라" (1996)'});
  bz.push({s: isIdx(type) || type === 'mix50' ? 'ok' : 'warn', t: '저비용 지수형', d: '비전문가는 저비용 지수를 나눠서 (1993, 1996, 2013)'});
  bz.push({s: draft.forecast ? 'bad' : 'ok', t: '예측에 근거하지 않음', d: '단기 예측은 쓸모없음 (1980, 2022)'});
  bz.push({s: draft.sellwin ? 'bad' : 'ok', t: '잘 되는 걸 팔아 사지 않음', d: '꽃을 자르고 잡초에 물 주기 (1988)'});
  const tb = tally(bz), bad = bz.filter(x => x.s === 'bad').length;
  $('#bzBuyScore').innerHTML = scoreBox('bz', '버핏 관점 통과', tallyTxt(tb), '위반 ' + bad + '개');
  $('#bzBuy').innerHTML = `<p><b>${bad ? '버핏 원칙에 어긋나는 항목이 있습니다.' : '버핏 원칙에 어긋나는 항목이 없습니다.'}</b></p><div class="col bz">${bz.map(o => row(o.s, o.t, o.d)).join('')}</div>`;
}

// =====================================================================
// 관점 3: 매수 판단 (품질 · 가격 · 시점 · 위험 분리, 계산식 고정)
// =====================================================================
// 기준표: 방향 high = 클수록 좋음, low = 작을수록 좋음. [기준값, 원점수] 순서로 검사.
const MET = {
  de:  {l: '총부채 / 자본', dir: 'low',  cuts: [[0.5, 5], [1, 4], [1.5, 3], [2, 2], [3, 1]], f: v => num(v * 100, 0) + '%', crit: '50% 이하 5 · 100% 4 · 150% 3 · 200% 2 · 300% 1 · 초과 0'},
  cr:  {l: '유동비율', dir: 'high', cuts: [[2, 5], [1.5, 4], [1.2, 3], [1, 2], [0.8, 1]], f: v => num(v, 2) + '배', crit: '2배 이상 5 · 1.5 4 · 1.2 3 · 1.0 2 · 0.8 1 · 미만 0'},
  fcf: {l: '잉여현금흐름 / 순이익', dir: 'high', cuts: [[1, 5], [0.8, 4], [0.6, 3], [0.4, 2], [1e-9, 1]], f: v => num(v * 100, 0) + '%', crit: '100% 이상 5 · 80% 4 · 60% 3 · 40% 2 · 0 초과 1 · 이하 0'},
  rev: {l: '매출 증가율 (최근 4개 분기 vs 1년 전)', dir: 'high', cuts: [[0.3, 5], [0.15, 4], [0.05, 3], [0, 2], [-0.1, 1]], f: v => pct(v * 100), crit: '+30% 이상 5 · +15% 4 · +5% 3 · 0% 2 · −10% 1 · 미만 0'},
  opm: {l: '영업이익률', dir: 'high', cuts: [[0.3, 5], [0.2, 4], [0.12, 3], [0.06, 2], [1e-9, 1]], f: v => num(v * 100, 1) + '%', crit: '30% 이상 5 · 20% 4 · 12% 3 · 6% 2 · 0 초과 1 · 이하 0'},
  roe: {l: 'ROE (순이익 / 자본)', dir: 'high', cuts: [[0.25, 5], [0.15, 4], [0.1, 3], [0.05, 2], [1e-9, 1]], f: v => num(v * 100, 1) + '%', crit: '25% 이상 5 · 15% 4 · 10% 3 · 5% 2 · 0 초과 1 · 이하 0'},
};
// 정성 체크: 뉴스·공시로 사실 여부만 판정 (qual/<종목>.json). auto = 재무에서 자동 판정.
// mode minus = 5점에서 시작해 해당하면 감점, plus = 0점에서 해당하면 가점. 최저 0, 최고 5.
const QCHK = {
  gov: {mode: 'minus', list: [
    {id: 'g1', l: '경영진·이사회 대상 조사·소송·내부조사 진행 중', pt: 2},
    {id: 'g2', l: '최근 12개월 내부통제 중대한 취약점 공시', pt: 1},
    {id: 'g3', l: '최근 12개월 공시 지연(NT 10-Q/10-K)', pt: 1, auto: true},
    {id: 'g4', l: '최근 12개월 CEO·CFO 교체·사임', pt: 1},
    {id: 'g5', l: '차등의결권·지배주주 구조 (소액주주 견제 약함)', pt: 1},
  ]},
  moat: {mode: 'plus', list: [
    {id: 'c1', l: '주력 시장 1위 (출처 있는 점유율·규모 근거)', pt: 1},
    {id: 'c2', l: '전환 비용·생태계·네트워크 효과', pt: 1},
    {id: 'c3', l: '매출총이익률 50% 이상 (가격 결정력 대리지표)', pt: 1, auto: true},
    {id: 'c4', l: '최근 12개월 새 세대 제품 출시·출하', pt: 1},
    {id: 'c5', l: '주요 고객이 대체재를 직접 만들지 않음', pt: 1},
  ]},
  biz: {mode: 'minus', list: [
    {id: 'r1', l: '한 사업부문이 매출의 70% 이상', pt: 1},
    {id: 'r2', l: '고객 한 곳이 매출의 10% 이상', pt: 1},
    {id: 'r3', l: '주요 시장에 새 규제·수출 제한', pt: 1},
    {id: 'r4', l: '대체하기 어려운 단일 핵심 공급처', pt: 1},
    {id: 'r5', l: '규제 당국 제재 절차 진행 중 (예비 판단 이상)', pt: 1},
  ]},
};
const ITEMS = [
  {k: 'fin', l: '재무 안정성', w: 25, m: ['de', 'cr', 'fcf']},
  {k: 'grow', l: '성장성', w: 15, m: ['rev']},
  {k: 'prof', l: '수익성', w: 20, m: ['opm', 'roe']},
  {k: 'gov', l: '경영진·거버넌스', w: 15, q: 'gov'},
  {k: 'moat', l: '경쟁우위·제품', w: 15, q: 'moat'},
  {k: 'biz', l: '사업 위험', w: 10, q: 'biz'},
];
const QUAL_STALE_DAYS = 90;
const GRADE = s => s >= 85 ? 'A' : s >= 70 ? 'B' : s >= 55 ? 'C' : 'D';
function cutScore(m, v) {
  const d = MET[m];
  for (const [c, s] of d.cuts) if (d.dir === 'high' ? v >= c : v <= c) return s;
  return 0;
}
function metricValue(m, fi) {
  const r = fi.ratios || {}, b = fi.bs || {};
  if (m === 'de') {
    if (b.equity && b.equity.val <= 0) return {v: null, s: 0, txt: '자본잠식 (자본 ≤ 0)'};
    return fin(r.debt_to_equity) ? {v: r.debt_to_equity} : null;
  }
  if (m === 'cr') return fin(r.current_ratio) ? {v: r.current_ratio} : null;
  if (m === 'fcf') {
    const t = fi.ttm || {};
    if (t.net && t.net.val <= 0) return {v: null, s: 0, txt: '순이익 ≤ 0'};
    return fin(r.fcf_to_net) ? {v: r.fcf_to_net} : null;
  }
  if (m === 'rev') return fin(r.rev_yoy) ? {v: r.rev_yoy} : null;
  if (m === 'opm') return fin(r.op_margin) ? {v: r.op_margin} : null;
  if (m === 'roe') {
    if (b.equity && b.equity.val <= 0) return {v: null, s: 0, txt: '자본잠식'};
    return fin(r.roe) ? {v: r.roe} : null;
  }
  return null;
}
// 정성 체크 하나 → {hit: true/false/null, ev, src, auto}
function qualCheck(c, fi, ql) {
  if (c.id === 'g3') {
    if (!fi || !Array.isArray(fi.late_filings_12m)) return {hit: null, ev: '이 시장은 자동 확인하지 않음', src: [], auto: true};
    const L = fi.late_filings_12m;
    return {hit: L.length > 0, ev: L.length ? L.map(x => `${x.form} ${x.date}`).join(', ') : '없음 (SEC 공시 목록)', src: [], auto: true};
  }
  if (c.id === 'c3') {
    const g = fi && fi.ratios ? fi.ratios.gross_margin : null;
    if (!fin(g)) return {hit: null, ev: '매출총이익 데이터 없음', src: [], auto: true};
    return {hit: g >= 0.5, ev: `최근 4개 분기 매출총이익률 ${num(g * 100, 1)}%`, src: [], auto: true};
  }
  const x = ql && ql.checks ? ql.checks[c.id] : null;
  if (!x) return {hit: null, ev: ql ? '조사 파일에 항목 없음' : '조사 파일 없음', src: []};
  return {hit: x.hit === true ? true : x.hit === false ? false : null, ev: x.ev || '', src: x.src || []};
}
function qualItem(key, fi, ql) {
  const def = QCHK[key];
  const subs = def.list.map(c => ({...c, ...qualCheck(c, fi, ql)}));
  const known = subs.filter(x => x.hit != null), un = subs.length - known.length;
  // 판정된 체크가 절반 미만이면 점수에 넣지 않음
  if (known.length * 2 < subs.length) return {subs, raw: null, un, why: '판정된 체크가 절반 미만'};
  let raw = def.mode === 'minus' ? 5 : 0;
  known.forEach(x => { if (x.hit) raw += def.mode === 'minus' ? -x.pt : x.pt; });
  return {subs, raw: Math.max(0, Math.min(5, raw)), un};
}
function quality(fi, ql) {
  const items = ITEMS.map(it => {
    if (it.q) {
      const r = qualItem(it.q, fi, ql);
      return {...it, ...r, pts: r.raw == null ? null : r.raw / 5 * it.w};
    }
    const subs = it.m.map(m => {
      const mv = metricValue(m, fi);
      if (!mv) return {m, un: true};
      const s = mv.s != null ? mv.s : cutScore(m, mv.v);
      return {m, s, txt: mv.txt || MET[m].f(mv.v)};
    });
    const have = subs.filter(x => !x.un);
    const raw = have.length ? have.reduce((a, x) => a + x.s, 0) / have.length : null;
    return {...it, subs, raw, pts: raw == null ? null : raw / 5 * it.w};
  });
  const used = items.filter(x => x.raw != null), wUsed = used.reduce((a, x) => a + x.w, 0);
  const score = wUsed ? used.reduce((a, x) => a + x.pts, 0) / wUsed * 100 : null;
  const conf = wUsed >= 80 ? '높음' : wUsed >= 60 ? '보통' : '낮음';
  return {items, score, wUsed, conf, grade: score == null ? null : GRADE(score)};
}

function gpPickOptions() { return stockList(); }
let gpSel = store.get('sd.gp', '');
const QL = {};  // 종목 → 정성 조사 파일 (없으면 null)
async function loadQual(sym) {
  if (sym in QL) return;
  if (M && Array.isArray(M.qual) && !M.qual.some(x => x.symbol === sym)) { QL[sym] = null; return; }  // 조사 파일 없음 (목록 기준)
  QL[sym] = undefined;
  try { QL[sym] = await getJSON('qual/' + encodeURIComponent(sym) + '.json'); } catch (e) { QL[sym] = null; }
  renderStock(); renderHome();
}
$('#gpPick').addEventListener('change', () => { gpSel = $('#gpPick').value; store.set('sd.gp', gpSel); renderGpt(); });

function renderGpt() {
  const list = gpPickOptions();
  if (!list.find(m => m.symbol === gpSel)) gpSel = list.length ? list[0].symbol : '';
  $('#gpPick').innerHTML = stockOptions(list, gpSel);
  $('#gpMeta').textContent = F ? `재무 수집 ${F.generated_at}` : '재무 파일을 아직 불러오지 못했습니다.';
  const body = $('#gpBody');
  if (!gpSel) { body.innerHTML = '<p class="sub">위 검색칸에서 종목을 고르세요.</p>'; return; }
  const a = mk(gpSel), f = F && F.stocks ? F.stocks[gpSel] : null, fi = f && f.fin;
  if (!a) { body.innerHTML = '<p class="sub">이 종목의 시세가 아직 없습니다. 자동 수집 뒤 다시 보세요.</p>'; return; }
  const cur = a.currency;
  const errs = f ? f.errors || [] : [{part: '재무', error: '아직 수집 전'}];
  let html = '';

  // ---- 요약: 네 가지 판정을 따로
  const J = judgeCore(gpSel), ql = J.ql, Q = J.Q, ph = J.ph, pn = J.pn, rr = J.rr;
  html += J.boxes + '<p class="sub">네 칸은 서로 합치지 않습니다. 각 칸의 계산식은 아래에 있습니다.</p>';

  // ---- PART I 재무
  html += `<h2 class="mt">1. 재무 (최근 4개 분기 합)</h2>`;
  if (!fi) html += `<p class="sub">재무 없음: ${esc(errs.map(e => e.part + ' ' + e.error).join(' / '))}</p>`;
  else {
    const t = fi.ttm || {}, tp = fi.ttm_prev || {}, b = fi.bs || {};
    const lines = [['매출', 'revenue'], ['매출총이익', 'gross'], ['영업이익', 'op'], ['순이익', 'net'], ['EPS (' + (fi.eps_kind || '') + ')', 'eps'], ['영업현금흐름', 'ocf'], ['설비투자', 'capex'], ['잉여현금흐름 = 영업현금흐름 − 설비투자', 'fcf']];
    html += `<p class="sub">출처 ${esc(fi.source)} · ${esc(fi.company || '')} · 결산월 ${esc(fi.fiscal_year_end_mmdd || '—')}${fi.fs_div ? ' · ' + esc(fi.fs_div) : ''}. * 표시는 누적값의 차이로 만든 분기가 포함된 값. 공시일은 그 숫자가 처음 공시된 날(뒤 공시에서 고쳐진 값이 있으면 값은 최신 공시 기준).</p>
    <div class="scroll"><table class="tbl"><thead><tr><th>항목</th><th class="n">값</th><th>기간</th><th class="n">1년 전</th><th class="n">변화</th><th>공시일</th></tr></thead><tbody>${lines.map(([l, k]) => {
      const x = t[k]; if (!x) return `<tr><td>${esc(l)}</td><td class="n">—</td><td colspan="4" class="sub">미확인</td></tr>`;
      const p = tp[k], isE = k === 'eps', v = k === 'capex' ? -Math.abs(x.val) : x.val;
      const ch = p && p.val > 0 && x.val > 0 && k !== 'capex' ? pct((x.val / p.val - 1) * 100) : '—';
      return `<tr><td>${esc(l)}</td><td class="n">${isE ? eps(v, cur) : money(v, fi.currency)}${x.derived ? '*' : ''}</td><td>4개 분기 · ~${esc(x.end)} 종료</td><td class="n">${p ? (isE ? eps(p.val, cur) : money(k === 'capex' ? -Math.abs(p.val) : p.val, fi.currency)) : '—'}</td><td class="n">${ch}</td><td>${esc(x.first || x.filed || '')}</td></tr>`;
    }).join('')}</tbody></table></div>`;
    const bl = [['총자산', 'assets'], ['총부채', 'liab'], ['자본', 'equity'], ['유동자산', 'cur_assets'], ['유동부채', 'cur_liab']];
    html += `<h3 class="mt3">재무상태 (분기말 시점)</h3><div class="scroll"><table class="tbl"><thead><tr><th>항목</th><th class="n">값</th><th>기준일</th></tr></thead><tbody>${bl.map(([l, k]) => b[k] ? `<tr><td>${esc(l)}</td><td class="n">${money(b[k].val, fi.currency)}${b[k].derived ? '*' : ''}</td><td>${esc(b[k].end)}</td></tr>` : `<tr><td>${esc(l)}</td><td class="n">—</td><td class="sub">미확인</td></tr>`).join('')}</tbody></table></div>`;
    // 분기 표
    const qs = fi.quarters || {}, ends = [...new Set([].concat(...['revenue', 'op', 'eps'].map(k => (qs[k] || []).map(x => x[0]))))].sort().slice(-8);
    const qv = (k, e) => (qs[k] || []).find(x => x[0] === e);
    html += `<h3 class="mt3">분기별 (3개월 값)</h3><div class="scroll"><table class="tbl"><thead><tr><th>분기 종료일</th><th class="n">매출</th><th class="n">영업이익</th><th class="n">영업이익률</th><th class="n">EPS</th><th>공시일</th></tr></thead><tbody>${ends.map(e => {
      const rv = qv('revenue', e), op = qv('op', e), ep = qv('eps', e);
      return `<tr><td>${esc(e)}</td><td class="n">${rv ? money(rv[1], fi.currency) + (rv[3] ? '*' : '') : '—'}</td><td class="n">${op ? money(op[1], fi.currency) + (op[3] ? '*' : '') : '—'}</td><td class="n">${rv && op && rv[1] ? num(op[1] / rv[1] * 100, 1) + '%' : '—'}</td><td class="n">${ep ? eps(ep[1], cur) + (ep[3] ? '*' : '') : '—'}</td><td>${esc((rv || op || ep || [])[2] || '')}</td></tr>`;
    }).join('')}</tbody></table></div><p class="sub">EPS는 주식분할을 반영해 현재 주식 수 기준으로 맞췄습니다(분할 전에 공시된 값만 나눔).</p>`;
  }

  // ---- 품질 등급
  html += `<h2 class="mt">2. 기업 품질 등급</h2>`;
  if (Q) {
    html += `<p class="sub">숫자 3개 항목(60점)은 공시 재무로 자동 채점, 정성 3개 항목(40점)은 뉴스·공시로 사실 여부를 판정한 체크리스트로 채점합니다. 총점 = Σ(원점수 ÷ 5 × 배점) ÷ 반영된 배점 합 × 100. 미확인 항목은 0점으로 넣지 않고 빼며, 대신 신뢰도를 낮춥니다(반영 80 이상 높음 · 60 이상 보통 · 미만 낮음). 등급 A 85 이상 · B 70 · C 55 · D 미만.</p>
    <div class="scroll"><table class="tbl"><thead><tr><th>항목</th><th class="n">배점</th><th>지표 (값 → 원점수)</th><th class="n">원점수</th><th class="n">환산</th></tr></thead><tbody>${Q.items.map(it => `<tr><td>${esc(it.l)}${it.q ? '<br><span class="sub">정성</span>' : ''}</td><td class="n">${it.w}</td><td>${it.q ? `${QCHK[it.q].mode === 'minus' ? '5점에서 감점' : '0점에서 가점'}${it.un ? ` · 미확인 ${it.un}개` : ''}${it.why ? ` · ${esc(it.why)}` : ''} (아래 체크리스트)` : it.subs.map(s => s.un ? `${esc(MET[s.m].l)}: 미확인` : `${esc(MET[s.m].l)}: ${esc(s.txt)} → ${s.s}`).join('<br>')}</td><td class="n">${it.raw == null ? '미확인' : num(it.raw, 2)}</td><td class="n">${it.pts == null ? '—' : num(it.pts, 1)}</td></tr>`).join('')}
    <tr><td><b>합계</b></td><td class="n">${Q.wUsed}</td><td></td><td></td><td class="n"><b>${Q.score == null ? '—' : num(Q.score, 1)}</b></td></tr></tbody></table></div>
    <h3 class="mt3">정성 체크리스트</h3>${qualMeta(ql)}${Q.items.filter(it => it.q).map(it => `<h4>${esc(it.l)} <span class="sub">${it.raw == null ? '미확인' : num(it.raw, 0) + ' / 5'}</span></h4><div class="rows">${it.subs.map(c => `<div class="r">${c.hit == null ? tag('un') : c.hit === (QCHK[it.q].mode === 'plus') ? `<span class="tag ok">${c.hit ? '가점' : '감점 없음'}</span>` : `<span class="tag bad">${c.hit ? '감점' : '가점 없음'}</span>`}<div><b>${esc(c.l)} → ${c.hit == null ? '미확인' : c.hit ? `해당 (${QCHK[it.q].mode === 'minus' ? '−' : '+'}${c.pt})` : '해당 없음'}${c.auto ? ' · 자동' : ''}</b><span class="d">${esc(c.ev)}${c.auto ? (c.id === 'g3' ? ' · 출처: SEC 공시 목록' : ' · 출처: 위 1번 재무') : srcLinks(ql, c.src)}</span></div></div>`).join('')}</div>`).join('')}
    <details class="crit"><summary>원점수 기준표</summary>${Object.values(MET).map(d => info(d.l, d.crit)).join('')}${Object.entries(QCHK).map(([k, d]) => info(ITEMS.find(x => x.q === k).l, d.mode === 'minus' ? '5점에서 시작, 해당 항목마다 감점, 최저 0' : '0점에서 시작, 해당 항목마다 +1, 최고 5', d.list.map(c => `${c.l} (${d.mode === 'minus' ? '−' : '+'}${c.pt})`).join(' · '))).join('')}${info('정성 판정 원칙', '사실만 판정', '해당 여부는 출처가 있는 사실로만 정합니다. 의혹·전망은 해당으로 치지 않습니다. 근거를 못 찾으면 미확인. 판정된 체크가 절반 미만인 항목은 점수에서 뺍니다.')}</details>`;
    html += qualSections(ql);
  } else html += '<p class="sub">재무가 없어 계산하지 않습니다.</p>';

  // ---- 가격
  html += `<h2 class="mt">4. 가격 (밸류에이션)</h2>`;
  if (pn) {
    html += `<div class="rows">${info('현재 PER', pn.per ? `${num(pn.per, 2)}배` : '계산 불가 (EPS ≤ 0)', `${px(pn.price, cur)} (${pn.price_date} 종가) ÷ 최근 4개 분기 EPS ${eps(pn.eps, cur)} (~${pn.eps_end} 종료). 남이 계산한 PER이 아니라 공시 EPS로 직접 계산`)}</div>`;
    const hs = [fi.per_hist_5y, fi.per_hist_10y].filter(Boolean);
    html += `<h3 class="mt3">과거 PER 분포</h3><p class="sub">매일의 종가를 그날까지 공시된 최근 4개 분기 EPS로 나눈 값. EPS가 0 이하인 날은 제외.</p><div class="scroll"><table class="tbl"><thead><tr><th>기간</th><th class="n">표본(일)</th><th class="n">10%</th><th class="n">25%</th><th class="n">중앙값</th><th class="n">75%</th><th class="n">90%</th><th class="n">현재 위치</th></tr></thead><tbody>${hs.map(h => h.p50 ? `<tr><td>${h.years}년 (${esc(h.from)}~)</td><td class="n">${h.n_days}</td>${['p10', 'p25', 'p50', 'p75', 'p90'].map(k => `<td class="n">${num(h[k], 1)}</td>`).join('')}<td class="n">${fin(h.now_pctile) ? '하위 ' + Math.round(h.now_pctile * 100) + '%' : '—'}</td></tr>` : `<tr><td>${h.years}년</td><td colspan="7" class="sub">${esc(h.note || '없음')}</td></tr>`).join('')}</tbody></table></div>`;
    // 추정치
    const est = f.est && f.est.items ? f.est.items : [];
    if (est.length) {
      html += `<h3 class="mt3">애널리스트 예상 EPS (추정치)</h3><p class="sub">출처 ${esc(f.est.source)}. 공시가 아니므로 실제와 다를 수 있습니다. '올해·내년' 대신 회계연도 종료일과 남은 개월 수로 표시합니다.</p><div class="scroll"><table class="tbl"><thead><tr><th>회계연도 종료</th><th class="n">남은 기간</th><th class="n">예상 EPS</th><th class="n">범위</th><th class="n">애널리스트 수</th><th class="n">이 EPS 기준 PER</th></tr></thead><tbody>${est.map(x => `<tr><td>${esc(x.end || '')}</td><td class="n">${x.end ? Math.max(0, monthsBetween(a.asof, x.end)) + '개월' : '—'}</td><td class="n">${eps(x.eps, cur)}</td><td class="n">${fin(x.low) ? eps(x.low, cur) + ' ~ ' + eps(x.high, cur) : '—'}</td><td class="n">${x.analysts ?? '—'}</td><td class="n">${x.eps > 0 ? num(a.last / x.eps, 2) + '배' : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    } else html += `<p class="sub mt3">애널리스트 예상 EPS: 미확인 (${esc((errs.find(e => e.part === '추정치') || {}).error || '수집 안 됨')})</p>`;
    // 민감도
    if (ph) {
      const bases = [{l: `최근 4개 분기 EPS (~${pn.eps_end})`, v: pn.eps}].concat(est.filter(x => x.eps > 0).map(x => ({l: `예상 EPS (${x.end} 종료, 추정)`, v: x.eps})));
      const ks = ['p10', 'p25', 'p50', 'p75', 'p90'];
      html += `<h3 class="mt3">민감도: EPS × 과거 PER 분위</h3><p class="sub">가로 = 과거 ${ph.years}년 PER 분위, 세로 = EPS 기준. 칸 = 주가 (현재가 대비). 적정가 한 점은 고르지 않습니다.</p><div class="scroll"><table class="tbl"><thead><tr><th>EPS 기준</th>${ks.map(k => `<th class="n">${k === 'p50' ? '중앙값' : k.slice(1) + '%'} ${num(ph[k], 1)}배</th>`).join('')}</tr></thead><tbody>${bases.filter(x => x.v > 0).map(bs => `<tr><td>${esc(bs.l)}<br><span class="sub">${eps(bs.v, cur)}</span></td>${ks.map(k => { const p = bs.v * ph[k]; return `<td class="n">${px(p, cur)}<br><span class="${p >= a.last ? 'up' : 'dn'}">${pct((p / a.last - 1) * 100)}</span></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
  } else html += '<p class="sub">EPS가 없어 계산하지 않습니다.</p>';

  // ---- 시점
  html += `<h2 class="mt">5. 시점 (가격 추세)</h2><p class="sub">이동평균과 고점만 씁니다. RSI·MACD 같은 지표는 쓰지 않습니다.</p><div class="rows">
    ${info('200일선', fin(a.ma200) ? `${px(a.ma200, cur)} · 현재 ${pct(a.ma200_gap_pct)} (${a.above_ma200 ? '위' : '아래'})` : '—', a.ma200_last_cross_up ? `마지막 상향 돌파 ${a.ma200_last_cross_up}` : '')}
    ${info('고점', `${px(a.ath, cur)} (${a.ath_date})`, `현재 ${pct(a.dd_pct)}`)}
  </div><div class="scroll"><table class="tbl"><thead><tr><th>기간</th><th>기준일 (그날 종가)</th><th class="n">기준가</th><th class="n">수익률</th></tr></thead><tbody>${(a.returns || []).map(r => `<tr><td>${esc(r.label)}</td><td>${esc(r.base_date)}</td><td class="n">${px(r.base, cur)}</td><td class="n ${r.pct >= 0 ? 'up' : 'dn'}">${pct(r.pct, 2)}</td></tr>`).join('')}</tbody></table></div><p class="sub">현재가 ${px(a.last, cur)} (${esc(a.asof)} 종가).</p>`;

  // ---- 리스크 대비 보상
  html += `<h2 class="mt">6. 리스크 대비 보상</h2>`;
  html += rr ? `<div class="rows">${info('계산식', '(상단 − 현재가) ÷ (현재가 − 하단)', `하단 = 최근 4개 분기 EPS × 과거 PER 10% 분위 · 상단 = 최근 4개 분기 EPS × 과거 PER 중앙값`)}${rr.lo ? info('하단', px(rr.lo, cur), pct((rr.lo / a.last - 1) * 100)) + info('상단', px(rr.hi, cur), pct((rr.hi / a.last - 1) * 100)) : ''}${info('결과', fin(rr.ratio) ? num(rr.ratio, 2) + ' : 1' : '계산 불가', rr.note)}</div>` : '<p class="sub">EPS 또는 과거 PER 분포가 없어 계산하지 않습니다.</p>';

  // ---- 위험·공시
  html += `<h2 class="mt">7. 위험 (공시)</h2>`;
  if (fi && Array.isArray(fi.filings_recent)) {
    const late = fi.late_filings_12m || [];
    html += `<div class="rows">${row(late.length ? 'bad' : 'ok', late.length ? `최근 12개월 공시 지연 ${late.length}건` : '최근 12개월 공시 지연 없음', late.map(x => `${x.form} ${x.date}`).join(', '))}</div><p class="sub">최근 공시: ${esc(fi.filings_recent.map(x => `${x.form} ${x.date}`).join(' · '))}</p><p class="sub">공시 본문(내부통제 취약점, 조사 등)은 자동으로 읽지 않습니다. 정성 체크리스트에 조사한 내용을 반영합니다.</p>`;
  } else html += `<p class="sub">공시 지연 여부: 미확인 (이 시장은 자동 확인하지 않음)</p>`;

  // ---- 신뢰도·미확인
  const miss = [];
  if (fi && fi.ttm && fi.ttm.eps) {
    const age = Math.round((new Date(a.asof) - new Date(fi.ttm.eps.end)) / 864e5);
    if (age > 135) miss.push(`최근 4개 분기의 마지막이 ${fi.ttm.eps.end} 종료 분기로 ${age}일 전입니다. 그 뒤 분기의 정기보고서(10-Q·분기보고서)가 아직 공시되지 않아 반영되지 않았습니다. 실적 발표 보도자료의 숫자는 공시 원본이 아니라서 쓰지 않습니다.`);
  }
  if (Q) Q.items.forEach(it => {
    if (it.raw == null) miss.push(`${it.l}: ${it.why || '데이터 없음'}`);
    else if (it.q && it.un) miss.push(`${it.l}: 체크 ${it.un}개 미확인 (${it.subs.filter(c => c.hit == null).map(c => c.l).join(' / ')})`);
  });
  if (!ql) miss.push('정성 조사 파일(qual/' + gpSel + '.json)이 없어 경영진·경쟁우위·사업 위험은 자동 판정 항목만 반영');
  else { const age = Math.round((new Date(a.asof) - new Date(ql.asof)) / 864e5); if (age > QUAL_STALE_DAYS) miss.push(`정성 조사가 ${ql.asof} 기준으로 ${age}일 지났습니다. 다시 조사해야 합니다.`); }
  errs.forEach(e => miss.push(`${e.part}: ${e.error}`));
  (fi && fi.notes || []).forEach(n => miss.push(n));
  html += `<h2 class="mt">8. 미확인 · 데이터 메모</h2>${miss.length ? `<div class="rows">${miss.map(m => row('un', m, '')).join('')}</div>` : '<p class="sub">없음</p>'}`;
  body.innerHTML = html;
}
function srcLinks(ql, ids) {
  if (!ql || !ids || !ids.length) return ' · 출처 없음';
  return ' · ' + ids.map(id => { const s = ql.src && ql.src[id]; return s ? `<a href="${esc(s.u)}" target="_blank" rel="noopener">${esc(s.t)}${s.d ? ' (' + esc(s.d) + ')' : ''}</a>` : esc(id); }).join(' · ');
}
function qualMeta(ql) {
  if (!ql) return '<p class="sub">정성 조사 파일이 없습니다. 자동 판정 체크(공시 지연, 매출총이익률)만 반영합니다.</p>';
  return `<p class="sub">조사 기준일 ${esc(ql.asof)} · ${esc(ql.by || '')}. ${QUAL_STALE_DAYS}일이 지나면 다시 조사 대상으로 표시합니다.</p>`;
}
function qualSections(ql) {
  if (!ql) return '';
  let h = `<h2 class="mt">3. 사업 분석 (정성)</h2><p class="sub">점수에 들어가지 않는 참고 정리입니다. 모든 줄에 출처를 붙였고, 출처가 없으면 '출처 없음'으로 표시합니다.</p>`;
  const seg = ql.segments || [];
  if (seg.length) h += `<h3 class="mt3">사업 부문</h3><div class="scroll"><table class="tbl"><thead><tr><th>부문</th><th class="n">값</th><th class="n">비중</th><th>기간</th><th>메모 · 출처</th></tr></thead><tbody>${seg.map(x => `<tr><td>${esc(x.name)}</td><td class="n">${esc(x.val || '—')}</td><td class="n">${fin(x.share) ? num(x.share * 100, 1) + '%' : '—'}</td><td>${esc(x.period || '')}</td><td>${esc(x.note || '')}${srcLinks(ql, x.src)}</td></tr>`).join('')}</tbody></table></div>`;
  const cp = ql.competitors || [];
  if (cp.length) h += `<h3 class="mt3">경쟁사</h3><div class="scroll"><table class="tbl"><thead><tr><th>경쟁사</th><th>영역</th><th>내용 · 출처</th></tr></thead><tbody>${cp.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.area || '')}</td><td>${esc(x.note || '')}${srcLinks(ql, x.src)}</td></tr>`).join('')}</tbody></table></div>`;
  const tr = ql.trends || [];
  if (tr.length) h += `<h3 class="mt3">시장 동향</h3><div class="rows">${tr.map(x => `<div class="r info"><span class="k">${esc(x.t)}</span><div><span class="d">${esc(x.d || '')}${srcLinks(ql, x.src)}</span></div></div>`).join('')}</div>`;
  const sw = ql.swot;
  if (sw) h += `<h3 class="mt3">SWOT</h3><div class="scroll"><table class="tbl"><tbody>${[['s', '강점'], ['w', '약점'], ['o', '기회'], ['t', '위협']].map(([k, l]) => `<tr><td>${l}</td><td>${(sw[k] || []).map(x => `${esc(x.t)}<span class="sub">${srcLinks(ql, x.src)}</span>`).join('<br>') || '—'}</td></tr>`).join('')}</tbody></table></div>`;
  return h;
}
// 매수 판단 요약 (대시보드와 매수 판단 탭이 같이 씀)
function judgeCore(sym) {
  const a = mk(sym), f = fundOf(sym), fi = f && f.fin;
  if (sym && !(sym in QL)) loadQual(sym);
  const ql = QL[sym] || null;
  const Q = fi ? quality(fi, ql) : null;
  const ph = fi ? (fi.per_hist_5y && fi.per_hist_5y.p50 ? fi.per_hist_5y : fi.per_hist_10y && fi.per_hist_10y.p50 ? fi.per_hist_10y : null) : null;
  const pn = fi && fi.per_now;
  const pos = pn && pn.per && ph && fin(ph.now_pctile) ? ph.now_pctile : null;
  const posTxt = pos == null ? '과거 분포 없음' : `과거 ${ph.years}년 PER 중 하위 ${Math.round(pos * 100)}% 위치 · ${pos < 0.25 ? '분포 하단' : pos > 0.75 ? '분포 상단' : '분포 중간'}`;
  const rr = a ? riskReward(fi, a, ph) : null;
  const boxes = a ? `<div class="scorebar">
    ${QL[sym] === undefined && fi ? scoreBox('gp', '기업 품질', '…', '정성 조사 불러오는 중') : scoreBox('gp', '기업 품질', Q && Q.grade ? `${Q.grade} · ${Math.round(Q.score)}점` : '미확인', Q ? `반영 비중 ${Q.wUsed}/100 · 신뢰도 ${Q.conf}` : '재무 없음')}
    ${scoreBox('gp', '가격 (현재 PER)', pn && pn.per ? `${num(pn.per, 1)}배` : '—', posTxt)}
    ${scoreBox('gp', '시점 (추세)', a.above_ma200 ? '200일선 위' : '200일선 아래', `200일선 대비 ${fin(a.ma200_gap_pct) ? pct(a.ma200_gap_pct) : '—'} · 고점 대비 ${pct(a.dd_pct)}`)}
    ${scoreBox('gp', '리스크 대비 보상', rr && fin(rr.ratio) ? num(rr.ratio, 2) + ' : 1' : '계산 불가', rr ? rr.note : '재무 없음')}
  </div>` : '';
  return {a, f, fi, ql, Q, ph, pn, pos, rr, boxes};
}
function riskReward(fi, a, ph) {
  if (!fi || !fi.per_now || !(fi.per_now.eps > 0) || !ph) return null;
  const e = fi.per_now.eps, lo = e * ph.p10, hi = e * ph.p50, p = a.last;
  if (p <= lo) return {lo, hi, ratio: null, note: '현재가가 하단보다 낮음 (과거 분포 하단 이탈)'};
  if (p >= hi) return {lo, hi, ratio: 0, note: '현재가가 상단 이상 (보상 여지 없음)'};
  return {lo, hi, ratio: (hi - p) / (p - lo), note: `상단까지 ${pct((hi / p - 1) * 100)}, 하단까지 ${pct((lo / p - 1) * 100)}`};
}

// =====================================================================
// 대시보드: 종목 검색 → 매수 판단 요약, 최근 분석, 질문 문구
// =====================================================================
const SITE = `https://${REPO.split('/')[0]}.github.io/${REPO.split('/')[1]}/`;
// 한글로 자주 찾는 미국 종목 (SEC 목록은 영문 회사명뿐이라 보조)
const KO = {'엔비디아': 'NVDA', '애플': 'AAPL', '마이크로소프트': 'MSFT', '메타': 'META', '페이스북': 'META', '구글': 'GOOGL', '알파벳': 'GOOGL',
  '아마존': 'AMZN', '테슬라': 'TSLA', '브로드컴': 'AVGO', '넷플릭스': 'NFLX', '버크셔': 'BRK-B', '코카콜라': 'KO', '인텔': 'INTC', '티에스엠씨': 'TSM', '대만반도체': 'TSM',
  '팔란티어': 'PLTR', '코스트코': 'COST', '비자': 'V', '마스터카드': 'MA', '일라이릴리': 'LLY', '오라클': 'ORCL', '퀄컴': 'QCOM', '마이크론': 'MU',
  '제이피모건': 'JPM', '월마트': 'WMT', '디즈니': 'DIS', '나이키': 'NKE', '스타벅스': 'SBUX', '맥도날드': 'MCD', '펩시': 'PEP', '존슨앤존슨': 'JNJ',
  '엑슨모빌': 'XOM', '쿠팡': 'CPNG', '어도비': 'ADBE', '세일즈포스': 'CRM', '아이비엠': 'IBM', '에이엠디': 'AMD', '유나이티드헬스': 'UNH', '아메리칸익스프레스': 'AXP'};
let SYMS = null, symsLoading = null;
function loadSymbols() {
  if (SYMS) return Promise.resolve(SYMS);
  if (!symsLoading) symsLoading = getJSON('data/symbols.json').then(d => (SYMS = d)).catch(() => (SYMS = {us: [], kr: []}));
  return symsLoading;
}
let qSel = store.get('sd.q', null);  // {mkt: 'US'|'KR', code, name}
const keyOf = r => { if (!r) return null; if (r.mkt === 'US') return mk(r.code) ? r.code : null; for (const suf of ['.KS', '.KQ']) if (mk(r.code + suf)) return r.code + suf; return null; };
// 한국 종목 코드(6자리, 접미사 없음)도 한국으로 본다. 미국 티커는 숫자로만 된 것이 없다
const KR_CODE = /^\d{4}[0-9A-Z]{2}$/;
const krName = c => { const x = (SYMS && SYMS.kr || []).find(r => r[0] === c); return x ? x[1] : null; };
const fromKey = sym => { const a = mk(sym) || {}; const kr = /\.(KS|KQ)$/.test(sym) || KR_CODE.test(sym); const code = kr ? sym.slice(0, 6) : sym; return {mkt: kr ? 'KR' : 'US', code, name: a.label || (kr && krName(code)) || sym}; };
const qualKey = r => keyOf(r) || (r.mkt === 'US' ? r.code : null);

function searchSymbols(q) {
  q = q.trim(); if (!q) return [];
  const up = q.toUpperCase(), lo = q.toLowerCase(), out = new Map();
  const add = (mkt, code, name, rank) => { const k = mkt + ':' + code; const o = out.get(k); if (!o || o.rank > rank) out.set(k, {mkt, code, name, rank}); };
  const usName = t => { const x = (SYMS && SYMS.us || []).find(r => r[0] === t); return x ? x[1] : t; };
  // 이미 데이터가 있는 종목
  stockList().forEach(m => { const r = fromKey(m.symbol); if (m.symbol.toUpperCase().startsWith(up) || (m.label || '').toLowerCase().includes(lo)) add(r.mkt, r.code, m.label || r.name, 0); });
  Object.entries(KO).forEach(([k, t]) => { if (k.includes(q) || (q.length >= 2 && q.includes(k))) add('US', t, `${k} · ${usName(t)}`, 1); });
  if (SYMS) {
    for (const [t, n] of SYMS.us || []) {
      if (t === up) add('US', t, n, 1);
      else if (t.startsWith(up) && up.length >= 1) add('US', t, n, 3);
      else if (lo.length >= 3 && n.toLowerCase().includes(lo)) add('US', t, n, n.toLowerCase().startsWith(lo) ? 2 : 4);
      if (out.size > 200) break;
    }
    for (const [c, n] of SYMS.kr || []) {
      if (c === q) add('KR', c, n, 1);
      else if (/^\d+$/.test(q) && c.startsWith(q)) add('KR', c, n, 3);
      else if (n === q) add('KR', c, n, 1);
      else if (n.startsWith(q)) add('KR', c, n, 2);
      else if (q.length >= 2 && n.includes(q)) add('KR', c, n, 4);
    }
  }
  return [...out.values()].sort((a, b) => a.rank - b.rank || a.name.length - b.name.length).slice(0, 12);
}
function trackLink(r) {
  const file = r.code.replace(/[^A-Z0-9.\-]/gi, '') + '.json';
  const val = JSON.stringify({symbol: r.code, label: r.name.slice(0, 40), market: r.mkt, kind: 'stock'});
  return `https://github.com/${REPO}/new/main/track?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(val)}`;
}
function researchPrompt(r) {
  const k = keyOf(r) || r.code;
  return `${r.name} (${k}, ${r.mkt === 'US' ? '미국' : '한국'}) 종합 분석 보고서를 써 줘.
재무 → 업계 → 경영진·거버넌스 → 해자 → 제품 → 가격 추세·기술적 지표·거래량 → 수급(외국인·기관) → 뉴스 → 투자자 심리 → 거시·정책·글로벌·경기 사이클 → 종합 판결(기업 품질 / 주식 매수 매력 분리, 차트·수급 기준 매수 실행 조건 포함) 순서로, 표와 출처를 붙여서.${keyOf(r) ? '' : '\n아직 수집 전인 종목이니 숫자 수집도 시작해 줘.'}`;
}
function stockBrief(sym) {
  if (!sym) return '';
  const J = judgeCore(sym), a = J.a; if (!a) return '';
  const p = [`${a.label} (${sym})`, `현재가 ${px(a.last, a.currency)} (${a.asof})`];
  if (J.pn && J.pn.per) p.push(`최근 4개 분기 PER ${num(J.pn.per, 1)}배${J.pos != null ? `, 과거 ${J.ph.years}년 PER 하위 ${Math.round(J.pos * 100)}%` : ''}`);
  if (J.Q && J.Q.grade) p.push(`품질 등급 ${J.Q.grade} ${Math.round(J.Q.score)}점 (반영 ${J.Q.wUsed}/100)`);
  p.push(`200일선 ${a.above_ma200 ? '위' : '아래'} ${fin(a.ma200_gap_pct) ? pct(a.ma200_gap_pct) : ''}, 고점 대비 ${pct(a.dd_pct)}`);
  if (J.rr && fin(J.rr.ratio)) p.push(`리스크 대비 보상 ${num(J.rr.ratio, 2)}:1`);
  p.push(J.ql ? `정성 조사 ${J.ql.asof}` : '정성 조사 없음');
  return p.join(' · ');
}
function renderGh() {
  const st = $('#ghState'); if (!st) return;
  st.textContent = GH.ok() ? '연결됨 · 질문, 조사, 종목 추가가 버튼 한 번에 처리됩니다.' : GH.tok() ? '토큰이 있지만 확인되지 않았습니다. 저장하고 확인을 누르세요.' : '연결 안 됨 · 이 기기에서 한 번만 연결하면 됩니다.';
  $('#setBtn').classList.toggle('on', GH.ok());
  $('#setBtn').title = GH.ok() ? 'GitHub 연결됨' : 'GitHub 연결 안 됨';
}
$('#ghSave').addEventListener('click', async () => {
  const t = $('#ghTok').value.trim();
  if (t) store.set('sd.ghtok', t);
  $('#ghTok').value = '';
  if (!GH.tok()) { $('#ghState').textContent = '토큰을 넣으세요.'; return; }
  $('#ghState').textContent = '확인 중…';
  try {
    const r = await GH.api(`repos/${REPO}`);
    const push = r.permissions && r.permissions.push;
    store.set('sd.ghok', !!push);
    renderGh(); renderAll(); renderFeed();
    if (!push) $('#ghState').textContent = '토큰은 맞지만 이 저장소에 쓰기 권한이 없습니다. 토큰 권한을 확인하세요.';
  } catch (e) { store.set('sd.ghok', false); renderGh(); $('#ghState').textContent = ghErr(e); }
});
$('#ghForget').addEventListener('click', () => { try { localStorage.removeItem('sd.ghtok'); localStorage.removeItem('sd.ghok'); } catch (e) {} renderGh(); renderAll(); });

// 아주 작은 Markdown 표시기: 먼저 전부 이스케이프하고 제목·굵게·목록·링크(https)만 살린다
function md(src) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  const out = []; let list = null;
  let tblHead = false;
  const close = () => { if (list) { out.push(list === 'table' ? '</table></div>' : `</${list}>`); list = null; } };
  for (const raw of String(src || '').split('\n')) {
    const l = raw.trimEnd(); let m;
    if (/^\s*```/.test(l)) { if (list === 'pre') close(); else { close(); out.push('<pre>'); list = 'pre'; } continue; }
    if (list === 'pre') { out.push(esc(raw) + '\n'); continue; }
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { close(); const n = m[1].length; out.push(`<h${n + 1} class="m${n}">${inline(m[2])}</h${n + 1}>`); }
    else if ((m = l.match(/^\s*>\s?(.*)/))) { if (list !== 'blockquote') { close(); out.push('<blockquote>'); list = 'blockquote'; } if (m[1].trim()) out.push(`<p>${inline(m[1])}</p>`); }
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (/^\s*\|/.test(l)) {
      if (list !== 'table') { close(); out.push('<div class="mdt"><table>'); list = 'table'; tblHead = true; }
      if (/^\s*\|[\s:|-]+\|\s*$/.test(l)) { tblHead = false; continue; }
      const cells = l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
      out.push('<tr>' + cells.map(c => tblHead ? `<th>${c}</th>` : `<td>${c}</td>`).join('') + '</tr>');
    }
    else if (/^-{3,}$/.test(l.trim())) { close(); out.push('<hr>'); }
    else if (!l.trim()) close();
    else { close(); out.push(`<p>${inline(l)}</p>`); }
  }
  close();
  return out.join('');
}
function trackObj(r) { return {symbol: r.code, label: r.name.slice(0, 40), market: r.mkt, kind: 'stock'}; }
function trackFile(r) { return r.code.replace(/[^A-Z0-9.\-]/gi, '') + '.json'; }
// =====================================================================
// 화면: 오늘 · 종목 · 내 자산 · 원칙  /  Claude 작업 진행 상태
// =====================================================================
const BOT_LOGIN = 'github-actions[bot]';
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const rel = iso => { const m = (Date.now() - Date.parse(iso)) / 60000; return m < 1 ? '방금' : m < 60 ? Math.floor(m) + '분 전' : m < 1440 ? Math.floor(m / 60) + '시간 전' : Math.floor(m / 1440) + '일 전'; };
const cleanR = r => { const o = {mkt: r.mkt, code: r.code, name: String(r.name).includes(' · ') ? r.name.split(' · ').pop() : r.name}; const k = keyOf(o); if (k && mk(k) && mk(k).label) o.name = mk(k).label; return o; };
const SPIN = '<i class="spin" aria-hidden="true"></i>';

function toast(msg, act) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (act ? `<button type="button">${esc(act.label)}</button>` : '');
  t.hidden = false;
  if (act) t.querySelector('button').onclick = () => { t.hidden = true; act.fn(); };
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, act ? 10000 : 4500);
}

// ---------- 설정 (GitHub 연결) ----------
let pendingAsk = '';
function openSettings(note) {
  $('#setNote').textContent = note || ''; $('#setNote').hidden = !note;
  $('#setCopy').hidden = !pendingAsk;
  renderGh(); renderVault(); if (!$('#setDlg').open) $('#setDlg').showModal();
  if (Vault.remote === undefined) Vault.fetch().then(renderVault);
}
$('#setBtn').addEventListener('click', () => { pendingAsk = ''; openSettings(); });
$('#setCopy').addEventListener('click', async () => { const ok = await copyText(`[slowdivest 질문]\n${pendingAsk}\n사이트: ${SITE}`); $('#setCopy').textContent = ok ? '복사했습니다 · Claude 앱에 붙여넣기' : '복사하지 못했습니다'; });

// ---------- 작업 (질문·조사 = 이슈, 숫자 수집 = track 파일) ----------
let JOBS = (store.get('sd.jobs', []) || []).filter(j => j && j.n);
let PEND = (store.get('sd.pend', []) || []).filter(p => p && p.code && Date.now() - p.at < 20 * 60 * 1000);
const jobSave = () => store.set('sd.jobs', JOBS.slice(0, 30));
const jobOf = n => JOBS.find(j => j.n === n);
const runJobs = () => JOBS.filter(j => j.state === 'run');
const symMatch = (a, b) => !!a && !!b && (a === b || a.startsWith(b + '.') || b.startsWith(a + '.'));
const researchJob = sym => JOBS.find(j => j.kind === 'research' && j.state === 'run' && symMatch(j.sym, sym));
const PHASE = {queued: '접수됨 · 차례를 기다리는 중', working: 'Claude가 조사하고 쓰는 중', done: '답변 완료', fail: '실패', cancel: '취소함'};

function jobAdd(n, title, kind, sym) {
  JOBS = JOBS.filter(j => j.n !== n);
  JOBS.unshift({n, title, kind, sym: sym || '', at: Date.now(), since: Date.now(), state: 'run', phase: 'queued'});
  jobSave(); renderJobs(); jobTick();
}
async function issueThread(n) {
  const auth = GH.ok() ? {} : {auth: false};
  const [is, cs] = await Promise.all([GH.api(`repos/${REPO}/issues/${n}`, auth), GH.api(`repos/${REPO}/issues/${n}/comments?per_page=100`, auth)]);
  const msgs = [{who: 'me', body: is.body || is.title, at: is.created_at}]
    .concat(cs.map(c => ({who: c.user.login === BOT_LOGIN ? 'bot' : 'me', body: c.body || '', at: c.created_at})));
  const last = msgs[msgs.length - 1], working = (is.labels || []).some(l => l.name === 'working');
  // 마지막 글이 내 글인데 이슈가 닫혀 있으면 = 내가 취소한 질문
  const state = last.who === 'bot' ? (/^(실행 실패|실행 중 오류|구독 토큰)/.test(last.body.trim()) ? 'fail' : 'done') : is.state === 'closed' ? 'cancel' : 'run';
  const lastMe = msgs.filter(m => m.who === 'me').pop();
  return {is, msgs, state, phase: state !== 'run' ? state : working ? 'working' : 'queued', since: Date.parse(lastMe.at)};
}
let pollH = null;
async function jobTick() {
  clearTimeout(pollH);
  for (const j of runJobs()) {
    try {
      const t = await issueThread(j.n);
      j.phase = t.phase; j.since = t.since;
      if (t.state !== 'run') {
        j.state = t.state; j.done_at = Date.now();
        if (t.state !== 'cancel') toast(t.state === 'done' ? `답변 도착 · ${j.title}` : `실패 · ${j.title}`, {label: '보기', fn: () => openChat(j.n)});
        if (j.kind === 'research' && j.sym) { Object.keys(QL).forEach(k => { if (symMatch(k, j.sym)) delete QL[k]; }); load(); setTimeout(load, 4 * 60 * 1000); }
        if (j.sym) { const drop = () => { Object.keys(RP).forEach(k => { if (symMatch(k, j.sym)) delete RP[k]; }); renderStock(); }; drop(); setTimeout(drop, 90 * 1000); setTimeout(drop, 4 * 60 * 1000); }
        renderFeed();
      }
      if (chatN === j.n) renderChat(t);
    } catch (e) { /* 다음 확인 때 다시 */ }
  }
  jobSave(); renderJobs();
  if (runJobs().length) pollH = setTimeout(jobTick, 15000);
}
async function pendTick() {
  clearTimeout(pendTick.h);
  if (!PEND.length) return;
  await load();
  PEND = PEND.filter(p => {
    if (keyOf(p)) { toast(`${p.name} 시세가 들어왔습니다 · 재무는 몇 분 뒤 채워집니다`, {label: '보기', fn: () => openStock(p)}); setTimeout(load, 4 * 60 * 1000); setTimeout(load, 9 * 60 * 1000); return false; }
    // 수집 스크립트가 실패를 기록했으면(요청 뒤 수집분) 바로 알리고 멈춤: '수집 중'으로 계속 기다리지 않게
    const genAt = M && M.generated_at ? Date.parse(String(M.generated_at).slice(0, 16).replace(' ', 'T') + ':00+09:00') : 0;
    const err = M && (M.errors || []).find(e => [p.code, p.code + '.KS', p.code + '.KQ'].includes(String(e.symbol)));
    if (err && genAt > p.at) { toast(`${p.name} 수집 실패: ${err.error}`); return false; }
    if (Date.now() - p.at >= 20 * 60 * 1000) { toast(`${p.name} 숫자가 20분 넘게 들어오지 않았습니다. 종목 화면에서 다시 수집을 눌러 주세요.`); return false; }
    return true;
  });
  store.set('sd.pend', PEND); renderJobs(); renderStock(); renderWatch();
  if (PEND.length) pendTick.h = setTimeout(pendTick, 45000);
}
// 진행 중 시간 표시를 1초마다 갱신
setInterval(() => { const now = Date.now(); $$('[data-since]').forEach(el => { el.textContent = clock(now - +el.dataset.since); }); }, 1000);

function renderJobs() {
  const run = runJobs(), recent = JOBS.filter(j => j.state !== 'run' && Date.now() - (j.done_at || 0) < 30 * 60 * 1000);
  const busy = run.length + PEND.length;
  const pill = $('#jobPill');
  pill.hidden = !busy;
  if (busy) pill.innerHTML = `${SPIN}<span>${run.length ? `Claude 작업 ${run.length}` : ''}${run.length && PEND.length ? ' · ' : ''}${PEND.length ? `수집 ${PEND.length}` : ''}</span>`;
  const box = $('#jobs'); if (!box) return;
  const items = run.map(j => `<button class="job run" data-chat="${j.n}">${SPIN}<span class="jt"><b>${esc(j.title)}</b><span>${PHASE[j.phase] || PHASE.queued}</span></span><span class="jclock" data-since="${j.since || j.at}">${clock(Date.now() - (j.since || j.at))}</span></button>`)
    .concat(PEND.map(p => `<button class="job run" data-open-code="${esc(p.code)}" data-mkt="${esc(p.mkt)}" data-name="${esc(p.name)}">${SPIN}<span class="jt"><b>${esc(p.name)} 숫자 수집</b><span>시세를 먼저 받는 중 · 보통 1~2분, 재무는 그 뒤</span></span><span class="jclock" data-since="${p.at}">${clock(Date.now() - p.at)}</span></button>`))
    .concat(recent.map(j => `<button class="job ${j.state}" data-chat="${j.n}"><i class="dot" aria-hidden="true"></i><span class="jt"><b>${esc(j.title)}</b><span>${PHASE[j.state]} · ${rel(new Date(j.done_at).toISOString())}</span></span><span class="jgo">보기</span></button>`));
  box.innerHTML = items.length ? `<div class="sechead"><h2>진행 중인 작업</h2></div><div class="joblist">${items.join('')}</div>` : '';
  if (curView() === 'stock') renderStockStatus();
}
$('#jobPill').addEventListener('click', () => { const j = runJobs()[0]; if (j) openChat(j.n); else location.hash = '#home'; });

// ---------- 질문 · 조사 보내기 ----------
async function askSubmit(text, sym) {
  text = (text || '').trim(); if (!text) return false;
  if (!GH.ok()) { pendingAsk = text; openSettings('Claude에게 보내려면 이 기기에서 GitHub 연결이 한 번 필요합니다. 지금은 문구를 복사해 Claude 앱에 물어볼 수도 있습니다.'); return false; }
  const body = text + (sym && mk(sym) ? `\n\n관련 종목 데이터: ${stockBrief(sym)}\n데이터 기준: ${M ? M.generated_at : '—'}` : '');
  try {
    const r = await GH.api(`repos/${REPO}/issues`, {method: 'POST', body: {title: text.split('\n')[0].slice(0, 120), body, labels: ['ask']}});
    jobAdd(r.number, text.split('\n')[0].slice(0, 60), 'ask', sym);
    openChat(r.number); renderFeed();
    return true;
  } catch (e) { toast(ghErr(e)); return false; }
}
async function researchStart(r) {
  if (!GH.ok()) { pendingAsk = researchPrompt(r); openSettings('조사를 맡기려면 이 기기에서 GitHub 연결이 한 번 필요합니다.'); return; }
  const k = keyOf(r) || r.code;
  try {
    const iss = await GH.api(`repos/${REPO}/issues`, {method: 'POST', body: {title: `[조사] ${r.name} (${k})`, body: researchPrompt(r), labels: ['ask']}});
    jobAdd(iss.number, `${r.name} 조사`, 'research', qualKey(r) || r.code);
    toast(`${r.name} 분석을 맡겼습니다 · 보통 10~20분`, {label: '진행 보기', fn: () => openChat(iss.number)});
    renderStock(); renderWatch(); renderFeed();
  } catch (e) { toast(ghErr(e)); }
}
async function collectStart(r) {
  if (KR_CODE.test(r.code) && r.mkt !== 'KR') r = {...r, mkt: 'KR', name: r.name === r.code ? (krName(r.code) || r.code) : r.name};  // 잘못 넘어온 한국 코드 바로잡기
  if (!GH.ok()) { window.open(trackLink(r), '_blank', 'noopener'); return false; }
  try {
    await GH.put('track/' + trackFile(r), trackObj(r), `추적 추가: ${r.name}`);
    PEND = PEND.filter(p => p.code !== r.code); PEND.unshift({mkt: r.mkt, code: r.code, name: r.name, at: Date.now()}); store.set('sd.pend', PEND);
    toast(`${r.name} 숫자 수집을 시작했습니다 · 시세 1~2분, 재무는 그 뒤`);
    renderJobs(); renderStock(); renderWatch();
    pendTick.h = setTimeout(pendTick, 60000);
    return true;
  } catch (e) { toast(ghErr(e)); return false; }
}

// ---------- 답변 패널 ----------
let chatN = null, chatT = null;
async function openChat(n) {
  chatN = n;
  $('#chatTitle').textContent = '#' + n; $('#chatSteps').innerHTML = ''; $('#chatBody').innerHTML = `<p class="sub">${SPIN} 불러오는 중…</p>`;
  if (!$('#chat').open) $('#chat').showModal();
  try { renderChat(await issueThread(n)); } catch (e) { $('#chatBody').innerHTML = `<p class="sub">${esc(ghErr(e))}</p>`; }
}
$('#chat').addEventListener('close', () => { chatN = null; });
$('#chatClose').addEventListener('click', () => $('#chat').close());
$('#chat').addEventListener('click', e => { if (e.target === $('#chat')) $('#chat').close(); });
function renderChat(t) {
  chatT = t;
  $('#chatTitle').textContent = t.is.title;
  $('#chatLink').href = t.is.html_url;
  const ix = {queued: 0, working: 1, done: 2, fail: 2, cancel: 2}[t.phase];
  $('#chatSteps').innerHTML = [['접수', 0], ['Claude 작업', 1], [t.phase === 'fail' ? '실패' : t.phase === 'cancel' ? '취소' : '답변', 2]].map(([l, i]) => {
    const cls = i < ix ? 'ok' : i > ix ? '' : t.phase === 'fail' || t.phase === 'cancel' ? 'fail' : t.state === 'run' ? 'now' : 'ok';
    return `<li class="${cls}">${cls === 'now' ? SPIN : '<i class="dot" aria-hidden="true"></i>'}${l}${cls === 'now' ? ` <span data-since="${t.since}">${clock(Date.now() - t.since)}</span>` : ''}</li>`;
  }).join('');
  const body = $('#chatBody'), atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  body.innerHTML = t.msgs.map(m => m.who === 'bot'
    ? `<article class="bmsg bot"><span class="who">Claude · ${esc(rel(m.at))}</span>${md(m.body)}</article>`
    : `<article class="bmsg me"><span class="who">나 · ${esc(rel(m.at))}</span><p>${esc(m.body.split('\n\n관련 종목 데이터:')[0]).replace(/\n/g, '<br>')}</p></article>`).join('')
    + (t.state === 'run' ? `<article class="bmsg bot pending"><span class="who">${SPIN} ${t.phase === 'working' ? 'Claude가 자료를 찾고 쓰는 중입니다' : '접수됨 · 곧 시작합니다'}</span><i class="sk"></i><i class="sk"></i><i class="sk short"></i><p class="sub">보통 질문은 2~10분, 종목 분석은 15~40분 걸립니다. 창을 닫아도 계속 진행되고, 끝나면 알려 드립니다.</p>${GH.ok() ? '<button type="button" class="mini ghost ccancel" data-ccancel>잘못 보냈어요 · 취소</button>' : ''}</article>` : '')
    + (t.state === 'cancel' ? '<article class="bmsg bot pending"><span class="who">취소한 질문입니다</span><p class="sub">Claude 작업을 멈췄습니다. 아래에 이어서 물으면 다시 진행됩니다.</p></article>' : '');
  body.querySelectorAll('.bmsg.bot').forEach(decorateReport);
  if (atEnd || t.state === 'run') body.scrollTop = body.scrollHeight;
  $('#chatMore').disabled = $('#chatSend').disabled = !GH.ok() || t.state === 'run';
  $('#chatMore').placeholder = !GH.ok() ? 'GitHub 연결 후 이어서 물을 수 있습니다' : t.state === 'run' ? '답이 끝나면 이어서 물을 수 있습니다' : t.state === 'cancel' ? '다시 물어보기' : '이어서 묻기';
}
// 질문 취소: 이슈를 닫으면 Actions 쪽이 닫힘을 보고 실행을 멈춘다(시작 전이면 시작하자마자 멈춤)
async function chatCancel(btn) {
  const n = chatN; if (!n || !confirm('이 질문을 취소할까요? 진행 중인 Claude 작업을 멈춥니다.')) return;
  btn.disabled = true; btn.textContent = '취소하는 중…';
  try {
    await GH.api(`repos/${REPO}/issues/${n}`, {method: 'PATCH', body: {state: 'closed', state_reason: 'not_planned'}});
    try { await GH.api(`repos/${REPO}/issues/${n}/labels/working`, {method: 'DELETE'}); } catch (e) { /* 라벨이 없으면 그만 */ }
    const j = jobOf(n); if (j) Object.assign(j, {state: 'cancel', phase: 'cancel', done_at: Date.now()});
    jobSave(); renderJobs(); renderFeed(); toast('질문을 취소했습니다');
    if (chatN === n) renderChat(await issueThread(n));
  } catch (e) { toast(ghErr(e)); btn.disabled = false; btn.textContent = '잘못 보냈어요 · 취소'; }
}
$('#chatBody').addEventListener('click', e => { const b = e.target.closest('[data-ccancel]'); if (b) chatCancel(b); });
async function chatSend() {
  const q = $('#chatMore').value.trim(); if (!q || !chatN) return;
  $('#chatSend').disabled = true;
  try {
    // 취소(닫힘)한 질문에 다시 물으면 먼저 다시 연다(닫힌 이슈의 댓글은 실행되지 않음)
    if (chatT && chatT.is.number === chatN && chatT.is.state === 'closed') await GH.api(`repos/${REPO}/issues/${chatN}`, {method: 'PATCH', body: {state: 'open'}});
    await GH.api(`repos/${REPO}/issues/${chatN}/comments`, {method: 'POST', body: {body: q}});
    $('#chatMore').value = '';
    const j = jobOf(chatN);
    if (j) Object.assign(j, {state: 'run', phase: 'queued', since: Date.now()}); else jobAdd(chatN, q.slice(0, 60), 'ask', '');
    jobSave(); renderJobs(); jobTick(); openChat(chatN); renderFeed();
  } catch (e) { toast(ghErr(e)); $('#chatSend').disabled = false; }
}
$('#chatSend').addEventListener('click', chatSend);
$('#chatMore').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) chatSend(); });

// ---------- 검색 + 질문 입력칸 ----------
function bindSearch(inp, ul, withAsk, onPick) {
  let items = [], idx = -1;
  const isQ = v => { v = v.trim(); return v.length > 14 || (/[?？]|\s/.test(v) && v.length > 4); };
  const draw = () => {
    if (!items.length) { ul.hidden = true; ul.innerHTML = ''; return; }
    ul.hidden = false;
    ul.innerHTML = items.map((r, i) => r.ask
      ? `<li role="option" data-i="${i}" class="askopt"${i === idx ? ' aria-selected="true"' : ''}><span class="ai" aria-hidden="true">✦</span><span>Claude에게 묻기 · <b>${esc(r.q)}</b></span></li>`
      : `<li role="option" data-i="${i}"${i === idx ? ' aria-selected="true"' : ''}><b>${esc(r.name.includes(' · ') ? r.name.split(' · ')[0] : r.name)}</b><span class="code">${esc(r.code)}</span><span class="mk">${r.mkt === 'US' ? '미국' : '한국'}${keyOf(r) ? ' · 데이터 있음' : ''}</span></li>`).join('');
  };
  const fire = r => {
    items = []; draw();
    if (r.ask) askSubmit(r.q).then(ok => { if (ok) inp.value = ''; });
    else { inp.value = ''; inp.blur(); (onPick || openStock)(cleanR(r)); }
  };
  inp.addEventListener('input', async () => {
    const v = inp.value;
    if (!SYMS) await loadSymbols();
    if (inp.value !== v) return;
    const st = v.trim() ? searchSymbols(v).slice(0, 7) : [];
    items = withAsk && v.trim() ? (isQ(v) ? [{ask: 1, q: v.trim()}, ...st] : [...st, {ask: 1, q: v.trim()}]) : st;
    idx = items.length ? 0 : -1; draw();
  });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!items.length) return; e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; draw(); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (items[idx]) fire(items[idx]); else if (withAsk && inp.value.trim()) fire({ask: 1, q: inp.value.trim()}); }
    else if (e.key === 'Escape') { items = []; draw(); }
  });
  ul.addEventListener('mousedown', e => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); fire(items[+li.dataset.i]); } });
  inp.addEventListener('blur', () => setTimeout(() => { items = []; draw(); }, 150));
}
bindSearch($('#q'), $('#qList'), true);
bindSearch($('#sq'), $('#sqList'), false);
$('#qSend').addEventListener('click', () => { const v = $('#q').value.trim(); if (!v) { $('#q').focus(); return; } askSubmit(v).then(ok => { if (ok) $('#q').value = ''; }); });
$('#sugs').addEventListener('click', e => { const b = e.target.closest('[data-sug]'); if (!b) return; $('#q').value = b.dataset.sug; $('#q').focus(); });

// ---------- 오늘 ----------
function todoItems() {
  const items = [];
  for (const key of ['sp500', 'ndx', 'kospi']) {
    const {a, out} = idxSignal(key); if (!a) continue;
    const L = IDX[key].label, [p1, p2, p3] = out;
    if (p1.s === 'bad') { items.push({s: 'bad', t: `${L} · 오늘은 새로 사지 않음`, d: p1.t}); continue; }
    if (tr[key] && tr[key].price) {
      const hits = out.slice(3).filter(o => o.s === 'ok' && !stageDone(key, /3차/.test(o.t) ? 3 : 2));
      if (hits.length) hits.forEach(o => items.push({s: 'ok', t: `${L} · ${o.t.split(':')[0]} 조건 도달`, d: o.t}));
      else items.push({s: 'na', t: `${L} · 1차 집행됨, 2차 조건 대기`, d: out[3] ? out[3].d : ''});
    } else if (p3.s === 'ok') items.push({s: 'ok', t: `${L} · 하락장 1차 매수 조건 도달`, d: p3.t});
    if (p2.s === 'ok') items.push({s: 'ok', t: `${L} · 적립 매수 가능`, d: p2.d});
    else items.push({s: 'na', t: `${L} · 적립금은 현금으로 모으기`, d: p2.t});
  }
  return items;
}
const TODO_TAG = {ok: ['할 일', 'go'], bad: ['금지', 'stop'], warn: ['확인', 'chk'], na: ['대기', 'wait']};
function renderToday() {
  const d = TODAY();
  $('#hello').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${'일월화수목금토'[d.getDay()]}요일`;
  renderHomeMeta();
  const it = M ? todoItems() : [];
  const go = it.filter(x => x.s === 'ok').length;
  $('#todo').innerHTML = `<div class="todohead"><span class="eyebrow">오늘 할 일 · 우리 규칙</span><b>${!M ? '불러오는 중' : go ? `할 일 ${go}개` : '오늘은 할 일이 없습니다'}</b></div>`
    + (it.length ? `<ul class="todolist">${it.sort((a, b) => ['ok', 'warn', 'bad', 'na'].indexOf(a.s) - ['ok', 'warn', 'bad', 'na'].indexOf(b.s)).map(x => `<li><span class="tt ${TODO_TAG[x.s][1]}">${TODO_TAG[x.s][0]}</span><div><b>${esc(x.t)}</b><span>${esc(x.d)}</span></div></li>`).join('')}</ul>` : '')
    + `<a class="more" href="#rules">지수 신호 자세히 →</a>`;
  const T = [['^GSPC', 'S&P500', 'blue'], ['^NDX', '나스닥100', 'violet'], ['^KS11', '코스피', 'cyan'], ['KRW-BTC', '비트코인', 'amber'], ['KRW=X', '원/달러', 'lime'], ['^TNX', '미국 10년물', 'rose']];
  $('#tiles').innerHTML = M ? T.map(([s, l, c]) => {
    const a = mk(s); if (!a) return '';
    const v = s === '^TNX' ? num(a.last, 2) + '%' : s === 'KRW-BTC' ? num(a.last / 1e6, 1) + '백만' : s === 'KRW=X' ? num(a.last, 1) + '원' : num(a.last, 0);
    return `<a class="tile" href="#rules" style="--c:var(--${c})"><span class="tl">${esc(l)}</span><b>${v}</b><span class="tchg pc ${a.chg_pct > 0 ? 'up' : a.chg_pct < 0 ? 'dn' : ''}">${pct(a.chg_pct, 2)}</span><span class="tdd">고점 대비 ${pct(a.dd_pct)}</span>${spark(a, [])}</a>`;
  }).join('') : '';
}
function watchCard(m) {
  const J = judgeCore(m.symbol), a = J.a, rj = researchJob(m.symbol), ready = QL[m.symbol] !== undefined;
  const q = !ready ? '…' : J.Q && J.Q.grade ? `${J.Q.grade} ${Math.round(J.Q.score)}` : '—';
  const per = J.pos != null ? `하위 ${Math.round(J.pos * 100)}%` : J.pn && J.pn.per ? num(J.pn.per, 1) + '배' : '—';
  const status = rj ? `<span class="live">${SPIN}분석 중 <span data-since="${rj.since || rj.at}">${clock(Date.now() - (rj.since || rj.at))}</span></span>`
    : J.ql ? `<span>분석 ${agoTxt(J.ql.asof)}</span>` : '<span class="faint">분석 없음</span>';
  return `<button class="wcard" data-open="${esc(m.symbol)}">
    <span class="wtop"><b>${esc(m.label || m.symbol)}</b><span class="own ${m.own}">${m.own === 'mine' ? '보유' : '추적'}</span></span>
    <span class="wsym">${esc(m.symbol)}</span>
    <span class="wpx">${a ? px(a.last, a.currency) : '—'} ${a ? `<span class="tchg pc ${a.chg_pct > 0 ? 'up' : a.chg_pct < 0 ? 'dn' : ''}">${pct(a.chg_pct, 2)}</span>` : ''}</span>
    ${a ? spark(a, []) : ''}
    <span class="wmet"><span><i>품질</i>${q}</span><span><i>PER 위치</i>${per}</span><span><i>200일선</i>${a ? (a.above_ma200 ? '위' : '아래') : '—'}</span></span>
    <span class="wst">${status}</span></button>`;
}
function renderWatch() {
  const box = $('#watch'); if (!box) return;
  const sl = stockList();
  box.innerHTML = sl.map(watchCard).join('')
    + PEND.filter(p => !keyOf(p)).map(p => `<div class="wcard ghost"><span class="wtop"><b>${esc(p.name)}</b></span><span class="wsym">${esc(p.code)}</span><span class="live">${SPIN}숫자 수집 중 <span data-since="${p.at}">${clock(Date.now() - p.at)}</span></span><i class="sk"></i><i class="sk short"></i></div>`).join('')
    + `<button class="wcard add" data-focus-q>＋<span>종목 찾기</span></button>`;
}
async function renderFeed() {
  const box = $('#feed'); if (!box) return;
  try {
    const list = await GH.api(`repos/${REPO}/issues?labels=ask&state=all&per_page=8&sort=updated&direction=desc`, GH.ok() ? {} : {auth: false});
    box.innerHTML = list.length ? list.map(i => {
      const j = jobOf(i.number), run = (i.labels || []).some(l => l.name === 'working') || (j && j.state === 'run');
      const cxl = i.state === 'closed' && i.state_reason === 'not_planned';
      const st = cxl ? '<span class="fst">취소</span>' : run ? `<span class="fst live">${SPIN}작업 중</span>` : i.comments ? '<span class="fst ok">답변</span>' : '<span class="fst">대기</span>';
      return `<button class="fitem" data-chat="${i.number}"><span class="ft">${esc(i.title.replace(/^\[조사\]\s*/, '조사 · '))}</span><span class="fm">${esc(rel(i.updated_at))}</span>${st}</button>`;
    }).join('') : '<p class="sub">아직 질문이 없습니다. 위 입력칸에 물어보세요.</p>';
  } catch (e) { box.innerHTML = `<p class="sub">질문 목록을 불러오지 못했습니다.</p>`; }
}
// ---------- 보유 종목 추세 알림 ----------
// 수집 스크립트가 만든 sig(확정 이벤트·확인 중·적중 기록)를 보유 종목(내 자산 + 그분 자산)에만 보여 준다. 매수·매도 지시가 아니라 점검 알림
const SIG_TXT = {gc: ['골든크로스', '데드크로스', '50일선이 200일선 위로', '50일선이 200일선 아래로'], p200: ['200일선 돌파', '200일선 이탈', '3일 유지 확인', '3일 유지 확인'],
  p50: ['50일선 회복', '50일선 이탈', '3일 유지 확인', '3일 유지 확인'], macd: ['상승 쪽으로 꺾이기 시작', '하락 쪽으로 꺾이기 시작', 'MACD 상향 교차', 'MACD 하향 교차']};
const SIG_LV = {3: '강', 2: '중', 1: '초기'};
const SIG_DAYS = 5;  // 최근 5거래일 안의 확정 신호만 알림
// 레버리지·인버스는 상품 자체가 아니라 기초 자산(본주·지수)의 추세로 본다. inv: 인버스라 보유 상품엔 방향이 반대
const LEV_U = {PLTU: {u: 'PLTR', n: '팔란티어'}, NVDL: {u: 'NVDA', n: '엔비디아'}, METU: {u: 'META', n: '메타'}, TSLL: {u: 'TSLA', n: '테슬라'},
  TQQQ: {u: 'QQQ', n: '나스닥100'}, SQQQ: {u: 'QQQ', n: '나스닥100', inv: 1}, SOXL: {u: 'SOXX', n: '반도체 지수'}, SOXS: {u: 'SOXX', n: '반도체 지수', inv: 1},
  GDXU: {u: 'GDX', n: '금광주 (GDX 대용)'}, BITX: {u: 'BTC-USD', n: '비트코인'}};
function sigSrc(h) {
  const L = LEV_U[String(h.symbol || '').toUpperCase()];
  if (L && M && M.symbols[L.u] && M.symbols[L.u].sig) return {src: L.u, inv: L.inv ? -1 : 1, via: L};
  return {src: h.symbol, inv: 1, via: null};
}
// 종류별로 최근 5거래일 안의 마지막 확정 신호만. 그 안에서 반대 신호가 있었으면 '뒤집힘'으로 표시
function sigLatest(sg) {
  const by = {};
  (sg.events || []).filter(e => e.ago < SIG_DAYS).forEach(e => { const b = by[e.k]; if (!b) by[e.k] = {...e, flips: 0}; else if (e.ago < b.ago) by[e.k] = {...e, flips: b.flips + 1}; else b.flips++; });
  return Object.values(by).sort((x, y) => y.lv - x.lv || x.ago - y.ago);
}
function sigBadge(h) {
  if (!M || !h.symbol) return '';
  const S = sigSrc(h), a = M.symbols[S.src], ev = a && a.sig && sigLatest(a.sig);
  if (!ev || !ev.length) return '';
  const e = ev[0], d = e.dir * S.inv;
  return `<span class="sigbadge lv${e.lv}" title="${esc((S.via ? S.via.u + ' 기준 · ' : '') + SIG_TXT[e.k][e.dir > 0 ? 2 : 3])} · ${e.d} 확정">${d > 0 ? '▲' : '▼'} ${S.via ? esc(S.via.u) + ' ' : ''}${esc(sigName(e))}</span>`;
}
function heldSymbols() {
  const m = new Map();
  [['me', holds], ['her', holds2]].forEach(([w, list]) => list.forEach(h => {
    if (!h.symbol || h.type === 'cash' || !(M && M.symbols[h.symbol])) return;
    const S = sigSrc(h), key = S.src + ':' + S.inv;
    const g = m.get(key) || {sym: S.src, inv: S.inv, via: S.via, names: [], who: new Set()};
    const nm = holdLabel(h); if (!g.names.includes(nm)) g.names.push(nm);
    g.who.add(w); m.set(key, g);
  }));
  return [...m.values()].map(g => ({...g, name: g.names.join(' · ')}));
}
const sigName = e => SIG_TXT[e.k][e.dir > 0 ? 0 : 1];
function sigRec(a, e) {
  const S = a.sig && a.sig.stats && a.sig.stats[e.k] && a.sig.stats[e.k][e.dir > 0 ? 'up' : 'dn'], B = a.sig && a.sig.base;
  if (!S || !S.n) return '과거 기록 없음';
  const yrs = a.sig.from ? a.sig.from.slice(0, 4) : '';
  const bh = B ? (e.dir > 0 ? B.up20 : 100 - B.up20) : null;
  return `${yrs}년 이후 ${S.n}번 · 20거래일 뒤 같은 방향 ${S.hit}%${bh != null ? ` (평소 ${bh}%)` : ''} · 20일 안에 뒤집힘 ${S.flip}%${S.n < 5 ? ' · 표본 적음' : ''}`;
}
function sigAlerts() {
  const out = [];
  heldSymbols().forEach(g => {
    const a = M.symbols[g.sym], sg = a.sig; if (!sg) return;
    const ev = sigLatest(sg);
    const pend = (sg.pending || []).filter(p => p.lv >= 2);
    if (!ev.length && !pend.length) return;
    out.push({g, a, ev, pend, lv: Math.max(0, ...ev.map(e => e.lv)), ago: Math.min(99, ...ev.map(e => e.ago))});
  });
  return out.sort((x, y) => y.lv - x.lv || x.ago - y.ago || x.g.name.localeCompare(y.g.name, 'ko'));
}
function renderSig() {
  const box = $('#sigBox'); if (!box) return;
  if (!M || (!holds.length && !holds2.length)) { box.innerHTML = ''; return; }
  const A = sigAlerts(), withSig = heldSymbols().filter(g => M.symbols[g.sym].sig).length;
  if (!withSig) { box.innerHTML = '<div class="sechead"><h2>보유 종목 추세 알림</h2><span class="sub">다음 시세 갱신(07:10·16:10) 뒤에 채워집니다</span></div>'; return; }
  const cnt = lv => A.reduce((n, x) => n + x.ev.filter(e => e.lv === lv).length, 0);
  const whoTag = g => [...g.who].map(w => `<span class="sigwho">${w === 'me' ? '내' : '그분'}</span>`).join('');
  const agoTxt = e => `${e.d} 확정` + (e.ago ? ` (${e.ago}거래일 전)` : ' (최근 거래일)') + (e.flips ? ` · 5거래일 안에 방향이 ${e.flips}번 바뀜` : '');
  const via = g => g.via ? `<span class="sigvia">${esc(g.via.n)}(${esc(g.via.u)}) 추세로 봄${g.inv < 0 ? ' · 인버스라 보유 상품엔 반대 방향' : ''}</span>` : '';
  const row = x => `<li class="sigi lv${x.lv || 0}"><div class="sigh"><b>${esc(x.g.name)}</b>${whoTag(x.g)}${via(x.g)}<span class="sub">${esc(x.a.asof)} 종가</span></div>`
    + x.ev.map(e => `<div class="sige lv${e.lv}"><span class="siglv">${SIG_LV[e.lv]}</span><span class="${e.dir * x.g.inv > 0 ? 'up' : 'dn'}">${e.dir * x.g.inv > 0 ? '▲' : '▼'} ${x.g.via ? esc(x.g.via.u) + ' ' : ''}${esc(sigName(e))}</span><span class="sub">${esc(SIG_TXT[e.k][e.dir > 0 ? 2 : 3])} · ${esc(agoTxt(e))}</span><span class="sigrec">${esc(sigRec(x.a, e))}</span></div>`).join('')
    + x.pend.map(p => `<div class="sige pend"><span class="siglv">확인 중</span><span class="${p.dir * x.g.inv > 0 ? 'up' : 'dn'}">${p.dir * x.g.inv > 0 ? '△' : '▽'} ${x.g.via ? esc(x.g.via.u) + ' ' : ''}${esc(SIG_TXT[p.k][p.dir > 0 ? 0 : 1])}</span><span class="sub">${p.x}부터 ${p.run}/${p.need}일 · 유지되면 확정</span></div>`).join('') + '</li>';
  box.innerHTML = `<div class="sechead"><h2>보유 종목 추세 알림</h2><span class="sub">최근 ${SIG_DAYS}거래일 · 매수·매도 지시가 아니라 산 이유와 정리 조건을 다시 볼 때</span></div>`
    + `<div class="panel sigpanel"><div class="siglegend"><span class="lv3"><i></i>강 ${cnt(3)}</span><span class="lv2"><i></i>중 ${cnt(2)}</span><span class="lv1"><i></i>초기 ${cnt(1)}</span><span class="sub">보유 ${withSig}종목 감시</span></div>`
    + (() => { const main = A.filter(x => x.lv >= 2), minor = A.filter(x => x.lv < 2);
      return (main.length ? `<ul class="siglist">${main.map(row).join('')}</ul>` : '<p class="sub">최근 5거래일 동안 확정된 강·중 신호가 없습니다.</p>')
        + (minor.length ? `<details class="sigminor"><summary>초기 신호·확인 중만 있는 종목 ${minor.length}개</summary><ul class="siglist">${minor.map(row).join('')}</ul></details>` : ''); })()
    + `<details class="sighelp"><summary>신호 기준과 읽는 법</summary><ul>`
    + `<li><b class="lv3c">강</b> 골든·데드크로스(50일선과 200일선 교차), 200일선 돌파·이탈. 상태가 3거래일 유지되어야 확정.</li>`
    + `<li><b class="lv2c">중</b> 50일선 회복·이탈. 3거래일 유지되어야 확정.</li>`
    + `<li>레버리지·인버스는 상품 자체가 아니라 기초 자산 추세로 봄: PLTU→PLTR, NVDL→NVDA, METU→META, TSLL→TSLA, TQQQ→QQQ, SOXL·SOXS→SOXX, GDXU→GDX(대용), BITX→비트코인(달러). 인버스는 화살표를 보유 상품 기준으로 뒤집어 표시.</li>`
    + `<li><b class="lv1c">초기</b> MACD(12·26·9) 교차. 추세가 꺾이기 시작하는 첫 신호라 빠르지만 자주 뒤집힘.</li>`
    + `<li>적중 기록: 그 종목의 전체 기간에서 같은 신호가 확정된 뒤 20거래일 수익률의 방향이 맞은 비율. '평소'는 아무 날이나 샀을 때 20거래일 뒤 오른(내린) 비율이라, 이보다 높아야 의미가 있음.</li>`
    + `<li>연구 결과는 엇갈림: 이동평균 신호가 효과가 있었다는 연구(Brock·Lakonishok·LeBaron 1992)와, 데이터 맞춤을 걸러내면 1987년 이후 효과가 사라졌다는 연구(Sullivan·Timmermann·White 1999). 우리 규칙은 바꾸지 않음(12/31 점검 안건).</li></ul></details></div>`;
}
// ---------- 읽기 (버핏·시걸 정리, 판정에 안 씀) ----------
let RD = null, rdLoading = false, READ_OPEN = '';
async function loadRead() {
  if (RD || rdLoading) return; rdLoading = true;
  try { RD = await getJSON('reading.json'); } catch (e) { RD = {sources: []}; }
  rdLoading = false; renderReread(); if (curView() === 'read') renderRead();
}
const rdAll = () => RD ? RD.sources.flatMap(s => s.themes.map(t => ({s, t}))) : [];
// 날짜마다 다른 주제 하나 (한국 날짜 기준, 같은 날엔 같은 주제)
function rdToday() {
  const A = rdAll(); if (!A.length) return null;
  const d = new Date(Date.now() + 9 * 3600e3), n = Math.floor(d.getTime() / 864e5);
  return A[n % A.length];
}
function rdQuote(q, by) {
  if (!q) return '';
  return `<blockquote class="rdq">${q.ko ? `<p>${esc(q.ko)}</p>` : ''}${q.en ? `<p class="en">“${esc(q.en)}”</p>` : ''}<cite>${esc(by)}${q.y ? ` · ${q.y}년 서한` : ''}</cite></blockquote>`;
}
function renderReread() {
  const box = $('#reread'); if (!box) return;
  if (!RD) { box.innerHTML = ''; loadRead(); return; }
  const x = rdToday(); if (!x) { box.innerHTML = ''; return; }
  box.innerHTML = `<a class="panel rrcard" href="#read" data-rd="${esc(x.t.id)}"><span class="rrk">오늘 다시 읽기 · ${esc(x.s.title)}</span><b>${esc(x.t.t)}</b><span class="rrg">${esc(x.t.gist)}</span><span class="rrm">펼쳐 읽기 →</span></a>`;
}
document.addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[data-rd]'); if (a) READ_OPEN = a.dataset.rd; });
function renderRead() {
  const box = $('#readBody'); if (!box) return;
  if (!RD) { loadRead(); return; }
  const today = rdToday();
  const theme = (s, t) => `<details class="rdt" id="rd-${esc(t.id)}"${READ_OPEN === t.id ? ' open' : ''}><summary><span class="rdtt">${esc(t.t)}${today && today.t.id === t.id ? '<span class="rdtoday">오늘</span>' : ''}</span><span class="rdg">${esc(t.gist)}</span></summary>`
    + `<div class="rdb"><ul>${t.pts.map(p => `<li>${esc(p)}</li>`).join('')}</ul>${rdQuote(t.q, s.by)}${t.rule ? `<p class="rdrule">우리 규칙과 연결: ${esc(t.rule)}</p>` : ''}</div></details>`;
  box.innerHTML = RD.sources.map(s => `<section class="rds"><div class="sechead"><h2>${esc(s.title)}</h2><span class="sub">${esc(s.sub)}</span></div>`
    + `<div class="panel rdp">${s.themes.map(t => theme(s, t)).join('')}`
    + (s.years ? `<details class="rdt rdy"><summary><span class="rdtt">연도별 한 줄</span><span class="rdg">${s.years[0][0]}–${s.years[s.years.length - 1][0]}, 해마다 기억할 것</span></summary><div class="rdb"><dl class="rdyl">${s.years.map(([y, v]) => `<dt>${y}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div></details>` : '')
    + (s.checks ? `<details class="rdt rdy"><summary><span class="rdtt">확인이 필요한 부분</span><span class="rdg">강의 자막·정리 과정에서 불분명했던 수치</span></summary><div class="rdb"><ul>${s.checks.map(c => `<li>${esc(c)}</li>`).join('')}</ul></div></details>` : '')
    + `<p class="sub rdnote">${esc(s.note)} 출처: <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url.replace(/^https?:\/\//, ''))}</a></p></div></section>`).join('');
  if (READ_OPEN) { const el = document.getElementById('rd-' + READ_OPEN); READ_OPEN = ''; if (el) { el.open = true; setTimeout(() => el.scrollIntoView({block: 'start'}), 0); } }
}
function renderHome() { if (!$('#home')) return; renderToday(); renderSig(); renderWatch(); renderJobs(); renderReread(); const md = $('#mood'); if (md) md.innerHTML = moodHTML(); }

// ---------- 종목 ----------
let lens = store.get('sd.lens2', 'rep');
// Claude 분석 보고서 (report/<키>.md). undefined = 불러오는 중, null = 없음
const RP = {};
async function loadReport(k) {
  if (k in RP) return;
  RP[k] = undefined;
  try { const r = await fetch('report/' + encodeURIComponent(k) + '.md?t=' + Date.now(), {cache: 'no-store'}); RP[k] = r.ok ? await r.text() : null; } catch (e) { RP[k] = null; }
  renderStock();
}

// 보고서 꾸미기: 판결·판정·평가어를 색 블록으로 (원문 Markdown은 그대로)
const TONE_WORDS = [
  ['good', /^(매우 우수|우수|매우 강함|강함|긍정|매수 우세|양호|우호)/],
  ['bad', /^(위험|매우 약함|약함|부정|회피|매우 부정|비우호|높은 위험)/],
  ['info', /^(중립|분할 접근)/],
  ['warn', /^(보통|주의|혼합|관망|불안정|미확인)/],
  ['mute', /^(매우 높음|높음|중간|낮음|낮음~중간|중간~높음)/],
];
const toneOf = t => { t = String(t || '').trim(); for (const [k, re] of TONE_WORDS) if (re.test(t)) return k; return ''; };
const gradeTone = g => /^A/.test(g) ? 'good' : /^B/.test(g) ? 'info' : /^C/.test(g) ? 'warn' : 'bad';
const buyTone = t => /매수 우세/.test(t) ? 'good' : /분할/.test(t) ? 'info' : /관망/.test(t) ? 'warn' : /회피/.test(t) ? 'bad' : 'info';
const BUY_STEPS = ['회피', '관망', '관망 우세', '분할 접근', '매수 우세'];
const GRADE_WORD = {A: '우수', B: '양호', C: '보통', D: '취약'};
function gaugeHTML(n, cur, lo, hi) {
  return `<div class="gauge"><div class="gs">${Array.from({length: n}, (_, i) => `<i class="${i <= cur ? 'on' : ''}${i === cur ? ' cur' : ''}"></i>`).join('')}</div><div class="gl"><span>${esc(lo)}</span><span>${esc(hi)}</span></div></div>`;
}
function verdictHTML(g, b, why, head) {
  const gl = g ? g[0] : '';
  const gk = g ? `<div class="vk ${gradeTone(g)}"><div class="kl"><span>기업 품질</span><span class="vbadge">${esc(GRADE_WORD[gl] || '')}</span></div><b class="kv">${esc(g)}</b>${gaugeHTML(4, 'DCBA'.indexOf(gl), 'D 취약', 'A 우수')}</div>` : '';
  const bi = b ? BUY_STEPS.indexOf(b) : -1;
  const bk = b ? `<div class="vk ${buyTone(b)}"><div class="kl"><span>주식 매수 매력</span><span class="vbadge">${bi + 1} / 5단계</span></div><b class="kv">${esc(b)}</b>${gaugeHTML(5, bi, '회피', '매수 우세')}</div>` : '';
  return `<div class="verdict"><div class="vh"><b>${esc(head)}</b><span>기업이 좋은지와 지금 살 만한지는 따로 판단합니다</span></div><div class="vg">${gk}${bk}</div>${why ? `<p class="vwhy">${esc(why)}</p>` : ''}</div>`;
}
// 적정 주가 줄: "약세 53만~76만원 · 중립 … · 강세 … · 현재가 1,229,000원" (달러는 $)
function parseFair(t) {
  const usd = /\$/.test(t), U = {만: 1e4, 억: 1e8};
  const n = (s, u) => { const v = parseFloat(String(s).replace(/[,$\s]/g, '')); return isFinite(v) ? v * (U[u] || 1) : NaN; };
  const out = {usd, rows: []};
  const re = /(약세|중립|기준|강세)\s*\$?\s*([\d.,]+)\s*(만|억)?\s*원?\s*[~∼-]\s*\$?\s*([\d.,]+)\s*(만|억)?/g;
  let m;
  while ((m = re.exec(t))) { const hu = m[5] || ''; out.rows.push({k: m[1] === '기준' ? '중립' : m[1], lo: n(m[2], m[3] || hu), hi: n(m[4], hu)}); }
  const c = t.match(/현재가\s*\$?\s*([\d.,]+)\s*(만|억)?/); if (c) out.cur = n(c[1], c[2]);
  out.rows = out.rows.filter(x => isFinite(x.lo) && isFinite(x.hi) && x.hi >= x.lo);
  return out.rows.length ? out : null;
}
function fairHTML(f) {
  const fmt = v => f.usd ? '$' + num(v, v < 100 ? 2 : 0) : v >= 1e4 ? num(v / 1e4, v % 1e4 ? 1 : 0) + '만원' : won(v);
  const tone = {약세: 'bad', 중립: 'info', 강세: 'good'};
  const vals = f.rows.flatMap(x => [x.lo, x.hi]).concat(fin(f.cur) ? [f.cur] : []);
  const lo = Math.min(...vals) * 0.9, hi = Math.max(...vals) * 1.05, pos = v => ((v - lo) / (hi - lo) * 100).toFixed(2);
  const mid = f.rows.find(x => x.k === '중립');
  const gap = mid && fin(f.cur) ? ((mid.lo + mid.hi) / 2 / f.cur - 1) * 100 : null;
  const bars = f.rows.map(x => `<i class="${tone[x.k] || 'mute'}" style="left:${pos(x.lo)}%;width:${Math.max(1.2, pos(x.hi) - pos(x.lo))}%"></i>`).join('');
  const cur = fin(f.cur) ? `<span class="fcur" style="left:${pos(f.cur)}%"><em class="${pos(f.cur) < 15 ? 'l' : pos(f.cur) > 85 ? 'r' : ''}">현재가 ${esc(f.usd ? '$' + num(f.cur, 2) : won(f.cur))}</em></span>` : '';
  return `<div class="fair"><div class="kl"><span>적정 주가 <small>시나리오 가정 계산 · 목표가 아님</small></span>${gap != null ? `<span class="vbadge fgap">중립 중간값까지 ${gap >= 0 ? '+' : '−'}${Math.abs(gap).toFixed(0)}%</span>` : ''}</div>`
    + `<div class="fbar">${bars}${cur}</div>`
    + `<div class="frows">${f.rows.map(x => `<div class="${tone[x.k] || 'mute'}"><span>${esc(x.k)}</span><b>${esc(fmt(x.lo))} ~ ${esc(fmt(x.hi))}</b></div>`).join('')}</div></div>`;
}
function decorateReport(root) {
  // PART 제목: 번호 배지
  root.querySelectorAll('h3.m2').forEach(h => {
    const m = h.textContent.match(/^PART\s+([IVXLC]+(?:-\d+)?(?:\s*~\s*[IVXLC]+)?)\.?\s*(.*)$/);
    if (m) h.innerHTML = `<span class="pno">PART ${esc(m[1].replace(/\s+/g, ''))}</span><span>${esc(m[2])}</span>`;
  });
  // 한 줄 판결 → 최종 판단 패널
  root.querySelectorAll('blockquote').forEach(bq => {
    const t = bq.textContent;
    if (!/판결/.test(t)) return;
    const g = (t.match(/기업 품질\s*:?\s*([A-D][+-]?)/) || [])[1], b = (t.match(/매수 매력\s*:?\s*(매수 우세|분할 접근|관망 우세|관망|회피)/) || [])[1];
    const why = t.split(/—|–/).slice(1).join('—').trim();
    if (!g && !b) return;
    bq.outerHTML = verdictHTML(g, b, why, '요약 판결');
  });
  root.querySelectorAll('p').forEach(p => {
    const b = p.querySelector('b:first-child'); if (!b || p.firstChild !== b) return;
    const label = b.textContent.trim();
    // PART 판정
    const pm = label.match(/^(?:PART[^판]*)?판정\s*(?:\((긍정|중립|주의|부정)\))?\s*:?$/);
    if (pm) {
      const rest = p.innerHTML.slice(b.outerHTML.length).trim();
      const tone = {긍정: 'good', 중립: 'info', 주의: 'warn', 부정: 'bad'}[pm[1]] || 'info';
      const ic = {good: '▲', info: '●', warn: '!', bad: '▼'}[tone];
      p.outerHTML = `<div class="pverdict ${tone}"><div class="ph"><span class="vbadge">${ic} ${esc(pm[1] || '판정')}</span><span>이 PART의 판정</span></div><p>${rest}</p></div>`;
      return;
    }
    // 최종 판결 두 줄
    let m = label.match(/^기업 품질\s*:\s*([A-D][+-]?)$/);
    if (m) { p.outerHTML = `<div class="vbig" data-g="${esc(m[1])}"></div>`; return; }
    m = label.match(/^주식 매수 매력\s*:\s*(.+)$/);
    if (m) { p.outerHTML = `<div class="vbig" data-b="${esc(m[1])}"></div>`; return; }
    if (/^적정 주가\s*:?$/.test(label)) {
      const f = parseFair(p.textContent);
      if (f) { p.outerHTML = `<div class="verdict solo">${fairHTML(f)}</div>`; return; }
    }
    if (/^(결론|종합 판단|한 줄 결론)\s*:?$/.test(label)) {
      p.outerHTML = `<div class="vconc"><span class="vlab">결론</span><p>${p.innerHTML.slice(b.outerHTML.length).trim()}</p></div>`;
    }
  });
  // 표 안 평가어·태그
  root.querySelectorAll('.mdt td').forEach(td => {
    const t = td.textContent.trim();
    if (!t || t.length > 18 || td.querySelector('a')) return;
    const tone = toneOf(t.replace(/\s*\(.*$/, ''));
    if (tone) td.innerHTML = `<span class="rt-pill ${tone}">${td.innerHTML}</span>`;
  });
  // 최종 판결 두 줄 → 패널 하나 (붙어 있으면 합침)
  root.querySelectorAll('.vbig').forEach(v => {
    if (!v.parentNode) return;
    const n = v.nextElementSibling, pair = n && n.classList.contains('vbig') ? n : null;
    const g = v.dataset.g || (pair && pair.dataset.g), b = v.dataset.b || (pair && pair.dataset.b);
    if (pair) pair.remove();
    v.outerHTML = verdictHTML(g, b, '', '최종 판결');
  });
  // 적정 주가를 판결 패널 안에도 (맨 위 요약과 최종 판결)
  const fp = [...root.querySelectorAll('.verdict.solo .fair')][0];
  if (fp) root.querySelectorAll('.verdict:not(.solo)').forEach(v => { const w = v.querySelector('.vwhy'); const c = fp.cloneNode(true); if (w) w.before(c); else v.append(c); });
  return root;
}
function renderReport(r, k, qk, S) {
  const box = $('#repBody'); if (!box) return;
  const rp = RP[qk];
  if (rp === undefined) { box.innerHTML = '<div class="panel"><i class="sk"></i><i class="sk"></i><i class="sk short"></i></div>'; return; }
  const live = S.rj ? `<button class="pill live" data-chat="${S.rj.n}">${SPIN}Claude가 새 보고서를 쓰는 중 · <span data-since="${S.rj.since || S.rj.at}">${clock(Date.now() - (S.rj.since || S.rj.at))}</span></button>` : '';
  if (!rp) {
    box.innerHTML = `<div class="panel emptyc"><b>${S.rj ? 'Claude가 분석 보고서를 쓰는 중입니다' : '아직 분석 보고서가 없습니다'}</b><p class="sub">재무 · 업계 · 경영진 · 해자 · 제품 · 기술적 지표 · 뉴스 · 심리 · 거시 · 정책을 순서대로 조사하고, 기업 품질과 주식 매수 매력을 따로 판결합니다. 보통 10~20분 걸리고, 끝나면 여기와 답변 패널에 올라옵니다.</p>${live || `<button class="primary" data-act="research">분석 보고서 받기</button>`}${S.rj ? '<i class="sk"></i><i class="sk"></i><i class="sk short"></i>' : ''}</div>`;
    return;
  }
  const tmp = document.createElement('div'); tmp.innerHTML = md(rp); decorateReport(tmp);
  const hs = [...tmp.querySelectorAll('h3.m2')];
  hs.forEach((h, i) => { h.id = 'rp' + i; });
  const toc = hs.map((h, i) => `<a href="#rp${i}" data-jump="rp${i}">${esc(h.textContent.replace(/^PART\s+([IVXLC~]+(?:-\d+)?)\.?\s*/, '$1 · ').slice(0, 28))}</a>`).join('');
  box.innerHTML = `<div class="repbar">${live}<span class="sub">Claude 분석 보고서 · 사실마다 출처 링크</span><button class="sm" data-act="pdf">PDF 저장</button>${S.rj ? '' : '<button class="sm" data-act="research">다시 분석</button>'}</div>`
    + (toc ? `<nav class="reptoc" aria-label="보고서 목차">${toc}</nav>` : '')
    + `<article class="panel rep">${tmp.innerHTML}</article>`;
}
$('#repBody').addEventListener('click', async e => {
  const j = e.target.closest('[data-jump]');
  if (j) { e.preventDefault(); const t = document.getElementById(j.dataset.jump); if (t) t.scrollIntoView({behavior: 'smooth', block: 'start'}); return; }
  if (e.target.closest('[data-act=pdf]')) { printReport(); return; }
  const b = e.target.closest('[data-act=research]'); if (!b || !qSel) return;
  b.disabled = true; await researchStart(qSel); b.disabled = false;
});
// 보고서 PDF: 보고서 본문만 담은 인쇄용 사본을 만들고 브라우저 인쇄(→ PDF로 저장)를 연다. 보유 정보는 넣지 않는다.
function printReport() {
  const art = $('#repBody article.rep'); if (!art || !qSel) return;
  const old = document.getElementById('printRep'); if (old) old.remove();
  const qk = qualKey(qSel) || qSel.code, rp = RP[qk] || '';
  const asof = (rp.match(/기준일\s*:?\s*(\d{4}-\d{2}-\d{2})/) || [])[1] || '';
  const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const box = document.createElement('div'); box.id = 'printRep';
  box.innerHTML = `<div class="prhead"><span>slowdivest · 종목 분석 보고서</span><span>${esc(qSel.name)} (${esc(qk)})${asof ? ' · 기준일 ' + esc(asof) : ''} · 저장일 ${today}</span></div>`;
  const c = art.cloneNode(true);
  const ch = $('#chartBox .cpanel');
  if (ch && ch.querySelector('svg')) { const cc = ch.cloneNode(true); cc.querySelectorAll('.cseg,.chelp,.ctip').forEach(x => x.remove()); cc.classList.add('prchart'); box.append(cc); }
  c.querySelectorAll('details').forEach(x => { x.open = true; });
  c.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
  box.append(c);
  const foot = document.createElement('p'); foot.className = 'prfoot';
  foot.textContent = 'Claude가 작성한 분석으로 투자 권유가 아닙니다. 수치는 기준일 데이터이며 출처 링크로 확인할 수 있습니다. https://sasimiboy.github.io/slowdivest/';
  box.append(foot);
  document.body.append(box);
  const t0 = document.title;
  document.title = `${qSel.name}_분석보고서_${asof || today}`.replace(/[\\/:*?"<>|\s]+/g, '_');
  document.body.classList.add('prep');
  const done = () => { document.body.classList.remove('prep'); document.title = t0; box.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}
// ---------- 종목 차트: 캔들 + 20/60/120일선 + 거래량 + MACD (data/ohlc/<심볼>.json) ----------
const OC = {};  // 심볼 → {rows} | null(없음) | undefined(불러오는 중)
let cRange = store.get('sd.crange', 126);
const ohlcFile = s => String(s).replace(/[^A-Za-z0-9._-]/g, '_') + '.json';
async function loadOhlc(k) {
  if (k in OC) return;
  OC[k] = undefined;
  try { OC[k] = await getJSON('data/ohlc/' + ohlcFile(k)); } catch (e) { OC[k] = null; }
  renderChart();
}
const smaAt = (c, n) => c.map((_, i) => i + 1 < n ? null : c.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n);
function emaArr(c, n) { const a = 2 / (n + 1), o = []; c.forEach((v, i) => o.push(i ? a * v + (1 - a) * o[i - 1] : v)); return o; }
function chartCalc(rows) {
  const c = rows.map(r => r[4]);
  const e12 = emaArr(c, 12), e26 = emaArr(c, 26), ml = e12.map((v, i) => v - e26[i]), sg = emaArr(ml, 9);
  return {c, m20: smaAt(c, 20), m60: smaAt(c, 60), m120: smaAt(c, 120), ml, sg, hist: ml.map((v, i) => v - sg[i])};
}
// 지금 차트가 말하는 것 (쉬운 말로, 숫자와 함께)
function chartSays(rows, K, cur) {
  const n = rows.length - 1, c = K.c[n], f = v => px(v, cur), out = [];
  const pos = (m, name) => m[n] == null ? null : `${name}(${f(m[n])}) ${c >= m[n] ? '위' : '아래'} ${pct((c / m[n] - 1) * 100)}`;
  const p = [pos(K.m20, '20일선'), pos(K.m60, '60일선'), pos(K.m120, '120일선')].filter(Boolean);
  const above = [K.m20, K.m60, K.m120].filter(m => m[n] != null && c >= m[n]).length, tot = [K.m20, K.m60, K.m120].filter(m => m[n] != null).length;
  out.push(`<li><b>가격 위치:</b> ${p.join(' · ')}. ${above === tot ? '모든 이동평균 위라 상승 추세입니다.' : above === 0 ? '모든 이동평균 아래라 아직 하락 추세입니다.' : `이동평균 ${tot}개 중 ${above}개 위입니다. 추세가 바뀌는 중인지 확인하는 구간입니다.`}</li>`);
  if (K.m20[n] != null && K.m60[n] != null && K.m20[n - 5] != null && K.m60[n - 5] != null) {
    const d20 = K.m20[n] - K.m20[n - 5], d60 = K.m60[n] - K.m60[n - 5];
    let x = ''; for (let i = n; i > Math.max(0, n - 60); i--) { if (K.m20[i - 1] == null || K.m60[i - 1] == null) break; const a = K.m20[i] - K.m60[i], b = K.m20[i - 1] - K.m60[i - 1]; if (a * b < 0) { x = `${rows[i][0]}에 20일선이 60일선을 ${a > 0 ? '위로 뚫었습니다(골든크로스)' : '아래로 뚫었습니다(데드크로스)'}.`; break; } }
    out.push(`<li><b>이동평균 방향:</b> 20일선은 5일 전보다 ${d20 >= 0 ? '오르는' : '내리는'} 중, 60일선은 ${d60 >= 0 ? '오르는' : '내리는'} 중입니다. 20일선이 60일선보다 ${K.m20[n] >= K.m60[n] ? '위' : '아래'}에 있습니다. ${x}</li>`);
  }
  const h = K.hist, last = h[n], prev = h[n - 1];
  let cx = ''; for (let i = n; i > Math.max(0, n - 60); i--) if (h[i] * h[i - 1] < 0) { cx = `${rows[i][0]} ${h[i] > 0 ? '상향' : '하향'} 교차`; break; }
  out.push(`<li><b>MACD:</b> 선이 신호선보다 ${last >= 0 ? '위(상승 힘이 더 큼)' : '아래(하락 힘이 더 큼)'}입니다${cx ? ` · 마지막 ${cx}` : ''}. 막대(둘의 차이)는 전날보다 ${Math.abs(last) < Math.abs(prev) ? '짧아져서 그 힘이 약해지는 중' : '길어져서 그 힘이 세지는 중'}입니다.</li>`);
  const v = rows.map(r => r[5]), v20 = v.slice(Math.max(0, n - 20), n).reduce((a, b) => a + b, 0) / Math.min(20, n);
  if (v20 > 0) out.push(`<li><b>거래량:</b> 마지막 날 ${num(v[n], 0)}주로 20일 평균의 ${num(v[n] / v20, 2)}배입니다. ${v[n] / v20 >= 1.5 ? '평소보다 많이 거래돼, 이 날의 움직임을 믿을 만합니다.' : v[n] / v20 < 0.7 ? '평소보다 적어, 이 날의 움직임은 아직 힘이 약합니다.' : '평소 수준입니다.'}</li>`);
  return `<ul class="csays">${out.join('')}</ul>`;
}
function chartSVG(rows, K, from, W, cur) {
  const H1 = 250, H2 = 56, H3 = 96, G = 14, top = 8, L = 6, R = 64, H = top + H1 + G + H2 + G + H3 + 18;
  const idx = []; for (let i = from; i < rows.length; i++) idx.push(i);
  const N = idx.length, cw = (W - L - R) / N, X = j => L + cw * (j + .5);
  let lo = Infinity, hi = -Infinity;
  idx.forEach(i => { lo = Math.min(lo, rows[i][3]); hi = Math.max(hi, rows[i][2]); [K.m20, K.m60, K.m120].forEach(m => { if (m[i] != null) { lo = Math.min(lo, m[i]); hi = Math.max(hi, m[i]); } }); });
  const pad = (hi - lo) * .04; lo -= pad; hi += pad;
  const Y = v => top + (hi - v) / (hi - lo) * H1;
  const vmax = Math.max(...idx.map(i => rows[i][5])) || 1, y2 = top + H1 + G, VY = v => y2 + H2 - v / vmax * H2;
  const y3 = y2 + H2 + G, mm = Math.max(...idx.flatMap(i => [Math.abs(K.ml[i]), Math.abs(K.sg[i]), Math.abs(K.hist[i])])) || 1, MY = v => y3 + H3 / 2 - v / mm * (H3 / 2 - 4);
  const fmt = v => cur === 'USD' ? '$' + num(v, v < 100 ? 2 : 0) : num(v, 0);
  const ticks = []; for (let t = 0; t <= 4; t++) { const v = lo + (hi - lo) * t / 4; ticks.push(`<line class="cg" x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ct" x="${W - R + 6}" y="${(Y(v) + 4).toFixed(1)}">${fmt(v)}</text>`); }
  const months = []; let pm = '';
  idx.forEach((i, j) => { const m = rows[i][0].slice(0, 7); if (m !== pm && j > 0) months.push(`<line class="cg" x1="${X(j).toFixed(1)}" x2="${X(j).toFixed(1)}" y1="${top}" y2="${y3 + H3}"/><text class="ct" x="${(X(j) + 3).toFixed(1)}" y="${H - 4}">${+m.slice(5)}월</text>`); pm = m; });
  const bw = Math.max(1, cw * .7);
  const candles = idx.map((i, j) => { const [, o, h, l, c] = rows[i], up = c >= o, x = X(j); return `<line class="${up ? 'cu' : 'cd'}" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${Y(h).toFixed(1)}" y2="${Y(l).toFixed(1)}"/><rect class="${up ? 'cuf' : 'cdf'}" x="${(x - bw / 2).toFixed(1)}" y="${Y(Math.max(o, c)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, Math.abs(Y(o) - Y(c))).toFixed(1)}"/>`; }).join('');
  const line = (m, cls, yf) => { let d = '', st = false; idx.forEach((i, j) => { if (m[i] == null) { st = false; return; } d += (st ? 'L' : 'M') + X(j).toFixed(1) + ',' + yf(m[i]).toFixed(1); st = true; }); return d ? `<path class="${cls}" d="${d}"/>` : ''; };
  const vols = idx.map((i, j) => { const up = j ? rows[i][4] >= rows[idx[j - 1]][4] : rows[i][4] >= rows[i][1]; return `<rect class="${up ? 'cvu' : 'cvd'}" x="${(X(j) - bw / 2).toFixed(1)}" y="${VY(rows[i][5]).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y2 + H2 - VY(rows[i][5])).toFixed(1)}"/>`; }).join('');
  const hist = idx.map((i, j) => { const v = K.hist[i], y0 = MY(0), y = MY(v); return `<rect class="${v >= 0 ? 'chu' : 'chd'}" x="${(X(j) - bw / 2).toFixed(1)}" y="${Math.min(y, y0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(.5, Math.abs(y - y0)).toFixed(1)}"/>`; }).join('');
  const lab = (t, y) => `<text class="cl" x="${L + 2}" y="${y}">${t}</text>`;
  return `<svg class="kchart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="일봉 차트와 이동평균, 거래량, MACD" data-n="${N}" data-l="${L}" data-cw="${cw}">
    ${ticks.join('')}${months.join('')}${candles}${line(K.m120, 'm120', Y)}${line(K.m60, 'm60', Y)}${line(K.m20, 'm20', Y)}
    ${lab('가격 · 이동평균', top + 12)}
    <line class="cg" x1="${L}" x2="${W - R}" y1="${y2 + H2}" y2="${y2 + H2}"/>${vols}${lab('거래량', y2 + 11)}
    <line class="cz" x1="${L}" x2="${W - R}" y1="${MY(0).toFixed(1)}" y2="${MY(0).toFixed(1)}"/>${hist}${line(K.ml, 'mline', MY)}${line(K.sg, 'msig', MY)}${lab('MACD', y3 + 11)}
    <line class="cx" x1="0" x2="0" y1="${top}" y2="${y3 + H3}" visibility="hidden"/></svg>`;
}
function chartTip(rows, K, i, cur) {
  const r = rows[i], f = v => v == null ? '—' : px(v, cur), ch = i ? (r[4] / rows[i - 1][4] - 1) * 100 : null;
  return `<b>${esc(r[0])}</b> 시 ${f(r[1])} · 고 ${f(r[2])} · 저 ${f(r[3])} · 종 <b>${f(r[4])}</b>${ch != null ? ` <span class="pc ${ch > 0 ? 'up' : ch < 0 ? 'dn' : ''}">${pct(ch, 2)}</span>` : ''} · 거래량 ${num(r[5], 0)}<br><i class="k20"></i>20일 ${f(K.m20[i])} <i class="k60"></i>60일 ${f(K.m60[i])} <i class="k120"></i>120일 ${f(K.m120[i])} · MACD ${num(K.ml[i], 1)} / 신호 ${num(K.sg[i], 1)}`;
}
function renderChart() {
  const box = $('#chartBox'); if (!box) return;
  const r = qSel, k = r ? keyOf(r) : null;
  if (!k) { box.innerHTML = ''; return; }
  if (!(k in OC)) { loadOhlc(k); }
  const d = OC[k];
  if (d === undefined) { box.innerHTML = '<div class="panel cpanel"><i class="sk"></i><i class="sk short"></i></div>'; return; }
  if (!d || !d.rows || d.rows.length < 30) { box.innerHTML = '<div class="panel cpanel"><p class="sub">차트 데이터가 아직 없습니다. 다음 시세 수집(07:10·16:10) 뒤에 나옵니다.</p></div>'; return; }
  const rows = d.rows, K = chartCalc(rows), a = mk(k), cur = a ? a.currency : (r.mkt === 'US' ? 'USD' : 'KRW');
  const from = Math.max(0, rows.length - cRange), W = Math.max(320, Math.round(box.clientWidth || 900) - 2);
  const seg = [[63, '3개월'], [126, '6개월'], [250, '1년']].map(([v, t]) => `<button type="button" data-cr="${v}" aria-pressed="${v === cRange}">${t}</button>`).join('');
  box.innerHTML = `<div class="panel cpanel"><div class="chead"><b>일봉 차트</b><div class="seg cseg">${seg}</div></div>
    <div class="clegend"><span><i class="k20"></i>20일선 · 약 한 달 평균</span><span><i class="k60"></i>60일선 · 약 석 달 평균</span><span><i class="k120"></i>120일선 · 약 반년 평균</span><span><i class="kml"></i>MACD 선</span><span><i class="ksg"></i>신호선</span></div>
    <div class="ctip">${chartTip(rows, K, rows.length - 1, cur)}</div>
    <div class="cwrap">${chartSVG(rows, K, from, W, cur)}</div>
    <h4 class="csh">지금 차트가 말하는 것 <small>${esc(rows[rows.length - 1][0])} 기준</small></h4>${chartSays(rows, K, cur)}
    <details class="chelp"><summary>선과 막대 읽는 법</summary><ul>
      <li><b>캔들(막대):</b> 하루의 시작가·최고가·최저가·종가. 빨간색은 종가가 시작가보다 높은 날, 파란색은 낮은 날입니다.</li>
      <li><b>이동평균선:</b> 최근 20·60·120일 종가의 평균. 가격이 선 위면 그 기간에 산 사람들이 평균적으로 이익, 아래면 손실 상태라 선이 지지나 저항으로 작동하기 쉽습니다. 짧은 선이 긴 선을 위로 뚫으면(골든크로스) 추세가 좋아지는 신호로 봅니다.</li>
      <li><b>거래량:</b> 그날 거래된 주식 수. 오르는 날 거래량이 많아야 그 상승을 믿을 수 있습니다.</li>
      <li><b>MACD:</b> 짧은 평균(12일)과 긴 평균(26일)의 차이를 선으로 그린 것. 0보다 위면 단기 흐름이 장기보다 강하다는 뜻입니다. 신호선(MACD의 9일 평균)을 위로 뚫으면 상향 교차, 아래로 뚫으면 하향 교차입니다. 막대는 MACD와 신호선의 차이라서, 막대가 줄어들면 지금 방향의 힘이 약해지는 중입니다.</li>
      <li><b>한계:</b> 모두 과거 가격으로 계산한 지표라 방향이 바뀐 뒤에 늦게 신호가 나옵니다. 오르내림이 반복되는 구간에서는 신호가 자주 틀립니다.</li></ul></details>
    <p class="sub csrc">출처: ${esc(d.source || 'Yahoo Finance')} 일봉. 마지막 날이 장중이면 그 시점 값입니다. 이동평균과 MACD는 이 데이터로 사이트에서 계산합니다.</p></div>`;
  const svg = box.querySelector('svg.kchart'), tip = box.querySelector('.ctip'), cx = svg.querySelector('.cx');
  const pick = e => { const b = svg.getBoundingClientRect(), x = (e.clientX - b.left) * (W / b.width); const j = Math.min(+svg.dataset.n - 1, Math.max(0, Math.floor((x - +svg.dataset.l) / +svg.dataset.cw))); const xx = +svg.dataset.l + +svg.dataset.cw * (j + .5); cx.setAttribute('x1', xx); cx.setAttribute('x2', xx); cx.setAttribute('visibility', 'visible'); tip.innerHTML = chartTip(rows, K, from + j, cur); };
  svg.addEventListener('pointermove', pick); svg.addEventListener('pointerdown', pick);
  svg.addEventListener('pointerleave', () => { cx.setAttribute('visibility', 'hidden'); tip.innerHTML = chartTip(rows, K, rows.length - 1, cur); });
}
$('#chartBox').addEventListener('click', e => { const b = e.target.closest('[data-cr]'); if (!b) return; cRange = +b.dataset.cr; store.set('sd.crange', cRange); renderChart(); });
let cRsz = 0; window.addEventListener('resize', () => { clearTimeout(cRsz); cRsz = setTimeout(() => { if (curView() === 'stock') renderChart(); }, 200); });
function openStock(r) {
  qSel = {mkt: r.mkt, code: r.code, name: r.name}; store.set('sd.q', qSel);
  if (location.hash !== '#stock') location.hash = '#stock'; else route();
  renderStock(); window.scrollTo(0, 0);
}
function stockHeadStatus(r, k, ql) {
  const qk = qualKey(r) || r.code, rj = researchJob(qk), pend = PEND.find(p => p.code === r.code);
  const st = [];
  if (pend) st.push(`<span class="pill live">${SPIN}숫자 수집 중 <span data-since="${pend.at}">${clock(Date.now() - pend.at)}</span></span>`);
  if (rj) st.push(`<button class="pill live" data-chat="${rj.n}">${SPIN}Claude 분석 중 · ${PHASE[rj.phase] ? PHASE[rj.phase].split(' · ')[0] : '접수됨'} <span data-since="${rj.since || rj.at}">${clock(Date.now() - (rj.since || rj.at))}</span></button>`);
  else if (ql) st.push(`<span class="pill">분석 ${esc(agoTxt(ql.asof))}${daysAgo(ql.asof) > QUAL_STALE_DAYS ? ' · 재조사 필요' : ''}</span>${ql.buffett ? '<span class="pill">버핏 시각 있음</span>' : ''}`);
  else if (k) st.push('<span class="pill faint">분석 보고서 없음</span>');
  return {html: st.join(''), rj, pend};
}
function renderStockStatus() {
  const el = $('#sstat'); if (!el || !qSel) return;
  const k = keyOf(qSel), qk = qualKey(qSel) || qSel.code;
  el.innerHTML = stockHeadStatus(qSel, k, QL[qk] || null).html;
}
function renderStock() {
  if (!$('#stock')) return;
  const sl = stockList(), r = qSel, k = r ? keyOf(r) : null;
  $('#stockChips').innerHTML = sl.map(m => `<button class="chip${m.symbol === k ? ' on' : ''}" data-open="${esc(m.symbol)}">${esc(m.label || m.symbol)}</button>`).join('');
  const head = $('#stockHead'), wrap = $('#lensWrap');
  if (!r) { head.innerHTML = '<div class="panel emptyc"><b>종목을 고르세요</b><p class="sub">위 검색칸이나 관심 종목에서 고릅니다. 보유하지 않은 종목도 됩니다.</p></div>'; wrap.hidden = true; return; }
  const a = k ? mk(k) : null, qk = qualKey(r) || r.code;
  if (qualKey(r) && !(qk in QL)) loadQual(qk);
  if (!(qk in RP)) loadReport(qk);
  const ql = QL[qk] || null, S = stockHeadStatus(r, k, ql);
  const own = k ? (mineList().some(m => m.symbol === k) ? 'mine' : trackList().some(m => m.symbol === k) ? 'track' : '') : '';
  const tf = trackList().find(m => m.symbol === k);
  let h = `<div class="panel shead"><div class="stop"><div><span class="eyebrow">${esc(k || r.code)} · ${r.mkt === 'US' ? '미국' : '한국'}${own ? ` · ${own === 'mine' ? '보유' : '추적'}` : ''}</span><h1>${esc(r.name)}</h1></div>`;
  if (a) h += `<div class="sprice"><b>${px(a.last, a.currency)}</b><span class="tchg pc ${a.chg_pct > 0 ? 'up' : a.chg_pct < 0 ? 'dn' : ''}">${pct(a.chg_pct, 2)}</span><span class="sub">${esc(a.asof)} 종가 · 고점 대비 ${pct(a.dd_pct)}</span></div>`;
  h += '</div>';
  if (a) h += spark(a, [{v: a.ath, c: 'var(--line)'}]);
  h += `<div class="sstat" id="sstat">${S.html}</div><div class="actions">`;
  if (!a) {
    if (!S.pend) h += `<button class="primary" data-act="collect">숫자 수집 시작</button>`;
    if (!S.rj) h += `<button class="${S.pend ? 'primary' : ''}" data-act="${S.pend ? 'research' : 'both'}">${S.pend ? '분석 보고서도 받기' : '수집 + 분석 보고서'}</button>`;
  } else if (!S.rj && !RP[qk]) h += `<button class="primary" data-act="research">분석 보고서 받기</button>`;
  h += `<button data-act="ask">이 종목 묻기</button>`;
  if (tf && tf.file) h += `<button class="ghost" data-act="untrack" data-f="${esc(tf.file)}">추적 해제</button>`;
  h += `</div><div class="sask" id="sAskBox" hidden><textarea id="sAsk" rows="2" maxlength="2000" placeholder="${esc(r.name)}에 대해 물어볼 것 · 예: 지금 사도 돼? 경쟁사 대비 어때?"></textarea><button class="primary" data-act="asksend">보내기</button></div></div>`;
  if (!a) h += `<div class="panel emptyc"><b>${S.pend ? '숫자를 모으는 중입니다' : '아직 숫자가 없는 종목입니다'}</b><p class="sub">${S.pend ? '끝나면 이 화면에 매수 판단 · 우리 규칙 · 버핏 점검이 자동으로 붙습니다. 다른 화면으로 가도 계속 진행됩니다.' : '숫자 수집을 시작하면 1~2분 뒤 시세, 몇 분 뒤 재무·매수 판단이 붙습니다. 현재가는 장중에 사이트를 열 때, 지표·재무는 하루 두 번 갱신됩니다. 분석 보고서를 함께 받으면 Claude가 재무부터 거시까지 종합 분석을 써 둡니다.'}</p>${S.pend ? '<i class="sk"></i><i class="sk"></i><i class="sk short"></i>' : ''}</div>`;
  const rp = RP[qk];
  if (!a && rp) h = h.replace(/<div class="panel emptyc">[\s\S]*$/, '');
  head.innerHTML = h;
  wrap.hidden = !a && !rp;
  $$('#lensTabs [data-lens]').forEach(b => { b.hidden = !a && b.dataset.lens !== 'rep'; });
  renderReport(r, k, qk, S);
  renderChart();
  if (!a && rp) setLens('rep');
  if (a) {
    gpSel = k; bzSel = k; store.set('sd.gp', k); store.set('sd.bz', k);
    renderGpt(); renderBuffettStock();
    if (draft.pick !== 'm:' + k) { draft.pick = 'm:' + k; applyPick(); store.set('sd.draft', draft); renderBuyForms(); renderBuy(); }
    setLens(lens);
  }
}
$('#stockHead').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || !qSel) return;
  const r = qSel, act = b.dataset.act;
  if (act === 'ask') { $('#sAskBox').hidden = !$('#sAskBox').hidden; if (!$('#sAskBox').hidden) $('#sAsk').focus(); return; }
  if (act === 'asksend') { const v = $('#sAsk').value.trim(); if (!v) return; b.disabled = true; if (await askSubmit(`${r.name}: ${v}`, keyOf(r))) $('#sAsk').value = ''; b.disabled = false; return; }
  b.disabled = true;
  if (act === 'collect') await collectStart(r);
  else if (act === 'research') await researchStart(r);
  else if (act === 'both') { if (await collectStart(r)) await researchStart(r); }
  else if (act === 'untrack') {
    if (!GH.ok()) { window.open(`https://github.com/${REPO}/delete/main/track/${encodeURIComponent(b.dataset.f)}`, '_blank', 'noopener'); }
    else if (confirm(`${r.name} 추적을 해제할까요? 다음 수집부터 빠집니다.`)) { try { await GH.del('track/' + b.dataset.f, `추적 해제: ${r.name}`); toast('추적을 해제했습니다. 다음 수집부터 빠집니다.'); } catch (err) { toast(ghErr(err)); } }
  }
  b.disabled = false;
});
function setLens(l) {
  lens = ['rep', 'judge', 'us', 'bz'].includes(l) ? l : 'rep'; store.set('sd.lens2', lens);
  $$('#lensTabs [data-lens]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.lens === lens)));
  $('#lensRep').hidden = lens !== 'rep'; $('#lensJudge').hidden = lens !== 'judge'; $('#lensUs').hidden = lens !== 'us'; $('#lensBz').hidden = lens !== 'bz';
  mountBuy();
}
$('#lensTabs').addEventListener('click', e => { const b = e.target.closest('[data-lens]'); if (b) setLens(b.dataset.lens); });

// 매수 전 점검 칸은 하나뿐: 보는 화면으로 옮겨 붙인다 (id 중복 방지)
function mountBuy() {
  const us = $('#usBuyBox'), bz = $('#bzBuyBox');
  if (curView() === 'stock') { $('#lensUsBuy').appendChild(us); $('#lensBzBuy').appendChild(bz); }
  else { $('#rulesBuy').appendChild(us); $('#rulesBuy').appendChild(bz); }
}

// ---------- 화면 안의 탭 (원칙, 내 자산) ----------
function bindSeg(id, key, def) {
  const seg = $(id), show = v => {
    $$(`${id} [data-tab]`).forEach(b => { const on = b.dataset.tab === v; b.setAttribute('aria-selected', String(on)); const p = document.getElementById(b.dataset.tab); if (p) p.hidden = !on; });
    store.set(key, v); if (curView() === 'rules') mountBuy();
  };
  seg.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  const saved = store.get(key, def);
  show($(`${id} [data-tab="${saved}"]`) ? saved : def);
}
bindSeg('#rulesTabs', 'sd.rtab', 'rSig');
$('#btFold').addEventListener('toggle', e => { if (e.target.open && typeof renderBacktest === 'function') renderBacktest(); });
bindSeg('#mineTabs', 'sd.mtab', 'mUs');

// ---------- 공통 클릭 ----------
document.addEventListener('click', e => {
  const sd = e.target.closest('[data-stage]');
  if (sd) { const [k, n] = sd.dataset.stage.split(':'); markStage(k, +n, true); renderOurs(); if (typeof renderHome === 'function') renderHome(); toast(`${IDX[k].label} ${n}차 샀음으로 표시했습니다`); return; }
  const o = e.target.closest('[data-open]'); if (o) { e.preventDefault(); openStock(fromKey(o.dataset.open)); return; }
  const oc = e.target.closest('[data-open-code]'); if (oc) { openStock({mkt: oc.dataset.mkt, code: oc.dataset.openCode, name: oc.dataset.name}); return; }
  const c = e.target.closest('[data-chat]'); if (c) { e.preventDefault(); openChat(+c.dataset.chat); return; }
  const f = e.target.closest('[data-focus-q]'); if (f) { if (location.hash !== '#home') location.hash = '#home'; setTimeout(() => $('#q').focus(), 50); }
});

// =====================================================================
// 버핏: 종목을 서한 원칙으로
// =====================================================================
let bzSel = store.get('sd.bz', '');
$('#bzPick').addEventListener('change', () => { bzSel = $('#bzPick').value; store.set('sd.bz', bzSel); renderBuffettStock(); });
const BZT = {fit: ['ok', '부합'], concern: ['warn', '걸림'], open: ['un', '판단 보류']};
const bzTag = s => { const t = BZT[s] || ['na', '참고']; return `<span class="tag ${t[0]}">${t[1]}</span>`; };
const yrs = a => a && a.length ? ` (${a.join(', ')})` : '';
function renderBuffettStock() {
  const list = stockList();
  if (!list.find(m => m.symbol === bzSel)) bzSel = list.length ? list[0].symbol : '';
  $('#bzPick').innerHTML = stockOptions(list, bzSel);
  const box = $('#bzStock');
  if (!bzSel) { box.innerHTML = '<p class="sub">위 검색칸에서 종목을 고르세요.</p>'; $('#bzPickMeta').textContent = ''; return; }
  const J = judgeCore(bzSel), a = J.a, fi = J.fi, ql = J.ql, cur = a ? a.currency : null;
  $('#bzPickMeta').textContent = F ? `재무 ${F.generated_at}` : '';
  let h = '<h3 class="mt3">숫자로 본 서한 기준</h3>';
  if (!fi) h += `<p class="sub">재무가 아직 없습니다. ${esc(((J.f && J.f.errors) || []).map(e => e.part + ' ' + e.error).join(' / '))}</p>`;
  else {
    const r = fi.ratios || {}, t = fi.ttm || {}, tp = fi.ttm_prev || {}, qe = (fi.quarters && fi.quarters.eps) || [];
    const posQ = qe.filter(x => x[1] > 0).length;
    const epsCh = t.eps && tp.eps && tp.eps.val > 0 ? pct((t.eps.val / tp.eps.val - 1) * 100) : '—';
    const rows = [];
    rows.push(info('검증된 수익력', qe.length ? `최근 ${qe.length}개 분기 중 흑자 ${posQ}개 · 4개 분기 EPS 1년 전 대비 ${epsCh}` : '—', '인수 기준: 전망·턴어라운드가 아니라 이미 입증된 꾸준한 수익력 (1982). 수집 범위가 최근 8개 분기라 경기 한 바퀴의 일관성은 여기서 판단하지 못함'));
    rows.push(info('ROE와 부채', `ROE ${fin(r.roe) ? num(r.roe * 100, 1) + '%' : '—'} · 총부채/자본 ${fin(r.debt_to_equity) ? num(r.debt_to_equity * 100, 0) + '%' : '—'}`, '인수 기준: 빚을 적게 쓰면서 좋은 자기자본이익률 (1982). 성과 척도는 EPS 증가가 아니라 ROE (1977)'));
    rows.push(info('오너 이익 (근사)', t.fcf ? `잉여현금흐름 ${money(t.fcf.val, fi.currency)} · 순이익 대비 ${fin(r.fcf_to_net) ? num(r.fcf_to_net * 100, 0) + '%' : '—'}` : '—', '오너 이익 = 보고이익 + 감가상각 − 경쟁력 유지 설비투자 (1986). 여기 값은 성장 투자까지 뺀 잉여현금흐름이라 더 보수적. 주식보상비용은 빼지 않음: "보상이 비용이 아니면 뭔가" (2015)'));
    const tnx = mk('^TNX'), ey = J.pn && J.pn.per ? 100 / J.pn.per : null;
    rows.push(info('이익수익률 vs 국채', ey ? `이익수익률(1/PER) ${num(ey, 2)}%${tnx && cur === 'USD' ? ` · 미국 10년물 ${num(tnx.last, 2)}% (${tnx.asof})` : cur === 'KRW' ? ' · 한국 10년물은 수집 안 함' : ''}` : '계산 불가', '금리는 모든 생산 자산 가격의 기준 (2021). 가치 = 미래 현금흐름을 금리로 할인한 값 (1989, 1992). 금리 예측은 하지 않음 (1988)'));
    rows.push(info('해자의 숫자 흔적', `영업이익률 ${fin(r.op_margin) ? num(r.op_margin * 100, 1) + '%' : '—'} · 매출총이익률 ${fin(r.gross_margin) ? num(r.gross_margin * 100, 1) + '%' : '—'}`, '훌륭한 사업은 투하자본의 높은 수익을 지키는 지속적 해자가 있어야 함 (2007). 숫자는 결과일 뿐 해자 자체를 보여주지 않음. 해자는 아래 서한 시각에서 따짐'));
    h += `<div class="rows">${rows.join('')}</div><p class="sub">출처: ${esc(fi.source)}. 버핏은 숫자 기준선을 주지 않아 통과·위반을 매기지 않습니다.</p>`;
  }
  h += '<h3 class="mt3">서한 원칙으로 본 이 종목</h3>';
  const bz = ql && ql.buffett;
  if (!bz) {
    h += `<p class="sub">아직 정리하지 않았습니다. 위의 'Claude 조사 맡기기'를 누르면 Claude가 정리해 저장합니다.</p>`;
  } else {
    h += `<p class="sub">정리 ${esc(bz.asof)} · ${esc(bz.by || '')}. 버핏이 이 종목을 두고 한 말이 아니라, 서한의 원칙을 이 종목의 사실에 대입한 것입니다. 괄호 안은 서한 연도.</p>`;
    if (bz.summary) h += `<div class="panel bzsum"><b>${esc(bz.summary)}</b>${bz.needs && bz.needs.length ? `<ul>${bz.needs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>`;
    h += `<div class="rows">${(bz.points || []).map(p => `<div class="r">${bzTag(p.s)}<div><b>${esc(p.k)}</b><span class="d">${esc(p.view)}${yrs(p.letters)}${p.quote ? ` — "${esc(p.quote)}"` : ''}${p.facts && p.facts.length ? srcLinks(ql, p.facts) : ''}</span></div></div>`).join('')}</div>`;
    if (bz.questions && bz.questions.length) h += `<h3 class="mt3">버핏이라면 먼저 물을 질문</h3><ol class="steps">${bz.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol>`;
  }
  box.innerHTML = h;
}

// ---------- 기기 간 동기화: 암호 하나로 잠금 ----------
// 내 자산·하락장 1차 기록·모의투자·GitHub 토큰을 이 브라우저에서 AES-256-GCM으로 암호화해 vault.json에 저장한다.
// 키는 암호에서 PBKDF2-SHA256 60만 회(OWASP Password Storage Cheat Sheet 권고값)로 만든다. 암호 원문은 어디에도 저장하지 않는다.
const VAULT_PATH = 'vault.json', VAULT_ITER = 600000;
const VAULT_KEYS = ['sd.holds', 'sd.holds2', 'sd.herplan', 'sd.tr', 'sd.trdone', 'sd.paper', 'sd.pfs', 'sd.ghtok', 'sd.ghok'];
const b64 = u8 => btoa(Array.from(u8, c => String.fromCharCode(c)).join(''));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const Vault = {
  remote: undefined, applying: false, timer: null,
  hasKey: () => !!store.get('sd.vkey', ''),
  async derive(pass, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name: 'PBKDF2', salt, iterations: VAULT_ITER, hash: 'SHA-256'}, base, {name: 'AES-GCM', length: 256}, true, ['encrypt', 'decrypt']);
  },
  async key() { const raw = store.get('sd.vkey', ''); return raw ? crypto.subtle.importKey('raw', unb64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']) : null; },
  async fetch() {
    try {
      const r = await GH.api(`repos/${REPO}/contents/${VAULT_PATH}?t=${Date.now()}`, {auth: !!GH.tok()});
      const txt = new TextDecoder().decode(unb64(r.content.replace(/\s/g, '')));
      this.remote = JSON.parse(txt);
    } catch (e) { this.remote = e.status === 404 ? null : undefined; }
    return this.remote;
  },
  async decrypt(v, key) {
    const pt = await crypto.subtle.decrypt({name: 'AES-GCM', iv: unb64(v.iv)}, key, unb64(v.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  },
  apply(data, at) {
    this.applying = true;
    for (const k of VAULT_KEYS) { if (k in data) store.set(k, data[k]); else try { localStorage.removeItem(k); } catch (e) {} }
    store.set('sd.vat', at); this.applying = false;
  },
  async push() {
    const key = await this.key(); if (!key || !GH.ok()) return false;
    const data = {}; for (const k of VAULT_KEYS) { const v = store.get(k, undefined); if (v !== undefined) data[k] = v; }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, new TextEncoder().encode(JSON.stringify(data))));
    const at = new Date().toISOString();
    const body = {v: 1, note: '암호화된 개인 데이터. 암호 없이는 읽을 수 없음.', kdf: {alg: 'PBKDF2-SHA256', iter: VAULT_ITER, salt: store.get('sd.vsalt', '')}, iv: b64(iv), ct: b64(ct), at};
    await GH.put(VAULT_PATH, body, '기기 간 동기화 (암호화됨)');
    store.set('sd.vat', at); this.remote = body; try { localStorage.removeItem('sd.vdirty'); } catch (e) {} renderVault();
    return true;
  },
  dirty() {
    if (this.applying || !this.hasKey()) return;
    try { localStorage.setItem('sd.vdirty', '1'); } catch (e) {}  // 올리기 전까지 표시: 네트워크가 막혀도 다음에 다시 올린다
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => { try { await this.push(); } catch (e) { toast('동기화 보류: 이 기기에 저장해 뒀다가 다음에 다시 올립니다. (' + ghErr(e) + ')'); } }, 3000);
  },
  async create(pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await this.derive(pass, salt);
    store.set('sd.vsalt', b64(salt)); store.set('sd.vkey', b64(new Uint8Array(await crypto.subtle.exportKey('raw', key))));
    return this.push();
  },
  async unlock(pass) {
    const v = this.remote || await this.fetch(); if (!v) throw new Error('저장된 데이터가 없습니다');
    const key = await this.derive(pass, unb64(v.kdf.salt));
    let data; try { data = await this.decrypt(v, key); } catch (e) { throw new Error('암호가 맞지 않습니다'); }
    store.set('sd.vsalt', v.kdf.salt); store.set('sd.vkey', b64(new Uint8Array(await crypto.subtle.exportKey('raw', key))));
    this.apply(data, v.at);
  },
  // 다른 기기에서 더 최근에 저장했으면 받아온다 (마지막에 저장한 쪽이 이김)
  async sync() {
    const v = await this.fetch(); renderVault();
    if (!v) return;
    if (!this.hasKey()) { if (!store.get('sd.holds', []).length) toast('다른 기기에서 저장한 내 자산이 있습니다.', {label: '암호로 불러오기', fn: () => openSettings()}); return; }
    let dirty = false; try { dirty = !!localStorage.getItem('sd.vdirty'); } catch (e) {}
    if (dirty) { try { await this.push(); } catch (e) {} return; }  // 이 기기에서 못 올린 변경이 있으면 받기보다 먼저 올린다
    if (v.at && v.at > store.get('sd.vat', '')) {
      try { this.apply(await this.decrypt(v, await this.key()), v.at); location.reload(); }
      catch (e) { toast('다른 기기에서 암호를 바꿨습니다. 설정에서 새 암호로 다시 불러오세요.', {label: '설정 열기', fn: () => openSettings()}); try { localStorage.removeItem('sd.vkey'); } catch (x) {} renderVault(); }
    }
  },
  forget() { for (const k of [...VAULT_KEYS, 'sd.vkey', 'sd.vsalt', 'sd.vat', 'sd.vdirty']) try { localStorage.removeItem(k); } catch (e) {} },
};
function renderVault() {
  const box = $('#vaultBox'); if (!box) return;
  const v = Vault.remote, has = Vault.hasKey();
  const when = v && v.at ? new Date(v.at).toLocaleString('ko-KR', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '';
  const passRow = (id, ph) => `<input id="${id}" type="password" autocomplete="new-password" spellcheck="false" placeholder="${ph}" minlength="12">`;
  if (has) box.innerHTML = `<p class="sub">켜짐 · 이 기기에서 바꾼 내 자산·1차 기록·모의투자는 몇 초 뒤 자동 저장되고, 다른 기기에서 열 때 최신 것으로 맞춰집니다.${when ? ` 마지막 저장 ${esc(when)}.` : ''}</p>
    <div class="actions"><button id="vPush" type="button">지금 저장</button><button id="vOut" class="ghost danger" type="button">이 기기에서 로그아웃</button></div>
    <details class="vchg"><summary>암호 바꾸기</summary><div class="vform">${passRow('vP1', '새 암호 (12자 이상)')}${passRow('vP2', '한 번 더')}<button id="vSet" class="primary" type="button">바꾸기</button></div></details>`;
  else if (v) box.innerHTML = `<p class="sub">저장된 데이터가 있습니다${when ? ` (${esc(when)})` : ''}. 암호를 넣으면 내 자산과 GitHub 연결이 이 기기에 그대로 들어옵니다.</p>
    <div class="vform">${passRow('vP1', '암호')}<button id="vOpen" class="primary" type="button">불러오기</button></div>
    <p class="sub small">이 기기의 기존 내 자산은 저장된 것으로 바뀝니다. 회사·공용 PC에서는 불러오지 마세요.</p>`;
  else if (v === undefined) box.innerHTML = '<p class="sub">저장소 상태를 확인하지 못했습니다. 잠시 뒤 다시 열어 보세요.</p>';
  else box.innerHTML = GH.ok() ? `<p class="sub">아직 꺼져 있습니다. 암호를 정하면 이 기기의 내 자산·1차 기록·모의투자·GitHub 연결을 암호화해 저장하고, 다른 기기에서는 암호만 넣으면 됩니다.</p>
    <div class="vform">${passRow('vP1', '암호 (12자 이상, 다른 곳에 안 쓰는 긴 문장 권장)')}${passRow('vP2', '한 번 더')}<button id="vSet" class="primary" type="button">켜기</button></div>
    <p class="sub small">암호화된 파일(vault.json)은 공개 저장소에 올라가지만 암호 없이는 읽을 수 없습니다. 암호를 잊으면 복구할 수 없으니(이 기기 데이터는 남음) 따로 적어 두세요.</p>`
    : '<p class="sub">먼저 위에서 GitHub를 연결해야 켤 수 있습니다(처음 한 번).</p>';
}
$('#vaultBox').addEventListener('click', async e => {
  const id = e.target.id, msg = t => { let p = $('#vMsg'); if (!p) { p = document.createElement('p'); p.id = 'vMsg'; p.className = 'note-hl'; $('#vaultBox').appendChild(p); } p.textContent = t; };
  if (id === 'vSet') {
    const a = $('#vP1').value, b = $('#vP2').value;
    if (a.length < 12) return msg('암호는 12자 이상이어야 합니다.');
    if (a !== b) return msg('두 암호가 다릅니다.');
    e.target.disabled = true; msg('암호화해서 저장하는 중… (몇 초 걸립니다)');
    try { await Vault.create(a); renderVault(); toast('동기화를 켰습니다. 다른 기기에서는 설정 → 암호로 불러오기.'); } catch (err) { e.target.disabled = false; msg('실패: ' + ghErr(err)); }
  } else if (id === 'vOpen') {
    const a = $('#vP1').value; if (!a) return msg('암호를 넣으세요.');
    e.target.disabled = true; msg('여는 중…');
    try { await Vault.unlock(a); toast('불러왔습니다.'); setTimeout(() => location.reload(), 600); } catch (err) { e.target.disabled = false; msg(err.message); }
  } else if (id === 'vPush') {
    try { await Vault.push(); toast('저장했습니다.'); } catch (err) { msg('실패: ' + ghErr(err)); }
  } else if (id === 'vOut') {
    if (!confirm('이 기기에서 내 자산·GitHub 토큰·동기화 키를 지웁니다. 저장된 데이터(vault.json)는 남아 있어 암호로 다시 불러올 수 있습니다. 진행할까요?')) return;
    Vault.forget(); location.reload();
  }
});

// ---------- 신호 검증 (과거 데이터 백테스트, 규칙 변경 없음. 12/31 점검 근거) ----------
let BT = null, btLoading = false;
async function renderBacktest() {
  const box = $('#btBody'); if (!box) return;
  if (!BT) { if (!btLoading) { btLoading = true; try { BT = await getJSON('data/backtest.json'); } catch (e) { BT = {err: 1}; } btLoading = false; } else return; }
  if (BT.err) { box.innerHTML = '<p class="sub">검증 데이터가 아직 없습니다. 다음 시세 갱신 뒤에 채워집니다.</p>'; return; }
  const sgn = (v, d = 1) => fin(v) ? `<span class="pl ${v > 0 ? 'up' : v < 0 ? 'dn' : ''}">${pct(v, d)}</span>` : '<span class="sub">—</span>';
  const keys = ['sp500', 'ndx', 'kospi'];
  // 1. 월 적립
  const mrows = keys.flatMap(k => { const I = BT.idx[k]; return I.monthly.map(m => {
    const d = m.rule_irr - m.dca_irr, w = m.wins;
    return `<tr><td><b>${esc(I.label)}</b><small>${m.start}년부터 · ${m.months}개월</small></td>
      <td class="n" data-l="규칙대로">연 ${num(m.rule_irr, 1)}%</td><td class="n" data-l="매달 그냥 적립">연 ${num(m.dca_irr, 1)}%</td>
      <td class="n" data-l="차이"><span class="pl ${d > 0.05 ? 'up' : d < -0.05 ? 'dn' : ''}">${d > 0 ? '+' : ''}${num(d, 1)}%p</span></td>
      <td class="n" data-l="현금 대기">${m.cash_share}%<small>최장 ${m.max_cash_months}개월</small></td>
      <td class="n" data-l="연말마다 끊어 보면">${w ? `${w[0]}승 ${w[1]}패 ${w[2] - w[0] - w[1]}비김` : '—'}</td></tr>`; }); }).join('');
  // 2. 급등일
  const srows = keys.map(k => { const I = BT.idx[k], s = I.surge; if (!s) return '';
    return `<tr><td><b>${esc(I.label)}</b><small>${s.from || esc(I.data_from.slice(0, 4))}년~ · ${s.n}번</small></td><td class="n" data-l="급등 다음 날 평균">${sgn(s.next_avg, 2)}</td><td class="n" data-l="다음 날 내린 비율">${s.next_down}%</td><td class="n" data-l="평소 하루 평균">${sgn(s.base_avg, 2)}</td>
      <td class="bti" data-l="해석"><small class="wrap">${s.next_avg < 0 ? `하루 미루면 평균 ${num(Math.abs(s.next_avg), 2)}% 싸게 삼` : `하루 미루면 평균 ${num(s.next_avg, 2)}% 비싸게 삼`}</small></td></tr>`; }).join('');
  // 3. 하락장 1·2·3차
  const bear = keys.map(k => { const I = BT.idx[k], R = I.rule;
    const eps = I.bear.slice().reverse().map(e => `<tr class="${e.open ? 'open' : ''}"><td><b>${esc(e.buys[0].d.slice(0, 7))}</b><small>고점 ${esc(e.ath_d)}${e.open ? ' · 진행 중' : ''}</small></td>
      ${[0, 1, 2].map(j => { const b = e.buys[j]; return b ? `<td class="n" data-l="${j + 1}차"><small>${esc(b.d)} · ${esc(b.how)}</small>1년 ${sgn(b.y1)}<small>3년 ${fin(b.y3) ? pct(b.y3) : '—'}</small></td>` : `<td class="n" data-l="${j + 1}차"><small>${e.open ? '아직' : '안 옴'}</small></td>`; }).join('')}
      <td class="n" data-l="1차 뒤 추가 하락">${pct(e.after1_dd)}<small>바닥 ${esc(e.bottom_d)}</small></td>
      <td class="n" data-l="고점 회복">${e.recover_d ? esc(e.recover_d) : '<small>미회복</small>'}</td></tr>`).join('');
    return `<h3 class="bth">${esc(I.label)} <small>1차 고점 대비 ${R.t1}% · 2차 1차 대비 ${R.t2}% 또는 FTD · 3차 1차 대비 ${R.t3}% 또는 200일선 회복 · 비교: 아무 날에나 샀을 때 1년 뒤 평균 ${pct(I.base.y1)}(오른 비율 ${I.base.y1_up}%), 3년 뒤 ${pct(I.base.y3)}</small></h3>
      <div class="ftbl"><table class="tbl stbl scr bt"><thead><tr><th>하락장</th><th>1차</th><th>2차</th><th>3차</th><th>1차 뒤 추가 하락</th><th>고점 회복</th></tr></thead><tbody>${eps}</tbody></table></div>`; }).join('');
  const btc = (BT.btc.bear || []).slice().reverse().map(e => `<tr><td><b>${esc(e.buys[0].d.slice(0, 7))}</b><small>고점 ${esc(e.ath_d)}${e.open ? ' · 진행 중' : ''}</small></td>${[0, 1].map(j => { const b = e.buys[j]; return b ? `<td class="n" data-l="${j + 2}차"><small>${esc(b.d)} · ${esc(b.how)}</small>1년 ${sgn(b.y1)}<small>3년 ${fin(b.y3) ? pct(b.y3) : '—'}</small></td>` : `<td class="n" data-l="${j + 2}차"><small>${e.open ? '아직' : '안 옴'}</small></td>`; }).join('')}</tr>`).join('');
  box.innerHTML = `
    <p class="lensnote">우리 규칙을 과거에 그대로 적용했으면 어땠는지 봅니다. 규칙은 바꾸지 않습니다. 결과는 12/31 점검 때 근거로만 씁니다.</p>
    <div class="sechead"><h2>1. 월 적립: 조건이 맞을 때만 사기 vs 매달 그냥 사기</h2><span class="sub">S&amp;P·나스닥은 월말 10개월선 위일 때, 코스피는 고점 대비 −30% 이하일 때만 사고 아니면 현금으로 모음</span></div>
    <div class="ftbl"><table class="tbl stbl scr bt"><thead><tr><th>지수 · 기간</th><th>규칙대로</th><th>매달 그냥 적립</th><th>차이</th><th>현금 대기</th><th>연말마다 끊어 보면</th></tr></thead><tbody>${mrows}</tbody></table></div>
    <p class="sub">연 환산 수익률(돈을 넣은 시점까지 반영). 현금은 이자 0%로 계산해 규칙 쪽에 불리합니다. ‘연말마다 끊어 보면’은 각 해 12월 말에 결과를 냈다면 규칙이 앞선 해·뒤진 해·0.05%p 안쪽으로 비긴 해의 수입니다(끝 시점 운을 덜기 위함).</p>
    <div class="sechead"><h2>2. 급등일(+3% 초과)에 사지 않기</h2><span class="sub">그날 대신 다음 날 샀다면</span></div>
    <div class="ftbl"><table class="tbl stbl scr bt"><thead><tr><th>지수</th><th>급등 다음 날 평균</th><th>다음 날 내린 비율</th><th>평소 하루 평균</th><th>해석</th></tr></thead><tbody>${srows}</tbody></table></div>
    <div class="sechead"><h2>3. 하락장 1·2·3차 매수</h2><span class="sub">각 매수 시점에서 1년·3년 뒤 지수 수익률. 고점을 새로 쓰면 하락장 하나가 끝난 것으로 봄</span></div>
    ${bear}
    <h3 class="bth">비트코인 (달러) <small>2차 고점 대비 −70% · 3차 200일선 위 · ${esc(BT.btc.data_from.slice(0, 4))}년부터</small></h3>
    <div class="ftbl"><table class="tbl stbl scr bt"><thead><tr><th>하락장</th><th>2차</th><th>3차</th></tr></thead><tbody>${btc}</tbody></table></div>
    <div class="panel btnote"><b>읽을 때 주의</b>
      <p>· 규칙은 과거를 보고 만든 것이라 같은 기간 결과는 좋게 나오기 쉽습니다(과최적화). 기간을 나눠 둔 이유입니다.</p>
      <p>· 하락장은 지수마다 3~12번뿐이라 통계로 단정할 수 없습니다. 한 번의 실패(예: 2000년 나스닥)가 평균을 크게 바꿉니다.</p>
      <p>· 가격지수 기준이라 배당이 빠져 있습니다. 실제 ETF 수익률은 연 1~2%p 정도 더 높습니다. 세금·수수료·환율은 넣지 않았습니다.</p>
      <p>· FTD는 사이트의 판정과 같은 정의(최저점 뒤 4일차 이후 +1.25% 상승 + 거래량 증가)입니다. 출처: ${esc(BT.src)} 계산 ${esc((BT.made || '').slice(0, 10))}.</p>
    </div>`;
}

// =====================================================================
// 발굴: 조건 검색 + 모의투자 (규칙 밖, 기능 점검용. 실매수는 12/31 안건으로만)
// 필터 정의·프리셋은 screen_presets.json 하나를 수집 스크립트와 같이 쓴다.
// =====================================================================
let SC = null, SP = null, PA = null, scLoading = false;
const FIN_WORDS = ['금융', '은행', '보험', '증권', '카드', '창업투자'];
const isFin = r => FIN_WORDS.some(w => (r.s || '').includes(w));
let fst = store.get('sd.find2', {mkt: 'US', preset: 'value', f: null, ind: '', sort: null});

async function loadScreen() {
  if (SC || scLoading) return;
  scLoading = true;
  try { [SC, SP] = await Promise.all([getJSON('data/screen.json'), getJSON('screen_presets.json')]); } catch (e) { SC = {us: [], kr: []}; SP = SP || {fields: [], presets: [], sorts: {cap: '시총 큰 순'}}; }
  try { PA = await getJSON('data/paper_auto.json'); } catch (e) { PA = null; }
  if (fst.preset && !SP.presets.some(x => x.id === fst.preset)) fst.f = null;  // 없어진 프리셋이면 첫 프리셋으로
  if (!fst.f) { const p = SP.presets.find(x => x.id === fst.preset) || SP.presets[0]; fst.preset = p ? p.id : ''; fst.f = p ? {...p.f} : {}; fst.sort = p ? p.sort : 'cap'; }
  scLoading = false;
  renderFind();
  if (who === 'her') renderHerPlan();
}
const scRows = mkt => (SC && SC[mkt === 'US' ? 'us' : 'kr']) || [];
function passField(r, d, lim) {
  const v = r[d.k];
  if (d.op === 'flag') return v === 1;
  if (d.nofin && isFin(r)) return true;
  if (d.kronly && !r.m) return true;  // 한국에만 있는 데이터(기관·외국인 순매수): 미국 종목은 판정에서 뺌
  if (!fin(v)) {
    // 기저효과 종목: 성장률 크기는 믿을 수 없지만 '줄지 않음(0% 이상)'은 통과 (수집 스크립트와 같은 규칙)
    return d.k === 'nig' && r.ngn === 'base' && d.op === 'min' && lim <= 0;
  }
  return d.op === 'min' ? v >= lim : v <= lim;
}
function pass(r, f) {
  for (const d of SP.fields) { const lim = f[d.id]; if (fin(lim) && !passField(r, d, lim)) return false; }
  return true;
}
// CAN SLIM: 글자별 통과 여부 (조건칸 값 기준). 켜진 조건이 없는 글자는 null
const CSL = ['C', 'A', 'N', 'S', 'L', 'I'];
function csCheck(r, f) {
  const out = {};
  CSL.forEach(L => { const ds = SP.fields.filter(d => d.cs === L && fin(f[d.id]) && (!d.kronly || r.m)); out[L] = ds.length ? ds.every(d => passField(r, d, f[d.id])) : null; });
  return out;
}
// CAN SLIM M: 시장 방향 (오닐: FTD로 상승이 확인됐거나 지수가 50·200일선 위일 때만 새로 산다)
function csMarket(mkt) {
  const sym = mkt === 'US' ? '^GSPC' : '^KS11', a = M && M.symbols && M.symbols[sym]; if (!a) return null;
  const st = (a.sig && a.sig.state) || {}, ftd = a.ftd || {}, name = mkt === 'US' ? 'S&P 500' : '코스피';
  if (ftd.status === '발생' && ftd.ftd_date) return {ok: true, t: `${name} ${ftd.ftd_date} FTD(반등 확인일) 뒤 상승 시도 중`, d: `저점 ${ftd.low_date} 이후. 오닐 기준으로는 새 매수를 시작할 수 있는 구간. FTD 뒤에도 실패하는 경우가 있음`};
  if (st.p50 > 0 && st.p200 > 0) return {ok: true, t: `${name} 50일선·200일선 위`, d: '상승 추세'};
  return {ok: false, t: `${name} 조정 중`, d: `50일선 ${st.p50 > 0 ? '위' : '아래'} · 200일선 ${st.p200 > 0 ? '위' : '아래'} · 반등 확인일(FTD) ${ftd.status || '없음'}. 오닐은 이때 새로 사지 않고 기다림`};
}
const SORTF = {rs: r => -(fin(r.rs) ? r.rs : -1), bcap: r => fin(r.bcap) ? r.bcap : 1e9, cap: r => -(r.cap || 0), per: r => fin(r.per) && r.per > 0 ? r.per : 1e9, roe: r => -(fin(r.roe) ? r.roe : -1e9), nig: r => -(fin(r.nig) ? r.nig : -1e9), revg: r => -(fin(r.revg) ? r.revg : -1e9), dy: r => -(fin(r.dy) ? r.dy : -1), peg: r => fin(r.peg) ? r.peg : 1e9};
const capTxt = (r, mkt) => mkt === 'US' ? (r.cap >= 10000 ? num(r.cap / 10000, 2) + '조달러' : num(r.cap, 0) + '억달러') : (r.cap >= 10000 ? num(r.cap / 10000, 1) + '조원' : num(r.cap, 0) + '억원');
const vtxt = (v, u, d = 1) => fin(v) ? num(v, d) + u : '—';
const NGN = {loss: '최근 적자', turn: '흑자 전환', base: '급증(기저)'};
const nigTxt = r => fin(r.nig) ? num(r.nig, 1) + '%' : r.ngn ? `<small class="ngn">${NGN[r.ngn]}</small>` : '—';
const preName = id => ((SP && SP.presets.find(x => x.id === id)) || {}).n || '직접 설정';

function stdTable(rows, mkt, cur, held) {
  return `  <div class="ftbl"><table class="tbl stbl scr"><thead><tr><th>종목</th><th>현재가</th><th>PER</th><th>PBR</th><th>ROE</th><th>순이익↑</th><th>매출↑</th><th>부채</th><th>배당</th><th></th></tr></thead><tbody>
  ${rows.slice(0, 150).map(r => `<tr>
    <td><button type="button" class="lnk" data-fopen="${esc(r.c)}">${esc(r.n)}</button><small>${esc(r.s || '')}${r.fx ? ' · 해외' : ''} · ${capTxt(r, mkt)}</small></td>
    <td class="n cp">${px(r.p, cur)}${fin(r.hi) ? `<small>52주 고점 ${pct(r.hi)}</small>` : ''}</td>
    <td class="n" data-l="PER">${vtxt(r.per, '')}</td><td class="n" data-l="PBR">${vtxt(r.pbr, '', 2)}</td><td class="n" data-l="ROE">${vtxt(r.roe, '%')}</td>
    <td class="n" data-l="순이익↑">${nigTxt(r)}</td><td class="n" data-l="매출↑">${vtxt(r.revg, '%')}</td><td class="n" data-l="부채">${isFin(r) ? '<small>금융</small>' : vtxt(r.debt, '%', 0)}</td><td class="n" data-l="배당">${vtxt(r.dy, '%')}</td>
    <td>${held.has(mkt + ':' + r.c) ? '<small class="sub">모의 보유</small>' : `<button type="button" class="mini" data-pbuy="${esc(r.c)}">모의 매수</button>`}</td></tr>`).join('')}
  </tbody></table></div>`;
}
const pbuyCell = (r, mkt, held) => held.has(mkt + ':' + r.c) ? '<small class="sub">모의 보유</small>' : `<button type="button" class="mini" data-pbuy="${esc(r.c)}">모의 매수</button>`;
const qgTxt = (v, n) => fin(v) ? pct(v) : n ? `<small class="ngn">${NGN[n]}</small>` : '—';
function csRow(r, mkt, cur, held, ck) {
  const chips = CSL.map(L => `<span class="csl ${ck[L] === true ? 'ok' : ck[L] === false ? 'no' : 'na'}" title="${L}">${L}</span>`).join('');
  return `<tr>
    <td><button type="button" class="lnk" data-fopen="${esc(r.c)}">${esc(r.n)}</button><small>${esc(r.s || '')}${r.fx ? ' · 해외' : ''} · ${capTxt(r, mkt)}</small></td>
    <td class="n cp">${px(r.p, cur)}${fin(r.hi) ? `<small>52주 고점 ${pct(r.hi)}</small>` : ''}</td>
    <td class="n" data-l="분기 이익↑">${qgTxt(r.qng, r.qngn)}</td><td class="n" data-l="분기 매출↑">${qgTxt(r.qrg)}</td>
    <td class="n" data-l="연 이익↑(최저)">${fin(r.ang) ? pct(r.ang) + `<small>${r.angy}년</small>` : '—'}</td><td class="n" data-l="ROE">${vtxt(r.roe, '%')}</td>
    <td class="n" data-l="수요÷공급">${vtxt(r.ud, '배', 2)}${fin(r.vr) ? `<small>최근 거래량 ${num(r.vr, 2)}배</small>` : ''}</td><td class="n" data-l="상대강도">${fin(r.rs) ? r.rs : '—'}</td>
    <td class="n" data-l="기관·외국인">${!r.m ? '<small>데이터 없음</small>' : fin(r.inst) ? pct(r.inst) + (fin(r.instf) ? `<small>외국인 ${r.instf > 0 ? '+' : ''}${num(r.instf, 2)}%p</small>` : '') : '—'}</td>
    <td class="cscell" data-l="CAN SLIM">${chips}</td><td>${pbuyCell(r, mkt, held)}</td></tr>`;
}
function csTable(rows, mkt, cur, held, all) {
  const m = csMarket(mkt), head = '<thead><tr><th>종목</th><th>현재가</th><th>분기 이익↑</th><th>분기 매출↑</th><th>연 이익↑(최저)</th><th>ROE</th><th>수요÷공급</th><th>상대강도</th><th>기관·외국인</th><th>CAN SLIM</th><th></th></tr></thead>';
  const act = CSL.filter(L => SP.fields.some(d => d.cs === L && fin(fst.f[d.id]) && (!d.kronly || mkt !== 'US')));
  const scored = all.filter(r => (!fst.ind || r.s === fst.ind)).map(r => { const ck = csCheck(r, fst.f); return {r, ck, n: act.filter(L => ck[L]).length}; });
  const pass = new Set(rows.map(r => r.c));
  const near = scored.filter(x => !pass.has(x.r.c) && x.n === act.length - 1).sort((a, b) => SORTF.rs(a.r) - SORTF.rs(b.r));
  const ckOf = r => csCheck(r, fst.f);
  return (m ? `<div class="csm ${m.ok ? 'ok' : 'no'}"><span class="csl ${m.ok ? 'ok' : 'no'}">M</span><div><b>${esc(m.t)}</b><small>${esc(m.d)}</small></div></div>` : '')
    + (rows.length ? `<div class="ftbl"><table class="tbl stbl scr cs">${head}<tbody>${rows.slice(0, 150).map(r => csRow(r, mkt, cur, held, ckOf(r))).join('')}</tbody></table></div>` : `<p class="panel csnone">${act.length}가지(${act.join('·')})를 모두 맞춘 종목이 지금은 없습니다.${m && !m.ok ? ' 오닐 기준은 원래 엄격해서, 시장이 조정 중일 때는 거의 걸리지 않습니다.' : ''} 아래 '한 가지만 못 맞춘 종목'을 함께 보세요.</p>`)
    + (near.length ? `<details class="csnear"${rows.length < 5 ? ' open' : ''}><summary>한 가지만 못 맞춘 종목 ${near.length}개 · 빨간 글자가 못 맞춘 항목</summary><div class="ftbl"><table class="tbl stbl scr cs">${head}<tbody>${near.slice(0, 60).map(x => csRow(x.r, mkt, cur, held, x.ck)).join('')}</tbody></table></div></details>` : '')
    + `<details class="fhelp cshelp"><summary>CAN SLIM 점수표 읽는 법</summary>
      <p><b>C</b> 최근 분기 순이익과 매출이 1년 전 같은 분기보다 각각 25% 이상 늘었는지. 오닐은 주당순이익(EPS)을 보지만 여기선 지배주주 순이익으로 대신함(자사주 매입 효과는 빠짐).</p>
      <p><b>A</b> 연간 순이익이 해마다 25% 이상 늘었는지(미국 최근 3년, 한국 최근 2년치 비교 가능) + ROE 17% 이상.</p>
      <p><b>N</b> 신제품·새 경영진 같은 '새로운 것'은 숫자로 못 걸러서, 오닐이 매수 위치로 본 '52주 고점에서 15% 안'만 확인. 새로운 것은 종목을 눌러 직접 확인.</p>
      <p><b>S</b> 수요와 공급. 최근 50거래일 동안 오른 날 거래량 합이 내린 날 거래량 합 이상(1배 이상)인지 = 사려는 힘이 팔려는 힘보다 큼. 아래 작은 글씨 '최근 거래량'은 10일 평균 ÷ 50일 평균으로 참고만 함(오닐은 돌파하는 날 거래량이 평소보다 40~50% 이상 늘기를 봄).</p>
      <p><b>L</b> 상대강도: 최근 3개월 수익률에 2배 가중을 둔 1년 수익률을 같은 시장 안에서 1~99로 순위 매김(IBD 상대강도 등급을 흉내 낸 근사치). 80 이상 = 상위 20%.</p>
      <p><b>I</b> 기관이 사고 있는지. 한국: 최근 60거래일(약 한 분기) 기관+외국인 순매수 합을 같은 기간 거래량으로 나눈 값(%)이 0.1% 이상이면 통과. 작은 글씨는 같은 기간 외국인 지분율 변화. 출처: 네이버 증권 종목별 투자자 매매 동향. 미국: 기관 보유(13F)는 분기마다 45일 늦게 나오고 종목별 무료 자료가 없어 판정에서 뺌(회색 I).</p>
      <p><b>M</b> 종목이 아니라 시장 전체. 지수가 반등 확인일(FTD) 뒤이거나 50·200일선 위면 상승, 아니면 조정 중. 오닐은 조정 중엔 새로 사지 않음.</p>
      <p>오닐의 매도 규칙(산 값에서 7~8% 빠지면 손절)과 신고가 매수는 우리 규칙·버핏 원칙과 다릅니다. 이 프리셋은 후보를 보는 용도이고, 실제 매수는 12/31 안건으로만 다룹니다.</p></details>`;
}
function bearTable(rows, mkt, cur, held) {
  const B = (SC.bear || {})[mkt === 'US' ? 'us' : 'kr'];
  const eps = B ? B.eps : [];
  const row = r => `<tr>
    <td><button type="button" class="lnk" data-fopen="${esc(r.c)}">${esc(r.n)}</button><small>${esc(r.s || '')}${r.fx ? ' · 해외' : ''} · ${capTxt(r, mkt)}</small>${r.beps ? `<small class="bepsl">하락장별 ${r.beps.map((v, i) => `<span>${eps[i] ? eps[i].from.slice(0, 4) : ''} <b class="${v > eps[i].idx ? 'up' : 'dn'}">${pct(v)}</b></span>`).join(' · ')}</small>` : ''}</td>
    <td class="n cp">${px(r.p, cur)}</td>
    <td class="n" data-l="평균 낙폭">${fin(r.bavg) ? pct(r.bavg) : '—'}<small>지수 ${fin(r.bidx) ? pct(r.bidx) : '—'}</small></td>
    <td class="n" data-l="지수 대비">${!fin(r.bcap) ? '—' : r.bavg >= 0 ? '<small>평균은 오름</small>' : r.bcap + '%'}</td>
    <td class="n" data-l="덜 빠짐">${fin(r.bn) ? `${r.bwin}/${r.bn}번` : '—'}</td>
    <td class="n" data-l="최악">${fin(r.bworst) ? pct(r.bworst) : '—'}<small>지수 ${fin(r.biworst) ? pct(r.biworst) : '—'}</small></td>
    <td class="n" data-l="배당">${vtxt(r.dy, '%')}</td>
    <td>${pbuyCell(r, mkt, held)}</td></tr>`;
  return (rows.length ? `<div class="ftbl"><table class="tbl stbl scr bear"><thead><tr><th>종목</th><th>현재가</th><th>하락장 평균 낙폭</th><th>지수 대비</th><th>덜 빠진 횟수</th><th>가장 크게 빠졌을 때</th><th>배당</th><th></th></tr></thead><tbody>${rows.slice(0, 150).map(row).join('')}</tbody></table></div>` : '<p class="panel csnone">조건을 모두 맞춘 종목이 없습니다.</p>')
    + (eps.length ? `<details class="fhelp" open><summary>${esc(B.index)} 하락장 ${eps.length}번 (2005년 이후, 고점 대비 ${B.down}% 이상 하락)</summary>
      <table class="ftab"><thead><tr><th>고점 주</th><th>저점 주</th><th>지수</th></tr></thead><tbody>${eps.map(e => `<tr><td>${e.from}</td><td>${e.to}</td><td class="dn">${pct(e.idx)}</td></tr>`).join('')}</tbody></table>
      <p><b>읽는 법</b> 평균 낙폭은 그 종목이 겪은 하락장마다 지수 고점 주 → 저점 주 동안의 수익률(배당 포함)을 평균한 값. 지수 대비 70% = 지수가 10% 빠질 때 평균 7% 빠짐. 구간별 숫자에서 초록 = 그 하락장에서 지수보다 덜 빠짐, 빨강 = 지수보다 더 빠짐.</p>
      <p><b>한계</b> 저점에서 ${B.up}% 넘게 반등해야 하락장이 끝난 것으로 봄. 마지막 구간이 아직 반등 전이면 진행 중인 하락장. 상장한 지 오래되지 않은 종목은 겪은 하락장이 적어 빠집니다. 지금 시총 상위에 살아남은 종목만 보므로 실제보다 좋게 보입니다. 덜 빠지는 종목은 반등장에서도 덜 오르는 경우가 많습니다.</p></details>` : '');
}
// ---------- 신고가 돌파 (한국 전용, scripts/fetch_screen.py kr_nh가 계산) ----------
const NHST = {bo: ['돌파 확인', 'ok'], wait: ['돌파 대기', 'wt'], old: ['돌파 4~10일째', 'na'], nv: ['거래량 부족 돌파', 'na']};
const NHORD = {bo: 0, wait: 1, old: 2, nv: 3};
function nhPick(all) {
  return all.filter(r => r.nh && NHST[r.nh.st] && (!fst.ind || r.s === fst.ind)).sort((a, b) => {
    const x = a.nh, y = b.nh;
    if (x.st !== y.st) return NHORD[x.st] - NHORD[y.st];
    if (x.st === 'wait') return x.gap - y.gap;
    return x.age - y.age || (y.vx || 0) - (x.vx || 0);
  });
}
function nhTable(rows, mkt, held) {
  if (mkt === 'US') return '<p class="panel csnone">이 프리셋은 한국 전용입니다. 미국은 같은 검증(2018~2026, 875종목)에서 신고가 돌파·근접 종목이 시장보다 못해서 넣지 않았습니다.</p>';
  const a = M && M.symbols && M.symbols['^KS11'], s = a && a.sig && a.sig.state, up = s && fin(s.p200) ? s.p200 > 0 : null;
  const reg = up === null ? '' : `<div class="csm ${up ? 'ok' : 'no'}"><span class="csl ${up ? 'ok' : 'no'}">M</span><div><b>코스피 200일선 ${up ? '위' : '아래'}</b><small>${up ? '검증에서 효과가 확인된 국면입니다 (돌파 확인 뒤 20일 초과 +2.0%p).' : '이 국면에서는 돌파 확인도 초과 수익이 통계적으로 확인되지 않았습니다 (+0.9%p, 유의하지 않음). 참고만 하세요.'}</small></div></div>`;
  const row = r => {
    const h = r.nh, [lab, cls] = NHST[h.st], brk = h.st !== 'wait';
    const sub = brk ? `${h.d.slice(5).replace('-', '/')} 돌파 · ${h.age ? h.age + '거래일째' : '오늘'}${h.st === 'old' ? ' · 효과 약해짐' : h.st === 'nv' ? ' · 검증상 효과 없음' : ''}` : `고점까지 +${num(h.gap, 1)}%`;
    return `<tr>
    <td><button type="button" class="lnk" data-fopen="${esc(r.c)}">${esc(r.n)}</button><small>${esc(r.s || '')} · ${capTxt(r, mkt)}</small></td>
    <td data-l="상태"><span class="nhs ${cls}">${lab}</span><small>${sub}</small></td>
    <td class="n" data-l="종가">${won(h.c)}<small>${esc(h.asof.slice(5).replace('-', '/'))} 정규장</small></td>
    <td class="n" data-l="돌파 기준">${brk ? won(h.bp) + '<small>돌파일 종가</small>' : won(h.hp) + '<small>52주 종가 고점 · 종가로 넘어야 함</small>'}</td>
    <td class="n" data-l="무효선">${brk ? won(h.stop) + `<small>지금보다 ${pct((h.stop / h.c - 1) * 100)}</small>` : '—<small>돌파 뒤 정해짐</small>'}</td>
    <td class="n" data-l="돌파일 거래량">${brk && fin(h.vx) ? num(h.vx, 1) + '배' + `<small>50일 평균 대비 · 1.5배 이상이어야 확인</small>` : '—'}</td>
    <td>${pbuyCell(r, mkt, held)}</td></tr>`;
  };
  return reg + (rows.length ? `<div class="ftbl"><table class="tbl stbl scr nh"><thead><tr><th>종목</th><th>상태</th><th>종가</th><th>돌파 기준</th><th>무효선</th><th>돌파일 거래량</th><th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : '<p class="panel csnone">지금 돌파 확인·대기 종목이 없습니다. 고점 근처 종목이 적은 하락 국면에서는 자주 비어 있습니다.</p>')
    + `<details class="fhelp"><summary>판정 기준과 검증 결과</summary>
      <p><b>돌파 확인</b> 종가가 직전 252거래일(약 1년) 종가 최고값을 넘은 날, 거래량이 직전 50일 평균의 1.5배 이상이고 그날부터 3거래일 이내. 직전 돌파에서 20거래일이 지나야 새 돌파로 셉니다.</p>
      <p><b>돌파 대기</b> 종가가 52주 종가 고점의 95% 이상이고 아직 넘지 못한 종목. 지켜볼 목록이고, 넘는 날 거래량이 붙는지를 봅니다.</p>
      <p><b>4~10일째 · 거래량 부족 돌파</b> 참고용 표시. 돌파 뒤 무효선(돌파일 종가 −8%)을 종가로 깬 종목은 목록에서 뺍니다.</p>
      <p><b>검증</b> 한국 시총 상위 293종목, Yahoo 일봉 2018~2026, 같은 날 전체 종목 대비 이후 20일 수익률(매매비용 0.3% 차감). 돌파 확인 당일 +1.44%p(t=3.1), 3거래일 뒤 +0.62%p로 줄어듦. 코스피 200일선 위 +1.8~2.0%p, 아래 +0.5~0.9%p(유의하지 않음). 돌파 대기 +0.18%p(유의하지 않음), 거래량 없는 돌파 −0.29%p. 돌파 확인 종목도 44%는 20일 안에 무효선까지 빠졌고, 시장보다 나은 종목은 44%였습니다(평균은 크게 오른 일부가 끌어올림).</p>
      <p><b>한계</b> 지금 시총 상위 종목만으로 과거를 시험해 생존 편향이 있습니다. 기간이 약 9년으로 짧습니다. 상장 1년 남짓 안 된 종목과 매각·공개매수로 가격이 묶인 종목(20일 변동성이 1년 평균의 1/3 미만)은 뺍니다. 종가는 네이버 대신 Yahoo 정규장 종가를 씁니다(네이버 일봉은 시간외 가격이 섞이는 날이 있음).</p>
      <p>신고가 매수와 −8% 손절은 우리 규칙(개별주에 새 돈을 넣지 않음)과 다릅니다. 이 프리셋은 관찰용이고, 실제 매수는 12/31 안건으로만 다룹니다.</p></details>`;
}
// ---------- 테마 흐름: 네이버 테마별로 돈이 몰리는 곳 (scripts/fetch_themes.py가 계산) ----------
let TH = null, thLoading = false;
const modeSeg = () => `<div class="seg fmode" role="tablist">${[['screen', '조건 검색'], ['theme', '테마 흐름']].map(([k, n]) => `<button type="button" role="tab" data-fmode="${k}" aria-selected="${(fst.mode || 'screen') === k}">${n}</button>`).join('')}</div>`;
async function loadThemes() {
  if (TH || thLoading) return;
  thLoading = true;
  try { TH = await getJSON('data/themes.json'); } catch (e) { TH = {themes: []}; }
  thLoading = false;
  if (curView() === 'find') renderFind();
}
const pctS = v => fin(v) ? (v > 0 ? '+' : '') + v.toFixed(1) + '%' : '–';
const ckS = v => v === true ? '<b class="ok">✓</b>' : v === false ? '<span class="no">✗</span>' : '<span class="sub">?</span>';
function renderThemeView(box) {
  if (!TH) { box.innerHTML = modeSeg() + '<p class="sub">테마 데이터를 불러오는 중…</p>'; loadThemes(); return; }
  const T = TH.themes || [];
  if (!T.length) { box.innerHTML = modeSeg() + '<p class="sub">테마 흐름 데이터가 아직 없습니다. 다음 시세 갱신(07:10·16:10) 뒤에 채워집니다.</p>'; return; }
  const P = T.filter(t => t.pass), W = T.filter(t => !t.pass);
  const C = TH.crit || {theme: [], stock: []};
  const made = TH.made ? new Date(TH.made).toLocaleString('ko-KR', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '';
  const tk = ['T1', 'T2', 'T3'];
  const stTbl = t => {
    const S = t.stocks || [], ok = S.filter(s => s.all).length;
    return `<details class="panel thd"><summary><b>${esc(t.n)}</b> <span class="sub">후보 ${ok}개 / 구성 ${S.length}개</span></summary>
    <div class="ftbl"><table class="tbl stbl scr thx"><thead><tr><th>종목</th><th>시총(억)</th><th>5일</th><th>20일</th><th>20일선 대비</th><th>RSI</th><th>기관+외국인<br>20일(거래량 대비)</th><th>S1</th><th>S2</th><th>S3</th><th>S4</th></tr></thead><tbody>
    ${S.map(s => `<tr${s.all ? ' class="thok"' : ''}><td data-l="종목"><button type="button" class="lnk" data-thopen="${esc(s.c)}" data-thn="${esc(s.n)}">${esc(s.n)}</button> <span class="sub">${esc(s.c)}${s.m === 'KQ' ? ' 코스닥' : ''}</span></td>
      <td data-l="시총(억)">${fin(s.cap) ? num(s.cap) : '–'}</td><td data-l="5일">${pctS(s.r5)}</td><td data-l="20일">${pctS(s.r20)}</td><td data-l="20일선 대비">${pctS(s.g20)}</td>
      <td data-l="RSI">${fin(s.rsi) ? Math.round(s.rsi) : '–'}</td><td data-l="기관+외국인">${pctS(s.inst)}</td>
      ${s.ck.map((v, i) => `<td data-l="S${i + 1}">${ckS(v)}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div></details>`;
  };
  box.innerHTML = `${modeSeg()}
  <div class="fbar2"><span class="sub">${esc(TH.asof || '')} 종가${TH.after_close ? '' : '(장중)'} 기준 · 네이버 테마 ${TH.n_themes || 0}개 계산 · ${esc(made)} 갱신</span></div>
  <details class="panel fpanel" open><summary>판정 기준 (고정값)</summary>
    <div class="fhelp"><p><b>테마</b> 아래 3개를 모두 만족하면 ‘흐름 있음’</p><ul>${C.theme.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    <p><b>종목</b> 흐름 있는 테마 안에서 4개를 모두 만족하면 ‘후보’ (✓ 만족, ✗ 불만족, ? 데이터 없음)</p><ul>${C.stock.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
  </details>
  <div class="fres"><b>흐름 있음 ${P.length}개</b></div>
  ${P.length ? `<div class="ftbl"><table class="tbl stbl scr thx"><thead><tr><th>테마</th><th>종목수</th><th>5일 상승 비율</th><th>5일 중앙</th><th>20일 중앙</th><th>거래량 배율</th><th>단계</th></tr></thead><tbody>
  ${P.map(t => `<tr><td data-l="테마"><b>${esc(t.n)}</b></td><td data-l="종목수">${t.cnt}</td><td data-l="5일 상승 비율">${Math.round(t.b5)}%</td><td data-l="5일 중앙">${pctS(t.m5)}</td><td data-l="20일 중앙">${pctS(t.m20)}</td><td data-l="거래량 배율">${t.vr.toFixed(2)}배</td><td data-l="단계">${t.stage === '과열' ? '<span class="no">과열</span>' : '초기'}</td></tr>`).join('')}
  </tbody></table></div>
  <p class="sub">테마를 펼치면 구성 종목과 S1~S4 판정이 나옵니다. 후보(4개 모두 ✓)가 위에 옵니다.</p>
  ${P.map(stTbl).join('')}` : '<p class="sub">지금 세 기준을 모두 넘는 테마가 없습니다.</p>'}
  <details class="panel"><summary>기준 근처 테마 ${W.length}개 (5일 중앙 상위, 하나 이상 미달)</summary>
    <div class="ftbl"><table class="tbl stbl scr thx"><thead><tr><th>테마</th><th>종목수</th><th>5일 상승 비율</th><th>5일 중앙</th><th>20일 중앙</th><th>거래량 배율</th><th>미달</th></tr></thead><tbody>
    ${W.map(t => `<tr><td data-l="테마">${esc(t.n)}</td><td data-l="종목수">${t.cnt}</td><td data-l="5일 상승 비율">${Math.round(t.b5)}%</td><td data-l="5일 중앙">${pctS(t.m5)}</td><td data-l="20일 중앙">${pctS(t.m20)}</td><td data-l="거래량 배율">${t.vr.toFixed(2)}배</td><td data-l="미달">${t.ok.map((v, i) => v ? '' : tk[i]).filter(Boolean).join(' ')}</td></tr>`).join('')}
    </tbody></table></div>
  </details>
  <div class="fhelp"><p><b>한계</b> 테마 분류와 구성 종목은 네이버 증권 기준이라, 그 사업 비중이 작은 회사도 들어 있습니다. 후보의 실제 사업 비중은 사업보고서로 직접 확인하세요. 이 화면은 돈이 몰리는 곳을 찾는 용도이고 매수 신호가 아닙니다. 매수 판단은 종목 화면의 차트·수급으로 따로 합니다.</p></div>
  <p class="sub">출처: ${esc(TH.src || '')}. 하루 2번(07:10·16:10) 갱신, 영업이익은 7일마다 새로 받습니다.</p>`;
}
function renderFind() {
  const box = $('#findBody'); if (!box) return;
  if (fst.mode === 'theme') { renderThemeView(box); renderAuto(); renderPaper(); return; }
  if (!SC) { box.innerHTML = '<p class="sub">종목 데이터를 불러오는 중…</p>'; loadScreen(); return; }
  const mkt = fst.mkt, all = scRows(mkt);
  if (!all.length) { box.innerHTML = '<p class="sub">발굴 데이터가 아직 없습니다. 다음 시세 갱신(07:10·16:10) 뒤에 채워집니다.</p>'; renderAuto(); renderPaper(); return; }
  const inds = [...new Set(all.map(r => r.s).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  const rows = all.filter(r => (!fst.ind || r.s === fst.ind) && pass(r, fst.f));
  const sk = SORTF[fst.sort] ? fst.sort : 'cap';
  rows.sort((a, b) => SORTF[sk](a) - SORTF[sk](b));
  const pre = SP.presets.find(p => p.id === fst.preset);
  const made = SC.made ? new Date(SC.made).toLocaleString('ko-KR', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '';
  const held = new Set(paper().filter(p => !p.xd).map(p => p.mkt + ':' + p.c));
  const cur = mkt === 'US' ? 'USD' : 'KRW';
  const nOn = SP.fields.filter(d => fin(fst.f[d.id])).length, isCS = fst.preset === 'canslim', isNH = fst.preset === 'nh';
  const nhRows = isNH ? (mkt === 'KR' ? nhPick(all) : []) : null;
  box.innerHTML = `${modeSeg()}
  <div class="fbar2">
    <div class="seg" role="tablist">${['US', 'KR'].map(m => `<button type="button" role="tab" data-mkt="${m}" aria-selected="${m === mkt}">${m === 'US' ? '미국' : '한국'}</button>`).join('')}</div>
    <span class="sub">${mkt === 'US' ? '시총 100억달러 이상' : '코스피 시총 상위 200 · 코스닥 100 (우선주 제외)'} ${all.length}종목 · ${esc(made)} 기준</span>
  </div>
  <div class="pchips">${SP.presets.map(p => `<button type="button" data-pre="${p.id}" aria-pressed="${p.id === fst.preset}">${esc(p.n)}</button>`).join('')}<button type="button" data-pre="" aria-pressed="${!fst.preset}">직접 설정</button></div>
  ${pre ? `<p class="pdesc">${esc(pre.d)}</p><p class="psrc">근거: ${esc(pre.src)}</p>` : '<p class="pdesc">아래 칸을 직접 바꿔 보세요. 비운 칸은 조건에서 빠집니다.</p>'}
  ${isNH ? '' : `<details class="panel fpanel"${fst.open ? ' open' : ''}><summary>조건 ${nOn}개${fst.ind ? ' · ' + esc(fst.ind) : ''} · 펼쳐서 바꾸기</summary>
    <div class="fgrid">${SP.fields.filter(d => d.op !== 'flag').map(d => `<label>${esc(d.lab)}<span><input type="number" inputmode="decimal" step="any" data-ff="${d.id}" value="${fin(fst.f[d.id]) ? fst.f[d.id] : ''}" placeholder="제한 없음">${d.u ? `<i>${d.u}</i>` : ''}</span></label>`).join('')}
      <label>산업<span><select data-ind><option value="">전체</option>${inds.map(s => `<option${s === fst.ind ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></span></label>
      ${SP.fields.filter(d => d.op === 'flag').map(d => `<label class="fchk"><input type="checkbox" data-fflag="${d.id}"${fst.f[d.id] === 1 ? ' checked' : ''}> ${esc(d.lab)}</label>`).join('')}
    </div>
    <div class="fhelp">
      <p><b>기간</b> 성장률은 ${mkt === 'US' ? '4개 결산연도 중 가장 오래된 해부터 최근 12개월까지(약 3~4년)' : '3개 결산연도 중 가장 오래된 해부터 최근 4개 분기 합계까지(약 2.8년)'} 연평균입니다. 최근 실적까지 반영하려고 결산 대신 최근 12개월을 끝점으로 씁니다.</p>
      <p><b>적자·급증 처리</b> 시작이 적자면 ‘흑자 전환’, 최근이 적자면 ‘최근 적자’, 10배 넘게 늘었으면 ‘급증(기저)’으로 표시합니다. 이런 종목의 성장률 숫자는 의미가 없어서 성장률 조건에는 걸리지 않습니다. 단 ‘급증’은 이익이 줄지 않은 건 확실하므로 ‘순이익 증가 0% 이상’ 조건은 통과합니다.</p>
      <p><b>금융업</b> 은행·보험·증권은 예금·보험금이 부채로 잡혀 부채비율이 원래 수백~수천%이고 영업이익 개념도 다릅니다. 그래서 두 조건은 금융업에 적용하지 않고, PBR·ROE로 봅니다.</p>
      <p><b>해외 기업</b> 미국 목록에서 ‘해외’ 표시는 미국에 상장된 외국 회사(ADR 등)입니다. 비율 지표는 통화와 무관해 그대로 비교할 수 있습니다.</p>
    </div>
  </details>`}
  <div class="fres"><b>${isNH ? nhRows.length : rows.length}개</b> <span class="sub">/ ${all.length}</span>
    ${isNH ? '<span class="sub">돌파 확인 → 대기 순</span>' : `<select data-sort aria-label="정렬">${Object.entries(SP.sorts).map(([k, n]) => `<option value="${k}"${k === sk ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`}</div>
  ${isNH ? nhTable(nhRows, mkt, held) : isCS ? csTable(rows, mkt, cur, held, all) : fst.preset === 'bear' ? bearTable(rows, mkt, cur, held) : stdTable(rows, mkt, cur, held)}
  ${!isNH && rows.length > 150 ? '<p class="sub">상위 150개만 표시. 조건을 좁혀 보세요.</p>' : ''}
  <p class="sub">출처: ${esc((SC.src || {})[mkt === 'US' ? 'us' : 'kr'] || '')}. 하루 2번(07:10·16:10) 갱신, 재무는 7일마다 새로 받습니다.</p>`;
  renderAuto(); renderPaper();
}

// ---------- 자동 검증: 프리셋별 매달 상위 10종목 (수집 스크립트가 기록) ----------
function basketRet(b, now) {
  const end = b.x ? b.x : {bm: now.bm[b.mkt], px: Object.fromEntries(b.picks.map(p => [p.c, now.px[b.mkt + ':' + p.c]]))};
  const rs = b.picks.map(p => fin(end.px[p.c]) && p.p ? end.px[p.c] / p.p - 1 : null).filter(fin);
  if (!rs.length || !fin(end.bm) || !b.bm) return null;
  return {r: rs.reduce((a, c) => a + c, 0) / rs.length, b: end.bm / b.bm - 1, n: rs.length, of: b.picks.length};
}
function renderAuto() {
  const box = $('#autoBody'); if (!box) return;
  if (!PA || !PA.baskets || !PA.baskets.length) { box.innerHTML = '<p class="sub">아직 기록이 없습니다. 다음 수집부터 쌓입니다.</p>'; return; }
  const one = mkt => { const ids = [...new Set(PA.baskets.filter(b => b.mkt === mkt).map(b => b.pre))];
  const rowsH = ids.map(id => {
    const bs = PA.baskets.filter(b => b.mkt === mkt && b.pre === id).sort((a, b) => a.d.localeCompare(b.d));
    let R = 1, B = 1, months = 0;
    for (const b of bs) { const x = basketRet(b, PA.now); if (x) { R *= 1 + x.r; B *= 1 + x.b; months++; } }
    const open = bs[bs.length - 1], r = (R - 1) * 100, bm = (B - 1) * 100, ex = r - bm;
    return `<tr><td><b>${esc(preName(id))}</b><small>${esc(bs[0].d)} 시작 · ${bs.length}개월째</small></td>
      <td class="n" data-l="수익률"><span class="pl ${r > 0 ? 'up' : r < 0 ? 'dn' : ''}">${months ? pct(r) : '—'}</span></td>
      <td class="n" data-l="지수">${months ? pct(bm) : '—'}</td>
      <td class="n" data-l="지수 대비"><span class="pl ${ex > 0 ? 'up' : ex < 0 ? 'dn' : ''}">${months ? pct(ex) : '—'}</span></td>
      <td class="apicks"><small>${open.picks.length ? esc(open.picks.map(p => p.n).join(', ')) : '이번 달 조건에 맞는 종목 없음'}</small></td></tr>`;
  }).join('');
  return `<h3 class="bth">${mkt === 'US' ? '미국 · 지수 S&amp;P 500' : '한국 · 지수 코스피'}</h3><div class="ftbl"><table class="tbl stbl scr auto"><thead><tr><th>프리셋</th><th>수익률</th><th>지수</th><th>지수 대비</th><th>이번 달 담은 종목</th></tr></thead><tbody>${rowsH}</tbody></table></div>`; };
  box.innerHTML = one('US') + one('KR') + `<p class="sub">발굴 탭의 프리셋마다 매달 첫 수집 때 정렬 상위 10종목을 같은 금액으로 담고, 다음 달 첫 수집 때 그 가격으로 정리해 새로 담습니다(월별 수익률을 이어 붙임). 배당·세금·수수료는 빠져 있습니다. 최근 갱신 ${esc(PA.now ? PA.now.d : '')}.</p>`;
}

// ---------- 내가 고른 모의투자 (동기화를 켜면 다른 기기에도) ----------
const paper = () => store.get('sd.paper', []);
const bmKey = mkt => mkt === 'US' ? '^GSPC' : '^KS11';
const bmLast = mkt => { const a = M && M.symbols && M.symbols[bmKey(mkt)]; return a ? a.last : null; };
const scFind = (mkt, c) => scRows(mkt).find(r => r.c === c);
const today10 = () => ((SC && SC.made) || new Date().toISOString()).slice(0, 10);
// ---------- 모의 포트폴리오 묶음: {id, n, b(예산·원, 없으면 null)} ----------
const PF0 = {id: 'base', n: '기본', b: null};
function pfList() {
  const L = (store.get('sd.pfs', null) || []).filter(x => x && x.id);
  // 기록은 있는데 목록에 없는 묶음(예전 기록 등)은 '기본'으로 살린다
  const need = new Set(paper().map(p => p.pf || 'base'));
  if (!L.length || (need.has('base') && !L.some(x => x.id === 'base'))) L.unshift({...PF0});
  return L;
}
const pfSave = L => store.set('sd.pfs', L);
const pfOf = p => p.pf || 'base';
const pfName = id => (pfList().find(x => x.id === id) || PF0).n;
// 지금 보고 있는 묶음: 'cmp'(비교) 또는 묶음 id. 이 기기에서만 기억
function pfCur() { const L = pfList(), c = store.get('sd.pfcur', ''); return c === 'cmp' && L.length > 1 ? 'cmp' : L.some(x => x.id === c) ? c : L[0].id; }
const pfTarget = () => { const c = pfCur(); return c === 'cmp' ? pfList()[0].id : c; };
const heldIn = (pf, mkt, c) => paper().findIndex(p => pfOf(p) === pf && p.mkt === mkt && p.c === c && !p.xd);
function paperBuy(c) {
  const mkt = fst.mkt, r = scFind(mkt, c); if (!r || !fin(r.p)) { toast('가격이 없어 기록할 수 없습니다.'); return; }
  openQty({mkt, c, n: r.n, p: r.p, pre: fst.preset || ''});
}
// ---------- 수량 입력 창 (새 매수 · 추가 매수 공용. 같은 묶음에 이미 있으면 추가 매수로 합친다) ----------
let qtyCtx = null;
function openQty(ctx) {
  qtyCtx = ctx; const L = pfList();
  if (!ctx.pf) ctx.pf = pfTarget();
  const sel = $('#pbPf');
  sel.innerHTML = L.map(x => `<option value="${esc(x.id)}">${esc(x.n)}${fin(x.b) ? ` · 예산 ${manwon(x.b)}` : ''}</option>`).join('');
  sel.value = ctx.pf; sel.disabled = !!ctx.lock; $('#pbPfRow').hidden = L.length < 2 && !ctx.lock;
  $('#pbQty').value = ''; $('#pbQty').step = ctx.mkt === 'US' ? 'any' : '1';
  pbHead(); $('#pbDlg').showModal(); setTimeout(() => $('#pbQty').focus(), 50);
}
function pbHead() {
  const c = qtyCtx, cur = c.mkt === 'US' ? 'USD' : 'KRW', hi = heldIn(c.pf, c.mkt, c.c), h = hi >= 0 ? paper()[hi] : null;
  c.hold = h && !h.pend ? h : null;
  $('#pbTitle').textContent = `${c.n} ${c.hold ? '추가 매수' : '모의 매수'}`;
  $('#pbOk').textContent = c.hold ? '추가 매수' : '모의 매수';
  const hL = c.hold ? lotsOf(c.hold) : [], hq = hL.reduce((s, l) => s + l.q, 0), hp = hq ? hL.reduce((s, l) => s + l.q * l.p, 0) / hq : null;
  Object.assign(c, {hq, hp});
  $('#pbInfo').innerHTML = `${c.mkt === 'US' ? '미국' : '한국'} · ${fin(c.p) ? `현재가 <b>${px(c.p, cur)}</b>` : '가격은 다음 수집(보통 몇 분 뒤) 값으로 기록됩니다'}`
    + (c.hold ? `<br>이 묶음에 ${num(hq, 4)}주 보유 · 평단 ${px(hp, cur)}` : h && h.pend ? '<br>첫 매수 가격 수집 대기 중' : '');
  pbSum();
}
function pbSum() {
  const q = +$('#pbQty').value, c = qtyCtx; if (!c) return;
  const cur = c.mkt === 'US' ? 'USD' : 'KRW', S = pfStats(c.pf), fx = fxNow();
  const won0 = fin(c.p) ? q * c.p * (c.mkt === 'US' ? fx : 1) : null;
  const parts = [];
  if (q > 0 && fin(c.p)) parts.push(`금액 약 ${px(q * c.p, cur)}${c.mkt === 'US' && fin(fx) ? ` (${won(won0)})` : ''}`);
  if (q > 0 && fin(c.p) && c.hold) parts.push(`사고 나면 ${num(c.hq + q, 4)}주, 평단 ${px((c.hq * c.hp + q * c.p) / (c.hq + q), cur)}`);
  if (fin(S.cash)) parts.push(q > 0 && fin(won0) ? `남는 현금 ${won(S.cash - won0)}` : `현금 ${won(S.cash)}`);
  if (q > 0 && !fin(c.p)) parts.push('금액은 가격이 정해지면 계산됩니다');
  $('#pbSum').textContent = parts.join(' · ');
  $('#pbSum').classList.toggle('bad', fin(S.cash) && fin(won0) && won0 > S.cash + 0.5);
}
$('#pbQty').addEventListener('input', pbSum);
$('#pbPf').addEventListener('change', e => { qtyCtx.pf = e.target.value; pbHead(); });
$('#pbQty').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#pbOk').click(); } });
$('#pbCancel').addEventListener('click', () => $('#pbDlg').close());
$('#pbOk').addEventListener('click', async () => {
  const c = qtyCtx, q = +$('#pbQty').value;
  if (!(q > 0)) { $('#pbSum').textContent = '수량을 0보다 크게 넣으세요.'; return; }
  if (c.mkt === 'KR' && !Number.isInteger(q)) { $('#pbSum').textContent = '한국 종목은 1주 단위입니다.'; return; }
  const S = pfStats(c.pf), fx = fxNow();
  if (c.mkt === 'US' && fin(c.p) && !fin(fx)) { $('#pbSum').textContent = '원/달러 환율을 아직 못 받아 기록할 수 없습니다.'; return; }
  const need = fin(c.p) ? q * c.p * (c.mkt === 'US' ? fx : 1) : null;
  if (fin(S.cash) && fin(need) && need > S.cash + 0.5) { $('#pbSum').textContent = `예산을 넘습니다 · 남은 현금 ${won(S.cash)}, 필요 ${won(need)}. 수량을 줄이거나 묶음 예산을 늘리세요.`; $('#pbSum').classList.add('bad'); return; }
  const a = paper(), hi = heldIn(c.pf, c.mkt, c.c), h = hi >= 0 ? a[hi] : null;
  if (h && h.pend) { $('#pbSum').textContent = '첫 매수 가격이 아직 수집되지 않았습니다. 기록된 뒤에 추가 매수하세요.'; return; }
  if (h && !fin(c.p)) { $('#pbSum').textContent = '현재가가 없어 추가 매수할 수 없습니다.'; return; }
  $('#pbDlg').close();
  const lot = () => { const l = {d: today10(), q, p: c.p, bm: bmLast(c.mkt)}; if (c.mkt === 'US') l.fx = fx; return l; };
  const after = () => { store.set('sd.paper', a); renderPaper(); if (curView() === 'find') renderFind(); };
  if (h) {
    const L = lotsOf(h); L.push(lot()); h.lots = L; syncLots(h); after();
    toast(`${pfName(c.pf)} · ${c.n} ${num(q, 4)}주 추가 · 이제 ${num(h.q, 4)}주, 평단 ${px(h.p, c.mkt === 'US' ? 'USD' : 'KRW')}`); return;
  }
  if (fin(c.p)) {
    const l = lot();
    a.unshift({pf: c.pf, mkt: c.mkt, c: c.c, n: c.n, q, d: l.d, p: c.p, bm: l.bm, pre: c.pre, lots: [l]}); after();
    toast(`${pfName(c.pf)} · ${c.n} ${num(q, 4)}주 모의 매수 · ${px(q * c.p, c.mkt === 'US' ? 'USD' : 'KRW')}`, curView() === 'paper' ? undefined : {label: '모의투자 보기', fn: () => { location.hash = '#paper'; }});
  } else await paperQueue(c, q);
});
// 현재가: 발굴 목록 → 추적 중인 종목 시세 → 모의투자용 수집값 순서로 찾는다
// 모의투자 종목 오늘 시세: 장중 수집(pq) → 추적 종목 시세(qt) 순
function paperQ(mkt, c) {
  const l = LVP[(mkt === 'US' ? 'US:' : 'KR:') + String(c).toUpperCase()];
  const k = keyOf({mkt, code: c}), q = k ? qt(k) : null;
  if (l && fin(l.p) && (!q || (l.t || '') >= (q.t || ''))) return {p: l.p, chg: l.chg, t: l.t};
  return q && fin(q.last) ? {p: q.last, chg: q.chg, t: q.t} : null;
}
function anyPrice(mkt, c) {
  const lq = paperQ(mkt, c); if (lq) return lq.p;
  const r = scFind(mkt, c); if (r && fin(r.p)) return r.p;
  const k = keyOf({mkt, code: c}), a = k && mk(k); if (a && fin(a.last)) return a.last;
  const v = PA && PA.now && PA.now.px && PA.now.px[mkt + ':' + c]; return fin(v) ? v : null;
}
function paperNow(p) {
  if (p.xd) return {p: p.xp, bm: p.xbm};
  return {p: p.pend ? null : anyPrice(p.mkt, p.c), bm: bmLast(p.mkt)};
}
// 나눠 산 기록(lots). 예전 기록은 한 번에 산 것으로 본다. 평단 = 총 매입금 ÷ 총 수량
const lotsOf = p => p.lots && p.lots.length ? p.lots : fin(p.p) ? [{d: p.d, q: fin(p.q) ? p.q : 1, p: p.p, bm: p.bm}] : [];
function syncLots(p) { const L = lotsOf(p); p.lots = L; const q = L.reduce((s, l) => s + l.q, 0), c = L.reduce((s, l) => s + l.q * l.p, 0); if (q) { p.q = q; p.p = c / q; } }
// 대기 주문 채우기: 요청일 이후 첫 수집 가격(수집 스크립트가 기록한 값)으로
function fillPending() {
  const a = paper(); let ch = false;
  for (const p of a) {
    if (!p.pend) continue;
    const f = PA && PA.watch && PA.watch[p.mkt + ':' + p.c];
    if (f && f.d >= p.d && fin(f.p)) {
      Object.assign(p, {p: f.p, bm: f.bm[p.mkt] || bmLast(p.mkt), d: f.d}); delete p.pend;
      const l = {d: p.d, q: fin(p.q) ? p.q : 1, p: p.p, bm: p.bm}; if (p.mkt === 'US' && fin(fxNow())) l.fx = fxNow();
      p.lots = [l]; ch = true;
    }
  }
  if (ch) store.set('sd.paper', a);
}
function paperBuyAny(r) {
  const mkt = r.mkt, c = r.code, px0 = anyPrice(mkt, c);
  if (!fin(px0) && heldIn(pfTarget(), mkt, c) < 0 && !GH.ok()) { toast('이 종목은 가격을 새로 받아야 해서 GitHub 연결이 필요합니다(⚙ 설정).'); return; }
  openQty({mkt, c, n: r.name, p: fin(px0) ? px0 : null, pre: 'search'});
}
// 가격이 없는 종목: 수집 목록(paper_watch.json)에 넣고, 다음 수집 가격으로 채운다
async function paperQueue(c0, q) {
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  try {
    let cur0 = {items: []};
    try { const f = await GH.api(`repos/${REPO}/contents/paper_watch.json?t=${Date.now()}`); cur0 = JSON.parse(new TextDecoder().decode(unb64(f.content.replace(/\s/g, '')))); } catch (e) { if (e.status !== 404) throw e; }
    cur0.items = (cur0.items || []).filter(x => !(x.mkt === c0.mkt && x.c === c0.c));
    cur0.items.push({mkt: c0.mkt, c: c0.c, n: c0.n, since: today});
    await GH.put('paper_watch.json', cur0, `모의투자 가격 수집 추가: ${c0.n}`);
    const a = paper();
    a.unshift({pf: c0.pf, mkt: c0.mkt, c: c0.c, n: c0.n, q, d: today, p: null, bm: null, pend: 1, pre: c0.pre});
    store.set('sd.paper', a); renderPaper();
    toast(`${c0.n} 모의 매수 대기 · 몇 분 뒤 수집이 끝나면 그 가격으로 기록됩니다`);
  } catch (e) { toast(ghErr(e)); }
}
// 모의 포트폴리오 색: 같은 종목은 늘 같은 색(산 순서로 고정), 8개를 넘으면 회색 '기타'. 현금은 옅은 회색
const PCOL = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const CASH_COL = '#d5d9df', OTH_COL = '#9aa1ab';
const manwon = v => v >= 1e8 ? num(v / 1e8, 2) + '억원' : num(v / 1e4, 0) + '만원';
function paperRow(p) {
  const now = paperNow(p), cur = p.mkt === 'US' ? 'USD' : 'KRW', L = lotsOf(p), us = p.mkt === 'US', fxN = fxNow();
  const q = L.length ? L.reduce((s, l) => s + l.q, 0) : (fin(p.q) ? p.q : 1);
  const cost = L.length ? L.reduce((s, l) => s + l.q * l.p, 0) : null, avg = cost != null ? cost / q : null;
  const val = fin(now.p) ? q * now.p : null, pl = fin(cost) && fin(val) ? val - cost : null, r = fin(pl) ? pl / cost * 100 : null;
  // 같은 날 같은 금액을 지수에 넣었다면: 매수 건마다 금액 × 지수 수익률 (통화 그대로)
  const bgain = fin(now.bm) && L.length && L.every(l => fin(l.bm)) ? L.reduce((s, l) => s + l.q * l.p * (now.bm / l.bm - 1), 0) : null;
  const b = fin(bgain) ? bgain / cost * 100 : null;
  // 원화 환산(묶음 계산용): 산 돈은 산 날 환율, 지금 가치는 지금(청산은 청산 날) 환율 → 환율 변화도 손익에 들어감
  const fxL = l => us ? (fin(l.fx) ? l.fx : fxN) : 1, fxE = us ? (p.xd ? (fin(p.xfx) ? p.xfx : fxN) : fxN) : 1;
  const costK = L.length ? L.reduce((s, l) => s + l.q * l.p * fxL(l), 0) : null;
  const valK = fin(val) && fin(fxE) ? val * fxE : null;
  const idxK = fin(now.bm) && fin(fxE) && L.length && L.every(l => fin(l.bm)) ? L.reduce((s, l) => s + l.q * l.p * fxL(l) * (now.bm / l.bm) * (fxE / fxL(l)), 0) : null;
  return {p, now, cur, L, q, cost, avg, val, pl, r, bgain, b, ex: fin(r) && fin(b) ? r - b : null, costK, valK, idxK};
}
// 묶음 성적. 예산이 있으면: 현금 = 예산 − 산 돈 + 판 돈, 가치 = 현금 + 보유 평가액, 수익률 = 가치 ÷ 예산 − 1
// 지수였다면 = 안 쓴 현금 + 매수 건마다 같은 원화를 그날 지수(한국 코스피·미국 S&P 500)에 넣은 가치
function pfStats(id, R) {
  const pf = pfList().find(x => x.id === id) || PF0;
  R = (R || paper().map(paperRow)).filter(x => pfOf(x.p) === id && !x.p.pend);
  const open = R.filter(x => !x.p.xd), shut = R.filter(x => x.p.xd);
  const spent = R.reduce((s, x) => s + (x.costK || 0), 0), got = shut.reduce((s, x) => s + (x.valK || 0), 0);
  const miss = R.filter(x => !fin(x.valK) || !fin(x.idxK)).length;
  const openV = open.reduce((s, x) => s + (fin(x.valK) ? x.valK : x.costK || 0), 0);
  const idxV = R.reduce((s, x) => s + (fin(x.idxK) ? x.idxK : x.costK || 0), 0);
  const B = fin(pf.b) && pf.b > 0 ? pf.b : null;
  const cash = B ? B - spent + got : null, base = B || spent;
  const V = B ? cash + openV : openV + got, IV = B ? B - spent + idxV : idxV;
  return {pf, R, open, spent, cash, V, IV, base, n: open.length, miss,
    ret: base ? (V / base - 1) * 100 : null, iret: base ? (IV / base - 1) * 100 : null, cashW: B && V ? cash / V * 100 : null};
}
function pfColors(open) {
  // 색 고정: 먼저 산 종목부터 1번 색
  const ord = open.slice().sort((a, b) => ((a.L[0] || a.p).d < (b.L[0] || b.p).d ? -1 : (a.L[0] || a.p).d > (b.L[0] || b.p).d ? 1 : 0));
  const many = ord.length > PCOL.length;
  ord.forEach((x, i) => { x.oth = many && i >= PCOL.length - 1; x.col = x.oth ? OTH_COL : PCOL[i]; x.w = fin(x.valK) ? x.valK : x.costK || 0; });
  return ord;
}
function pfBar(S, cls0 = 'pbar') {
  const ord = pfColors(S.open), tot = S.V || 1;
  const segs = ord.filter(x => !x.oth).map(x => ({n: x.p.n, w: x.w, col: x.col}));
  const oth = ord.filter(x => x.oth); if (oth.length) segs.push({oth: 1, n: `기타 ${oth.length}종목`, w: oth.reduce((s, x) => s + x.w, 0), col: OTH_COL});
  segs.sort((a, b) => (a.oth ? 1 : 0) - (b.oth ? 1 : 0) || b.w - a.w);
  if (fin(S.cash) && S.cash > 0) segs.push({n: '현금', w: S.cash, col: CASH_COL});
  return `<div class="${cls0}" role="img" aria-label="구성 비중">${segs.map(g => `<i style="flex-grow:${g.w};background:${g.col}" title="${esc(g.n)} ${(g.w / tot * 100).toFixed(1)}%"></i>`).join('')}</div>`;
}
const clsS = v => v > 0 ? 'up' : v < 0 ? 'dn' : '';
// 오늘 등락: 장중 수집값이 있을 때만 (없으면 '오늘 등락 수집 전')
function dayChg(p) {
  const q = paperQ(p.mkt, p.c);
  if (!q || !fin(q.chg)) return '<br><span class="sub">오늘 등락 수집 전</span>';
  return `<br><span class="pl ${clsS(q.chg)}">오늘 ${q.chg > 0 ? '+' : ''}${q.chg.toFixed(2)}%</span> <span class="sub">${esc((q.t || '').slice(5, 16))}</span>`;
}
const sgnW = v => (v > 0 ? '+' : v < 0 ? '−' : '') + won(Math.abs(v));
function paperComp(S) {
  const fx = fxNow();
  if (!S.R.length) return '';
  if (S.R.some(x => x.cur === 'USD') && !fin(fx)) return '<p class="sub">원/달러 환율을 아직 못 받아 구성 비율을 계산하지 못했습니다.</p>';
  const ord = pfColors(S.open), tot = S.V, pl = S.V - S.base;
  const pc = v => (tot ? v / tot * 100 : 0).toFixed(1) + '%';
  const byW = ord.slice().sort((a, b) => b.w - a.w), top3 = byW.slice(0, 3).reduce((s, x) => s + x.w, 0);
  // 나라·고른 방법은 주식에 들어간 돈끼리만 나눈다(현금 제외)
  const inv = ord.reduce((s, x) => s + x.w, 0);
  const grp = f => { const g = {}; ord.forEach(x => { const k = f(x); g[k] = (g[k] || 0) + x.w; }); return Object.entries(g).sort((a, b) => b[1] - a[1]).map(([n, v]) => `<span><b>${esc(n)}</b> ${(inv ? v / inv * 100 : 0).toFixed(1)}%</span>`).join(''); };
  const B = fin(S.cash);
  return `<div class="pcomp">
    <div class="pch"><div><div class="kl">${B ? '지금 가치 (현금 포함)' : '평가액'}</div><div class="kv">${won(tot)}</div>${B ? `<div class="ks">예산 ${won(S.base)}</div>` : ''}</div>
      <div class="pcr"><div class="kl">손익</div><div class="kv pl ${clsS(pl)}">${sgnW(pl)}</div><div class="ks">${fin(S.ret) ? pct(S.ret) : ''}${B ? ' · 예산 대비' : ' · 투자금 ' + won(S.base)}</div></div></div>
    ${pfBar(S)}
    <ul class="pleg">${byW.map(x => `<li><i style="background:${x.col}"></i><span class="pn">${esc(x.p.n)}</span><b>${pc(x.w)}</b><span class="pv">${won(x.w)}</span><span class="pl ${clsS(x.pl)}">${fin(x.r) ? pct(x.r) : ''}</span></li>`).join('')}${B ? `<li><i style="background:${CASH_COL}"></i><span class="pn">현금</span><b>${pc(Math.max(S.cash, 0))}</b><span class="pv">${won(S.cash)}</span><span></span></li>` : ''}</ul>
    <div class="psplit">${ord.length ? `<div><span class="kl">나라</span>${grp(x => x.p.mkt === 'US' ? '미국' : '한국')}</div><div><span class="kl">고른 방법</span>${grp(x => x.p.pre === 'search' || !x.p.pre ? '직접 검색' : preName(x.p.pre))}</div>` : ''}
      ${ord.length ? `<div><span class="kl">쏠림</span><span>${ord.length}종목</span><span>최대 <b>${esc(byW[0].p.n)}</b> ${pc(byW[0].w)}</span>${ord.length > 3 ? `<span>상위 3개 ${pc(top3)}</span>` : ''}</div>` : ''}
      <div><span class="kl">지수였다면</span><span>${fin(S.iret) ? pct(S.iret) : '—'}</span><span>지수 대비 <b class="pl ${clsS(S.ret - S.iret)}">${fin(S.ret) && fin(S.iret) ? pct(S.ret - S.iret) : '—'}</b></span></div></div>
    <p class="sub">원화 환산: 산 돈은 산 날 환율, 지금 가치는 현재 원/달러${fin(fx) ? ` ${num(fx, 1)}원` : ''}${S.R.some(x => x.cur === 'USD') ? '(환율 변화도 손익에 포함)' : ''}. 청산한 종목은 판 돈이 현금으로 돌아옵니다.${S.miss ? ` 현재가·지수가 없는 ${S.miss}종목은 산 값으로 계산.` : ''}</p>
  </div>`;
}
function pfCompare(L, R) {
  const SS = L.map(x => pfStats(x.id, R));
  const rk = SS.filter(s => fin(s.ret) && fin(s.pf.b)), best = rk.length > 1 && (rk.sort((a, b) => b.ret - a.ret), rk[0].ret - rk[1].ret >= 0.05) ? rk[0] : null; // 예산 있는 묶음끼리만 순위
  return `<div class="pcmp">${SS.map(S => { const ex = fin(S.ret) && fin(S.iret) ? S.ret - S.iret : null;
    return `<button type="button" class="pcard" data-pfgo="${esc(S.pf.id)}">
      <div class="pct"><b>${esc(S.pf.n)}</b>${best && best === S && SS.length > 1 ? '<span class="tagb">수익률 1위</span>' : ''}<small>${fin(S.pf.b) ? '예산 ' + won(S.pf.b) : '예산 없음 · 투자금 기준'}</small></div>
      <div class="pcv"><span class="kv">${won(S.V)}</span><span class="pl ${clsS(S.ret)}">${fin(S.ret) ? pct(S.ret) : '—'}</span></div>
      ${pfBar(S, 'pbar sm')}
      <dl><div><dt>지수였다면</dt><dd>${fin(S.iret) ? pct(S.iret) : '—'}</dd></div><div><dt>지수 대비</dt><dd class="pl ${clsS(ex)}">${fin(ex) ? pct(ex) : '—'}</dd></div><div><dt>현금</dt><dd>${fin(S.cashW) ? S.cashW.toFixed(0) + '%' : '—'}</dd></div><div><dt>종목</dt><dd>${S.n}개</dd></div></dl>
    </button>`; }).join('')}</div>
    <p class="sub">수익률은 예산 대비(안 쓴 현금 포함)라 묶음끼리 바로 비교할 수 있습니다. 예산이 없는 묶음은 투자금 대비입니다. ‘지수였다면’은 같은 날 같은 원화를 지수(한국 코스피, 미국 S&amp;P 500)에 넣고 나머지는 현금으로 둔 경우입니다. 카드를 누르면 그 묶음으로 갑니다.</p>`;
}
function renderPaper() {
  const box = $('#paperBody'); if (!box) return;
  fillPending();
  const a = paper(), L = pfList(), cur0 = pfCur(), all = a.map(paperRow);
  const tabs = `<div class="pftabs" role="tablist">${L.length > 1 ? `<button type="button" role="tab" data-pftab="cmp" aria-selected="${cur0 === 'cmp'}">비교</button>` : ''}${L.map(x => `<button type="button" role="tab" data-pftab="${esc(x.id)}" aria-selected="${cur0 === x.id}">${esc(x.n)}</button>`).join('')}<button type="button" class="padd" data-pfnew>+ 새 묶음</button></div>`;
  if (cur0 === 'cmp') { box.innerHTML = tabs + pfCompare(L, all); return; }
  const S = pfStats(cur0, all), pf = S.pf;
  const head = `<div class="pfhead"><div class="pfh1"><b>${esc(pf.n)}</b><span class="pfact"><button type="button" class="mini" data-pfedit>이름·예산</button>${L.length > 1 || a.some(p => pfOf(p) === pf.id) ? '<button type="button" class="mini ghost" data-pfdel>삭제</button>' : ''}</span></div>
    ${fin(pf.b) ? `<div class="pfh2"><span>예산 <b>${won(pf.b)}</b></span><span>현금 <b>${won(S.cash)}</b>${fin(S.cashW) ? ` · ${S.cashW.toFixed(0)}%` : ''}</span></div>` : '<div class="pfh2"><span>예산 없음 · ‘이름·예산’에서 정하면 현금까지 넣어 계산합니다</span></div>'}</div>`;
  const idx = new Map(all.map((x, i) => [x, i]));
  const R = all.filter(x => pfOf(x.p) === cur0);
  if (!R.length) { box.innerHTML = tabs + head + '<div class="pempty"><b>아직 담은 종목이 없습니다</b><span>위 검색칸에서 종목을 찾거나, 발굴 탭에서 ‘모의 매수’를 누르세요. 산 날의 가격과 지수가 기록되고 이후 지수와 비교합니다.</span></div>'; return; }
  const T = {USD: {c: 0, v: 0, b: 0}, KRW: {c: 0, v: 0, b: 0}};
  const sgn = (v, cur) => (v > 0 ? '+' : v < 0 ? '−' : '') + px(Math.abs(v), cur);
  const tr = R.map(x => {
    const i = idx.get(x), {p, now, cur, L: lots, q, cost, avg, pl, r, b, ex} = x;
    if (fin(cost) && fin(x.val) && fin(x.bgain)) { T[cur].c += cost; T[cur].v += x.val; T[cur].b += x.bgain; }
    const multi = lots.length > 1;
    const lotRows = multi ? `<tr class="plot"><td colspan="6"><ol>${lots.map((l, j) => { const lr = fin(now.p) ? (now.p / l.p - 1) * 100 : null, lb = fin(now.bm) && fin(l.bm) ? (now.bm / l.bm - 1) * 100 : null;
      return `<li><span class="lk">${j ? `추매 ${j}` : '첫 매수'}</span><span>${esc(l.d)}</span><span class="n">${num(l.q, 4)}주 × ${px(l.p, cur)}</span><span class="n">${px(l.q * l.p, cur)}</span><span class="n pl ${clsS(lr)}">${fin(lr) ? pct(lr) : '—'}</span><span class="n lb">지수 ${fin(lb) ? pct(lb) : '—'}</span></li>`; }).join('')}</ol></td></tr>` : '';
    return `<tr class="${multi ? 'hasl' : ''}${p.xd ? ' px' : ''}"><td><b>${esc(p.n)}</b><small>${p.mkt === 'US' ? '미국' : '한국'} · ${p.pre === 'search' ? '직접 검색' : esc(preName(p.pre))} · ${esc(p.d)}${multi ? ` 외 ${lots.length - 1}회 추매` : ''}${p.xd ? ' → ' + esc(p.xd) + ' 청산' : ''}</small></td>
      <td class="n" data-l="보유">${num(q, 4)}주${fin(p.q) || lots.length ? '' : '<small>미지정(1주로 계산)</small>'}<small>${fin(cost) ? '투자 ' + px(cost, cur) : ''}</small></td>
      <td class="n" data-l="평단 → 현재">${p.pend ? '<small class="ngn">가격 수집 대기</small>' : px(avg, cur)}<small>${p.pend ? '다음 수집 가격으로 기록' : fin(now.p) ? '→ ' + px(now.p, cur) : '현재가 없음'}${!p.xd && !p.pend ? dayChg(p) : ''}</small></td>
      <td class="n" data-l="손익"><span class="pl ${clsS(pl)}">${fin(pl) ? sgn(pl, cur) : '—'}</span><small>${fin(r) ? pct(r) : ''}</small></td>
      <td class="n" data-l="지수 대비"><span class="pl ${clsS(ex)}">${fin(ex) ? pct(ex) : '—'}</span><small>지수 ${fin(b) ? pct(b) : '—'}</small></td>
      <td>${p.xd ? '' : `<button type="button" class="mini" data-padd="${i}">추가 매수</button><button type="button" class="mini" data-psell="${i}">청산</button>`}<button type="button" class="mini ghost" data-pdel="${i}">삭제</button></td></tr>${lotRows}`;
  }).join('');
  // 통화별 성적(청산 포함, 환율 변화 제외)
  const cs = ['KRW', 'USD'].filter(c => T[c].c);
  const perf = cs.length ? `<div class="pperf"><div class="kl">통화별 성적 <small>청산 포함 · 환율 변화 제외</small></div><table><thead><tr><th></th><th>투자금</th><th>평가액</th><th>손익</th><th>지수였다면</th><th>지수 대비</th></tr></thead><tbody>${cs.map(c => { const t = T[c], pl = t.v - t.c, r = pl / t.c * 100, bm = t.b / t.c * 100;
    return `<tr><th>${c === 'USD' ? '미국' : '한국'}</th><td data-l="투자금">${px(t.c, c)}</td><td data-l="평가액">${px(t.v, c)}</td><td data-l="손익"><span class="pl ${clsS(pl)}">${sgn(pl, c)}</span> <small>${pct(r)}</small></td><td data-l="지수였다면">${pct(bm)}</td><td data-l="지수 대비"><b class="pl ${clsS(r - bm)}">${pct(r - bm)}</b></td></tr>`; }).join('')}</tbody></table></div>` : '';
  box.innerHTML = tabs + head + paperComp(S) + perf + `<div class="ftbl"><table class="tbl stbl scr ptbl"><thead><tr><th>종목</th><th>보유</th><th>평단 → 현재</th><th>손익</th><th>지수 대비</th><th></th></tr></thead><tbody>${tr}</tbody></table></div>
    <details class="pnote"><summary>계산 방법</summary><p class="sub">한 종목은 한 줄로 합쳐 보여주고(평단 = 총 투자금 ÷ 총 수량), 나눠 산 기록은 그 아래에 남습니다. 수량은 고칠 수 없고 추가 매수만 됩니다. 표의 손익은 각 종목 통화 기준(미국은 달러, 환율 변화 제외)입니다. ‘지수 대비’는 매수할 때마다 같은 금액을 지수(미국 S&amp;P 500, 한국 코스피)에 넣었을 때보다 얼마나 앞섰는지입니다. 청산한 종목은 청산 가격으로 계산합니다. ${fin(S.pf.b) ? '위 ‘나라·고른 방법’은 현금을 뺀 주식 금액 기준입니다.' : ''}</p></details>`;
}
// 묶음 만들기·고치기 창
let pfEditId = null;
function openPfDlg(id) {
  pfEditId = id; const pf = id ? pfList().find(x => x.id === id) : null;
  $('#pfTitle').textContent = pf ? '묶음 고치기' : '새 모의 포트폴리오';
  $('#pfName').value = pf ? pf.n : ''; $('#pfBudget').value = pf && fin(pf.b) ? pf.b / 1e4 : '';
  $('#pfMsg').textContent = pf ? '예산을 바꾸면 현금과 수익률(예산 대비)이 다시 계산됩니다.' : '예: 안정형 500 / 공격형 1000. 예산 안에서만 살 수 있고, 남은 돈은 현금으로 계산합니다.';
  $('#pfDlg').showModal(); setTimeout(() => $('#pfName').focus(), 50);
}
$('#pfCancel').addEventListener('click', () => $('#pfDlg').close());
$('#pfOk').addEventListener('click', () => {
  const n = $('#pfName').value.trim(), bv = $('#pfBudget').value.trim(), b = bv === '' ? null : +bv * 1e4;
  if (!n) { $('#pfMsg').textContent = '이름을 넣으세요.'; return; }
  if (n.length > 20) { $('#pfMsg').textContent = '이름은 20자까지입니다.'; return; }
  if (b != null && !(b > 0)) { $('#pfMsg').textContent = '예산은 0보다 크게(만원 단위) 넣으세요.'; return; }
  const L = pfList();
  if (L.some(x => x.n === n && x.id !== pfEditId)) { $('#pfMsg').textContent = '같은 이름의 묶음이 있습니다.'; return; }
  if (pfEditId) {
    const pf = L.find(x => x.id === pfEditId);
    if (b != null) { const S = pfStats(pfEditId), used = S.spent - S.R.filter(x => x.p.xd).reduce((s, x) => s + (x.valK || 0), 0); if (b < used - 0.5) { $('#pfMsg').textContent = `이미 쓴 돈(${won(used)})보다 작게 할 수 없습니다.`; return; } }
    Object.assign(pf, {n, b}); pfSave(L);
  } else {
    const id = 'p' + Date.now().toString(36); L.push({id, n, b}); pfSave(L); store.set('sd.pfcur', id);
  }
  $('#pfDlg').close(); renderPaper();
});
$('#pfName').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#pfBudget').focus(); } });
$('#pfBudget').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#pfOk').click(); } });
function bindFind() {
  const root = $('#find'); if (!root) return;
  const save = () => store.set('sd.find2', fst);
  const custom = () => { fst.preset = ''; fst.open = true; save(); renderFind(); };
  root.addEventListener('click', e => {
    const fm = e.target.closest('[data-fmode]'); if (fm) { fst.mode = fm.dataset.fmode; save(); renderFind(); return; }
    const th = e.target.closest('[data-thopen]'); if (th) { openStock({mkt: 'KR', code: th.dataset.thopen, name: th.dataset.thn}); return; }
    const m = e.target.closest('[data-mkt]'); if (m) { fst.mkt = m.dataset.mkt; fst.ind = ''; save(); renderFind(); return; }
    const pr = e.target.closest('[data-pre]');
    if (pr) { const p = SP.presets.find(x => x.id === pr.dataset.pre); fst.preset = pr.dataset.pre; if (p) { fst.f = {...p.f}; fst.sort = p.sort; } fst.open = !p; save(); renderFind(); return; }
    const o = e.target.closest('[data-fopen]'); if (o) { const r = scFind(fst.mkt, o.dataset.fopen); if (r) openStock({mkt: fst.mkt, code: r.c, name: r.n}); return; }
    const b = e.target.closest('[data-pbuy]'); if (b) { paperBuy(b.dataset.pbuy); return; }
  });
  root.addEventListener('change', e => {
    const i = e.target.closest('[data-ff]');
    if (i) { const v = i.value.trim(); if (v === '') delete fst.f[i.dataset.ff]; else fst.f[i.dataset.ff] = +v; custom(); return; }
    const c = e.target.closest('[data-fflag]');
    if (c) { if (c.checked) fst.f[c.dataset.fflag] = 1; else delete fst.f[c.dataset.fflag]; custom(); return; }
    if (e.target.matches('[data-ind]')) { fst.ind = e.target.value; fst.open = true; save(); renderFind(); return; }
    if (e.target.matches('[data-sort]')) { fst.sort = e.target.value; save(); renderFind(); }
  });
  root.addEventListener('toggle', e => { if (e.target.matches('details.fpanel')) { fst.open = e.target.open; save(); } }, true);
}
bindFind();
$('#paper').addEventListener('click', e => {
  const tb = e.target.closest('[data-pftab]'); if (tb) { store.set('sd.pfcur', tb.dataset.pftab); renderPaper(); return; }
  const gb = e.target.closest('[data-pfgo]'); if (gb) { store.set('sd.pfcur', gb.dataset.pfgo); renderPaper(); return; }
  if (e.target.closest('[data-pfnew]')) { openPfDlg(null); return; }
  if (e.target.closest('[data-pfedit]')) { openPfDlg(pfCur()); return; }
  if (e.target.closest('[data-pfdel]')) {
    const id = pfCur(), L = pfList(), n = paper().filter(p => pfOf(p) === id).length;
    if (!confirm(`‘${pfName(id)}’ 묶음${n ? `과 그 안의 기록 ${n}건` : ''}을 지울까요?`)) return;
    store.set('sd.paper', paper().filter(p => pfOf(p) !== id)); pfSave(L.filter(x => x.id !== id)); store.set('sd.pfcur', ''); renderPaper(); if (curView() === 'find') renderFind(); return;
  }
  const ab = e.target.closest('[data-padd]'); if (ab) { const p = paper()[+ab.dataset.padd]; if (!p) return; if (p.pend) { toast('첫 매수 가격이 아직 수집되지 않았습니다. 기록된 뒤에 추가 매수하세요.'); return; } const now = anyPrice(p.mkt, p.c); if (!fin(now)) { toast('현재가가 없어 추가 매수할 수 없습니다.'); return; } openQty({mkt: p.mkt, c: p.c, n: p.n, p: now, pf: pfOf(p), lock: 1, pre: p.pre}); return; }
  const s = e.target.closest('[data-psell]');
  if (s) { const a = paper(), p = a[+s.dataset.psell], now = paperNow(p); if (!fin(now.p)) { toast('현재가가 없어 청산할 수 없습니다.'); return; } if (!confirm(`${p.n} ${num(fin(p.q) ? p.q : 1, 4)}주를 ${px(now.p, p.mkt === 'US' ? 'USD' : 'KRW')}에 모의 청산할까요?`)) return; Object.assign(p, {xd: ((SC && SC.made) || new Date().toISOString()).slice(0, 10), xp: now.p, xbm: now.bm}); if (p.mkt === 'US' && fin(fxNow())) p.xfx = fxNow(); store.set('sd.paper', a); renderPaper(); return; }
  const d = e.target.closest('[data-pdel]');
  if (d) { const a = paper(); if (!confirm(`${a[+d.dataset.pdel].n} 기록을 지울까요?`)) return; a.splice(+d.dataset.pdel, 1); store.set('sd.paper', a); renderPaper(); if (curView() === 'find') renderFind(); }
});
bindSearch($('#pq'), $('#pqList'), false, paperBuyAny);

route();
renderAll();
renderGh();
renderFeed();
if (runJobs().length) jobTick();
if (PEND.length) pendTick.h = setTimeout(pendTick, 20000);
load();
Vault.sync();
}
