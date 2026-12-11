-- Control review is independent from operational corrections. Every write is
-- performed by save_control_observation() and leaves daily_reports untouched.

create table public.user_permissions (
  user_id uuid not null references auth.users(id) on delete cascade,
  permission text not null check (permission = 'control.work'),
  granted_by uuid not null default auth.uid() references auth.users(id),
  granted_at timestamptz not null default now(),
  primary key (user_id, permission)
);
alter table public.user_permissions enable row level security;
create policy user_permissions_self_or_admin_read on public.user_permissions
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_app_admin()));
create policy user_permissions_admin_insert on public.user_permissions
  for insert to authenticated
  with check ((select public.is_app_admin()) and granted_by = (select auth.uid()));
create policy user_permissions_admin_delete on public.user_permissions
  for delete to authenticated
  using ((select public.is_app_admin()));
revoke all on public.user_permissions from public, anon, authenticated;
grant select, insert, delete on public.user_permissions to authenticated;

create or replace function public.has_control_permission()
returns boolean
language sql stable security invoker set search_path = '' as $$
  select public.current_app_role() is not null and (
    coalesce(public.is_app_admin(), false)
    or exists (
      select 1 from public.user_permissions p
      where p.user_id = (select auth.uid()) and p.permission = 'control.work'
    )
  );
$$;
revoke all on function public.has_control_permission() from public, anon;
grant execute on function public.has_control_permission() to authenticated;

create table public.control_documents (
  report_id uuid primary key references public.daily_reports(id) on delete restrict,
  task_id uuid not null,
  original_snapshot jsonb not null check (jsonb_typeof(original_snapshot) = 'object'),
  original_signature text not null check (original_signature ~ '^[0-9a-f]{64}$'),
  catalog_signature text not null check (catalog_signature ~ '^[0-9a-f]{64}$'),
  working_observation text not null,
  revision integer not null check (revision > 0),
  modified_by uuid not null references auth.users(id),
  modified_at timestamptz not null default now()
);
create table public.control_changes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.daily_reports(id) on delete restrict,
  task_id uuid not null,
  revision integer not null check (revision > 0),
  changed_by uuid not null references auth.users(id),
  changed_at timestamptz not null default now(),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  before_json jsonb not null check (jsonb_typeof(before_json) = 'object'),
  after_json jsonb not null check (jsonb_typeof(after_json) = 'object'),
  original_signature text not null check (original_signature ~ '^[0-9a-f]{64}$'),
  catalog_signature text not null check (catalog_signature ~ '^[0-9a-f]{64}$'),
  unique (report_id, revision)
);
create index control_changes_report_idx on public.control_changes(report_id, revision desc);
alter table public.control_documents enable row level security;
alter table public.control_changes enable row level security;
create policy control_documents_control_read on public.control_documents
  for select to authenticated using ((select public.has_control_permission()));
create policy control_changes_control_read on public.control_changes
  for select to authenticated using ((select public.has_control_permission()));
revoke all on public.control_documents, public.control_changes from public, anon, authenticated;
grant select on public.control_documents, public.control_changes to authenticated;

create or replace function private.control_source_snapshot(p_report_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'report', to_jsonb(r),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'task', to_jsonb(t),
        'allocations', coalesce((select jsonb_agg(to_jsonb(a) order by a.id)
          from public.allocations a where a.report_task_id = t.id), '[]'::jsonb),
        'inputs', coalesce((select jsonb_agg(to_jsonb(i) order by i.id)
          from public.part_inputs i where i.report_task_id = t.id), '[]'::jsonb)
      ) order by t.line_no, t.id)
      from public.report_tasks t where t.report_id = r.id
    ), '[]'::jsonb)
  )
  from public.daily_reports r where r.id = p_report_id;
$$;
create or replace function private.control_catalog_snapshot(p_report_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(o) order by o.operation_code), '[]'::jsonb)
  from public.operations o
  where exists (select 1 from public.report_tasks t
    where t.report_id = p_report_id and t.operation_code = o.operation_code);
$$;
create or replace function private.control_signature(p_value jsonb)
returns text language sql immutable security invoker set search_path = '' as $$
  select encode(extensions.digest(p_value::text, 'sha256'), 'hex');
$$;
revoke all on function private.control_source_snapshot(uuid) from public, anon, authenticated;
revoke all on function private.control_catalog_snapshot(uuid) from public, anon, authenticated;
revoke all on function private.control_signature(jsonb) from public, anon, authenticated;

create or replace function public.control_list_documents()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if auth.uid() is null or not public.has_control_permission() then
    raise exception 'No tenés permiso para Control de partes' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'report_id', r.id, 'report_code', r.report_code, 'report_date', r.report_date,
    'status', r.document_status, 'sent_at', r.sent_at, 'revision', coalesce(d.revision, 0),
    'modified_at', d.modified_at
  ) order by r.report_date desc, r.report_sequence desc), '[]'::jsonb)
  into v_result
  from public.daily_reports r
  left join public.control_documents d on d.report_id = r.id
  where r.document_status = 'Enviado' or r.sent_at is not null;
  return v_result;
end;
$$;

create or replace function public.control_load_document(p_report_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_report public.daily_reports%rowtype;
  v_doc public.control_documents%rowtype;
  v_source jsonb;
  v_catalog jsonb;
  v_history jsonb;
  v_has_doc boolean;
  v_editable boolean;
begin
  if auth.uid() is null or not public.has_control_permission() then
    raise exception 'No tenés permiso para Control de partes' using errcode = '42501';
  end if;
  select * into v_report from public.daily_reports r where r.id = p_report_id;
  if not found then raise exception 'No se encontró el parte autorizado' using errcode = 'P0002'; end if;
  select * into v_doc from public.control_documents d where d.report_id = p_report_id;
  v_has_doc := found;
  if v_report.document_status <> 'Enviado' and v_report.sent_at is null and not v_has_doc then
    raise exception 'Solo se puede consultar un parte enviado' using errcode = '55000';
  end if;
  v_source := private.control_source_snapshot(p_report_id);
  v_catalog := private.control_catalog_snapshot(p_report_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'revision', c.revision, 'changed_at', c.changed_at, 'changed_by', c.changed_by,
    'reason', c.reason, 'before', c.before_json, 'after', c.after_json
  ) order by c.revision desc), '[]'::jsonb)
  into v_history from public.control_changes c where c.report_id = p_report_id;
  v_editable := v_report.document_status = 'Enviado'
    and (not v_has_doc or (v_doc.original_signature = private.control_signature(v_source)
      and v_doc.catalog_signature = private.control_signature(v_catalog)));
  return jsonb_build_object(
    'report_id', p_report_id,
    'report_code', v_report.report_code,
    'status', v_report.document_status,
    'revision', case when v_has_doc then v_doc.revision else 0 end,
    'original', case when v_has_doc then v_doc.original_snapshot else v_source end,
    'current_source', v_source,
    'working_task_id', case when v_has_doc then v_doc.task_id else null end,
    'working_observation', case when v_has_doc then v_doc.working_observation else null end,
    'expected_source_signature', case when v_has_doc then v_doc.original_signature else private.control_signature(v_source) end,
    'expected_catalog_signature', case when v_has_doc then v_doc.catalog_signature else private.control_signature(v_catalog) end,
    'source_changed', v_has_doc and v_doc.original_signature <> private.control_signature(v_source),
    'catalog_changed', v_has_doc and v_doc.catalog_signature <> private.control_signature(v_catalog),
    'can_edit', v_editable,
    'history', v_history
  );
end;
$$;

create or replace function public.save_control_observation(
  p_report_id uuid,
  p_task_id uuid,
  p_expected_revision integer,
  p_expected_source_signature text,
  p_expected_catalog_signature text,
  p_observation text,
  p_reason text
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_report public.daily_reports%rowtype;
  v_doc public.control_documents%rowtype;
  v_has_doc boolean;
  v_source jsonb;
  v_catalog jsonb;
  v_before text;
  v_revision integer;
  v_actor uuid := auth.uid();
begin
  if v_actor is null or not public.has_control_permission() then
    raise exception 'No tenés permiso para Control de partes' using errcode = '42501';
  end if;
  if p_expected_revision is null or p_expected_revision < 0
     or p_observation is null or length(p_observation) > 4000
     or p_reason is null or length(btrim(p_reason)) = 0 or length(p_reason) > 1000 then
    raise exception 'La revisión debe ser válida, la observación no superar 4000 caracteres y el motivo es obligatorio (máximo 1000)' using errcode = '22023';
  end if;

  select * into v_report from public.daily_reports r where r.id = p_report_id for update;
  if not found then raise exception 'No se encontró el parte autorizado' using errcode = 'P0002'; end if;
  if v_report.document_status <> 'Enviado' then
    raise exception 'El original fue retirado o anulado; el historial permanece disponible' using errcode = '55000';
  end if;

  -- Lock the source rows and referenced catalog rows while signatures and the
  -- independent Control version are compared and saved.
  perform 1 from public.report_tasks t where t.report_id = p_report_id for share;
  perform 1 from public.allocations a join public.report_tasks t on t.id = a.report_task_id
    where t.report_id = p_report_id for share of a;
  perform 1 from public.part_inputs i join public.report_tasks t on t.id = i.report_task_id
    where t.report_id = p_report_id for share of i;
  perform 1 from public.operations o where exists (
    select 1 from public.report_tasks t where t.report_id = p_report_id and t.operation_code = o.operation_code
  ) for share;

  select t.notes into v_before from public.report_tasks t
    where t.id = p_task_id and t.report_id = p_report_id;
  if not found then raise exception 'La tarea ya no pertenece al parte' using errcode = '40001'; end if;
  v_source := private.control_source_snapshot(p_report_id);
  v_catalog := private.control_catalog_snapshot(p_report_id);
  select * into v_doc from public.control_documents d where d.report_id = p_report_id for update;
  v_has_doc := found;

  if private.control_signature(v_source) is distinct from p_expected_source_signature then
    raise exception 'El original cambió desde que abriste el parte. El formulario se conservó; volvé a comparar.' using errcode = '40001';
  end if;
  if private.control_signature(v_catalog) is distinct from p_expected_catalog_signature then
    raise exception 'Cambió el catálogo desde que abriste el parte. El formulario se conservó; volvé a comparar.' using errcode = '40001';
  end if;
  if v_has_doc then
    if v_doc.revision <> p_expected_revision then
      raise exception 'Otra persona guardó una revisión. El formulario se conservó; abrí la versión nueva antes de resolver el conflicto.' using errcode = '40001';
    end if;
    if v_doc.task_id <> p_task_id then
      raise exception 'La revisión ya está asociada a otra tarea. El formulario se conservó.' using errcode = '40001';
    end if;
    if v_doc.original_signature is distinct from private.control_signature(v_source) then
      raise exception 'El original cambió desde la última revisión. El formulario se conservó; volvé a comparar.' using errcode = '40001';
    end if;
    if v_doc.catalog_signature is distinct from private.control_signature(v_catalog) then
      raise exception 'Cambió el catálogo desde la última revisión. El formulario se conservó; volvé a comparar.' using errcode = '40001';
    end if;
    v_revision := v_doc.revision + 1;
    update public.control_documents set working_observation = p_observation,
      revision = v_revision, modified_by = v_actor, modified_at = now()
      where report_id = p_report_id;
  else
    if p_expected_revision <> 0 then
      raise exception 'La revisión inicial ya cambió. El formulario se conservó; volvé a comparar.' using errcode = '40001';
    end if;
    v_revision := 1;
    insert into public.control_documents(report_id,task_id,original_snapshot,original_signature,
      catalog_signature,working_observation,revision,modified_by)
    values(p_report_id,p_task_id,v_source,private.control_signature(v_source),private.control_signature(v_catalog),p_observation,v_revision,v_actor);
  end if;

  insert into public.control_changes(report_id,task_id,revision,changed_by,reason,before_json,after_json,
    original_signature,catalog_signature)
  values(p_report_id,p_task_id,v_revision,v_actor,btrim(p_reason),
    jsonb_build_object('task_id',p_task_id,'observation',v_before),
    jsonb_build_object('task_id',p_task_id,'observation',p_observation),
    private.control_signature(v_source),private.control_signature(v_catalog));
  return v_revision;
end;
$$;

revoke all on function public.control_list_documents() from public, anon;
revoke all on function public.control_load_document(uuid) from public, anon;
revoke all on function public.save_control_observation(uuid,uuid,integer,text,text,text,text) from public, anon;
grant execute on function public.control_list_documents() to authenticated;
grant execute on function public.control_load_document(uuid) to authenticated;
grant execute on function public.save_control_observation(uuid,uuid,integer,text,text,text,text) to authenticated;
