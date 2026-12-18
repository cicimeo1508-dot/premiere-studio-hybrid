-- =============================================================================
-- Premiere Studio Hybrid — Production PostgreSQL / Supabase Schema (Phase 2)
-- Run via `supabase db push` or Supabase SQL Editor.
-- Includes: Auth profiles, AI configs (encrypted BYOK), Multi-Device Registry,
-- Client Styles, Projects, 2-Phase Scene Design (Preview -> Strict Manifest),
-- Realtime Task Queue with Idempotency, Task Logs, RLS Policies & Storage Buckets.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ---------- 1. PROFILES ----------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  display_name text NOT NULL DEFAULT '',
  avatar_url text,
  plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  preferences jsonb NOT NULL DEFAULT '{"language":"vi","defaultAspect":"9:16","defaultFps":30}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Auto-create profile when a new Supabase user signs up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.profiles (id, email, display_name)
  VALUES (
    new.id,
    new.email,
    COALESCE(new.raw_user_meta_data->>'display_name', split_part(COALESCE(new.email, 'user'), '@', 1))
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();

-- ---------- 2. AI CONFIGS (Encrypted BYOK / Cloud Provider Settings) ----------
CREATE TABLE IF NOT EXISTS public.ai_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'gemini' CHECK (provider IN ('gemini', 'openai', 'anthropic')),
  model_name text NOT NULL DEFAULT 'gemini-2.5-pro',
  encrypted_api_key text, -- AES-256-GCM ciphertext; never stored plain-text
  whisper_mode text NOT NULL DEFAULT 'auto' CHECK (whisper_mode IN ('local', 'cloud', 'auto')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, provider)
);

-- ---------- 3. MULTI-DEVICE DESKTOP AGENTS ----------
CREATE TABLE IF NOT EXISTS public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  hostname text DEFAULT '',
  os_version text DEFAULT '',
  agent_version text NOT NULL DEFAULT '1.0.0',
  status text NOT NULL DEFAULT 'offline'
    CHECK (status IN ('online', 'offline', 'connecting', 'busy', 'error', 'premiere_not_found')),
  premiere_status jsonb NOT NULL DEFAULT '{}'::jsonb,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  allowed_directories jsonb NOT NULL DEFAULT '[]'::jsonb,
  local_workspace_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  token_hash text NOT NULL,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_devices_user_active ON public.devices(user_id, status) WHERE revoked_at IS NULL;

-- ---------- 4. CLIENT STYLE PROFILES (Cloud Synced) ----------
CREATE TABLE IF NOT EXISTS public.client_styles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  client_name text NOT NULL DEFAULT '',
  is_preset boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT false,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  analysis jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_client_styles_user ON public.client_styles(user_id, updated_at DESC);

-- ---------- 5. PROJECTS (Metadata Only — Footage Stays Local) ----------
CREATE TABLE IF NOT EXISTS public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  active_style_id uuid REFERENCES public.client_styles(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  target_aspect text NOT NULL DEFAULT '9:16',
  target_fps numeric NOT NULL DEFAULT 30,
  sequence_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  required_assets jsonb NOT NULL DEFAULT '[]'::jsonb,
  device_paths jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON public.projects(user_id, updated_at DESC);

-- ---------- 6. 2-PHASE SCENE DESIGN SESSIONS & BEATS ----------
CREATE TABLE IF NOT EXISTS public.scene_design_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.devices(id) ON DELETE SET NULL,
  sequence_name text NOT NULL DEFAULT '',
  phase text NOT NULL DEFAULT 'preview' CHECK (phase IN ('preview', 'building', 'completed', 'error')),
  sequence_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sd_sessions_project ON public.scene_design_sessions(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.scene_beats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.scene_design_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  beat_order int NOT NULL,
  beat_key text NOT NULL,
  title text NOT NULL,
  time_range text NOT NULL,
  start_sec numeric NOT NULL DEFAULT 0,
  end_sec numeric NOT NULL DEFAULT 0,
  transcript text NOT NULL DEFAULT '',
  user_plan text NOT NULL DEFAULT '',
  preview_frame_storage_path text,
  preview_frame_at numeric,
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  selected_option_id text, -- NULL = chưa chọn (hiển thị cảnh báo rõ ở Phase 1)
  active_design jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scene_beats_session ON public.scene_beats(session_id, beat_order);

-- ---------- 7. STRICT LOCKED BUILD MANIFESTS (PHASE 2 APPROVAL GATE) ----------
CREATE TABLE IF NOT EXISTS public.scene_build_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.scene_design_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.devices(id),
  strict_lock boolean NOT NULL DEFAULT true,
  locked_beats jsonb NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- 8. TASK EXECUTION QUEUE ----------
CREATE TABLE IF NOT EXISTS public.tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.devices(id),
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  manifest_id uuid REFERENCES public.scene_build_manifests(id) ON DELETE SET NULL,
  idempotency_key text UNIQUE,
  task_type text NOT NULL CHECK (task_type IN (
    'ANALYZE_SEQUENCE',
    'CAPTURE_FRAMES',
    'BUILD_TIMELINE',
    'ANALYZE_REF',
    'SCOUT_MEDIA',
    'TRANSCRIBE',
    'RENDER_MOTION',
    'PREMIERE_COMMAND',
    'CHECK_ASSETS',
    'EXPORT_SEQUENCE'
  )),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'queued', 'running', 'completed', 'failed', 'cancelled')),
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  current_step int NOT NULL DEFAULT 0,
  step_message text NOT NULL DEFAULT '',
  retry_count int NOT NULL DEFAULT 0,
  max_retries int NOT NULL DEFAULT 2,
  timeout_sec int NOT NULL DEFAULT 600,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_tasks_device_queue ON public.tasks(device_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_user_history ON public.tasks(user_id, created_at DESC);

-- ---------- 9. TASK EXECUTION LOGS ----------
CREATE TABLE IF NOT EXISTS public.task_logs (
  id bigserial PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  step_label text DEFAULT '',
  message text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_task_logs_task ON public.task_logs(task_id, id DESC);

-- ---------- 10. DEVICE PAIRING CODES (Short-lived 10 min TTL) ----------
CREATE TABLE IF NOT EXISTS public.pairing_codes (
  code text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pairing_codes_user ON public.pairing_codes(user_id, expires_at DESC);

-- ---------- ROW LEVEL SECURITY (STRICT TENANT ISOLATION) ----------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_styles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scene_design_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scene_beats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scene_build_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pairing_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_own" ON public.profiles;
CREATE POLICY "profiles_own" ON public.profiles FOR ALL USING (id = auth.uid()) WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS "ai_configs_own" ON public.ai_configs;
CREATE POLICY "ai_configs_own" ON public.ai_configs FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "devices_own" ON public.devices;
CREATE POLICY "devices_own" ON public.devices FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "client_styles_own" ON public.client_styles;
CREATE POLICY "client_styles_own" ON public.client_styles FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "projects_own" ON public.projects;
CREATE POLICY "projects_own" ON public.projects FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "sd_sessions_own" ON public.scene_design_sessions;
CREATE POLICY "sd_sessions_own" ON public.scene_design_sessions FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "scene_beats_own" ON public.scene_beats;
CREATE POLICY "scene_beats_own" ON public.scene_beats FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "manifests_own" ON public.scene_build_manifests;
CREATE POLICY "manifests_own" ON public.scene_build_manifests FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "tasks_own" ON public.tasks;
CREATE POLICY "tasks_own" ON public.tasks FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "task_logs_own" ON public.task_logs;
CREATE POLICY "task_logs_own" ON public.task_logs FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "pairing_codes_own" ON public.pairing_codes;
CREATE POLICY "pairing_codes_own" ON public.pairing_codes FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- ---------- REALTIME SUBSCRIPTIONS (Idempotent) ----------
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'devices',
    'tasks',
    'task_logs',
    'scene_design_sessions',
    'scene_beats',
    'client_styles'
  ] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;

-- ---------- STORAGE BUCKETS (Preview JPGs, Contact Sheets, Scripts — NO raw footage) ----------
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('scene-previews', 'scene-previews', false),
  ('scripts', 'scripts', false),
  ('contact-sheets', 'contact-sheets', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "storage_user_folder_own" ON storage.objects;
CREATE POLICY "storage_user_folder_own" ON storage.objects
  FOR ALL
  USING (bucket_id IN ('scene-previews', 'scripts', 'contact-sheets') AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (bucket_id IN ('scene-previews', 'scripts', 'contact-sheets') AND (storage.foldername(name))[1] = auth.uid()::text);
