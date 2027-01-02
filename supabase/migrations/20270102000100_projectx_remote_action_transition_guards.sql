-- Close direct REST mutation paths for Companion remote actions.
-- Every state transition now passes through a narrow, caller/device-bound RPC.
drop policy if exists "projectx_remote_actions_update_own" on public.projectx_remote_actions;
revoke update on table public.projectx_remote_actions from public, anon, authenticated;

create or replace function public.projectx_approve_remote_action(p_action_id uuid, p_approving_device_id text)
returns setof public.projectx_remote_actions
language sql
security definer
set search_path = ''
as $$
  update public.projectx_remote_actions as action
  set status = 'approved', updated_at = pg_catalog.now()
  where action.id = p_action_id
    and action.user_id = (select auth.uid())
    and action.status = 'pending'
    and action.target_device_id = p_approving_device_id
    and action.requested_by_device_id is not null
    and exists (
      select 1 from public.projectx_devices as requester
      where requester.user_id = (select auth.uid())
        and requester.device_id = action.requested_by_device_id
        and requester.platform <> 'windows'
    )
    and exists (
      select 1 from public.projectx_devices as host
      where host.user_id = (select auth.uid())
        and host.device_id = p_approving_device_id
        and host.platform = 'windows'
    )
  returning action.*;
$$;

create or replace function public.projectx_claim_remote_actions(p_device_id text, p_limit integer default 5)
returns setof public.projectx_remote_actions
language sql
security definer
set search_path = ''
as $$
  with claimable as (
    select action.id
    from public.projectx_remote_actions as action
    where action.user_id = (select auth.uid())
      and action.target_device_id = p_device_id
      and (
        action.status = 'approved'
        or (action.status = 'running' and action.claimed_at < pg_catalog.now() - interval '15 minutes')
      )
      and exists (
        select 1 from public.projectx_devices as host
        where host.user_id = (select auth.uid())
          and host.device_id = p_device_id
          and host.platform = 'windows'
      )
    order by action.created_at asc
    limit greatest(1, least(coalesce(p_limit, 5), 10))
    for update of action skip locked
  )
  update public.projectx_remote_actions as action
  set status = 'running', claimed_by_device_id = p_device_id,
      claimed_at = pg_catalog.now(), updated_at = pg_catalog.now()
  from claimable
  where action.id = claimable.id
  returning action.*;
$$;

revoke all on function public.projectx_approve_remote_action(uuid, text) from public, anon, authenticated;
grant execute on function public.projectx_approve_remote_action(uuid, text) to authenticated;
revoke all on function public.projectx_claim_remote_actions(text, integer) from public, anon, authenticated;
grant execute on function public.projectx_claim_remote_actions(text, integer) to authenticated;

create or replace function public.projectx_transition_remote_action(
  p_action_id uuid,
  p_device_id text,
  p_expected_status text,
  p_new_status text,
  p_result jsonb default null
)
returns setof public.projectx_remote_actions
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if p_device_id is null or length(p_device_id) < 8 or length(p_device_id) > 160 then
    raise exception 'invalid device identity' using errcode = '22023';
  end if;

  if p_result is not null and pg_catalog.jsonb_typeof(p_result) <> 'object' then
    raise exception 'action result must be a JSON object' using errcode = '22023';
  end if;

  if p_new_status = 'canceled' then
    if p_expected_status not in ('pending', 'approved') then
      raise exception 'invalid cancellation transition' using errcode = '22023';
    end if;

    return query
      update public.projectx_remote_actions as action
      set status = 'canceled',
          result = coalesce(p_result, action.result),
          updated_at = pg_catalog.now()
      where action.id = p_action_id
        and action.user_id = caller_id
        and action.status = p_expected_status
        and (
          (
            action.requested_by_device_id = p_device_id
            and exists (
              select 1 from public.projectx_devices as requester
              where requester.user_id = caller_id
                and requester.device_id = p_device_id
                and requester.platform <> 'windows'
            )
          )
          or (
            action.target_device_id = p_device_id
            and exists (
              select 1 from public.projectx_devices as host
              where host.user_id = caller_id
                and host.device_id = p_device_id
                and host.platform = 'windows'
            )
          )
        )
      returning action.*;
    return;
  end if;

  if p_new_status not in ('running', 'succeeded', 'failed') or p_expected_status <> 'running' then
    raise exception 'invalid host transition' using errcode = '22023';
  end if;

  return query
    update public.projectx_remote_actions as action
    set status = p_new_status,
        result = coalesce(p_result, action.result),
        claimed_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    where action.id = p_action_id
      and action.user_id = caller_id
      and action.status = 'running'
      and action.target_device_id = p_device_id
      and action.claimed_by_device_id = p_device_id
      and exists (
        select 1 from public.projectx_devices as host
        where host.user_id = caller_id
          and host.device_id = p_device_id
          and host.platform = 'windows'
      )
    returning action.*;
end;
$$;

revoke all on function public.projectx_transition_remote_action(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.projectx_transition_remote_action(uuid, text, text, text, jsonb) to authenticated;
