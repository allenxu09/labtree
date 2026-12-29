import type { Observation } from '../lib/observation';
import type {
  AutonomyCommand,
  AutonomyIndexResponse,
  ConversationChange,
  Conversation,
  WorkerRules,
  BatchCommand,
  BatchPlan,
  BudgetPreviewResponse,
  DrawPreview,
  AgentChat,
  MemoryRecord,
  Provider,
  MissionInsightsResponse,
  MissionSnapshot,
  StartMissionPayload,
  TaskContextResponse,
  TaskState,
} from './types';

export interface LiveRunFile {
  path: string;
  name: string;
  relpath: string;
  size: number;
  mtime: number;
  kind: 'image' | 'json' | 'text' | 'other';
}

export interface LiveRunProgressWave {
  name: string;
  status: string;
}

export interface LiveRunProgressWorker {
  name?: string;
  regime?: string;
  detail?: string;
  status?: string;
  eval_step?: number;
  step?: number;
  total?: number;
  progress?: number;
}

export interface LiveRunProgress {
  status?: string;
  eta?: string;
  updated_at?: number;
  node_id?: string;
  detail?: string;
  step?: number;
  total?: number;
  waves?: LiveRunProgressWave[];
  workers?: LiveRunProgressWorker[];
}

export interface LiveRunCurve {
  name: string;
  path: string;
  x_key: string;
  metrics: string[];
  points: Record<string, number>[];
}

export interface LiveImageMeta {
  case_id?: string;
  family?: string;
  split?: string;
  prompt?: string;
  badges?: string[];
}

export interface LiveRun {
  task: string;
  state: TaskState;
  node: string | null;
  started: number | null;
  ended: number | null;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  lines: string[];
  files: LiveRunFile[];
  image_count: number;
  total_file_count?: number;
  progress?: LiveRunProgress;
  curves?: LiveRunCurve[];
  image_meta?: Record<string, LiveImageMeta>;
}

export interface ActiveRunPreview {
  id: string;
  node: string | null;
  label: string;
  started: number | null;
  lines: string[];
  image_count: number;
}

export interface LiveText {
  text:string;
  tools:number;
  activity?:string;
  steps?:{label:string;elapsed:number}[];
  active_runs?: ActiveRunPreview[];
  submitted_seconds?:number;
  first_text_seconds?:number;
}

export class AutonomyApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail || `Request failed (${status})`);
    this.status = status;
    this.detail = detail || `Request failed (${status})`;
  }
}

export interface ModelCatalog {
  levels: Record<string, string[]>;
  names?: Record<string, string>;
  source?: 'runtime' | 'local' | 'unavailable';
}

export interface AutonomyClientConfig {
  /** Base path for autonomy API. Defaults to '/api/autonomy' (proxied to isolated 8876). */
  baseUrl?: string;
  /** In-memory project token only. Never persisted to localStorage, URL, or build env. */
  token: string;
}

function buildHeaders(token: string, extra?: Record<string, string>): HeadersInit {
  return {
    ...(token && { Authorization: /^(Session|Local) /.test(token) ? token : 'Bearer ' + token }),
    ...extra,
  };
}

async function parseError(res: Response): Promise<AutonomyApiError> {
  let detail = `请求失败 (${res.status})`;
  try {
    const body = await res.json();
    if (typeof body?.detail === 'string') {
      detail = body.detail;
    } else if (Array.isArray(body?.detail)) {
      detail = body.detail
        .map((d: { loc?: unknown[]; msg?: string }) =>
          [Array.isArray(d.loc) ? d.loc.join('.') : '', d.msg].filter(Boolean).join(': '),
        )
        .join('；');
    }
  } catch {
    // Keep status message; never dump raw server logs
  }
  if (res.status === 403) {
    detail = detail || '项目未授权或令牌不匹配（403）';
  }
  return new AutonomyApiError(res.status, detail);
}

export function createIdempotencyKey(prefix = 'act'): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${Date.now().toString(36)}-${hex}`;
}

export class AutonomyClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(config: AutonomyClientConfig) {
    this.baseUrl = (config.baseUrl || '/api/autonomy').replace(/\/+$/, '');
    this.token = config.token.trim();
  }

  get preview() { return !this.token; }

  private catalogs = new Map<Provider, Promise<ModelCatalog>>();

  modelOptions(provider: Provider): Promise<ModelCatalog> {
    const cached = this.catalogs.get(provider);
    if (cached) return cached;
    const path = '/models/' + provider + (provider === 'agy' ? '?details=true' : '');
    const options = fetch(this.baseUrl + path, {
      headers: buildHeaders(this.token), cache: 'no-store',
    }).then(async res => {
      if (!res.ok) throw await parseError(res);
      const data = await res.json();
      const catalog: ModelCatalog = data.names && data.levels ? data : { levels: data };
      if (provider === 'agy' || !Object.keys(catalog.levels).length) this.catalogs.delete(provider);
      return catalog;
    }).catch(() => {
      this.catalogs.delete(provider);
      return { levels: {} };
    });
    this.catalogs.set(provider, options);
    return options;
  }

  async rememberTab(): Promise<string> {
    const res = await fetch(this.baseUrl + '/session', { method: 'POST', headers: buildHeaders(this.token) });
    if (!res.ok) throw await parseError(res);
    return 'Session ' + (await res.json()).tab;
  }

  async disconnect(): Promise<void> {
    await fetch(this.baseUrl + '/session', { method: 'DELETE', headers: buildHeaders(this.token) });
  }

  async conversation(id:string):Promise<MissionSnapshot>{
    const res=await fetch(this.baseUrl+'/conversations/'+encodeURIComponent(id),{
      headers:buildHeaders(this.token),cache:'no-store',
    });
    if(!res.ok)throw await parseError(res);
    return res.json();
  }

  async changeConversation(id:string|undefined,change:ConversationChange):Promise<{id:string;channel:string}>{
    const suffix=id?'?thread='+encodeURIComponent(id):'';
    const res=await fetch(this.baseUrl+'/conversations'+suffix,{
      method:'POST',headers:buildHeaders(this.token,{'Content-Type':'application/json','Idempotency-Key':createIdempotencyKey('thread')}),
      body:JSON.stringify(change),
    });
    if(!res.ok)throw await parseError(res);
    return res.json();
  }

  async previewDraw(command: Extract<AutonomyCommand, {op:'sample'}>, missionId?: string): Promise<DrawPreview[]> {
    const query = missionId ? '?mission_id=' + encodeURIComponent(missionId) : '';
    const res=await fetch(this.baseUrl+'/sample/preview'+query,{
      method:'POST',headers:buildHeaders(this.token,{'Content-Type':'application/json'}),body:JSON.stringify(command),
    });
    if(!res.ok)throw await parseError(res);
    return res.json();
  }

  async setRules(rules:WorkerRules):Promise<void>{
    const res=await fetch(this.baseUrl+'/routing',{
      method:'PUT',headers:buildHeaders(this.token,{'Content-Type':'application/json'}),body:JSON.stringify(rules),
    });
    if(!res.ok)throw await parseError(res);
  }

  async projectChat(): Promise<{id:string}> {
    const res = await fetch(this.baseUrl+'/project/chat',{method:'POST',headers:buildHeaders(this.token)});
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async getIndex(): Promise<AutonomyIndexResponse> {
    const res = await fetch(this.baseUrl, {
      headers: buildHeaders(this.token),
      cache: 'no-store',
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async createMission(
    payload: StartMissionPayload,
    background = false,
    discussion = false,
  ): Promise<{ id: string }> {
    const qs = discussion ? '?discussion=true' : background ? '?background=true' : '';
    const res = await fetch(`${this.baseUrl}/missions${qs}`, {
      method: 'POST',
      headers: buildHeaders(this.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async startMission(mid: string): Promise<{id: string; worker: {running: boolean; pid: number | null}}> {
    const res = await fetch(`${this.baseUrl}/missions/${encodeURIComponent(mid)}/start`, {
      method: 'POST', headers: buildHeaders(this.token),
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async getMission(mid: string): Promise<MissionSnapshot> {
    const res = await fetch(`${this.baseUrl}/missions/${encodeURIComponent(mid)}`, {
      headers: buildHeaders(this.token),
      cache: 'no-store',
    });
    if (!res.ok) throw await parseError(res);
    const snapshot:MissionSnapshot=await res.json();
    if (!snapshot.agent_chat && snapshot.codex_chat) snapshot.agent_chat={provider:'codex',...snapshot.codex_chat};
    return snapshot;
  }

  async showActiveView(tab:string,item:Observation|null){
    const res=await fetch(this.baseUrl+'/visible',{
      method:'PUT',headers:buildHeaders(this.token,{'Content-Type':'application/json'}),
      body:JSON.stringify({tab,item}),keepalive:!item,
    });
    if(!res.ok)throw await parseError(res);
  }

  async showView(mid:string,target:{tab:string;thread:string;link:string},item:Observation|null){
    const res=await fetch(this.baseUrl+'/missions/'+encodeURIComponent(mid)+'/visible',{
      method:'PUT',headers:buildHeaders(this.token,{'Content-Type':'application/json'}),
      body:JSON.stringify({...target,item}),keepalive:!item,
    });
    if(!res.ok)throw await parseError(res);
  }

  async capture(mid:string,destination:string | {goal:string;source?:string},item:Observation,key:string):Promise<{id:string}>{
    if(this.preview) throw new Error('连接项目后才能保存观察。');
    const res=await fetch(this.baseUrl+'/missions/'+encodeURIComponent(mid)+'/observations',{
      method:'POST', headers:buildHeaders(this.token,{'Content-Type':'application/json','Idempotency-Key':key}),
      body:JSON.stringify(typeof destination==='string' ? {thread:destination,item} : {...destination,item}),
    });
    if(!res.ok)throw await parseError(res);
    return res.json();
  }

  async configureChat(mid:string, provider:Provider, enabled:boolean, launch:boolean, native=false, observation?:string): Promise<AgentChat> {
    if(this.preview) throw new Error('连接项目后才能同步。');
    const suffix=provider==='codex'?'codex':'chat/'+encodeURIComponent(provider);
    const url=this.baseUrl+'/missions/'+encodeURIComponent(mid)+'/'+suffix+'?enabled='+enabled+(enabled&&launch?'&open_app=true':'')+(native?'&native=true':'')+
      (enabled&&observation?'&observation='+encodeURIComponent(observation):'');
    const res=await fetch(url, {method:'POST', headers:buildHeaders(this.token)});
    if (!res.ok) throw await parseError(res);
    return {provider,...await res.json()};
  }

  async postAction(
    mid: string,
    command: AutonomyCommand,
    idempotencyKey?: string,
    receiver?:Conversation,
  ): Promise<{ id: string }> {
    const extra: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idempotencyKey) extra['Idempotency-Key'] = idempotencyKey;
    const suffix=receiver?'?'+new URLSearchParams({return_thread:receiver.id,return_channel:receiver.channel}):'';
    const res = await fetch(this.baseUrl+'/missions/'+encodeURIComponent(mid)+'/actions'+suffix, {
      method: 'POST',
      headers: buildHeaders(this.token, extra),
      body: JSON.stringify(command),
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async getReport(
    mid: string,
    opts?: { node?: string | null; since?: number; until?: number },
  ): Promise<{ markdown: string }> {
    const params = new URLSearchParams();
    if (opts?.node) params.set('node', opts.node);
    if (opts?.since && opts.since > 0) params.set('since', String(opts.since));
    if (opts?.until && opts.until > 0) params.set('until', String(opts.until));
    const qs = params.toString();
    const res = await fetch(
      `${this.baseUrl}/missions/${encodeURIComponent(mid)}/report${qs ? `?${qs}` : ''}`,
      { headers: buildHeaders(this.token), cache: 'no-store' },
    );
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async liveText(mid:string,id:string,signal:AbortSignal):Promise<LiveText|null> {
    const res=await fetch(this.baseUrl+'/missions/'+encodeURIComponent(mid)+'/tasks/'+encodeURIComponent(id)+'/live',{
      headers:buildHeaders(this.token),cache:'no-store',signal,
    });
    if(!res.ok) throw await parseError(res);
    return res.json();
  }

  async liveRun(mid: string, id: string, signal?: AbortSignal): Promise<LiveRun> {
    const res = await fetch(`${this.baseUrl}/missions/${encodeURIComponent(mid)}/runs/${encodeURIComponent(id)}/live`, {
      headers: buildHeaders(this.token), cache: 'no-store', signal,
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async runFileBlob(mid: string, id: string, path: string, signal?: AbortSignal): Promise<Blob> {
    const url = `${this.baseUrl}/missions/${encodeURIComponent(mid)}/runs/${encodeURIComponent(id)}/file`;
    const res = await fetch(url + '?path=' + encodeURIComponent(path), {
      headers: buildHeaders(this.token), cache: 'no-store', signal,
    });
    if (!res.ok) throw await parseError(res);
    return res.blob();
  }

  async workspaceFileBlob(path: string, signal?: AbortSignal): Promise<Blob> {
    const res = await fetch(`${this.baseUrl}/workspace-file?path=${encodeURIComponent(path)}`, {
      headers: buildHeaders(this.token), cache: 'no-store', signal,
    });
    if (!res.ok) throw await parseError(res);
    return res.blob();
  }

  async getTaskContext(taskId: string): Promise<TaskContextResponse> {
    const res = await fetch(`${this.baseUrl}/tasks/${encodeURIComponent(taskId)}/context`, {
      headers: buildHeaders(this.token),
      cache: 'no-store',
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async getMemory(opts?: { q?: string; node?: string }): Promise<MemoryRecord[]> {
    const params = new URLSearchParams();
    if (opts?.q) params.set('q', opts.q);
    if (opts?.node) params.set('node', opts.node);
    const qs = params.toString();
    const res = await fetch(`${this.baseUrl}/memory${qs ? `?${qs}` : ''}`, {
      headers: buildHeaders(this.token),
      cache: 'no-store',
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async previewBatch(mid: string, command: BatchCommand, signal?: AbortSignal): Promise<BatchPlan> {
    const res = await fetch(`${this.baseUrl}/missions/${encodeURIComponent(mid)}/plan`, {
      method: 'POST', signal,
      headers: buildHeaders(this.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(command),
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async previewBudget(text: string, mission?: string | null): Promise<BudgetPreviewResponse> {
    const res = await fetch(`${this.baseUrl}/budget/preview`, {
      method: 'POST',
      headers: buildHeaders(this.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(mission ? { text, mission } : { text }),
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async getInsights(mid: string): Promise<MissionInsightsResponse> {
    const res = await fetch(`${this.baseUrl}/missions/${encodeURIComponent(mid)}/insights`, {
      headers: buildHeaders(this.token),
      cache: 'no-store',
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async fetchArtifactBlob(ident: string): Promise<{ blob: Blob; contentType: string }> {
    const res = await fetch(`${this.baseUrl}/artifacts/${encodeURIComponent(ident)}`, {
      headers: buildHeaders(this.token),
      cache: 'no-store',
    });
    if (!res.ok) throw await parseError(res);
    const blob = await res.blob();
    return {
      blob,
      contentType: res.headers.get('content-type') || 'application/octet-stream',
    };
  }

  /**
   * Authenticated SSE stream via fetch ReadableStream (native EventSource cannot pass Authorization).
   * Tracks `after` cursor and automatically reconnects with backoff while honoring AbortSignal.
   */
  subscribeEvents(opts: {
    initialAfter: number;
    onFiles?: (change: 'state' | 'curves') => void;
    signal: AbortSignal;
    onEvent: (ev: { seq: number; id: string; mission: string; kind: string }) => void;
    onStatus?: (status: 'connecting' | 'connected' | 'reconnecting' | 'unauthorized' | 'error', detail?: string) => void;
  }): void {
    let cursor = opts.initialAfter;
    let attempt = 0;

    const run = async () => {
      while (!opts.signal.aborted) {
        opts.onStatus?.(attempt === 0 ? 'connecting' : 'reconnecting');
        try {
          const res = await fetch(`${this.baseUrl}/events?after=${cursor}&files=1`, {
            headers: buildHeaders(this.token, { Accept: 'text/event-stream' }),
            signal: opts.signal,
            cache: 'no-store',
          });
          if (res.status === 403) {
            opts.onStatus?.('unauthorized', this.token.startsWith('Local ') ? '本机项目已切换或已取消授权。' : '令牌无效或项目未授权（403）');
            return;
          }
          if (!res.ok || !res.body) {
            throw await parseError(res);
          }
          attempt = 0;
          opts.onStatus?.('connected');
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!opts.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split('\n\n');
            buffer = chunks.pop() ?? '';
            for (const chunk of chunks) {
              const lines = chunk.split('\n');
              let dataStr = '';
              for (const line of lines) {
                if (line.startsWith('data:')) {
                  dataStr += line.slice(5).trim();
                }
              }
              if (!dataStr) continue;
              try {
                const parsed = JSON.parse(dataStr);
                if (parsed?.files === 'state' || parsed?.files === 'curves') opts.onFiles?.(parsed.files);
                if (typeof parsed?.seq === 'number') {
                  if (parsed.seq > cursor) cursor = parsed.seq;
                  opts.onEvent(parsed);
                }
              } catch {
                // Ignore malformed keepalive or partial lines
              }
            }
          }
        } catch (err) {
          if (opts.signal.aborted) return;
          attempt += 1;
          const msg = err instanceof Error ? err.message : '连接中断';
          opts.onStatus?.(attempt >= 3 ? 'error' : 'reconnecting', msg);
        }
        if (opts.signal.aborted) return;
        const delay = Math.min(1000 * Math.pow(1.6, Math.min(attempt, 6)), 10000);
        await new Promise((r) => setTimeout(r, delay));
      }
    };

    void run();
  }
}
