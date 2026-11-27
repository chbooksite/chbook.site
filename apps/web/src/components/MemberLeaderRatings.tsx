import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { readAudience } from '../lib/activity'
import { matchesAudience, type FlockMember } from '../lib/flock'
import { readAgeRanges, type AgeRangeDef } from '../lib/member'
import { RATING_DIMS, weekMonday, saveRating, type Rating } from '../lib/rating'

// "SUS LÍDERES" — las cabezas a cargo de este miembro (su(s) líder(es) de equipo,
// su líder de ovejas y el pastorado), con la valoración semanal en dos dimensiones.
// Es el placeholder de la futura app de miembros: lo que un miembro vería para
// valorar a quienes lo cuidan. Escribe en leader_rating (misma tabla que usará la
// app móvil). El promedio se refleja en la tabla de Líderes.

const PASTOR_P = 'pastor_principal', PASTOR_A = 'pastor_afiliado'

interface Cabeza { id: string; name: string; label: string }

function Stars({ value, onPick }: { value: number | null; onPick: (v: number) => void }) {
  return (
    <div className="flex gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" onClick={() => onPick(n)} aria-label={`${n} de 5`} className="text-lg leading-none transition" style={{ color: value && n <= value ? '#E0A83D' : '#D8D8D5' }}>★</button>
      ))}
    </div>
  )
}

export default function MemberLeaderRatings({ memberId, churchId }: { memberId: string; churchId: string }) {
  const [cabezas, setCabezas] = useState<Cabeza[] | null>(null)
  const [ratings, setRatings] = useState<Map<string, { cuidado: number | null; crecimiento: number | null; comment: string | null }>>(new Map())
  const [saving, setSaving] = useState<string | null>(null)
  const week = useMemo(() => weekMonday(), [])

  useEffect(() => {
    let alive = true
    ;(async () => {
      const [memRes, mrRes, roleRes, mtRes, flockRes, churchRes, ratRes] = await Promise.all([
        supabase.from('members').select('id, full_name, status, sex, is_baptized, birth_date, age_group'),
        supabase.from('member_roles').select('member_id, role_id'),
        supabase.from('roles').select('id, key'),
        supabase.from('member_teams').select('member_id, team_id, is_leader'),
        supabase.from('leader_flock').select('member_id, audience, manual_member_ids'),
        supabase.from('churches').select('settings').eq('id', churchId).maybeSingle(),
        supabase.from('leader_rating').select('leader_id, cuidado, crecimiento, comment').eq('member_id', memberId).eq('week', week),
      ])
      if (!alive) return

      const roleKeyById = new Map(((roleRes.data ?? []) as { id: string; key: string }[]).map((r) => [r.id, r.key]))
      const name = new Map<string, string>()
      const active = new Set<string>()
      const attrs = new Map<string, { sex: string | null; is_baptized: boolean | null; birth_date: string | null; age_group: string | null }>()
      for (const m of (memRes.data ?? []) as { id: string; full_name: string; status: string; sex: string | null; is_baptized: boolean | null; birth_date: string | null; age_group: string | null }[]) {
        name.set(m.id, m.full_name)
        if (m.status !== 'archived' && m.status !== 'cambio_membresia') active.add(m.id)
        attrs.set(m.id, { sex: m.sex, is_baptized: m.is_baptized, birth_date: m.birth_date, age_group: m.age_group })
      }
      const memberRoleIds = new Map<string, Set<string>>()
      const memberTeamIds = new Map<string, Set<string>>()
      const pastors = new Set<string>()
      for (const r of (mrRes.data ?? []) as { member_id: string; role_id: string }[]) {
        const s = memberRoleIds.get(r.member_id) ?? new Set<string>(); s.add(r.role_id); memberRoleIds.set(r.member_id, s)
        const k = roleKeyById.get(r.role_id); if (k === PASTOR_P || k === PASTOR_A) pastors.add(r.member_id)
      }
      const teamName = new Map<string, string>()
      const teamLeaders = new Map<string, Set<string>>() // team → líderes
      for (const r of (mtRes.data ?? []) as { member_id: string; team_id: string; is_leader: boolean }[]) {
        const ti = memberTeamIds.get(r.member_id) ?? new Set<string>(); ti.add(r.team_id); memberTeamIds.set(r.member_id, ti)
        if (r.is_leader) { const s = teamLeaders.get(r.team_id) ?? new Set<string>(); s.add(r.member_id); teamLeaders.set(r.team_id, s) }
      }
      const teamRes = await supabase.from('teams').select('id, name')
      for (const t of ((teamRes.data ?? []) as { id: string; name: string }[])) teamName.set(t.id, t.name)
      const ranges: AgeRangeDef[] = readAgeRanges(churchRes.data?.settings)

      // Este miembro como FlockMember para evaluar audiencias.
      const me: FlockMember = { id: memberId, ...(attrs.get(memberId) ?? { sex: null, is_baptized: null, birth_date: null, age_group: null }), roleIds: memberRoleIds.get(memberId) ?? new Set(), teamIds: memberTeamIds.get(memberId) ?? new Set() }

      const label = new Map<string, string>()
      const add = (lid: string, lab: string) => { if (lid === memberId || !active.has(lid)) return; if (!label.has(lid)) label.set(lid, lab) }

      // Pastorado: cubre a todos.
      for (const p of pastors) add(p, 'Pastor')
      // Líderes de los equipos de este miembro.
      for (const tid of me.teamIds) for (const lid of teamLeaders.get(tid) ?? []) add(lid, `Líder de ${teamName.get(tid) ?? 'equipo'}`)
      // Líderes de ovejas cuyo rebaño incluye a este miembro.
      for (const r of (flockRes.data ?? []) as { member_id: string; audience: unknown; manual_member_ids: string[] | null }[]) {
        const inManual = (r.manual_member_ids ?? []).includes(memberId)
        const inAud = matchesAudience(me, readAudience(r.audience), ranges)
        if (inManual || inAud) add(r.member_id, 'Líder')
      }

      const list: Cabeza[] = [...label.entries()].map(([id, lab]) => ({ id, name: name.get(id) ?? 'Líder', label: lab })).sort((a, b) => a.name.localeCompare(b.name))
      const rmap = new Map<string, { cuidado: number | null; crecimiento: number | null; comment: string | null }>()
      for (const r of (ratRes.data ?? []) as { leader_id: string; cuidado: number | null; crecimiento: number | null; comment: string | null }[]) rmap.set(r.leader_id, { cuidado: r.cuidado, crecimiento: r.crecimiento, comment: r.comment })
      setCabezas(list)
      setRatings(rmap)
    })()
    return () => { alive = false }
  }, [memberId, churchId, week])

  const update = async (leaderId: string, patch: Partial<{ cuidado: number | null; crecimiento: number | null; comment: string | null }>) => {
    const cur = ratings.get(leaderId) ?? { cuidado: null, crecimiento: null, comment: null }
    const next = { ...cur, ...patch }
    setRatings((m) => new Map(m).set(leaderId, next))
    setSaving(leaderId)
    const r: Rating = { leader_id: leaderId, member_id: memberId, week, cuidado: next.cuidado, crecimiento: next.crecimiento, comment: next.comment }
    await saveRating(churchId, r)
    setSaving((s) => (s === leaderId ? null : s))
  }

  if (cabezas === null) return <div className="rounded-2xl border border-clay-light/40 bg-white p-6"><p className="text-sm text-graysage">Cargando sus líderes…</p></div>

  return (
    <div className="rounded-2xl border border-clay-light/40 bg-white p-6">
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-graysage">Sus líderes · valoración semanal</p>
        <span className="text-[0.7rem] text-graysage/60">Semana del {new Date(week + 'T00:00').toLocaleDateString('es', { day: 'numeric', month: 'short' })}</span>
      </div>
      <p className="mb-3 text-xs text-graysage/70">Cómo valora esta persona a quienes la cuidan (1–5). Llegará desde la app de miembros; por ahora se registra aquí.</p>
      {cabezas.length === 0 ? (
        <p className="text-sm text-graysage/60">No tiene líderes ni pastores asignados todavía.</p>
      ) : (
        <div className="space-y-3">
          {cabezas.map((c) => {
            const r = ratings.get(c.id) ?? { cuidado: null, crecimiento: null, comment: null }
            return (
              <div key={c.id} className="rounded-xl bg-cream/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-charcoal">{c.name}</p>
                    <p className="text-xs text-graysage">{c.label}</p>
                  </div>
                  {saving === c.id && <span className="text-[0.7rem] text-graysage/60">Guardando…</span>}
                </div>
                <div className="mt-2 space-y-1.5">
                  {RATING_DIMS.map((d) => (
                    <div key={d.key} className="flex items-center justify-between gap-2">
                      <span className="text-xs text-graysage" title={d.q}>{d.label}</span>
                      <Stars value={r[d.key]} onPick={(v) => update(c.id, { [d.key]: v })} />
                    </div>
                  ))}
                </div>
                <input
                  value={r.comment ?? ''}
                  onChange={(e) => setRatings((m) => new Map(m).set(c.id, { ...r, comment: e.target.value }))}
                  onBlur={(e) => update(c.id, { comment: e.target.value || null })}
                  placeholder="Comentario (opcional)"
                  className="mt-2 w-full rounded-lg border border-black/10 bg-white px-3 py-1.5 text-xs text-charcoal placeholder:text-graysage/50"
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
