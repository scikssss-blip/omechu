// 먹자골목 오늘의 VS: 가게마다 하루 하나, 모두가 같은 투표를 봄 (서버 함수 vs_today / vs_vote)
// 쓰는 곳: 3D 골목(pocha3d.html), 2D 먹자골목(pocha.js). VS.init(supabase 클라이언트)로 시작.
(function () {
  const SHOPS = ['pocha', 'korean', 'japanese', 'chinese', 'western'];
  const NAMES = { pocha: '오메추리 포차', korean: '오메추리 밥상', japanese: '오메추리 스시야', chinese: '오메추리 반점', western: '오메추리 비스트로' };
  let sbc = null, data = null, loading = null, openShop = null, busy = false, timer = null;
  const subs = new Set();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const owner = () => { try { const k = localStorage.getItem('wmjUserKey'), s = localStorage.getItem('wmjOwnerSecret'); return k && s ? { p_user_key: k, p_secret: s } : null; } catch (e) { return null; } };
  const byShop = (id) => (data && data.shops || []).find((x) => x.shop === id) || null;
  const pct = (v) => { const t = v.va + v.vb; return t ? Math.round(v.va / t * 100) : 50; };
  const emit = () => { subs.forEach((f) => { try { f(data); } catch (e) {} }); if (openShop) render(); };

  async function load() {
    if (!sbc) return null;
    if (loading) return loading;
    loading = (async () => {
      try { const o = owner(); const { data: d, error } = await sbc.rpc('vs_today', o || {}); if (!error && d) { data = d; emit(); } } catch (e) {}
      loading = null; return data;
    })();
    return loading;
  }
  // poll=false: 홈처럼 한 번만 불러오면 되는 곳 (골목·투표 창에서는 30초마다 새로고침)
  function init(client, opts) {
    const poll = !(opts && opts.poll === false);
    if (!sbc && client) { sbc = client; css(); load(); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && timer) load(); }); }
    if (poll && sbc && !timer) timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30000);
  }

  async function vote(shop, choice) {
    const o = owner(), v = byShop(shop); if (!sbc || !v || v.my || busy) return;
    if (!o) { say('앱 첫 화면을 한 번 열고 다시 와 주세요'); return; }
    busy = true; v.my = choice; if (choice === 'A') v.va++; else v.vb++; emit();   // 먼저 화면에 반영
    try {
      const { data: r } = await sbc.rpc('vs_vote', { p_shop: shop, p_choice: choice, ...o });
      if (r && r.ok) { v.my = r.my; v.va = r.va; v.vb = r.vb;
        // 연속 기록 (streak.js가 있을 때)
        try { if (window.Streak) { const st = Streak.mark(); if (st.gotShield) say(`${st.n}일 연속! 쉬어가기 1개를 받았어요 🧊`); else if (st.first && st.n >= 2) say(`투표 완료 · ${st.n}일 연속 🔥`); } } catch (e) {} }
      else { v.my = null; if (choice === 'A') v.va--; else v.vb--; say(r && r.reason === 'auth' ? '앱 첫 화면을 한 번 열고 다시 와 주세요' : '투표가 바뀌었어요. 다시 열어 주세요'); load(); }
    } catch (e) { v.my = null; if (choice === 'A') v.va--; else v.vb--; say('연결이 불안정해요. 잠시 뒤 다시 해 주세요'); }
    busy = false; emit();
  }

  function say(m) { if (typeof window.showToast === 'function') window.showToast(m); else if (typeof window.__vsToast === 'function') window.__vsToast(m); }
  const OPT_IMG = { '부먹': '/images/탕수육.webp', '찍먹': '/images/찍먹.webp', '팥붕': '/images/팥붕.webp', '슈붕': '/images/슈붕.webp' }; // 메뉴 이름이 아닌 선택지의 사진
  const img = (n) => { if (OPT_IMG[n]) return OPT_IMG[n]; try { if (typeof window.getMenuImg === 'function') { const u = window.getMenuImg(n); if (u) return u; } const db = window.menuDB || []; const m = db.find((x) => x.name === n && x.img) || db.find((x) => x.img && n.length >= 2 && x.name.startsWith(n)); return m && m.img || null; } catch (e) { return null; } };
  const emo = (n) => { const db = window.menuDB || []; const m = db.find((x) => x.name === n) || db.find((x) => n.length >= 2 && x.name.startsWith(n)); return m ? m.emoji : '🍽️'; };

  // ── 투표 창 ──
  function open(shop) { if (!SHOPS.includes(shop)) return; if (!timer && sbc) init(null); openShop = shop; ensure(); document.getElementById('vs-sheet').style.display = 'flex'; render(); load(); }
  function close() { openShop = null; const el = document.getElementById('vs-sheet'); if (el) el.style.display = 'none'; }
  function ensure() {
    if (document.getElementById('vs-sheet')) return;
    const el = document.createElement('div'); el.id = 'vs-sheet'; el.className = 'vs-sheet';
    el.innerHTML = '<div class="vs-box" id="vs-box"></div>';
    el.onclick = (e) => { if (e.target === el) close(); };
    document.body.appendChild(el);
  }
  function render() {
    const box = document.getElementById('vs-box'); if (!box || !openShop) return;
    const v = byShop(openShop);
    if (!v) { box.innerHTML = `<div class="vs-h"><b>${esc(NAMES[openShop])}</b><span>오늘의 VS</span></div><div class="vs-empty">${data ? '오늘 주제를 준비 중이에요' : '불러오는 중…'}</div><button class="vs-x" data-x>닫기</button>`; box.querySelector('[data-x]').onclick = close; return; }
    const t = v.va + v.vb, pa = pct(v), pb = 100 - pa, done = !!v.my;
    const side = (k, name, p, n) => { const u = img(name), mine = v.my === k;
      return `<button class="vs-opt ${mine ? 'mine' : ''}" data-c="${k}" ${done ? 'disabled' : ''}>${u ? `<img src="${esc(u)}" alt="">` : `<span class="vs-em">${emo(name)}</span>`}<b>${esc(name)}${mine ? ' ✓' : ''}</b>${done ? `<span class="vs-p">${p}%<small>${n}표</small></span>` : ''}</button>`; };
    const y = v.y && (v.y.va + v.y.vb) ? (() => { const yt = v.y.va + v.y.vb, ya = Math.round(v.y.va / yt * 100), win = v.y.va === v.y.vb ? null : v.y.va > v.y.vb ? v.y.a : v.y.b;
      return `<div class="vs-y">어제 ${esc(v.y.a)} vs ${esc(v.y.b)} · ${win ? `${esc(win)} 승 (${Math.max(ya, 100 - ya)}%)` : '무승부'}</div>`; })() : '';
    box.innerHTML = `<div class="vs-h"><b>${esc(NAMES[openShop])}</b><span>오늘의 VS</span></div>
      ${v.hint ? `<div class="vs-q">${esc(v.hint)}</div>` : ''}
      <div class="vs-row">${side('A', v.a, pa, v.va)}<span class="vs-vs">VS</span>${side('B', v.b, pb, v.vb)}</div>
      ${done ? `<div class="vs-bar"><i style="width:${pa}%"></i></div>` : '<div style="height:14px"></div>'}
      <div class="vs-foot">${done ? `지금까지 ${t}명 참여` : t ? `${t}명이 골랐어요 · 고르면 결과가 보여요` : '첫 표를 던져 보세요'}</div>
      ${y}<div class="vs-note">가게마다 하루 한 번, 바꿀 수 없어요 · 자정에 새 주제</div>
      <button class="vs-x" data-x>닫기</button>`;
    box.querySelectorAll('[data-c]').forEach((b) => b.onclick = () => vote(openShop, b.dataset.c));
    box.querySelector('[data-x]').onclick = close;
  }

  // ── 골목 표시용 ──
  // 간판 위 득표 게이지 (A 비율 막대)
  function gaugeHTML(shop) {
    const v = byShop(shop); if (!v) return '';
    const t = v.va + v.vb, pa = pct(v);
    return `<div class="vs-g-t"><span>${esc(v.a)}</span><em>VS</em><span>${esc(v.b)}</span></div><div class="vs-g-bar ${t ? '' : 'zero'}"><i style="width:${pa}%"></i></div><div class="vs-g-n">${v.my ? '투표 완료' : t ? `${t}표 · 눌러서 투표` : '눌러서 첫 표'}</div>`;
  }
  // 골목 입구 전광판: 오늘 가장 뜨거운 가게 + 총 투표 수
  function board() {
    const list = (data && data.shops) || []; if (!list.length) return null;
    const total = list.reduce((s, v) => s + v.va + v.vb, 0);
    const hot = list.slice().sort((a, b) => (b.va + b.vb) - (a.va + a.vb))[0];
    return { total, hot: hot && hot.va + hot.vb ? hot.shop : null, hotName: hot ? NAMES[hot.shop] : '', hotVs: hot ? `${hot.a} vs ${hot.b}` : '', left: list.filter((v) => !v.my).length };
  }

  function css() {
    if (document.getElementById('vs-css')) return;
    const s = document.createElement('style'); s.id = 'vs-css';
    s.textContent = `
.vs-sheet{position:fixed;inset:0;background:#000a;z-index:9000;display:none;align-items:flex-end;justify-content:center}
.vs-box{background:#1b1529;color:#fff;width:100%;max-width:480px;border-radius:16px 16px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom));box-sizing:border-box;font-family:inherit}
.vs-h{display:flex;align-items:baseline;gap:8px;margin-bottom:10px}.vs-h b{font-size:16px}.vs-h span{font-size:12px;color:#ffc27a;font-weight:700}
.vs-q{font-size:19px;font-weight:800;line-height:1.35;margin:4px 0 14px;word-break:keep-all}
.vs-row{display:flex;gap:8px;align-items:stretch}.vs-vs{align-self:center;font-weight:800;color:#ffc27a;font-size:13px}
.vs-opt{flex:1;min-width:0;background:#2a2240;border:2px solid #4a4063;border-radius:8px;color:#fff;padding:0 0 10px;overflow:hidden;font:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:4px}
.vs-opt img,.vs-opt .vs-em{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;background:#120e1e}.vs-opt .vs-em{font-size:40px;line-height:1;display:flex;align-items:center;justify-content:center;aspect-ratio:16/9}
.vs-opt b{font-size:15px;padding:0 6px}.vs-opt.mine{border-color:#ff7a1a;background:#3a2616}.vs-opt:disabled{cursor:default}
.vs-p{font-size:20px;font-weight:800;color:#ffc27a}.vs-p small{font-size:11px;color:#cfc6e6;font-weight:400;margin-left:4px}
.vs-bar{height:8px;border-radius:4px;background:#5a6fb0;margin:12px 0 6px;overflow:hidden}.vs-bar i{display:block;height:100%;background:#ff7a1a}
.vs-foot{font-size:12px;color:#cfc6e6;text-align:center}.vs-y{font-size:12px;color:#cfc6e6;text-align:center;margin-top:8px}
.vs-note{font-size:11px;color:#8f86a8;text-align:center;margin-top:10px}.vs-empty{padding:30px 0;text-align:center;color:#cfc6e6;font-size:13px}
.vs-x{width:100%;margin-top:12px;background:#241d36;color:#fff;border:1px solid #4a4063;border-radius:8px;padding:11px;font:inherit;font-size:14px;cursor:pointer}
.vs-g{position:fixed;left:0;top:0;transform:translate(-50%,-100%);background:#120e1ee0;border:1px solid #ffffff30;border-radius:8px;padding:5px 8px 5px;min-width:112px;max-width:150px;color:#fff;font-size:11.5px;z-index:2;cursor:pointer;box-shadow:0 3px 10px #0007}
.vs-g-t{display:flex;align-items:center;justify-content:space-between;gap:4px;font-weight:700}.vs-g-t span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:58px}.vs-g-t em{font-style:normal;color:#ffc27a;font-size:10px}
.vs-g-bar{height:5px;border-radius:3px;background:#5a6fb0;margin:4px 0 3px;overflow:hidden}.vs-g-bar i{display:block;height:100%;background:#ff7a1a}.vs-g-bar.zero{background:#4a4063}.vs-g-bar.zero i{background:#6a6083}
.vs-g-n{font-size:10px;color:#cfc6e6;text-align:center}`;
    document.head.appendChild(s);
  }

  window.VS = { init, load, open, close, vote, gaugeHTML, board, get data() { return data; }, on: (f) => subs.add(f), byShop, NAMES, SHOPS };
})();
