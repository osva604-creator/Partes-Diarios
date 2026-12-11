-- v0.6 dose and selective-area contract. Legacy rows stay on contract v1;
-- newly submitted rows opt into v2 through the validated RPC payload.
alter table public.report_tasks
  add column selective_area numeric(14,1) not null default 0
    check (selective_area >= 0),
  add column dose_contract_version smallint not null default 1
    check (dose_contract_version in (1, 2));

alter table public.part_inputs
  add column dose_contract_version smallint not null default 1
    check (dose_contract_version in (1, 2));

create or replace function private.capture_task_dose_contract()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_contract text;
  v_selective text;
  v_operation public.operations%rowtype;
begin
  v_contract := new.cost_center_context->>'_dose_contract_version';
  v_selective := new.cost_center_context->>'_selective_area_v2';
  if v_contract is not null then
    new.dose_contract_version := v_contract::smallint;
  end if;
  if v_selective is not null then
    if v_selective::numeric::text in ('NaN', 'Infinity', '-Infinity')
       or v_selective::numeric < 0
       or v_selective::numeric <> round(v_selective::numeric, 1) then
      raise exception 'El manchoneo/selectivo debe ser cero o positivo y avanzar de a 0,1 Ha';
    end if;
    new.selective_area := v_selective::numeric;
  end if;
  if new.dose_contract_version not in (1, 2) then
    raise exception 'Versión del contrato de dosis no admitida';
  end if;
  if new.selective_area::text in ('NaN', 'Infinity', '-Infinity')
     or new.selective_area < 0
     or new.selective_area <> round(new.selective_area, 1) then
    raise exception 'El manchoneo/selectivo debe ser cero o positivo y avanzar de a 0,1 Ha';
  end if;
  if new.selective_area > 0 then
    select o.* into v_operation from public.operations o where o.operation_code = new.operation_code;
    if upper(trim(v_operation.unit)) <> 'HA'
       and upper(trim(coalesce(nullif(v_operation.source_data->>'Unidad_avance', ''), v_operation.unit))) not in ('AREA B', 'AREA N') then
      raise exception 'El manchoneo/selectivo sólo aplica a tareas en Ha o con base AREA B/AREA N';
    end if;
  end if;
  new.cost_center_context := coalesce(new.cost_center_context, '{}'::jsonb)
    - '_dose_contract_version' - '_selective_area_v2';
  return new;
end;
$$;
revoke all on function private.capture_task_dose_contract() from public, anon, authenticated;

drop trigger if exists report_tasks_capture_dose_contract on public.report_tasks;
create trigger report_tasks_capture_dose_contract
before insert or update of cost_center_context, selective_area, dose_contract_version
on public.report_tasks
for each row execute function private.capture_task_dose_contract();

create or replace function private.calculate_input_snapshot()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_task public.report_tasks%rowtype;
  v_lot public.lots%rowtype;
  v_task_unit text;
  v_basis_unit text;
  v_contract smallint;
begin
  select t into v_task
  from public.report_tasks t
  where t.id = new.report_task_id;
  if not found then
    raise exception 'No se encontró la tarea para calcular la dosis';
  end if;
  select c.unit into v_task_unit from public.work_cycles c where c.id = v_task.work_cycle_id;
  v_contract := coalesce(v_task.dose_contract_version, 1);

  if new.dose_basis = '' then
    new.dose_basis_quantity := null;
    new.actual_dose := null;
  else
    if new.dose_basis not in ('AREA B', 'AREA N', 'SURCOS')
       and not exists (
         select 1 from public.operations o
         where upper(trim(o.unit)) = upper(trim(new.dose_basis))
       ) then
      raise exception 'Base de dosis desconocida';
    end if;

    if v_contract = 2 then
      select l.* into v_lot from public.lots l where l.id = v_task.lot_id;
      v_basis_unit := case new.dose_basis
        when 'AREA B' then 'HA'
        when 'AREA N' then 'HA'
        when 'SURCOS' then 'SC'
        else new.dose_basis
      end;
      new.dose_basis_quantity := case
        when new.dose_basis in ('AREA B', 'AREA N') and v_task.selective_area > 0
          then v_task.selective_area
        when upper(trim(v_basis_unit)) = upper(trim(v_task_unit))
          then v_task.declared_quantity
        when new.dose_basis = 'AREA B' then nullif(v_lot.gross_area, 0)
        when new.dose_basis = 'AREA N' then nullif(v_lot.net_area, 0)
        when new.dose_basis = 'SURCOS' then nullif(v_lot.furrows, 0)
        else null
      end;
    elsif new.dose_basis_quantity::text in ('NaN', 'Infinity', '-Infinity')
       or new.dose_basis_quantity < 0 then
      raise exception 'Cantidad base de dosis inválida';
    end if;

    new.dose_contract_version := v_contract;
    new.actual_dose := case
      when new.dose_basis_quantity > 0 then round(
        new.quantity * case when upper(trim(new.unit)) = 'TN' then 1000 else 1 end
        / new.dose_basis_quantity, 6
      )
      else null
    end;
  end if;
  new.dose_contract_version := v_contract;
  return new;
end;
$$;
revoke all on function private.calculate_input_snapshot() from public, anon, authenticated;

-- Recalculate only version 2 rows when a task's declared/selective surface changes.
create or replace function private.refresh_task_input_snapshots()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.dose_contract_version = 2 then
    update public.part_inputs
       set dose_basis_quantity = dose_basis_quantity
     where report_task_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function private.refresh_task_input_snapshots() from public, anon, authenticated;

drop trigger if exists report_tasks_refresh_input_snapshots on public.report_tasks;
create trigger report_tasks_refresh_input_snapshots
after update of selective_area, declared_quantity, work_cycle_id, dose_contract_version
on public.report_tasks
for each row execute function private.refresh_task_input_snapshots();
