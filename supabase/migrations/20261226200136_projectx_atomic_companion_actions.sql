-- project.X Companion: atomic approval and single-host action claiming.
-- Both functions run as the authenticated caller and remain subject to table RLS.
alter table public.projectx_remote_actions
  add column if not exists claimed_by_device_id text,
  add column if not exists claimed_at timestamptz;
update public.projectx_remote_actions
set claimed_at = pg_catalog.now()
where status = 'running' and claimed_at is null;
create index if not exists projectx_remote_actions_claim_idx
  on public.projectx_remote_actions (user_id, target_device_id, status, created_at)
  where status in ('approved', 'running');
create or replace function public.projectx_approve_remote_action(p_action_id uuid, p_requesting_device_id text)
returns setof public.projectx_remote_actions
language sql security invoker set search_path = ''
as $$
  update public.projectx_remote_actions as action
  set status = 'approved', updated_at = pg_catalog.now()
  where action.id = p_action_id
    and action.user_id = (select auth.uid())
    and action.status = 'pending'
    and action.requested_by_device_id = p_requesting_device_id
    and exists (
      select 1 from public.projectx_devices as requester
      where requester.user_id = (select auth.uid())
        and requester.device_id = p_requesting_device_id
        and requester.platform <> 'windows'
    )
    and exists (
      select 1 from public.projectx_devices as host
      where host.user_id = (select auth.uid())
        and host.device_id = action.target_device_id
        and host.platform = 'windows'
    )
  returning action.*;
$$;
create or replace function public.projectx_claim_remote_actions(p_device_id text, p_limit integer default 5)
returns setof public.projectx_remote_actions
language sql security invoker set search_path = ''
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
