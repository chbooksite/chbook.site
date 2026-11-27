import { Fragment, useEffect, useMemo, useState } from 'react'
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts'
import { supabase, fetchAll } from '../lib/supabase'
import { readAssignees, readAudience } from '../lib/activity'
import { leaderScopes, unionScopes, hasChurchFlock, type Flock, type FlockMember, type LeaderScope } from '../lib/flock'
import { readAgeRanges, type AgeRangeDef } from '../lib/member'
import Insight from './Insight'
import RangeControl, { DEFAULT_RANGE, bucketKey, bucketLabel, cutoff, type Range } from './RangeControl'
import { entityColor } from '../lib/mapColors'
import { aggregate, ratingColor, type RatingAgg } from '../lib/rating'

// Sección LÍDERES. Los roles son las CABEZAS de la iglesia: toda persona con un
// rol (pastor principal/afiliado, líder general, líder de equipo, predicador) se
// evalúa aquí. A cada una se le atribuyen los números de la iglesia desde su
// óptica: a quién lidera (alcance), qué actividades tiene a su cargo, su
// asistencia y —lo clave— su asistencia los días en que era responsable
// ("¿aparece cuando le toca?"), más el desempeño del área a su cargo. Un líder de
// equipo tiene rol de líder activo aunque no se lo hayan etiquetado explícito.
// Jerarquía: pastor principal → afiliado → líder de equipo → líder → predicador.

const PASTOR_P = 'pastor_principal', PASTOR_A = 'pastor_afiliado', LIDER = 'lider', PRED = 'predicador', ADMIN = 'administrador'
const sev = (v: number | null) => (v == null ? '#B9BBB6' : v >= 75 ? '#5CA27B' : v >= 50 ? '#B9A36B' : '#C2919E')
const word = (v: number | null) => (v == null ? '' : v >= 75 ? 'Constante' : v >= 50 ? 'Irregular' : 'A reforzar')
// Agrupación por FUNCIÓN: pastoral (lideran otros líderes) · de ovejas (líderes de
// iglesia) · de equipo · predicadores.
const groupLabel = (tier: number) => (tier <= 1 ? 'Funciones pastorales' : tier === 2 ? 'Líderes de ovejas' : tier === 3 ? 'Líderes de equipo' : 'Predicadores')

// Un ALCANCE de una cabeza: su equipo o su rebaño de iglesia, con el tamaño, el %
// de la iglesia que representa, y la participación de esa gente EN GENERAL (todos
// los servicios) y CUANDO LE TOCÓ (las actividades asignadas a ese alcance).
interface Alc { kind: 'equipo' | 'iglesia'; label: string; size: number; pct: number; gen: number | null; asig: number | null }

// Mini-tendencia semanal de la valoración (1–5).
function Sparkline({ pts }: { pts: number[] }) {
  if (pts.length < 2) return null
  const w = 112, h = 26
  const x = (i: number) => (i / (pts.length - 1)) * w
  const y = (v: number) => h - ((v - 1) / 4) * h
  const d = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')
  const last = pts[pts.length - 1]
  return (
    <svg viewBox={`-2 -2 ${w + 4} ${h + 4}`} className="h-7 w-28" aria-hidden>
      <path d={d} fill="none" stroke={ratingColor(last)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x(pts.length - 1)} cy={y(last)} r="2.5" fill={ratingColor(last)} />
    </svg>
  )
}

// Barra de participación: % coloreado por nivel + palabra plana.
function Bar({ v }: { v: number | null }) {
  if (v == null) return <span className="text-xs text-graysage/40">·</span>
  return (
    <div className="flex items-center gap-1.5">
      <span className="relative h-2.5 w-16 shrink-0 overflow-hidden rounded-full bg-cream">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${v}%`, backgroundColor: sev(v) }} />
      </span>
      <span className="w-8 shrink-0 text-right text-xs font-semibold tabular-nums" style={{ color: sev(v) }}>{v}%</span>
      <span className="hidden text-[0.7rem] sm:inline" style={{ color: sev(v) }}>{word(v)}</span>
    </div>
  )
}

interface Svc { id: string; at: Date; scheduleId: string | null }
interface Data {
  activeIds: Set<string>
  memberName: Map<string, string>
  memberRoleKeys: Map<string, Set<string>>
  teamName: Map<string, string>
  teamMembers: Map<string, Set<string>>
  memberLedTeams: Map<string, string[]>
  scheduleResponsible: Map<string, Set<string>>
  schedulePred: Map<string, Set<string>>
  scheduleTeams: Map<string, Set<string>>
  scheduleName: Map<string, string>
  svcs: Svc[]
  attBySvc: Map<string, Set<string>>
  ranges: AgeRangeDef[]
  universe: FlockMember[]
  flockByLeader: Map<string, Flock>
  ratings: RatingRow[]
}
interface RatingRow { leader_id: string; member_id: string; week: string; cuidado: number | null; crecimiento: number | null; comment: string | null }
interface LeaderRow {
  id: string; name: string; label: string; badges: string[]; tier: number
  scope: Set<string> | null; scopeKind: 'congregacion' | 'equipo' | 'pendiente' | 'predicador' | 'rebaño'
  scopes: LeaderScope[]
  scheduleIds: Set<string>; predScheduleIds: Set<string>; isPred: boolean
}
type SortKey = 'tier' | 'scopeN' | 'acts' | 'propia' | 'asignada' | 'area'
type RowC = LeaderRow & { scopeN: number | null; acts: number; ownN: number; asignada: number | null; propia: number | null; area: number | null; pred: number | null; alcances: Alc[]; unionPct: number; unionGen: number | null; unionAsig: number | null; rating: RatingAgg }

const SCOPE_LABEL: Record<LeaderRow['scopeKind'], string> = {
  congregacion: 'Toda la congregación', equipo: 'Su(s) equipo(s)', rebaño: 'Rebaño asignado', pendiente: 'Sin asignar', predicador: 'Predicación',
}

// Cada métrica declara a QUIÉN mide: el líder (verde, = su propio compromiso) o
// su gente a cargo (dorado, = el grupo). El color ata la tarjeta a su línea en el
// histórico y evita leer "líder vs. equipo" donde no lo hay.
const SUBJECT = { leader: { t: 'El líder', c: '#5CA27B' }, group: { t: 'Su gente', c: '#B9A36B' } } as const
function Stat({ subject, label, value, color, sub, strong }: { subject: keyof typeof SUBJECT; label: string; value: string; color?: string; sub?: string; strong?: boolean }) {
  const s = SUBJECT[subject]
  return (
    <div className={`rounded-xl px-3 py-2.5 ${strong ? 'bg-sage-light/60 ring-1 ring-sage/30' : 'bg-cream/70'}`}>
      <p className="text-[0.6rem] font-semibold uppercase tracking-wide" style={{ color: s.c }}>{s.t}</p>
      <p className="text-[0.72rem] font-medium leading-tight text-charcoal">{label}</p>
      <p className="mt-0.5 font-serif text-xl font-semibold tabular-nums" style={{ color: color ?? '#2d2d2d' }}>{value}</p>
      {sub && <p className="text-[0.65rem] leading-tight text-graysage/70">{sub}</p>}
    </div>
  )
}

function DetailTrend({ points }: { points: { label: string; asignada: number | null; area: number | null }[] }) {
  const usable = points.filter((p) => p.asignada != null || p.area != null)
  if (usable.length < 2) return <p className="py-6 text-center text-xs text-graysage/60">Pocos periodos con datos para la tendencia.</p>
  return (
    <ResponsiveContainer width="100%" height={160}>
      <LineChart data={points} margin={{ left: -18, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid strokeOpacity={0.06} vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#7E807B' }} axisLine={false} tickLine={false} minTickGap={14} />
        <YAxis tick={{ fontSize: 10, fill: '#7E807B' }} axisLine={false} tickLine={false} width={44} domain={[0, 100]} unit="%" label={{ value: '% asistencia', angle: -90, position: 'insideLeft', offset: 12, style: { fontSize: 9, fill: '#9A9C97', textAnchor: 'middle' } }} />
        <Tooltip formatter={(v, n) => [v == null ? '—' : `${v}%`, n === 'asignada' ? 'El líder · cuando le toca' : 'Su gente · participación']} labelFormatter={(l) => `Semana de ${l}`} />
        <Line type="monotone" dataKey="asignada" stroke="#5CA27B" strokeWidth={2.5} dot={{ r: 3 }} connectNulls name="asignada" />
        <Line type="monotone" dataKey="area" stroke="#B9A36B" strokeWidth={2.5} strokeDasharray="4 3" dot={{ r: 3 }} connectNulls name="area" />
      </LineChart>
    </ResponsiveContainer>
  )
}

// Perfil individual de la cabeza seleccionada: lo que la tabla comparativa resume
// en una fila, aquí se abre — su histórico ("¿aparece cuando le toca?" vs. su
// área, periodo a periodo) y las actividades concretas a su cargo.
function LeaderDetail({ row, raw, range, churchTotal }: { row: RowC; raw: Data; range: Range; churchTotal: number }) {
  const hist = useMemo(() => {
    const rng = raw.svcs.filter((s) => s.at >= cutoff(range))
    const byP = new Map<string, { at: Date; own: number; ownPres: number; area: Set<string> }>()
    for (const s of rng) {
      const k = bucketKey(s.at, range.unit)
      const e = byP.get(k) ?? { at: s.at, own: 0, ownPres: 0, area: new Set<string>() }
      e.at = s.at
      if (s.scheduleId && row.scheduleIds.has(s.scheduleId)) { e.own++; if (raw.attBySvc.get(s.id)?.has(row.id)) e.ownPres++ }
      if (row.scope) { const pres = raw.attBySvc.get(s.id); if (pres) for (const m of row.scope) if (pres.has(m)) e.area.add(m) }
      byP.set(k, e)
    }
    return [...byP.keys()].sort().map((k) => {
      const e = byP.get(k)!
      const label = range.unit === 'sem' ? e.at.toLocaleDateString('es', { day: 'numeric', month: 'short' }) : bucketLabel(k, range.unit)
      return { label, asignada: e.own ? Math.round((e.ownPres / e.own) * 100) : null, area: row.scope && row.scope.size ? Math.round((e.area.size / row.scope.size) * 100) : null }
    })
  }, [raw, range, row])

  const acts = useMemo(() => {
    const rng = raw.svcs.filter((s) => s.at >= cutoff(range))
    const m = new Map<string, { total: number; present: number }>()
    for (const s of rng) {
      if (!s.scheduleId || !row.scheduleIds.has(s.scheduleId)) continue
      const e = m.get(s.scheduleId) ?? { total: 0, present: 0 }
      e.total++; if (raw.attBySvc.get(s.id)?.has(row.id)) e.present++
      m.set(s.scheduleId, e)
    }
    return [...m.entries()]
      .map(([sid, v]) => ({ id: sid, name: raw.scheduleName.get(sid) ?? 'Actividad', pred: row.predScheduleIds.has(sid), ...v }))
      .sort((a, b) => b.total - a.total || b.present - a.present)
  }, [raw, range, row])

  // Desglose cuando la cabeza tiene VARIOS alcances (varios equipos, o equipo +
  // ovejas de iglesia): el desempeño del área de cada uno, por separado.
  const segs = useMemo(() => {
    if (row.scopes.length < 2) return []
    const rng = raw.svcs.filter((s) => s.at >= cutoff(range))
    const areaOf = (ids: Set<string>) => {
      if (!ids.size) return null
      const byP = new Map<string, Set<string>>()
      for (const s of rng) { const pres = raw.attBySvc.get(s.id); if (!pres) continue; const k = bucketKey(s.at, range.unit); const set = byP.get(k) ?? new Set<string>(); for (const m of ids) if (pres.has(m)) set.add(m); byP.set(k, set) }
      if (!byP.size) return null
      let sum = 0; for (const set of byP.values()) sum += set.size / ids.size
      return Math.round((sum / byP.size) * 100)
    }
    return row.scopes.map((s) => ({ kind: s.kind, label: s.kind === 'equipo' ? (raw.teamName.get(s.teamId!) ?? 'Equipo') : 'Ovejas de iglesia', n: s.ids.size, area: areaOf(s.ids) }))
  }, [raw, range, row])

  // Valoración de su gente en el rango: promedios por dimensión + comentarios +
  // tendencia semanal (promedio general por semana).
  const rate = useMemo(() => {
    const cut = cutoff(range).getTime()
    const rs = raw.ratings.filter((r) => r.leader_id === row.id && new Date(r.week + 'T00:00').getTime() >= cut)
    const comments = rs.filter((r) => r.comment && r.comment.trim()).map((r) => ({ who: raw.memberName.get(r.member_id) ?? 'Alguien', text: r.comment as string }))
    const wmap = new Map<string, typeof rs>()
    for (const r of rs) { const a = wmap.get(r.week) ?? []; a.push(r); wmap.set(r.week, a) }
    const weekly = [...wmap.keys()].sort().map((w) => aggregate(wmap.get(w)!).overall).filter((v): v is number => v != null)
    return { agg: aggregate(rs), comments, weekly }
  }, [raw, range, row])

  return (
    <div className="rounded-2xl bg-white p-4 ring-1 ring-sage/25">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: entityColor(row.id) }} />
          <div>
            <p className="font-serif text-base font-semibold text-charcoal">{row.name}</p>
            <p className="text-xs text-graysage">{row.label} · {row.scopes.length > 1 ? 'Varios alcances' : SCOPE_LABEL[row.scopeKind]}</p>
          </div>
        </div>
        <span className="rounded-full bg-cream px-2.5 py-1 text-[0.7rem] text-graysage">Detalle individual</span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <Stat subject="leader" label="Asistencia general" value={row.propia == null ? '·' : `${row.propia}%`} color={sev(row.propia)} sub="viene a la iglesia" />
        <Stat subject="leader" label="Cuando le toca" value={row.asignada == null ? '·' : `${row.asignada}%`} color={sev(row.asignada)} sub="en los servicios que dirige/sirve" strong />
        <Stat subject="leader" label="Actividades que dirige" value={row.acts ? String(row.acts) : '·'} sub={row.ownN ? `${row.ownN} servicios en el rango` : 'sin servicios aún'} />
        <Stat subject="group" label="Personas a cargo" value={row.scopeN != null ? String(row.scopeN) : '—'} sub={row.scopeN != null && churchTotal ? `${Math.round((row.scopeN / churchTotal) * 100)}% de la iglesia` : row.scopeKind === 'pendiente' ? 'sin asignar' : 'no aplica'} />
        <Stat subject="group" label="Participación del grupo" value={row.area == null ? '·' : `${row.area}%`} color={sev(row.area)} sub="de su gente, cada semana" />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.7rem] text-graysage">
            <span className="font-medium">Histórico por {range.unit === 'sem' ? 'semana' : range.unit === 'mes' ? 'mes' : 'año'}</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-full" style={{ backgroundColor: '#5CA27B' }} /><b style={{ color: '#5CA27B' }}>El líder</b> · cuando le toca</span>
            <span className="flex items-center gap-1"><span className="inline-block h-0 w-3 border-t-2 border-dashed" style={{ borderColor: '#B9A36B' }} /><b style={{ color: '#B9A36B' }}>Su gente</b> · participación</span>
          </div>
          <DetailTrend points={hist} />
          <p className="mt-1 text-[0.65rem] leading-snug text-graysage/70">Son dos medidas distintas, no una comparación: el verde es la asistencia <b>del líder</b> en los servicios que dirige; el dorado es la participación <b>de su gente</b> en la semana. No se miden sobre los mismos servicios.</p>
        </div>
        <div className="lg:col-span-2">
          <p className="mb-2 text-[0.7rem] font-medium text-graysage">Actividades a su cargo</p>
          {acts.length === 0 ? (
            <p className="rounded-xl bg-cream/60 px-3 py-4 text-center text-xs text-graysage/70">Sin actividades realizadas en este rango.</p>
          ) : (
            <div className="space-y-1.5">
              {acts.map((a) => {
                const pct = a.total ? Math.round((a.present / a.total) * 100) : 0
                return (
                  <div key={a.id} className="flex items-center gap-2 text-xs">
                    <span className="flex-1 truncate text-charcoal" title={a.name}>{a.name}{a.pred && <span className="ml-1 rounded-full bg-sage-light px-1.5 py-0.5 text-[0.6rem] font-medium text-sage-dark">predica</span>}</span>
                    <span className="w-14 shrink-0 text-right tabular-nums text-graysage">{a.present}/{a.total}</span>
                    <span className="w-9 shrink-0 text-right font-semibold tabular-nums" style={{ color: sev(pct) }}>{pct}%</span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {segs.length > 0 && (
        <div className="mt-4 border-t border-black/5 pt-3">
          <p className="mb-2 text-[0.7rem] font-medium text-graysage">Desglose por alcance <span className="text-graysage/60">· se evalúan por separado</span></p>
          <div className="space-y-1.5">
            {segs.map((s, i) => (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className={`rounded-full px-2 py-0.5 font-medium ${s.kind === 'equipo' ? 'bg-clay/10 text-clay' : 'bg-sage-light text-sage-dark'}`}>{s.kind === 'equipo' ? 'Equipo' : 'Iglesia'}</span>
                <span className="flex-1 truncate text-charcoal" title={s.label}>{s.label}</span>
                <span className="w-16 shrink-0 text-right tabular-nums text-graysage">{s.n} a cargo</span>
                <span className="w-10 shrink-0 text-right font-semibold tabular-nums" style={{ color: sev(s.area) }}>{s.area == null ? '·' : `${s.area}%`}</span>
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-[0.65rem] leading-snug text-graysage/70">El % es el desempeño del área de cada alcance (participación semanal de esa gente). Arriba, "Participación del grupo" resume todos juntos.</p>
        </div>
      )}

      {/* Valoración de su gente (1–5): cómo lo califican quienes cuida. */}
      <div className="mt-4 border-t border-black/5 pt-3">
        <p className="mb-2 text-[0.7rem] font-medium text-graysage">Cómo lo valora su gente {rate.agg.raters > 0 && <span className="text-graysage/60">· {rate.agg.raters} {rate.agg.raters === 1 ? 'persona' : 'personas'}</span>}</p>
        {rate.agg.raters === 0 ? (
          <p className="text-xs text-graysage/60">Aún sin valoraciones en este rango.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {([['Cuidado', rate.agg.cuidado], ['Crecimiento', rate.agg.crecimiento], ['General', rate.agg.overall]] as const).map(([lab, v]) => (
                <div key={lab} className="rounded-xl bg-cream/70 px-3 py-2">
                  <p className="text-[0.65rem] text-graysage">{lab}</p>
                  <p className="font-serif text-lg font-semibold tabular-nums" style={{ color: ratingColor(v) }}>{v ?? '·'}<span className="text-xs text-graysage/50"> /5</span></p>
                </div>
              ))}
              {rate.weekly.length >= 2 && (
                <div className="rounded-xl bg-cream/70 px-3 py-2">
                  <p className="text-[0.65rem] text-graysage">Tendencia semanal</p>
                  <Sparkline pts={rate.weekly} />
                </div>
              )}
            </div>
            {rate.comments.length > 0 && (
              <div className="mt-2 space-y-1">
                {rate.comments.slice(0, 3).map((c, i) => (
                  <p key={i} className="text-xs text-graysage"><span className="text-charcoal">{c.who}:</span> “{c.text}”</p>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default function LeaderStats({ churchId, onSelect }: { churchId: string; onSelect?: (leaderId: string | null) => void }) {
  const [range, setRange] = useState<Range>(DEFAULT_RANGE)
  const [raw, setRaw] = useState<Data | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('tier')
  const [mode, setMode] = useState<'general' | 'asignada'>('general') // métricas en general o cuando le tocó
  const [selId, setSelId] = useState<string | null>(null)
  // Clic en una fila → aísla a ese líder (su gente a cargo) en el mapa.
  const pickLeader = (id: string) => { const n = selId === id ? null : id; setSelId(n); onSelect?.(n) }

  useEffect(() => {
    let alive = true
    ;(async () => {
      const [memRes, mrRes, roleRes, teamRes, mtRes, schRes, stRes, svcRes, flockRes, churchRes, ratRes] = await Promise.all([
        supabase.from('members').select('id, full_name, status, sex, is_baptized, birth_date, age_group'),
        supabase.from('member_roles').select('member_id, role_id'),
        supabase.from('roles').select('id, key'),
        supabase.from('teams').select('id, name'),
        supabase.from('member_teams').select('member_id, team_id, is_leader'),
        supabase.from('activity_schedules').select('id, name, assignees').eq('church_id', churchId),
        supabase.from('schedule_teams').select('schedule_id, team_id'),
        supabase.from('service_attendance').select('service_id, starts_at, schedule_id'),
        supabase.from('leader_flock').select('member_id, audience, manual_member_ids'),
        supabase.from('churches').select('settings').eq('id', churchId).maybeSingle(),
        supabase.from('leader_rating').select('leader_id, member_id, week, cuidado, crecimiento, comment'),
      ])
      const att = await fetchAll<{ member_id: string; service_id: string }>(() => supabase.from('attendance').select('member_id, service_id'))
      if (!alive) return

      const roleKeyById = new Map(((roleRes.data ?? []) as { id: string; key: string }[]).map((r) => [r.id, r.key]))
      const predRoleId = ((roleRes.data ?? []) as { id: string; key: string }[]).find((r) => r.key === PRED)?.id ?? null
      const memberName = new Map<string, string>()
      const activeIds = new Set<string>()
      for (const m of (memRes.data ?? []) as { id: string; full_name: string; status: string }[]) {
        memberName.set(m.id, m.full_name)
        if (m.status !== 'archived' && m.status !== 'cambio_membresia') activeIds.add(m.id)
      }
      const memberRoleKeys = new Map<string, Set<string>>()
      const memberRoleIds = new Map<string, Set<string>>()
      const predMembersAll = new Set<string>()
      for (const r of (mrRes.data ?? []) as { member_id: string; role_id: string }[]) {
        const ri = memberRoleIds.get(r.member_id) ?? new Set<string>(); ri.add(r.role_id); memberRoleIds.set(r.member_id, ri)
        const k = roleKeyById.get(r.role_id); if (!k) continue
        const s = memberRoleKeys.get(r.member_id) ?? new Set<string>(); s.add(k); memberRoleKeys.set(r.member_id, s)
        if (k === PRED) predMembersAll.add(r.member_id)
      }
      const teamName = new Map(((teamRes.data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]))
      const teamMembers = new Map<string, Set<string>>()
      const memberTeamIds = new Map<string, Set<string>>()
      const memberLedTeams = new Map<string, string[]>()
      for (const r of (mtRes.data ?? []) as { member_id: string; team_id: string; is_leader: boolean }[]) {
        const s = teamMembers.get(r.team_id) ?? new Set<string>(); s.add(r.member_id); teamMembers.set(r.team_id, s)
        const ti = memberTeamIds.get(r.member_id) ?? new Set<string>(); ti.add(r.team_id); memberTeamIds.set(r.member_id, ti)
        if (r.is_leader) { const a = memberLedTeams.get(r.member_id) ?? []; a.push(r.team_id); memberLedTeams.set(r.member_id, a) }
      }
      const scheduleResponsible = new Map<string, Set<string>>()
      const schedulePred = new Map<string, Set<string>>()
      const scheduleName = new Map<string, string>()
      for (const s of (schRes.data ?? []) as { id: string; name: string | null; assignees: unknown }[]) {
        scheduleName.set(s.id, s.name ?? 'Actividad')
        const asg = readAssignees(s.assignees)
        const resp = new Set<string>(), pred = new Set<string>()
        for (const a of asg) {
          if (a.kind === 'member') resp.add(a.id)
          else if (a.kind === 'role' && predRoleId && a.id === predRoleId) {
            for (const id of a.memberIds.length ? a.memberIds : [...predMembersAll]) pred.add(id)
          }
        }
        if (resp.size) scheduleResponsible.set(s.id, resp)
        if (pred.size) schedulePred.set(s.id, pred)
      }
      const scheduleTeams = new Map<string, Set<string>>()
      for (const r of (stRes.data ?? []) as { schedule_id: string; team_id: string }[]) { const s = scheduleTeams.get(r.schedule_id) ?? new Set<string>(); s.add(r.team_id); scheduleTeams.set(r.schedule_id, s) }
      const attBySvc = new Map<string, Set<string>>()
      for (const a of att) { const s = attBySvc.get(a.service_id) ?? new Set<string>(); s.add(a.member_id); attBySvc.set(a.service_id, s) }
      const svcs = ((svcRes.data ?? []) as { service_id: string; starts_at: string | null; schedule_id: string | null }[])
        .filter((s) => s.starts_at)
        .map((s) => ({ id: s.service_id, at: new Date(s.starts_at as string), scheduleId: s.schedule_id }))
        .sort((a, b) => a.at.getTime() - b.at.getTime())

      const ranges = readAgeRanges(churchRes.data?.settings)
      const universe: FlockMember[] = []
      for (const m of (memRes.data ?? []) as { id: string; status: string; sex: string | null; is_baptized: boolean | null; birth_date: string | null; age_group: string | null }[]) {
        if (m.status === 'archived' || m.status === 'cambio_membresia') continue
        universe.push({ id: m.id, sex: m.sex, is_baptized: m.is_baptized, birth_date: m.birth_date, age_group: m.age_group, roleIds: memberRoleIds.get(m.id) ?? new Set(), teamIds: memberTeamIds.get(m.id) ?? new Set() })
      }
      const flockByLeader = new Map<string, Flock>()
      for (const r of (flockRes.data ?? []) as { member_id: string; audience: unknown; manual_member_ids: string[] | null }[]) {
        flockByLeader.set(r.member_id, { audience: readAudience(r.audience), manual: r.manual_member_ids ?? [] })
      }

      const ratings = (ratRes.data ?? []) as RatingRow[]
      setRaw({ activeIds, memberName, memberRoleKeys, teamName, teamMembers, memberLedTeams, scheduleResponsible, schedulePred, scheduleTeams, scheduleName, svcs, attBySvc, ranges, universe, flockByLeader, ratings })
    })()
    return () => { alive = false }
  }, [churchId])

  const leaders = useMemo<LeaderRow[]>(() => {
    if (!raw) return []
    const candidates = new Set<string>()
    for (const [id, keys] of raw.memberRoleKeys) if (keys.has(PASTOR_P) || keys.has(PASTOR_A) || keys.has(LIDER) || keys.has(PRED)) candidates.add(id)
    for (const id of raw.memberLedTeams.keys()) candidates.add(id)
    const out: LeaderRow[] = []
    for (const id of candidates) {
      if (!raw.activeIds.has(id)) continue
      const keys = raw.memberRoleKeys.get(id) ?? new Set<string>()
      const isPP = keys.has(PASTOR_P), isPA = keys.has(PASTOR_A), isL = keys.has(LIDER), isPred = keys.has(PRED)
      const led = raw.memberLedTeams.get(id) ?? []
      const teamNames = led.map((t) => raw.teamName.get(t) ?? 'equipo')
      const teamsLabel = teamNames.length <= 2 ? teamNames.join(' y ') : `${teamNames[0]}, ${teamNames[1]} +${teamNames.length - 2}`
      let tier = 4, label = 'Predicador'
      if (isPP) { tier = 0; label = 'Pastor principal' }
      else if (isPA) { tier = 1; label = 'Pastor afiliado' }
      else if (isL) { tier = 2; label = led.length ? `Líder de iglesia · lidera ${teamsLabel}` : 'Líder de iglesia' }
      else if (led.length) { tier = 3; label = 'Líder de ' + teamsLabel }

      // Alcances SEGMENTADOS: un alcance por equipo que lidera (automático) + el de
      // iglesia (rebaño/pastor). Se evalúan por separado en el detalle; el total "a
      // cargo" y el desempeño del área de la tabla usan la unión.
      const isChurchLeader = isPP || isPA || isL
      const scopes = leaderScopes(id, {
        ledTeamIds: led, teamMembers: raw.teamMembers, isChurchLeader, isPastor: isPP || isPA,
        activeIds: raw.activeIds, flock: raw.flockByLeader.get(id), universe: raw.universe, ranges: raw.ranges,
      })
      const scope = scopes.length ? unionScopes(scopes) : null
      const hasFlock = hasChurchFlock(raw.flockByLeader.get(id))
      let scopeKind: LeaderRow['scopeKind']
      if (!scopes.length) scopeKind = isL ? 'pendiente' : 'predicador'
      else if (scopes.length > 1) scopeKind = 'rebaño'
      else scopeKind = scopes[0].kind === 'equipo' ? 'equipo' : hasFlock ? 'rebaño' : 'congregacion'

      const scheduleIds = new Set<string>()
      for (const [sid, resp] of raw.scheduleResponsible) if (resp.has(id)) scheduleIds.add(sid)
      const predScheduleIds = new Set<string>()
      if (isPred) for (const [sid, pred] of raw.schedulePred) if (pred.has(id)) { scheduleIds.add(sid); predScheduleIds.add(sid) }
      if (led.length) for (const [sid, ts] of raw.scheduleTeams) if (led.some((t) => ts.has(t))) scheduleIds.add(sid)

      const badges: string[] = []
      if (isPred && tier !== 4) badges.push('Predica')
      if (keys.has(ADMIN)) badges.push('Admin')
      out.push({ id, name: raw.memberName.get(id) ?? 'Responsable', label, badges, tier, scope, scopeKind, scopes, scheduleIds, predScheduleIds, isPred })
    }
    return out
  }, [raw])

  const rows = useMemo<RowC[]>(() => {
    if (!raw) return []
    const rng = raw.svcs.filter((s) => s.at >= cutoff(range))
    const periods = new Set(rng.map((s) => bucketKey(s.at, range.unit)))
    const churchN = raw.activeIds.size
    // Valoraciones del rango, agrupadas por líder.
    const cut = cutoff(range).getTime()
    const ratByLeader = new Map<string, RatingRow[]>()
    for (const r of raw.ratings) { if (new Date(r.week + 'T00:00').getTime() < cut) continue; const a = ratByLeader.get(r.leader_id) ?? []; a.push(r); ratByLeader.set(r.leader_id, a) }
    // Participación de un grupo de personas sobre una lista de servicios: media de
    // (presentes únicos ÷ tamaño) por periodo. General = todos los servicios;
    // cuando le tocó = los servicios asignados a ese alcance.
    const participation = (ids: Set<string>, svcList: Svc[]): number | null => {
      if (!ids.size) return null
      const byP = new Map<string, Set<string>>()
      for (const s of svcList) { const pres = raw.attBySvc.get(s.id); if (!pres) continue; const k = bucketKey(s.at, range.unit); const set = byP.get(k) ?? new Set<string>(); for (const m of ids) if (pres.has(m)) set.add(m); byP.set(k, set) }
      if (!byP.size) return null
      let sum = 0; for (const set of byP.values()) sum += set.size / ids.size
      return Math.round((sum / byP.size) * 100)
    }
    // Etiqueta del alcance de iglesia a partir de su audiencia.
    const audLabel = (L: LeaderRow): string => {
      const f = raw.flockByLeader.get(L.id)
      if (!f || f.audience.all) return 'Toda la iglesia'
      const parts: string[] = []
      for (const k of f.audience.ageKeys) parts.push(raw.ranges.find((r) => r.key === k)?.name ?? k)
      for (const t of f.audience.teamIds) parts.push(raw.teamName.get(t) ?? 'equipo')
      for (const fl of f.audience.filters) parts.push(fl === 'masculino' ? 'hombres' : fl === 'femenino' ? 'mujeres' : fl === 'baptized' ? 'bautizados' : fl === 'unbaptized' ? 'no bautizados' : fl)
      if (f.audience.roleIds.length) parts.push('por rol')
      if (f.manual.length && !parts.length) return 'Ovejas asignadas'
      return parts.length ? 'Ovejas: ' + parts.join(' · ') : 'Ovejas asignadas'
    }

    return leaders.map((L) => {
      // Individual del líder: general (asiste a la iglesia) y cuando le tocó (asiste
      // a lo que dirige/sirve).
      const own = rng.filter((s) => s.scheduleId && L.scheduleIds.has(s.scheduleId))
      const ownPresent = own.filter((s) => raw.attBySvc.get(s.id)?.has(L.id)).length
      const asignada = own.length ? Math.round((ownPresent / own.length) * 100) : null
      const periodsAtt = new Set(rng.filter((s) => raw.attBySvc.get(s.id)?.has(L.id)).map((s) => bucketKey(s.at, range.unit)))
      const propia = periods.size ? Math.round((periodsAtt.size / periods.size) * 100) : null

      // Alcances segmentados con participación general y asignada de su gente.
      const alcances: Alc[] = L.scopes.map((sc) => {
        const assigned = sc.kind === 'equipo'
          ? rng.filter((s) => s.scheduleId && raw.scheduleTeams.get(s.scheduleId)?.has(sc.teamId!))
          : rng.filter((s) => s.scheduleId && (raw.scheduleResponsible.get(s.scheduleId)?.has(L.id) || raw.schedulePred.get(s.scheduleId)?.has(L.id)))
        return {
          kind: sc.kind,
          label: sc.kind === 'equipo' ? (raw.teamName.get(sc.teamId!) ?? 'Equipo') : audLabel(L),
          size: sc.ids.size,
          pct: churchN ? Math.round((sc.ids.size / churchN) * 100) : 0,
          gen: participation(sc.ids, rng),
          asig: participation(sc.ids, assigned),
        }
      })
      const scopeN = L.scope ? L.scope.size : null
      const unionGen = L.scope ? participation(L.scope, rng) : null
      const unionAsig = L.scope ? participation(L.scope, own) : null
      const unionPct = L.scope && churchN ? Math.round((L.scope.size / churchN) * 100) : 0
      const pred = L.isPred ? rng.filter((s) => s.scheduleId && L.predScheduleIds.has(s.scheduleId) && raw.attBySvc.get(s.id)?.has(L.id)).length : null
      const rating = aggregate(ratByLeader.get(L.id) ?? [])
      return { ...L, scopeN, acts: L.scheduleIds.size, ownN: own.length, asignada, propia, area: unionGen, pred, alcances, unionPct, unionGen, unionAsig, rating }
    })
  }, [leaders, raw, range])

  const sorted = useMemo(() => {
    const r = [...rows]
    if (sortKey === 'tier') return r.sort((a, b) => a.tier - b.tier || (b.asignada ?? -1) - (a.asignada ?? -1) || a.name.localeCompare(b.name))
    const n = (v: number | null) => (v == null ? -1 : v)
    return r.sort((a, b) => n((b as Record<SortKey, number | null>)[sortKey]) - n((a as Record<SortKey, number | null>)[sortKey]))
  }, [rows, sortKey])

  const churchTotal = raw ? raw.activeIds.size : 0
  const selRow = rows.find((r) => r.id === selId) ?? null
  const accountable = rows.filter((r) => r.asignada != null && r.ownN >= 3)
  const weakest = accountable.length ? accountable.reduce((a, b) => (b.asignada! < a.asignada! ? b : a)) : null
  const strongest = accountable.length ? accountable.reduce((a, b) => (b.asignada! > a.asignada! ? b : a)) : null

  const SORTS: [SortKey, string][] = [['tier', 'Jerarquía'], ['scopeN', 'A cargo']]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
        <div>
          <h3 className="font-serif text-lg font-semibold text-charcoal">Líderes</h3>
          <p className="text-sm text-graysage">Cada cabeza y su alcance. Compara su participación <b style={{ color: '#5CA27B' }}>individual</b> con la de <b style={{ color: '#B9A36B' }}>su gente</b>, en general o solo cuando le tocó. Toca una fila para el detalle.</p>
        </div>
        <RangeControl value={range} onChange={setRange} size="sm" />
      </div>

      {!raw ? (
        <p className="py-8 text-center text-sm text-graysage">Cargando líderes…</p>
      ) : !rows.length ? (
        <p className="rounded-2xl bg-white py-10 text-center text-sm text-graysage ring-1 ring-black/5">Aún no hay personas con rol de liderazgo asignado.</p>
      ) : (
        <>
          {weakest && strongest && weakest.id !== strongest.id && (
            <Insight tone={weakest.asignada! < 70 ? 'warn' : 'good'}>
              {weakest.asignada! < 70
                ? <>Eslabón a reforzar: <b>{weakest.name}</b> ({weakest.label}) asistió al {weakest.asignada}% de las actividades que lideraba. El más constante es {strongest.name} ({strongest.asignada}%).</>
                : <>Liderazgo constante: todos superan el 70% de asistencia en sus actividades. El más alto es {strongest.name} ({strongest.asignada}%).</>}
            </Insight>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-graysage">Ordenar:</span>
              {SORTS.map(([k, lab]) => (
                <button key={k} onClick={() => setSortKey(k)} className={`rounded-full px-2.5 py-1 font-medium transition ${sortKey === k ? 'bg-white text-charcoal shadow-sm ring-1 ring-black/5' : 'text-graysage hover:text-charcoal'}`}>{lab}</button>
              ))}
            </div>
            {/* Interruptor: métricas en general o solo cuando le tocó. */}
            <div className="flex items-center gap-0.5 rounded-full bg-cream p-0.5">
              {([['general', 'En general'], ['asignada', 'Cuando le tocó']] as const).map(([m, lab]) => (
                <button key={m} onClick={() => setMode(m)} title={m === 'general' ? 'Participación en todos los servicios de la iglesia' : 'Participación solo en las actividades asignadas a cada quien'} className={`rounded-full px-2.5 py-1 font-medium transition ${mode === m ? 'bg-white text-charcoal shadow-sm ring-1 ring-black/5' : 'text-graysage hover:text-charcoal'}`}>{lab}</button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-black/5">
            <table className="w-full min-w-[740px] text-sm">
              <thead>
                <tr className="border-b border-black/5 text-xs text-graysage">
                  <th className="sticky left-0 z-10 bg-white px-4 py-2.5 text-left font-medium">Responsable</th>
                  <th className="px-3 py-2.5 text-right font-medium" title="Porcentaje de la congregación que representa su alcance (y el total de personas).">A cargo</th>
                  <th className="px-3 py-2.5 text-left font-medium" style={{ color: '#5CA27B' }} title={mode === 'general' ? 'Asistencia del propio líder a la iglesia' : 'Asistencia del líder a lo que dirige o sirve'}>Él</th>
                  <th className="px-3 py-2.5 text-left font-medium" style={{ color: '#B9A36B' }} title={mode === 'general' ? 'Participación de su gente en todos los servicios' : 'Asistencia de su gente a las actividades asignadas a ese alcance'}>Su gente</th>
                  <th className="px-3 py-2.5 text-left font-medium" title="Cómo lo valora su gente (1–5): promedio de cuidado y crecimiento.">Valoración</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r, i) => {
                  const groupHdr = sortKey === 'tier' && (i === 0 || groupLabel(sorted[i - 1].tier) !== groupLabel(r.tier))
                  const el = mode === 'general' ? r.propia : r.asignada
                  const multi = r.alcances.length > 1
                  const geneOf = (a: Alc) => (mode === 'general' ? a.gen : a.asig)
                  const sel = selId === r.id
                  const nameCell = (
                    <td className={`sticky left-0 z-10 px-4 py-2.5 ${sel ? 'bg-sage-light' : 'bg-white'}`}>
                      <div className="flex items-center gap-1.5 font-medium text-charcoal">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: entityColor(r.id) }} title="Color en el mapa" />
                        {r.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-xs text-graysage">
                        <span>{r.label}</span>
                        {r.pred != null && r.pred > 0 && <span className="rounded-full bg-sage-light px-1.5 py-0.5 text-[0.65rem] font-medium text-sage-dark">{r.pred} predic.</span>}
                        {r.badges.map((b) => <span key={b} className="rounded-full bg-cream px-1.5 py-0.5 text-[0.65rem]">{b}</span>)}
                      </div>
                    </td>
                  )
                  const aCargo = r.scopeN != null
                    ? <span className="tabular-nums text-charcoal">{r.unionPct}% <span className="text-graysage/50">· {r.scopeN}</span></span>
                    : <span className="text-graysage/50" title={r.scopeKind === 'pendiente' ? 'Sin personas asignadas todavía' : 'No aplica a este rol'}>{r.scopeKind === 'pendiente' ? '—' : '·'}</span>
                  return (
                    <Fragment key={r.id}>
                      {groupHdr && <tr><td colSpan={5} className="bg-cream/50 px-4 py-1.5 text-[0.7rem] font-semibold uppercase tracking-wide text-graysage">{groupLabel(r.tier)}</td></tr>}
                      <tr onClick={() => pickLeader(r.id)} className={`cursor-pointer ${multi ? '' : 'border-b border-black/5 last:border-0'} ${sel ? 'bg-sage-light/40' : 'hover:bg-cream/50'}`}>
                        {nameCell}
                        <td className="whitespace-nowrap px-3 py-2.5 text-right">{aCargo}</td>
                        <td className="px-3 py-2.5"><Bar v={el} /></td>
                        <td className="px-3 py-2.5">{multi ? <span className="text-[0.7rem] text-graysage/50">por alcance ↓</span> : <Bar v={r.alcances[0] ? geneOf(r.alcances[0]) : null} />}</td>
                        <td className="px-3 py-2.5">
                          {r.rating.raters > 0
                            ? <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs" title={`Cuidado ${r.rating.cuidado ?? '–'} · Crecimiento ${r.rating.crecimiento ?? '–'} · ${r.rating.raters} ${r.rating.raters === 1 ? 'persona' : 'personas'}`}>
                                <span className="font-semibold tabular-nums" style={{ color: ratingColor(r.rating.overall) }}>{r.rating.overall}</span>
                                <span style={{ color: '#E0A83D' }}>★</span>
                                <span className="text-graysage/50">· {r.rating.raters}</span>
                              </span>
                            : <span className="text-xs text-graysage/40">—</span>}
                        </td>
                      </tr>
                      {multi && r.alcances.map((a, j) => (
                        <tr key={j} onClick={() => pickLeader(r.id)} className={`cursor-pointer ${j === r.alcances.length - 1 ? 'border-b border-black/5 last:border-0' : ''} ${sel ? 'bg-sage-light/40' : 'hover:bg-cream/50'}`}>
                          <td className={`sticky left-0 z-10 px-4 py-1.5 ${sel ? 'bg-sage-light' : 'bg-white'}`}>
                            <div className="flex items-center gap-1.5 pl-5 text-xs text-graysage">
                              <span className="text-graysage/40">↳</span>
                              <span className={`rounded-full px-1.5 py-0.5 text-[0.6rem] font-medium ${a.kind === 'equipo' ? 'bg-clay/10 text-clay' : 'bg-sage-light text-sage-dark'}`}>{a.kind === 'equipo' ? 'Equipo' : 'Iglesia'}</span>
                              <span className="truncate text-charcoal" title={a.label}>{a.label}</span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-graysage">{a.pct}% <span className="text-graysage/50">· {a.size}</span></td>
                          <td className="px-3 py-1.5"></td>
                          <td className="px-3 py-1.5"><Bar v={geneOf(a)} /></td>
                          <td className="px-3 py-1.5"></td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>

          {selRow && raw
            ? <LeaderDetail row={selRow} raw={raw} range={range} churchTotal={churchTotal} />
            : <p className="text-center text-xs text-graysage/60">Toca una fila para ver el detalle individual de esa cabeza (y aislar su gente en el mapa).</p>}

          <p className="text-xs text-graysage/70"><b>A cargo</b> = % de la iglesia que representa su alcance. <b style={{ color: '#5CA27B' }}>Él</b> = su participación individual · <b style={{ color: '#B9A36B' }}>Su gente</b> = la de su alcance. <b>En general</b> = todos los servicios; <b>Cuando le tocó</b> = solo las actividades asignadas. Toca una fila para el detalle. <span title="pendiente de asignar">“—”</span> = sin alcance asignado.</p>
        </>
      )}
    </div>
  )
}
