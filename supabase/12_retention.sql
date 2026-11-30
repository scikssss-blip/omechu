-- 12) 재방문 재기 + 오래 안 온 사람에게 한 번만 다시 부르기
-- 무엇을 남기나: 무작위 이용자 키별로 '앱을 연 날'과 '메뉴를 정한 횟수'만. 이름·기기정보·위치 없음.
-- 이걸로 "처음 온 다음 날/7일 뒤에 다시 왔나"를 셈. 90일 지나면 지움.

create table if not exists public.app_days (
  user_key text not null,
  day date not null,
  opened int not null default 0,
  decided int not null default 0,
  primary key (user_key, day)
);
alter table public.app_days enable row level security;   -- 앱에서 직접 읽고 쓰는 길 없음

-- 알림 받는 사람의 마지막 방문, 다시 부른 날
alter table public.push_subs add column if not exists last_seen timestamptz not null default now();
alter table public.push_subs add column if not exists nudged_at timestamptz;

create or replace function public.log_day(p_kind text, p_user_key text, p_secret text)
returns boolean language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Seoul')::date;
begin
  if p_kind not in ('open', 'decide') then return false; end if;
  if not public._owner_ok(p_user_key, p_secret) then return false; end if;
  insert into public.app_days(user_key, day, opened, decided)
  values (p_user_key, d, (p_kind = 'open')::int, (p_kind = 'decide')::int)
  on conflict (user_key, day) do update
    set opened = least(app_days.opened + (p_kind = 'open')::int, 50),
        decided = least(app_days.decided + (p_kind = 'decide')::int, 50);
  if p_kind = 'open' then update public.push_subs set last_seen = now() where user_key = p_user_key; end if;
  return true;
end $$;
grant execute on function public.log_day(text, text, text) to anon, authenticated;

-- 재방문표 (관리자만, SQL로 조회): 처음 온 날 기준 1일·7일·30일 뒤에 다시 연 비율
create or replace function public.retention_report()
returns table(first_day date, users int, d1 int, d7 int, d30 int)
language sql security definer set search_path = public as $$
  with f as (select user_key, min(day) d0 from public.app_days group by user_key)
  select f.d0, count(*)::int,
    count(*) filter (where exists (select 1 from public.app_days a where a.user_key = f.user_key and a.day = f.d0 + 1))::int,
    count(*) filter (where exists (select 1 from public.app_days a where a.user_key = f.user_key and a.day between f.d0 + 7 and f.d0 + 13))::int,
    count(*) filter (where exists (select 1 from public.app_days a where a.user_key = f.user_key and a.day between f.d0 + 30 and f.d0 + 36))::int
  from f group by f.d0 order by f.d0 desc;
$$;
revoke all on function public.retention_report() from public, anon, authenticated;

-- 90일 지난 기록 지우기 (매일 새벽)
select cron.schedule('omechu-app-days-clean', '41 18 * * *', $$delete from public.app_days where day < (now() at time zone 'Asia/Seoul')::date - 90$$);

notify pgrst, 'reload schema';
