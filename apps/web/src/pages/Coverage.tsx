import { useEffect, useMemo, useState } from 'react'
import { Navigate, Link } from 'react-router-dom'
import { useAuth } from '../lib/auth-context'
import { supabase } from '../lib/supabase'
import AppHeader from '../components/AppHeader'
import AudiencePicker from '../components/AudiencePicker'
import { readAudience, audienceIsEmpty, audienceFilterLabel } from '../lib/activity'
import { EMPTY_FLOCK, FLOCK_ROLE_KEYS, flockMemberIds, saveFlock, type Flock, type FlockMember } from '../lib/flock'
import { readAgeRanges, type AgeRangeDef } from '../lib/member'
import { entityColor } from '../lib/mapColors'

// COBERTURA / REBAÑOS. Reparto del cuidado de la congregación: cada cabeza
// (líder/pastor) tiene a su cargo un rebaño definido por un segmento combinable
// (edad/sexo/bautismo/equipo/rol o toda la iglesia) + personas manuales. Aquí se
// ve de un vistazo quién cubre a quién, cuántas personas quedan sin una cabeza
// cerca, y se asigna el rebaño sin entrar al perfil de cada quien. Alimenta el
// modo "Cobertura" del mapa.

const PASTOR_P = 'pastor_principal', PASTOR_A = 'pastor_afiliado'

interface Data {
  universe: FlockMember[]
  memberName: Map<string, string>
  roleName: Map<string, string>
  roleKeyById: Map<string, string>
  teamName: Map<string, string>
  teamMembers: Map<string, Set<string>>
  memberLedTeams: Map<string, string[]>
  memberRoleKeys: Map<string, Set<string>>
  ranges: AgeRangeDef[]
  roleOpts: { id: string; name: string }[]
  teamOpts: { id: string; name: string }[]
}

export default function Coverage() {
  const { membership, membershipLoading } = useAuth()
  const [raw, setRaw] = useState<Data | null>(null)
  const [flocks, setFlocks] = useState<Map<string, Flock>>(new Map())
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Flock>(EMPTY_FLOCK)
  const [manualAdd, setManualAdd] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showUncovered, setShowUncovered] = useState(false)

  useEffect(() => {
    if (!membership) return
    let alive = true
    ;(async () => {
      const churchId = membership.churchId
      const [memRes, mrRes, roleRes, teamRes, mtRes, flockRes, churchRes] = await Promise.all([
        supabase.from('members').select('id, full_name, status, sex, is_baptized, birth_date, age_group'),
        supabase.from('member_roles').select('member_id, role_id'),
        supabase.from('roles').select('id, key, name').order('name'),
        supabase.from('teams').select('id, name').order('name'),
        supabase.from('member_teams').select('member_id, team_id, is_leader'),
        supabase.from('leader_flock').select('member_id, audience, manual_member_ids'),
        supabase.from('churches').select('settings').eq('id', churchId).maybeSingle(),
      ])
      if (!alive) return

      const roleKeyById = new Map(((roleRes.data ?? []) as { id: string; key: string }[]).map((r) => [r.id, r.key]))
      const roleName = new Map(((roleRes.data ?? []) as { id: string; name: string }[]).map((r) => [r.id, r.name]))
      const teamName = new Map(((teamRes.data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]))
      const memberName = new Map<string, string>()
      const universe: FlockMember[] = []
      const memberRoleIds = new Map<string, Set<string>>()
      const memberTeamIds = new Map<string, Set<string>>()
      const memberRoleKeys = new Map<string, Set<string>>()
      const teamMembers = new Map<string, Set<string>>()
      const memberLedTeams = new Map<string, string[]>()

      for (const m of (memRes.data ?? []) as { id: string; full_name: string; status: string; sex: string | null; is_baptized: boolean | null; birth_date: string | null; age_group: string | null }[]) {
        memberName.set(m.id, m.full_name)
        if (m.status === 'archived' || m.status === 'cambio_membresia') continue
        universe.push({ id: m.id, sex: m.sex, is_baptized: m.is_baptized, birth_date: m.birth_date, age_group: m.age_group, roleIds: new Set(), teamIds: new Set() })
      }
      for (const r of (mrRes.data ?? []) as { member_id: string; role_id: string }[]) {
        const s = memberRoleIds.get(r.member_id) ?? new Set<string>(); s.add(r.role_id); memberRoleIds.set(r.member_id, s)
        const k = roleKeyById.get(r.role_id); if (k) { const ks = memberRoleKeys.get(r.member_id) ?? new Set<string>(); ks.add(k); memberRoleKeys.set(r.member_id, ks) }
      }
      for (const r of (mtRes.data ?? []) as { member_id: string; team_id: string; is_leader: boolean }[]) {
        const tm = teamMembers.get(r.team_id) ?? new Set<string>(); tm.add(r.member_id); teamMembers.set(r.team_id, tm)
        const ti = memberTeamIds.get(r.member_id) ?? new Set<string>(); ti.add(r.team_id); memberTeamIds.set(r.member_id, ti)
        if (r.is_leader) { const a = memberLedTeams.get(r.member_id) ?? []; a.push(r.team_id); memberLedTeams.set(r.member_id, a) }
      }
      for (const u of universe) { u.roleIds = memberRoleIds.get(u.id) ?? new Set(); u.teamIds = memberTeamIds.get(u.id) ?? new Set() }

      const fl = new Map<string, Flock>()
      for (const r of (flockRes.data ?? []) as { member_id: string; audience: unknown; manual_member_ids: string[] | null }[]) {
        fl.set(r.member_id, { audience: readAudience(r.audience), manual: r.manual_member_ids ?? [] })
      }

      setFlocks(fl)
      setRaw({
        universe, memberName, roleName, roleKeyById, teamName, teamMembers, memberLedTeams, memberRoleKeys,
        ranges: readAgeRanges(churchRes.data?.settings),
        roleOpts: (roleRes.data ?? []) as { id: string; name: string }[],
        teamOpts: (teamRes.data ?? []) as { id: string; name: string }[],
      })
    })()
    return () => { alive = false }
  }, [membership])

  // Cabezas = miembros activos con rol de líder/pastor (los que pueden tener ovejas).
  const cabezas = useMemo(() => {
    if (!raw) return []
    const out: { id: string; name: string; label: string; tier: number }[] = []
    for (const m of raw.universe) {
      const keys = raw.memberRoleKeys.get(m.id) ?? new Set<string>()
      const isHead = FLOCK_ROLE_KEYS.some((k) => keys.has(k))
      if (!isHead) continue
      const led = raw.memberLedTeams.get(m.id) ?? []
      let tier = 2, label = 'Líder'
      if (keys.has(PASTOR_P)) { tier = 0; label = 'Pastor principal' }
      else if (keys.has(PASTOR_A)) { tier = 1; label = 'Pastor afiliado' }
      else if (led.length) { const names = led.map((t) => raw.teamName.get(t) ?? 'equipo'); label = 'Líder de ' + (names.length <= 2 ? names.join(' y ') : `${names[0]} +${names.length - 1}`) }
      out.push({ id: m.id, name: raw.memberName.get(m.id) ?? 'Cabeza', label, tier })
    }
    return out.sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name))
  }, [raw])

  // Cobertura: una persona está cubierta si está en el rebaño de alguna cabeza O en
  // un equipo con líder. Igual criterio que el modo "Cobertura" del mapa.
  const coverage = useMemo(() => {
    if (!raw) return { covered: new Set<string>(), count: new Map<string, number>() }
    const covered = new Set<string>()
    const count = new Map<string, number>() // cuántas cabezas cubren a cada persona
    const add = (id: string) => { covered.add(id); count.set(id, (count.get(id) ?? 0) + 1) }
    for (const c of cabezas) {
      const ids = flockMemberIds(c.id, flocks.get(c.id) ?? EMPTY_FLOCK, raw.universe, raw.ranges)
      for (const id of ids) add(id)
    }
    for (const [, teams] of raw.memberLedTeams) for (const t of teams) for (const m of raw.teamMembers.get(t) ?? []) add(m)
    return { covered, count }
  }, [raw, cabezas, flocks])

  const activeIds = useMemo(() => new Set((raw?.universe ?? []).map((m) => m.id)), [raw])
  const uncovered = useMemo(() => {
    if (!raw) return []
    return [...activeIds].filter((id) => !coverage.covered.has(id)).map((id) => ({ id, name: raw.memberName.get(id) ?? '—' })).sort((a, b) => a.name.localeCompare(b.name))
  }, [raw, activeIds, coverage])

  const draftCount = useMemo(() => (raw && editing ? flockMemberIds(editing, draft, raw.universe, raw.ranges).size : 0), [raw, editing, draft])

  const startEdit = (id: string) => { setEditing(id); setDraft(flocks.get(id) ?? { ...EMPTY_FLOCK }); setManualAdd(''); setError(null) }
  const cancel = () => { setEditing(null); setError(null) }
  const save = async () => {
    if (!editing || !membership) return
    setSaving(true); setError(null)
    const { error: err } = await saveFlock(editing, membership.churchId, draft)
    setSaving(false)
    if (err) { setError(err.message); return }
    setFlocks((prev) => new Map(prev).set(editing, draft))
    setEditing(null)
  }

  if (membershipLoading) return <div className="flex min-h-screen items-center justify-center bg-cream"><p className="text-sm text-graysage">Cargando…</p></div>
  if (!membership) return <Navigate to="/onboarding" replace />

  const total = activeIds.size
  const coveredN = coverage.covered.size
  const pct = total ? Math.round((coveredN / total) * 100) : 0
  const ranges = raw?.ranges ?? []

  const flockChips = (f: Flock) => {
    if (f.audience.all) return [<span key="all" className="rounded-full bg-sage-light px-2 py-0.5 text-xs text-sage-dark">Toda la iglesia</span>]
    const chips: React.ReactNode[] = []
    for (const k of f.audience.ageKeys) chips.push(<span key={'a' + k} className="rounded-full bg-sand/60 px-2 py-0.5 text-xs text-charcoal">{ranges.find((r) => r.key === k)?.name ?? k}</span>)
    for (const t of f.audience.teamIds) chips.push(<span key={'t' + t} className="rounded-full bg-clay/10 px-2 py-0.5 text-xs text-clay">{raw?.teamName.get(t) ?? 'equipo'}</span>)
    for (const r of f.audience.roleIds) chips.push(<span key={'r' + r} className="rounded-full bg-gold/15 px-2 py-0.5 text-xs text-charcoal">{raw?.roleName.get(r) ?? 'rol'}</span>)
    for (const fl of f.audience.filters) chips.push(<span key={'f' + fl} className="rounded-full bg-graysage/10 px-2 py-0.5 text-xs text-graysage">{audienceFilterLabel(fl)}</span>)
    if (f.manual.length) chips.push(<span key="m" className="rounded-full bg-sage-water/15 px-2 py-0.5 text-xs text-sage-dark">{f.manual.length} manual{f.manual.length > 1 ? 'es' : ''}</span>)
    return chips
  }

  return (
    <div className="min-h-screen bg-cream">
      <div className="sticky top-0 z-40"><AppHeader /></div>
      <div className="mx-auto max-w-4xl px-6 py-8">
        <div className="pb-5">
          <h1 className="font-serif text-2xl font-semibold text-charcoal">Cobertura</h1>
          <p className="mt-1 text-sm text-graysage">Reparto del cuidado de la congregación. Cada cabeza (líder o pastor) tiene a su cargo un rebaño; aquí ves quién cubre a quién y asignas sin entrar a cada perfil.</p>
        </div>

        {!raw ? (
          <p className="py-10 text-center text-sm text-graysage">Cargando cobertura…</p>
        ) : (
          <>
            {/* Resumen de cobertura */}
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-2xl bg-white p-4 ring-1 ring-black/5">
                <p className="font-serif text-3xl font-semibold text-charcoal tabular-nums">{pct}%</p>
                <p className="text-xs text-graysage">de la congregación con una cabeza cerca</p>
              </div>
              <div className="rounded-2xl bg-white p-4 ring-1 ring-black/5">
                <p className="font-serif text-3xl font-semibold text-charcoal tabular-nums">{coveredN}</p>
                <p className="text-xs text-graysage">cubiertos de {total} activos</p>
              </div>
              <button onClick={() => setShowUncovered((v) => !v)} className={`rounded-2xl p-4 text-left ring-1 transition ${uncovered.length ? 'bg-clay/5 ring-clay/20 hover:bg-clay/10' : 'bg-white ring-black/5'}`}>
                <p className="font-serif text-3xl font-semibold tabular-nums" style={{ color: uncovered.length ? '#b5651d' : '#5CA27B' }}>{uncovered.length}</p>
                <p className="text-xs text-graysage">sin cubrir {uncovered.length > 0 && <span className="underline">· ver</span>}</p>
              </button>
            </div>

            {showUncovered && uncovered.length > 0 && (
              <div className="mt-3 rounded-2xl bg-white p-4 ring-1 ring-black/5">
                <p className="mb-2 text-sm font-medium text-charcoal">Sin una cabeza cerca ({uncovered.length})</p>
                <div className="flex flex-wrap gap-1.5">
                  {uncovered.map((m) => (
                    <Link key={m.id} to={`/miembros/${m.id}`} className="rounded-full bg-cream px-2.5 py-1 text-xs text-charcoal hover:bg-sage-light/60">{m.name}</Link>
                  ))}
                </div>
                <p className="mt-2 text-xs text-graysage/70">Asigna cada persona al rebaño de una cabeza más abajo, o por segmento (p. ej. una edad o un equipo).</p>
              </div>
            )}

            {/* Lista de cabezas */}
            <div className="mt-6 space-y-3">
              {cabezas.length === 0 ? (
                <p className="rounded-2xl bg-white py-10 text-center text-sm text-graysage ring-1 ring-black/5">Aún no hay líderes ni pastores con rol asignado.</p>
              ) : cabezas.map((c) => {
                const f = flocks.get(c.id) ?? EMPTY_FLOCK
                const n = flockMemberIds(c.id, f, raw.universe, raw.ranges).size
                const hasFlock = f.audience.all || !audienceIsEmpty(f.audience) || f.manual.length > 0
                const isEditing = editing === c.id
                return (
                  <div key={c.id} className={`rounded-2xl bg-white p-4 ring-1 transition ${isEditing ? 'ring-sage/40' : 'ring-black/5'}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: entityColor(c.id) }} />
                        <div>
                          <Link to={`/miembros/${c.id}`} className="font-medium text-charcoal hover:text-sage-dark">{c.name}</Link>
                          <p className="text-xs text-graysage">{c.label}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-right">
                          <span className="font-serif text-lg font-semibold text-charcoal tabular-nums">{n}</span>
                          <span className="ml-1 text-xs text-graysage">a cargo</span>
                        </span>
                        {!isEditing && <button onClick={() => startEdit(c.id)} className="rounded-lg bg-sage-light px-3 py-1.5 text-xs font-medium text-sage-dark transition hover:bg-sage/20">{hasFlock ? 'Editar' : 'Asignar'}</button>}
                      </div>
                    </div>

                    {!isEditing && hasFlock && <div className="mt-2 flex flex-wrap gap-1">{flockChips(f)}</div>}
                    {!isEditing && !hasFlock && <p className="mt-2 text-xs text-graysage/60">Sin rebaño asignado todavía.</p>}

                    {isEditing && (
                      <div className="mt-3 border-t border-black/5 pt-3">
                        <p className="mb-2 text-xs font-medium text-graysage">Define el rebaño por segmento (se combinan) o toda la iglesia:</p>
                        <AudiencePicker
                          value={draft.audience}
                          onChange={(a) => setDraft((d) => ({ ...d, audience: a }))}
                          roles={raw.roleOpts}
                          teams={raw.teamOpts}
                          ages={ranges.filter((r) => r.enabled).map((r) => ({ key: r.key, name: r.name }))}
                        />
                        <div className="mt-3">
                          <p className="mb-1 text-xs font-medium text-graysage">Personas concretas (además del segmento):</p>
                          <select value={manualAdd} onChange={(e) => { const v = e.target.value; if (v) { setDraft((d) => ({ ...d, manual: [...d.manual, v] })); setManualAdd('') } }} className="w-full rounded-lg border border-black/10 bg-cream px-3 py-2 text-sm text-charcoal">
                            <option value="">Añadir persona…</option>
                            {raw.universe.filter((m) => m.id !== c.id && !draft.manual.includes(m.id)).map((m) => (
                              <option key={m.id} value={m.id}>{raw.memberName.get(m.id)}</option>
                            ))}
                          </select>
                          {draft.manual.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {draft.manual.map((mid) => (
                                <span key={mid} className="flex items-center gap-1 rounded-full bg-sage-water/15 px-2.5 py-1 text-xs text-sage-dark">
                                  {raw.memberName.get(mid) ?? '—'}
                                  <button type="button" onClick={() => setDraft((d) => ({ ...d, manual: d.manual.filter((x) => x !== mid) }))} className="text-sage-dark/70 hover:text-sage-dark">×</button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-2">
                          <p className="text-sm text-charcoal">Alcance: <b>{draftCount} personas</b></p>
                          <div className="flex items-center gap-2">
                            <button onClick={cancel} className="rounded-lg px-3 py-1.5 text-xs font-medium text-graysage hover:bg-cream">Cancelar</button>
                            <button onClick={save} disabled={saving} className="rounded-lg bg-sage-dark px-4 py-1.5 text-xs font-medium text-white transition hover:bg-sage disabled:opacity-60">{saving ? 'Guardando…' : 'Guardar'}</button>
                          </div>
                        </div>
                        {error && <p className="mt-2 text-xs text-clay">{error}</p>}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
