// 연속 기록 + 쉬어가기 (앱 화면·3D 골목 같이 씀, 이 기기에만 저장)
// - 하루에 메뉴 정하기·오늘의 투표·가게 VS 투표·먹은 거 인증 중 하나라도 하면 '한 날'
// - 7일 이어질 때마다 쉬어가기 1개 (최대 2개). 하루 이틀 빠지면 앱을 열 때 자동으로 써서 이어 줌
(function () {
  const K_DAYS = 'wmjActDays', K_SH = 'wmjShield';
  const dk = (d) => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  const dayAgo = (i) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i); return dk(d); };
  const read = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? def : v; } catch (e) { return def; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  // 예전 기록(메뉴 정한 날)을 처음 한 번 옮겨 옴
  function days() {
    let d = read(K_DAYS, null);
    if (!Array.isArray(d)) { d = [...new Set(read('wmjAte', []).map((a) => a.d).filter(Boolean))]; write(K_DAYS, d.slice(-400)); }
    return d;
  }
  const shield = () => Object.assign({ n: 0, used: [], got: [] }, read(K_SH, {}));

  function count() {
    const act = new Set(days()), sh = shield(), cov = new Set(sh.used);
    let n = 0;
    for (let i = 0; i < 800; i++) {
      const k = dayAgo(i);
      if (act.has(k)) n++;
      else if (cov.has(k)) continue;
      else if (i === 0) continue;      // 오늘은 아직 안 했어도 어제까지 이어진 걸로
      else break;
    }
    return n;
  }
  // 앱을 열 때: 어제·그제를 비웠으면 쉬어가기를 써서 메움. 돌려주는 값: 쓴 개수
  function heal() {
    const act = new Set(days()), sh = shield(), cov = new Set(sh.used);
    if (act.has(dayAgo(1)) || cov.has(dayAgo(1))) return 0;
    let gap = [];
    for (let i = 1; i <= 3; i++) { const k = dayAgo(i); if (act.has(k) || cov.has(k)) break; gap.push(k); }
    if (gap.length === 3) return 0;          // 너무 오래 비었으면 새로 시작
    const before = (() => { for (let i = gap.length + 1; i < gap.length + 3; i++) { const k = dayAgo(i); if (act.has(k) || cov.has(k)) return true; } return false; })();
    if (!before || gap.length > sh.n) return 0;
    sh.n -= gap.length; sh.used = [...sh.used, ...gap].slice(-60); write(K_SH, sh);
    return gap.length;
  }
  // 오늘 한 일 기록. 돌려주는 값: { n: 연속 일수, first: 오늘 처음인지, gotShield }
  function mark() {
    const k = dayAgo(0), d = days(), first = !d.includes(k);
    if (first) { d.push(k); write(K_DAYS, d.slice(-400)); }
    const n = count(), sh = shield(); let gotShield = false;
    if (n > 0 && n % 7 === 0 && !sh.got.includes(n + ':' + k) && sh.n < 2) { sh.n++; sh.got = [...sh.got, n + ':' + k].slice(-30); write(K_SH, sh); gotShield = true; }
    return { n, first, gotShield };
  }
  const doneToday = () => days().includes(dayAgo(0));
  window.Streak = { count, mark, heal, doneToday, shields: () => shield().n, days };
})();
