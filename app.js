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
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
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
const ghErr = e => e.status === 401 ? '토큰이 틀렸거나 만료됐습니다. 내 종목 탭에서 다시 넣으세요.' : e.status === 403 || e.status === 404 ? '토큰 권한이 부족합니다(Contents·Issues 쓰기 필요).' : e.status === 422 ? 'GitHub가 요청을 거부했습니다(이미 있는 파일 등).' : '연결 실패: ' + (e.message || e);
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
let M = null, F = null;
let holds = store.get('sd.holds', []);
let tr = store.get('sd.tr', {});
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
const VIEWS = ['home', 'market', 'mine', 'ours', 'buffett', 'judge', 'compare'];
const OLD = {signals: 'ours', portfolio: 'mine', check: 'ours', rules: 'compare', gpt: 'judge'};
function route() {
  let h = (location.hash || '#home').slice(1);
  h = OLD[h] || h;
  const v = VIEWS.includes(h) ? h : 'home';
  VIEWS.forEach(id => { document.getElementById(id).hidden = id !== v; });
  $$('#tabs a').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + v));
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
  renderAll();
}
function renderAll() {
  renderHome();
  renderMarket(); renderStocks(); renderHolds();
  renderOurs(); renderBuffett(); renderBuffettStock(); renderGpt(); renderCompare();
  renderBuyForms(); renderBuy();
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
  return `<div class="spark"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="최근 1년 종가">${ls}<path d="${d}" fill="none" stroke="var(--ink)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg></div>`;
}
function card(title, a, body, lines, cur) {
  if (!a) return `<article class="card"><h3>${esc(title)}</h3><p class="sub">시세 없음</p></article>`;
  const cls = a.chg_pct >= 0 ? 'up' : 'dn';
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
  $('#mkMeta').textContent = M ? `시세 기준 ${M.generated_at} 수집 · 출처 Yahoo Finance, Upbit` + (M.errors && M.errors.length ? ` · 수집 실패 ${M.errors.map(e => e.symbol).join(', ')}` : '') : '시세 파일을 불러오지 못했습니다.';
  if (!M) { $('#mkIdx').innerHTML = ''; $('#mkMine').innerHTML = ''; return; }
  const base = ['^GSPC', '^NDX', '^KS11', 'KRW-BTC', 'KRW=X'];
  $('#mkIdx').innerHTML = base.map(s => { const a = mk(s); return a ? card(a.label, a, mktBody(a), [], s === 'KRW-BTC' ? 'KRW' : null) : ''; }).join('');
  const ml = mineList();
  $('#mkMine').innerHTML = ml.length ? ml.map(m => { const a = mk(m.symbol); return card(m.label || m.symbol, a, a ? mktBody(a) : '', [], a && a.currency); }).join('') : '<p class="sub">내 종목 탭에서 종목을 추가하세요.</p>';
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
    $('#s_preview').textContent = `stocks/${go.dataset.file}를 추가했습니다. 3~5분 뒤 새로고침하면 시세와 재무가 붙습니다.`;
  } catch (err) { $('#s_preview').textContent = ghErr(err); go.removeAttribute('aria-disabled'); }
});
$('#stockTable').addEventListener('click', async e => {
  const b = e.target.closest('[data-delstock]'); if (!b) return;
  if (!confirm(`stocks/${b.dataset.delstock} 를 지울까요? 보유 내역(금액)은 그대로입니다.`)) return;
  b.disabled = true;
  try { await GH.del('stocks/' + b.dataset.delstock, `종목 삭제: ${b.dataset.delstock}`); b.textContent = '삭제됨'; }
  catch (err) { b.disabled = false; alert(ghErr(err)); }
});

function renderHolds() {
  const total = holds.reduce((s, h) => s + (+h.value || 0), 0);
  const groups = [['지수형', h => isIdx(h.type) || h.type === 'mix50', 'var(--rose)'], ['개별·테마', h => h.type === 'stock' || h.type === 'theme', '#c77dff'], ['레버리지', h => h.type === 'lev', 'var(--bad)'], ['비트코인·금', h => h.type === 'btc' || h.type === 'gold', 'var(--warn)'], ['채권·현금', h => h.type === 'bond' || h.type === 'cash', 'var(--dusk)']];
  const g = groups.map(([n, f, c]) => [n, total ? holds.filter(f).reduce((s, h) => s + (+h.value || 0), 0) / total * 100 : 0, c]);
  $('#pfMix').innerHTML = holds.length ? `<p class="sub">총 평가액 ${esc(won(total))} · ${holds.length}종목</p><div class="mixbar">${g.map(([n, v, c]) => `<i style="width:${v}%;background:${c}" title="${esc(n)} ${v.toFixed(1)}%"></i>`).join('')}</div><div class="legend">${g.map(([n, v, c]) => `<span><i style="background:${c}"></i>${esc(n)} ${v.toFixed(1)}%</span>`).join('')}</div>` : '';
  const head = '<thead><tr><th>이름</th><th>유형</th><th>계좌</th><th class="n">평가액</th><th class="n">비중</th><th></th></tr></thead>';
  const body = holds.length ? holds.map((h, i) => {
    const w = total ? (+h.value || 0) / total * 100 : 0;
    return `<tr><td>${esc(h.name)}${h.symbol ? `<br><span class="sub">${esc(h.symbol)}</span>` : ''}</td><td>${esc((TYPES[h.type] || {}).l || h.type)}</td><td>${esc(h.account || '')}</td><td class="n">${esc(won(+h.value || 0))}</td><td class="n">${w.toFixed(1)}%</td><td><button data-edit="${i}">수정</button></td></tr>`;
  }).join('') : '<tr class="empty"><td colspan="6">보유 내역 없음</td></tr>';
  $('#holdTable').innerHTML = head + '<tbody>' + body + '</tbody>';
}

const dlg = $('#holdDlg');
let editIdx = -1;
$('#f_type').innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${esc(v.l)}</option>`).join('');
function openEdit(i) {
  editIdx = i;
  const h = i >= 0 ? holds[i] : {type: 'idx_sp', account: '일반', hold10: true};
  $('#dlgTitle').textContent = i >= 0 ? '보유 수정' : '보유 추가';
  $('#f_name').value = h.name || ''; $('#f_type').value = h.type; $('#f_value').value = h.value ?? '';
  $('#f_symbol').value = h.symbol || ''; $('#f_theme').value = h.theme || ''; $('#f_account').value = h.account || '일반';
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
      reason: $('#f_reason').value.trim(), exit: $('#f_exit').value.trim(), cyclical: $('#f_cyclical').checked, hold10: $('#f_hold10').checked, understand: $('#f_understand').checked};
    if (!h.name) return;
    if (editIdx >= 0) holds[editIdx] = h; else holds.push(h);
    saveHolds('저장했습니다.');
  } else if (v === 'delete' && editIdx >= 0) {
    const n = holds[editIdx].name; holds.splice(editIdx, 1); saveHolds(`${n}을(를) 삭제했습니다.`);
  }
});
function saveHolds(msg) {
  const ok = store.set('sd.holds', holds);
  $('#pfMsg').textContent = ok ? msg : '이 브라우저에 저장하지 못했습니다(비공개 모드일 수 있음). 내보내기로 파일을 남겨 두세요.';
  renderHolds(); renderOurs(); renderBuffett(); renderBuyForms(); renderBuy();
}
$('#addHold').addEventListener('click', () => openEdit(-1));
$('#holdTable').addEventListener('click', e => { const b = e.target.closest('[data-edit]'); if (b) openEdit(+b.dataset.edit); });
$('#exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({app: 'slowdivest', v: 1, saved: new Date().toLocaleString('ko-KR'), holds, tr}, null, 2)], {type: 'application/json'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'slowdivest-보유내역.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  $('#pfMsg').textContent = '파일로 내보냈습니다. 이 파일에는 보유 금액이 들어 있으니 공유하지 마세요.';
});
$('#importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.holds)) throw new Error('형식');
    holds = d.holds.filter(h => h && typeof h.name === 'string' && TYPES[h.type]).map(h => ({...h, value: Math.max(0, +h.value || 0)}));
    if (d.tr && typeof d.tr === 'object') { tr = d.tr; store.set('sd.tr', tr); }
    saveHolds(`${holds.length}개 종목을 불러왔습니다.`);
  } catch (err) { $('#pfMsg').textContent = '불러오지 못했습니다. slowdivest에서 내보낸 파일인지 확인하세요.'; }
  e.target.value = '';
});
$('#clearBtn').addEventListener('click', () => {
  const b = $('#clearBtn');
  if (b.dataset.armed) { holds = []; saveHolds('전체 삭제했습니다.'); delete b.dataset.armed; b.textContent = '전체 삭제'; return; }
  b.dataset.armed = '1'; b.textContent = '한 번 더 누르면 삭제';
  setTimeout(() => { delete b.dataset.armed; b.textContent = '전체 삭제'; }, 4000);
});

// =====================================================================
// 매수안 입력 (공통 입력, 판정은 관점별)
// =====================================================================
const BF = {
  pick: {l: '상품'}, type: {l: '유형'}, amt: {l: '매수 금액(원)'},
  why: {l: '매수 이유', opts: [['monthly', '월급 적립 (P2)'], ['tranche', '하락장 추가 매수 (P3)'], ['btc', '비트코인 단계 매수 (원칙 5)'], ['other', '규칙에 없는 이유']]},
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
    }).join('') + '<p class="sub wide">입력은 우리 규칙 탭과 버핏 탭이 함께 씁니다. 판정은 각 탭에서 따로 합니다.</p>';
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
  out.push({s: a.chg_pct > 3 ? 'bad' : 'ok', t: `P1 급등일: 오늘 ${pct(a.chg_pct, 2)}`, d: a.chg_pct > 3 ? '+3% 초과, 오늘은 새로 사지 않음' : '+3% 이하. 사이드카는 직접 확인'});
  if (R.p2 === 'm10') {
    const c = a.m10_closed, p = a.m10_provisional;
    const edge = c && Math.abs(c.gap_pct) < 0.1;
    if (c) out.push({s: edge ? 'warn' : (c.above ? 'ok' : 'bad'), t: `P2 적립: ${c.month} 월말 종가 ${num(c.close)}, 10개월선 ${num(c.sma10)}보다 ${c.above ? '위' : '아래'} (${pct(c.gap_pct, 3)})`,
      d: (edge ? '경계값(차이 0.1% 미만). 규칙 문구대로면 ' + (c.above ? '매수' : '현금 보유') + '이지만 지수와 ETF 계산이 갈릴 수 있음. ' : '') + (c.above ? '그달 적립금과 모아둔 현금을 함께 매수' : '현금으로 모아두고, 10개월선 위로 올라온 달에 한 번에 매수') + (p && p.month !== c.month ? ` · 이번 달(${p.month}) 잠정 ${p.above ? '위' : '아래'} ${pct(p.gap_pct, 2)}` : '')});
  } else {
    out.push({s: a.dd_pct <= -30 ? 'ok' : 'bad', t: `P2 적립: 고점 대비 ${pct(a.dd_pct)} (기준 −30%)`, d: a.dd_pct <= -30 ? '적립금과 모아둔 현금으로 매수 가능' : '−30%가 될 때까지 현금으로 모아둠'});
  }
  const hit1 = a.dd_pct <= R.t1;
  out.push({s: hit1 ? 'ok' : 'na', t: `P3 1차: 고점 ${num(a.ath)} (${a.ath_date}) 대비 ${pct(a.dd_pct)}, 기준 ${R.t1}%`, d: (hit1 ? '1차 조건 도달' : `1차 가격 ${num(a.ath * (1 + R.t1 / 100), 0)}까지 ${pct((a.ath * (1 + R.t1 / 100) / a.last - 1) * 100)}`) + (R.t1note ? ' · ' + R.t1note : '')});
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
  us.push({s: lev <= 5 ? 'ok' : 'bad', t: `P4 레버리지 합계 ${lev.toFixed(1)}% (기준 5% 이하)`});
  const noExit = H.filter(h => h.type === 'lev' && !(h.exit || '').trim());
  us.push({s: H.some(h => h.type === 'lev') ? (noExit.length ? 'bad' : 'ok') : 'na', t: 'P4 레버리지 정리 조건을 숫자로 기록', d: noExit.length ? '미기록: ' + noExit.map(h => h.name).join(', ') : ''});
  const themes = {};
  H.filter(h => TYPES[h.type] && TYPES[h.type].sat).forEach(h => { const k = (h.theme || '').trim() || '(테마 미지정: ' + h.name + ')'; themes[k] = (themes[k] || 0) + (+h.value || 0); });
  const over = Object.entries(themes).filter(([, v]) => v / total * 100 > 10);
  us.push({s: Object.keys(themes).length ? (over.length ? 'bad' : 'ok') : 'na', t: 'P5 테마당 10% 이하', d: Object.entries(themes).map(([k, v]) => `${k} ${(v / total * 100).toFixed(1)}%`).join(' · ')});
  const noReason = H.filter(h => (h.type === 'stock' || h.type === 'theme') && !(h.reason || '').trim());
  us.push({s: H.some(h => h.type === 'stock' || h.type === 'theme') ? (noReason.length ? 'bad' : 'ok') : 'na', t: 'P5 개별·테마는 산 이유를 기록', d: noReason.length ? '미기록: ' + noReason.map(h => h.name).join(', ') : ''});
  const cycLev = H.filter(h => h.type === 'lev' && h.cyclical);
  us.push({s: H.some(h => h.type === 'lev') ? (cycLev.length ? 'bad' : 'ok') : 'na', t: 'P7 사이클 자산에 레버리지 없음', d: cycLev.map(h => h.name).join(', ')});
  const eq = H.reduce((s, h) => s + (+h.value || 0) * (TYPES[h.type] ? TYPES[h.type].eq : 0), 0) / total * 100;
  us.push({s: eq >= 85 && eq <= 90 ? 'ok' : 'warn', t: `P8 주식 비중 ${eq.toFixed(1)}% (기준 85–90%)`, d: '주식 = 지수형·개별·테마·레버리지 + 혼합50의 절반. 비트코인·금은 제외. 벗어나면 연 1회 되돌림'});
  const btc = share(h => h.type === 'btc');
  us.push({s: H.some(h => h.type === 'btc') ? (btc <= BTC.cap ? 'ok' : 'bad') : 'na', t: `원칙 5 비트코인 ${btc.toFixed(1)}% (상한 ${BTC.cap}%)`, d: btc > BTC.cap ? `초과분 약 ${won((btc - BTC.cap) / 100 * total)} 매도 대상` : ''});
  return {us, total, eq, lev, btc};
}
function usHold(h, H) {
  const P = usPortfolio(H), t = TYPES[h.type] || {}, us = [];
  if (isIdx(h.type)) us.push({s: 'ok', t: 'P2 핵심 지수'});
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
  ['P1', '해당 지수가 당일 +3% 초과 상승하거나 매수 사이드카가 뜬 날은 사지 않음'],
  ['P2', '월급은 핵심 지수에만. S&P 45%, 나스닥 25~30%는 월말 10개월선 위일 때. 코스피200 20~25%는 고점 대비 −30% 이하일 때. 아니면 현금으로 모았다가 한 번에'],
  ['P3', '1차 코스피 −40%, S&P −20%. 하락 경로 2·3차 코스피 −20/−35%, S&P·나스닥 −10/−20%(1차 가격 대비). 반등 경로 2차 FTD, 3차 200일선 회복. 먼저 오는 쪽에서 한 번만'],
  ['P4', '레버리지 합계 5% 이하, 정리 조건은 숫자로'],
  ['P5', '산 이유를 적고 깨지면 판다. 테마당 10%. 비트코인 7% 이하 3단계(지금 / 고점 −70% / 200일선), 2027-12-01 재평가'],
  ['P6', '실적·FOMC 전에 결과별 행동을 정함'],
  ['P7', '사이클 자산에는 레버리지 금지'],
  ['P8', '주식 85~90%, 연 1회 비중 되돌리기'],
  ['P9', '규칙 밖 매매는 하지 않음. 규칙 변경은 12/31에만'],
];
function renderOurs() {
  $('#usMeta').textContent = M ? `시세 기준 ${M.generated_at}. 이 탭은 투자 원칙(노션) 문구대로만 판정합니다.` : '시세 없음';
  const cards = ['sp500', 'ndx', 'kospi'].map(key => { const {a, out, lines} = idxSignal(key); return card(IDX[key].label, a, out.map(o => row(o.s, o.t, o.d)).join(''), lines); });
  const b = mk(BTC.sym);
  if (b) {
    const p2 = b.ath * (1 + BTC.t2 / 100);
    const out = [
      {s: 'na', t: `원칙 5 상한: 전체 자산의 ${BTC.cap}%`, d: '아래 포트폴리오 점검에서 비중 확인'},
      {s: b.dd_pct <= BTC.t2 ? 'ok' : 'na', t: `2차: 고점 대비 ${BTC.t2}% = ${won(p2)}`, d: `고점 ${won(b.ath)} (${b.ath_date}) 대비 현재 ${pct(b.dd_pct)}`},
      {s: b.above_ma200 ? 'ok' : 'na', t: `3차: 200일선 회복 ${b.above_ma200 ? '상태' : '전'}`, d: `200일선 ${won(b.ma200)}, 현재 ${pct(b.ma200_gap_pct)}`},
      {s: 'na', t: '재평가일 2027-12-01', d: '원칙 5'},
    ];
    cards.push(card('비트코인 (원화)', b, out.map(o => row(o.s, o.t, o.d)).join(''), [{v: b.ath, c: 'var(--mute)'}, {v: p2, c: 'var(--rose)'}], 'KRW'));
  }
  $('#usCards').innerHTML = cards.join('');
  const P = usPortfolio(holds), tu = tally(P.us);
  $('#usPfScore').innerHTML = holds.length ? scoreBox('us', '우리 규칙 통과', tallyTxt(tu), 'P4·P5·P7·P8·원칙 5') : '';
  $('#usPf').innerHTML = holds.length ? `<div class="col us">${P.us.map(o => row(o.s, o.t, o.d)).join('')}</div><h3 class="mt3">종목별</h3>${holdScoreTable(usHold)}` : '<p class="sub">내 종목 탭에서 보유 내역을 넣으면 점검합니다.</p>';
  $('#usRules').innerHTML = `<div class="col us">${US_RULES.map(([k, v]) => info(k, v)).join('')}</div>`;
  renderTr();
}
function renderOursBuy() {
  const type = draft.type, amt = +draft.amt || 0, why = draft.why, t = TYPES[type] || {};
  const key = t.idx, R = key ? IDX[key] : null, a = R ? mk(R.sym) : (type === 'btc' ? mk(BTC.sym) : null);
  const us = [];
  if (R) {
    if (!a) us.push({s: 'warn', t: 'P1 급등일', d: '시세 없음'});
    else us.push({s: a.chg_pct > 3 ? 'bad' : 'ok', t: `P1 급등일: ${R.label} 오늘 ${pct(a.chg_pct, 2)}`, d: '+3% 초과면 오늘은 사지 않음'});
  } else us.push({s: 'na', t: 'P1 급등일', d: '지수형이 아니어서 자동 판정 대상 아님'});
  us.push({s: draft.sidecar ? 'bad' : 'ok', t: 'P1 매수 사이드카 없음', d: '직접 확인한 값'});
  if (why === 'monthly') {
    us.push({s: isIdx(type) ? 'ok' : 'bad', t: 'P2 새 돈은 핵심 지수에만', d: isIdx(type) ? '' : '위성 종목(개별·테마·레버리지)에는 새 돈을 넣지 않음'});
    if (R && a) {
      if (R.p2 === 'm10') { const c = a.m10_closed; const edge = c && Math.abs(c.gap_pct) < 0.1; us.push({s: c && c.above ? 'ok' : 'bad', t: `P2 10개월선: ${c ? c.month + ' 월말 ' + (c.above ? '위' : '아래') + ' ' + pct(c.gap_pct, 3) : '데이터 없음'}`, d: (edge ? '경계값(차이 0.1% 미만), 규칙 문구대로 판정. ' : '') + (c && !c.above ? '현금으로 모아두고, 10개월선 위로 올라온 달에 한 번에 매수' : '')}); }
      else us.push({s: a.dd_pct <= -30 ? 'ok' : 'bad', t: `P2 코스피 고점 대비 ${pct(a.dd_pct)} (기준 −30%)`, d: a.dd_pct <= -30 ? '' : '−30%가 될 때까지 현금으로 모아둠'});
    }
  } else if (why === 'tranche') {
    us.push({s: isIdx(type) ? 'ok' : 'bad', t: 'P3 추가 매수는 지수에만', d: isIdx(type) ? '' : '레버리지·개별 종목은 추가 매수하지 않음'});
    if (R && a) {
      const T = tr[key];
      if (!T || !T.price) us.push({s: a.dd_pct <= R.t1 ? 'ok' : 'bad', t: `P3 1차: 고점 대비 ${pct(a.dd_pct)} (기준 ${R.t1}%)`, d: R.t1note || ''});
      else {
        const p2 = T.price * (1 + R.t2 / 100);
        const ftd = a.ftd && a.ftd.ftd_date && T.date && a.ftd.ftd_date >= T.date;
        us.push({s: a.last <= p2 || ftd ? 'ok' : 'bad', t: `P3 2차: 하락 경로 ${num(p2, 0)} ${a.last <= p2 ? '도달' : '미도달'} · 반등 경로 FTD ${ftd ? '발생' : '미발생'}`, d: '먼저 오는 쪽에서 한 번만. 3차는 위 지수 신호 참고'});
      }
    }
  } else if (why === 'btc') {
    us.push({s: type === 'btc' ? 'ok' : 'bad', t: '원칙 5 비트코인 단계 매수', d: type === 'btc' ? (a ? `2차 조건 고점 대비 ${BTC.t2}% (현재 ${pct(a.dd_pct)}) · 3차 200일선 회복 (${a.above_ma200 ? '회복' : '전'})` : '') : '비트코인이 아닌 상품'});
  } else {
    us.push({s: 'bad', t: 'P9 규칙 밖 매매', d: '규칙에 없는 이유로는 사지 않음'});
  }
  us.push({s: draft.event ? 'ok' : 'bad', t: 'P6 이벤트 대비', d: draft.event ? '' : '결과별 행동을 먼저 정함'});
  if (t.sat) us.push({s: draft.reason ? 'ok' : 'bad', t: 'P5 산 이유 기록'});
  if (t.lev && draft.cyclical) us.push({s: 'bad', t: 'P7 사이클 자산에 레버리지'});
  const after = holds.concat([{name: '이번 매수', type, value: amt, theme: (draft.theme || '').trim(), cyclical: draft.cyclical, reason: draft.reason ? 'y' : '', exit: ''}]);
  const P = usPortfolio(after);
  if (holds.length && P.total) {
    if (t.lev) us.push({s: P.lev <= 5 ? 'ok' : 'bad', t: `매수 후 레버리지 ${P.lev.toFixed(1)}% (5% 이하)`});
    if (t.sat) { const th = P.us.find(x => x.t.startsWith('P5 테마')); if (th) us.push({s: th.s, t: '매수 후 ' + th.t, d: th.d}); }
    if (type === 'btc') us.push({s: P.btc <= BTC.cap ? 'ok' : 'bad', t: `매수 후 비트코인 ${P.btc.toFixed(1)}% (7% 이하)`});
    us.push({s: P.eq >= 85 && P.eq <= 90 ? 'ok' : 'warn', t: `매수 후 주식 비중 ${P.eq.toFixed(1)}% (85–90%)`});
  } else us.push({s: 'na', t: '매수 후 비중 점검', d: '내 종목 탭에 보유 내역을 넣으면 계산'});
  const tu = tally(us), bad = us.filter(x => x.s === 'bad').length;
  $('#usBuyScore').innerHTML = scoreBox('us', '우리 규칙 통과', tallyTxt(tu), '위반 ' + bad + '개');
  $('#usBuy').innerHTML = `<p><b>${bad ? '우리 규칙상 지금은 사지 않습니다.' : '우리 규칙상 살 수 있습니다.'}</b></p><div class="col us">${us.map(o => row(o.s, o.t, o.d)).join('')}</div>`;
}
function renderTr() {
  $('#trForm').innerHTML = Object.entries(IDX).map(([k, R]) => {
    const T = tr[k] || {};
    return `<fieldset><legend>${esc(R.label)} 1차</legend>
      <label>날짜<input type="date" id="tr_${k}_d" value="${esc(T.date || '')}"></label>
      <label>지수 가격<input type="number" step="0.01" min="0" id="tr_${k}_p" value="${esc(T.price || '')}"></label></fieldset>`;
  }).join('') + '<div class="actions wide"><button class="primary" id="trSave" type="button">1차 기록 저장</button><span class="msg" id="trMsg" role="status"></span></div>';
  $('#trSave').addEventListener('click', () => {
    for (const k of Object.keys(IDX)) {
      const d = $(`#tr_${k}_d`).value, p = +$(`#tr_${k}_p`).value;
      if (p > 0) tr[k] = {date: d, price: p}; else delete tr[k];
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
  $('#bzPf').innerHTML = holds.length ? `<div class="col bz">${P.bz.map(o => row(o.s, o.t, o.d)).join('')}</div><h3 class="mt3">종목별</h3>${holdScoreTable(bzHold)}` : '<p class="sub">내 종목 탭에서 보유 내역을 넣으면 점검합니다.</p>';
  $('#bzRules').innerHTML = `<div class="col bz">${BZ_RULES.map(([k, v]) => info(k, v)).join('')}</div>`;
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
  renderGpt(); renderBuffettStock(); renderHome();
}
$('#gpPick').addEventListener('change', () => { gpSel = $('#gpPick').value; store.set('sd.gp', gpSel); renderGpt(); });

function renderGpt() {
  const list = gpPickOptions();
  if (!list.find(m => m.symbol === gpSel)) gpSel = list.length ? list[0].symbol : '';
  $('#gpPick').innerHTML = stockOptions(list, gpSel);
  $('#gpMeta').textContent = F ? `재무 수집 ${F.generated_at}` : '재무 파일을 아직 불러오지 못했습니다.';
  const body = $('#gpBody');
  if (!gpSel) { body.innerHTML = '<p class="sub">대시보드에서 종목을 검색하거나 내 종목 탭에서 개별주를 추가하세요.</p>'; return; }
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
const fromKey = sym => { const a = mk(sym) || {}; const kr = /\.(KS|KQ)$/.test(sym); return {mkt: kr ? 'KR' : 'US', code: kr ? sym.slice(0, 6) : sym, name: a.label || sym}; };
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
let qItems = [], qIdx = -1;
function renderQList() {
  const ul = $('#qList');
  if (!qItems.length) { ul.hidden = true; ul.innerHTML = ''; return; }
  ul.hidden = false;
  ul.innerHTML = qItems.map((r, i) => { const k = keyOf(r); return `<li role="option" data-i="${i}"${i === qIdx ? ' aria-selected="true"' : ''}><b>${esc(r.code)}</b> <span>${esc(r.name)}</span> <span class="sub">${r.mkt === 'US' ? '미국' : '한국'}${k ? ' · 데이터 있음' : ''}</span></li>`; }).join('');
}
$('#q').addEventListener('input', async e => {
  const v = e.target.value;
  if (!SYMS) { $('#qHint').textContent = '종목 목록을 불러오는 중…'; await loadSymbols(); $('#qHint').textContent = (SYMS.us || []).length ? `미국 ${SYMS.us.length.toLocaleString()}개(SEC) · 한국 ${SYMS.kr.length.toLocaleString()}개(DART) 목록에서 찾습니다.` : '전체 종목 목록이 아직 없습니다(다음 자동 수집 때 생성). 지금은 내 종목·추적 종목과 한글 별칭만 찾습니다.'; }
  if ($('#q').value !== v) return;
  qItems = searchSymbols(v); qIdx = qItems.length ? 0 : -1; renderQList();
});
$('#q').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!qItems.length) return; e.preventDefault(); qIdx = (qIdx + (e.key === 'ArrowDown' ? 1 : -1) + qItems.length) % qItems.length; renderQList(); }
  else if (e.key === 'Enter') { e.preventDefault(); if (qItems[qIdx]) pickResult(qItems[qIdx]); }
  else if (e.key === 'Escape') { qItems = []; renderQList(); }
});
$('#qList').addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (li) pickResult(qItems[+li.dataset.i]); });
document.addEventListener('click', e => { if (!e.target.closest('.search')) { qItems = []; renderQList(); } });
function pickResult(r) {
  qSel = {mkt: r.mkt, code: r.code, name: r.name.includes(' · ') ? r.name.split(' · ').pop() : r.name};
  const k0 = keyOf(qSel); if (k0 && mk(k0) && mk(k0).label) qSel.name = mk(k0).label;
  store.set('sd.q', qSel);
  $('#q').value = ''; qItems = []; renderQList();
  renderHomeResult();
  $('#qResult').scrollIntoView({block: 'nearest'});
}
function trackLink(r) {
  const file = r.code.replace(/[^A-Z0-9.\-]/gi, '') + '.json';
  const val = JSON.stringify({symbol: r.code, label: r.name.slice(0, 40), market: r.mkt, kind: 'stock'});
  return `https://github.com/${REPO}/new/main/track?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(val)}`;
}
function researchPrompt(r) {
  const k = keyOf(r) || r.code;
  return `[slowdivest 조사 요청] ${r.name} (${k}, ${r.mkt === 'US' ? '미국' : '한국'})
1. 정성 조사 → qual/${k}.json: 경영진·거버넌스 / 경쟁우위·제품 / 사업 위험 체크리스트, 사업 부문·경쟁사·시장 동향·SWOT. 모든 항목에 출처와 날짜.
2. 버핏 시각 → 같은 파일의 buffett 항목: 주주서한 원칙(연도 인용)으로 이 종목을 어떻게 볼지. 숫자는 매수 판단 탭 데이터 사용.
${keyOf(r) ? '' : '3. 아직 추적 전이면 track/ 파일도 추가해서 숫자 수집.\n'}조사 후 저장소에 커밋.`;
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
  st.textContent = GH.ok() ? '연결됨. 버튼이 GitHub를 거치지 않고 바로 처리합니다.' : GH.tok() ? '토큰이 있지만 확인되지 않았습니다. 저장하고 확인을 누르세요.' : '연결 안 됨. 버튼을 누르면 GitHub 화면이 열립니다(Commit을 직접 누름).';
  $('#askSend').disabled = !GH.ok();
  if (!GH.ok()) $('#askMsg').textContent = 'Claude에게 바로 보내려면 내 종목 탭에서 GitHub를 연결하세요. 연결 전에는 문구를 복사해 Claude 앱에 붙여넣으면 됩니다.';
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
    renderGh(); renderStocks(); renderHomeResult(); renderAskList();
    if (!push) $('#ghState').textContent = '토큰은 맞지만 이 저장소에 쓰기 권한이 없습니다. 토큰 권한을 확인하세요.';
  } catch (e) { store.set('sd.ghok', false); renderGh(); $('#ghState').textContent = ghErr(e); }
});
$('#ghForget').addEventListener('click', () => { try { localStorage.removeItem('sd.ghtok'); localStorage.removeItem('sd.ghok'); } catch (e) {} renderGh(); renderHomeResult(); renderStocks(); });

// ---------- Claude에게 질문 (이슈 → Actions에서 Claude 실행 → 답 댓글) ----------
const ASK_BOT = 'github-actions[bot]';
let askNum = store.get('sd.askn', null), askTimer = null;
function askBody(q) {
  const k = qSel ? keyOf(qSel) : null;
  let t = q;
  if ($('#askCtx').checked && qSel) t += `\n\n선택 종목: ${k ? stockBrief(k) : `${qSel.name} (${qSel.code}, ${qSel.mkt === 'US' ? '미국' : '한국'}) · 사이트 데이터 아직 없음`}\n데이터 기준: ${M ? M.generated_at : '—'}`;
  return t;
}
async function askCreate(title, body) {
  const r = await GH.api(`repos/${REPO}/issues`, {method: 'POST', body: {title: title.slice(0, 120), body, labels: ['ask']}});
  askNum = r.number; store.set('sd.askn', askNum);
  askWatch(askNum, true);
  renderAskList();
  return r.number;
}
$('#askSend').addEventListener('click', async () => {
  const q = $('#askText').value.trim();
  if (!q) { $('#askMsg').textContent = '질문을 먼저 적으세요.'; return; }
  if (!GH.ok()) { renderGh(); return; }
  $('#askSend').disabled = true; $('#askMsg').textContent = '보내는 중…';
  try {
    const n = await askCreate(q.split('\n')[0], askBody(q));
    $('#askText').value = '';
    $('#askMsg').textContent = `#${n}로 보냈습니다. 보통 1~5분, 조사는 10분 넘게 걸릴 수 있습니다. 답이 오면 아래에 표시됩니다.`;
  } catch (e) { $('#askMsg').textContent = ghErr(e); }
  $('#askSend').disabled = !GH.ok();
});
$('#askCopy').addEventListener('click', async () => {
  const q = $('#askText').value.trim();
  if (!q) { $('#askMsg').textContent = '질문을 먼저 적으세요.'; return; }
  const ok = await copyText(`[slowdivest 질문]\n${askBody(q)}\n사이트: ${SITE}`);
  $('#askMsg').textContent = ok ? '복사했습니다. Claude 앱에 붙여넣으세요.' : '복사하지 못했습니다. 브라우저 권한을 확인하세요.';
});
// 아주 작은 Markdown 표시기: 먼저 전부 이스케이프하고 제목·굵게·목록·링크(https)만 살린다
function md(src) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  const out = []; let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(src || '').split('\n')) {
    const l = raw.trimEnd(); let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { close(); out.push(`<h4>${inline(m[2])}</h4>`); }
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (/^\s*\|/.test(l)) { close(); if (!/^\s*\|[\s:|-]+\|\s*$/.test(l)) out.push(`<p class="mdrow">${l.split('|').slice(1, -1).map(c => inline(c.trim())).join(' · ')}</p>`); }
    else if (/^-{3,}$/.test(l.trim())) { close(); out.push('<hr>'); }
    else if (!l.trim()) close();
    else { close(); out.push(`<p>${inline(l)}</p>`); }
  }
  close();
  return out.join('');
}
async function askShow(n) {
  const box = $('#askAnswer'); if (!box) return 'none';
  try {
    const auth = GH.ok() ? {} : {auth: false};
    const [is, cs] = await Promise.all([GH.api(`repos/${REPO}/issues/${n}`, auth), GH.api(`repos/${REPO}/issues/${n}/comments?per_page=100`, auth)]);
    const working = (is.labels || []).some(l => l.name === 'working');
    const msgs = [{who: 'me', body: is.body, at: is.created_at}].concat(cs.map(c => ({who: c.user.login === ASK_BOT ? 'bot' : 'me', body: c.body, at: c.created_at})));
    const last = msgs[msgs.length - 1];
    const waiting = working || last.who === 'me';
    box.innerHTML = `<div class="answer"><p class="sub">#${n} · ${esc(is.title)} · <a href="${esc(is.html_url)}" target="_blank" rel="noopener">GitHub에서 보기</a></p>` +
      msgs.map(m => `<div class="msg ${m.who}"><span class="sub">${m.who === 'bot' ? 'Claude' : '질문'} · ${esc(new Date(m.at).toLocaleString('ko-KR'))}</span>${m.who === 'bot' ? md(m.body) : `<p>${esc(m.body).replace(/\n/g, '<br>')}</p>`}</div>`).join('') +
      (waiting ? '<p class="sub">Claude가 답을 쓰는 중입니다… (20초마다 확인)</p>' : '') +
      (GH.ok() ? `<div class="askrow"><textarea id="askMore" rows="2" maxlength="2000" placeholder="이 대화에 이어서 묻기"></textarea><button id="askMoreSend" type="button" data-n="${n}">이어서 묻기</button></div>` : '') + '</div>';
    return waiting ? 'wait' : 'done';
  } catch (e) { box.innerHTML = `<p class="sub">#${n}을 불러오지 못했습니다. ${esc(ghErr(e))}</p>`; return 'err'; }
}
function askWatch(n, fresh) {
  clearTimeout(askTimer);
  const t0 = Date.now();
  const tick = async () => {
    const st = await askShow(n);
    if (st === 'wait' && Date.now() - t0 < 30 * 60 * 1000) askTimer = setTimeout(tick, 20000);
    else if (st === 'done') { renderAskList(); if (fresh) load(); }
  };
  tick();
}
$('#askAnswer').addEventListener('click', async e => {
  const b = e.target.closest('#askMoreSend'); if (!b) return;
  const q = $('#askMore').value.trim(); if (!q) return;
  b.disabled = true;
  try { await GH.api(`repos/${REPO}/issues/${b.dataset.n}/comments`, {method: 'POST', body: {body: q}}); askWatch(+b.dataset.n, true); }
  catch (err) { b.disabled = false; $('#askMsg').textContent = ghErr(err); }
});
async function renderAskList() {
  const tb = $('#askTable'); if (!tb) return;
  try {
    const list = await GH.api(`repos/${REPO}/issues?labels=ask&state=all&per_page=10&sort=created&direction=desc`, GH.ok() ? {} : {auth: false});
    tb.innerHTML = '<thead><tr><th>#</th><th>질문</th><th>언제</th><th>상태</th></tr></thead><tbody>' + (list.length ? list.map(i => {
      const w = (i.labels || []).some(l => l.name === 'working');
      return `<tr><td>${i.number}</td><td><a href="#home" data-ask="${i.number}">${esc(i.title)}</a></td><td>${esc(agoTxt(i.created_at.slice(0, 10)))}</td><td>${w ? '답 쓰는 중' : i.comments ? `답 ${i.comments}` : '대기'}</td></tr>`;
    }).join('') : '<tr class="empty"><td colspan="4">아직 질문 없음</td></tr>') + '</tbody>';
  } catch (e) { tb.innerHTML = `<tbody><tr class="empty"><td>질문 목록을 불러오지 못했습니다 (${esc(e.message)})</td></tr></tbody>`; }
}
$('#askTable').addEventListener('click', e => { const a = e.target.closest('[data-ask]'); if (!a) return; e.preventDefault(); askNum = +a.dataset.ask; store.set('sd.askn', askNum); askWatch(askNum, false); $('#askAnswer').scrollIntoView({block: 'nearest'}); });
function renderHomeResult() {
  const box = $('#qResult'); if (!box) return;
  if (!qSel) { box.innerHTML = ''; return; }
  const r = qSel, k = keyOf(r), qk = qualKey(r);
  if (qk && !(qk in QL)) loadQual(qk);
  const ql = qk ? QL[qk] : null, J = k ? judgeCore(k) : null;
  const own = k ? (mineList().some(m => m.symbol === k) ? '내 종목' : trackList().some(m => m.symbol === k) ? '추적 종목' : '') : '';
  const tf = trackList().find(m => m.symbol === k);
  let h = `<div class="panel result"><div class="rhead"><h2>${esc(r.name)}</h2><span class="sub">${esc(k || r.code)} · ${r.mkt === 'US' ? '미국' : '한국'}${own ? ' · ' + own : ''}</span></div>`;
  if (J && J.a) {
    h += J.boxes + `<p class="sub">현재가 ${px(J.a.last, J.a.currency)} (${esc(J.a.asof)} 종가) · 오늘 ${pct(J.a.chg_pct, 2)}. 네 칸은 합치지 않습니다.${J.f ? '' : ' 재무는 다음 수집 때 붙습니다.'}</p>`;
  } else {
    h += `<p><b>아직 숫자를 수집하지 않은 종목입니다.</b></p>` + (GH.ok()
      ? `<p class="sub"><b>수집 시작</b>: 시세·재무만 모읍니다(3~5분). <b>수집+조사</b>: Claude가 정성 조사·버핏 시각까지 써서 저장합니다(10분 이상). 이후 하루 2번 자동 갱신.</p>`
      : `<ol class="steps sub"><li><b>숫자 수집 요청</b>을 누르면 GitHub 새 파일 화면이 열립니다(내용 미리 채워짐). <b>Commit changes</b>를 누릅니다.</li><li>3~5분 뒤 새로고침하면 시세·재무·매수 판단이 붙습니다.</li><li>내 종목 탭에서 GitHub를 연결하면 이 과정이 버튼 한 번으로 줄고, 조사도 여기서 Claude에게 맡길 수 있습니다.</li></ol>`);
  }
  const bz = ql && ql.buffett;
  h += `<div class="rows">
    ${info('정성 조사', ql ? `${agoTxt(ql.asof)} (${ql.asof})${daysAgo(ql.asof) > QUAL_STALE_DAYS ? ' · 재조사 필요' : ''}` : '없음', ql ? '경영진·경쟁우위·사업 위험 체크리스트, 사업 부문·경쟁사·SWOT' : GH.ok() ? '아래 조사 요청을 누르면 Claude가 조사해서 저장합니다' : '조사 요청 문구를 Claude 앱에 보내면 조사해서 저장합니다')}
    ${info('버핏 시각', bz ? `${agoTxt(bz.asof)} (${bz.asof})` : '없음', bz ? '주주서한 원칙으로 본 정리' : '조사 요청에 함께 포함됩니다')}
  </div><div class="actions">`;
  if (k) h += `<button class="primary" data-go="judge" data-k="${esc(k)}">매수 판단 자세히</button><button data-go="ours" data-k="${esc(k)}">우리 규칙으로 점검</button><button data-go="buffett" data-k="${esc(k)}">버핏 시각으로 보기</button>`;
  else if (GH.ok()) h += `<button class="primary" data-act="track">수집 시작</button><button class="primary" data-act="research">수집+조사 (Claude)</button>`;
  else h += `<a class="btn primary" href="${trackLink(r)}" target="_blank" rel="noopener">숫자 수집 요청 (GitHub)</a>`;
  if (k && GH.ok()) h += `<button data-act="research">${ql ? '다시 조사 (Claude)' : '조사 요청 (Claude)'}</button>`;
  if (!GH.ok()) h += `<button data-copy="research">조사 요청 문구 복사</button>`;
  if (tf && tf.file) h += GH.ok() ? `<button data-act="untrack" data-f="${esc(tf.file)}">추적 해제</button>` : `<a class="btn" target="_blank" rel="noopener" href="https://github.com/${REPO}/delete/main/track/${encodeURIComponent(tf.file)}">추적 해제 (GitHub)</a>`;
  h += `</div><p class="sub" id="qMsg" role="status"></p></div>`;
  box.innerHTML = h;
}
$('#qResult').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.act) { qAct(b); return; }
  if (b.dataset.copy === 'research') { const ok = await copyText(researchPrompt(qSel)); $('#qMsg').textContent = ok ? '조사 요청 문구를 복사했습니다. Claude 대화창에 붙여넣으세요.' : '복사하지 못했습니다.'; return; }
  const k = b.dataset.k, go = b.dataset.go; if (!k) return;
  if (go === 'judge') { gpSel = k; store.set('sd.gp', k); location.hash = '#judge'; renderGpt(); }
  if (go === 'buffett') { bzSel = k; store.set('sd.bz', k); location.hash = '#buffett'; renderBuffettStock(); setTimeout(() => $('#bzPick').scrollIntoView({block: 'start'}), 50); }
  if (go === 'ours') {
    draft.pick = 'm:' + k; applyPick(); store.set('sd.draft', draft); renderBuyForms(); renderBuy(); location.hash = '#ours';
    setTimeout(() => $('.buyform[data-lens=us]').scrollIntoView({block: 'start'}), 50);
  }
});
function trackObj(r) { return {symbol: r.code, label: r.name.slice(0, 40), market: r.mkt, kind: 'stock'}; }
function trackFile(r) { return r.code.replace(/[^A-Z0-9.\-]/gi, '') + '.json'; }
async function qAct(b) {
  const r = qSel, msg = t => { const m = $('#qMsg'); if (m) m.textContent = t; };
  b.disabled = true;
  try {
    if (b.dataset.act === 'track') {
      await GH.put('track/' + trackFile(r), trackObj(r), `추적 추가: ${r.name}`);
      msg('추적에 넣었습니다. 3~5분 뒤 새로고침하면 시세·재무·매수 판단이 붙습니다.');
    } else if (b.dataset.act === 'untrack') {
      await GH.del('track/' + b.dataset.f, `추적 해제: ${r.name}`);
      msg('추적을 해제했습니다. 다음 수집부터 빠집니다.');
    } else if (b.dataset.act === 'research') {
      const n = await askCreate(`[조사] ${r.name} (${keyOf(r) || r.code})`, researchPrompt(r));
      msg(`#${n}로 조사를 맡겼습니다. 10분 이상 걸릴 수 있습니다. 진행은 아래 질문하기에 표시됩니다.`);
      $('#askAnswer').scrollIntoView({block: 'nearest'});
    }
  } catch (e) { msg(ghErr(e)); b.disabled = false; }
}
function goStock(sym) { qSel = fromKey(sym); store.set('sd.q', qSel); renderHomeResult(); $('#qResult').scrollIntoView({block: 'start'}); }
function renderHome() {
  $('#homeMeta').textContent = M ? `데이터 기준 ${M.generated_at}. 숫자는 공시(SEC·DART)와 시세(Yahoo), 정성 조사는 출처 붙은 웹 조사입니다.` : '데이터를 불러오는 중…';
  const rq = (M && M.qual) || [];
  $('#recentTable').innerHTML = '<thead><tr><th>종목</th><th>정성 조사</th><th>버핏 시각</th><th>상태</th></tr></thead><tbody>' + (rq.length ? rq.map(x => {
    const stale = daysAgo(x.asof) > QUAL_STALE_DAYS;
    return `<tr><td><a href="#home" data-sym="${esc(x.symbol)}">${esc(x.label || x.symbol)}</a> <span class="sub">${esc(x.symbol)}</span></td><td>${x.asof ? `${agoTxt(x.asof)} <span class="sub">${esc(x.asof)}</span>` : '—'}</td><td>${x.buffett_asof ? `${agoTxt(x.buffett_asof)} <span class="sub">${esc(x.buffett_asof)}</span>` : '없음'}</td><td>${stale ? '<span class="tag warn">재조사 필요</span>' : '<span class="tag ok">유효</span>'}</td></tr>`;
  }).join('') : '<tr class="empty"><td colspan="4">아직 없음</td></tr>') + '</tbody>';
  const sl = stockList();
  $('#watchTable').innerHTML = '<thead><tr><th>종목</th><th>구분</th><th class="n">현재가</th><th class="n">오늘</th><th>품질</th><th class="n">PER</th><th>200일선</th></tr></thead><tbody>' + (sl.length ? sl.map(m => {
    const J = judgeCore(m.symbol), a = J.a, ready = QL[m.symbol] !== undefined;
    const qtxt = !ready ? '…' : J.Q && J.Q.grade ? `${J.Q.grade} ${Math.round(J.Q.score)}${J.Q.wUsed < 100 ? ` <span class="sub">반영 ${J.Q.wUsed}</span>` : ''}` : '—';
    return `<tr><td><a href="#home" data-sym="${esc(m.symbol)}">${esc(m.label || m.symbol)}</a> <span class="sub">${esc(m.symbol)}</span></td><td>${m.own === 'mine' ? '내 종목' : '추적'}</td><td class="n">${a ? px(a.last, a.currency) : '—'}</td><td class="n ${a && a.chg_pct >= 0 ? 'up' : 'dn'}">${a ? pct(a.chg_pct, 2) : '—'}</td><td>${qtxt}</td><td class="n">${J.pn && J.pn.per ? num(J.pn.per, 1) : '—'}</td><td>${a ? (a.above_ma200 ? '위' : '아래') : '—'}</td></tr>`;
  }).join('') : '<tr class="empty"><td colspan="7">없음</td></tr>') + '</tbody>';
  renderHomeResult();
}
$('#home').addEventListener('click', e => { const x = e.target.closest('a[data-sym]'); if (x) { e.preventDefault(); goStock(x.dataset.sym); } });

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
  if (!bzSel) { box.innerHTML = '<p class="sub">대시보드에서 종목을 검색하거나 내 종목을 추가하세요.</p>'; $('#bzPickMeta').textContent = ''; return; }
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
    h += `<p class="sub">아직 정리하지 않았습니다. 대시보드에서 이 종목을 고른 뒤 '조사 요청 문구 복사'로 Claude에게 요청하세요.</p>`;
  } else {
    h += `<p class="sub">정리 ${esc(bz.asof)} · ${esc(bz.by || '')}. 버핏이 이 종목을 두고 한 말이 아니라, 서한의 원칙을 이 종목의 사실에 대입한 것입니다. 괄호 안은 서한 연도.</p>`;
    if (bz.summary) h += `<div class="panel bzsum"><b>${esc(bz.summary)}</b>${bz.needs && bz.needs.length ? `<ul>${bz.needs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>`;
    h += `<div class="rows">${(bz.points || []).map(p => `<div class="r">${bzTag(p.s)}<div><b>${esc(p.k)}</b><span class="d">${esc(p.view)}${yrs(p.letters)}${p.quote ? ` — "${esc(p.quote)}"` : ''}${p.facts && p.facts.length ? srcLinks(ql, p.facts) : ''}</span></div></div>`).join('')}</div>`;
    if (bz.questions && bz.questions.length) h += `<h3 class="mt3">버핏이라면 먼저 물을 질문</h3><ol class="steps">${bz.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol>`;
  }
  box.innerHTML = h;
}

// =====================================================================
// 비교 (판정 없음)
// =====================================================================
const RULES = [
  ['목표 수익률', '연 15%. 나스닥100 비중을 높이는 방향, 레버리지는 쓰지 않음', '15%는 "가능한 결과의 최상단"(1998). 기대수익 ≈ GDP 성장 + 인플레이션 + 배당(1999)', '기준 없음 (종목 단위 분석)'],
  ['매수 시점', '지수: P1 급등일 금지, P2 10개월선·코스피 −30%, P3 하락장 단계', '타이밍 없이 오래 나눠 산다(1993, 2013). 들락날락은 실수(2012)', '200일선·고점 대비로 추세만 표시. 판정은 하지 않음'],
  ['가격 판단', '지수 규칙에는 가격(밸류에이션) 기준 없음', '적정 가격의 훌륭한 기업. 지수는 가격 무관 적립', '현재 PER과 과거 PER 분포, 민감도 표. 적정가 한 점 없음'],
  ['기업 품질', '개별주는 산 이유를 적고 깨지면 판다(P5)', '능력 범위, 정직한 경영진, 오래가는 경쟁우위', '숫자 3개(재무 안정성·성장성·수익성) + 정성 3개(경영진·거버넌스, 경쟁우위·제품, 사업 위험) 체크리스트. 정성은 출처 있는 사실로만 판정'],
  ['레버리지', '합계 5% 이하, 사이클 자산 금지(P4, P7)', '0%. "no aid from leverage"(1987)', '부채/자본 비율로 기업 단위만 봄'],
  ['비중·배분', '주식 85~90%, 테마 10%, BTC 7%(P5, P8)', '순자산 80% 이상 주식(2021). 90/10 권고(2013)', '다루지 않음'],
  ['차트·신호', '10개월선, 200일선, FTD', '가격 신호로는 성공 못 함(1987)', '200일선·기간 수익률만. RSI·MACD 안 씀'],
  ['데이터', '시세 Yahoo·Upbit', '서한 원문', '공시 원본(SEC·DART) + 추정치는 표시해서 구분'],
  ['성과 평가', '연 15% 달성 여부', '최소 5년, 비교 대상은 S&P(1983)', '다루지 않음'],
];
function renderCompare() {
  $('#ruleTable').innerHTML = '<div class="rt"><div class="h">주제</div><div class="h us">우리 규칙</div><div class="h bz">버핏</div><div class="h gp">매수 판단</div>'
    + RULES.map(([k, u, b, g]) => `<div class="k">${esc(k)}</div><div class="us">${esc(u)}</div><div class="bz">${esc(b)}</div><div class="gp">${esc(g)}</div>`).join('') + '</div>';
}

route();
renderAll();
renderGh();
renderAskList();
if (askNum) askWatch(askNum, false);
load();
}
