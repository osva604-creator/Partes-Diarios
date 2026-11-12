-- Bring the v0.3 annulment workflow to the PWA while keeping authorization
-- in PostgreSQL. The report and its task rows remain as an audit record.

alter table public.daily_reports
  add column if not exists annulled_at timestamptz,
  add column if not exists annulled_by uuid references auth.users(id),
  add column if not exists annulment_reason text not null default '';

alter table public.daily_reports
  drop constraint if exists daily_reports_document_status_check;
alter table public.daily_reports
  add constraint daily_reports_document_status_check
  check (document_status in ('Borrador', 'Corregido', 'Revisado', 'Enviado', 'Anulado'));

create or replace function private.validate_report_task_cost_center()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_center text := nullif(trim(new.cost_center_context #>> '{selected,id}'), '');
begin
  -- Keep historical/imported rows without a captured center readable. New PWA
  -- submissions already require a center in the form; validate it here too.
  if v_center is null then
    if tg_op = 'INSERT' then
      raise exception 'La tarea requiere un centro de costo elegido';
    end if;
    if new.operation_code is distinct from old.operation_code then
      raise exception 'La tarea requiere un centro de costo elegido';
    end if;
    return new;
  end if;

  if not exists (
    select 1
    from public.cost_center_operation_groups ccog
    join public.operation_group_operations ogo using (group_code)
    where ccog.cost_center_id = v_center
      and ogo.operation_code = new.operation_code
  ) then
    raise exception 'La operacion no esta habilitada para el centro de costo elegido';
  end if;
  return new;
end;
$$;
revoke all on function private.validate_report_task_cost_center() from public, anon, authenticated;

drop trigger if exists report_tasks_validate_cost_center on public.report_tasks;
create trigger report_tasks_validate_cost_center
before insert or update of operation_code, cost_center_context on public.report_tasks
for each row execute function private.validate_report_task_cost_center();

create or replace function private.guard_annulled_report_status()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.document_status = 'Anulado' and new.document_status <> 'Anulado' then
    raise exception 'Un parte anulado no puede reactivarse ni editarse';
  end if;
  if new.document_status = 'Anulado' and old.document_status <> 'Anulado' then
    if old.document_status <> 'Enviado' then
      raise exception 'Solo se pueden anular partes enviados';
    end if;
    if new.annulled_at is null or new.annulled_by is null then
      raise exception 'La anulacion requiere fecha y usuario';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_annulled_report_status() from public, anon, authenticated;
drop trigger if exists daily_reports_guard_annulled_status on public.daily_reports;
create trigger daily_reports_guard_annulled_status
before update of document_status on public.daily_reports
for each row execute function private.guard_annulled_report_status();

create or replace function private.annul_daily_report(p_report_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.daily_reports%rowtype;
  v_cycle record;
  v_locked_cycle public.work_cycles%rowtype;
  v_total numeric;
  v_target numeric;
  v_reopened integer := 0;
  v_skipped integer := 0;
  v_user uuid := auth.uid();
begin
  if v_user is null or public.current_app_role() is null then
    raise exception 'Cuenta activa y sesion requerida' using errcode = '42501';
  end if;
  if length(coalesce(p_reason, '')) > 1000 then
    raise exception 'El motivo no puede superar 1000 caracteres';
  end if;

  select r.* into v_report
  from public.daily_reports r
  where r.id = p_report_id
  for update;

  if v_report.id is null then raise exception 'No se encontro el parte'; end if;
  if not public.is_app_admin() and v_report.created_by <> v_user then
    raise exception 'Solo quien creo el parte o administracion puede anularlo' using errcode = '42501';
  end if;
  if v_report.document_status = 'Anulado' then raise exception 'El parte ya esta anulado'; end if;
  if v_report.document_status <> 'Enviado' then raise exception 'Solo se pueden anular partes enviados'; end if;

  update public.daily_reports
  set document_status = 'Anulado',
      annulled_at = now(),
      annulled_by = v_user,
      annulment_reason = coalesce(p_reason, ''),
      modified_at = now(),
      pdf_version = pdf_version + 1
  where id = p_report_id;

  for v_cycle in
    select distinct c.id, c.lot_id, c.operation_code, c.cycle_no, c.status,
           c.target_quantity, c.target_available, c.unit
    from public.work_cycles c
    join public.report_tasks t on t.work_cycle_id = c.id
    where t.report_id = p_report_id
    order by c.id
  loop
    perform pg_advisory_xact_lock(hashtextextended('work-cycle:' || v_cycle.lot_id || ':' || v_cycle.operation_code, 0));
    select c.* into v_locked_cycle
    from public.work_cycles c where c.id = v_cycle.id for update;

    select coalesce(sum(t.quantity), 0) into v_total
    from public.report_tasks t
    join public.daily_reports r on r.id = t.report_id
    where t.work_cycle_id = v_cycle.id and r.document_status <> 'Anulado';

    v_target := case
      when upper(trim(v_locked_cycle.unit)) in ('HA', 'SC') then private.inventory_task_target(v_cycle.lot_id, v_cycle.operation_code)
      when v_locked_cycle.target_available then nullif(v_locked_cycle.target_quantity, 0)
      else null
    end;

    if v_locked_cycle.status = 'Cerrado' and v_target > 0 and v_total < v_target - 0.01 then
      -- The PWA enforces one open cycle per lot/operation. If a later pass is
      -- already open, preserve it and report that the old pass stayed closed.
      if exists (
        select 1 from public.work_cycles c
        where c.lot_id = v_cycle.lot_id and c.operation_code = v_cycle.operation_code
          and c.status = 'Abierto' and c.id <> v_cycle.id
      ) then
        v_skipped := v_skipped + 1;
      else
        update public.work_cycles set status = 'Abierto', closed_on = null where id = v_cycle.id;
        v_reopened := v_reopened + 1;
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'report_id', p_report_id,
    'annulled_at', now(),
    'reopened_cycles', v_reopened,
    'cycles_not_reopened_due_to_another_open_pass', v_skipped
  );
end;
$$;
revoke all on function private.annul_daily_report(uuid, text) from public, anon, authenticated;
grant execute on function private.annul_daily_report(uuid, text) to authenticated;

create or replace function public.annul_daily_report(p_report_id uuid, p_reason text default '')
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.annul_daily_report(p_report_id, p_reason);
$$;
revoke all on function public.annul_daily_report(uuid, text) from public, anon;
grant execute on function public.annul_daily_report(uuid, text) to authenticated;

create or replace function public.get_work_cycle_context(p_lot_id text, p_operation_code text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_cycle public.work_cycles%rowtype;
  v_target numeric;
  v_accumulated numeric;
  v_max integer;
  v_unit text;
begin
  if auth.uid() is null or public.current_app_role() is null then
    raise exception 'Sesion activa requerida' using errcode = '42501';
  end if;
  select o.unit into v_unit from public.operations o where o.operation_code = p_operation_code;
  select c.* into v_cycle from public.work_cycles c
    where c.lot_id = p_lot_id and c.operation_code = p_operation_code and c.status = 'Abierto'
    order by c.cycle_no desc limit 1;
  select coalesce(sum(t.quantity), 0) into v_accumulated
    from public.report_tasks t join public.daily_reports r on r.id = t.report_id
    where t.work_cycle_id = v_cycle.id and r.document_status <> 'Anulado';
  select coalesce(max(c.cycle_no), 0) into v_max from public.work_cycles c
    where c.lot_id = p_lot_id and c.operation_code = p_operation_code;
  v_target := case
    when upper(trim(v_unit)) in ('HA', 'SC') then private.inventory_task_target(p_lot_id, p_operation_code)
    when v_cycle.allocation_mode = 'Total a repartir' and v_cycle.target_available then nullif(v_cycle.target_quantity, 0)
    else null
  end;
  return jsonb_build_object(
    'open_cycle', case when v_cycle.id is null then null else to_jsonb(v_cycle) end,
    'accumulated', v_accumulated,
    'target_quantity', v_target,
    'completed_open_cycle', coalesce(v_cycle.allocation_mode = 'Total a repartir' and v_target > 0 and v_accumulated >= v_target - 0.01, false),
    'next_cycle_no', v_max + 1
  );
end;
$$;
revoke all on function public.get_work_cycle_context(text, text) from public, anon;
grant execute on function public.get_work_cycle_context(text, text) to authenticated;

create or replace function public.get_work_cycle_totals(p_cycle_ids uuid[])
returns table(cycle_id uuid, accumulated numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  select t.work_cycle_id, sum(t.quantity)
  from public.report_tasks t
  join public.daily_reports r on r.id = t.report_id
  where t.work_cycle_id = any(p_cycle_ids)
    and r.document_status <> 'Anulado'
    and (select public.current_app_role()) is not null
  group by t.work_cycle_id;
$$;
revoke all on function public.get_work_cycle_totals(uuid[]) from public, anon;
grant execute on function public.get_work_cycle_totals(uuid[]) to authenticated;

create or replace function public.get_machine_meter_values()
returns table(machine_code text, last_meter integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select a.machine_code, max(a.machine_end_time)
  from public.allocations a
  join public.report_tasks t on t.id = a.report_task_id
  join public.daily_reports r on r.id = t.report_id
  where a.machine_code is not null and a.machine_end_time is not null
    and r.document_status <> 'Anulado'
    and (select public.current_app_role()) is not null
  group by a.machine_code;
$$;
revoke all on function public.get_machine_meter_values() from public, anon;
grant execute on function public.get_machine_meter_values() to authenticated;

create or replace function private.close_work_cycle(p_cycle_id uuid, p_closed_on date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cycle public.work_cycles%rowtype;
  v_target numeric;
  v_total numeric;
begin
  if auth.uid() is null or public.current_app_role() is null then
    raise exception 'Sesion activa requerida' using errcode = '42501';
  end if;
  select c.* into v_cycle from public.work_cycles c where c.id = p_cycle_id;
  if v_cycle.id is null then raise exception 'No se encontro la pasada'; end if;
  if not public.is_app_admin()
     and v_cycle.created_by <> auth.uid()
     and not exists (
       select 1 from public.report_tasks t join public.daily_reports r on r.id = t.report_id
       where t.work_cycle_id = p_cycle_id and r.created_by = auth.uid() and r.document_status <> 'Anulado'
     ) then
    raise exception 'Solo quien participo en la pasada o administracion puede finalizarla' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('work-cycle:' || v_cycle.lot_id || ':' || v_cycle.operation_code, 0));
  select c.* into v_cycle from public.work_cycles c where c.id = p_cycle_id for update;
  if v_cycle.status = 'Cerrado' then return; end if;
  v_target := (public.get_work_cycle_context(v_cycle.lot_id, v_cycle.operation_code) ->> 'target_quantity')::numeric;
  select coalesce(sum(t.quantity), 0) into v_total
    from public.report_tasks t join public.daily_reports r on r.id = t.report_id
    where t.work_cycle_id = p_cycle_id and r.document_status <> 'Anulado';
  if v_cycle.allocation_mode = 'Total a repartir' and v_target - v_total > 0.01 then
    raise exception 'Todavia queda cantidad pendiente; completala antes de cerrar.';
  end if;
  update public.work_cycles set status = 'Cerrado', closed_on = coalesce(p_closed_on, current_date) where id = p_cycle_id;
end;
$$;
revoke all on function private.close_work_cycle(uuid, date) from public, anon;
grant execute on function private.close_work_cycle(uuid, date) to authenticated;

create or replace function public.close_work_cycle(p_cycle_id uuid, p_closed_on date default current_date)
returns void
language sql
security invoker
set search_path = ''
as $$
  select private.close_work_cycle(p_cycle_id, p_closed_on);
$$;
revoke all on function public.close_work_cycle(uuid, date) from public, anon;
grant execute on function public.close_work_cycle(uuid, date) to authenticated;

create or replace function private.delete_draft_daily_reports(p_report_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
  v_requested integer;
  v_found integer;
begin
  if auth.uid() is null or public.current_app_role() is null then
    raise exception 'Sesion activa requerida' using errcode = '42501';
  end if;
  if not public.is_app_admin() then
    raise exception 'Solo administracion puede eliminar partes' using errcode = '42501';
  end if;

  select count(distinct id) into v_requested
  from unnest(coalesce(p_report_ids, array[]::uuid[])) as requested(id);
  if v_requested = 0 then return 0; end if;

  select count(*) into v_found
  from public.daily_reports r
  where r.id = any(p_report_ids);
  if v_found <> v_requested then
    raise exception 'Uno o mas partes seleccionados ya no existen';
  end if;
  if exists (
    select 1
    from public.daily_reports r
    where r.id = any(p_report_ids)
      and (r.document_status in ('Enviado', 'Anulado') or r.sent_at is not null
        or exists (
          select 1 from public.report_revisions rev
          where rev.report_id = r.id and rev.was_sent
        ))
  ) then
    raise exception 'Un parte enviado o con historial de envio no puede eliminarse';
  end if;

  delete from public.daily_reports where id = any(p_report_ids);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function private.delete_draft_daily_reports(uuid[]) from public, anon, authenticated;
grant execute on function private.delete_draft_daily_reports(uuid[]) to authenticated;

create or replace function public.delete_draft_daily_reports(p_report_ids uuid[])
returns integer
language sql
security invoker
set search_path = ''
as $$
  select private.delete_draft_daily_reports(p_report_ids);
$$;
revoke all on function public.delete_draft_daily_reports(uuid[]) from public, anon;
grant execute on function public.delete_draft_daily_reports(uuid[]) to authenticated;
