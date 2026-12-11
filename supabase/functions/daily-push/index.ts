// 점심·저녁 알림 보내기 (pg_cron이 하루 두 번 부름, 올린 이름은 rapid-action)
// 필요한 비밀값(Supabase > Edge Functions > Secrets): VAPID_PUBLIC, VAPID_PRIVATE, CRON_SECRET
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 Supabase가 자동으로 넣어 줌
// - 점심: 오늘의 밸런스게임 질문으로 ("금요일 밤, 배달 앱 켠 당신의 선택은? 치킨 vs 피자, 눌러서 한 표")
// - 저녁: 오늘 가장 뜨거운 가게 VS 현황 ("반점 VS 박빙이에요"), 3표 안 되면 오늘의 밸런스게임 결과
// - 일요일 저녁(weekly): 이번 주 입맛 리포트
// - 7일 넘게 안 온 사람: 위 대신 '다시 오세요' 알림을 2주에 한 번만, 21일 넘으면 그것만 보냄
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

// index.html 의 FOOD_QUESTIONS 와 같은 순서·내용이어야 함 (질문을 바꾸면 여기도 같이)
const QS: [string, string[], string[]][] = [["금요일 밤, 배달 앱 켠 당신의 선택은?",["치킨","피자"],["후라이드 치킨","피자"]],["중국집 전화 걸기 직전, 당신은?",["짜장면","짬뽕"],["짜장면","짬뽕"]],["혼자 시켜도 눈치 안 보이는 건?",["치킨","족발/보쌈"],["후라이드 치킨","족발"]],["어제 과음한 아침, 당신을 살릴 건?",["해장국","라면"],["해장국","라면"]],["떡볶이 시킬 때 순대, 당신은?",["필수지!","떡볶이만으로 충분"],["순대","떡볶이"]],["밤 11시, 참을 수 없는 쪽은?",["치킨","라면"],["후라이드 치킨","라면"]],["썸 타는 사람과 첫 식사, 어디로?",["분위기 좋은 양식","부담없는 한식"],["까르보나라","비빔밥"]],["창밖에 비가 오면 생각나는 건?",["파전","칼국수"],["해물파전","칼국수"]],["평생 하나만 끓여 먹어야 한다면?",["김치찌개","된장찌개"],["김치찌개","된장찌개"]],["회식 2차, 당신이 고른다면?",["족발","치킨"],["족발","후라이드 치킨"]],["분식집에서 딱 하나만 시킬 수 있다면?",["떡볶이","김밥"],["떡볶이","김밥"]],["고기가 당기는 날, 당신의 선택은?",["삼겹살","제육볶음"],["삼겹살","제육볶음"]],["짜장면 옆에 하나만 더 시킨다면?",["탕수육","마파두부"],["탕수육","마파두부"]],["든든하게 먹어야 버티는 날엔?",["국밥","비빔밥"],["콩나물국밥","비빔밥"]],["면 당기는 날, 국물파? 크림파?",["라면","까르보나라"],["라면","까르보나라"]],["일식집 들어가자마자 손이 가는 건?",["초밥","연어덮밥"],["초밥","연어덮밥(사케동)"]],["버거집 키오스크 앞, 당신의 근본 버거는?",["불고기버거","치킨버거"],["불고기버거","치킨버거"]],["냉장고 털어 볶음밥 할 때, 당신은?",["김치볶음밥","계란볶음밥"],["김치볶음밥","계란볶음밥"]],["명절에 하나만 해 먹는다면?",["갈비찜","닭볶음탕"],["갈비찜","닭볶음탕"]],["추운 날 퇴근길, 끓이고 싶은 찌개는?",["부대찌개","순두부찌개"],["부대찌개","순두부찌개"]]];
const DINNER = ['삼겹살', '치킨', '부대찌개', '닭갈비', '떡볶이', '족발', '감자탕', '초밥', '파스타', '마라탕'];
const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];
const DAY = 864e5;

Deno.serve(async (req) => {
  if (req.headers.get('x-cron-secret') !== Deno.env.get('CRON_SECRET')) return new Response('no', { status: 401 });
  const { slot } = await req.json().catch(() => ({ slot: '' }));
  if (slot !== 'lunch' && slot !== 'dinner' && slot !== 'weekly') return new Response('bad slot', { status: 400 });

  webpush.setVapidDetails('mailto:aihana.maker@gmail.com', Deno.env.get('VAPID_PUBLIC')!, Deno.env.get('VAPID_PRIVATE')!);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  // 주간 리포트는 점심·저녁 중 하나라도 켠 사람 모두에게
  const q0 = sb.from('push_subs').select('endpoint,p256dh,auth,last_seen,nudged_at');
  const { data: subs, error } = await (slot === 'weekly' ? q0.overlaps('slots', ['lunch', 'dinner']) : q0.contains('slots', [slot])).limit(5000);
  if (error) return new Response(error.message, { status: 500 });

  // 한국 날짜로 오늘의 질문 (앱과 같은 계산)
  const k = new Date(Date.now() + 9 * 3600e3);
  const y = k.getUTCFullYear(), m = k.getUTCMonth() + 1, d = k.getUTCDate();
  const [q, opts, menus] = QS[(y * 10000 + m * 100 + d) % QS.length];
  let normal;
  if (slot === 'lunch') {
    normal = { title: '오늘의 밸런스게임 열렸어요', body: q.includes(' vs ') ? `${q} 눌러서 한 표` : `${q} ${opts[0]} vs ${opts[1]}, 눌러서 한 표`, url: '/?from=push' };
  } else if (slot === 'weekly') {
    normal = { title: '이번 주 입맛 리포트가 나왔어요', body: '대세파인지 마이웨이파인지, 이번 주 최애 메뉴 묶음까지 정리했어요', url: '/?report=week' };
  } else {
    // 저녁: 오늘 가장 뜨거운 가게 VS 현황 (3표 이상일 때), 아니면 오늘의 밸런스게임 결과
    let vsMsg = null;
    try {
      const { data: vt } = await sb.rpc('vs_today');
      const NM: Record<string, string> = { pocha: '포차', korean: '밥상', japanese: '스시야', chinese: '반점', western: '비스트로' };
      const hot = ((vt && vt.shops) || []).slice().sort((a: any, b: any) => (b.va + b.vb) - (a.va + a.vb))[0];
      if (hot && hot.va + hot.vb >= 3) {
        const t = hot.va + hot.vb, pa = Math.round(hot.va / t * 100), lead = hot.va >= hot.vb ? hot.a : hot.b, lp = Math.max(pa, 100 - pa);
        vsMsg = lp <= 55
          ? { title: `${NM[hot.shop]} VS 박빙이에요`, body: `${hot.a} vs ${hot.b}, 지금 ${pa}:${100 - pa}. 당신의 한 표가 갈라요`, url: `/?from=push&vs=${hot.shop}` }
          : { title: '저녁 뭐 먹지?', body: `오늘 ${NM[hot.shop]} VS는 ${lead} 쪽이 ${lp}%로 앞서요. 저녁은 ${lead} 어때요?`, url: `/?from=push&vs=${hot.shop}` };
      }
    } catch (e) {}
    if (vsMsg) normal = vsMsg; else {
    const { data: votes } = await sb.from('daily_q_votes').select('opt_idx').eq('date_key', `wmjDailyQ_${y}_${m}_${d}`);
    const c = [0, 0]; (votes ?? []).forEach((v: { opt_idx: number }) => { if (v.opt_idx === 0 || v.opt_idx === 1) c[v.opt_idx]++; });
    const tot = c[0] + c[1];
    if (tot >= 3) {
      const w = c[0] >= c[1] ? 0 : 1, pct = Math.round(c[w] / tot * 100);
      normal = { title: '저녁 뭐 먹지?', body: `오늘 밸런스게임 1등은 ${opts[w]} (${pct}%). 저녁은 ${menus[w]} 어때요?`, url: '/?from=push' };
    } else normal = { title: '저녁 뭐 먹지?', body: `오늘은 ${pick(DINNER)} 어때요? 눌러서 3개 골라 받기`, url: '/?from=push' };
    }
  }
  const nudge = { title: '추리가 기다리고 있어요', body: '그동안 새 메뉴랑 투표가 생겼어요. 오늘 메뉴는 추리한테 맡겨요', url: '/?from=push_back' };

  const now = Date.now();
  let sent = 0, gone = 0, nudged = 0, skipped = 0;
  for (const s of subs ?? []) {
    const away = now - new Date(s.last_seen || now).getTime();
    const lastNudge = s.nudged_at ? now - new Date(s.nudged_at).getTime() : Infinity;
    let msg = normal, isNudge = false;
    if (away > 7 * DAY) {
      if (slot === 'lunch' && lastNudge > 14 * DAY) { msg = nudge; isNudge = true; }
      else if (slot === 'weekly') { skipped++; continue; }
      else if (away > 21 * DAY) { skipped++; continue; }   // 오래 안 온 사람에겐 매일 알림을 그만 보냄
    }
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 3600 });
      sent++;
      if (isNudge) { nudged++; await sb.from('push_subs').update({ nudged_at: new Date().toISOString() }).eq('endpoint', s.endpoint); }
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { await sb.from('push_subs').delete().eq('endpoint', s.endpoint); gone++; }   // 앱 지웠거나 알림 끈 주소
    }
  }
  // 운영자 기기에만: 오늘의 VS 주제 재고 부족·소진 알림 (점심 때 한 번)
  let admin = 0;
  if (slot === 'lunch') {
    const { data: al } = await sb.from('vs_alerts').select('id,shop_type,kind,msg').eq('notified', false).limit(20);
    if (al && al.length) {
      const NM: Record<string, string> = { pocha: '포차', korean: '밥상', japanese: '스시야', chinese: '반점', western: '비스트로' };
      const body = al.map((a: { shop_type: string; msg: string }) => `${NM[a.shop_type] || a.shop_type}: ${a.msg}`).join(' · ').slice(0, 180);
      const { data: ads } = await sb.from('push_subs').select('endpoint,p256dh,auth').eq('is_admin', true).limit(5);
      for (const s of ads ?? []) { try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: '오늘의 VS 주제를 채워 주세요', body, url: '/admin.html' }), { TTL: 86400 }); admin++; } catch (e) {} }
      if (admin) await sb.from('vs_alerts').update({ notified: true }).in('id', al.map((a: { id: number }) => a.id));
    }
  }
  return new Response(JSON.stringify({ slot, sent, nudged, skipped, gone, admin }), { headers: { 'Content-Type': 'application/json' } });
});
