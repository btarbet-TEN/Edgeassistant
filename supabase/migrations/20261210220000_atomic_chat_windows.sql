-- Keep the existing window keys so active counters survive a rolling deployment.
create function edge_assistant.claim_chat_windows(p_scope text, p_key text, p_hourly int, p_daily int)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  -- A PL/pgSQL exception block is a subtransaction. A rejection rolls back
  -- both claims while preserving any changes committed by other requests.
  if not edge_assistant.claim_rate_limit(p_scope, 'hour:' || p_key, p_hourly, 3600)
    or not edge_assistant.claim_rate_limit(p_scope, 'day:' || p_key, p_daily, 86400) then
    raise exception using errcode = 'EC429', message = 'rate limit';
  end if;
  return true;
exception when sqlstate 'EC429' then
  return false;
end;
$$;
revoke all on function edge_assistant.claim_chat_windows(text,text,int,int) from public;
grant execute on function edge_assistant.claim_chat_windows(text,text,int,int) to edge_assistant_app;
