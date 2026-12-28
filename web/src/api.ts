import type {
  AutoSyncMode,
  BriefResponse,
  ChartView,
  ConfigResponse,
  CurveResponse,
  DoctorResponse,
  GpuProbeResponse,
  GpuTestResponse,
  LabTreeState,
  LegacySnapshot,
  NodeStatus,
  PaperClaim,
  PaperLink,
  PaperOverviewResponse,
  ProjectsResponse,
  RepoRunRow,
  ScopedBriefResponse,
  SessionsResponse,
} from './types';

// Pin writes to the project actually rendered in this tab. Project creation and
// switching carry an explicit path, so they never depend on the current project.
let renderedProject: string | undefined;

export function bindProject(id?: string) {
  renderedProject = id;
}

async function writeProject(url: string, options: RequestInit) {
  const headers = new Headers(options.headers);
  if (renderedProject) headers.set('X-LabTree-Project', renderedProject);
  const res = await fetch(url, {...options, headers});
  if (res.status === 409 || res.status === 403) {
    const error = await res.clone().json().catch(() => null);
    if (error?.detail) throw new Error(error.detail);
  }
  return res;
}

export async function fetchState(expectedPath?:string): Promise<LabTreeState> {
  const res = await fetch('/api/state');
  if (!res.ok) throw new Error(`Failed to load state (${res.status})`);
  const state:LabTreeState = await res.json();
  if (expectedPath ? expectedPath !== state.repo_root : renderedProject && renderedProject !== state.project_id) {
    throw new Error('项目已在另一个标签页切换。请重新打开当前项目。');
  }
  return state;
}

export async function fetchGpu(force = false): Promise<GpuProbeResponse> {
  const res = await fetch(`/api/gpu${force ? '?force=1' : ''}`);
  if (!res.ok) throw new Error(`Failed to load GPU (${res.status})`);
  return res.json();
}

export async function patchChartView(projectId: string, patch: ChartView) {
  const res = await fetch('/api/chart-view', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-LabTree-Project': projectId },
    body: JSON.stringify(patch),
    keepalive: true,
  });
  if (!res.ok) {
    const info = await res.json().catch(() => null);
    throw new Error(typeof info?.detail === 'string' ? info.detail : '曲线设置保存失败，请检查工作台连接。');
  }
}

export async function fetchNodeCurves(nodeId: string): Promise<CurveResponse> {
  const res = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/curves`);
  if (!res.ok) throw new Error(`Failed to load curves (${res.status})`);
  return res.json();
}

export async function fetchAllRuns(limit = 150): Promise<RepoRunRow[]> {
  const res = await fetch(`/api/runs?limit=${limit}`);
  if (!res.ok) throw new Error(`Failed to load runs (${res.status})`);
  const data = await res.json();
  return data.runs || [];
}

export async function fetchMultiRunCurves(paths: string[]): Promise<CurveResponse> {
  const qs = paths.map((p) => `paths=${encodeURIComponent(p)}`).join('&');
  const res = await fetch(`/api/runs/curves?${qs}`);
  if (!res.ok) throw new Error(`Failed to load curves (${res.status})`);
  return res.json();
}

export async function triggerRsync(): Promise<{ ok: boolean; output?: string; error?: string }> {
  const res = await writeProject('/api/gpu/rsync', { method: 'POST' });
  return res.json();
}

export async function fetchBrief(
  nodeId: string,
  audience: BriefResponse['audience'],
): Promise<BriefResponse> {
  const res = await fetch(`/api/brief/${encodeURIComponent(nodeId)}?audience=${audience}`);
  if (!res.ok) throw new Error(`Failed to compile brief (${res.status})`);
  return res.json();
}

export async function updateNodeStatus(
  nodeId: string,
  status: NodeStatus,
  verdict?: string,
  signal?: 'waiting' | 'good' | 'bad' | 'mixed',
  passCriteria?: string,
  eta?: string,
): Promise<void> {
  const res = await writeProject(`/api/nodes/${encodeURIComponent(nodeId)}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status,
      verdict,
      signal,
      pass_criteria: passCriteria,
      eta,
    }),
  });
  if (!res.ok) throw new Error(`Failed to update node (${res.status})`);
}

export async function fetchSessions(scope: 'project' | 'all' = 'project'): Promise<SessionsResponse> {
  const res = await fetch(`/api/sessions?scope=${scope}`);
  if (!res.ok) throw new Error(`Failed to load sessions (${res.status})`);
  return res.json();
}

export async function linkNodeSession(
  nodeId: string,
  sessionId: string,
  meta?: { source?: string; role?: string; title?: string },
): Promise<void> {
  const res = await writeProject(`/api/nodes/${encodeURIComponent(nodeId)}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId,
      source: meta?.source || '',
      role: meta?.role || 'work',
      title: meta?.title || '',
    }),
  });
  if (!res.ok) throw new Error(`Failed to link session (${res.status})`);
}

export async function unlinkNodeSession(nodeId: string, sessionId: string): Promise<void> {
  const res = await writeProject(`/api/nodes/${encodeURIComponent(nodeId)}/sessions/remove`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId }),
  });
  if (!res.ok) throw new Error(`Failed to remove session (${res.status})`);
}

export async function fetchProjects(): Promise<ProjectsResponse> {
  const res = await fetch('/api/projects');
  if (!res.ok) throw new Error(`Failed to load projects (${res.status})`);
  return res.json();
}

export async function switchProject(path: string, mode?: LegacySnapshot['mode']): Promise<ProjectsResponse> {
  const res = await fetch('/api/projects/switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, mode }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Failed to switch project (${res.status})`);
  }
  return res.json();
}

export async function createProject(payload: {
  path: string;
  name: string;
  subtitle?: string;
  paper_repo?: string;
  with_agents_md?: boolean;
}): Promise<ProjectsResponse> {
  const res = await fetch('/api/projects/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Failed to create project (${res.status})`);
  }
  return res.json();
}

export async function createNode(payload: {
  id: string;
  title: string;
  parent?: string | null;
  benchmark?: string;
  model?: string;
  bet?: string;
  pass_criteria?: string;
  metrics_source?: string;
}): Promise<{ id: string }> {
  const res = await writeProject('/api/nodes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Failed to create node (${res.status})`);
  }
  return res.json();
}

export async function fetchConfig(): Promise<ConfigResponse> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Failed to load config (${res.status})`);
  return res.json();
}

export async function saveConfig(payload: {
  raw_yaml?: string;
  name?: string;
  subtitle?: string;
  paper_repo?: string;
  figures_dir?: string;
  ours_patterns?: string[];
  paper_ignore?: string[];
  gpu_probe?: {
    label: string;
    command: string;
    rsync_command: string;
    interval_seconds: number;
    timeout_seconds?: number;
    auto_sync: boolean;
    auto_sync_mode?: AutoSyncMode;
    auto_sync_interval_seconds?: number;
    auto_sync_cooldown_seconds?: number;
  } | null;
}): Promise<void> {
  const res = await writeProject('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Failed to save config (${res.status})`);
  }
}

export async function fetchPaper(): Promise<PaperOverviewResponse> {
  const res = await fetch('/api/paper');
  if (!res.ok) throw new Error(`Failed to load paper info (${res.status})`);
  return res.json();
}

export async function savePaperLinks(links: PaperLink[]): Promise<void> {
  const res = await writeProject('/api/paper/links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ links }),
  });
  if (!res.ok) throw new Error(`Failed to save paper links (${res.status})`);
}

export async function savePaperClaims(claims: PaperClaim[]): Promise<void> {
  const res = await writeProject('/api/paper/claims', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ claims }),
  });
  if (!res.ok) throw new Error(`Failed to save paper claims (${res.status})`);
}

export async function fetchScopedBrief(
  kind: 'claim' | 'deliverable' | 'node',
  id: string,
): Promise<ScopedBriefResponse> {
  const res = await fetch(
    `/api/brief/scoped?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`,
  );
  if (!res.ok) throw new Error(`Failed to compile scoped brief (${res.status})`);
  return res.json();
}

export async function markDeliverableSynced(payload: {
  deliverable_id: string;
  label?: string;
  target: string;
  file?: string;
  node_ids?: string[];
}): Promise<void> {
  const res = await writeProject('/api/paper/deliverable-synced', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Failed to mark deliverable synced (${res.status})`);
}

export async function markPaperSynced(nodeId?: string): Promise<void> {
  const res = await writeProject('/api/paper/mark-synced', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ node_id: nodeId || null }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Failed to mark synced (${res.status})`);
  }
}

export async function testGpuProbe(
  command?: string,
  timeoutSeconds?: number,
): Promise<GpuTestResponse> {
  const res = await writeProject('/api/gpu/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, timeout_seconds: timeoutSeconds }),
  });
  if (!res.ok) throw new Error(`Failed to test probe (${res.status})`);
  return res.json();
}

export async function fetchDoctor(): Promise<DoctorResponse> {
  const res = await fetch('/api/doctor');
  if (!res.ok) throw new Error(`Failed to run doctor (${res.status})`);
  return res.json();
}

export async function setMetricSmooth(
  metricKey: string,
  smooth: boolean,
  nodeId?: string | null,
): Promise<void> {
  const res = await writeProject('/api/metrics/smooth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      metric_key: metricKey,
      smooth,
      node_id: nodeId || null,
    }),
  });
  if (!res.ok) throw new Error(`Failed to update metric smooth (${res.status})`);
}
