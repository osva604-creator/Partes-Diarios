-- Every fixture and report is rolled back inside the exception subtransaction.
-- Run as the migration owner. Production users and reports are never changed.
do $parity_test$
declare
  v_user uuid; v_admin uuid; v_front uuid:=gen_random_uuid(); v_key uuid:=gen_random_uuid();
  v_first record; v_second record; v_replay record; v_other record;
  v_task jsonb; v_context jsonb; v_cycle uuid; v_task_id uuid; v_input_id uuid;
  v_before bigint; v_failed boolean; v_version integer; v_correction uuid:=gen_random_uuid();
begin
  select user_id into v_admin from public.profiles where active and role='administrador' limit 1;
  select user_id into v_user from public.profiles where active and role='usuario' limit 1;
  if v_admin is null or v_user is null then raise notice 'Parity regression skipped: requires active administrator and user fixtures'; return; end if;
  begin
    insert into public.farms(id,name) values('__parity_farm','Parity fixture');
    insert into public.lots(id,farm_id,lot_code,net_area,gross_area,furrows,selectable,agronomic_data_available)
      values('__parity_lot','__parity_farm','0001',92,100,200,true,true),('__parity_missing','__parity_farm','0002',null,100,null,true,false);
    insert into public.operations(operation_code,name,unit,task_type,allows_inputs,source_data)
      values('__parity_ha','Parity hectares','Ha','Manual',true,'{"Unidad_avance":"AREA N"}'),
        ('__parity_sc','Parity furrows','sc','Manual',false,'{"Unidad_avance":"SURCOS"}'),
        ('__parity_hours','Parity hours','Hs','Manual',false,'{}');
    insert into public.personnel(employee_code,full_name) values('__parity_p1','Parity one'),('__parity_p2','Parity two');
    insert into public.inputs(input_code,description,unit) values('__parity_input','Parity input','TN');
    insert into public.fronts(id,name,created_by) values(v_front,'__parity_front',v_user);
    perform set_config('request.jwt.claim.sub',v_user::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',v_user,'role','authenticated')::text,true);
    execute 'set local role authenticated';

    perform public.replace_front_task_members(v_front,'__parity_front',jsonb_build_array(jsonb_build_object('operation_code','__parity_ha','personnel_code','__parity_p1','person_hours',6.5)));
    assert (select person_hours=6.5 from public.front_task_members where front_id=v_front), 'Front hours were not preserved';
    v_task:=jsonb_build_object('lot_id','__parity_lot','operation_code','__parity_ha','front_id',v_front,
      'quantity',93,'declared_quantity',93,'target_quantity',92,'target_available',true,'unit','Ha','allocation_mode','Total a repartir',
      'allocations',jsonb_build_array(jsonb_build_object('personnel_code','__parity_p1','quantity',93,'person_hours',12)),
      'inputs',jsonb_build_array(jsonb_build_object('input_code','__parity_input','dose',2,'quantity',0.2,'unit','TN','dose_basis','AREA N','dose_basis_quantity',92)));
    select * into v_first from public.create_daily_report(v_key,current_date,'',jsonb_build_array(v_task));
    select work_cycle_id,id into v_cycle,v_task_id from public.report_tasks where report_id=v_first.report_id;
    select id into v_input_id from public.part_inputs where report_task_id=v_task_id;
    assert (select dose_basis='AREA N' and dose_basis_quantity=92 and actual_dose=2.173913 from public.part_inputs where id=v_input_id), 'Dose basis or TN conversion was lost';
    assert (select declared_quantity=93 from public.report_tasks where id=v_task_id), 'Declared amount was lost';
    v_context:=public.get_work_cycle_context('__parity_lot','__parity_ha');
    assert (v_context->>'completed_open_cycle')::boolean and (v_context->>'accumulated')::numeric=93, 'Excess should warn and complete the pass, without rejecting the report';
    assert (select status='Abierto' from public.work_cycles where id=v_cycle), 'Completed passes must stay open until repeated or explicitly finalized';
    select * into v_replay from public.create_daily_report(v_key,current_date,'',jsonb_build_array(v_task));
    assert v_replay.report_id=v_first.report_id and v_replay.replayed, 'Retry created a duplicate report';

    v_task:=v_task||jsonb_build_object('quantity',10,'declared_quantity',10,'start_new_cycle',true,'previous_cycle_id',v_cycle,
      'allocations',jsonb_build_array(jsonb_build_object('personnel_code','__parity_p1','quantity',10,'person_hours',12)),'inputs','[]'::jsonb);
    select * into v_second from public.create_daily_report(gen_random_uuid(),current_date,'',jsonb_build_array(v_task));
    assert (select status='Cerrado' and closed_on=current_date from public.work_cycles where id=v_cycle), 'Repeating did not finalize the completed pass';
    v_context:=public.get_work_cycle_context('__parity_lot','__parity_ha');
    assert (v_context->'open_cycle'->>'cycle_no')::integer=2 and (v_context->>'accumulated')::numeric=10, 'The new pass mixed its progress with the previous pass';
    v_failed:=false;
    begin perform public.close_work_cycle((v_context->'open_cycle'->>'id')::uuid,current_date);
    exception when raise_exception then v_failed:=true; end;
    assert v_failed, 'An incomplete pass was finalized';

    v_task:=v_task||jsonb_build_object('lot_id','__parity_missing','start_new_cycle',false,'previous_cycle_id',null,
      'inputs',jsonb_build_array(jsonb_build_object('input_code','__parity_input','dose',2,'quantity',8,'unit','TN','dose_basis','AREA N','dose_basis_quantity',null)));
    select * into v_other from public.create_daily_report(gen_random_uuid(),current_date,'',jsonb_build_array(v_task));
    v_context:=public.get_work_cycle_context('__parity_missing','__parity_ha');
    assert v_context->>'target_quantity' is null and not (v_context->>'completed_open_cycle')::boolean, 'Missing net area fell back to gross area';
    assert (select i.dose_basis_quantity is null and i.actual_dose is null and i.quantity=8 from public.part_inputs i join public.report_tasks t on t.id=i.report_task_id where t.report_id=v_other.report_id), 'Missing references invented a dose or lost manual consumption';

    v_task:=v_task||jsonb_build_object('lot_id','__parity_lot','operation_code','__parity_sc','quantity',5,'declared_quantity',5,'unit','sc','inputs','[]'::jsonb,
      'allocations',jsonb_build_array(jsonb_build_object('personnel_code','__parity_p1','quantity',3),jsonb_build_object('personnel_code','__parity_p2','quantity',2)));
    select * into v_other from public.create_daily_report(gen_random_uuid(),current_date,'',jsonb_build_array(v_task));
    assert (public.get_work_cycle_context('__parity_lot','__parity_sc')->>'target_quantity')::numeric=200, 'Furrow target does not come from the inventory';
    select count(*) into v_before from public.daily_reports;
    v_failed:=false;
    begin
      perform public.create_daily_report(gen_random_uuid(),current_date,'',jsonb_build_array(v_task||jsonb_build_object('quantity',6)));
    exception when raise_exception then v_failed:=true; end;
    assert v_failed and (select count(*)=v_before from public.daily_reports), 'A failed allocation partially saved a report';

    v_task:=v_task||jsonb_build_object('operation_code','__parity_hours','quantity',16,'declared_quantity',8,'unit','Hs','allocation_mode','Cantidad individual',
      'allocations',jsonb_build_array(jsonb_build_object('personnel_code','__parity_p1','quantity',8,'person_hours',0),jsonb_build_object('personnel_code','__parity_p2','quantity',8,'person_hours',0)));
    select * into v_other from public.create_daily_report(gen_random_uuid(),current_date,'',jsonb_build_array(v_task));
    v_context:=public.get_work_cycle_context('__parity_lot','__parity_hours');
    perform public.close_work_cycle((v_context->'open_cycle'->>'id')::uuid,current_date);
    select * into v_other from public.create_daily_report(gen_random_uuid(),current_date,'',jsonb_build_array(v_task));
    v_context:=public.get_work_cycle_context('__parity_lot','__parity_hours');
    assert (v_context->'open_cycle'->>'cycle_no')::integer=2 and (v_context->>'accumulated')::numeric=16, 'Loading a finalized task did not open a separate new pass';

    perform set_config('request.jwt.claim.sub',v_admin::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',v_admin,'role','authenticated')::text,true);
    perform public.review_daily_report(v_first.report_id);
    select jsonb_build_object('task_id',t.id,'quantity',t.quantity,'declared_quantity',t.declared_quantity,'crop',t.crop,'notes',t.notes,
      'allocations',(select jsonb_agg(to_jsonb(a)||jsonb_build_object('allocation_id',a.id)) from public.allocations a where a.report_task_id=t.id),
      'inputs',jsonb_build_array(jsonb_build_object('input_id',v_input_id,'input_code','__parity_input','dose',2,'quantity',0.3,'unit','TN','dose_basis','AREA B','dose_basis_quantity',100)))
      into v_task from public.report_tasks t where t.id=v_task_id;
    v_version:=public.correct_daily_report(v_first.report_id,v_correction,current_date,'',jsonb_build_array(v_task));
    assert (select dose_basis='AREA B' and dose_basis_quantity=100 and actual_dose=3 from public.part_inputs where id=v_input_id), 'Correction lost or failed to recalculate the dose snapshot';
    assert (select snapshot->'tasks'->0->'inputs'->0->>'dose_basis'='AREA N' from public.report_revisions where correction_key=v_correction), 'The original dose snapshot was not preserved';
    assert public.correct_daily_report(v_first.report_id,v_correction,current_date,'',jsonb_build_array(v_task))=v_version, 'Correction retry was not idempotent';

    raise exception using errcode='P7P01',message='Rollback parity fixtures';
  exception when sqlstate 'P7P01' then null;
  end;
  raise notice 'Dose snapshots, correction, RLS, idempotency, advance targets, excess, repeated passes and closure regression passed; fixtures rolled back';
end;
$parity_test$;
