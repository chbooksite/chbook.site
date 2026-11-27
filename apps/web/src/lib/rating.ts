import { supabase } from './supabase'

// VALORACIÓN semanal de las cabezas por su gente, en dos dimensiones (1–5):
// cuidado (¿me sintió cuidado/buscado?) y crecimiento (¿me ayudó a crecer?).
// El promedio de lo que da su gente alimenta la tabla de Líderes; el histórico y
// los comentarios, el detalle. Hoy se captura en el perfil del miembro.

export const RATING_DIMS = [
  { key: 'cuidado', label: 'Cuidado', q: '¿Te sintió cuidado y buscado?' },
  { key: 'crecimiento', label: 'Crecimiento', q: '¿Te ayudó a crecer?' },
] as const

export interface Rating {
  leader_id: string
  member_id: string
  week: string
  cuidado: number | null
  crecimiento: number | null
  comment: string | null
}

// Lunes de la semana (local) de una fecha, como 'YYYY-MM-DD'.
export function weekMonday(d = new Date()): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const day = (x.getDay() + 6) % 7 // 0 = lunes
  x.setDate(x.getDate() - day)
  const m = String(x.getMonth() + 1).padStart(2, '0')
  const dd = String(x.getDate()).padStart(2, '0')
  return `${x.getFullYear()}-${m}-${dd}`
}

export interface RatingAgg { cuidado: number | null; crecimiento: number | null; overall: number | null; raters: number; comments: number }

// Promedio de un conjunto de valoraciones (cada fila = un miembro-semana).
export function aggregate(rs: { cuidado: number | null; crecimiento: number | null; member_id: string; comment?: string | null }[]): RatingAgg {
  const avg = (a: number[]) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null)
  const cuidado = avg(rs.map((r) => r.cuidado).filter((v): v is number => v != null))
  const crecimiento = avg(rs.map((r) => r.crecimiento).filter((v): v is number => v != null))
  const dims = [cuidado, crecimiento].filter((v): v is number => v != null)
  const overall = dims.length ? Math.round((dims.reduce((x, y) => x + y, 0) / dims.length) * 10) / 10 : null
  return { cuidado, crecimiento, overall, raters: new Set(rs.map((r) => r.member_id)).size, comments: rs.filter((r) => r.comment && r.comment.trim()).length }
}

// Color por nivel de valoración (1–5): mismo semáforo que el resto del panel.
export function ratingColor(v: number | null): string {
  if (v == null) return '#B9BBB6'
  return v >= 4 ? '#5CA27B' : v >= 3 ? '#B9A36B' : '#C2919E'
}

export async function saveRating(churchId: string, r: Rating) {
  return supabase.from('leader_rating').upsert(
    { leader_id: r.leader_id, member_id: r.member_id, week: r.week, church_id: churchId, cuidado: r.cuidado, crecimiento: r.crecimiento, comment: r.comment, updated_at: new Date().toISOString() },
    { onConflict: 'leader_id,member_id,week' },
  )
}
