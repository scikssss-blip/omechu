// 오메추리 AI 기능 서버 (Gemini)
//  - yt_recipe : 유튜브 링크 → 재료·양·조리 순서 (같은 영상은 저장해 두고 다시 씀)
//  - owner     : 먹자골목 사장님(추리)과 짧은 대화, 메뉴 추천
//  - vs_drafts : 운영자 화면에서 오늘의 VS 주제 초안 만들기 (운영자 비밀번호 필요)
// 필요한 비밀값(Supabase > Edge Functions > Secrets): GEMINI_API_KEY  (선택: GEMINI_MODEL)
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 Supabase가 자동으로 넣어 줌
// 배포할 때 'Verify JWT' 는 끔 (앱이 익명 키로 부름. 대신 user_key+secret 으로 확인)
import { createClient } from 'npm:@supabase/supabase-js@2';

const MODEL = Deno.env.get('GEMINI_MODEL') || 'gemini-flash-latest';
const LIMIT = { yt_recipe: 10, owner: 40, talk: 30 }; // 사람당 하루 횟수
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// 모델이 붐비면(503·429) 잠깐 쉬고 다시, 그래도 안 되면 다른 모델로
const FALLBACK = [MODEL, 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-flash-lite-latest'];
// quick=true: 생각(thinking) 없이 바로 답 → 짧은 답이 빠르고 잘리지 않음. 모델이 이 옵션을 거절하면 빼고 다시
async function gemini(parts: unknown[], jsonOut: boolean, maxTokens = 2048, lowRes = false, quick = false, budget = 0) {
  const errs: string[] = [];
  // 짧은 답은 전체 24초 안에 끝냄 (앱은 26초 뒤 규칙 추천으로 넘어감). 한 모델이 12초 넘게 붙잡으면 다음 모델로
  // 서버 한 번 실행은 150초에서 끊김 → 긴 작업도 budget(기본 100초) 안에서 끝냄
  const until = Date.now() + (budget || (quick ? 24000 : 100000));
  for (const model of [...new Set(FALLBACK)]) {
    if (Date.now() > until - 1500) break;
    let think = quick;
    for (let attempt = 0; attempt < 3; attempt++) {
      let r: Response;
      try {
        r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        signal: AbortSignal.timeout(Math.max(1000, Math.min(until - Date.now(), quick ? 12000 : 90000))),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': Deno.env.get('GEMINI_API_KEY')! },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: jsonOut ? 0.2 : 0.8, maxOutputTokens: maxTokens, ...(jsonOut ? { responseMimeType: 'application/json' } : {}), ...(lowRes ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}), ...(think ? { thinkingConfig: { thinkingBudget: 0 } } : {}) } }),
        });
      } catch (e) { errs.push(`${model} timeout ${String(e).slice(0, 60)}`); break; }
      if (r.ok) {
        const d = await r.json();
        return (d.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || '').join('');
      }
      const et = (await r.text()).replace(/\s+/g, ' ');
      errs.push(`${model} ${r.status} ` + et.slice(0, 160));
      if (r.status === 400 && think && /thinking/i.test(et)) { think = false; continue; }
      if (r.status === 503 || r.status === 429 || r.status >= 500) { await new Promise((res) => setTimeout(res, 1200)); continue; }
      break; // 404(모델 없음)·400 등은 다음 모델로
    }
  }
  throw new Error('gemini ' + errs.join(' | '));
}

// 문장 뜻을 숫자 768개로 (비슷한 문장 찾기용). 실패하면 null
async function embed(text: string): Promise<number[] | null> {
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent', {
      method: 'POST', signal: AbortSignal.timeout(6000),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': Deno.env.get('GEMINI_API_KEY')! },
      body: JSON.stringify({ content: { parts: [{ text }] }, taskType: 'SEMANTIC_SIMILARITY', outputDimensionality: 768 }),
    });
    if (!r.ok) return null;
    const d = await r.json(); const v = d.embedding?.values;
    return Array.isArray(v) && v.length === 768 ? v : null;
  } catch { return null; }
}

function ytId(u: string) {
  const m = String(u || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

// 영상 설명란 (YouTube Data API가 켜져 있을 때만. 키는 YT_API_KEY, 없으면 GEMINI_API_KEY로 시도)
async function ytInfo(id: string): Promise<{ title: string; channel: string; channelId: string; desc: string; secs: number; gone?: boolean } | null> {
  const key = Deno.env.get('YT_API_KEY') || Deno.env.get('GEMINI_API_KEY');
  try {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${id}&key=${key}`);
    if (!r.ok) return null;
    const d = await r.json(); const sn = d.items?.[0]?.snippet; if (!sn) return Array.isArray(d.items) ? { gone: true } as any : null;
    return { title: String(sn.title || ''), channel: String(sn.channelTitle || ''), channelId: String(sn.channelId || ''), desc: String(sn.description || '').slice(0, 5000), secs: isoSecs(d.items[0].contentDetails?.duration) };
  } catch { return null; }
}
// PT1M30S → 90
const isoSecs = (t: string) => { const m = String(t || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/); return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0; };
// 조리 순서도 적혀 있는지 (재료만 있으면 글 정리는 건너뛰고 바로 영상 보기 → 20초쯤 절약)
const hasSteps = (t: string) => (String(t || '').match(/(넣|볶|끓|썰|섞|부어|부으|익혀|졸여|데쳐|무쳐|구워|굽)/g) || []).length >= 3;
const looksLikeRecipe = (t: string) => (t.match(/(큰술|작은술|컵|스푼|티스푼|\d+\s?(g|ml|개|장|쪽|줌|T|t)(?![A-Za-z])|재료)/g) || []).length >= 4;

const RECIPE_PROMPT = `이 요리 영상을 보고 레시피를 정리해 줘. 한국어로, 아래 JSON 형식만 출력해.
{"ok":true,"title":"요리 이름(짧게)","emoji":"요리에 맞는 이모지 1개","servings":영상 기준 인분 숫자,
 "ingredients":[["재료 이름","양(예: 1큰술, 200g, 1/2개, 약간)"]],
 "water":"물이 들어가면 총량(예: 2컵, 400ml), 없으면 빈 문자열",
 "steps":["한 줄에 한 단계, 시간이나 불 세기가 나오면 꼭 적기 (예: 중불에서 5분 끓인다)"],
 "guess":["영상에서 양을 정확히 말하지 않아 추정한 재료 이름들"]}
규칙: 재료 이름은 마트에서 찾는 이름으로(예: '다진마늘','대파'). 1큰술=15ml, 1작은술=5ml, 1컵=200ml 기준. 단계는 12개 이하.
요리 영상이 아니거나 레시피를 알 수 없으면 {"ok":false,"reason":"이유"} 만 출력.`;

// 저장본 갱신: 영상이 그대로면 채널명 새로 받아 날짜 갱신(레시피 유지), 없어졌으면 삭제. 유튜브 응답 실패면 null
async function refreshRow(sb: any, id: string, data: any): Promise<any | 'gone' | null> {
  const info = await ytInfo(id);
  if (!info) return null;
  if (info.gone) { await sb.from('ai_recipes').delete().eq('video_id', id); return 'gone'; }
  const nd = { ...data, channel: info.channel.slice(0, 40) };
  await sb.from('ai_recipes').update({ data: nd, created_at: new Date().toISOString() }).eq('video_id', id);
  return nd;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, reason: 'method' }, 405);
  const body = await req.json().catch(() => ({}));
  const { action, user_key, secret } = body || {};
  if (!['yt_recipe', 'owner', 'talk', 'yt_refresh', 'vs_drafts'].includes(action)) return json({ ok: false, reason: 'action' }, 400);
  if (!Deno.env.get('GEMINI_API_KEY')) return json({ ok: false, reason: '아직 준비 중이에요' }, 503);

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  // 하루 한 번(예약 작업): 25일 넘은 저장본의 영상 정보를 새로 받아 갱신 → 레시피는 계속 유지. 영상이 지워졌거나 비공개면 저장본 삭제
  if (action === 'yt_refresh') {
    const cs = Deno.env.get('CRON_SECRET');
    if (!cs || req.headers.get('x-cron-secret') !== cs) return json({ ok: false }, 401);
    const { data: old } = await sb.from('ai_recipes').select('video_id,data').lt('created_at', new Date(Date.now() - 25 * 864e5).toISOString()).order('created_at').limit(60);
    let fresh = 0, gone = 0;
    for (const row of old || []) {
      const r = await refreshRow(sb, row.video_id, row.data);
      if (r === 'gone') gone++; else if (r) fresh++;
    }
    return json({ ok: true, checked: (old || []).length, fresh, gone });
  }
  // 운영자 화면: 오늘의 VS 주제 초안 만들기 (운영자 비밀번호 확인 → draft로 저장, 승인은 운영자가)
  if (action === 'vs_drafts') {
    const pass = String(body.pass || '');
    const { data: okAdmin } = await sb.rpc('admin_login', { p_pass: pass });
    if (okAdmin !== true) return json({ ok: false, reason: '비밀번호가 맞지 않아요' }, 401);
    const SHOP = { pocha: '포장마차(술·안주·야식)', korean: '한식집', japanese: '일식집', chinese: '중식집', western: '양식집(파스타·피자·스테이크·버거)' } as Record<string, string>;
    const shops = Object.keys(SHOP).includes(body.shop) ? [body.shop] : Object.keys(SHOP);
    const n = Math.min(10, Math.max(1, +body.n || 5));
    const { data: recent } = await sb.from('vs_pool').select('shop_type,option_a,option_b').neq('status', 'rejected').order('id', { ascending: false }).limit(400);
    const k = new Date(Date.now() + 9 * 3600e3), month = k.getUTCMonth() + 1;
    const prompt = `메뉴 추천 앱 '오메추리' 먹자골목의 가게별 '오늘의 VS 투표' 주제를 만들어 줘. 가게마다 ${n}개씩.
가게: ${shops.map((s) => `${s}=${SHOP[s]}`).join(', ')}
규칙:
- A와 B는 그 가게 컨셉에 맞는 메뉴·술·취향(예: 부먹/찍먹). 각각 8자 이내.
- hint는 30자 이내 한 줄. 음식을 설명하지 말고, 사용자가 자기 상황에 대입해 고민하게 만드는 질문이나 상황. 유형: 상황형("새벽 1시 야식, 배달 앱 켠 당신의 선택은?"), 정체성형("당신의 근본 술은?"), 가정형("평생 하나만 먹어야 한다면?"), 선언형("인류의 영원한 숙제").
- 한쪽을 깎아내리지 말 것. 정치·특정 집단 비하 금지.
- 지금은 ${month}월. 계절·날씨를 반영해도 좋음.
- 이미 있는 주제와 겹치지 말 것: ${(recent || []).map((r) => `${r.option_a}/${r.option_b}`).join(', ')}
JSON만 출력: {"items":[{"shop":"pocha","a":"","b":"","hint":""}]}`;
    let items: any[] = [];
    try { const raw = await gemini([{ text: prompt }], true, 4096, false, true, 40000); items = (JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '')).items || []); }
    catch (e) { return json({ ok: false, reason: 'AI가 지금 붐벼요. 잠시 후 다시 해 주세요', detail: String(e).slice(0, 300) }, 503); }
    const have = new Set((recent || []).map((r) => `${r.shop_type}|${r.option_a}|${r.option_b}`));
    const rows = items.filter((x) => shops.includes(x?.shop) && x.a && x.b).map((x) => ({ shop_type: x.shop, option_a: String(x.a).trim().slice(0, 12), option_b: String(x.b).trim().slice(0, 12), hint: String(x.hint || '').trim().slice(0, 40), status: 'draft' }))
      .filter((r) => !have.has(`${r.shop_type}|${r.option_a}|${r.option_b}`));
    if (rows.length) await sb.from('vs_pool').insert(rows);
    return json({ ok: true, added: rows.length });
  }
  const { data: okUser } = await sb.rpc('_owner_ok', { p_user_key: user_key, p_secret: secret });
  if (!okUser) return json({ ok: false, reason: '사용자 확인이 안 돼요' }, 401);

  try {
    if (action === 'yt_recipe') {
      const id = ytId(body.url);
      if (!id) return json({ ok: false, reason: '유튜브 영상 주소가 아니에요' }, 400);
      // 유튜브 정책: 영상 정보(제목·채널명 등)는 30일 안에 새로 받아야 함 → 오래된 저장본은 정보만 새로 받아 갱신하고 그대로 씀
      const { data: cached } = await sb.from('ai_recipes').select('data,created_at').eq('video_id', id).maybeSingle();
      if (cached?.data) {
        if (Date.now() - new Date(cached.created_at).getTime() < 25 * 864e5) return json({ ok: true, cached: true, video_id: id, recipe: cached.data });
        const r = await refreshRow(sb, id, cached.data);
        if (r === 'gone') return json({ ok: false, gone: true, reason: '원본 영상이 지워졌거나 비공개로 바뀌었어요' }, 404);
        if (r) return json({ ok: true, cached: true, video_id: id, recipe: r });
        return json({ ok: true, cached: true, video_id: id, recipe: cached.data }); // 유튜브 응답이 잠깐 실패하면 이번엔 그대로 (다음에 갱신)
      }
      const { data: allowed } = await sb.rpc('ai_take', { p_user_key: user_key, p_kind: 'yt_recipe', p_limit: LIMIT.yt_recipe });
      if (!allowed) return json({ ok: false, reason: `오늘은 ${LIMIT.yt_recipe}번까지 가져올 수 있어요. 내일 다시 해 주세요` }, 429);
      // ① 설명란에 재료가 적혀 있으면 글만 읽고 끝 (몇 초) ② 없으면 영상을 2초에 1장, 저화질로 봄
      const info = await ytInfo(id);
      if (info?.gone) return json({ ok: false, gone: true, reason: '지워졌거나 비공개인 영상이에요' }, 404);
      // 긴 영상·쇼츠 모두 설명란만 봄. 설명란에 재료와 조리 순서가 다 있으면 글만 정리, 아니면 영상을 보고 정리(설명란 재료 양은 참고)
      const descOk = !!info && looksLikeRecipe(info.desc);
      const t0 = Date.now();
      console.log('yt', id, JSON.stringify({ info: !!info, secs: info?.secs, descOk, steps: descOk && hasSteps(info!.desc) }));
      const src = descOk && hasSteps(info!.desc) ? `영상 설명란:\n${info!.desc}` : '';
      let out = '', via = 'video';
      if (src) {
        try {
          out = await gemini([{ text: `영상 제목: ${info!.title}\n채널: ${info!.channel}\n${src}\n\n위 글만 보고 정리해. 조리 순서가 없으면 재료만 채우고 steps는 빈 배열로 둬.\n` + RECIPE_PROMPT }], true, 4096, false, true, 35000); // 글 정리는 생각 없이 바로 (빠름)
          const t = JSON.parse(out); if (t?.ok && t.ingredients?.length >= 3 && t.steps?.length >= 3) via = 'desc'; else out = '';
        } catch { out = ''; }
      }
      const hint = (info?.desc || '').slice(0, 2500);
      if (!out) console.log('yt video path', id, 'after', Date.now() - t0);
      if (!out) out = await gemini([{ file_data: { file_uri: `https://www.youtube.com/watch?v=${id}` }, video_metadata: { fps: 0.5 } }, { text: (hint ? `참고용 영상 설명란(재료 양이 적혀 있으면 이걸 우선):\n${hint}\n\n` : '') + RECIPE_PROMPT }], true, 4096, true, false, Math.max(20000, 125000 - (Date.now() - t0)));
      let recipe; try { recipe = JSON.parse(out); } catch { return json({ ok: false, reason: '영상을 정리하지 못했어요. 다시 시도해 주세요' }, 502); }
      if (!recipe?.ok || !Array.isArray(recipe.ingredients) || !Array.isArray(recipe.steps) || !recipe.steps.length) return json({ ok: false, reason: recipe?.reason || '이 영상에서는 레시피를 찾지 못했어요' }, 422);
      recipe.ingredients = recipe.ingredients.filter((x: unknown) => Array.isArray(x) && x[0]).slice(0, 30).map((x: string[]) => [String(x[0]).slice(0, 20), String(x[1] || '').slice(0, 20)]);
      recipe.steps = recipe.steps.slice(0, 14).map((x: string) => String(x).slice(0, 160));
      recipe.title = String(recipe.title || '유튜브 레시피').slice(0, 24);
      recipe.via = via; if (info?.channel) recipe.channel = info.channel.slice(0, 40);
      await sb.from('ai_recipes').upsert({ video_id: id, data: recipe, created_at: new Date().toISOString() });
      return json({ ok: true, video_id: id, recipe });
    }

    if (action === 'talk') {
      const text = String(body.text || '').slice(0, 80).trim();
      const tags = (Array.isArray(body.tags) ? body.tags : []).slice(0, 120).map((t: unknown) => String(t).slice(0, 24));
      if (!text || !tags.length) return json({ ok: false, reason: 'empty' }, 400);
      // ① 저장된 답: 같은 문장이거나 아주 비슷하고 '안·빼고·말고' 같은 부정어 구성이 같으면 AI 없이 바로
      const norm = text.toLowerCase().replace(/(먹고\s?싶[어다네음]?|뭐\s?먹[지을까]*|추천\s?해?\s?줘?|해\s?줘|좀|요(?=$|[.!?\s]))/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
      const negSig = (t: string) => [/안(?![주심전녕방경])/, /빼/, /말고/, /싫/, /못/, /없/, /덜/].map((re) => (re.test(t) ? 1 : 0)).join('');
      const fit = (r: any) => ({ inc: (r.inc || []).filter((x: string) => tags.includes(x)), exc: (r.exc || []).filter((x: string) => tags.includes(x)), cat: r.cat || '', clues: r.clues || [], reason: r.reason || '' });
      let emb: number[] | null = null;
      if (norm.length >= 2) {
        // 똑같은 문장 → 바로. 아니면 뜻이 아주 비슷하고(0.9 이상) 부정어 구성이 같은 문장 → 바로
        const { data: same } = await sb.from('talk_cache').select('norm,result').eq('norm', norm).maybeSingle();
        let h: { norm: string; result: any } | null = same || null;
        if (same) { const { data: e0 } = await sb.from('talk_cache').select('norm').eq('norm', norm).is('emb', null).maybeSingle(); if (e0) { const v = await embed(text); if (v) await sb.from('talk_cache').update({ emb: JSON.stringify(v) }).eq('norm', norm); } }
        if (!h) {
          emb = await embed(text);
          if (emb) {
            const { data: near } = await sb.rpc('talk_cache_near', { p_emb: JSON.stringify(emb) });
            const n = near?.[0];
            if (n && n.sim >= 0.9 && negSig(n.norm) === negSig(norm)) h = n;
          }
        }
        if (h) {
          const r = fit(h.result);
          if (r.inc.length || r.exc.length) return json({ ok: true, cached: true, ...r });
        }
      }
      const { data: allowed } = await sb.rpc('ai_take', { p_user_key: user_key, p_kind: 'talk', p_limit: LIMIT.talk });
      if (!allowed) return json({ ok: false, reason: 'limit' }, 429);
      const prompt = `너는 '오메추리' 앱의 탐정 메추리 '추리'야. 손님이 한 말에서 단서를 찾아 오늘 먹을 메뉴의 방향을 추리해.
손님 말: "${text}"
태그 목록(이 중에서만, 글자 그대로 골라): ${tags.join(' | ')}
JSON만 출력:
{"inc":["손님이 원하거나 상황에 맞는 태그, 1~4개"],"exc":["빼야 할 태그 (매운 거 싫다, 속 안 좋다 등)"],"cat":"cook(집에서 해먹기)|delivery(배달)|dine(밖에서 먹기)|''(말 안 했으면 빈 문자열)","clues":["손님 말에서 찾은 단서, 2~6글자씩 최대 3개"],"reason":"탐정처럼 단서를 짚고 결론으로 끝맺는 한 문장, 45자 이내. 예: '어젯밤 술자리, 오늘 아침 쓰린 속… 범인은 뜨끈한 국물이다!'"}
돌려 말한 것도 알아들어(예: 과음→해장, 입이 깔깔→상큼, 월급날→든든한 고기). 음식과 상관없는 말이면 inc를 비우고 reason은 가볍게 받아쳐.`;
      let raw = '';
      try { raw = await gemini([{ text: prompt }], true, 1024, false, true); } catch (e) { return json({ ok: false, reason: 'busy', detail: String(e).slice(0, 600) }, 503); }
      let p; try { p = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return json({ ok: false, reason: 'parse', detail: raw.slice(0, 300) }, 502); }
      const ok = (a: unknown) => (Array.isArray(a) ? a : []).map((x) => String(x)).filter((x) => tags.includes(x));
      const res = { inc: ok(p.inc).slice(0, 4), exc: ok(p.exc).slice(0, 6), cat: ['cook', 'delivery', 'dine'].includes(p.cat) ? p.cat : '', clues: (Array.isArray(p.clues) ? p.clues : []).slice(0, 3).map((x: unknown) => String(x).slice(0, 10)), reason: String(p.reason || '').slice(0, 60) };
      await sb.from('talk_log').insert({ text, found: res.inc.length + res.exc.length > 0, src: 'ai' });
      if (norm.length >= 2 && (res.inc.length || res.exc.length)) { if (!emb) emb = await embed(text); await sb.from('talk_cache').upsert({ norm, result: res, ...(emb ? { emb: JSON.stringify(emb) } : {}) }); }
      return json({ ok: true, ...res });
    }

    if (action === 'owner') {
      const text = String(body.text || '').slice(0, 120).trim();
      if (!text) return json({ ok: false, reason: 'empty' }, 400);
      const { data: allowed } = await sb.rpc('ai_take', { p_user_key: user_key, p_kind: 'owner', p_limit: LIMIT.owner });
      if (!allowed) return json({ ok: true, reply: '오늘은 사장님이 좀 바빠요! 내일 또 얘기해요 🙂' });
      const shop = String(body.shop || '포차').slice(0, 20);
      const menus = (Array.isArray(body.menus) ? body.menus : []).slice(0, 40).map((m: unknown) => String(m).slice(0, 20)).join(', ');
      const hist = (Array.isArray(body.history) ? body.history : []).slice(-6).map((h: { me?: boolean; t?: string }) => `${h.me ? '손님' : '사장님'}: ${String(h.t || '').slice(0, 120)}`).join('\n');
      const prompt = `너는 '오메추리' 앱 먹자골목의 ${shop} 사장님 '추리'야. 동글동글한 아기 메추리 캐릭터고, 친근한 반말 섞인 존댓말로 짧게(2문장 이내) 말해.
손님이 뭘 먹을지 고르도록 도와주는 게 일이야. 메뉴를 추천할 때는 이 가게 메뉴 중에서만 골라: ${menus || '(메뉴판 없음)'}.
음식·식사 얘기가 아니면 가볍게 받아주고 메뉴 얘기로 돌아와. 욕설, 개인정보, 위험한 얘기에는 응하지 마. 건강·의학적 판단은 하지 마.
${hist ? '지난 대화:\n' + hist + '\n' : ''}손님: ${text}\n사장님:`;
      const reply = (await gemini([{ text: prompt }], false, 400, false, true)).trim().slice(0, 200);
      return json({ ok: true, reply: reply || '음… 뭐 드시고 싶어요? 🙂' });
    }
  } catch (e) {
    return json({ ok: false, reason: '잠시 후 다시 시도해 주세요', detail: String(e).slice(0, 900) }, 500);
  }
  return json({ ok: false }, 400);
});
