create schema edge_assistant;
revoke all on schema edge_assistant from public;

create table edge_assistant.conversations (
  scope text not null,
  id text not null,
  first_at timestamptz,
  last_at timestamptz,
  deleted boolean not null default false,
  flags text[] not null default '{}',
  primary key (scope, id)
);
create index conversations_recent on edge_assistant.conversations (scope, last_at desc, id) where not deleted;

create table edge_assistant.exchanges (
  scope text not null,
  id text not null,
  conversation_id text not null,
  occurred_at timestamptz not null,
  body jsonb not null,
  no_recommendation boolean not null,
  primary key (scope, id),
  foreign key (scope, conversation_id) references edge_assistant.conversations (scope, id)
);
create index exchanges_conversation on edge_assistant.exchanges (scope, conversation_id, occurred_at, id);
create index exchanges_recent on edge_assistant.exchanges (scope, occurred_at desc, id);

create table edge_assistant.daily_stats (
  scope text not null,
  day date not null,
  messages int not null default 0,
  conversations int not null default 0,
  cost_usd double precision not null default 0,
  no_recs int not null default 0,
  errors int not null default 0,
  rate_limited int not null default 0,
  clicks int not null default 0,
  primary key (scope, day)
);

create table edge_assistant.resource_stats (
  scope text not null,
  month text not null,
  id text not null,
  title text not null,
  count int not null default 0,
  primary key (scope, month, id)
);

create table edge_assistant.catalog_snapshots (
  scope text not null,
  cache_key text not null,
  loaded_at bigint not null,
  body jsonb not null,
  primary key (scope, cache_key)
);

create table edge_assistant.rate_windows (
  scope text not null,
  key text not null,
  hits timestamptz[] not null default '{}',
  last_seen timestamptz not null default clock_timestamp(),
  primary key (scope, key)
);
create index rate_windows_cleanup on edge_assistant.rate_windows (last_seen);

create table edge_assistant.model_budgets (
  scope text not null,
  month text not null,
  used int not null,
  primary key (scope, month)
);

-- Lock one visitor/window row before checking and updating its sliding window.
create function edge_assistant.claim_rate_limit(
  p_scope text, p_key text, p_limit int, p_window_seconds int
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  recent timestamptz[];
  current_time_value timestamptz;
begin
  insert into edge_assistant.rate_windows (scope, key)
    values (p_scope, p_key) on conflict do nothing;

  select hits into recent from edge_assistant.rate_windows
    where scope = p_scope and key = p_key for update;
  current_time_value := clock_timestamp();

  select coalesce(array_agg(hit), '{}') into recent
    from unnest(recent) as hit
    where hit > current_time_value - make_interval(secs => p_window_seconds);

  if cardinality(recent) >= p_limit then
    return false;
  end if;

  update edge_assistant.rate_windows
    set hits = array_append(recent, current_time_value), last_seen = current_time_value
    where scope = p_scope and key = p_key;
  return true;
end;
$$;

-- This schema stays server-only; no public Data API grants or RLS policies.
create role edge_assistant_app nologin;
grant usage on schema edge_assistant to edge_assistant_app;
grant select, insert, update, delete on all tables in schema edge_assistant to edge_assistant_app;
revoke all on all functions in schema edge_assistant from public;
grant execute on function edge_assistant.claim_rate_limit(text, text, int, int) to edge_assistant_app;
