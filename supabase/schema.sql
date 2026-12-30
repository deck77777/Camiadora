-- ============================================================
-- Esquema SQL para NordicTrack Series 5 Web Controller
-- Pega y ejecuta este script en: Supabase -> SQL Editor
-- ============================================================

-- 1. Tabla de sesiones de entrenamiento
create table if not exists public.workouts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  mode text not null default 'real' check (mode in ('real', 'demo')),
  device_name text default 'I_TL',
  duration_seconds integer not null default 0,
  distance_km numeric(8,3) not null default 0,
  calories numeric(8,1) not null default 0,
  avg_speed_kmh numeric(5,2) not null default 0,
  max_speed_kmh numeric(5,2) not null default 0,
  avg_incline numeric(4,1) not null default 0,
  max_incline numeric(4,1) not null default 0,
  unit text not null default 'kmh' check (unit in ('kmh', 'mph')),
  notes text default '',
  samples jsonb not null default '[]'::jsonb
);

-- 2. Tabla de rutinas / intervalos guardados
create table if not exists public.presets (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  description text default '',
  steps jsonb not null default '[]'::jsonb
);

-- 3. Logs de diagnóstico BLE (útil para ajustar el protocolo I_TL)
create table if not exists public.ble_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  device_name text default 'I_TL',
  services jsonb not null default '[]'::jsonb,
  entries jsonb not null default '[]'::jsonb
);

-- 4. Índices para lecturas rápidas
create index if not exists idx_workouts_created_at on public.workouts (created_at desc);
create index if not exists idx_presets_created_at on public.presets (created_at desc);
create index if not exists idx_ble_logs_created_at on public.ble_logs (created_at desc);

-- 5. Row Level Security (RLS)
-- Nota: Como es una app personal sin login, estas políticas permiten
-- lectura/escritura con la clave publishable. Si luego agregas Auth,
-- reemplaza "true" por auth.uid() = user_id.
alter table public.workouts enable row level security;
alter table public.presets enable row level security;
alter table public.ble_logs enable row level security;

drop policy if exists "Allow public read workouts" on public.workouts;
drop policy if exists "Allow public insert workouts" on public.workouts;
drop policy if exists "Allow public delete workouts" on public.workouts;
create policy "Allow public read workouts" on public.workouts for select using (true);
create policy "Allow public insert workouts" on public.workouts for insert with check (true);
create policy "Allow public delete workouts" on public.workouts for delete using (true);

drop policy if exists "Allow public read presets" on public.presets;
drop policy if exists "Allow public insert presets" on public.presets;
drop policy if exists "Allow public delete presets" on public.presets;
create policy "Allow public read presets" on public.presets for select using (true);
create policy "Allow public insert presets" on public.presets for insert with check (true);
create policy "Allow public delete presets" on public.presets for delete using (true);

drop policy if exists "Allow public read ble_logs" on public.ble_logs;
drop policy if exists "Allow public insert ble_logs" on public.ble_logs;
create policy "Allow public read ble_logs" on public.ble_logs for select using (true);
create policy "Allow public insert ble_logs" on public.ble_logs for insert with check (true);

-- 6. Rutinas iniciales de ejemplo
insert into public.presets (name, description, steps)
select 'Caminata Ligera 15 min', 'Calentamiento suave y caminata a ritmo cómodo', '[
  {"duration": 180, "speed_kmh": 3.2, "incline": 0},
  {"duration": 420, "speed_kmh": 4.8, "incline": 2},
  {"duration": 180, "speed_kmh": 5.5, "incline": 4},
  {"duration": 120, "speed_kmh": 3.0, "incline": 0}
]'::jsonb
where not exists (select 1 from public.presets where name = 'Caminata Ligera 15 min');

insert into public.presets (name, description, steps)
select 'Intervalos Quema Grasa', 'Alterna trote rápido y recuperación en pendiente', '[
  {"duration": 120, "speed_kmh": 4.0, "incline": 1},
  {"duration": 90, "speed_kmh": 7.5, "incline": 1},
  {"duration": 90, "speed_kmh": 4.5, "incline": 3},
  {"duration": 90, "speed_kmh": 8.0, "incline": 2},
  {"duration": 90, "speed_kmh": 4.5, "incline": 3},
  {"duration": 120, "speed_kmh": 3.0, "incline": 0}
]'::jsonb
where not exists (select 1 from public.presets where name = 'Intervalos Quema Grasa');

insert into public.presets (name, description, steps)
select 'Subida Constante 12-3-30 (Corta)', 'Caminata inclinada intensa de 20 minutos', '[
  {"duration": 120, "speed_kmh": 3.5, "incline": 4},
  {"duration": 360, "speed_kmh": 4.8, "incline": 8},
  {"duration": 480, "speed_kmh": 4.8, "incline": 10},
  {"duration": 240, "speed_kmh": 3.5, "incline": 2}
]'::jsonb
where not exists (select 1 from public.presets where name = 'Subida Constante 12-3-30 (Corta)');
