import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { ArrowUp, ArrowRight, Ban, ChevronDown, ChevronsLeft, ChevronsRight, ClipboardList, Cloud, Folder, Leaf, LogOut, Plus, RefreshCw, Save, Settings, Sprout, Users } from 'lucide-react'
import { hasSupabaseConfig, supabase } from './lib/supabase'
import { CatalogSelect } from './components/CatalogSelect'
import { DoseEditor } from './components/DoseEditor'
import { StaffEditor } from './components/StaffEditor'
import { LotProgress } from './components/LotProgress'
import { defaultDoseBasis, doseBasisLabel, doseBasisOptions, doseBasisQuantity, inputSnapshot, cycleProjection, calculateActualInputDose, selectiveDoseWarning, validateSelectiveArea, supportsSelectiveArea, DOSE_CONTRACT_VERSION } from './lib/parity'
import { parseQuickEntry } from './lib/quickEntry'
import { buildDailyReportPdf } from './lib/reportPdf'
import type { InputDraft, CycleContext } from './lib/parity'

type Farm = { id: string; name: string }
type Lot = { id: string; farm_id: string; lot_code: string; lot_name: string; crop: string; variety: string; net_area: number | null; gross_area: number | null; furrows: number | null; planting_year: number | null; selectable: boolean; agronomic_data_available: boolean; totvs_location_id: string; suggested_cost_center_id: string; suggested_cost_center_name: string }
type Operation = { operation_code: string; name: string; unit: string; unit_description: string; source_data: { Unidad_avance?: string }; task_type: string; machine_groups: string[]; default_target: number | null; allows_inputs: boolean }
type CostCenter = { cost_center_id: string; name: string }
type OperationGroup = { group_code: string; name: string }
type InputCatalogItem = { input_code: string; description: string; unit: string }
type Person = { employee_code: string; full_name: string }
type Machine = { machine_code: string; operational_group: string; brand: string; model: string }
type Front = { id: string; name: string; created_by: string; active: boolean }
type FrontTaskMember = { operation_code: string; personnel_code: string; machine_code: string | null; person_hours?: number }
type FrontTaskMemberRow = FrontTaskMember & { front_id: string }
type AllocationDraft = { attendance: string; quantity: string; replacement_code: string; person_hours: string; machine_start_time: string; machine_end_time: string }
type Catalogs = { farms: Farm[]; lots: Lot[]; operations: Operation[]; personnel: Person[]; machines: Machine[]; fronts: Front[]; costCenters: CostCenter[]; groups: OperationGroup[]; inputs: InputCatalogItem[]; centerGroups: { cost_center_id: string; group_code: string }[]; groupOperations: { group_code: string; operation_code: string }[]; operationInputs: { operation_code: string; input_code: string }[] }
type Notice = { kind: 'error' | 'success' | 'warning'; text: string }
type ReportRow = Record<string, any>

const emptyCatalogs: Catalogs = { farms: [], lots: [], operations: [], personnel: [], machines: [], fronts: [], costCenters: [], groups: [], inputs: [], centerGroups: [], groupOperations: [], operationInputs: [] }
const today = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Ocurrió un error inesperado.'
}

function allocationsInvalidReplacement(details: AllocationDraft[], personnel: Person[]) {
  const activeCodes = new Set(personnel.map((person) => person.employee_code))
  return details.some((detail) => detail.replacement_code.trim() && !activeCodes.has(detail.replacement_code.trim()))
}

function taskUsesPersonHours(unit: string) {
  return !['JN', 'JORNAL', 'JORNALES', 'HS', 'H', 'HR', 'HRS', 'HORA', 'HORAS'].includes(unit.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase().replaceAll('.', ''))
}

function formatInputAmount(value: number) {
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 3 }).format(value)
}

function distributeTaskQuantity(total: number, people: string[], details: AllocationDraft[], integers: boolean) {
  const fixedTotal = details.reduce((sum, detail) => sum + (detail.attendance === 'Cantidad fija' ? Number(detail.quantity || 0) : 0), 0)
  const presentCount = details.filter((detail) => detail.attendance === 'Presente').length
  const remaining = Math.max(0, total - fixedTotal)
  const share = presentCount ? remaining / presentCount : 0
  const base = integers ? Math.floor(share) : Math.floor(share * 1000) / 1000
  const precision = integers ? 1 : 1000
  const extraShares = Math.max(0, Math.round((remaining - base * presentCount) * precision))
  let presentIndex = 0
  const result: Record<string, number> = {}
  people.forEach((personCode, index) => {
    const detail = details[index]
    if (detail.attendance === 'Ausente') result[personCode] = 0
    else if (detail.attendance === 'Cantidad fija') result[personCode] = Number(detail.quantity || 0)
    else {
      result[personCode] = base + (presentIndex < extraShares ? 1 / precision : 0)
      presentIndex += 1
    }
  })
  return result
}

function normalizedMachineGroup(group: string) {
  const normalized = group.trim().toLocaleUpperCase()
  return normalized === 'COSECHADORAS' ? 'MAQUINAS COSECHADORAS' : normalized
}

function machinesForOperation(operation: Operation | undefined, machines: Machine[]) {
  if (!operation || operation.task_type === 'Manual') return []
  if (operation.machine_groups.length === 0) return machines
  const allowedGroups = new Set(operation.machine_groups.map(normalizedMachineGroup))
  return machines.filter((machine) => allowedGroups.has(normalizedMachineGroup(machine.operational_group)))
}

function MachinePicker({
  machines,
  value,
  onChange,
  label,
  disabled = false,
}: {
  machines: Machine[]
  value: string
  onChange: (machineCode: string) => void
  label: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const selectedMachine = machines.find((machine) => machine.machine_code === value)
  const searchTerm = search.trim().toLocaleLowerCase()
  const visibleMachines = searchTerm
    ? machines.filter((machine) => `${machine.machine_code} ${machine.brand} ${machine.model} ${machine.operational_group}`.toLocaleLowerCase().includes(searchTerm))
    : machines

  return <div className="machine-picker" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
  }}>
    <button className="machine-picker-trigger" type="button" aria-label={label} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen((current) => !current)}>
      <span>{selectedMachine ? `${selectedMachine.machine_code} · ${[selectedMachine.brand, selectedMachine.model].filter(Boolean).join(' ')}` : 'Sin maquinaria'}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    {open && <div className="machine-picker-menu">
      <label className="machine-picker-search">Buscar por código, marca o modelo<input autoFocus type="search" value={search} onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }} onChange={(event) => setSearch(event.target.value)} placeholder="Ej.: 10101124 o John Deere" /></label>
      <div className="machine-picker-options" role="listbox" aria-label="Maquinaria compatible con la tarea">
        <button type="button" role="option" aria-selected={!value} className={!value ? 'selected' : ''} onClick={() => { onChange(''); setOpen(false); setSearch('') }}>Sin maquinaria</button>
        {visibleMachines.map((machine) => <button type="button" role="option" aria-selected={value === machine.machine_code} className={value === machine.machine_code ? 'selected' : ''} key={machine.machine_code} onClick={() => { onChange(machine.machine_code); setOpen(false); setSearch('') }}>
          <span>{machine.machine_code} · {[machine.brand, machine.model].filter(Boolean).join(' ')}</span>
          <small>{machine.operational_group}</small>
        </button>)}
        {visibleMachines.length === 0 && <p className="machine-picker-empty">No hay máquinas compatibles con esa búsqueda.</p>}
      </div>
      <small className="machine-picker-count">{visibleMachines.length} de {machines.length} máquinas compatibles</small>
    </div>}
  </div>
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionReady, setSessionReady] = useState(false)
  const [catalogs, setCatalogs] = useState<Catalogs>(emptyCatalogs)
  const [members, setMembers] = useState<FrontTaskMember[]>([])
  const [frontTaskCatalog, setFrontTaskCatalog] = useState<FrontTaskMemberRow[]>([])
  const [memberMachines, setMemberMachines] = useState<Record<string, string>>({})
  const [allocationDrafts, setAllocationDrafts] = useState<Record<string, AllocationDraft>>({})
  const [frontTaskMembers, setFrontTaskMembers] = useState<FrontTaskMember[]>([])
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [reportDate, setReportDate] = useState(today)
  const [serviceOrder, setServiceOrder] = useState('')
  const [farmId, setFarmId] = useState('')
  const [lotId, setLotId] = useState('')
  const [operationCode, setOperationCode] = useState('')
  const [frontId, setFrontId] = useState('')
  const [targetQuantity, setTargetQuantity] = useState('')
  const [quantity, setQuantity] = useState('')
  const [selectiveArea, setSelectiveArea] = useState('0')
  const [selectedPeople, setSelectedPeople] = useState<string[]>([])
  const [notes, setNotes] = useState('')
  const [savedReport, setSavedReport] = useState<{ report_code: string } | null>(null)
  const [appRole, setAppRole] = useState('')
  const [chosenCostCenter, setChosenCostCenter] = useState('')
  const [groupCode, setGroupCode] = useState('')
  const [inputLines, setInputLines] = useState<InputDraft[]>([])
  const [draftTasks, setDraftTasks] = useState<Record<string, unknown>[]>([])
  const [draftIdempotencyKey, setDraftIdempotencyKey] = useState('')
  const [draftFingerprint, setDraftFingerprint] = useState('')
  const [section, setSection] = useState<'reports' | 'fronts' | 'quick' | 'sent' | 'annulled'>('reports')
  const [configOpen, setConfigOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [partsView, setPartsView] = useState<'summary' | 'new'>('summary')
  const [newPartStep, setNewPartStep] = useState(1)
  const [frontsView, setFrontsView] = useState<'create' | 'manage'>('create')
  const [manualText, setManualText] = useState('')
  const [defaultPersonHours, setDefaultPersonHours] = useState('12')
  const [defaultFrontId, setDefaultFrontId] = useState('')
  const [whatsappNumber, setWhatsappNumber] = useState('')
  const [whatsappMessage, setWhatsappMessage] = useState('Parte diario {id} · {fecha}')
  const [reports, setReports] = useState<ReportRow[]>([])
  const [reportSearch, setReportSearch] = useState('')
  const [reportFrom, setReportFrom] = useState('')
  const [reportTo, setReportTo] = useState('')
  const [reportFarmFilter, setReportFarmFilter] = useState('Todas')
  const [reportLotFilter, setReportLotFilter] = useState('Todos')
  const [reportOperationFilter, setReportOperationFilter] = useState('Todas')
  const [reportStatusFilter, setReportStatusFilter] = useState('Todos')
  const [reportIdFilter, setReportIdFilter] = useState('')
  const [selectedReport, setSelectedReport] = useState<ReportRow | null>(null)
  const [selectedReportIds, setSelectedReportIds] = useState<string[]>([])
  const [correctionDraft, setCorrectionDraft] = useState<ReportRow | null>(null)
  const [cycleTotals, setCycleTotals] = useState<Record<string, number>>({})
  const [sentTo, setSentTo] = useState('')
  const [sentVia, setSentVia] = useState('WhatsApp')
  const [manageFrontId, setManageFrontId] = useState('')
  const [manageFrontName, setManageFrontName] = useState('')
  const [newFrontName, setNewFrontName] = useState('')
  const [manageOperationCode, setManageOperationCode] = useState('')
  const [frontPeopleSearch, setFrontPeopleSearch] = useState('')
  const [cycleContext, setCycleContext] = useState<CycleContext | null>(null)
  const [cycleContextKey, setCycleContextKey] = useState('')
  const [cycleLoading, setCycleLoading] = useState(false)
  const [cycleVersion, setCycleVersion] = useState(0)
  const [staffMode, setStaffMode] = useState<'fronts' | 'manual'>('fronts')
  const [includedFrontTasks, setIncludedFrontTasks] = useState<string[]>([])
  const [manualPeopleCodes, setManualPeopleCodes] = useState<string[]>([])
  const [selectedDraftKeys, setSelectedDraftKeys] = useState<string[]>([])
  const [manualFrontId, setManualFrontId] = useState('')
  const [selectedStaffRows, setSelectedStaffRows] = useState<string[]>([])
  const [allocationContext, setAllocationContext] = useState('')
  const [machineMeters, setMachineMeters] = useState<Record<string, number>>({})
  const [staffDialog, setStaffDialog] = useState<{ mode: 'add' | 'replace'; personnel: string; machine: string } | null>(null)

  useEffect(() => {
    if (!supabase) { setSessionReady(true); return }
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setSessionReady(true) })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession))
    return () => listener.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) return
    let cancelled = false
    try {
      const saved = JSON.parse(localStorage.getItem(`parte-diario:preferences:${session.user.id}`) || '{}')
      if (saved.defaultPersonHours !== undefined) setDefaultPersonHours(String(saved.defaultPersonHours))
      if (saved.defaultFrontId !== undefined) setDefaultFrontId(String(saved.defaultFrontId))
      if (saved.whatsappNumber !== undefined) setWhatsappNumber(String(saved.whatsappNumber))
      if (saved.whatsappMessage !== undefined) setWhatsappMessage(String(saved.whatsappMessage))
      if (saved.whatsappNumber !== undefined) setSentTo(String(saved.whatsappNumber))
    } catch { /* Ignore malformed local preferences and keep defaults. */ }
    if (supabase) {
      supabase.from('user_preferences').select('default_front_id,default_person_hours,whatsapp_number,whatsapp_message').eq('user_id', session.user.id).maybeSingle().then(({ data, error }) => {
        if (cancelled || error || !data) return
        setDefaultFrontId(String(data.default_front_id ?? ''))
        setDefaultPersonHours(String(data.default_person_hours ?? 12))
        setWhatsappNumber(String(data.whatsapp_number ?? ''))
        setWhatsappMessage(String(data.whatsapp_message ?? 'Parte diario {id} - {fecha}'))
        setSentTo(String(data.whatsapp_number ?? ''))
      })
    }
    return () => { cancelled = true }
  }, [session?.user.id])

  useEffect(() => {
    if (!supabase || !frontId || staffMode !== 'fronts') { setFrontTaskCatalog([]); return }
    let cancelled = false
    supabase.from('front_task_members').select('front_id,operation_code,personnel_code,machine_code,person_hours').eq('front_id', frontId)
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) { setNotice({ kind: 'error', text: `No se pudieron cargar las tareas del frente: ${error.message}` }); setFrontTaskCatalog([]); return }
        const rows = (data ?? []) as FrontTaskMemberRow[]
        setFrontTaskCatalog(rows)
        setIncludedFrontTasks([...new Set(rows.map((row) => row.operation_code))])
      })
    return () => { cancelled = true }
  }, [frontId, staffMode])

  const loadCatalogs = useCallback(async () => {
    if (!supabase || !session) return
    setLoading(true)
    setNotice(null)
    try {
      const [farms, lots, operations, personnel, machines, fronts, costCenters, groups, inputs, centerGroups, groupOperations, operationInputs] = await Promise.all([
        supabase.from('farms').select('id,name').eq('active', true).order('name'),
        supabase.from('lots').select('id,farm_id,lot_code,lot_name,crop,variety,net_area,gross_area,furrows,planting_year,selectable,agronomic_data_available,totvs_location_id,suggested_cost_center_id,suggested_cost_center_name').eq('active', true).order('lot_code'),
        supabase.from('operations').select('operation_code,name,unit,unit_description,source_data,task_type,machine_groups,default_target,allows_inputs').eq('active', true).order('operation_code'),
        supabase.from('personnel').select('employee_code,full_name').eq('active', true).order('full_name'),
        supabase.from('machines').select('machine_code,operational_group,brand,model').eq('active', true).order('machine_code'),
        supabase.from('fronts').select('id,name,created_by,active').eq('active', true).order('name'),
        supabase.from('cost_centers').select('cost_center_id,name').eq('active', true).order('cost_center_id'),
        supabase.from('operation_groups').select('group_code,name').eq('active', true).order('group_code'),
        supabase.from('inputs').select('input_code,description,unit').eq('active', true).order('description'),
        supabase.from('cost_center_operation_groups').select('cost_center_id,group_code'),
        supabase.from('operation_group_operations').select('group_code,operation_code'),
        supabase.from('operation_inputs').select('operation_code,input_code'),
      ])
      const result = [farms, lots, operations, personnel, machines, fronts, costCenters, groups, inputs, centerGroups, groupOperations, operationInputs]
      const failed = result.find((item) => item.error)
      if (failed?.error) throw failed.error
      // operation_machines expands group rules into ~29k rows; its REST response is capped, so it cannot safely drive client filtering.
      // The full rules live on operations.machine_groups and the machine catalog is small enough to load completely.
      setCatalogs({ farms: farms.data ?? [], lots: lots.data ?? [], operations: operations.data ?? [], personnel: personnel.data ?? [], machines: machines.data ?? [], fronts: fronts.data ?? [], costCenters: costCenters.data ?? [], groups: groups.data ?? [], inputs: inputs.data ?? [], centerGroups: centerGroups.data ?? [], groupOperations: groupOperations.data ?? [], operationInputs: operationInputs.data ?? [] })
    } catch (error) {
      setNotice({ kind: 'error', text: `No se pudieron cargar los datos: ${errorText(error)}` })
    } finally { setLoading(false) }
  }, [session])

  useEffect(() => {
    if (!supabase || !session) return
    supabase.rpc('get_machine_meter_values').then(({ data, error }) => {
      if (!error) setMachineMeters(Object.fromEntries((data ?? []).map((row: { machine_code: string; last_meter: number }) => [row.machine_code, Number(row.last_meter)])))
    })
  }, [session, cycleVersion])

  useEffect(() => { void loadCatalogs() }, [loadCatalogs])

  const loadReports = useCallback(async () => {
    if (!supabase || !session) return
    setLoading(true)
    const pageSize = 500
    let offset = 0
    const next: ReportRow[] = []
    let loadError: { message: string } | null = null
    while (true) {
      let request = supabase.from('daily_reports').select('id,report_code,report_sequence,report_date,service_order,document_status,pdf_version,created_by,created_at,reviewed_at,sent_at,annulled_at,annulled_by,annulment_reason,report_tasks(id,line_no,quantity,declared_quantity,selective_area,dose_contract_version,crop,notes,cost_center_context,catalog_snapshot,lot_id,operation_code,work_cycle_id,front_id,fronts(id,name),lots(id,farm_id,lot_code,lot_name,crop,variety,net_area,gross_area,furrows,farms(name)),operations(operation_code,name,unit,unit_description,source_data,task_type,machine_groups),work_cycles(cycle_no,target_quantity,target_available,unit,allocation_mode,status),allocations(id,personnel_code,machine_code,attendance,quantity,replacement_code,front_id,person_hours,machine_start_time,machine_end_time,personnel:personnel!allocations_personnel_code_fkey(employee_code,full_name),machines(machine_code,brand,model,operational_group)),part_inputs(id,input_code,dose,quantity,unit,dose_basis,dose_basis_quantity,actual_dose,dose_contract_version,inputs(input_code,description)))').order('report_date', { ascending: false }).order('id', { ascending: false }).range(offset, offset + pageSize - 1)
      if (reportFrom) request = request.gte('report_date', reportFrom)
      if (reportTo) request = request.lte('report_date', reportTo)
      if (reportStatusFilter !== 'Todos') request = request.eq('document_status', reportStatusFilter)
      const { data, error } = await request
      if (error) { loadError = error; break }
      const page = data ?? []
      next.push(...page)
      if (page.length < pageSize) break
      offset += pageSize
    }
    if (loadError) setNotice({ kind: 'error', text: `No se pudieron cargar los partes permitidos por tu cuenta: ${loadError.message}` })
    else {
      setReports(next)
      setSelectedReport((current) => current ? next.find((report) => report.id === current.id) ?? current : current)
    }
    setLoading(false)
  }, [session, reportFrom, reportTo, reportStatusFilter])

  useEffect(() => { if (section === 'reports' || section === 'sent' || section === 'annulled') void loadReports() }, [section, loadReports])

  useEffect(() => {
    const cycleIds = [...new Set((selectedReport?.report_tasks ?? []).map((task: ReportRow) => task.work_cycle_id).filter(Boolean))]
    if (!supabase || cycleIds.length === 0) { setCycleTotals({}); return }
    let cancelled = false
    supabase.rpc('get_work_cycle_totals', { p_cycle_ids: cycleIds }).then(({ data, error }) => {
      if (cancelled) return
      if (error) { setNotice({ kind: 'error', text: `No se pudo calcular el acumulado: ${error.message}` }); return }
      setCycleTotals(Object.fromEntries([...cycleIds.map((id) => [id, 0] as const), ...(data ?? []).map((row: { cycle_id: string; accumulated: number }) => [row.cycle_id, Number(row.accumulated)] as const)]))
    })
    return () => { cancelled = true }
  }, [selectedReport])

  useEffect(() => {
    if (!supabase || !session) { setAppRole(''); return }
    supabase.from('profiles').select('role').eq('user_id', session.user.id).maybeSingle()
      .then(({ data }) => setAppRole(data?.role ?? ''))
  }, [session])

  const visibleLots = useMemo(() => catalogs.lots.filter((lot) => lot.selectable && (!farmId || lot.farm_id === farmId)), [catalogs.lots, farmId])
  const selectedOperation = catalogs.operations.find((operation) => operation.operation_code === operationCode)
  const selectedFront = catalogs.fronts.find((front) => front.id === frontId)
  const selectedLot = catalogs.lots.find((lot) => lot.id === lotId)
  const effectiveCostCenter = chosenCostCenter || selectedLot?.suggested_cost_center_id || ''
  const permittedGroups = effectiveCostCenter ? catalogs.centerGroups.filter((row) => row.cost_center_id === effectiveCostCenter).map((row) => row.group_code) : []
  const visibleOperationGroups = catalogs.groups.filter((group) => permittedGroups.includes(group.group_code))
  const centerAllowedOperations = catalogs.operations.filter((operation) => {
    if (!effectiveCostCenter || catalogs.groups.length === 0) return true
    const groupsForOperation = catalogs.groupOperations.filter((row) => row.operation_code === operation.operation_code).map((row) => row.group_code)
    return groupsForOperation.length === 0 || groupsForOperation.some((group) => permittedGroups.includes(group))
  })
  const allowedOperations = centerAllowedOperations.filter((operation) => {
    if (!effectiveCostCenter || catalogs.groups.length === 0 || !groupCode) return !groupCode
    const groupsForOperation = catalogs.groupOperations.filter((row) => row.operation_code === operation.operation_code).map((row) => row.group_code)
    return groupsForOperation.includes(groupCode) && permittedGroups.includes(groupCode)
  })
  const configuredFrontTaskCodes = [...new Set(frontTaskCatalog.map((member) => member.operation_code))]
  const availableFrontTaskCodes = configuredFrontTaskCodes.filter((code) => centerAllowedOperations.some((operation) => operation.operation_code === code))
  const selectedFrontTaskCodes = availableFrontTaskCodes.filter((code) => includedFrontTasks.includes(code))
  const stagedFrontTaskCodes = draftTasks.filter((task) => task.front_id === frontId).map((task) => String(task.operation_code))
  const completedFrontTaskCodes = selectedFrontTaskCodes.filter((code) => stagedFrontTaskCodes.includes(code))
  const pendingFrontTaskCodes = selectedFrontTaskCodes.filter((code) => !stagedFrontTaskCodes.includes(code))
  const nextFrontTaskCode = pendingFrontTaskCodes[0] ?? ''
  const activeCycleContext = cycleContextKey === `${lotId}:${operationCode}` ? cycleContext : null
  const openCycle = activeCycleContext?.completed_open_cycle ? null : activeCycleContext?.open_cycle ?? null
  const projection = cycleProjection(activeCycleContext, Number(quantity || 0))
  const cycleReady = Boolean(activeCycleContext) && !cycleLoading
  const currentUnit = openCycle?.unit ?? selectedOperation?.unit ?? ''
  const personHoursEnabled = taskUsesPersonHours(currentUnit)
  const usesSharedTotal = ['SC', 'HA', 'TN'].includes(currentUnit.trim().toUpperCase())
  const allocationMode = usesSharedTotal ? 'Total a repartir' : 'Cantidad individual'
  const allocatedTotal = selectedPeople.reduce((total, code) => total + (allocationDrafts[code]?.attendance === 'Ausente' ? 0 : Number(allocationDrafts[code]?.quantity || 0)), 0)
  const eligiblePeople = selectedPeople.map((code) => catalogs.personnel.find((person) => person.employee_code === code)).filter((person): person is Person => Boolean(person))
  useEffect(() => {
    if (staffMode !== 'fronts') return
    setOperationCode(nextFrontTaskCode)
    setGroupCode('')
    setQuantity('')
    setNotes('')
    setInputLines([])
  }, [staffMode, frontId, nextFrontTaskCode])
  const selectedManageMembers = frontTaskMembers.filter((member) => member.operation_code === manageOperationCode)
  const manageOperation = catalogs.operations.find((operation) => operation.operation_code === manageOperationCode)
  const manageMachines = machinesForOperation(manageOperation, catalogs.machines)
  const matchingManagePeople = catalogs.personnel.filter((person) => `${person.full_name} ${person.employee_code}`.toLocaleLowerCase().includes(frontPeopleSearch.trim().toLocaleLowerCase()))
  const frequentInputCodes = useMemo(() => {
    const uses = new Map<string, number>()
    for (const report of reports.filter((item) => item.document_status !== 'Anulado')) for (const task of report.report_tasks ?? []) for (const input of task.part_inputs ?? []) uses.set(input.input_code, (uses.get(input.input_code) ?? 0) + 1)
    const ranked = [...uses.entries()].filter(([code]) => catalogs.inputs.some((item) => item.input_code === code)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code]) => code)
    const fallback = [...catalogs.inputs].sort((a, b) => a.description.localeCompare(b.description)).map((item) => item.input_code)
    return [...ranked, ...fallback.filter((code) => !ranked.includes(code))].slice(0, 4)
  }, [reports, catalogs.inputs])
  const visibleFronts = catalogs.fronts.filter((front) => front.id !== manualFrontId && front.name !== 'Carga manual')
  const manageableFronts = visibleFronts.filter((front) => appRole === 'administrador' || front.created_by === session?.user.id)
  const manageFront = manageableFronts.find((front) => front.id === manageFrontId)
  const eligibleMachines = machinesForOperation(selectedOperation, catalogs.machines)
  const filteredReports = useMemo(() => reports.filter((report) => {
    if (section === 'sent' && (report.document_status !== 'Enviado' || report.created_by !== session?.user.id)) return false
    if (section === 'annulled' && report.document_status !== 'Anulado') return false
    if (section === 'reports' && ['Enviado', 'Anulado'].includes(report.document_status)) return false
    if (reportFrom && report.report_date < reportFrom) return false
    if (reportTo && report.report_date > reportTo) return false
    if (reportStatusFilter !== 'Todos' && report.document_status !== reportStatusFilter) return false
    const tasks = report.report_tasks ?? []
    const farmNames = tasks.map((task: ReportRow) => catalogs.farms.find((farm) => farm.id === task.lots?.farm_id)?.name).filter(Boolean)
    const lotCodes = tasks.map((task: ReportRow) => task.lots?.lot_code).filter(Boolean)
    const operationNames = tasks.map((task: ReportRow) => task.operations?.name).filter(Boolean)
    if (reportFarmFilter !== 'Todas' && !farmNames.includes(reportFarmFilter)) return false
    if (reportLotFilter !== 'Todos' && !lotCodes.includes(reportLotFilter)) return false
    if (reportOperationFilter !== 'Todas' && !operationNames.includes(reportOperationFilter)) return false
    if (reportIdFilter.trim() && !String(report.report_code).toLocaleLowerCase().includes(reportIdFilter.trim().toLocaleLowerCase())) return false
    const query = reportSearch.trim().toLocaleLowerCase()
    if (!query) return true
    const haystack = [report.report_code, report.service_order, report.created_by, ...tasks.flatMap((task: ReportRow) => [task.lots?.lot_code, task.lots?.lot_name, catalogs.farms.find((farm) => farm.id === task.lots?.farm_id)?.name, task.operations?.name, ...(task.allocations ?? []).map((allocation: ReportRow) => allocation.personnel?.full_name), ...(task.part_inputs ?? []).map((input: ReportRow) => input.inputs?.description)])].filter(Boolean).join(' ').toLocaleLowerCase()
    return haystack.includes(query)
  }), [reports, reportFrom, reportTo, reportSearch, catalogs.farms, section, reportFarmFilter, reportLotFilter, reportOperationFilter, reportStatusFilter, reportIdFilter])
  const reportFarmOptions = [...new Set(reports.flatMap((report) => (report.report_tasks ?? []).map((task: ReportRow) => catalogs.farms.find((farm) => farm.id === task.lots?.farm_id)?.name).filter(Boolean)))].sort()
  const reportLotOptions = [...new Set(reports.flatMap((report) => (report.report_tasks ?? []).map((task: ReportRow) => task.lots?.lot_code).filter(Boolean)))].sort()
  const reportOperationOptions = [...new Set(reports.flatMap((report) => (report.report_tasks ?? []).map((task: ReportRow) => task.operations?.name).filter(Boolean)))].sort()

  async function savePreferences() {
    if (!session) return
    try {
      const preferences = { defaultPersonHours, defaultFrontId, whatsappNumber, whatsappMessage }
      localStorage.setItem(`parte-diario:preferences:${session.user.id}`, JSON.stringify(preferences))
      setSentTo(whatsappNumber)
      if (supabase) {
        setLoading(true)
        const { error } = await supabase.from('user_preferences').upsert({
          user_id: session.user.id,
          default_front_id: defaultFrontId || null,
          default_person_hours: Number(defaultPersonHours),
          whatsapp_number: whatsappNumber.trim(),
          whatsapp_message: whatsappMessage,
        }, { onConflict: 'user_id' })
        setLoading(false)
        if (error) throw error
      }
      setNotice({ kind: 'success', text: 'Configuracion guardada en tu cuenta y en este dispositivo.' })
    } catch (error) {
      setLoading(false)
      setNotice({ kind: 'error', text: `No se pudo guardar la configuracion: ${errorText(error)}` })
    }
  }

  async function ensureManualFront() {
    if (!supabase || !session) throw new Error('Iniciá sesión para continuar.')
    if (manualFrontId) return manualFrontId
    const existing = catalogs.fronts.find((front) => front.name === 'Carga manual')
    if (existing) { setManualFrontId(existing.id); setFrontId(existing.id); return existing.id }
    const { data, error } = await supabase.from('fronts').insert({ name: 'Carga manual', created_by: session.user.id }).select('id,name,created_by,active').single()
    if (error) throw new Error(`No se pudo preparar la carga manual: ${error.message}`)
    setManualFrontId(data.id)
    setFrontId(data.id)
    setCatalogs((current) => ({ ...current, fronts: [...current.fronts, data as Front] }))
    return data.id as string
  }

  function staffDetail(code: string): AllocationDraft {
    const configured = members.find((member) => member.personnel_code === code)
    const machine = memberMachines[code] || ''
    return allocationDrafts[code] ?? { attendance: 'Presente', quantity: '', replacement_code: '', person_hours: String(configured?.person_hours ?? defaultPersonHours), machine_start_time: machine && machineMeters[machine] != null ? String(machineMeters[machine]) : '', machine_end_time: '' }
  }

  function applyStaffSelection(codes: string[], reset = false, drafts = allocationDrafts) {
    const details = codes.map((code) => reset ? { ...staffDetail(code), attendance: 'Presente', quantity: '', machine_start_time: memberMachines[code] && machineMeters[memberMachines[code]] != null ? String(machineMeters[memberMachines[code]]) : '' } : drafts[code] ?? { ...staffDetail(code), quantity: usesSharedTotal ? '' : quantity })
    const fixed = details.reduce((sum, detail) => sum + (detail.attendance === 'Cantidad fija' ? Number(detail.quantity || 0) : 0), 0)
    const distributed = usesSharedTotal && fixed <= Number(quantity) ? distributeTaskQuantity(Number(quantity), codes, details, currentUnit.toUpperCase() === 'SC') : null
    setSelectedPeople(codes)
    if (staffMode === 'manual') setManualPeopleCodes(codes)
    setAllocationDrafts(Object.fromEntries(codes.map((code, index) => [code, { ...details[index], quantity: String(details[index].attendance === 'Ausente' ? 0 : distributed?.[code] ?? (reset ? Number(quantity || 0) : Number(details[index].quantity || quantity || 0))) }])))
    setSelectedStaffRows([])
  }

  function updateStaffDetail(code: string, key: keyof AllocationDraft, value: string) {
    setAllocationDrafts((current) => {
      const detail = { ...staffDetail(code), ...current[code], [key]: value }
      if (key === 'quantity' && usesSharedTotal && detail.attendance === 'Presente') detail.attendance = 'Cantidad fija'
      if (key === 'attendance' && value === 'Ausente') detail.quantity = '0'
      return { ...current, [code]: detail }
    })
  }

  function changeStaffMachine(code: string, machine: string) {
    setMemberMachines((current) => ({ ...current, [code]: machine }))
    setAllocationDrafts((current) => ({ ...current, [code]: { ...staffDetail(code), ...current[code], machine_start_time: machine && machineMeters[machine] != null ? String(machineMeters[machine]) : '', machine_end_time: '' } }))
  }

  function redistributeStaff() {
    const fixed = selectedPeople.reduce((sum, code) => sum + (staffDetail(code).attendance === 'Cantidad fija' ? Number(staffDetail(code).quantity || 0) : 0), 0)
    if (fixed > Number(quantity)) { setNotice({ kind: 'error', text: 'Las cantidades fijas superan el total realizado. Revisá las cantidades antes de redistribuir.' }); return }
    applyStaffSelection(selectedPeople)
    setNotice(null)
  }

  function confirmStaffDialog() {
    if (!staffDialog?.personnel) return
    const oldCode = staffDialog.mode === 'replace' ? selectedStaffRows[0] : ''
    const code = staffDialog.personnel
    const next = oldCode ? selectedPeople.map((item) => item === oldCode ? code : item) : [...selectedPeople, code]
    const drafts = { ...allocationDrafts, [code]: oldCode ? { ...staffDetail(oldCode), replacement_code: oldCode, person_hours: personHoursEnabled ? defaultPersonHours : '0' } : { ...staffDetail(code), quantity: usesSharedTotal ? '' : quantity } }
    drafts[code] = { ...drafts[code], machine_start_time: staffDialog.machine && machineMeters[staffDialog.machine] != null ? String(machineMeters[staffDialog.machine]) : '', machine_end_time: '' }
    setMemberMachines((current) => ({ ...current, [code]: staffDialog.machine }))
    applyStaffSelection(next, false, drafts)
    setStaffDialog(null)
  }

  async function continueToStaffStep() {
    setNotice(null)
    if (!cycleReady || !selectedOperation || !selectedLot || !quantity.trim() || !Number.isFinite(Number(quantity)) || Number(quantity) <= 0) return
    if (staffMode === 'manual') {
      try { await ensureManualFront() }
      catch (error) { setNotice({ kind: 'error', text: errorText(error) }); return }
    }
    const key = `${lotId}:${operationCode}:${quantity}`
    if (allocationContext !== key || selectedPeople.some((code) => !allocationDrafts[code]?.quantity)) {
      applyStaffSelection(selectedPeople, allocationContext !== key)
      setAllocationContext(key)
    }
    setNewPartStep(3)
  }

  function prepareManualEntry(event: FormEvent) {
    event.preventDefault()
    const raw = manualText.trim()
    if (!raw) { setNotice({ kind: 'error', text: 'Escribi el parte antes de prepararlo.' }); return }
    const parsed = parseQuickEntry(raw, { ...catalogs, fronts: visibleFronts })
    const lot = catalogs.lots.find((item) => item.id === parsed.lotId)
    const centerId = lot?.suggested_cost_center_id ?? ''
    const permitted = new Set(catalogs.centerGroups.filter((row) => row.cost_center_id === centerId).map((row) => row.group_code))
    const taskGroup = catalogs.groupOperations.find((row) => row.operation_code === parsed.operationCode && permitted.has(row.group_code))?.group_code ?? ''
    const operation = catalogs.operations.find((item) => item.operation_code === parsed.operationCode)
    const shared = ['SC', 'HA', 'TN'].includes((operation?.unit ?? '').trim().toUpperCase())
    const amount = Number(parsed.quantity || 0)
    const allocationDraft = Object.fromEntries(parsed.people.map((code) => [code, {
      attendance: 'Presente',
      quantity: parsed.quantity ? String(shared ? distributeTaskQuantity(amount, parsed.people, parsed.people.map(() => ({ attendance: 'Presente', quantity: '', replacement_code: '', person_hours: defaultPersonHours, machine_start_time: '', machine_end_time: '' })), operation?.unit.trim().toUpperCase() === 'SC')[code] : amount) : '',
      replacement_code: '', person_hours: defaultPersonHours, machine_start_time: '', machine_end_time: '',
    }]))
    setReportDate(parsed.date)
    if (parsed.serviceOrder) setServiceOrder(parsed.serviceOrder)
    setFarmId(parsed.farmId)
    setLotId(parsed.lotId)
    setChosenCostCenter('')
    setOperationCode(parsed.operationCode)
    setGroupCode(taskGroup)
    setFrontId(parsed.frontId)
    setStaffMode(parsed.frontId ? 'fronts' : 'manual')
    setManualPeopleCodes(parsed.people)
    setSelectedPeople(parsed.people)
    setQuantity(parsed.quantity)
    setNotes(parsed.notes)
    setInputLines(parsed.inputs as InputDraft[])
    setMemberMachines(parsed.machines)
    setAllocationDrafts(allocationDraft)
    setAllocationContext('')
    setSelectedStaffRows([])
    setPartsView('new')
    setNewPartStep(1)
    setSection('reports')
    const details = parsed.notices.length ? ` ${parsed.notices.join(' ')}` : ''
    setNotice({ kind: parsed.notices.length ? 'warning' : 'success', text: parsed.recognized ? `Prepare un borrador con ${parsed.recognized} coincidencias seguras. Revisalo y completa los campos faltantes antes de guardar.${details}` : `Prepare el formulario. Completa la finca, el lote y la tarea que no pude identificar con seguridad.${details}` })
  }

  useEffect(() => {
    if (staffMode === 'manual') { setMembers([]); return }
    if (!supabase || !frontId || !operationCode) { setMembers([]); setSelectedPeople([]); setMemberMachines({}); setAllocationDrafts({}); return }
    let cancelled = false
    supabase.from('front_task_members').select('operation_code,personnel_code,machine_code,person_hours').eq('front_id', frontId).eq('operation_code', operationCode).then(({ data, error }) => {
      if (cancelled) return
      if (error) { setNotice({ kind: 'error', text: `No se pudieron cargar los integrantes: ${error.message}` }); return }
      const rows = data ?? []
      setMembers(rows)
      setSelectedPeople(rows.map((member) => member.personnel_code))
      const compatible = machinesForOperation(catalogs.operations.find((operation) => operation.operation_code === operationCode), catalogs.machines)
      setMemberMachines(Object.fromEntries(rows.map((member) => [member.personnel_code, compatible.some((machine) => machine.machine_code === member.machine_code) ? member.machine_code ?? '' : ''])))
      setAllocationDrafts(Object.fromEntries(rows.map((member) => [member.personnel_code, { attendance: 'Presente', quantity: '', replacement_code: '', person_hours: String(member.person_hours ?? defaultPersonHours), machine_start_time: '', machine_end_time: '' }])))
      setAllocationContext(''); setSelectedStaffRows([])
    })
    return () => { cancelled = true }
  }, [frontId, operationCode, defaultPersonHours, staffMode])

  useEffect(() => {
    if (!supabase || !lotId || !operationCode) { setCycleContext(null); setCycleContextKey(''); setTargetQuantity(''); return }
    let cancelled = false
    setCycleLoading(true)
    supabase.rpc('get_work_cycle_context', { p_lot_id: lotId, p_operation_code: operationCode }).then(({ data, error }) => {
      if (cancelled) return
      setCycleLoading(false)
      if (error) { setCycleContext(null); setCycleContextKey(''); setNotice({ kind: 'error', text: `No se pudo consultar el avance existente: ${error.message}` }); return }
      const context = data as CycleContext
      setCycleContext(context); setCycleContextKey(`${lotId}:${operationCode}`)
      setTargetQuantity(context.target_quantity == null ? '' : String(context.target_quantity))
    })
    return () => { cancelled = true }
  }, [lotId, operationCode, cycleVersion])

  useEffect(() => { setInputLines((lines) => lines.map((line) => line.quantity_manual ? line : ({ ...line, quantity: '', quantity_manual: false }))) }, [quantity, lotId])

  useEffect(() => {
    if (!supabase || !manageFront) { setManageFrontName(''); setFrontTaskMembers([]); return }
    let cancelled = false
    Promise.all([
      supabase.from('front_task_members').select('operation_code,personnel_code,machine_code,person_hours').eq('front_id', manageFront.id),
    ]).then(([result]) => {
      if (cancelled) return
      if (result.error) { setNotice({ kind: 'error', text: `No se pudieron cargar los integrantes: ${result.error.message}` }); return }
      setManageFrontName(manageFront.name)
      setFrontTaskMembers(result.data ?? [])
      setManageOperationCode((current) => current || catalogs.operations[0]?.operation_code || '')
    })
    return () => { cancelled = true }
  }, [manageFrontId, manageFront?.name, catalogs.operations])

  useEffect(() => {
      setFarmId(''); setLotId(''); setOperationCode(''); setFrontId(''); setTargetQuantity(''); setQuantity(''); setSelectedPeople([]); setMemberMachines({}); setAllocationDrafts({}); setInputLines([]); setSavedReport(null); setDraftTasks([]); setDraftIdempotencyKey(''); setDraftFingerprint(''); setPartsView('summary'); setNewPartStep(1)
  }, [session?.user.id])

  useEffect(() => { setChosenCostCenter(''); setGroupCode('') }, [lotId])

  async function signIn(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setLoading(true); setNotice(null)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    if (error) setNotice({ kind: 'error', text: error.message })
    setLoading(false)
  }

  async function signOut() {
    if (!supabase) return
    await supabase.auth.signOut()
    setCatalogs(emptyCatalogs); setNotice(null)
  }

  async function createFront(event: FormEvent) {
    event.preventDefault()
    if (!supabase || !session || !newFrontName.trim()) return
    setLoading(true); setNotice(null)
    const { data, error } = await supabase.from('fronts').insert({ name: newFrontName.trim(), created_by: session.user.id }).select('id').single()
    if (error) setNotice({ kind: 'error', text: `No se pudo crear el frente: ${error.message}` })
    else {
      setNewFrontName(''); setManageFrontId(data.id); setSection('fronts'); setFrontsView('manage')
      await loadCatalogs()
      setNotice({ kind: 'success', text: 'Frente creado. Ahora podés asignarle personal y maquinaria.' })
    }
    setLoading(false)
  }

  async function saveFront(event: FormEvent) {
    event.preventDefault()
    if (!supabase || !manageFront) return
    setLoading(true); setNotice(null)
    const { error } = await supabase.rpc('replace_front_task_members', {
      p_front_id: manageFront.id,
      p_front_name: manageFrontName.trim(),
      p_members: frontTaskMembers,
    })
    if (error) setNotice({ kind: 'error', text: `No se pudo guardar el frente y sus equipos: ${error.message}` })
    await loadCatalogs()
    if (!error) setNotice({ kind: 'success', text: 'Frente y equipos por tarea guardados.' })
    setLoading(false)
  }

  async function deactivateFront() {
    if (!supabase || !manageFront || !window.confirm(`¿Desactivar el frente “${manageFront.name}”?`)) return
    setLoading(true); setNotice(null)
    const { error } = await supabase.from('fronts').update({ active: false }).eq('id', manageFront.id)
    if (error) setNotice({ kind: 'error', text: `No se pudo desactivar el frente: ${error.message}` })
    else setManageFrontId('')
    await loadCatalogs()
    if (!error) setNotice({ kind: 'success', text: 'Frente desactivado.' })
    setLoading(false)
  }

  async function saveReport(event: FormEvent) {
    event.preventDefault()
    if (!supabase || !selectedOperation || !selectedLot || !selectedFront) return
    const people = selectedPeople
    const selectiveAreaValue = Number(selectiveArea || 0)
    if (!validateSelectiveArea(selectiveAreaValue)) {
      setNotice({ kind: 'error', text: 'El manchoneo/selectivo debe ser cero o positivo y avanzar de a 0,1 Ha.' }); return
    }
    const inputSnapshots = inputLines.map((line) => inputSnapshot(line, selectedLot, Number(quantity), currentUnit, defaultDoseBasis(selectedLot, selectedOperation, catalogs.operations.map((item) => item.unit)), selectiveAreaValue))
    if (people.length === 0) {
      setNotice({ kind: 'error', text: 'Seleccioná al menos una persona.' }); return
    }
    const totalAmount = Number(quantity)
    if (usesSharedTotal && (!quantity.trim() || !Number.isFinite(totalAmount) || totalAmount <= 0)) {
      setNotice({ kind: 'error', text: `Ingresá la cantidad total realizada en ${currentUnit}.` }); return
    }
    const unit = (openCycle?.unit ?? selectedOperation.unit).trim().toLocaleUpperCase()
    const integerAllocation = unit === 'SC'
    if (selectedOperation.task_type === 'Manual' && people.some((personCode) => memberMachines[personCode])) {
      setNotice({ kind: 'error', text: 'La tarea seleccionada es manual y no admite maquinaria.' }); return
    }
    if (people.some((personCode) => memberMachines[personCode] && !eligibleMachines.some((machine) => machine.machine_code === memberMachines[personCode]))) {
      setNotice({ kind: 'error', text: 'Hay una máquina que no corresponde al grupo permitido para esta tarea.' }); return
    }
    if (inputLines.length && !selectedOperation.allows_inputs) {
      setNotice({ kind: 'error', text: 'La tarea elegida no admite insumos.' }); return
    }
    if (new Set(inputLines.map((line) => line.input_code)).size !== inputLines.length) {
      setNotice({ kind: 'error', text: 'No repitas un insumo en la misma tarea.' }); return
    }
    const compatibleInputCodes = catalogs.operationInputs.filter((row) => row.operation_code === operationCode).map((row) => row.input_code)
    if (compatibleInputCodes.length && inputLines.some((line) => !compatibleInputCodes.includes(line.input_code))) {
      setNotice({ kind: 'error', text: 'Hay un insumo que no corresponde a esta tarea.' }); return
    }
    if (inputSnapshots.some((line) => !Number.isFinite(line.dose) || line.dose < 0 || !Number.isFinite(line.quantity) || line.quantity < 0)) {
      setNotice({ kind: 'error', text: 'Revisá la dosis y la cantidad de los insumos.' }); return
    }
    const details = people.map((personCode) => allocationDrafts[personCode] ?? { attendance: 'Presente', quantity: '', replacement_code: '', person_hours: defaultPersonHours, machine_start_time: '', machine_end_time: '' })
    if (details.some((detail) => detail.attendance === 'Cantidad fija' && (!detail.quantity.trim() || !Number.isFinite(Number(detail.quantity)) || Number(detail.quantity) < 0))) {
      setNotice({ kind: 'error', text: 'Ingresá una cantidad válida para cada persona con cantidad fija.' }); return
    }
    if (usesSharedTotal) {
      const fixedTotal = details.reduce((sum, detail) => sum + (detail.attendance === 'Cantidad fija' ? Number(detail.quantity) : 0), 0)
      const presentCount = details.filter((detail) => detail.attendance === 'Presente').length
      if (fixedTotal > totalAmount + 0.001) {
        setNotice({ kind: 'error', text: 'Las cantidades fijas superan el total realizado.' }); return
      }
      if (presentCount === 0 && Math.abs(fixedTotal - totalAmount) > 0.001) {
        setNotice({ kind: 'error', text: 'Sin personas presentes, las cantidades fijas deben cubrir el total realizado.' }); return
      }
      if (integerAllocation && details.some((detail) => detail.attendance === 'Cantidad fija' && !Number.isInteger(Number(detail.quantity)))) {
        setNotice({ kind: 'error', text: 'Las cantidades fijas en surcos deben ser enteras.' }); return
      }
    } else if (details.some((detail) => detail.attendance !== 'Ausente' && (!detail.quantity.trim() || !Number.isFinite(Number(detail.quantity)) || Number(detail.quantity) < 0))) {
      setNotice({ kind: 'error', text: 'Ingresá una cantidad válida para cada persona presente.' }); return
    }
    if (!usesSharedTotal && integerAllocation && details.some((detail) => detail.attendance !== 'Ausente' && !Number.isInteger(Number(detail.quantity)))) {
      setNotice({ kind: 'error', text: 'Las cantidades por persona en surcos deben ser enteras.' }); return
    }
    if (details.some((detail) => !Number.isFinite(Number(detail.person_hours)) || Number(detail.person_hours) < 0)) {
      setNotice({ kind: 'error', text: 'Las horas por persona deben ser un número válido.' }); return
    }
    if (allocationsInvalidReplacement(details, catalogs.personnel)) {
      setNotice({ kind: 'error', text: 'Elegí una persona activa como reemplazo o dejá el campo vacío.' }); return
    }
    if (details.some((detail) => Boolean(detail.machine_start_time) !== Boolean(detail.machine_end_time) || (detail.machine_start_time && (!Number.isInteger(Number(detail.machine_start_time)) || !Number.isInteger(Number(detail.machine_end_time)) || Number(detail.machine_end_time) < Number(detail.machine_start_time))))) {
      setNotice({ kind: 'error', text: 'Las lecturas de máquina deben ser enteras, estar completas y terminar después del inicio.' }); return
    }
    const editedTotal = details.reduce((sum, detail) => sum + (detail.attendance === 'Ausente' ? 0 : Number(detail.quantity || 0)), 0)
    if (usesSharedTotal && Math.abs(editedTotal - totalAmount) > 0.001) { setNotice({ kind: 'error', text: 'La distribución no coincide con la cantidad del parte. Usá Redistribuir saldo.' }); return }
    const allocations = people.map((personCode, index) => {
      const detail = details[index]
      const assignedMachine = selectedOperation.task_type === 'Manual' ? '' : memberMachines[personCode] ?? ''
      const assignedQuantity = detail.attendance === 'Ausente' ? 0 : Number(detail.quantity)
      return {
        personnel_code: personCode,
        machine_code: assignedMachine,
        attendance: detail.attendance,
        quantity: assignedQuantity,
        replacement_code: detail.replacement_code,
        front_id: frontId,
        person_hours: personHoursEnabled ? Number(detail.person_hours) : 0,
        machine_start_time: assignedMachine && detail.machine_start_time ? Number(detail.machine_start_time) : null,
        machine_end_time: assignedMachine && detail.machine_end_time ? Number(detail.machine_end_time) : null,
      }
    })
    const taskQuantity = allocations.reduce((total, allocation) => total + allocation.quantity, 0)
    if (taskQuantity <= 0) {
      setNotice({ kind: 'error', text: 'La suma de cantidades de las personas debe ser mayor que cero.' }); return
    }
    if (integerAllocation && allocations.some((allocation) => !Number.isInteger(allocation.quantity))) {
      setNotice({ kind: 'error', text: 'La distribución en surcos debe usar cantidades enteras.' }); return
    }
    if (selectedOperation.machine_groups.length && !people.some((personCode, index) => details[index].attendance !== 'Ausente' && memberMachines[personCode])) {
      setNotice({ kind: 'error', text: 'Asigná al menos una máquina compatible a las personas que la necesitan.' }); return
    }
    if (draftTasks.some((task) => task.lot_id === lotId && task.operation_code === operationCode)) {
      setNotice({ kind: 'error', text: 'Ese lote y tarea ya están incluidos en este parte.' }); return
    }
    const suggestedCenter = selectedLot.suggested_cost_center_id || ''
    const selectedCenter = effectiveCostCenter
    const selectedCenterName = catalogs.costCenters.find((center) => center.cost_center_id === selectedCenter)?.name ?? selectedLot.suggested_cost_center_name ?? ''
    const payload: Record<string, unknown> = {
      lot_id: lotId,
      operation_code: operationCode,
      front_id: frontId,
      quantity: taskQuantity,
      declared_quantity: Number(quantity),
      selective_area: selectiveAreaValue,
      dose_contract_version: DOSE_CONTRACT_VERSION,
      cycle_warning: activeCycleContext?.completed_open_cycle ? `La pasada ${activeCycleContext.open_cycle?.cycle_no} alcanzó el objetivo. Esta carga se guardará como pasada ${activeCycleContext.next_cycle_no}.` : '',
      start_new_cycle: activeCycleContext?.completed_open_cycle ?? false,
      previous_cycle_id: activeCycleContext?.completed_open_cycle ? activeCycleContext.open_cycle?.id : null,
      target_quantity: targetQuantity.trim() ? Number(targetQuantity) : 0,
      target_available: activeCycleContext?.target_quantity != null,
      unit: openCycle?.unit ?? selectedOperation.unit,
      allocation_mode: allocationMode,
      crop: selectedLot.crop,
      notes: notes.trim(),
      allocations,
      inputs: inputSnapshots,
      cost_center_context: {
        suggested: { id: suggestedCenter, name: selectedLot.suggested_cost_center_name || '' },
        selected: { id: selectedCenter, name: selectedCenterName },
        source: suggestedCenter ? 'totvs_location' : 'manual',
        changed: Boolean(suggestedCenter && selectedCenter !== suggestedCenter),
      },
    }
    setDraftTasks((current) => [...current, payload])
    const nextQueuedTask = staffMode === 'fronts' ? pendingFrontTaskCodes.find((code) => code !== operationCode) : undefined
    if (nextQueuedTask) {
      setOperationCode(nextQueuedTask)
      setNewPartStep(2)
      setNotice({ kind: 'success', text: `Tarea ${operationCode} agregada. El sistema continúa con la siguiente tarea del frente.` })
    } else {
      setNewPartStep(4)
      setNotice({ kind: 'success', text: `Tarea agregada al borrador (${draftTasks.length + 1}). Revisá el parte completo antes de guardarlo.` })
    }
    setQuantity(''); setSelectiveArea('0'); setNotes(''); setInputLines([])
    return
  }

  async function submitDraft() {
    if (!supabase || draftTasks.length === 0) return
    setLoading(true); setNotice(null); setSavedReport(null)
    const originalFingerprint = JSON.stringify({ reportDate, serviceOrder: serviceOrder.trim(), tasks: draftTasks })
    // Preserve the key after a lost response; a retry must replay the same report.
    if (!(draftIdempotencyKey && draftFingerprint === originalFingerprint)) {
      const contexts = await Promise.all(draftTasks.map((task) => supabase!.rpc('get_work_cycle_context', { p_lot_id: task.lot_id, p_operation_code: task.operation_code })))
      const failed = contexts.find((result) => result.error)
      if (failed?.error) { setLoading(false); setNotice({ kind: 'error', text: `No se pudo actualizar el avance: ${failed.error.message}` }); return }
      let changed = false
      const updated = draftTasks.map((task, index) => {
        const context = contexts[index].data as CycleContext
        const repeat = context.completed_open_cycle
        const previous = repeat ? context.open_cycle?.id : null
        if (Boolean(task.start_new_cycle) === repeat && (!repeat || task.previous_cycle_id === previous)) return task
        changed = true
        return { ...task, start_new_cycle: repeat, previous_cycle_id: previous, cycle_warning: repeat ? `La pasada ${context.open_cycle?.cycle_no} ya alcanzó el objetivo. Esta tarea se guardar? como pasada ${context.next_cycle_no}.` : 'El avance cambió y la pasada actual volvió a tener saldo; esta tarea se sumará a ella.' }
      })
      if (changed) { setDraftTasks(updated); setLoading(false); setNotice({ kind: 'warning', text: 'El avance cambió desde que preparaste el borrador. Revisá los avisos de las tareas y volvé a pulsar Guardar parte completo.' }); return }
    }
    const fingerprint = JSON.stringify({ reportDate, serviceOrder: serviceOrder.trim(), tasks: draftTasks })
    const idempotencyKey = draftIdempotencyKey && draftFingerprint === fingerprint ? draftIdempotencyKey : crypto.randomUUID()
    setDraftIdempotencyKey(idempotencyKey); setDraftFingerprint(fingerprint)
    const rpcTasks = draftTasks.map((task) => {
      const taskInputs = (task.inputs ?? []) as Record<string, unknown>[]
      const costCenter = (task.cost_center_context ?? {}) as Record<string, unknown>
      return {
        ...task,
        cost_center_context: { ...costCenter, _dose_contract_version: DOSE_CONTRACT_VERSION, _selective_area_v2: Number(task.selective_area ?? 0) },
        inputs: taskInputs.map(({ dose_basis_quantity: _doseBasisQuantity, ...input }) => input),
      }
    })
    const { data, error } = await supabase.rpc('create_daily_report', {
      p_idempotency_key: idempotencyKey,
      p_report_date: reportDate,
      p_service_order: serviceOrder.trim(),
      p_tasks: rpcTasks,
    })
    if (error) {
      setNotice({ kind: 'error', text: `No se pudo guardar el parte: ${error.message}` })
      if (error.code) { setDraftIdempotencyKey(''); setDraftFingerprint(''); setCycleVersion((version) => version + 1) }
    }
    else {
      const report = Array.isArray(data) ? data[0] : data
      setSavedReport(report)
      setNotice({ kind: 'success', text: `Parte ${report?.report_code ?? ''} guardado correctamente.` })
      setDraftTasks([]); setDraftIdempotencyKey(''); setDraftFingerprint(''); setQuantity(''); setNotes(''); setServiceOrder(''); setNewPartStep(1); setPartsView('summary'); setCycleVersion((version) => version + 1); await loadReports()
    }
    setLoading(false)
  }

  function discardDraft() {
    if (!draftTasks.length || window.confirm('¿Descartar todas las tareas de este borrador?')) {
      setDraftTasks([]); setSelectedDraftKeys([]); setDraftIdempotencyKey(''); setDraftFingerprint(''); setServiceOrder('')
      setFrontId(''); setOperationCode(''); setGroupCode(''); setManualPeopleCodes([])
      setStaffMode('fronts'); setNewPartStep(1)
      setNotice({ kind: 'success', text: 'Borrador descartado.' })
    }
  }

  function buildReportExchange(report: ReportRow) {
    const installationId = localStorage.getItem('parte-diario-installation-id') || crypto.randomUUID()
    localStorage.setItem('parte-diario-installation-id', installationId)
    const payload = {
      schema: 'asistente-parte-diario', schema_version: 1, dose_contract_version: DOSE_CONTRACT_VERSION, source_id: installationId,
        report: { report_code: report.report_code, created_by: report.created_by, report_date: report.report_date, service_order: report.service_order, document_status: report.document_status },
      tasks: (report.report_tasks ?? []).map((task: ReportRow) => ({
        part: { lot_key: task.lot_id, operation_key: task.operation_code, unit: task.work_cycles?.unit ?? task.operations?.unit ?? '', allocation_mode: task.work_cycles?.allocation_mode ?? 'Total a repartir', quantity: Number(task.quantity), declared_quantity: task.declared_quantity ?? null, selective_area: Number(task.selective_area ?? 0), dose_contract_version: task.dose_contract_version ?? 1, crop: task.crop ?? '', notes: task.notes ?? '', target_quantity: task.work_cycles?.target_available === false ? null : task.work_cycles?.target_quantity ?? null, cycle_no: task.work_cycles?.cycle_no ?? null, cost_center_context: task.cost_center_context ?? {} },
        allocations: (task.allocations ?? []).map((allocation: ReportRow) => ({ personnel_key: allocation.personnel_code, machine_key: allocation.machine_code, attendance: allocation.attendance, quantity: Number(allocation.quantity), replacement_key: allocation.replacement_code, person_hours: Number(allocation.person_hours), machine_start_time: allocation.machine_start_time, machine_end_time: allocation.machine_end_time })),
      inputs: (task.part_inputs ?? []).map((input: ReportRow) => ({ input_key: input.input_code, dose: Number(input.dose), quantity: Number(input.quantity), unit: input.unit, dose_basis: input.dose_basis || '', dose_basis_quantity: input.dose_basis_quantity ?? null, actual_dose: input.actual_dose ?? null, dose_contract_version: input.dose_contract_version ?? 1 })),
        catalogs: { lot: task.lots ?? {}, operation: task.operations ?? {}, people: Object.fromEntries((task.allocations ?? []).map((row: ReportRow) => [row.personnel_code, row.personnel ?? {}])), machines: Object.fromEntries((task.allocations ?? []).filter((row: ReportRow) => row.machine_code).map((row: ReportRow) => [row.machine_code, row.machines ?? {}])), inputs: Object.fromEntries((task.part_inputs ?? []).map((row: ReportRow) => [row.input_code, row.inputs ?? {}])) },
      })),
    }
    const json = JSON.stringify(payload)
    if (new TextEncoder().encode(json).byteLength > 5 * 1024 * 1024) throw new Error('El JSON supera el límite de 5 MB.')
    if (!payload.tasks.length || payload.tasks.length > 1000) throw new Error('La cantidad de tareas no es válida para exportar.')
    return json
  }

  function downloadReportExchange(report: ReportRow) {
    let json: string
    try { json = buildReportExchange(report) } catch (error) { setNotice({ kind: 'error', text: errorText(error) }); return }
    const blob = new Blob([JSON.stringify(JSON.parse(json), null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a')
    anchor.href = url; anchor.download = `${report.report_code}.parte_diario_v1.json`; anchor.click(); URL.revokeObjectURL(url)
  }

  async function buildReportPdf(report: ReportRow) {
    if (!['Revisado', 'Enviado'].includes(report.document_status)) throw new Error('El PDF solo se genera para un parte revisado o enviado.')
    const json = buildReportExchange(report)
    return buildDailyReportPdf(report, json)
  }

  async function downloadReportPdf(report: ReportRow) {
    try {
      const file = await buildReportPdf(report); const url = URL.createObjectURL(file); const anchor = document.createElement('a')
      anchor.href = url; anchor.download = file.name; anchor.click(); URL.revokeObjectURL(url)
    } catch (error) { setNotice({ kind: 'error', text: `No se pudo generar el PDF: ${errorText(error)}` }) }
  }

  async function shareReportPdf(report: ReportRow) {
    try {
      const file = await buildReportPdf(report)
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: `Parte ${report.report_code}` })
      else { await downloadReportPdf(report); setNotice({ kind: 'success', text: 'Este dispositivo no ofrece compartir archivos; se descargó el PDF como alternativa.' }) }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setNotice({ kind: 'error', text: `No se pudo compartir el PDF: ${errorText(error)}` })
    }
  }

  async function sendReportWhatsApp(report: ReportRow) {
    try {
      const file = await buildReportPdf(report)
      const date = new Date(report.report_date + 'T12:00:00').toLocaleDateString('es-AR')
      const message = whatsappMessage.replaceAll('{id}', report.report_code).replaceAll('{fecha}', date)
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `Parte ${report.report_code}`, text: message })
        return
      }
      const url = URL.createObjectURL(file)
      const anchor = document.createElement('a')
      anchor.href = url; anchor.download = file.name; anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      const phone = whatsappNumber.replace(/\D/g, '')
      const target = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
      window.open(target, '_blank', 'noopener,noreferrer')
      setNotice({ kind: 'success', text: 'El PDF se descargó y WhatsApp se abrió con el mensaje preparado. Adjuntá el archivo y confirmá el envío cuando lo hayas enviado.' })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setNotice({ kind: 'error', text: `No se pudo preparar WhatsApp: ${errorText(error)}` })
    }
  }

  async function reviewReport(report: ReportRow) {
    if (!supabase || appRole !== 'administrador') return
    if (!window.confirm(`¿Guardar una instantánea de revisión y habilitar el PDF de ${report.report_code}?`)) return
    const { error } = await supabase.rpc('review_daily_report', { p_report_id: report.id })
    if (error) setNotice({ kind: 'error', text: `No se pudo revisar el parte: ${error.message}` })
    else { setNotice({ kind: 'success', text: 'Revisión guardada. El número de versión del PDF fue actualizado.' }); await loadReports() }
  }

  async function saveReportCorrection() {
    if (!supabase || appRole !== 'administrador' || !correctionDraft) return
    const report = correctionDraft
    if ((report.report_tasks ?? []).some((task: ReportRow) => !validateSelectiveArea(Number(task.selective_area ?? 0)))) {
      setNotice({ kind: 'error', text: 'El manchoneo/selectivo debe ser cero o positivo y avanzar de a 0,1 Ha.' }); return
    }
    const tasks = (report.report_tasks ?? []).map((task: ReportRow) => ({
      dose_contract_version: Number(task.dose_contract_version ?? (Number(task.selective_area ?? 0) > 0 ? DOSE_CONTRACT_VERSION : 1)),
      task_id: task.id,
      quantity: Number(task.quantity),
      declared_quantity: task.declared_quantity ?? null,
      selective_area: Number(task.selective_area ?? 0),
      crop: task.crop ?? '',
      notes: task.notes ?? '',
      cost_center_context: { ...(task.cost_center_context ?? {}), _dose_contract_version: Number(task.dose_contract_version ?? (Number(task.selective_area ?? 0) > 0 ? DOSE_CONTRACT_VERSION : 1)), _selective_area_v2: Number(task.selective_area ?? 0) },
      allocations: (task.allocations ?? []).map((row: ReportRow) => ({
        allocation_id: row.id, personnel_code: row.personnel_code, machine_code: row.machine_code ?? '',
        attendance: row.attendance, quantity: Number(row.quantity), replacement_code: row.replacement_code ?? '',
        front_id: row.front_id ?? task.front_id, person_hours: Number(row.person_hours),
        machine_start_time: row.machine_start_time, machine_end_time: row.machine_end_time,
      })),
      inputs: (task.part_inputs ?? []).map((row: ReportRow) => ({
        input_id: row.id, input_code: row.input_code, dose: Number(row.dose), quantity: Number(row.quantity), unit: row.unit, dose_basis: row.dose_basis || '', dose_basis_quantity: row.dose_basis_quantity ?? null,
      })),
    }))
    if (!window.confirm(`¿Guardar la corrección atómica de ${report.report_code}? Las tareas marcadas se quitarán; se conservará una instantánea completa y el parte deberá revisarse de nuevo.`)) return
    setLoading(true)
    const correctionPayload = { p_report_id: report.id, p_report_date: report.report_date, p_service_order: report.service_order ?? '', p_tasks: tasks, p_delete_task_ids: report.deleted_task_ids ?? [] }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(correctionPayload)))
    const fingerprint = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('').slice(0, 32)
    const correctionKey = `${fingerprint.slice(0, 8)}-${fingerprint.slice(8, 12)}-5${fingerprint.slice(13, 16)}-a${fingerprint.slice(17, 20)}-${fingerprint.slice(20, 32)}`
    const { error } = await supabase.rpc('correct_daily_report_with_removals', {
      ...correctionPayload,
      p_correction_key: correctionKey,
    })
    setLoading(false)
    if (error) setNotice({ kind: 'error', text: `No se pudo corregir el parte: ${error.message}` })
    else { setCorrectionDraft(null); setSelectedReport(null); setNotice({ kind: 'success', text: 'Corrección guardada en una transacción. El PDF anterior quedó invalidado; el parte requiere una nueva revisión.' }); await loadReports() }
  }

  function removeCorrectionTask(taskId: string) {
    if (!correctionDraft) return
    const deletedTaskIds = [...new Set([...(correctionDraft.deleted_task_ids ?? []), taskId])]
    const remaining = (correctionDraft.report_tasks ?? []).filter((task: ReportRow) => !deletedTaskIds.includes(task.id))
    if (remaining.length === 0) {
      setNotice({ kind: 'warning', text: 'Una corrección debe conservar al menos una tarea en el parte.' })
      return
    }
    setCorrectionDraft({ ...correctionDraft, deleted_task_ids: deletedTaskIds })
  }

  async function closeCycle(cycleId: string) {
    if (!supabase) return
    setLoading(true)
    const { error } = await supabase.rpc('close_work_cycle', { p_cycle_id: cycleId, p_closed_on: today() })
    setLoading(false)
    if (error) setNotice({ kind: 'warning', text: error.message })
    else { setNotice({ kind: 'success', text: 'Tarea finalizada en este lote. La próxima carga abrirá una nueva pasada.' }); setCycleVersion((version) => version + 1); await loadReports() }
  }

  function patchCorrectionInput(task: ReportRow, row: ReportRow, patch: ReportRow) {
    const updated = { ...row, ...patch }
    if (Object.hasOwn(patch, 'dose_basis')) {
      const lot = { ...task.lots, ...task.catalog_snapshot?.lot }
      updated.dose_basis_quantity = doseBasisQuantity(updated.dose_basis, lot, Number(task.declared_quantity ?? task.quantity), task.work_cycles?.unit || task.operations?.unit || '', Number(task.selective_area ?? 0), Number(task.dose_contract_version ?? 1))
    }
    const basis = Number(updated.dose_basis_quantity)
    updated.actual_dose = basis > 0 ? calculateActualInputDose(Number(updated.quantity), basis, updated.unit) : null
    patchCorrectionRow(task.id, 'part_inputs', row.id, updated)
  }

  async function confirmReportSent(report: ReportRow) {
    if (!supabase || !window.confirm(`¿Confirmás que ${report.report_code} ya fue enviado por ${sentVia}${sentTo.trim() ? ` a ${sentTo.trim()}` : ''}? Esta acción cambia el estado documental.`)) return
    const { error } = await supabase.rpc('confirm_daily_report_sent', { p_report_id: report.id, p_sent_to: sentTo.trim(), p_sent_via: sentVia.trim() })
    if (error) setNotice({ kind: 'error', text: `No se pudo registrar el envío: ${error.message}` })
    else { setNotice({ kind: 'success', text: 'Envío confirmado y registrado.' }); setSentTo(''); await loadReports() }
  }

  async function annulReport(report: ReportRow) {
    if (!supabase || !['Enviado'].includes(report.document_status)) return
    const reason = window.prompt(`Motivo de anulación del parte ${report.report_code} (opcional):`, '')
    if (reason === null) return
    if (!window.confirm(`¿Anular el parte enviado ${report.report_code}? Se conservará como registro histórico y dejará de sumar al avance.`)) return
    setLoading(true)
    const { data, error } = await supabase.rpc('annul_daily_report', { p_report_id: report.id, p_reason: reason.trim() })
    setLoading(false)
    if (error) {
      setNotice({ kind: 'error', text: `No se pudo anular el parte: ${error.message}` })
      return
    }
    const skipped = Number(data?.cycles_not_reopened_due_to_another_open_pass ?? 0)
    setSelectedReport(null)
    setCorrectionDraft(null)
    setCycleVersion((version) => version + 1)
    setSection('annulled')
    setNotice({ kind: 'success', text: skipped ? `Parte anulado. ${skipped} ciclo(s) incompleto(s) permanecen cerrados porque ya hay otra pasada abierta para el mismo lote y tarea.` : `Parte ${report.report_code} anulado. El historial se conservó y sus cantidades ya no cuentan en el avance.` })
  }

  async function deleteSelectedReports() {
    if (!supabase || appRole !== 'administrador' || selectedReportIds.length === 0) return
    const count = selectedReportIds.length
    if (!window.confirm(`Eliminar ${count} parte(s) pendiente(s)? Esta accion no se puede deshacer. Los enviados o con historial de envio no se eliminaran.`)) return
    setLoading(true)
    const { data, error } = await supabase.rpc('delete_draft_daily_reports', { p_report_ids: selectedReportIds })
    setLoading(false)
    if (error) {
      setNotice({ kind: 'error', text: `No se pudieron eliminar los partes: ${error.message}` })
      return
    }
    setSelectedReportIds([])
    setNotice({ kind: 'success', text: `${Number(data ?? 0)} parte(s) eliminado(s).` })
    setCycleVersion((version) => version + 1)
    await loadReports()
  }

  function patchCorrectionTask(taskId: string, patch: ReportRow) {
    setCorrectionDraft((current) => current && ({ ...current, report_tasks: current.report_tasks.map((task: ReportRow) => {
      if (task.id !== taskId) return task
      const updated = { ...task, ...patch }
      if (Object.hasOwn(patch, 'selective_area') && Number(updated.selective_area) > 0) updated.dose_contract_version = DOSE_CONTRACT_VERSION
      if (Object.hasOwn(patch, 'quantity') && task.work_cycles?.allocation_mode === 'Total a repartir') updated.declared_quantity = Number(patch.quantity)
      if (Object.hasOwn(patch, 'declared_quantity') || Object.hasOwn(patch, 'selective_area') || (Object.hasOwn(patch, 'quantity') && task.work_cycles?.allocation_mode === 'Total a repartir')) {
        updated.part_inputs = (task.part_inputs ?? []).map((input: ReportRow) => {
          if (!input.dose_basis) return input
          const lot = { gross_area: Number(task.lots?.gross_area ?? task.catalog_snapshot?.lot?.gross_area) || null, net_area: Number(task.lots?.net_area ?? task.catalog_snapshot?.lot?.net_area) || null, furrows: Number(task.lots?.furrows ?? task.catalog_snapshot?.lot?.furrows) || null }
          const basis = doseBasisQuantity(input.dose_basis, lot, Number(updated.declared_quantity ?? updated.quantity), task.work_cycles?.unit || task.operations?.unit || '', Number(updated.selective_area ?? 0), Number(updated.dose_contract_version ?? 1))
          return { ...input, dose_basis_quantity: basis != null && basis > 0 ? basis : null, actual_dose: basis != null && basis > 0 ? calculateActualInputDose(Number(input.quantity), basis, input.unit) : null }
        })
      }
      return updated
    }) }))
  }

  function patchCorrectionRow(taskId: string, collection: 'allocations' | 'part_inputs', rowId: string, patch: ReportRow) {
    setCorrectionDraft((current) => current && ({ ...current, report_tasks: current.report_tasks.map((task: ReportRow) => task.id === taskId ? { ...task, [collection]: task[collection].map((row: ReportRow) => row.id === rowId ? { ...row, ...patch } : row) } : task) }))
  }

  if (!hasSupabaseConfig) return <main className="setup-screen"><section className="setup-card"><div className="brand-mark"><Leaf size={22} /></div><span className="eyebrow">ASISTENTE DE CAMPO</span><h1>Configurá la conexión</h1><p>Copiá <code>.env.example</code> como <code>.env.local</code> y agregá la URL del proyecto Supabase y la clave publicable.</p><p className="muted">La clave secreta del proyecto nunca debe configurarse en esta aplicación.</p></section></main>

  if (!sessionReady) return <main className="setup-screen"><div className="loading-label"><RefreshCw className="spin" size={18} /> Verificando sesión…</div></main>

  if (!session) return <main className="setup-screen"><section className="setup-card login-card"><div className="brand-mark"><Leaf size={22} /></div><span className="eyebrow">ASISTENTE DE CAMPO</span><h1>Partes Diarios</h1><p>Iniciá sesión para consultar los catálogos y cargar un parte.</p>
    <form onSubmit={signIn} className="stack-form"><label>Correo electrónico<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label><label>Contraseña<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label><button className="primary-button" disabled={loading}>{loading ? 'Ingresando…' : 'Iniciar sesión'}</button></form>
    {notice && <p className={`notice ${notice.kind}`} role="status">{notice.text}</p>}<p className="muted">Las cuentas se habilitan desde el proyecto Supabase.</p></section></main>

  const hasMasterCatalogs = catalogs.farms.length > 0 && catalogs.lots.length > 0 && catalogs.operations.length > 0 && catalogs.personnel.length > 0
  return <main className="app-shell">
    <aside className={`sidebar ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <button className="sidebar-toggle" type="button" aria-label={sidebarCollapsed ? 'Expandir menú' : 'Contraer menú'} title={sidebarCollapsed ? 'Expandir menú' : 'Contraer menú'} onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}>{sidebarCollapsed ? <ChevronsRight size={18} /> : <ChevronsLeft size={18} />}</button>
      <a className="brand" href="#inicio"><span className="brand-mark"><Leaf size={21} /></span><span><strong>Parte diario</strong><small>Gestión de tareas agrícolas</small></span></a>
      <nav aria-label="Secciones">
        <button className={`nav-link ${section === 'reports' ? 'active' : ''}`} onClick={() => { setSection('reports'); setPartsView('summary'); setSelectedReport(null) }}><ClipboardList size={16} />Partes y avance</button>
        <button className={`nav-link ${section === 'fronts' ? 'active' : ''}`} onClick={() => setSection('fronts')}><Users size={16} />Frentes</button>
        <button className={`nav-link ${section === 'quick' ? 'active' : ''}`} onClick={() => { setSection('quick'); setNotice(null) }}><Sprout size={16} />Carga manual</button>
        <button className={`nav-link ${section === 'sent' ? 'active' : ''}`} onClick={() => { setSection('sent'); setSelectedReport(null) }}><Folder size={16} />Mis partes</button>
        <button className={`nav-link ${section === 'annulled' ? 'active' : ''}`} onClick={() => { setSection('annulled'); setSelectedReport(null) }}><Ban size={16} />Partes anulados</button>
      </nav>
      <div className="sidebar-footer">
        <button className={`nav-link config-link ${configOpen ? 'active' : ''}`} aria-expanded={configOpen} onClick={() => setConfigOpen((open) => !open)}><Settings size={16} />Configuración</button>
        {configOpen && <section className="sidebar-settings" aria-label="Configuración">
          <label>Usuario activo<input value={session.user.email ?? ''} readOnly /></label>
          <label>Frente habitual<select value={defaultFrontId} onChange={(event) => setDefaultFrontId(event.target.value)}><option value="">Sin frente habitual</option>{visibleFronts.map((front) => <option key={front.id} value={front.id}>{front.name}</option>)}</select></label>
          <label>Horas por persona<input type="number" min="0" max="48" step="0.5" value={defaultPersonHours} onChange={(event) => setDefaultPersonHours(event.target.value)} /></label>
          <label>WhatsApp destinatario<input type="tel" value={whatsappNumber} onChange={(event) => setWhatsappNumber(event.target.value)} placeholder="Ej.: 5493815551234" /></label>
          <label>Mensaje sugerido<textarea rows={3} value={whatsappMessage} onChange={(event) => setWhatsappMessage(event.target.value)} /></label>
          <small>Podés usar {'{id}'} y {'{fecha}'} en el mensaje.</small>
          <button className="primary-button" onClick={savePreferences}><Save size={15} />Guardar configuración</button>
          <div className="sidebar-config-actions"><button type="button" onClick={section === 'reports' || section === 'sent' || section === 'annulled' ? loadReports : loadCatalogs} disabled={loading}><RefreshCw size={15} />Actualizar datos</button><button type="button" onClick={signOut}><LogOut size={15} />Cerrar sesión</button></div>
          <div className="sidebar-note"><Cloud size={15} /><span>Sincronización en línea</span></div>
        </section>}
      </div>
    </aside>
    <section className="workspace" id="inicio">
      <header className="topbar">
        <h1>{section === 'reports' ? 'Partes y avance' : section === 'fronts' ? 'Frentes de trabajo' : section === 'quick' ? 'Carga manual' : section === 'annulled' ? 'Partes anulados' : 'Mis partes'}</h1>
      </header>
      {section === 'reports' && <div className="view-tabs" role="tablist" aria-label="Partes y avance">
        <button className={partsView === 'summary' ? 'selected' : ''} role="tab" aria-selected={partsView === 'summary'} onClick={() => { setPartsView('summary'); setSelectedReport(null) }}>Resumen</button>
        <button className={partsView === 'new' ? 'selected' : ''} role="tab" aria-selected={partsView === 'new'} onClick={() => { setPartsView('new'); setSelectedReport(null); setNewPartStep(1); setStaffMode('fronts'); if (defaultFrontId) setFrontId(defaultFrontId) }}><Plus size={15} />Nuevo parte</button>
      </div>}
      {section === 'reports' && partsView === 'new' && <div className="page-intro"><h2><ClipboardList size={20} />Nuevo parte</h2><p>Completá un paso por vez. Podés volver a cualquier paso sin perder lo cargado.</p></div>}
      {section === 'fronts' && <div className="page-intro"><h2><Users size={20} />Frentes de trabajo</h2><p>Cada frente puede contener varias tareas, con personal y vehículos diferentes para cada una.</p></div>}
      {section === 'quick' && <div className="page-intro"><h2><Sprout size={20} />Carga manual</h2><p>Describí el parte en una frase. Revisá los datos y completá lo que falte antes de guardarlo en Partes y avance.</p></div>}
      {section === 'sent' && <div className="page-intro"><h2><Folder size={20} />Mis partes</h2><p>Consultá los partes enviados guardados en esta instalación.</p></div>}
      {section === 'annulled' && <div className="page-intro"><h2><Ban size={20} />Partes anulados</h2><p>Consultá los documentos anulados y su historial. Sus cantidades no se incluyen en el avance vigente.</p></div>}
      {notice && <div className={`notice ${notice.kind}`} role="status">{notice.text}{savedReport && <span className="saved-code">{savedReport.report_code}</span>}</div>}
      {section === 'quick' && <section className="quick-entry">
        {manualText && <div className="quick-guidance"><strong>Revisá antes de guardar</strong><p>La carga por texto solo prepara un borrador. Corregí los campos sugeridos en <b>Partes y avance · Nuevo parte</b> antes de confirmar.</p></div>}
        <form className="quick-composer" onSubmit={prepareManualEntry}><textarea aria-label="Describir parte diario" rows={2} value={manualText} onChange={(event) => setManualText(event.target.value)} placeholder="Describí fecha, finca, lote, tarea, cantidad y personal; agregá vehículo, frente o insumo si corresponde." /><button className="primary-button" type="submit" aria-label="Preparar parte"><ArrowUp size={18} /></button></form>
      </section>}
      {(section === 'reports' && partsView === 'summary' || section === 'sent' || section === 'annulled') && <section className="reports-panel"><div className="section-heading"><span>↗</span><div><h2>{section === 'sent' ? 'Partes enviados' : section === 'annulled' ? 'Partes anulados' : 'Partes y avance'}</h2><p>{section === 'sent' ? 'Consultá los documentos enviados y su detalle.' : section === 'annulled' ? 'Historial conservado de documentos anulados.' : 'Consultá los partes pendientes de revisar o enviar y el avance de cada tarea.'}</p></div></div><div className="report-filters">
        <label>Fecha desde<input type="date" value={reportFrom} onChange={(event) => setReportFrom(event.target.value)} /></label>
        <label>Fecha hasta<input type="date" value={reportTo} onChange={(event) => setReportTo(event.target.value)} /></label>
        <label>Finca<select value={reportFarmFilter} onChange={(event) => { setReportFarmFilter(event.target.value); setReportLotFilter('Todos') }}><option>Todas</option>{reportFarmOptions.map((farm) => <option key={farm}>{farm}</option>)}</select></label>
        <label>Lote<select value={reportLotFilter} onChange={(event) => setReportLotFilter(event.target.value)}><option>Todos</option>{reportLotOptions.map((lot) => <option key={lot}>{lot}</option>)}</select></label>
        <label>Tarea<select value={reportOperationFilter} onChange={(event) => setReportOperationFilter(event.target.value)}><option>Todas</option>{reportOperationOptions.map((operation) => <option key={operation}>{operation}</option>)}</select></label>
        {section !== 'sent' && section !== 'annulled' && <label>Estado<select value={reportStatusFilter} onChange={(event) => setReportStatusFilter(event.target.value)}><option>Todos</option>{['Borrador', 'Corregido', 'Revisado'].map((status) => <option key={status}>{status}</option>)}</select></label>}
        <label className="report-search">Buscar<input type="search" value={reportSearch} onChange={(event) => setReportSearch(event.target.value)} placeholder="ID, finca, lote, tarea, personal o insumo" /></label>
        <details className="report-more"><summary>Más</summary><label>ID de parte<input value={reportIdFilter} onChange={(event) => setReportIdFilter(event.target.value)} placeholder="Ej.: parte-0001" /></label><button type="button" className="secondary-button" onClick={() => { setReportFrom(''); setReportTo(''); setReportSearch(''); setReportIdFilter(''); setReportFarmFilter('Todas'); setReportLotFilter('Todos'); setReportOperationFilter('Todas'); setReportStatusFilter('Todos') }}>Limpiar filtros</button></details>
      </div>{selectedReport ? <article className="report-detail"><div className="front-editor-heading"><div><h2>{selectedReport.report_code}</h2><p>{selectedReport.report_date} · Orden {selectedReport.service_order || '—'} · {selectedReport.document_status}</p></div><button className="secondary-button" onClick={() => { setSelectedReport(null); setCorrectionDraft(null) }}>Volver a resultados</button></div>{correctionDraft && <section className="report-task-detail"><h3>Corrección de {correctionDraft.report_code}</h3><p>Podés quitar tareas; el resto de la información del parte se conserva. El guardado es atómico y crea una instantánea previa.</p><div className="field-grid two"><label>Fecha<input type="date" value={correctionDraft.report_date} onChange={(event) => setCorrectionDraft({ ...correctionDraft, report_date: event.target.value })} /></label><label>Orden de servicio<input value={correctionDraft.service_order ?? ''} onChange={(event) => setCorrectionDraft({ ...correctionDraft, service_order: event.target.value })} /></label></div>{correctionDraft.report_tasks.filter((task: ReportRow) => !(correctionDraft.deleted_task_ids ?? []).includes(task.id)).map((task: ReportRow, index: number) => <section className="report-task-detail" key={task.id}><div className="front-editor-heading"><h4>{index + 1}. {task.lots?.lot_code} · {task.operations?.name}</h4><button type="button" className="secondary-button danger-button" onClick={() => removeCorrectionTask(task.id)}>Quitar tarea</button></div><div className="field-grid two"><label>Cantidad<input type="number" min={(task.work_cycles?.unit ?? task.operations?.unit ?? '').toUpperCase() === 'SC' ? '1' : '0.001'} step={(task.work_cycles?.unit ?? task.operations?.unit ?? '').toUpperCase() === 'SC' ? '1' : '0.001'} value={task.quantity} onChange={(event) => patchCorrectionTask(task.id, { quantity: event.target.value })} /></label>{task.work_cycles?.allocation_mode === 'Cantidad individual' && <label>Cantidad declarada por persona<input type="number" min="0.001" step="0.001" value={task.declared_quantity ?? ''} onChange={(event) => patchCorrectionTask(task.id, { declared_quantity: event.target.value || null })} /></label>}<label>Cultivo<input value={task.crop ?? ''} onChange={(event) => patchCorrectionTask(task.id, { crop: event.target.value })} /></label><label className="full-field">Observaciones<textarea rows={2} value={task.notes ?? ''} onChange={(event) => patchCorrectionTask(task.id, { notes: event.target.value })} /></label><label>Manchoneo/selectivo (Ha)<input type="number" min="0" step="0.1" value={task.selective_area ?? 0} onChange={(event) => patchCorrectionTask(task.id, { selective_area: event.target.value === "" ? 0 : Number(event.target.value) })} /><small>Sólo se utiliza para el cálculo de dosis e insumos.</small></label></div><h5>Personal y maquinaria</h5>{(task.allocations ?? []).map((row: ReportRow) => <div className="field-grid two" key={row.id}><label>Persona<select value={row.personnel_code} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { personnel_code: event.target.value })}>{catalogs.personnel.map((person) => <option key={person.employee_code} value={person.employee_code}>{person.employee_code} · {person.full_name}</option>)}</select></label><label>Estado<select value={row.attendance} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { attendance: event.target.value, quantity: event.target.value === 'Ausente' ? 0 : row.quantity })}><option>Presente</option><option>Ausente</option><option>Cantidad fija</option></select></label><label>Cantidad<input type="number" min="0" step="0.001" disabled={row.attendance === 'Ausente'} value={row.quantity} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { quantity: event.target.value })} /></label><label>Reemplazo<input list={`replacement-${row.id}`} value={row.replacement_code ?? ''} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { replacement_code: event.target.value })} /><datalist id={`replacement-${row.id}`}>{catalogs.personnel.map((person) => <option key={person.employee_code} value={person.employee_code}>{person.full_name}</option>)}</datalist></label><label>Horas<input type="number" min="0" max="48" step="0.25" value={row.person_hours} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { person_hours: event.target.value })} /></label><label>Máquina<select value={row.machine_code ?? ''} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { machine_code: event.target.value })}><option value="">Sin maquinaria</option>{catalogs.machines.map((machine) => <option key={machine.machine_code} value={machine.machine_code}>{machine.machine_code} · {machine.brand} {machine.model}</option>)}</select></label><label>Lectura inicial<input type="number" min="0" step="1" value={row.machine_start_time ?? ''} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { machine_start_time: event.target.value || null })} /></label><label>Lectura final<input type="number" min="0" step="1" value={row.machine_end_time ?? ''} onChange={(event) => patchCorrectionRow(task.id, 'allocations', row.id, { machine_end_time: event.target.value || null })} /></label></div>)}<h5>Insumos</h5>{(task.part_inputs ?? []).map((row: ReportRow) => <div className="saved-input-edit" key={row.id}>
                <label>Producto<select value={row.input_code} onChange={(event) => patchCorrectionInput(task, row, { input_code: event.target.value, unit: catalogs.inputs.find((input) => input.input_code === event.target.value)?.unit || row.unit })}>{catalogs.inputs.map((input) => <option key={input.input_code} value={input.input_code}>{input.description}</option>)}</select></label>
                <label>Calcular dosis por<select value={row.dose_basis || ''} onChange={(event) => patchCorrectionInput(task, row, { dose_basis: event.target.value })}><option value="">Base no registrada</option>{doseBasisOptions({ ...task.lots, ...task.catalog_snapshot?.lot }, catalogs.operations.map((operation) => operation.unit), row.dose_basis).map((basis) => <option key={basis} value={basis}>{doseBasisLabel(basis, Object.fromEntries(catalogs.operations.map((operation) => [operation.unit, operation.unit_description])))}</option>)}</select><small>Base guardada: {row.dose_basis_quantity ?? 'Sin dato'}</small></label>
                <label>Dosis teórica<input type="number" min="0" step="0.001" value={row.dose} onChange={(event) => patchCorrectionInput(task, row, { dose: event.target.value })} /></label>
                <label>Cantidad ({row.unit})<input type="number" min="0" step="0.001" value={row.quantity} onChange={(event) => patchCorrectionInput(task, row, { quantity: event.target.value })} /></label>
                <div className="dose-result"><small>Dosis real</small><b>{row.actual_dose == null ? '—' : formatInputAmount(Number(row.actual_dose))}</b></div>
              </div>)}</section>)}<div className="form-actions"><button className="secondary-button" onClick={() => setCorrectionDraft(null)}>Cancelar</button><button className="primary-button" disabled={loading} onClick={() => void saveReportCorrection()}>{loading ? 'Guardando…' : 'Guardar corrección'}</button></div></section>}
      {(selectedReport.report_tasks ?? []).map((task: ReportRow, index: number) => <section className="report-task-detail" key={task.id}><h3>{index + 1}. {task.lots?.lot_code} · {task.operations?.name}</h3><p>{task.quantity} {task.work_cycles?.unit ?? task.operations?.unit} · Ciclo {task.work_cycles?.cycle_no} · Objetivo {task.work_cycles?.target_available === false ? 'Sin dato' : task.work_cycles?.target_quantity ?? 'Sin dato'} · Acumulado {cycleTotals[task.work_cycle_id] ?? 'calculando'} · Saldo {task.work_cycles?.target_available !== false && task.work_cycles?.target_quantity ? Math.max(0, Number(task.work_cycles.target_quantity) - (cycleTotals[task.work_cycle_id] ?? 0)) : 'Sin dato'}</p><p>Centro sugerido {task.cost_center_context?.suggested?.id || '—'} · elegido {task.cost_center_context?.selected?.id || '—'} {task.cost_center_context?.changed ? '· cambio manual' : ''}</p>{task.work_cycles?.status === 'Abierto' && selectedReport.document_status !== 'Anulado' && (selectedReport.created_by === session.user.id || appRole === 'administrador') && <button type="button" className="secondary-button" disabled={loading} onClick={() => void closeCycle(task.work_cycle_id)}>Finalizar tarea en este lote</button>}<h4>Personal y maquinaria</h4><ul>{(task.allocations ?? []).map((row: ReportRow, i: number) => <li key={`${row.personnel_code}-${i}`}>{row.personnel?.full_name} · {row.attendance} · {row.quantity} · {row.machines?.brand} {row.machines?.model} · {row.person_hours} h</li>)}</ul><h4>Insumos</h4><ul>{(task.part_inputs ?? []).map((row: ReportRow) => <li key={row.input_code}>{row.inputs?.description} · {row.quantity} {row.unit} · dosis teórica {row.dose} · {doseBasisLabel(row.dose_basis || '')} · base {row.dose_basis_quantity ?? 'Sin dato'} · dosis real {row.actual_dose == null ? '—' : formatInputAmount(Number(row.actual_dose))}</li>)}</ul></section>)}<div className="form-actions report-document-actions">{appRole === 'administrador' && ['Borrador','Corregido'].includes(selectedReport.document_status) && <button className="secondary-button" onClick={() => void reviewReport(selectedReport)}>Guardar revisión</button>}{appRole === 'administrador' && ['Corregido','Revisado','Enviado'].includes(selectedReport.document_status) && !correctionDraft && <button className="secondary-button" onClick={() => setCorrectionDraft({ ...structuredClone(selectedReport), deleted_task_ids: [] })}>Corregir parte</button>}<button className="secondary-button" disabled={!['Revisado','Enviado'].includes(selectedReport.document_status)} onClick={() => void downloadReportPdf(selectedReport)}>Descargar PDF con JSON adjunto</button><button className="secondary-button" disabled={!['Revisado','Enviado'].includes(selectedReport.document_status)} onClick={() => void shareReportPdf(selectedReport)}>Compartir PDF</button><button className="secondary-button" disabled={!['Revisado','Enviado'].includes(selectedReport.document_status)} onClick={() => void sendReportWhatsApp(selectedReport)}>Enviar por WhatsApp</button><button className="secondary-button" onClick={() => downloadReportExchange(selectedReport)}>Exportar JSON</button></div>{selectedReport.document_status === 'Enviado' && (selectedReport.created_by === session.user.id || appRole === 'administrador') && <div className="send-confirm"><button type="button" className="secondary-button danger-button" disabled={loading} onClick={() => void annulReport(selectedReport)}>Anular parte enviado</button><small>El registro se conserva y sus cantidades dejan de sumar al avance.</small></div>}{selectedReport.document_status === 'Anulado' && <div className="notice warning">Anulado el {selectedReport.annulled_at ? new Date(selectedReport.annulled_at).toLocaleString('es-AR') : '?'}{selectedReport.annulment_reason ? ` - Motivo: ${selectedReport.annulment_reason}` : ''}. Este documento se conserva como historial.</div>}{selectedReport.document_status === 'Revisado' && (selectedReport.created_by === session.user.id || appRole === 'administrador') && <div className="send-confirm"><label>Destinatario (opcional)<input value={sentTo} onChange={(event) => setSentTo(event.target.value)} /></label><label>Canal<select value={sentVia} onChange={(event) => setSentVia(event.target.value)}><option>WhatsApp</option><option>Correo</option><option>Otro</option></select></label><button className="primary-button" onClick={() => void confirmReportSent(selectedReport)}>Confirmar envío realizado</button><small>Confirmá solo después de compartir o enviar el PDF.</small></div>}<p className="helper-text">Preparar, descargar o compartir no registra un envío. Revisar y confirmar envío son acciones separadas.</p></article> : <>{loading ? <div className="loading-label">Cargando partes…</div> : filteredReports.length === 0 ? <p className="empty-state">{section === 'sent' ? 'Todavía no tenés partes enviados. Los partes por revisar o enviar están en Partes y avance.' : 'No hay partes que coincidan con los filtros.'}</p> : <div className="daily-table-wrap">
          <div className="table-heading"><h2>Parte diario</h2><span>{filteredReports.length} partes</span></div>
          {appRole === 'administrador' && section === 'reports' && <div className="form-actions"><button type="button" className="secondary-button danger-button" disabled={loading || selectedReportIds.length === 0} onClick={() => void deleteSelectedReports()}>Eliminar seleccionados ({selectedReportIds.length})</button><small>Solo partes sin envío ni historial de envío.</small></div>}
          <table className="daily-table"><thead><tr>{appRole === 'administrador' && section === 'reports' && <th>Seleccionar</th>}<th>Número</th><th>Fecha</th><th>Finca y lote</th><th>Tarea y cantidad</th><th>Estado</th></tr></thead><tbody>
            {filteredReports.map((report) => {
              const tasks = report.report_tasks ?? []
              const farmLots = [...new Set(tasks.map((task: ReportRow) => {
                const farm = catalogs.farms.find((item) => item.id === task.lots?.farm_id)?.name
                return [farm, task.lots?.lot_code].filter(Boolean).join(' · ')
              }))]
              return <tr key={report.id}>
                {appRole === 'administrador' && section === 'reports' && <td><input type="checkbox" aria-label={`Seleccionar parte ${report.report_code} para eliminar`} checked={selectedReportIds.includes(report.id)} onChange={(event) => setSelectedReportIds((current) => event.target.checked ? [...new Set([...current, report.id])] : current.filter((id) => id !== report.id))} /></td>}
                <td><button className="report-code-link" onClick={() => setSelectedReport(report)}>{report.report_code}</button></td>
                <td>{new Date(report.report_date + 'T12:00:00').toLocaleDateString('es-AR')}</td>
                <td>{farmLots.join(', ') || '—'}</td>
                <td>{tasks.map((task: ReportRow) => (task.operations?.name ?? task.operation_code) + ' · ' + formatInputAmount(Number(task.quantity)) + ' ' + (task.work_cycles?.unit ?? task.operations?.unit ?? '')).join(' / ')}</td>
                <td><span className={'status status-' + String(report.document_status).toLocaleLowerCase()}>{report.document_status}</span></td>
              </tr>
            })}
          </tbody></table>
        </div>}</>}</section>}
      {section === 'reports' && partsView === 'new' && !hasMasterCatalogs && !loading && <section className="empty-state"><h2>Faltan datos maestros</h2><p>La conexión funciona, pero aún faltan fincas, lotes, tareas o personal activos. Revisá los catálogos en Supabase y actualizá esta pantalla.</p><button className="secondary-button" onClick={loadCatalogs}>Actualizar catálogos</button></section>}
      {section === 'fronts' && <section className="fronts-panel">
        <div className="view-tabs" role="tablist" aria-label="Frentes">
          <button className={frontsView === 'create' ? 'selected' : ''} role="tab" aria-selected={frontsView === 'create'} onClick={() => setFrontsView('create')}>Crear frente</button>
          <button className={frontsView === 'manage' ? 'selected' : ''} role="tab" aria-selected={frontsView === 'manage'} onClick={() => setFrontsView('manage')}>Frentes</button>
        </div>
        {frontsView === 'create' && <section className="front-create-card"><h2>Crear un frente nuevo</h2><p>Escribí el nombre para comenzar. La configuración del equipo continúa en la sección Frentes.</p><form className="new-front-form" onSubmit={createFront}><label>Nuevo frente<input required maxLength={120} value={newFrontName} onChange={(event) => setNewFrontName(event.target.value)} placeholder="Nombre del frente" /></label><button className="primary-button" disabled={loading}><Plus size={15} /> Crear frente</button></form></section>}
{frontsView === 'manage' && <div className="front-manage-view"><h2>Frentes configurados</h2>{manageableFronts.length > 0 ? <label className="front-picker">Frente a administrar<select value={manageFrontId} onChange={(event) => setManageFrontId(event.target.value)}><option value="">Seleccionar frente</option>{manageableFronts.map((front) => <option key={front.id} value={front.id}>{front.name}</option>)}</select></label> : <p className="helper-text">Todavía no tenés frentes propios. Los frentes compartidos aparecen en Cargar parte.</p>}
        {manageFront && <form className="front-editor" onSubmit={saveFront}><div className="front-editor-heading"><div><h3>{manageFront.name}</h3><p>Los cambios se aplican al guardar.</p></div><button className="secondary-button danger-button" type="button" disabled={loading} onClick={deactivateFront}>Desactivar</button></div><label>Nombre del frente<input required maxLength={120} value={manageFrontName} onChange={(event) => setManageFrontName(event.target.value)} /></label><label className="front-picker">Tarea del frente<select required value={manageOperationCode} onChange={(event) => { setManageOperationCode(event.target.value); setFrontPeopleSearch('') }}><option value="">Seleccionar tarea</option>{catalogs.operations.map((operation) => <option key={operation.operation_code} value={operation.operation_code}>{operation.operation_code} · {operation.name}</option>)}</select></label><h3>Equipo para esta tarea <small>{selectedManageMembers.length} {selectedManageMembers.length === 1 ? 'integrante' : 'integrantes'} · {manageMachines.length} máquinas compatibles</small></h3>
          <label className="front-search">Buscar personal<input type="search" value={frontPeopleSearch} onChange={(event) => setFrontPeopleSearch(event.target.value)} placeholder="Nombre o legajo" /></label>
          <div className="front-person-list">{matchingManagePeople.map((person) => { const assignedMember = selectedManageMembers.find((member) => member.personnel_code === person.employee_code); const assigned = Boolean(assignedMember); return <div className="front-person-row" key={person.employee_code}><label className="person-option"><input type="checkbox" checked={assigned} onChange={(event) => setFrontTaskMembers((current) => { const remaining = current.filter((member) => !(member.operation_code === manageOperationCode && member.personnel_code === person.employee_code)); return event.target.checked ? [...remaining, { operation_code: manageOperationCode, personnel_code: person.employee_code, machine_code: null }] : remaining })} /><span>{person.full_name}<small>Legajo {person.employee_code}</small></span></label>{assigned && <MachinePicker label={`Maquinaria habitual de ${person.full_name}`} disabled={manageOperation?.task_type === 'Manual'} machines={manageMachines} value={assignedMember?.machine_code ?? ''} onChange={(machineCode) => setFrontTaskMembers((current) => current.map((member) => member.operation_code === manageOperationCode && member.personnel_code === person.employee_code ? { ...member, machine_code: machineCode || null } : member))} />}{assigned && taskUsesPersonHours(manageOperation?.unit || '') && <label className="front-member-hours">Horas persona<input type="number" min="0" max="48" step="0.5" value={assignedMember?.person_hours ?? defaultPersonHours} onChange={(event) => setFrontTaskMembers((current) => current.map((member) => member.operation_code === manageOperationCode && member.personnel_code === person.employee_code ? { ...member, person_hours: Number(event.target.value) } : member))} /></label>}</div> })}</div>
          <div className="form-actions"><span>El equipo queda disponible al cargar un parte con este frente.</span><button className="primary-button" disabled={loading || !manageFrontName.trim()}><Save size={15} /> Guardar frente</button></div></form>}</div>}
      </section>}
      {loading && !hasMasterCatalogs && <div className="loading-label"><RefreshCw className="spin" size={18} /> Cargando datos…</div>}
      {section === 'reports' && partsView === 'new' && hasMasterCatalogs && <form className="report-form" id="cargar" onSubmit={saveReport}>
        <div className="part-stepper" role="tablist" aria-label="Pasos del nuevo parte">
          {['Finca y lote', 'Tarea', 'Personal y vehículos', 'Revisar y guardar'].map((label, index) => <button type="button" role="tab" aria-selected={newPartStep === index + 1} className={newPartStep === index + 1 ? 'active' : ''} key={label} onClick={() => setNewPartStep(index + 1)}><span>{index + 1}</span>{label}</button>)}
        </div>
        {newPartStep === 4 && <>
          <div className="page-intro"><h2>Paso 4 · Revisar y guardar</h2><p>Revisá las tareas agregadas antes de guardar el parte completo.</p></div>
          {draftTasks.length > 0 ? <section className="form-section draft-review">
            <h2>Tareas del parte</h2>
            {draftTasks.filter((task) => task.cycle_warning).map((task) => <div className="notice warning" key={String(task.lot_id) + String(task.operation_code)}>{String(task.operation_code)} — {String(task.cycle_warning)}</div>)}
            <div className="daily-table-wrap staged-table-wrap"><table className="daily-table staged-table"><thead><tr><th>✓</th><th>Tarea</th><th>Cultivo</th><th>Finca</th><th>Lote</th><th>Frente</th><th>Cantidad</th><th>Unidad</th><th>Manchoneo/selectivo</th><th>Personas</th></tr></thead><tbody>
              {draftTasks.map((task) => { const key = task.front_id + ':' + task.lot_id + ':' + task.operation_code; const lot = catalogs.lots.find((item) => item.id === task.lot_id); const operation = catalogs.operations.find((item) => item.operation_code === task.operation_code); const front = catalogs.fronts.find((item) => item.id === task.front_id); const allocations = Array.isArray(task.allocations) ? task.allocations as ReportRow[] : []; return <tr key={key}><td><input type="checkbox" aria-label={'Seleccionar tarea ' + (operation?.name ?? '') + ' para quitar'} checked={selectedDraftKeys.includes(key)} onChange={(event) => setSelectedDraftKeys((current) => event.target.checked ? [...current, key] : current.filter((item) => item !== key))} /></td><td>{operation?.name ?? String(task.operation_code)}</td><td>{lot?.crop || '—'}</td><td>{catalogs.farms.find((item) => item.id === lot?.farm_id)?.name ?? '—'}</td><td>{lot?.lot_code ?? '—'}</td><td>{front?.name === 'Carga manual' ? 'Manual' : front?.name ?? '—'}</td><td>{String(task.quantity)}</td><td>{String(task.unit)}</td><td>{Number(task.selective_area ?? 0).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} Ha</td><td>{allocations.length}</td></tr> })}
            </tbody></table></div>
            <div className="form-actions review-actions">
              <button className="primary-button" type="button" disabled={loading} onClick={() => void submitDraft()}>{loading ? 'Guardando…' : 'Guardar parte completo'}</button>
              <button className="secondary-button" type="button" disabled={!selectedDraftKeys.length} onClick={() => { setDraftTasks((current) => current.filter((task) => !selectedDraftKeys.includes(task.front_id + ':' + task.lot_id + ':' + task.operation_code))); setSelectedDraftKeys([]); setDraftIdempotencyKey(''); setDraftFingerprint('') }}>{selectedDraftKeys.length > 1 ? 'Quitar tareas seleccionadas' : 'Quitar tarea seleccionada'}</button>
              <button className="secondary-button" type="button" onClick={discardDraft}>Descartar borrador</button>
            </div>
            <button className="secondary-button add-another-task" type="button" onClick={() => { setNewPartStep(2); if (staffMode === 'manual') { setOperationCode(''); setGroupCode('') } }}><Plus size={15} /> Agregar otra tarea</button>
          </section> : <div className="notice info">Todavía no agregaste tareas. Comenzá por Finca y lote y seguí los pasos.</div>}
        </>}
        {newPartStep === 1 && <>
          {draftTasks.length > 0 && <><div className="notice warning">Tenés un parte en proceso del {new Date(reportDate + 'T12:00:00').toLocaleDateString('es-AR')} con {draftTasks.length} tarea(s). La fecha queda bloqueada hasta guardar o descartar este borrador.</div><button type="button" className="primary-button pending-report-button" onClick={() => setNewPartStep(4)}><ArrowRight size={16} /> Continuar el parte en proceso</button></>}
          <div className="page-intro"><h2>Paso 1 · Finca y lote</h2><p>Indicá dónde se realizó el trabajo. Estos datos se conservarán al avanzar.</p></div>
          <section className="form-section location-card">
            <h2>Datos del parte y ubicación de la tarea</h2>
            <p>La fecha y la orden de servicio pertenecen al parte completo. La finca, el lote y el centro de costo corresponden a cada tarea.</p>
            <div className="location-fields">
              <label>Fecha<input type="date" required value={reportDate} disabled={draftTasks.length > 0} onChange={(event) => setReportDate(event.target.value)} /></label>
              <label>Orden de servicio<input maxLength={120} value={serviceOrder} disabled={draftTasks.length > 0} onChange={(event) => setServiceOrder(event.target.value)} placeholder="OS" /></label>
              <label>Finca<select required value={farmId} onChange={(event) => { setFarmId(event.target.value); setLotId(''); setChosenCostCenter(''); setQuantity(''); setInputLines([]) }}><option value="">Seleccionar finca</option>{catalogs.farms.map((farm) => <option key={farm.id} value={farm.id}>{farm.name}</option>)}</select></label>
              <label>Lote<select required value={lotId} onChange={(event) => { setLotId(event.target.value); setChosenCostCenter(''); setQuantity(''); setInputLines([]) }} disabled={!farmId}><option value="">Seleccionar lote</option>{visibleLots.map((lot) => <option key={lot.id} value={lot.id}>{lot.lot_code.padStart(4, '0')} — {lot.lot_name}</option>)}</select></label>
              <label>Centro de costo<select required={catalogs.costCenters.length > 0} value={effectiveCostCenter} onChange={(event) => { setChosenCostCenter(event.target.value); setGroupCode('') }} disabled={!selectedLot}><option value="">Seleccionar centro de costo</option>{catalogs.costCenters.map((center) => <option key={center.cost_center_id} value={center.cost_center_id}>{center.name}</option>)}</select></label>
            </div>
            {selectedLot && !selectedLot.agronomic_data_available && <p className="location-note">Sin datos de superficie, surcos y plantación para este lote. Podés cargar el parte; no se calcularán referencias que necesiten esos datos.</p>}
            {selectedLot?.suggested_cost_center_id && effectiveCostCenter !== selectedLot.suggested_cost_center_id && <p className="location-note">El centro elegido difiere del sugerido por la ubicación; el cambio quedará registrado en la tarea.</p>}
            {draftTasks.length > 0 && <small className="helper-text">La fecha queda bloqueada mientras el parte está en proceso. Podés cambiar finca, lote y centro para la siguiente tarea.</small>}
          </section>
        </>}
        {newPartStep === 2 && <>
          <div className="page-intro"><h2>Paso 2 · Tarea</h2><p>Elegí cómo cargar el parte, la tarea realizada y su cantidad.</p></div>
          <label className="staff-mode-label">¿Cómo vas a cargar el parte?</label>
          <div className="view-tabs staff-mode-tabs" role="tablist" aria-label="Modo de carga">
            <button type="button" role="tab" aria-selected={staffMode === 'fronts'} className={staffMode === 'fronts' ? 'selected' : ''} disabled={draftTasks.length > 0 && staffMode !== 'fronts'} onClick={() => { setStaffMode('fronts'); setFrontId(''); setOperationCode(''); setIncludedFrontTasks([]); setManualPeopleCodes([]) }}>Frentes</button>
            <button type="button" role="tab" aria-selected={staffMode === 'manual'} className={staffMode === 'manual' ? 'selected' : ''} disabled={draftTasks.length > 0 && staffMode !== 'manual'} onClick={() => { setStaffMode('manual'); setFrontId(''); setOperationCode(''); setGroupCode(''); setIncludedFrontTasks([]); setManualPeopleCodes([]); setSelectedPeople([]) }}>Carga manual</button>
          </div>
          {staffMode === 'fronts' && <>
            {visibleFronts.length === 0 ? <div className="notice info">No hay frentes configurados. Elegí “Carga manual” o creá un frente.</div> : <label className="front-picker">Frente<select value={frontId} disabled={draftTasks.length > 0} onChange={(event) => { setFrontId(event.target.value); setOperationCode(''); setIncludedFrontTasks([]) }}><option value="">Seleccionar frente</option>{visibleFronts.map((front) => <option key={front.id} value={front.id}>{front.name}</option>)}</select></label>}
            {frontId && <CatalogSelect multiple label="Tareas a incluir en este parte" placeholder="Seleccionar tareas" values={selectedFrontTaskCodes} options={availableFrontTaskCodes.map((code) => ({ value: code, label: `${code} — ${catalogs.operations.find((operation) => operation.operation_code === code)?.name || code}` }))} onChange={(codes) => { setIncludedFrontTasks(codes); setDraftTasks((tasks) => tasks.filter((task) => task.front_id !== frontId || codes.includes(String(task.operation_code)))) }} help="Quitá con la × las tareas que no vas a cargar. También se quitarán del borrador si ya estaban agregadas. El frente guardado no cambia." />}
            {frontId && configuredFrontTaskCodes.length > availableFrontTaskCodes.length && <p className="helper-text">{configuredFrontTaskCodes.length - availableFrontTaskCodes.length} tarea(s) del frente no corresponden al centro de costo elegido y no se incluirán.</p>}
            {frontId && selectedFrontTaskCodes.length > 0 && <section className="front-task-progress"><h3>Tareas incluidas en el frente</h3>
              {selectedFrontTaskCodes.map((code, index) => { const operation = catalogs.operations.find((item) => item.operation_code === code); const label = (operation?.operation_code ?? code) + ' — ' + (operation?.name ?? ''); return completedFrontTaskCodes.includes(code) ? <div className="task-progress-done" key={code}><b>✓ Tarea {index + 1} de {selectedFrontTaskCodes.length} completada</b><span>{label}</span></div> : code === nextFrontTaskCode ? <div className="task-progress-current" role="status" key={code}><b>→ TAREA ACTUAL · {index + 1} de {selectedFrontTaskCodes.length}</b><span>{label}</span></div> : <div className="task-progress-pending" key={code}>◯ <b>Pendiente · Tarea {index + 1} de {selectedFrontTaskCodes.length}</b> — {label}</div> })}
              {pendingFrontTaskCodes.length > 0 ? <div className="notice info">Ahora completá: {catalogs.operations.find((item) => item.operation_code === nextFrontTaskCode)?.name}. Después continuará automáticamente con la siguiente tarea incluida.</div> : <div className="notice success">Todas las tareas del frente están preparadas. Ya podés guardar el parte completo.</div>}
            </section>}
          </>}
        </>}
        {newPartStep === 2 && <section className="form-section task-data-card">
          <h2>Datos de la tarea</h2>
          {staffMode === 'fronts' && nextFrontTaskCode && <p className="current-task-label">Tarea {selectedFrontTaskCodes.indexOf(nextFrontTaskCode) + 1} de {selectedFrontTaskCodes.length}: <b>{selectedOperation?.operation_code} — {selectedOperation?.name}</b></p>}
          {staffMode === 'manual' && <div className="field-grid two">
            <label>Grupo de tarea<select value={groupCode} onChange={(event) => { setGroupCode(event.target.value); setOperationCode(''); setQuantity(''); setInputLines([]) }}><option value="">Seleccionar grupo de tarea</option>{visibleOperationGroups.map((group) => <option key={group.group_code} value={group.group_code}>{group.name}</option>)}</select></label>
            <label>Tarea<select value={operationCode} disabled={!groupCode} onChange={(event) => { setOperationCode(event.target.value); setQuantity(''); setSelectedPeople([]); setMemberMachines({}); setAllocationDrafts({}); setInputLines([]) }}><option value="">{groupCode ? 'Seleccionar tarea' : 'Primero seleccioná el grupo de tarea'}</option>{allowedOperations.map((operation) => <option key={operation.operation_code} value={operation.operation_code}>{operation.operation_code} · {operation.name}</option>)}</select></label>
          </div>}
          {!operationCode && staffMode === 'fronts' && <div className="notice info">Seleccioná un frente y al menos una tarea para continuar.</div>}
          {!operationCode && staffMode === 'manual' && <div className="notice info">Seleccioná el grupo y la tarea para continuar.</div>}
          {selectedOperation && <>
            <div className="task-meta"><span>Unidad: {currentUnit} — {selectedOperation.unit_description || currentUnit}</span>{selectedOperation.machine_groups.length > 0 && <b>Máquinas habilitadas: {selectedOperation.machine_groups.join(', ')}</b>}</div>
            {cycleLoading && <p className="helper-text" role="status">Consultando avance…</p>}
            {activeCycleContext?.completed_open_cycle && <div className="notice warning">La pasada {activeCycleContext.open_cycle?.cycle_no} ya alcanzó {formatInputAmount(activeCycleContext.accumulated)} {currentUnit} sobre un objetivo de {formatInputAmount(Number(activeCycleContext.target_quantity))} {currentUnit}. Esta carga se guardará como pasada {activeCycleContext.next_cycle_no}. Verificá que realmente corresponda repetir la tarea; la advertencia no impide continuar.</div>}
            <label className="quantity-label">{usesSharedTotal ? `Cantidad realizada en este parte (${currentUnit})` : `Cantidad por persona (${currentUnit})`}<input type="number" inputMode="decimal" min={currentUnit.toUpperCase() === 'SC' ? '1' : '0.001'} step={currentUnit.toUpperCase() === 'SC' ? '1' : '0.001'} value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder="Ingresá la cantidad" /></label>
            {supportsSelectiveArea(selectedOperation) && <label>Manchoneo/selectivo (Ha)<input type="number" min="0" step="0.1" value={selectiveArea} onChange={(event) => setSelectiveArea(event.target.value)} /><small>Sólo se utiliza para el cálculo de dosis e insumos.</small></label>}
            {supportsSelectiveArea(selectedOperation) && selectiveDoseWarning(Number(selectiveArea || 0), Number(quantity || 0)) && <div className="notice warning">La superficie selectiva supera la cantidad declarada de la tarea en más de 0,01 Ha.</div>}
            <LotProgress projection={projection} unit={currentUnit} shared={usesSharedTotal} />
            <label className="task-notes-label">Observaciones<input value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
          </>}
        </section>}
        {newPartStep === 3 && <>
          <StaffEditor people={Number(quantity) > 0 ? eligiblePeople : []} emptyMessage={Number(quantity) <= 0 ? "Ingresá la cantidad para ver la distribución y guardar el parte." : undefined} machines={eligibleMachines} details={allocationDrafts} assignedMachines={memberMachines} selectedRows={selectedStaffRows} shared={usesSharedTotal} unit={currentUnit} personHours={personHoursEnabled} defaultHours={defaultPersonHours} inputs={inputLines.length} total={allocatedTotal} busy={loading || !selectedOperation || !selectedLot || !selectedFront} caption={staffMode === 'fronts' ? `Personal y máquinas de la tarea ${operationCode} configurados en el frente ${selectedFront?.name || ''}.` : ''} onRows={setSelectedStaffRows} onDetail={updateStaffDetail} onMachine={changeStaffMachine} onBack={() => setNewPartStep(2)} onRedistribute={redistributeStaff} onRemove={() => applyStaffSelection(selectedPeople.filter((code) => !selectedStaffRows.includes(code)))} onReplace={() => setStaffDialog({ mode: 'replace', personnel: '', machine: '' })} onAdd={() => setStaffDialog({ mode: 'add', personnel: '', machine: '' })} onHours={() => setAllocationDrafts((current) => Object.fromEntries(selectedPeople.map((code) => [code, { ...staffDetail(code), ...current[code], person_hours: staffDetail(code).attendance === 'Ausente' ? staffDetail(code).person_hours : defaultPersonHours }])))}>
            {staffMode === 'manual' && <div className="manual-people-picker"><CatalogSelect multiple label="Personas del parte" values={manualPeopleCodes} placeholder="Seleccionar personal" options={catalogs.personnel.map((person) => ({ value: person.employee_code, label: `${person.full_name} — ${person.employee_code}` }))} onChange={(codes) => applyStaffSelection(codes)} help="Seleccioná las personas para este parte. Después podrás asignar o editar su máquina." /></div>}
          </StaffEditor>
          {staffDialog && <div className="dialog-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setStaffDialog(null) }}><section className="staff-dialog" role="dialog" aria-modal="true" aria-labelledby="staff-dialog-title" onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setStaffDialog(null) }
              if (event.key === 'Tab') {
                const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')]
                const first = controls[0]; const last = controls.at(-1)
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
                if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
              }
            }}>
            <h2 id="staff-dialog-title">{staffDialog.mode === 'replace' ? 'Reemplazar persona y vehículo' : 'Agregar persona y vehículo'}</h2>
            <p>{staffDialog.mode === 'replace' ? 'Elegí la persona que reemplazará a la seleccionada y su vehículo.' : 'Elegí la persona y, si corresponde, el vehículo que utilizará en este parte.'}</p>
            <CatalogSelect autoFocus label="Personal" placeholder={catalogs.personnel.find((person) => person.employee_code === staffDialog.personnel)?.full_name || 'Seleccionar personal'} options={catalogs.personnel.filter((person) => !selectedPeople.includes(person.employee_code)).map((person) => ({ value: person.employee_code, label: `${person.full_name} — ${person.employee_code}` }))} onChange={(values) => setStaffDialog({ ...staffDialog, personnel: values[0] })} />
            <label>Vehículo / máquina<select value={staffDialog.machine} disabled={!eligibleMachines.length} onChange={(event) => setStaffDialog({ ...staffDialog, machine: event.target.value })}><option value="">Sin vehículo</option>{eligibleMachines.map((machine) => <option key={machine.machine_code} value={machine.machine_code}>{machine.machine_code} ? {machine.operational_group} ? {machine.brand} {machine.model}</option>)}</select></label>
            <p className="helper-text">Las lecturas H-Km se completan después en la tabla.</p>
            <div className="form-actions"><button type="button" className="secondary-button" onClick={() => setStaffDialog(null)}>Cancelar</button><button type="button" className="primary-button" disabled={!staffDialog.personnel} onClick={confirmStaffDialog}>{staffDialog.mode === 'replace' ? 'Confirmar reemplazo' : 'Agregar al parte'}</button></div>
          </section></div>}
        </>}
        {newPartStep === 2 && selectedOperation?.allows_inputs && selectedLot && <DoseEditor lot={selectedLot} operation={selectedOperation} operations={catalogs.operations} inputs={catalogs.inputs} lines={inputLines} declared={Number(quantity || 0)} selectiveArea={Number(selectiveArea || 0)} frequent={frequentInputCodes} onChange={setInputLines} />}
        {newPartStep === 2 && selectedOperation && !selectedOperation.allows_inputs && <p className="helper-text input-unavailable">Esta tarea no admite carga de insumos.</p>}
        {newPartStep === 2 && projection.exceeds && <div className="notice warning">La cantidad del parte diario es {formatInputAmount(projection.projected)} {currentUnit}, superando el objetivo de {formatInputAmount(projection.target)} {currentUnit}. Podés guardar igualmente.</div>}
        {newPartStep === 1 && <div className="form-actions location-actions"><button className="primary-button" type="button" disabled={!farmId || !lotId || !effectiveCostCenter} onClick={() => setNewPartStep(2)}><ArrowRight size={16} /> Continuar a tarea</button></div>}
        {newPartStep === 2 && <div className="form-actions"><button className="primary-button" type="button" disabled={!cycleReady || !operationCode || !quantity.trim() || !Number.isFinite(Number(quantity)) || Number(quantity) <= 0} onClick={() => void continueToStaffStep()}><ArrowRight size={16} /> Continuar a personal y vehículos</button></div>}
        {newPartStep === 4 && <div className="form-actions"><span>El parte completo se guarda después de revisar todas las tareas.</span></div>}
      </form>}
      <footer>Asistente de parte diario <span>·</span> Versión de trabajo</footer>
    </section>
  </main>
}
