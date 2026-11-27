import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { supabase, fetchAll } from '../lib/supabase'
import { ageFromBirth, displayAgeRange, readAgeRanges, DEFAULT_AGE_RANGES, type AgeRangeDef } from '../lib/member'
import { BAPTIZED, NOT_BAPTIZED, SEX_MALE, SEX_FEMALE } from '../lib/mapColors'
import Insight from './Insight'

// Base de SEGMENTACIÓN de personas (Pilar A): desglose por asistencia, vínculo,
// bautismo, género y edad. En BARRAS (simple de leer). Al tocar una tarjeta de
// bautismo/género/edad, el dato se refleja en el MAPA de la franja derecha (la
// "pantalla"): ahí se ve la composición, por eso ya no hay donut en la tarjeta.

interface M {
  id: string
  status: string
  sex: string | null
  isBaptized: boolean
  birthDate: string | null
  ageGroup: string | null
  roleIds: string[]
  teamIds: string[]
}
interface RawMember {
  id: string
  status: string
  sex: string | null
  is_baptized: boolean
  birth_date: string | null
  age_group: string | null
  member_roles: { role_id: string }[] | null
  member_teams: { team_id: string }[] | null
}
interface Item { label: string; value: number; color?: string }

const counted = (s: string) => s !== 'archived' && s !== 'cambio_membresia'

const C = { green: '#5CA27B', gold: '#B9A36B', gray: '#9A9C97', grayL: '#CFD0CC' }

// Lunes de la semana (clave para contar semanas distintas asistidas).
const mondayKey = (d: Date) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}` }
// Clasificación por CONSTANCIA de asistencia (semanas asistidas en 8 semanas +
// última asistencia). Del más al menos constante.
const TIERS: { key: string; label: string; color: string }[] = [
  { key: 'nucleo', label: 'Núcleo', color: '#2f7d53' },
  { key: 'frecuente', label: 'Frecuente', color: '#5CA27B' },
  { key: 'regular', label: 'Regular', color: '#B9A36B' },
  { key: 'esporadico', label: 'Esporádico', color: '#C2919E' },
  { key: 'inactivo', label: 'Inactivo (+60 d)', color: '#9A9C97' },
  { key: 'sinreg', label: 'Sin registro', color: '#CFD0CC' },
]

// Barra apilada (partes de un todo) + leyenda con conteo y %.
function Stacked({ parts, total }: { parts: Item[]; total: number }) {
  const sum = total || parts.reduce((a, p) => a + p.value, 0) || 1
  return (
    <>
      <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-cream">
        {parts.filter((p) => p.value > 0).map((p, i) => (
          <div key={i} style={{ width: `${(p.value / sum) * 100}%`, backgroundColor: p.color }} title={`${p.label}: ${p.value}`} />
        ))}
      </div>
      <div className="mt-3 space-y-1.5">
        {parts.map((p, i) => (
          <div key={i} className="flex items-center gap-2 text-xs">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: p.color }} />
            <span className="truncate text-graysage">{p.label}</span>
            <span className="ml-auto font-medium tabular-nums text-charcoal">{p.value}</span>
            <span className="w-9 text-right tabular-nums text-graysage">{Math.round((p.value / sum) * 100)}%</span>
          </div>
        ))}
      </div>
    </>
  )
}

// Lista de categorías con barra de magnitud; usa el color de cada ítem si lo trae.
function Bars({ items, accent = '#5CA27B', empty = 'Sin datos' }: { items: Item[]; accent?: string; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value))
  if (items.length === 0) return <p className="py-2 text-xs text-graysage/60">{empty}</p>
  return (
    <div className="space-y-1.5">
      {items.map((it, i) => (
        <div key={i} className="flex items-center gap-2 text-xs">
          <span className="flex w-28 shrink-0 items-center gap-1.5 text-graysage" title={it.label}>
            {it.color && <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: it.color }} />}
            <span className="truncate">{it.label}</span>
          </span>
          <span className="relative h-3 flex-1 overflow-hidden rounded-full bg-cream">
            <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(it.value / max) * 100}%`, backgroundColor: it.color ?? accent }} />
          </span>
          <span className="w-7 text-right font-medium tabular-nums text-charcoal">{it.value}</span>
        </div>
      ))}
    </div>
  )
}

// Tarjeta de desglose: barras. Las que pintan su dato en el mapa (bautismo/género/
// edad) son seleccionables (anillo al estar activas) y reflejan el dato en la
// franja derecha. Las demás solo muestran su composición.
function Card({ title, mappable, selected, tint = 'bg-white', spanCls = '', hint, onSelect, children }: { title: string; mappable: boolean; selected: boolean; tint?: string; spanCls?: string; hint?: string; onSelect?: () => void; children: ReactNode }) {
  return (
    <div
      data-seg-card
      onClick={mappable ? onSelect : undefined}
      className={`${spanCls} rounded-2xl p-4 shadow-[0_10px_26px_-16px_rgba(0,0,0,0.3)] ring-1 transition ${tint} ${selected ? 'ring-sage shadow-lg' : 'ring-black/5'} ${mappable ? 'cursor-pointer hover:ring-sage/50' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-charcoal">{title}</span>
        {mappable && <span className={`shrink-0 text-[0.65rem] ${selected ? 'text-sage-dark' : 'text-graysage/50'}`}>{selected ? 'en el mapa ●' : 'ver en el mapa'}</span>}
      </div>
      <div className="mt-2.5">{children}</div>
      {hint && <p className="mt-2.5 text-xs text-graysage/80">{hint}</p>}
    </div>
  )
}

const SEX_LABEL: Record<string, string> = { M: 'Hombres', masculino: 'Hombres', F: 'Mujeres', femenino: 'Mujeres' }
const CARD_MAP: Record<string, 'bautismo' | 'sexo' | 'edad'> = { bautismo: 'bautismo', genero: 'sexo', edad: 'edad' }

export default function MembersOverview({ churchId, onMapView }: { churchId: string; onMapView?: (mode: 'bautismo' | 'sexo' | 'edad') => void }) {
  const [members, setMembers] = useState<M[] | null>(null)
  const [ageRanges, setAgeRanges] = useState<AgeRangeDef[]>(DEFAULT_AGE_RANGES)
  const [attMap, setAttMap] = useState<Map<string, string | null>>(new Map())
  const [freqMap, setFreqMap] = useState<Map<string, number>>(new Map())
  const [minBaptAge, setMinBaptAge] = useState(12)
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('[data-seg-card]')) setSelected(null) }
    document.addEventListener('click', onDoc)
    return () => document.removeEventListener('click', onDoc)
  }, [])

  useEffect(() => {
    let alive = true
    ;(async () => {
      const [membersRes, churchRes, attRes, svcRes] = await Promise.all([
        supabase.from('members').select('id, status, sex, is_baptized, birth_date, age_group, member_roles(role_id), member_teams(team_id)'),
        supabase.from('churches').select('settings').eq('id', churchId).maybeSingle(),
        supabase.from('member_attendance').select('member_id, last_attended'),
        supabase.from('services').select('id, starts_at').eq('church_id', churchId),
      ])
      const attRecords = await fetchAll<{ member_id: string; service_id: string }>(() => supabase.from('attendance').select('member_id, service_id'))
      if (!alive) return
      setAgeRanges(readAgeRanges(churchRes.data?.settings))
      setMinBaptAge((churchRes.data?.settings as { min_baptism_age?: number } | null)?.min_baptism_age ?? 12)
      setAttMap(new Map(((attRes.data ?? []) as { member_id: string; last_attended: string | null }[]).map((r) => [r.member_id, r.last_attended])))
      // Semanas distintas asistidas en las últimas 8 semanas, por miembro.
      const cut8 = Date.now() - 56 * 86400000
      const svcWeek = new Map<string, string>()
      for (const s of (svcRes.data ?? []) as { id: string; starts_at: string | null }[]) { if (!s.starts_at) continue; const d = new Date(s.starts_at); if (d.getTime() >= cut8) svcWeek.set(s.id, mondayKey(d)) }
      const weeks = new Map<string, Set<string>>()
      for (const a of attRecords) { const wk = svcWeek.get(a.service_id); if (!wk) continue; const s = weeks.get(a.member_id) ?? new Set<string>(); s.add(wk); weeks.set(a.member_id, s) }
      const freq = new Map<string, number>(); for (const [mid, s] of weeks) freq.set(mid, s.size)
      setFreqMap(freq)
      setMembers(
        ((membersRes.data ?? []) as unknown as RawMember[]).map((m) => ({
          id: m.id,
          status: m.status,
          sex: m.sex,
          isBaptized: Boolean(m.is_baptized),
          birthDate: m.birth_date,
          ageGroup: m.age_group,
          roleIds: (m.member_roles ?? []).map((r) => r.role_id),
          teamIds: (m.member_teams ?? []).map((t) => t.team_id),
        })),
      )
    })()
    return () => { alive = false }
  }, [churchId])

  const seg = useMemo(() => {
    const list = (members ?? []).filter((m) => counted(m.status))
    const total = list.length
    const baptized = list.filter((m) => m.isBaptized).length

    const nonBapt = list.filter((m) => !m.isBaptized)
    const minors = nonBapt.filter((m) => { const a = ageFromBirth(m.birthDate); return a != null && a < minBaptAge }).length
    const baptism: Item[] = [
      { label: 'Bautizados', value: baptized, color: BAPTIZED },
      { label: 'Por bautizar', value: nonBapt.length - minors, color: NOT_BAPTIZED },
      { label: `Menores de ${minBaptAge}`, value: minors, color: C.grayL },
    ]
    const sexNorm = (s: string | null) => (s ? (SEX_LABEL[s] ?? SEX_LABEL[s.toLowerCase()] ?? null) : null)
    const men = list.filter((m) => sexNorm(m.sex) === 'Hombres').length
    const women = list.filter((m) => sexNorm(m.sex) === 'Mujeres').length
    const sex: Item[] = [
      { label: 'Hombres', value: men, color: SEX_MALE },
      { label: 'Mujeres', value: women, color: SEX_FEMALE },
      { label: 'Sin dato', value: total - men - women, color: C.grayL },
    ]

    const ageCount = new Map<string, number>()
    for (const m of list) { const r = displayAgeRange(m.birthDate, m.ageGroup, ageRanges) ?? 'Sin dato'; ageCount.set(r, (ageCount.get(r) ?? 0) + 1) }
    const byAge: Item[] = [...ageRanges.map((r) => ({ label: r.name, value: ageCount.get(r.name) ?? 0, color: r.color })), { label: 'Sin dato', value: ageCount.get('Sin dato') ?? 0, color: C.grayL }].filter((x) => x.value > 0)

    const serves = list.filter((m) => m.roleIds.length > 0 || m.teamIds.length > 0).length
    const byVinculo: Item[] = [
      { label: 'Sirve (rol o equipo)', value: serves, color: C.green },
      { label: 'Solo asiste', value: total - serves, color: C.grayL },
    ]

    const nowMs = Date.now()
    // Clasificación por constancia: núcleo/frecuente/regular/esporádico/inactivo/sin registro.
    const tierCount: Record<string, number> = { nucleo: 0, frecuente: 0, regular: 0, esporadico: 0, inactivo: 0, sinreg: 0 }
    let attActive = 0
    for (const m of list) {
      const la = attMap.get(m.id)
      let tier: string
      if (!la) tier = 'sinreg'
      else if ((nowMs - new Date(la).getTime()) / 86400000 > 60) tier = 'inactivo'
      else {
        attActive++
        const w = freqMap.get(m.id) ?? 0
        tier = w >= 6 ? 'nucleo' : w >= 4 ? 'frecuente' : w >= 2 ? 'regular' : 'esporadico'
      }
      tierCount[tier]++
    }
    const byTier: Item[] = TIERS.map((t) => ({ label: t.label, value: tierCount[t.key], color: t.color })).filter((x) => x.value > 0)

    return { total, baptized, baptism, sex, byAge, byTier, byVinculo, serves, attActive }
  }, [members, ageRanges, attMap, freqMap, minBaptAge])

  if (members === null) {
    return <p className="py-8 text-center text-sm text-graysage">Cargando personas…</p>
  }

  const pct = (n: number) => (seg.total ? Math.round((n / seg.total) * 100) : 0)

  return (
    <div className="space-y-4">
      {seg.total > 0 && (
        (seg.total - seg.attActive) / seg.total >= 0.4
          ? <Insight tone="warn" action={{ label: 'Ver miembros', to: '/miembros?asistencia=baja' }}>{seg.total - seg.attActive} de {seg.total} personas no registran asistencia en 60 días ({pct(seg.total - seg.attActive)}%). Conviene hacer seguimiento.</Insight>
          : (seg.total - seg.serves) / seg.total >= 0.5
            ? <Insight tone="info" action={{ label: 'Ver miembros', to: '/miembros' }}>El {pct(seg.total - seg.serves)}% solo asiste: no está en ningún equipo ni rol. Hay margen para integrarlos.</Insight>
            : <Insight tone="good">{pct(seg.attActive)}% activos por asistencia y {pct(seg.serves)}% sirve en un equipo o rol.</Insight>
      )}

      <div className="pt-1">
        <h3 className="font-serif text-lg font-semibold text-charcoal">Miembros</h3>
        <p className="text-sm text-graysage">Composición de la congregación. Toca <b>Bautismo</b>, <b>Género</b> o <b>Edad</b> para verlo en el mapa de la derecha.</p>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-6">
        {([
          { id: 'asistencia', title: 'Constancia de asistencia', tint: 'bg-sage-light/45', span: 'md:col-span-3', hint: 'Por semanas asistidas (8 sem) · inactivo = +60 d sin asistir', body: <Bars items={seg.byTier} accent={C.green} empty="Sin asistencia registrada" /> },
          { id: 'vinculo', title: 'Vínculo', tint: 'bg-sage-light/45', span: 'md:col-span-3', hint: `${seg.serves} sirven · ${seg.total - seg.serves} solo asisten`, body: <Stacked parts={seg.byVinculo} total={seg.total} /> },
          { id: 'bautismo', title: 'Bautismo', tint: 'bg-white', span: 'md:col-span-2', hint: `Edad mínima: ${minBaptAge} años`, body: <Stacked parts={seg.baptism} total={seg.total} /> },
          { id: 'genero', title: 'Género', tint: 'bg-white', span: 'md:col-span-2', body: <Stacked parts={seg.sex} total={seg.total} /> },
          { id: 'edad', title: 'Edad', tint: 'bg-white', span: 'md:col-span-2', body: <Bars items={seg.byAge} accent={C.green} empty="Sin fechas de nacimiento" /> },
        ] as { id: string; title: string; tint: string; span: string; hint?: string; body: ReactNode }[]).map((c) => {
          const mv = CARD_MAP[c.id]
          return (
            <Card key={c.id} title={c.title} tint={c.tint} spanCls={c.span} hint={c.hint} mappable={!!mv} selected={selected === c.id} onSelect={() => { setSelected(c.id); if (mv && onMapView) onMapView(mv) }}>
              {c.body}
            </Card>
          )
        })}
      </div>
    </div>
  )
}
