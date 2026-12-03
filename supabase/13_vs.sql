-- 13) 먹자골목 오늘의 VS 투표 (가게마다 하루 하나, 전체 공개)
-- 주제 풀(vs_pool)에서 승인된 것만 하루에 하나씩 꺼내 씀. 투표는 기기(user_key) 기준 가게별 하루 1번, 바꿀 수 없음.
-- 앱은 표를 직접 읽고 쓰지 못하고 아래 서버 함수로만 다룸.

create table if not exists public.vs_pool (
  id bigint generated always as identity primary key,
  shop_type text not null check (shop_type in ('pocha','korean','japanese','chinese','western')),
  option_a text not null check (length(option_a) between 1 and 12),
  option_b text not null check (length(option_b) between 1 and 12),
  hint text not null default '' check (length(hint) <= 40),
  status text not null default 'draft' check (status in ('draft','approved','used','rejected')),
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists vs_pool_pick on public.vs_pool (shop_type, status, id);

create table if not exists public.vs_daily (
  date date not null,
  shop_type text not null,
  pool_id bigint not null references public.vs_pool(id),
  primary key (date, shop_type)
);

create table if not exists public.vs_votes (
  user_key text not null,
  date date not null,
  shop_type text not null,
  choice char(1) not null check (choice in ('A','B')),
  created_at timestamptz not null default now(),
  primary key (user_key, date, shop_type)
);
create index if not exists vs_votes_count on public.vs_votes (date, shop_type, choice);

create table if not exists public.vs_results (
  date date not null,
  shop_type text not null,
  votes_a int not null default 0,
  votes_b int not null default 0,
  primary key (date, shop_type)
);

-- 운영자 알림 (재고 부족·소진). 점심 알림 보낼 때 운영자 기기로 한 번 보냄
create table if not exists public.vs_alerts (
  id bigint generated always as identity primary key,
  day date not null,
  shop_type text not null,
  kind text not null check (kind in ('low','empty')),
  msg text not null,
  notified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (day, shop_type, kind)
);

alter table public.vs_pool enable row level security;
alter table public.vs_daily enable row level security;
alter table public.vs_votes enable row level security;
alter table public.vs_results enable row level security;
alter table public.vs_alerts enable row level security;

-- 운영자 기기 표시 (이 기기로 재고 알림 받기)
alter table public.push_subs add column if not exists is_admin boolean not null default false;

create or replace function public._kst_today() returns date language sql stable as $$
  select (now() at time zone 'Asia/Seoul')::date;
$$;

-- 그날 주제 배정: 승인된 것 중 가장 오래된 것 → 없으면 가장 오래전에 쓴 주제 재사용 + 소진 알림
create or replace function public._vs_assign(p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare s text; pid bigint; left_n int;
begin
  foreach s in array array['pocha','korean','japanese','chinese','western'] loop
    if exists (select 1 from vs_daily where date = p_date and shop_type = s) then continue; end if;
    pid := null;
    select id into pid from vs_pool where shop_type = s and status = 'approved' order by id limit 1 for update skip locked;
    if pid is null then
      select id into pid from vs_pool where shop_type = s and status = 'used'
        and id not in (select pool_id from vs_daily where date > p_date - 30)
        order by used_at nulls first, id limit 1;
      if pid is null then
        select id into pid from vs_pool where shop_type = s and status = 'used' order by used_at nulls first, id limit 1;
      end if;
      insert into vs_alerts(day, shop_type, kind, msg) values (p_date, s, 'empty', '승인된 주제가 없어 예전 주제를 다시 썼어요')
        on conflict do nothing;
    end if;
    if pid is null then continue; end if;
    update vs_pool set status = 'used', used_at = now() where id = pid;
    insert into vs_daily(date, shop_type, pool_id) values (p_date, s, pid) on conflict do nothing;
    select count(*) into left_n from vs_pool where shop_type = s and status = 'approved';
    if left_n < 5 then
      insert into vs_alerts(day, shop_type, kind, msg) values (p_date, s, 'low', '승인 대기 재고 ' || left_n || '개') on conflict do nothing;
    end if;
  end loop;
end $$;
revoke all on function public._vs_assign(date) from public, anon, authenticated;

-- 자정 마감: 어제 집계 저장 → 오늘 주제 배정 (pg_cron이 00:00 KST에 부름)
create or replace function public.vs_rollover() returns void
language plpgsql security definer set search_path = public as $$
declare y date := public._kst_today() - 1;
begin
  insert into vs_results(date, shop_type, votes_a, votes_b)
    select y, d.shop_type, count(v.*) filter (where v.choice = 'A'), count(v.*) filter (where v.choice = 'B')
    from vs_daily d left join vs_votes v on v.date = d.date and v.shop_type = d.shop_type
    where d.date = y group by d.shop_type
  on conflict (date, shop_type) do update set votes_a = excluded.votes_a, votes_b = excluded.votes_b;
  perform public._vs_assign(public._kst_today());
end $$;
revoke all on function public.vs_rollover() from public, anon, authenticated;

-- 오늘의 VS 5개 + 득표 + (내 기기가 확인되면) 내가 고른 것 + 어제 결과
create or replace function public.vs_today(p_user_key text default null, p_secret text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t date := public._kst_today(); me_ok boolean := false;
begin
  if (select count(*) from vs_daily where date = t) < 5 then perform public._vs_assign(t); end if;
  if p_user_key is not null then me_ok := public._owner_ok(p_user_key, p_secret); end if;
  return jsonb_build_object('date', t, 'shops', coalesce((
    select jsonb_agg(jsonb_build_object(
      'shop', d.shop_type, 'a', p.option_a, 'b', p.option_b, 'hint', p.hint,
      'va', (select count(*) from vs_votes v where v.date = t and v.shop_type = d.shop_type and v.choice = 'A'),
      'vb', (select count(*) from vs_votes v where v.date = t and v.shop_type = d.shop_type and v.choice = 'B'),
      'my', case when me_ok then (select choice from vs_votes v where v.user_key = p_user_key and v.date = t and v.shop_type = d.shop_type) end,
      'y', (select jsonb_build_object('a', yp.option_a, 'b', yp.option_b, 'va', r.votes_a, 'vb', r.votes_b)
            from vs_results r join vs_daily yd on yd.date = r.date and yd.shop_type = r.shop_type join vs_pool yp on yp.id = yd.pool_id
            where r.date = t - 1 and r.shop_type = d.shop_type)
    ) order by array_position(array['pocha','korean','japanese','chinese','western'], d.shop_type))
    from vs_daily d join vs_pool p on p.id = d.pool_id where d.date = t), '[]'::jsonb));
end $$;
grant execute on function public.vs_today(text, text) to anon, authenticated;

-- 투표: 가게별 하루 1번, 바꿀 수 없음
create or replace function public.vs_vote(p_shop text, p_choice text, p_user_key text, p_secret text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t date := public._kst_today();
begin
  if not public._owner_ok(p_user_key, p_secret) then return jsonb_build_object('ok', false, 'reason', 'auth'); end if;
  if p_choice not in ('A','B') or not exists (select 1 from vs_daily where date = t and shop_type = p_shop) then
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  insert into vs_votes(user_key, date, shop_type, choice) values (p_user_key, t, p_shop, p_choice) on conflict do nothing;
  return jsonb_build_object('ok', true,
    'my', (select choice from vs_votes where user_key = p_user_key and date = t and shop_type = p_shop),
    'va', (select count(*) from vs_votes where date = t and shop_type = p_shop and choice = 'A'),
    'vb', (select count(*) from vs_votes where date = t and shop_type = p_shop and choice = 'B'));
end $$;
grant execute on function public.vs_vote(text, text, text, text) to anon, authenticated;

-- ── 운영자 ──
create or replace function public.admin_vs_list(p_pass text, p_status text default 'draft')
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public._admin_ok(p_pass) then return null; end if;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'shop', shop_type, 'a', option_a, 'b', option_b, 'hint', hint, 'status', status, 'used_at', used_at) order by shop_type, id)
      from vs_pool where status = p_status or (p_status = 'all')), '[]'::jsonb),
    'stock', (select jsonb_object_agg(s, (select count(*) from vs_pool where shop_type = s and status = 'approved'))
      from unnest(array['pocha','korean','japanese','chinese','western']) s),
    'drafts', (select count(*) from vs_pool where status = 'draft'),
    'alerts', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'shop', shop_type, 'kind', kind, 'msg', msg) order by id desc)
      from (select * from vs_alerts order by id desc limit 10) a), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(option_a || ' vs ' || option_b) from vs_pool where used_at > now() - interval '30 days'), '[]'::jsonb));
end $$;
grant execute on function public.admin_vs_list(text, text) to anon, authenticated;

create or replace function public.admin_vs_save(p_pass text, p_id bigint, p_a text, p_b text, p_hint text, p_status text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public._admin_ok(p_pass) then return false; end if;
  if p_status not in ('draft','approved','rejected') then return false; end if;
  update vs_pool set option_a = left(trim(p_a), 12), option_b = left(trim(p_b), 12), hint = left(trim(coalesce(p_hint,'')), 40),
    status = case when status = 'used' and p_status = 'approved' then 'used' else p_status end
  where id = p_id;
  return found;
end $$;
grant execute on function public.admin_vs_save(text, bigint, text, text, text, text) to anon, authenticated;

create or replace function public.admin_vs_add(p_pass text, p_items jsonb, p_status text default 'draft')
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public._admin_ok(p_pass) or p_status not in ('draft','approved') then return null; end if;
  insert into vs_pool(shop_type, option_a, option_b, hint, status)
    select x->>'shop', left(trim(x->>'a'), 12), left(trim(x->>'b'), 12), left(trim(coalesce(x->>'hint','')), 40), p_status
    from jsonb_array_elements(p_items) x
    where x->>'shop' in ('pocha','korean','japanese','chinese','western') and length(trim(coalesce(x->>'a',''))) > 0 and length(trim(coalesce(x->>'b',''))) > 0
      and not exists (select 1 from vs_pool p where p.shop_type = x->>'shop' and p.option_a = trim(x->>'a') and p.option_b = trim(x->>'b') and p.status <> 'rejected');
  get diagnostics n = row_count; return n;
end $$;
grant execute on function public.admin_vs_add(text, jsonb, text) to anon, authenticated;

-- 이 기기를 운영자 알림 받는 기기로 (앱에서 알림을 켠 기기여야 함)
create or replace function public.admin_push_mark(p_pass text, p_endpoint text, p_on boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public._admin_ok(p_pass) then return false; end if;
  update push_subs set is_admin = p_on where endpoint = p_endpoint;
  return found;
end $$;
grant execute on function public.admin_push_mark(text, text, boolean) to anon, authenticated;
