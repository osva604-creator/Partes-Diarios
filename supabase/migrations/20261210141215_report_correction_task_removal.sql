create or replace function private.correct_daily_report_with_removals(
  p_report_id uuid,
  p_correction_key uuid,
  p_report_date date,
  p_service_order text,
  p_tasks jsonb,
  p_delete_task_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version integer;
  v_task_count integer;
  v_delete_count integer := coalesce(cardinality(p_delete_task_ids), 0);
begin
  if auth.uid() is null or public.current_app_role() is null or not public.is_app_admin() then
    raise exception 'Solo administracion puede corregir partes' using errcode = '42501';
  end if;

  -- The underlying correction RPC owns revision snapshots and idempotency.
  if exists (
    select 1 from public.report_revisions
    where report_id = p_report_id and correction_key = p_correction_key
  ) then
    return private.correct_daily_report(p_report_id, p_correction_key, p_report_date, p_service_order, p_tasks);
  end if;

  if p_delete_task_ids is not null and (
    cardinality(p_delete_task_ids) <> (select count(distinct u.task_id) from unnest(p_delete_task_ids) as u(task_id))
    or exists(select 1 from unnest(p_delete_task_ids) as u(task_id) where u.task_id is null)
  ) then
    raise exception 'La lista de tareas para quitar contiene valores repetidos o nulos';
  end if;

  -- Serialize document changes and prevent deleting every line.
  perform 1 from public.daily_reports r where r.id = p_report_id for update;
  if not found then raise exception 'No se encontro el parte'; end if;
  if exists(select 1 from public.daily_reports r where r.id=p_report_id and r.document_status='Anulado') then
    raise exception 'No se puede corregir un parte anulado';
  end if;

  select count(*) into v_task_count
  from public.report_tasks t
  where t.report_id = p_report_id;

  if exists (
    select 1
    from unnest(coalesce(p_delete_task_ids, array[]::uuid[])) as u(task_id)
    where not exists (
      select 1 from public.report_tasks t
      where t.id = u.task_id and t.report_id = p_report_id
    )
  ) then
    raise exception 'Una tarea a quitar no pertenece a este parte';
  end if;

  if v_task_count - v_delete_count < 1 then
    raise exception 'Una correccion debe conservar al menos una tarea';
  end if;

  v_version := private.correct_daily_report(p_report_id, p_correction_key, p_report_date, p_service_order, p_tasks);

  delete from public.report_tasks t
  where t.report_id = p_report_id
    and t.id = any(coalesce(p_delete_task_ids, array[]::uuid[]));

  -- Move through a temporary range before assigning compact line numbers to
  -- avoid collisions with the unique (report_id, line_no) constraint.
  update public.report_tasks t
  set line_no = t.line_no + 1000000
  where t.report_id = p_report_id;

  with ordered as (
    select t.id, row_number() over (order by t.line_no, t.id)::integer as new_line_no
    from public.report_tasks t
    where t.report_id = p_report_id
  )
  update public.report_tasks t
  set line_no = ordered.new_line_no
  from ordered
  where t.id = ordered.id;

  return v_version;
end;
$$;

revoke all on function private.correct_daily_report_with_removals(uuid, uuid, date, text, jsonb, uuid[]) from public, anon, authenticated;
grant execute on function private.correct_daily_report_with_removals(uuid, uuid, date, text, jsonb, uuid[]) to authenticated;

create or replace function public.correct_daily_report_with_removals(
  p_report_id uuid,
  p_correction_key uuid,
  p_report_date date,
  p_service_order text,
  p_tasks jsonb,
  p_delete_task_ids uuid[]
)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select private.correct_daily_report_with_removals(p_report_id, p_correction_key, p_report_date, p_service_order, p_tasks, p_delete_task_ids);
$$;

revoke all on function public.correct_daily_report_with_removals(uuid, uuid, date, text, jsonb, uuid[]) from public, anon;
grant execute on function public.correct_daily_report_with_removals(uuid, uuid, date, text, jsonb, uuid[]) to authenticated;
