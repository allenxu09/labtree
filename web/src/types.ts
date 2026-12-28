export type NodeStatus = 'bet' | 'kept' | 'dead' | 'parked';
export type SignalKind = 'waiting' | 'good' | 'bad' | 'mixed';

export type ReviewRole = 'lead' | 'code' | 'literature' | 'idea' | 'review';

export interface DebateNote {
  round_id: string;
  role: ReviewRole | null;
  state: 'pending' | 'working' | 'blocked' | 'done';
  evidence: string;
  dissent: string;
  next_step: string;
  id: string;
  by: string;
  topic: string;
  takeaway: string;
  session_id?: string | null;
  created_at: string;
}

export interface SessionRecord {
  id: string;
  source: string;
  role: string;
  title: string;
  created_at: string;
  run_state?: string;
  archived?: boolean;
}

export interface MetricSpec {
  key: string;
  summary_key?: string | null;
  label: string;
  group: string;
  scale: number;
  unit: string;
  higher_is_better: boolean;
  in_table: boolean;
  primary: boolean;
  smooth?: boolean | null;
}

export interface MetricRow {
  arm: string;
  regime: string;
  values: Record<string, number | null>;
  sems?: Record<string, number | null>;
  seeds?: number | null;
  note?: string;
  stage?: string;
  goal?: string;
  extra?: string;
  hparams?: Record<string, string | number | boolean>;
  command?: string;
  is_ours?: boolean;
  delta_primary?: number | null;
}

export interface ResearchNode {
  id: string;
  parent: string | null;
  title: string;
  status: NodeStatus;
  signal: SignalKind;
  eta?: string;
  benchmark?: string;
  model?: string;
  pass_criteria?: string;
  bet: string;
  verdict: string;
  created_at: string;
  updated_at: string;
  code_sha?: string | null;
  paper_sha?: string | null;
  key_files: string[];
  curve_summary?: {
    runs: number;
    completed: number;
    latest_step: number | null;
    updated: string | null;
    completed_ids?: string[];
    reversals?: number;
    missing?: number;
  } | null;
  metrics_source?: string | null;
  metrics_live?: boolean;
  metric_specs?: MetricSpec[];
  effective_metrics?: MetricSpec[];
  metrics: MetricRow[];
  debates: DebateNote[];
  sessions: string[];
  session_records?: SessionRecord[];
  tags: string[];
  diff_stat?: string;
}

export interface HoverReadout {
  step: number;
  metricLabel: string;
  unit: string;
  values: Record<string, number>;
}

export interface RepoMeta {
  exists: boolean;
  path?: string;
  sha?: string | null;
  subject?: string;
  updated_at?: string;
  dirty?: boolean;
  sync?: 'synced' | 'pending' | 'updated' | 'linked' | 'untracked';
  sync_note?: string;
}

export interface AliasGlossary {
  arms: Record<string, string>;
  regimes: Record<string, string>;
  waves: Record<string, string>;
}

export type AutoSyncMode = 'off' | 'event' | 'event_and_periodic';

export interface ProjectConfig {
  name: string;
  subtitle: string;
  paper_repo?: string | null;
  figures_dir?: string | null;
  swanlab_url?: string | null;
  ours_patterns?: string[];
  paper_ignore?: string[];
  metrics?: MetricSpec[];
  aliases?: AliasGlossary;
  paper_claims?: PaperClaim[];
  gpu_probe?: {
    label: string;
    command: string;
    rsync_command: string;
    interval_seconds: number;
    timeout_seconds: number;
    auto_sync?: boolean;
    auto_sync_mode?: AutoSyncMode;
    auto_sync_interval_seconds?: number;
    auto_sync_cooldown_seconds?: number;
  } | null;
}

export interface LegacySnapshot {
  mode: 'readonly' | 'import';
  source: string;
  revision: string;
  created_at: string;
}

export interface ChartSelection {
  visible: string[];
  solo?: string[];
}

export interface ChartView {
  seriesMode?: 'grouped' | 'seeds';
  seriesPanelOpen?: boolean;
  scaleMode?: 'linear' | 'log';
  smoothing?: number;
  collapsedGroups?: string[];
  orders?: Record<string, string[]>;
  customColors?: Record<string, string>;
  selections?: Record<string, Partial<Record<'grouped' | 'seeds', ChartSelection>>>;
}

export interface LabTreeState {
  chart_view?: ChartView;
  source_warning?: string | null;
  benchmark_preview?: boolean;
  local_connect?: boolean;
  project_id?: string;
  legacy?: LegacySnapshot | null;
  config: ProjectConfig;
  repo_root: string;
  code: RepoMeta;
  paper: RepoMeta;
  active_node_id: string | null;
  nodes: ResearchNode[];
}

export interface GpuEvalSnapshot {
  step: number;
  clean?: number | null;
  hack?: number | null;
  auc?: number | null;
}

export interface GpuDevice {
  index: number;
  name?: string;
  util?: number | null;
  mem_used_mib?: number | null;
  mem_total_mib?: number | null;
  temp_c?: number | null;
}

export interface GpuWorker {
  arm?: string;
  regime?: string;
  pid: string;
  etime: string;
  name: string;
  step: number | null;
  total_steps: number;
  elapsed_min: number | null;
  eta_min?: number | null;
  eta?: string | null;
  gpu_ids?: number[];
  eval_step?: number | null;
  eval_clean?: number | null;
  eval_hack?: number | null;
  eval_auc?: number | null;
  eval_history?: GpuEvalSnapshot[];
}

export interface GpuWave {
  wave: string;
  regime: string;
  arm: string;
  done: number;
  total: number;
  eta?: string | null;
  stage?: string | null;
  goal?: string | null;
  extra?: string | null;
  model?: string | null;
  benchmark?: string | null;
  hparams?: Record<string, string | number | boolean> | null;
  command?: string | null;
  eval_history?: GpuEvalSnapshot[];
  clean_mean: number | null;
  clean_sem: number | null;
  hack_mean: number | null;
  hack_sem: number | null;
  indeed_mean: number | null;
}

export interface GpuHistoryPoint {
  ts: string;
  epoch?: number;
  util?: number | null;
  mem_pct?: number | null;
  mem_used_gb?: number | null;
  temp_c?: number | null;
}

export interface GpuAutoSyncInfo {
  ok: boolean;
  at: string;
  reason: string;
  auto: boolean;
}

export interface GpuProbeResponse {
  configured: boolean;
  ok?: boolean;
  label?: string;
  checked_at?: string;
  error?: string;
  has_rsync?: boolean;
  auto_sync?: GpuAutoSyncInfo | null;
  sync_running?: boolean;
  history?: GpuHistoryPoint[];
  data?: {
    node_id?: string;
    gpu_name?: string;
    gpu_util?: number;
    mem_used_mib?: number;
    mem_total_mib?: number;
    temp_c?: number;
    gpus?: GpuDevice[];
    done_total?: number;
    total_runs?: number;
    eta?: string | null;
    eta_min?: number | null;
    workers?: GpuWorker[];
    processes?: { pid: string | number; name: string; mem_used_mib: number | null }[];
    waves?: GpuWave[];
  } | null;
}

export interface CurveMetricSpec {
  key: string;
  label: string;
  scale: number;
  unit: string;
  kind: 'eval' | 'train';
}

export interface CurvePoint {
  step: number;
  value: number;
  n: number;
}

export interface CurveSeries {
  id: string;
  regime: string;
  arm: string;
  seed?: string;
  display_suffix?: string;
  is_ours: boolean;
  completed?: boolean;
  last_step?: number;
  clean?: number | null;
  hack?: number | null;
  metrics: Record<string, CurvePoint[]>;
}

export interface SeedComparison {
  kind: 'paired' | 'reversal' | 'conditions' | 'duplicate' | 'incomplete';
  metric: string;
  runs: string[];
  fields: string[];
  statistics?: { n: number; mean: number; sample_variance: number; sample_stddev: number }[];
}

export interface CurveResponse {
  comparisons?: SeedComparison[];
  source: string | null;
  available_metrics: MetricSpec[];
  series: CurveSeries[];
  run_series?: CurveSeries[];
  runs: {
    id: string;
    regime: string;
    arm: string;
    seed: string;
    last_step: number;
    values: Record<string, number | null>;
    primary_val?: number | null;
    summary?: Record<string, number>;
    summary_source?: string | null;
    eval_every?: number | null;
    final_step?: number | null;
    samples?: number;
    status?: 'completed' | 'failed' | 'partial' | 'pending';
    completed: boolean;
    updated_at: string;
    config?: Record<string, string | number | boolean>;
    command?: string;
  }[];
}

export interface RepoRunRow {
  id: string;
  group: string;
  bucket: string;
  arm: string;
  exp_name: string;
  model: string;
  regime: string;
  method: string;
  seed: number | string | null;
  steps: number | null;
  clean: number | null;
  hack: number | null;
  undet: number | null;
  humaneval: number | null;
  completed: boolean;
  has_curve: boolean;
  updated_at: string;
}

export type BriefAudience = 'work' | 'review' | 'paper';

export interface BriefResponse {
  node_id: string;
  audience: BriefAudience | 'raw';
  markdown: string;
  chars: number;
  est_tokens: number;
}

export interface PaperLink {
  target: string;
  kind?: 'table' | 'figure' | 'section' | 'claim';
  label?: string;
  file: string;
  node_id: string;
  node_ids?: string[];
  claim_ids?: string[];
  synced_at?: number | null;
  note: string;
}

export type ClaimStatus = 'draft' | 'testing' | 'evidenced' | 'refuted' | 'needs_update';

export interface PaperClaim {
  id: string;
  title: string;
  section: string;
  node_ids: string[];
  wave_refs?: string[];
  status: ClaimStatus;
  note: string;
}

export interface PaperArtifact {
  id: string;
  kind: 'table' | 'figure';
  short_name: string;
  label: string;
  caption: string;
  file: string;
  updated_at: string;
}

export type DeliverableStaleness = 'synced' | 'stale' | 'running' | 'unbound';

export interface PaperDeliverable {
  id: string;
  target: string;
  short_name: string;
  kind: 'table' | 'figure' | 'section' | 'claim';
  label: string;
  caption: string;
  file: string;
  node_ids: string[];
  claim_ids: string[];
  note: string;
  staleness: DeliverableStaleness;
  staleness_reason: string;
  exp_updated_at: string;
  tex_updated_at: string;
  manual_index: number | null;
}

export interface ScopedBriefResponse {
  kind: 'claim' | 'deliverable' | 'node';
  id: string;
  title: string;
  markdown: string;
  chars: number;
  est_tokens: number;
}

export interface PaperOverviewResponse {
  configured: boolean;
  exists: boolean;
  path: string;
  head: RepoMeta;
  sync: 'synced' | 'pending' | 'updated' | 'linked' | 'untracked';
  sync_note: string;
  stale_count?: number;
  dirty_files: string[];
  commits: { sha: string; at: string; subject: string }[];
  pdfs: { name: string; path: string; url: string; size_kb: number; updated_at: string }[];
  sections: { file: string; titles: string[]; updated_at: string }[];
  artifacts: PaperArtifact[];
  deliverables?: PaperDeliverable[];
  figures: {
    name: string;
    dir: string;
    path: string;
    url: string;
    is_image: boolean;
    is_pdf: boolean;
    updated_at: string;
  }[];
  links: PaperLink[];
  claims: PaperClaim[];
  ignore: string[];
  reviews: {
    node_id: string;
    node_title: string;
    by: string;
    topic: string;
    takeaway: string;
    session_id?: string | null;
    created_at: string;
  }[];
}

export interface ConfigResponse {
  config: ProjectConfig & {
    gpu_probe?: {
      label: string;
      command: string;
      rsync_command: string;
      interval_seconds: number;
      timeout_seconds: number;
      auto_sync: boolean;
      auto_sync_mode?: AutoSyncMode;
      auto_sync_interval_seconds?: number;
      auto_sync_cooldown_seconds?: number;
    } | null;
    paper_links?: PaperLink[];
  };
  raw_yaml: string;
  path: string;
}

export interface GpuTestResponse {
  ok: boolean;
  latency_ms?: number;
  node_id?: string | null;
  gpu_count?: number;
  worker_count?: number;
  wave_count?: number;
  eta?: string | null;
  error?: string;
  sample?: string;
}

export interface DoctorResponse {
  ok: boolean;
  checks: { label: string; ok: boolean; detail: string }[];
}

export interface SessionItem {
  id: string;
  canonical_id: string;
  source: 'agy' | 'codex' | 'claude' | string;
  kind: string;
  title: string;
  summary?: string;
  updated_at: string;
  updated_ts: number;
  run_state: string;
  archived: boolean;
  cwd?: string;
  model?: string;
  linked_nodes: string[];
  project_match: boolean;
}

export interface SessionsResponse {
  scope: 'project' | 'all';
  total_project: number;
  total_all: number;
  sessions: SessionItem[];
}

export interface ProjectEntry {
  project_id?: string;
  legacy?: LegacySnapshot | null;
  path: string;
  name: string;
  subtitle: string;
  node_count: number;
  active_node: string | null;
  last_opened: string;
}

export interface ProjectsResponse {
  legacy?: LegacySnapshot | null;
  onboarding?: {cli: string; home: string};
  current: string;
  projects: ProjectEntry[];
}
