-- ============================================================================
-- VALORACIÓN semanal de las cabezas: cada persona a cargo (sus ovejas / su equipo)
-- valora a su líder o pastor una vez por semana, en dos dimensiones de 1 a 5:
--   · cuidado     → ¿me sintió cuidado / buscado?
--   · crecimiento → ¿me ayudó a crecer?
-- más un comentario opcional. El promedio de lo que da su gente se refleja en la
-- tabla de Líderes (agregando por líder y por equipo) y el histórico en el detalle.
-- La captura vive hoy en el perfil del miembro (placeholder de la futura app de
-- miembros, que escribirá en esta misma tabla).
-- `week` = lunes de la semana ISO.
-- ============================================================================

create table leader_rating (
  leader_id   uuid not null references members(id) on delete cascade, -- el líder/pastor valorado
  member_id   uuid not null references members(id) on delete cascade, -- quien valora (su gente)
  week        date not null,                                          -- lunes de la semana
  church_id   uuid not null references churches(id) on delete cascade,
  cuidado     smallint check (cuidado between 1 and 5),
  crecimiento smallint check (crecimiento between 1 and 5),
  comment     text,
  updated_at  timestamptz not null default now(),
  primary key (leader_id, member_id, week)
);

create index leader_rating_church_idx on leader_rating (church_id);
create index leader_rating_leader_idx on leader_rating (leader_id);

alter table leader_rating enable row level security;

create policy "leader_rating_same_church" on leader_rating for all
  using (church_id = current_church_id())
  with check (church_id = current_church_id());
