create table edge_assistant.blocked_hours (
  scope text not null,
  hour timestamptz not null,
  hits bigint not null,
  primary key (scope, hour)
);
grant select, insert, update on edge_assistant.blocked_hours to edge_assistant_app;

create table edge_assistant.save_failure_reports (
  scope text not null,
  window_start timestamptz not null,
  last_failure timestamptz not null,
  failures int not null check (failures > 0),
  primary key (scope, window_start)
);
grant select on edge_assistant.save_failure_reports to edge_assistant_app;
