'use strict';
{
// ---------- 규칙 상수 (투자 원칙 P1–P9, 2026-12-01 기준) ----------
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

// ---------- 유틸 ----------
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const won = n => Math.round(n).toLocaleString('ko-KR') + '원';
const num = (n, d = 2) => Number(n).toLocaleString('ko-KR', {maximumFractionDigits: d});
const pct = (n, d = 1) => (n > 0 ? '+' : '') + Number(n).toFixed(d) + '%';
const store = {
  get(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};
const TAG = {ok: '통과', bad: '위반', warn: '주의', na: '해당 없음'};
const tag = s => `<span class="tag ${s}">${TAG[s]}</span>`;
const row = (s, title, detail) => `<div class="r">${tag(s)}<div><b>${esc(title)}</b>${detail ? `<span class="d">${esc(detail)}</span>` : ''}</div></div>`;
const tally = list => { const c = list.filter(x => x.s !== 'na'); return {ok: c.filter(x => x.s === 'ok').length, n: c.length}; };

let M = null; // market.json
let holds = store.get('sd.holds', []);
let tr = store.get('sd.tr', {});
const mk = sym => M && M.symbols ? M.symbols[sym] : null;

// ---------- 라우팅 ----------
const VIEWS = ['signals', 'portfolio', 'check', 'rules'];
function route() {
  const h = (location.hash || '#signals').slice(1);
  const v = VIEWS.includes(h) ? h : 'signals';
  VIEWS.forEach(id => { document.getElementById(id).hidden = id !== v; });
  document.querySelectorAll('#tabs a').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + v));
  if (v === 'check') renderBuy();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------- 시세 ----------
async function loadMarket() {
  try {
    const r = await fetch('data/market.json?t=' + Date.now(), {cache: 'no-store'});
    if (!r.ok) throw new Error(r.status);
    M = await r.json();
    $('#sigMeta').textContent = `시세 기준 ${M.generated_at} 수집 · 출처 Yahoo Finance, Upbit` + (M.errors && M.errors.length ? ` · 수집 실패 ${M.errors.map(e => e.symbol).join(', ')}` : '');
  } catch (e) {
    M = null;
    $('#sigMeta').textContent = '시세 파일을 불러오지 못했습니다. 신호는 표시되지 않고, 포트폴리오 점검은 시세 없이 동작합니다.';
  }
  renderSignals(); renderPortfolio(); renderBuy(); renderRules();
}

function spark(a, lines) {
  const pts = a.spark || [];
  if (pts.length < 2) return '';
  const vals = pts.map(p => p[1]).concat(lines.map(l => l.v));
  const lo = Math.min(...vals), hi = Math.max(...vals), W = 300, H = 70, pad = 4;
  const x = i => pad + i / (pts.length - 1) * (W - pad * 2);
  const y = v => H - pad - (v - lo) / (hi - lo || 1) * (H - pad * 2);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p[1]).toFixed(1)).join('');
  const ls = lines.map(l => `<line x1="${pad}" x2="${W - pad}" y1="${y(l.v)}" y2="${y(l.v)}" stroke="${l.c}" stroke-dasharray="4 3" stroke-width="1"/>`).join('');
  return `<div class="spark"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="최근 1년 종가">${ls}<path d="${d}" fill="none" stroke="var(--ink)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg></div>`;
}

function idxSignal(key) {
  const R = IDX[key], a = mk(R.sym), out = [];
  if (!a) return {a: null, out: [{s: 'warn', t: '시세 없음', d: ''}]};
  out.push({k: 'P1', s: a.chg_pct > 3 ? 'bad' : 'ok', t: `P1 급등일: 오늘 ${pct(a.chg_pct, 2)}`, d: a.chg_pct > 3 ? '+3% 초과, 오늘은 새로 사지 않음' : '+3% 이하. 사이드카는 직접 확인'});
  if (R.p2 === 'm10') {
    const c = a.m10_closed, p = a.m10_provisional;
    const edge = c && Math.abs(c.gap_pct) < 0.1;
    if (c) out.push({k: 'P2', s: edge ? 'warn' : (c.above ? 'ok' : 'bad'), t: `P2 적립: ${c.month} 월말 종가 ${num(c.close)}, 10개월선 ${num(c.sma10)}보다 ${c.above ? '위' : '아래'} (${pct(c.gap_pct, 3)})`,
      d: (edge ? '경계값(차이 0.1% 미만). 규칙 문구대로면 ' + (c.above ? '매수' : '현금 보유') + '이지만 지수와 ETF 계산이 갈릴 수 있음. ' : '') + (c.above ? '그달 적립금과 모아둔 현금을 함께 매수' : '현금으로 모아두고, 10개월선 위로 올라온 달에 한 번에 매수') + (p && p.month !== c.month ? ` · 이번 달(${p.month}) 잠정 ${p.above ? '위' : '아래'} ${pct(p.gap_pct, 2)}` : '')});
  } else {
    out.push({k: 'P2', s: a.dd_pct <= -30 ? 'ok' : 'bad', t: `P2 적립: 고점 대비 ${pct(a.dd_pct)} (기준 −30%)`, d: a.dd_pct <= -30 ? '적립금과 모아둔 현금으로 매수 가능' : '−30%가 될 때까지 현금으로 모아둠'});
  }
  const hit1 = a.dd_pct <= R.t1;
  out.push({k: 'P3', s: hit1 ? 'ok' : 'na', t: `P3 1차: 고점 ${num(a.ath)} (${a.ath_date}) 대비 ${pct(a.dd_pct)}, 기준 ${R.t1}%`, d: (hit1 ? '1차 조건 도달' : `1차 가격 ${num(a.ath * (1 + R.t1 / 100), 0)}까지 ${pct((a.ath * (1 + R.t1 / 100) / a.last - 1) * 100)}`) + (R.t1note ? ' · ' + R.t1note : '')});
  const T = tr[key];
  if (T && T.price) {
    const p2 = T.price * (1 + R.t2 / 100), p3 = T.price * (1 + R.t3 / 100);
    out.push({k: 'P3', s: a.last <= p2 ? 'ok' : 'na', t: `하락 경로 2차 ${num(p2, 0)} (1차 대비 ${R.t2}%)`, d: a.last <= p2 ? '도달' : `현재가 대비 ${pct((p2 / a.last - 1) * 100)}`});
    out.push({k: 'P3', s: a.last <= p3 ? 'ok' : 'na', t: `하락 경로 3차 ${num(p3, 0)} (1차 대비 ${R.t3}%)`, d: a.last <= p3 ? '도달' : `현재가 대비 ${pct((p3 / a.last - 1) * 100)}`});
    const ftdAfter = a.ftd && a.ftd.ftd_date && T.date && a.ftd.ftd_date >= T.date;
    out.push({k: 'P3', s: ftdAfter ? 'ok' : 'na', t: `반등 경로 2차 FTD: ${ftdAfter ? a.ftd.ftd_date + ' 발생' : '1차 이후 미발생'}`, d: `1차 ${T.date || '날짜 미입력'}`});
    const crossAfter = a.above_ma200 && a.ma200_last_cross_up && T.date && a.ma200_last_cross_up >= T.date;
    out.push({k: 'P3', s: crossAfter ? 'ok' : 'na', t: `반등 경로 3차 200일선 회복: ${crossAfter ? a.ma200_last_cross_up : '아직'}`, d: `200일선 ${num(a.ma200, 0)}, 현재 ${pct(a.ma200_gap_pct)}`});
  } else {
    const f = a.ftd || {};
    out.push({k: 'P3', s: 'na', t: `FTD: ${f.status || '-'}${f.ftd_date ? ' ' + f.ftd_date : ''}`, d: f.low_date ? `최근 저점 ${f.low_date} (고점 대비 ${pct(f.low_dd_pct)})` : ''});
    out.push({k: 'P3', s: 'na', t: `200일선 ${a.above_ma200 ? '위' : '아래'} (${pct(a.ma200_gap_pct)})`, d: `200일선 ${num(a.ma200, 0)} · 1차를 집행했다면 원칙 탭에 가격을 적어야 2·3차가 계산됨`});
  }
  return {a, out, lines: [{v: a.ath, c: 'var(--mute)'}, {v: a.ath * (1 + R.t1 / 100), c: 'var(--rose)'}]};
}

function renderSignals() {
  const cards = [];
  for (const key of ['sp500', 'ndx', 'kospi']) {
    const {a, out, lines} = idxSignal(key);
    cards.push(card(IDX[key].label, a, out, lines || []));
  }
  const b = mk(BTC.sym);
  if (b) {
    const p2 = b.ath * (1 + BTC.t2 / 100);
    const out = [
      {s: 'na', t: `원칙 5 상한: 전체 자산의 ${BTC.cap}%`, d: '포트폴리오 탭에서 비중 확인'},
      {s: b.dd_pct <= BTC.t2 ? 'ok' : 'na', t: `2차: 고점 대비 ${BTC.t2}% = ${won(p2)}`, d: `고점 ${won(b.ath)} (${b.ath_date}) 대비 현재 ${pct(b.dd_pct)}`},
      {s: b.above_ma200 ? 'ok' : 'na', t: `3차: 200일선 회복 ${b.above_ma200 ? '상태' : '전'}`, d: `200일선 ${won(b.ma200)}, 현재 ${pct(b.ma200_gap_pct)}`},
      {s: 'na', t: '재평가일 2027-12-01', d: '원칙 5'},
    ];
    cards.push(card('비트코인 (원화)', b, out, [{v: b.ath, c: 'var(--mute)'}, {v: p2, c: 'var(--rose)'}], true));
  }
  const fx = mk('KRW=X');
  if (fx) cards.push(card('원/달러 환율', fx, [{s: 'na', t: '환율 예측은 하지 않음', d: '버핏 2023·2024, 참고용 표시'}], []));
  $('#sigCards').innerHTML = cards.join('');
}

function card(title, a, out, lines, krw) {
  if (!a) return `<article class="card"><h3>${esc(title)}</h3><p class="sub">시세 없음</p></article>`;
  const cls = a.chg_pct >= 0 ? 'up' : 'dn';
  return `<article class="card"><h3>${esc(title)}<small>${esc(a.asof)}</small></h3>
    <div class="px">${krw ? won(a.last) : num(a.last)}</div><div class="chg ${cls}">${pct(a.chg_pct, 2)} · 고점 대비 ${pct(a.dd_pct)}</div>
    ${spark(a, lines)}<div class="rows">${out.map(o => row(o.s, o.t, o.d)).join('')}</div></article>`;
}

// ---------- 포트폴리오 점검 ----------
function pfChecks(H) {
  const total = H.reduce((s, h) => s + (+h.value || 0), 0);
  const share = f => total ? H.filter(f).reduce((s, h) => s + (+h.value || 0), 0) / total * 100 : 0;
  const us = [], bz = [];
  if (!total) return {us, bz, total};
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
  const eq = total ? H.reduce((s, h) => s + (+h.value || 0) * (TYPES[h.type] ? TYPES[h.type].eq : 0), 0) / total * 100 : 0;
  us.push({s: eq >= 85 && eq <= 90 ? 'ok' : 'warn', t: `P8 주식 비중 ${eq.toFixed(1)}% (기준 85–90%)`, d: '주식 = 지수형·개별·테마·레버리지 + 혼합50의 절반. 비트코인·금은 제외. 벗어나면 연 1회 되돌림'});
  const btc = share(h => h.type === 'btc');
  us.push({s: H.some(h => h.type === 'btc') ? (btc <= BTC.cap ? 'ok' : 'bad') : 'na', t: `원칙 5 비트코인 ${btc.toFixed(1)}% (상한 ${BTC.cap}%)`, d: btc > BTC.cap ? `초과분 약 ${won((btc - BTC.cap) / 100 * total)} 매도 대상` : ''});

  bz.push({s: lev === 0 ? 'ok' : 'bad', t: `빌린 돈·레버리지 0% (현재 ${lev.toFixed(1)}%)`, d: '"with no aid from leverage" (1987), "borrowed money has no place in the investor\'s tool kit" (2014)'});
  const np = share(h => TYPES[h.type] && TYPES[h.type].np);
  bz.push({s: np === 0 ? 'ok' : 'warn', t: `비생산 자산(금·비트코인) ${np.toFixed(1)}%`, d: '현금흐름이 없는 자산은 피함 (2011, 2018)'});
  const ix = share(h => isIdx(h.type) || h.type === 'mix50');
  bz.push({s: ix >= 90 ? 'ok' : 'warn', t: `저비용 지수형 비중 ${ix.toFixed(1)}%`, d: '참고선: 버핏의 비전문가 권고 S&P 지수 90% + 단기국채 10% (2013)'});
  const not10 = H.filter(h => !['cash', 'bond'].includes(h.type) && (h.type === 'lev' || !h.hold10));
  bz.push({s: not10.length ? 'warn' : 'ok', t: '모든 보유를 10년 들고 갈 수 있다', d: not10.length ? '해당 안 됨: ' + not10.map(h => h.name).join(', ') + ' ("ten minutes", 1996)' : '"ten minutes" (1996)'});
  const noUnd = H.filter(h => (h.type === 'stock' || h.type === 'theme') && !h.understand);
  bz.push({s: H.some(h => h.type === 'stock' || h.type === 'theme') ? (noUnd.length ? 'warn' : 'ok') : 'na', t: '개별·테마는 능력 범위 안', d: noUnd.length ? '설명 못 함 표시: ' + noUnd.map(h => h.name).join(', ') + ' (1989, 1999)' : '(1989, 1999)'});
  const withTer = H.filter(h => h.ter !== '' && h.ter != null && !isNaN(+h.ter));
  const terV = withTer.reduce((s, h) => s + (+h.value || 0), 0);
  const ter = terV ? withTer.reduce((s, h) => s + (+h.value || 0) * +h.ter, 0) / terV : null;
  bz.push({s: 'na', t: ter == null ? '가중 평균 보수: 입력 없음' : `가중 평균 보수 ${ter.toFixed(3)}% (입력한 종목 ${withTer.length}개 기준)`, d: '보수 1%가 77년 결과를 절반으로 (2018). 버핏은 기준 숫자를 주지 않음'});
  return {us, bz, total, eq, lev, btc};
}

function holdScore(h, H) {
  const P = pfChecks(H), t = TYPES[h.type] || {}, us = [], bz = [];
  if (isIdx(h.type)) us.push({s: 'ok', t: 'P2 핵심 지수'});
  if (t.lev) {
    us.push({s: (h.exit || '').trim() ? 'ok' : 'bad', t: 'P4 정리 조건'});
    us.push({s: P.lev <= 5 ? 'ok' : 'bad', t: 'P4 합계 5%'});
    us.push({s: h.cyclical ? 'bad' : 'ok', t: 'P7'});
  }
  if (h.type === 'stock' || h.type === 'theme') us.push({s: (h.reason || '').trim() ? 'ok' : 'bad', t: 'P5 이유'});
  if (t.sat) {
    const k = (h.theme || '').trim();
    const v = H.filter(x => TYPES[x.type] && TYPES[x.type].sat && (k ? (x.theme || '').trim() === k : x === h)).reduce((s, x) => s + (+x.value || 0), 0);
    us.push({s: P.total && v / P.total * 100 > 10 ? 'bad' : 'ok', t: 'P5 테마 10%'});
  }
  if (h.type === 'btc') us.push({s: P.btc <= BTC.cap ? 'ok' : 'bad', t: '비트코인 7%'});
  if (!['cash', 'bond'].includes(h.type)) {
    bz.push({s: t.lev ? 'bad' : 'ok', t: '레버리지 없음'});
    bz.push({s: t.np ? 'bad' : 'ok', t: '생산 자산'});
    bz.push({s: !t.lev && h.hold10 ? 'ok' : 'bad', t: '10년 보유'});
    bz.push({s: isIdx(h.type) || h.type === 'mix50' ? 'ok' : (h.understand ? 'warn' : 'bad'), t: '지수형 또는 능력 범위'});
  }
  return {us: tally(us), bz: tally(bz)};
}

function scoreBox(cls, label, t, foot) {
  return `<div class="score ${cls}"><span>${esc(label)}</span><b>${t.n ? `${t.ok} / ${t.n}` : '—'}</b><span>${esc(foot)}</span></div>`;
}

function renderPortfolio() {
  const P = pfChecks(holds);
  const tu = tally(P.us), tb = tally(P.bz);
  $('#pfScore').innerHTML = holds.length ? scoreBox('us', '우리 규칙 통과', tu, 'P4·P5·P7·P8·원칙 5') + scoreBox('bz', '버핏 관점 통과', tb, '서한 기준, 따로 채점') + `<div class="score"><span>총 평가액</span><b>${esc(won(P.total))}</b><span>보유 ${holds.length}종목</span></div>` : '';
  $('#pfChecks').innerHTML = holds.length ? `<div class="col us"><h3>우리 규칙</h3>${P.us.map(o => row(o.s, o.t, o.d)).join('')}</div><div class="col bz"><h3>버핏 관점</h3>${P.bz.map(o => row(o.s, o.t, o.d)).join('')}</div>` : '<p class="sub">아직 보유 종목이 없습니다. 아래 "종목 추가"로 넣어 주세요.</p>';
  // 비중 막대
  const groups = [['지수형', h => isIdx(h.type) || h.type === 'mix50', 'var(--rose)'], ['개별·테마', h => h.type === 'stock' || h.type === 'theme', '#c77dff'], ['레버리지', h => h.type === 'lev', 'var(--bad)'], ['비트코인·금', h => h.type === 'btc' || h.type === 'gold', 'var(--warn)'], ['채권·현금', h => h.type === 'bond' || h.type === 'cash', 'var(--dusk)']];
  const g = groups.map(([n, f, c]) => [n, P.total ? holds.filter(f).reduce((s, h) => s + (+h.value || 0), 0) / P.total * 100 : 0, c]);
  $('#pfMix').innerHTML = holds.length ? `<div class="mixbar">${g.map(([n, v, c]) => `<i style="width:${v}%;background:${c}" title="${esc(n)} ${v.toFixed(1)}%"></i>`).join('')}</div><div class="legend">${g.map(([n, v, c]) => `<span><i style="background:${c}"></i>${esc(n)} ${v.toFixed(1)}%</span>`).join('')}</div>` : '';
  const head = '<thead><tr><th>이름</th><th>유형</th><th>계좌</th><th class="n">평가액</th><th class="n">비중</th><th>우리 규칙</th><th>버핏 관점</th><th></th></tr></thead>';
  const body = holds.length ? holds.map((h, i) => {
    const sc = holdScore(h, holds);
    const w = P.total ? (+h.value || 0) / P.total * 100 : 0;
    return `<tr><td>${esc(h.name)}${h.symbol ? `<br><span class="sub">${esc(h.symbol)}</span>` : ''}</td><td>${esc((TYPES[h.type] || {}).l || h.type)}</td><td>${esc(h.account || '')}</td><td class="n">${esc(won(+h.value || 0))}</td><td class="n">${w.toFixed(1)}%</td><td class="sc">${sc.us.n ? sc.us.ok + ' / ' + sc.us.n : '—'}</td><td class="sc">${sc.bz.n ? sc.bz.ok + ' / ' + sc.bz.n : '—'}</td><td><button data-edit="${i}">수정</button></td></tr>`;
  }).join('') : '<tr class="empty"><td colspan="8">보유 종목 없음</td></tr>';
  $('#holdTable').innerHTML = head + '<tbody>' + body + '</tbody>';
}

// ---------- 종목 편집 ----------
const dlg = $('#holdDlg');
let editIdx = -1;
function typeOptions(sel) { sel.innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${esc(v.l)}</option>`).join(''); }
typeOptions($('#f_type')); typeOptions($('#b_type'));
function openEdit(i) {
  editIdx = i;
  const h = i >= 0 ? holds[i] : {type: 'idx_sp', account: '일반', hold10: true};
  $('#dlgTitle').textContent = i >= 0 ? '종목 수정' : '종목 추가';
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
  renderPortfolio(); renderBuyPicks(); renderBuy();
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
    saveHolds(`${holds.length}개 종목을 불러왔습니다.`); renderSignals(); renderRules();
  } catch (err) { $('#pfMsg').textContent = '불러오지 못했습니다. slowdivest에서 내보낸 파일인지 확인하세요.'; }
  e.target.value = '';
});
$('#clearBtn').addEventListener('click', () => {
  const b = $('#clearBtn');
  if (b.dataset.armed) { holds = []; saveHolds('전체 삭제했습니다.'); delete b.dataset.armed; b.textContent = '전체 삭제'; return; }
  b.dataset.armed = '1'; b.textContent = '한 번 더 누르면 삭제';
  setTimeout(() => { delete b.dataset.armed; b.textContent = '전체 삭제'; }, 4000);
});

// ---------- 매수 전 점검 ----------
function renderBuyPicks() {
  const wl = M ? Object.values(M.symbols).filter(a => a.kind === 'etf' || a.kind === 'stock') : [];
  const opts = ['<option value="">직접 입력</option>']
    .concat(wl.map(a => `<option value="m:${esc(a.symbol)}">${esc(a.label)} (${esc(a.symbol)})</option>`))
    .concat(holds.map((h, i) => `<option value="h:${i}">보유: ${esc(h.name)}</option>`));
  const cur = $('#b_pick').value; $('#b_pick').innerHTML = opts.join(''); $('#b_pick').value = cur;
}
const WL_TRACK = {'069500.KS': 'kospi', '360750.KS': 'sp500', '133690.KS': 'ndx', 'SPY': 'sp500', 'QQQ': 'ndx'};
$('#b_pick').addEventListener('change', () => {
  const v = $('#b_pick').value;
  if (v.startsWith('m:')) { const t = WL_TRACK[v.slice(2)]; if (t) $('#b_type').value = TRACK2TYPE[t]; }
  if (v.startsWith('h:')) { const h = holds[+v.slice(2)]; if (h) { $('#b_type').value = h.type; $('#b_theme').value = h.theme || ''; $('#b_cyclical').checked = !!h.cyclical; $('#b_reason').checked = !!(h.reason || '').trim(); $('#b_hold10').checked = !!h.hold10; } }
  renderBuy();
});
$('#buyForm').addEventListener('input', renderBuy);
$('#buyForm').addEventListener('change', renderBuy);

function renderBuy() {
  const type = $('#b_type').value, amt = Math.max(0, +$('#b_amt').value || 0), why = $('#b_why').value, t = TYPES[type] || {};
  const key = t.idx, R = key ? IDX[key] : null, a = R ? mk(R.sym) : (type === 'btc' ? mk(BTC.sym) : null);
  const us = [], bz = [];
  // 우리 규칙
  if (R) {
    if (!a) us.push({s: 'warn', t: 'P1 급등일', d: '시세 없음'});
    else us.push({s: a.chg_pct > 3 ? 'bad' : 'ok', t: `P1 급등일: ${R.label} 오늘 ${pct(a.chg_pct, 2)}`, d: '+3% 초과면 오늘은 사지 않음'});
  } else us.push({s: 'na', t: 'P1 급등일', d: '지수형이 아니어서 자동 판정 대상 아님'});
  us.push({s: $('#b_sidecar').checked ? 'bad' : 'ok', t: 'P1 매수 사이드카 없음', d: '직접 확인한 값'});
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
        const ok = a.last <= p2 || ftd;
        us.push({s: ok ? 'ok' : 'bad', t: `P3 2차: 하락 경로 ${num(p2, 0)} ${a.last <= p2 ? '도달' : '미도달'} · 반등 경로 FTD ${ftd ? '발생' : '미발생'}`, d: '먼저 오는 쪽에서 한 번만. 3차는 신호 탭 참고'});
      }
    }
  } else if (why === 'btc') {
    us.push({s: type === 'btc' ? 'ok' : 'bad', t: '원칙 5 비트코인 단계 매수', d: type === 'btc' ? (a ? `2차 조건 고점 대비 ${BTC.t2}% (현재 ${pct(a.dd_pct)}) · 3차 200일선 회복 (${a.above_ma200 ? '회복' : '전'})` : '') : '비트코인이 아닌 상품'});
  } else {
    us.push({s: 'bad', t: 'P9 규칙 밖 매매', d: '규칙에 없는 이유로는 사지 않음'});
  }
  us.push({s: $('#b_event').checked ? 'ok' : 'bad', t: 'P6 이벤트 대비', d: $('#b_event').checked ? '' : '결과별 행동을 먼저 정함'});
  if (t.sat) us.push({s: $('#b_reason').checked ? 'ok' : 'bad', t: 'P5 산 이유 기록'});
  if (t.lev && $('#b_cyclical').checked) us.push({s: 'bad', t: 'P7 사이클 자산에 레버리지'});
  // 매수 후 포트폴리오
  const after = holds.concat([{name: '이번 매수', type, value: amt, theme: $('#b_theme').value.trim(), cyclical: $('#b_cyclical').checked, reason: $('#b_reason').checked ? 'y' : '', exit: '', hold10: $('#b_hold10').checked}]);
  const P = pfChecks(after);
  if (holds.length && P.total) {
    if (t.lev) us.push({s: P.lev <= 5 ? 'ok' : 'bad', t: `매수 후 레버리지 ${P.lev.toFixed(1)}% (5% 이하)`});
    if (t.sat) { const th = P.us.find(x => x.t.startsWith('P5 테마')); if (th) us.push({s: th.s, t: '매수 후 ' + th.t, d: th.d}); }
    if (type === 'btc') us.push({s: P.btc <= BTC.cap ? 'ok' : 'bad', t: `매수 후 비트코인 ${P.btc.toFixed(1)}% (7% 이하)`});
    us.push({s: P.eq >= 85 && P.eq <= 90 ? 'ok' : 'warn', t: `매수 후 주식 비중 ${P.eq.toFixed(1)}% (85–90%)`});
  } else us.push({s: 'na', t: '매수 후 비중 점검', d: '포트폴리오 탭에 보유 종목을 넣으면 계산'});
  // 버핏 관점
  bz.push({s: t.lev ? 'bad' : 'ok', t: '빌린 돈·레버리지 아님', d: '(1987, 1989, 2014, 2022)'});
  bz.push({s: t.np ? 'bad' : 'ok', t: '생산 자산', d: '금·비트코인처럼 현금흐름 없는 자산은 피함 (2011, 2018)'});
  bz.push({s: !t.lev && $('#b_hold10').checked ? 'ok' : 'bad', t: '10년 보유', d: '"10년 들 생각 없으면 10분도 갖지 마라" (1996)'});
  bz.push({s: isIdx(type) || type === 'mix50' ? 'ok' : 'warn', t: '저비용 지수형', d: '비전문가는 저비용 지수를 나눠서 (1993, 1996, 2013)'});
  bz.push({s: $('#b_forecast').checked ? 'bad' : 'ok', t: '예측에 근거하지 않음', d: '단기 예측은 쓸모없음 (1980, 2022)'});
  bz.push({s: $('#b_sellwin').checked ? 'bad' : 'ok', t: '잘 되는 걸 팔아 사지 않음', d: '꽃을 자르고 잡초에 물 주기 (1988)'});
  if (why === 'monthly' && isIdx(type)) bz.push({s: 'ok', t: '정해진 날 꾸준히 매수', d: '시장 들락날락은 실수 (2012). 버핏 기준은 조건 없이 계속 삼'});
  // 엇갈림
  const mix = [];
  const p2bad = us.find(x => x.t.startsWith('P2 10개월선') || x.t.startsWith('P2 코스피'));
  if (why === 'monthly' && isIdx(type) && p2bad && p2bad.s === 'bad') mix.push('우리 P2는 지금 매수를 미루라고 하고, 버핏은 정해진 날 계속 사라고 합니다 (2012, 2013).');
  if (type === 'btc' && us.some(x => x.s === 'ok' && x.t.startsWith('원칙 5'))) mix.push('비트코인은 우리 원칙 5에서 7% 안에서 허용하지만, 버핏은 비생산 자산으로 피합니다 (2011).');
  if (t.lev && !us.some(x => x.s === 'bad' && x.t.includes('레버리지'))) mix.push('우리 P4는 5%까지 허용하지만, 버핏은 0%입니다. 우리 목표 항목에도 "레버리지는 쓰지 않는다"고 적혀 있습니다.');
  if (why === 'tranche' && isIdx(type) && us.some(x => x.t.includes('FTD') )) mix.push('반등 경로(FTD·200일선)는 오닐·폴 튜더 존스의 방식으로, 버핏 서한에는 근거가 없습니다 (1987 가격 신호 비판).');
  if (t.sat && $('#b_reason').checked && !isIdx(type)) mix.push('개별·테마는 이유를 적으면 우리 P5를 통과하지만, 버핏은 비전문가에게 지수를 권합니다 (1993).');
  const tu = tally(us), tb = tally(bz);
  $('#buyScore').innerHTML = scoreBox('us', '우리 규칙 통과', tu, '위반 ' + us.filter(x => x.s === 'bad').length + '개') + scoreBox('bz', '버핏 관점 통과', tb, '위반 ' + bz.filter(x => x.s === 'bad').length + '개') + `<div class="score mix"><span>두 판단이 엇갈림</span><b>${mix.length}</b><span>아래 설명</span></div>`;
  const verdict = us.some(x => x.s === 'bad') ? '우리 규칙상 지금은 사지 않습니다.' : '우리 규칙상 살 수 있습니다.';
  $('#buyResult').innerHTML = `<p><b>${esc(verdict)}</b> 버핏 관점은 참고로 따로 표시합니다.</p>`
    + `<div class="col us"><h3>우리 규칙</h3>${us.map(o => row(o.s, o.t, o.d)).join('')}</div>`
    + `<div class="col bz"><h3>버핏 관점</h3>${bz.map(o => row(o.s, o.t, o.d)).join('')}</div>`
    + (mix.length ? `<div class="col"><h3 style="color:var(--warn)">엇갈리는 곳</h3>${mix.map(m => row('warn', m, '')).join('')}</div>` : '');
}

// ---------- 원칙 ----------
const RULES = [
  ['목표 수익률', '연 15%. 나스닥100 비중을 높이는 방향, 레버리지는 쓰지 않음', '15%는 "가능한 결과의 최상단"(1998). 기대수익 ≈ GDP 성장 + 인플레이션 + 배당(1999)', '우리 목표는 버핏이 보는 지수 기대치의 약 2배'],
  ['월급 적립 P2', 'S&P 45%, 나스닥 25~30%는 월말 10개월선 위일 때. 코스피200 20~25%는 고점 대비 −30% 이하일 때. 아니면 현금으로 모았다가 한 번에', '타이밍 없이 오래 나눠 산다(1993, 2013). 들락날락은 실수(2012)', '조건부 적립 vs 무조건 적립. 백테스트상 S&P 차이는 중간값 +0.9%'],
  ['하락장 P3', '1차 코스피 −40%, S&P −20%. 하락 경로 2·3차 코스피 −20/−35%, S&P·나스닥 −10/−20%. 반등 경로 FTD, 200일선', '계속 살 사람에게 하락은 이득(1997). 현금은 탄약(1980)', '방향은 같음. 반등 경로는 버핏에게 근거 없음'],
  ['레버리지 P4·P7', '합계 5% 이하, 정리 조건은 숫자로. 사이클 자산엔 금지', '0%. "no aid from leverage"(1987), "times zero"(2022)', '우리 목표 항목(안 씀)과 P4(5%)도 서로 다름'],
  ['개별·테마·BTC P5', '산 이유 기록, 테마당 10%. BTC 7% 이하 3단계, 2027-12-01 재평가', '비전문가는 저비용 지수 하나(1993, 1996). 비생산 자산은 피함(2011)', 'BTC는 버핏 분류로 금과 같은 비생산 자산'],
  ['자산 배분 P8', '주식 85~90%, 연 1회 비중 되돌리기', '순자산 80% 이상 주식(2021). 90/10 권고(2013). 잘 되는 건 안 판다(1988, 1996)', '연 1회 되돌리기가 "안 판다"와 부딪힘'],
  ['차트·신호', '10개월선, 200일선, FTD, 주봉 10/20/40주선, 매물대', '가격 신호로는 성공 못 함(1987). 예측은 쓸모없는 것보다 나쁨(2022)', '예측 거부는 같음. 가격 신호 사용은 다름'],
  ['이벤트 P6', '실적·FOMC 전에 결과별 행동을 정함', '"Predicting rain doesn\'t count; building arks does"(1981, 2001)', '같은 방향'],
  ['규칙 밖 매매 P9', '하지 않음. 뉴스·지인 말은 정보로만', '"hyperactive market is the pickpocket"(1983). 집 안의 카지노(2023)', '같음'],
  ['비용·세금', '계좌 배치를 세금 기준으로 정함. 보수(TER) 규칙은 없음', '보수 1%가 결과를 절반으로(2018). 세금 이연은 무이자 대출(1989)', '보수 규칙이 우리에게 없음'],
  ['실수 처리', '규칙 변경은 12/31에만', '교정을 미루는 것이 가장 큰 죄(2024). 자책 말고 배워라(2025)', '변경 대기와 위반 정리는 다름'],
  ['성과 평가', '연 15% 달성 여부', '최소 5년(1983), 비교 대상은 S&P', '기간과 비교 대상이 다름'],
];
function renderRules() {
  $('#ruleTable').innerHTML = '<div class="rt"><div class="h">주제</div><div class="h us">우리 판단 (투자 원칙)</div><div class="h bz">버핏 판단 (서한)</div>'
    + RULES.map(([k, u, b, d]) => `<div class="k">${esc(k)}</div><div class="us">${esc(u)}</div><div class="bz">${esc(b)}</div><div class="k" aria-hidden="true"></div><div class="df">차이: ${esc(d)}</div>`).join('') + '</div>';
  $('#trForm').innerHTML = Object.entries(IDX).map(([k, R]) => {
    const T = tr[k] || {};
    return `<fieldset style="border:1px solid var(--line);border-radius:10px;padding:12px"><legend>${esc(R.label)} 1차</legend>
      <label>날짜<input type="date" id="tr_${k}_d" value="${esc(T.date || '')}"></label>
      <label>지수 가격<input type="number" step="0.01" min="0" id="tr_${k}_p" value="${esc(T.price || '')}"></label></fieldset>`;
  }).join('') + '<div class="actions" style="grid-column:1/-1"><button class="primary" id="trSave" type="button">1차 기록 저장</button><span class="msg" id="trMsg" role="status"></span></div>';
  $('#trSave').addEventListener('click', () => {
    for (const k of Object.keys(IDX)) {
      const d = $(`#tr_${k}_d`).value, p = +$(`#tr_${k}_p`).value;
      if (p > 0) tr[k] = {date: d, price: p}; else delete tr[k];
    }
    $('#trMsg').textContent = store.set('sd.tr', tr) ? '저장했습니다. 신호 탭에 2·3차 가격이 표시됩니다.' : '저장하지 못했습니다.';
    renderSignals(); renderBuy();
  });
}

route();
renderPortfolio(); renderRules(); renderBuyPicks(); renderBuy();
loadMarket().then(renderBuyPicks);
}
