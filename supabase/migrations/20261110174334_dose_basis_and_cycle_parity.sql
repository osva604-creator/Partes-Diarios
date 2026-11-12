-- Keep the declared amount and the dose reference as historical snapshots.
-- Existing inputs have an unknown basis; do not invent one from today's catalog.
alter table public.report_tasks add column declared_quantity numeric(14,3) check (declared_quantity > 0);
alter table public.part_inputs
  add column dose_basis text not null default '',
  add column dose_basis_quantity numeric(16,5) check (dose_basis_quantity >= 0),
  add column actual_dose numeric(18,6) check (actual_dose >= 0);

create unique index work_cycles_one_open_idx on public.work_cycles(lot_id,operation_code) where status='Abierto';

create or replace function private.inventory_task_target(p_lot_id text,p_operation_code text)
returns numeric language sql stable security invoker set search_path='' as $$
  select nullif(greatest(case
    when upper(trim(o.unit))='SC' and upper(coalesce(nullif(trim(o.source_data->>'Unidad_avance'),''),o.unit))='SURCOS' then l.furrows
    when upper(trim(o.unit))='HA' and upper(coalesce(nullif(trim(o.source_data->>'Unidad_avance'),''),o.unit))='AREA B' then l.gross_area
    when upper(trim(o.unit))='HA' and upper(coalesce(nullif(trim(o.source_data->>'Unidad_avance'),''),o.unit))='AREA N' then l.net_area
    else null end,0),0)
  from public.lots l cross join public.operations o where l.id=p_lot_id and o.operation_code=p_operation_code;
$$;
revoke all on function private.inventory_task_target(text,text) from public,anon;
grant execute on function private.inventory_task_target(text,text) to authenticated;

create or replace function public.get_work_cycle_context(p_lot_id text,p_operation_code text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_cycle public.work_cycles%rowtype; v_target numeric; v_accumulated numeric; v_max integer; v_unit text;
begin
  if auth.uid() is null or public.current_app_role() is null then raise exception 'Sesión activa requerida' using errcode='42501'; end if;
  select o.unit into v_unit from public.operations o where o.operation_code=p_operation_code;
  select c.* into v_cycle from public.work_cycles c where c.lot_id=p_lot_id and c.operation_code=p_operation_code and c.status='Abierto' order by c.cycle_no desc limit 1;
  select coalesce(sum(t.quantity),0) into v_accumulated from public.report_tasks t where t.work_cycle_id=v_cycle.id;
  select coalesce(max(c.cycle_no),0) into v_max from public.work_cycles c where c.lot_id=p_lot_id and c.operation_code=p_operation_code;
  v_target:=case when upper(trim(v_unit)) in ('HA','SC') then private.inventory_task_target(p_lot_id,p_operation_code)
    when v_cycle.allocation_mode='Total a repartir' and v_cycle.target_available then nullif(v_cycle.target_quantity,0) else null end;
  return jsonb_build_object('open_cycle',case when v_cycle.id is null then null else to_jsonb(v_cycle) end,
    'accumulated',v_accumulated,'target_quantity',v_target,
    'completed_open_cycle',coalesce(v_cycle.allocation_mode='Total a repartir' and v_target>0 and v_accumulated>=v_target-0.01,false),
    'next_cycle_no',v_max+1);
end; $$;
revoke all on function public.get_work_cycle_context(text,text) from public,anon;
grant execute on function public.get_work_cycle_context(text,text) to authenticated;

-- Shared cycles require a narrowly scoped privileged operation. Active users
-- may resolve the cycle of a validated report, without gaining table UPDATE.
create or replace function private.resolve_report_cycle(p_task jsonb,p_date date)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_lot text:=p_task->>'lot_id'; v_operation text:=p_task->>'operation_code';
  v_cycle public.work_cycles%rowtype; v_context jsonb; v_target numeric; v_unit text; v_mode text;
  v_repeat boolean:=coalesce((p_task->>'start_new_cycle')::boolean,false);
  v_previous uuid:=nullif(p_task->>'previous_cycle_id','')::uuid; v_id uuid;
begin
  if auth.uid() is null or public.current_app_role() is null then raise exception 'Sesión activa requerida' using errcode='42501'; end if;
  if p_date is null or not exists(select 1 from public.lots l where l.id=v_lot and l.active and l.selectable)
    or not exists(select 1 from public.operations o where o.operation_code=v_operation and o.active) then raise exception 'Lote o tarea no disponible'; end if;
  perform pg_advisory_xact_lock(hashtextextended('work-cycle:'||v_lot||':'||v_operation,0));
  v_context:=public.get_work_cycle_context(v_lot,v_operation);
  select c.* into v_cycle from public.work_cycles c where c.lot_id=v_lot and c.operation_code=v_operation and c.status='Abierto' for update;
  if v_repeat and (v_previous is null or not exists(select 1 from public.work_cycles c where c.id=v_previous and c.lot_id=v_lot and c.operation_code=v_operation)) then
    raise exception 'La pasada anterior no corresponde a este lote y tarea';
  end if;
  if coalesce((v_context->>'completed_open_cycle')::boolean,false) then
    if not v_repeat or v_previous is distinct from v_cycle.id then
      raise exception 'El avance cambió: la pasada ya alcanzó el objetivo. Volvé a Tarea para revisar la nueva pasada.';
    end if;
    update public.work_cycles set status='Cerrado',closed_on=p_date where id=v_cycle.id;
    v_cycle.id:=null;
  elsif v_repeat and v_previous=v_cycle.id then
    raise exception 'La pasada anterior todavía tiene cantidad pendiente. Volvé a Tarea para actualizar el avance.';
  end if;
  if v_cycle.id is not null then
    v_unit:=v_cycle.unit; v_mode:=v_cycle.allocation_mode;
    v_id:=v_cycle.id;
  else
    select o.unit into v_unit from public.operations o where o.operation_code=v_operation;
    v_mode:=case when upper(trim(v_unit)) in ('SC','HA','TN') then 'Total a repartir' else 'Cantidad individual' end;
    v_target:=case when upper(trim(v_unit)) in ('SC','HA') then private.inventory_task_target(v_lot,v_operation)
      when v_mode='Total a repartir' and coalesce((p_task->>'target_available')::boolean,false) then nullif((p_task->>'target_quantity')::numeric,0) else null end;
    if v_target::text in ('NaN','Infinity','-Infinity') or v_target<0 then raise exception 'Objetivo inválido'; end if;
    insert into public.work_cycles(lot_id,operation_code,cycle_no,target_quantity,target_available,unit,allocation_mode,status,started_on,created_by)
    values(v_lot,v_operation,(v_context->>'next_cycle_no')::integer,coalesce(v_target,0),v_target is not null,v_unit,v_mode,'Abierto',p_date,auth.uid()) returning id into v_id;
  end if;
  if upper(trim(coalesce(p_task->>'unit','')))<>upper(trim(v_unit)) or p_task->>'allocation_mode' is distinct from v_mode then
    raise exception 'La unidad o el modo de reparto cambió. Volvé a Tarea para actualizar los datos.';
  end if;
  return v_id;
end; $$;
revoke all on function private.resolve_report_cycle(jsonb,date) from public,anon;
grant execute on function private.resolve_report_cycle(jsonb,date) to authenticated;

create or replace function private.calculate_input_snapshot()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.dose_basis='' then
    new.dose_basis_quantity:=null; new.actual_dose:=null;
  else
    if new.dose_basis not in ('AREA B','AREA N','SURCOS') and not exists(select 1 from public.operations o where upper(trim(o.unit))=upper(trim(new.dose_basis))) then raise exception 'Base de dosis desconocida'; end if;
    if new.dose_basis_quantity::text in ('NaN','Infinity','-Infinity') or new.dose_basis_quantity<0 then raise exception 'Cantidad base de dosis inválida'; end if;
    new.actual_dose:=case when new.dose_basis_quantity>0 then round(new.quantity*case when upper(trim(new.unit))='TN' then 1000 else 1 end/new.dose_basis_quantity,6) else null end;
  end if;
  return new;
end; $$;
revoke all on function private.calculate_input_snapshot() from public,anon,authenticated;
create trigger part_inputs_calculate_snapshot before insert or update on public.part_inputs for each row execute function private.calculate_input_snapshot();

create or replace function private.close_work_cycle(p_cycle_id uuid,p_closed_on date)
returns void language plpgsql security definer set search_path='' as $$
declare v_cycle public.work_cycles%rowtype; v_target numeric; v_total numeric;
begin
  if auth.uid() is null or public.current_app_role() is null then raise exception 'Sesión activa requerida' using errcode='42501'; end if;
  select c.* into v_cycle from public.work_cycles c where c.id=p_cycle_id;
  if v_cycle.id is null then raise exception 'No se encontró la pasada'; end if;
  if not public.is_app_admin() and v_cycle.created_by<>auth.uid() and not exists(select 1 from public.report_tasks t join public.daily_reports r on r.id=t.report_id where t.work_cycle_id=p_cycle_id and r.created_by=auth.uid()) then
    raise exception 'Solo quien participó en la pasada o administración puede finalizarla' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('work-cycle:'||v_cycle.lot_id||':'||v_cycle.operation_code,0));
  select c.* into v_cycle from public.work_cycles c where c.id=p_cycle_id for update;
  if v_cycle.status='Cerrado' then return; end if;
  v_target:=(public.get_work_cycle_context(v_cycle.lot_id,v_cycle.operation_code)->>'target_quantity')::numeric;
  select coalesce(sum(t.quantity),0) into v_total from public.report_tasks t where t.work_cycle_id=p_cycle_id;
  if v_cycle.allocation_mode='Total a repartir' and v_target-v_total>0.01 then raise exception 'Todavía queda cantidad pendiente; completala antes de cerrar.'; end if;
  update public.work_cycles set status='Cerrado',closed_on=coalesce(p_closed_on,current_date) where id=p_cycle_id;
end; $$;
revoke all on function private.close_work_cycle(uuid,date) from public,anon;
grant execute on function private.close_work_cycle(uuid,date) to authenticated;
create or replace function public.close_work_cycle(p_cycle_id uuid,p_closed_on date default current_date)
returns void language sql security invoker set search_path='' as $$ select private.close_work_cycle(p_cycle_id,p_closed_on); $$;
revoke all on function public.close_work_cycle(uuid,date) from public,anon;
grant execute on function public.close_work_cycle(uuid,date) to authenticated;


create or replace function public.create_daily_report(
  p_idempotency_key uuid, p_report_date date, p_service_order text, p_tasks jsonb
)
returns table(report_id uuid, report_code text, report_sequence bigint, replayed boolean)
language plpgsql security invoker set search_path = '' as $$
declare
  v_user uuid := auth.uid(); v_existing uuid; v_sequence bigint; v_report_id uuid;
  v_report_code text; v_task jsonb; v_task_id uuid; v_cycle_id uuid; v_lock text; v_declared numeric; v_basis numeric;
  v_lot_id text; v_operation text; v_quantity numeric; v_total numeric; v_fixed numeric;
  v_dynamic_count integer; v_alloc jsonb; v_input jsonb; v_line integer := 0;
  v_seen text[] := '{}'; v_context jsonb; v_lot public.lots%rowtype; v_op public.operations%rowtype;
begin
  if v_user is null or public.current_app_role() is null then
    raise exception 'Cuenta inactiva o sesión requerida' using errcode = '42501';
  end if;
  if p_idempotency_key is null or p_report_date is null or jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks) = 0 then
    raise exception 'Datos incompletos del parte';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('daily-report:'||v_user::text||':'||p_idempotency_key::text,0));
  select i.report_id into v_existing from public.report_idempotency i
    where i.user_id = v_user and i.idempotency_key = p_idempotency_key;
  if v_existing is not null then
    select r.report_code, r.report_sequence into v_report_code, v_sequence from public.daily_reports r where r.id = v_existing;
    return query select v_existing, v_report_code, v_sequence, true; return;
  end if;

  -- Reject duplicate lot + operation before any document rows are written.
  if exists (
    select 1 from jsonb_to_recordset(p_tasks) as x(lot_id text, operation_code text)
    group by x.lot_id, x.operation_code having count(*) > 1
  ) then raise exception 'No se puede repetir lote y operación en el mismo parte'; end if;

  for v_lock in select distinct (x.lot_id||':'||x.operation_code) from jsonb_to_recordset(p_tasks) as x(lot_id text,operation_code text) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('work-cycle:'||v_lock,0));
  end loop;
  v_sequence := private.next_report_sequence();
  v_report_code := 'pd-' || left(replace(v_user::text,'-',''),8) || '-' || lpad(v_sequence::text,6,'0');
  insert into public.daily_reports(report_code,report_sequence,report_date,service_order,created_by)
    values (v_report_code,v_sequence,p_report_date,coalesce(p_service_order,''),v_user) returning id into v_report_id;

  for v_task in select value from jsonb_array_elements(p_tasks) loop
    v_line := v_line + 1; v_lot_id := v_task->>'lot_id'; v_operation := v_task->>'operation_code';
    v_quantity := (v_task->>'quantity')::numeric;
    if v_quantity <= 0 or v_lot_id is null or v_operation is null or v_task->>'front_id' is null then raise exception 'Tarea % incompleta o con cantidad no válida', v_line; end if;
    select * into v_lot from public.lots l where l.id=v_lot_id and l.active and l.selectable;
    if not found then raise exception 'El lote % no está disponible para nuevas cargas', v_lot_id; end if;
    select * into v_op from public.operations o where o.operation_code=v_operation and o.active;
    if not found then raise exception 'La tarea % no existe o está inactiva', v_operation; end if;
    if not exists(select 1 from public.fronts f where f.id=(v_task->>'front_id')::uuid and f.active) then raise exception 'El frente de la tarea % no existe o está inactivo', v_line; end if;
    if (v_task->>'allocation_mode') not in ('Total a repartir','Cantidad individual') then raise exception 'Modo de cantidad inválido'; end if;
    if (v_task->>'allocation_mode') = 'Total a repartir' and (v_task->>'target_quantity') is null then raise exception 'El objetivo debe especificarse explícitamente; no se completa con la cantidad del parte'; end if;

    v_cycle_id := private.resolve_report_cycle(v_task,p_report_date);
    v_declared:=coalesce((v_task->>'declared_quantity')::numeric,v_quantity);
    if v_declared<=0 or v_declared::text in ('NaN','Infinity','-Infinity') then raise exception 'Cantidad declarada inválida'; end if;
    v_context := coalesce(v_task->'cost_center_context','{}'::jsonb);
    insert into public.report_tasks(report_id,line_no,work_cycle_id,front_id,lot_id,operation_code,part_date,quantity,declared_quantity,crop,notes,cost_center_context,catalog_snapshot)
      values(v_report_id,v_line,v_cycle_id,(v_task->>'front_id')::uuid,v_lot_id,v_operation,p_report_date,v_quantity,v_declared,coalesce(v_task->>'crop',''),coalesce(v_task->>'notes',''),v_context,
        jsonb_build_object('lot',jsonb_build_object('id',v_lot.id,'farm_id',v_lot.farm_id,'code',v_lot.lot_code,'name',v_lot.lot_name,'crop',v_lot.crop,'variety',v_lot.variety,'gross_area',v_lot.gross_area,'net_area',v_lot.net_area,'furrows',v_lot.furrows),
          'operation',jsonb_build_object('code',v_op.operation_code,'name',v_op.name,'unit',v_op.unit,'unit_description',v_op.unit_description,'advance_source',v_op.source_data->>'Unidad_avance','task_type',v_op.task_type,'machine_groups',to_jsonb(v_op.machine_groups)))) returning id into v_task_id;
    if coalesce(jsonb_typeof(v_task->'allocations'),'null') <> 'array' or jsonb_array_length(coalesce(v_task->'allocations','[]'::jsonb))=0 then raise exception 'La tarea % necesita al menos una persona asignada',v_line; end if;
    if exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(personnel_code text) group by a.personnel_code having count(*)>1) then
      raise exception 'Una persona no puede repetirse en la tarea %',v_line;
    end if;
    v_total:=0; v_fixed:=0; v_dynamic_count:=0;
    for v_alloc in select value from jsonb_array_elements(v_task->'allocations') loop
      if not exists(select 1 from public.personnel p where p.employee_code=v_alloc->>'personnel_code' and p.active) then raise exception 'Legajo inexistente o inactivo: %',v_alloc->>'personnel_code'; end if;
      if coalesce(v_alloc->>'machine_code','')<>'' and not exists(select 1 from public.machines m where m.machine_code=v_alloc->>'machine_code' and m.active) then raise exception 'Maquinaria inexistente o inactiva: %',v_alloc->>'machine_code'; end if;
      if v_op.task_type='Manual' and coalesce(v_alloc->>'machine_code','')<>'' then raise exception 'La tarea manual % no admite maquinaria',v_operation; end if;
      if coalesce(v_alloc->>'machine_code','')<>'' and (
        (exists(select 1 from public.operation_machines om where om.operation_code=v_operation)
          and not exists(select 1 from public.operation_machines om where om.operation_code=v_operation and om.machine_code=v_alloc->>'machine_code'))
        or (not exists(select 1 from public.operation_machines om where om.operation_code=v_operation) and cardinality(v_op.machine_groups)>0
          and not exists(select 1 from public.machines m where m.machine_code=v_alloc->>'machine_code' and exists(select 1 from unnest(v_op.machine_groups) g where upper(trim(g))=upper(trim(m.operational_group)))))
      ) then raise exception 'La maquinaria no es compatible con la tarea %',v_operation; end if;
      if coalesce(v_alloc->>'attendance','Presente')='Ausente' and coalesce((v_alloc->>'quantity')::numeric,0)<>0 then raise exception 'Las personas ausentes no reciben cantidad'; end if;
      v_total:=v_total+coalesce((v_alloc->>'quantity')::numeric,0);
      if coalesce(v_alloc->>'attendance','Presente')='Cantidad fija' then v_fixed:=v_fixed+coalesce((v_alloc->>'quantity')::numeric,0); elsif coalesce(v_alloc->>'attendance','Presente')<>'Ausente' then v_dynamic_count:=v_dynamic_count+1; end if;
      insert into public.allocations(report_task_id,personnel_code,machine_code,attendance,quantity,replacement_code,front_id,machine_start_time,machine_end_time,person_hours)
      values(v_task_id,v_alloc->>'personnel_code',nullif(v_alloc->>'machine_code',''),coalesce(v_alloc->>'attendance','Presente'),coalesce((v_alloc->>'quantity')::numeric,0),nullif(v_alloc->>'replacement_code',''),coalesce((v_alloc->>'front_id')::uuid,(v_task->>'front_id')::uuid),(v_alloc->>'machine_start_time')::integer,(v_alloc->>'machine_end_time')::integer,coalesce((v_alloc->>'person_hours')::numeric,12));
    end loop;
    if (v_task->>'allocation_mode')='Total a repartir' and (abs(v_total-v_quantity)>0.001 or (v_dynamic_count>0 and v_fixed>v_quantity)) then raise exception 'La distribución de la tarea % no coincide con el total',v_line; end if;
    if (v_task->>'allocation_mode')='Cantidad individual' and abs(v_total-v_quantity)>0.001 then raise exception 'El total de la tarea % debe coincidir con la suma individual',v_line; end if;
    if upper(trim(coalesce(v_task->>'unit','')))='SC' and (v_quantity<>trunc(v_quantity) or exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(quantity numeric) where a.quantity<>trunc(a.quantity))) then
      raise exception 'Las cantidades en surcos deben ser enteras';
    end if;
    if cardinality(v_op.machine_groups)>0 and not exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(machine_code text) where nullif(a.machine_code,'') is not null) then
      raise exception 'La tarea % requiere maquinaria compatible',v_operation;
    end if;
    for v_input in select value from jsonb_array_elements(coalesce(v_task->'inputs','[]'::jsonb)) loop
      if not exists(select 1 from public.inputs i where i.input_code=v_input->>'input_code' and i.active) then raise exception 'Insumo inexistente o inactivo: %',v_input->>'input_code'; end if;
      v_basis:=case v_input->>'dose_basis' when 'AREA B' then nullif(v_lot.gross_area,0) when 'AREA N' then nullif(v_lot.net_area,0) when 'SURCOS' then nullif(v_lot.furrows,0)
        else case when upper(trim(v_input->>'dose_basis'))=upper(trim(v_task->>'unit')) then v_declared else null end end;
      if v_input ? 'dose_basis_quantity' and (v_input->>'dose_basis_quantity')::numeric is distinct from v_basis then
        raise exception 'La base de dosis cambió. Volvé a Tarea para actualizar los datos del lote.';
      end if;
      insert into public.part_inputs(report_task_id,input_code,dose,quantity,unit,dose_basis,dose_basis_quantity)
      values(v_task_id,v_input->>'input_code',coalesce((v_input->>'dose')::numeric,0),coalesce((v_input->>'quantity')::numeric,0),coalesce(v_input->>'unit',''),coalesce(v_input->>'dose_basis',''),v_basis);
    end loop;
  end loop;
  insert into public.report_idempotency(user_id,idempotency_key,report_id) values(v_user,p_idempotency_key,v_report_id);
  return query select v_report_id,v_report_code,v_sequence,false;
end; $$;
revoke all on function public.create_daily_report(uuid,date,text,jsonb) from public, anon;
grant execute on function public.create_daily_report(uuid,date,text,jsonb) to authenticated;


create or replace function private.correct_daily_report(
  p_report_id uuid,
  p_correction_key uuid,
  p_report_date date,
  p_service_order text,
  p_tasks jsonb
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_report public.daily_reports%rowtype;
  v_version integer;
  v_task jsonb;
  v_task_id uuid;
  v_cycle_id uuid;
  v_operation_code text;
  v_operation public.operations%rowtype;
  v_unit text;
  v_task_quantity numeric;
  v_allocation jsonb;
  v_input jsonb;
  v_total numeric;
  v_personnel_code text;
  v_machine_code text;
begin
  if auth.uid() is null or public.current_app_role() is null or not public.is_app_admin() then
    raise exception 'Solo administracion puede corregir partes' using errcode = '42501';
  end if;
  if p_correction_key is null or p_report_date is null or jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks)=0 then
    raise exception 'Datos incompletos para corregir el parte';
  end if;
  v_report := (select r from public.daily_reports r where r.id=p_report_id for update);
  if v_report.id is null then raise exception 'No se encontro el parte'; end if;
  if exists(select 1 from public.report_revisions where report_id=p_report_id and correction_key=p_correction_key) then
    return v_report.pdf_version;
  end if;
  if v_report.document_status='Borrador' then
    raise exception 'Los borradores sin revision no requieren correccion';
  end if;
  if (select count(*) from public.report_tasks where report_id=p_report_id) <> jsonb_array_length(p_tasks)
     or exists(select 1 from jsonb_to_recordset(p_tasks) as x(task_id uuid) group by x.task_id having count(*)>1)
     or exists(select 1 from jsonb_to_recordset(p_tasks) as x(task_id uuid) where not exists(select 1 from public.report_tasks t where t.id=x.task_id and t.report_id=p_report_id)) then
    raise exception 'La correccion debe conservar las tareas del parte; no se permiten lineas agregadas o quitadas';
  end if;

  -- Preserve the complete document before changing any live row.
  insert into public.report_revisions(report_id,saved_by,was_sent,snapshot,correction_key)
  select r.id,auth.uid(),r.sent_at is not null,
    jsonb_build_object('report',to_jsonb(r),'tasks',coalesce((
      select jsonb_agg(jsonb_build_object('task',to_jsonb(t),
        'allocations',coalesce((select jsonb_agg(to_jsonb(a)) from public.allocations a where a.report_task_id=t.id),'[]'::jsonb),
        'inputs',coalesce((select jsonb_agg(to_jsonb(i)) from public.part_inputs i where i.report_task_id=t.id),'[]'::jsonb)) order by t.line_no)
      from public.report_tasks t where t.report_id=r.id),'[]'::jsonb)),p_correction_key
  from public.daily_reports r where r.id=p_report_id;

  for v_task in select value from jsonb_array_elements(p_tasks) loop
    v_task_id := (v_task->>'task_id')::uuid;
    v_task_quantity := (v_task->>'quantity')::numeric;
    v_cycle_id := (select t.work_cycle_id from public.report_tasks t where t.id=v_task_id and t.report_id=p_report_id for update);
    v_operation_code := (select t.operation_code from public.report_tasks t where t.id=v_task_id and t.report_id=p_report_id);
    if v_cycle_id is null or v_task_quantity<=0 or coalesce(jsonb_typeof(v_task->'cost_center_context'),'null') not in ('object','null') then
      raise exception 'Tarea corregida incompleta o con cantidad no valida';
    end if;
    v_operation := (select o from public.operations o where o.operation_code=v_operation_code and o.active);
    if v_operation.operation_code is null then raise exception 'La operacion de una tarea ya no esta activa'; end if;
    v_unit := (select c.unit from public.work_cycles c where c.id=v_cycle_id);
    if jsonb_typeof(v_task->'allocations')<>'array'
       or (select count(*) from public.allocations a where a.report_task_id=v_task_id) <> jsonb_array_length(v_task->'allocations')
       or exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(allocation_id uuid) group by a.allocation_id having count(*)>1)
       or exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(allocation_id uuid) where not exists(select 1 from public.allocations old where old.id=a.allocation_id and old.report_task_id=v_task_id)) then
      raise exception 'La correccion debe conservar las asignaciones existentes de cada tarea';
    end if;
    if jsonb_typeof(coalesce(v_task->'inputs','[]'::jsonb))<>'array'
       or (select count(*) from public.part_inputs i where i.report_task_id=v_task_id) <> jsonb_array_length(coalesce(v_task->'inputs','[]'::jsonb))
       or exists(select 1 from jsonb_to_recordset(coalesce(v_task->'inputs','[]'::jsonb)) as i(input_id uuid) group by i.input_id having count(*)>1)
       or exists(select 1 from jsonb_to_recordset(coalesce(v_task->'inputs','[]'::jsonb)) as i(input_id uuid) where not exists(select 1 from public.part_inputs old where old.id=i.input_id and old.report_task_id=v_task_id)) then
      raise exception 'La correccion debe conservar los insumos existentes de cada tarea';
    end if;
    if exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(personnel_code text) group by a.personnel_code having count(*)>1) then
      raise exception 'Una persona no puede repetirse en la tarea corregida';
    end if;
    v_total := (select coalesce(sum(a.quantity),0) from jsonb_to_recordset(v_task->'allocations') as a(quantity numeric));
    if abs(v_total-v_task_quantity)>0.001 then raise exception 'Las asignaciones no coinciden con la cantidad de la tarea'; end if;
    if upper(trim(v_unit))='SC' and (v_task_quantity<>trunc(v_task_quantity)
       or exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(quantity numeric) where a.quantity<>trunc(a.quantity))) then
      raise exception 'Las cantidades en surcos deben ser enteras';
    end if;
    if v_operation.task_type='Manual' and exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(machine_code text) where nullif(a.machine_code,'') is not null) then
      raise exception 'Una tarea manual no admite maquinaria';
    end if;
    if cardinality(v_operation.machine_groups)>0 and not exists(select 1 from jsonb_to_recordset(v_task->'allocations') as a(machine_code text,attendance text) where nullif(a.machine_code,'') is not null and coalesce(a.attendance,'Presente')<>'Ausente') then
      raise exception 'La tarea requiere maquinaria compatible';
    end if;

    update public.report_tasks set part_date=p_report_date,quantity=v_task_quantity,
      declared_quantity=case when v_task ? 'declared_quantity' then (v_task->>'declared_quantity')::numeric else declared_quantity end,
      crop=coalesce(v_task->>'crop',''),notes=coalesce(v_task->>'notes',''),
      cost_center_context=coalesce(v_task->'cost_center_context','{}'::jsonb)
      where id=v_task_id and report_id=p_report_id;
    for v_allocation in select value from jsonb_array_elements(v_task->'allocations') loop
      v_personnel_code := v_allocation->>'personnel_code';
      v_machine_code := nullif(v_allocation->>'machine_code','');
      if not exists(select 1 from public.personnel p where p.employee_code=v_personnel_code and p.active)
         or (nullif(v_allocation->>'replacement_code','') is not null and not exists(select 1 from public.personnel p where p.employee_code=v_allocation->>'replacement_code' and p.active)) then
        raise exception 'El legajo o reemplazo no existe o esta inactivo';
      end if;
      if v_machine_code is not null and (not exists(select 1 from public.machines m where m.machine_code=v_machine_code and m.active)
        or (exists(select 1 from public.operation_machines om where om.operation_code=v_operation_code)
          and not exists(select 1 from public.operation_machines om where om.operation_code=v_operation_code and om.machine_code=v_machine_code))
        or (not exists(select 1 from public.operation_machines om where om.operation_code=v_operation_code) and cardinality(v_operation.machine_groups)>0
          and not exists(select 1 from public.machines m where m.machine_code=v_machine_code and exists(select 1 from unnest(v_operation.machine_groups) g where upper(trim(g))=upper(trim(m.operational_group)))))) then
        raise exception 'La maquinaria no existe, esta inactiva o no es compatible con la tarea';
      end if;
      update public.allocations set personnel_code=v_allocation->>'personnel_code',
        machine_code=nullif(v_allocation->>'machine_code',''),attendance=coalesce(v_allocation->>'attendance','Presente'),
        quantity=coalesce((v_allocation->>'quantity')::numeric,0),replacement_code=nullif(v_allocation->>'replacement_code',''),
        front_id=nullif(v_allocation->>'front_id','')::uuid,machine_start_time=(v_allocation->>'machine_start_time')::integer,
        machine_end_time=(v_allocation->>'machine_end_time')::integer,person_hours=coalesce((v_allocation->>'person_hours')::numeric,12)
        where id=(v_allocation->>'allocation_id')::uuid and report_task_id=v_task_id;
    end loop;
    for v_input in select value from jsonb_array_elements(coalesce(v_task->'inputs','[]'::jsonb)) loop
      if not exists(select 1 from public.inputs i where i.input_code=v_input->>'input_code' and i.active) then
        raise exception 'El insumo no existe o esta inactivo';
      end if;
      update public.part_inputs set input_code=v_input->>'input_code',dose=coalesce((v_input->>'dose')::numeric,0),
        quantity=coalesce((v_input->>'quantity')::numeric,0),unit=coalesce(v_input->>'unit',''),
        dose_basis=case when v_input ? 'dose_basis' then coalesce(v_input->>'dose_basis','') else dose_basis end,
        dose_basis_quantity=case when v_input ? 'dose_basis_quantity' then (v_input->>'dose_basis_quantity')::numeric else dose_basis_quantity end
        where id=(v_input->>'input_id')::uuid and report_task_id=v_task_id;
    end loop;
  end loop;

  update public.daily_reports set report_date=p_report_date,service_order=coalesce(p_service_order,''),
    document_status='Corregido',reviewed_by=null,reviewed_at=null,sent_by=null,sent_at=null,sent_to='',sent_via='',
    pdf_version=pdf_version+1,modified_at=now()
    where id=p_report_id;
  v_version := (select r.pdf_version from public.daily_reports r where r.id=p_report_id);
  return v_version;
end; $$;
revoke all on function private.correct_daily_report(uuid,uuid,date,text,jsonb) from public,anon,authenticated;
grant execute on function private.correct_daily_report(uuid,uuid,date,text,jsonb) to authenticated;

create or replace function public.correct_daily_report(
  p_report_id uuid,
  p_correction_key uuid,
  p_report_date date,
  p_service_order text,
  p_tasks jsonb
)
returns integer language sql security invoker set search_path = '' as $$
  select private.correct_daily_report(p_report_id,p_correction_key,p_report_date,p_service_order,p_tasks);
$$;
revoke all on function public.correct_daily_report(uuid,uuid,date,text,jsonb) from public,anon;
grant execute on function public.correct_daily_report(uuid,uuid,date,text,jsonb) to authenticated;


create or replace function public.get_machine_meter_values()
returns table(machine_code text,last_meter integer) language sql stable security invoker set search_path='' as $$
  select a.machine_code,max(a.machine_end_time) from public.allocations a
  where a.machine_code is not null and a.machine_end_time is not null and (select public.current_app_role()) is not null group by a.machine_code;
$$;
revoke all on function public.get_machine_meter_values() from public,anon;
grant execute on function public.get_machine_meter_values() to authenticated;

create or replace function public.get_work_cycle_totals(p_cycle_ids uuid[])
returns table(cycle_id uuid,accumulated numeric) language sql stable security invoker set search_path='' as $$
  select t.work_cycle_id,sum(t.quantity) from public.report_tasks t where t.work_cycle_id=any(p_cycle_ids) and (select public.current_app_role()) is not null group by t.work_cycle_id;
$$;
revoke all on function public.get_work_cycle_totals(uuid[]) from public,anon;
grant execute on function public.get_work_cycle_totals(uuid[]) to authenticated;

alter table public.front_task_members add column person_hours numeric(8,2) not null default 12 check (person_hours between 0 and 48);

create or replace function public.replace_front_task_members(p_front_id uuid, p_front_name text, p_members jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or public.current_app_role() is null then
    raise exception 'Cuenta inactiva o sesión requerida' using errcode = '42501';
  end if;
  if p_front_id is null or nullif(trim(p_front_name), '') is null or jsonb_typeof(p_members) <> 'array' then
    raise exception 'Datos de integrantes incompletos';
  end if;
  if not exists (
    select 1 from public.fronts f
    where f.id = p_front_id and (f.created_by = auth.uid() or public.is_app_admin())
  ) then
    raise exception 'No tenés permiso para administrar este frente' using errcode = '42501';
  end if;
  update public.fronts set name = trim(p_front_name) where id = p_front_id;
  if exists (
    select 1 from jsonb_to_recordset(p_members) as m(operation_code text, personnel_code text)
    group by m.operation_code, m.personnel_code
    having count(*) > 1
  ) then
    raise exception 'Una persona no puede repetirse en la misma tarea del frente';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_members) as m(operation_code text, personnel_code text, machine_code text)
    left join public.operations o on o.operation_code = m.operation_code and o.active
    left join public.personnel p on p.employee_code = m.personnel_code and p.active
    left join public.machines v on v.machine_code = nullif(m.machine_code, '') and v.active
    where m.operation_code is null or m.personnel_code is null or o.operation_code is null or p.employee_code is null
       or (nullif(m.machine_code, '') is not null and (
         v.machine_code is null or o.task_type = 'Manual'
         or (cardinality(o.machine_groups) > 0 and not exists (
           select 1 from unnest(o.machine_groups) as g(group_name)
           where upper(trim(g.group_name)) = upper(trim(v.operational_group))
         ))
       ))
  ) then
    raise exception 'La tarea, persona o máquina no está activa o la máquina no es compatible';
  end if;

  delete from public.front_task_members where front_id = p_front_id;
  insert into public.front_task_members(front_id, operation_code, personnel_code, machine_code,person_hours)
  select p_front_id, m.operation_code, m.personnel_code, nullif(m.machine_code, ''),coalesce(m.person_hours,12)
  from jsonb_to_recordset(p_members) as m(operation_code text, personnel_code text, machine_code text,person_hours numeric);
end;
$$;
revoke all on function public.replace_front_task_members(uuid,text,jsonb) from public, anon;
grant execute on function public.replace_front_task_members(uuid,text,jsonb) to authenticated;
