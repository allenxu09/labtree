export type Provider = 'codex' | 'claude' | 'agy';
export type MissionMode = 'manual' | 'assisted' | 'autonomous';
export type ContextMode = 'fresh' | 'informed' | 'focused' | 'review' | 'full';

export type MissionState =
  | 'discussion'
  | 'draft'
  | 'active'
  | 'waiting'
  | 'paused'
  | 'draining'
  | 'finishing'
  | 'stopping'
  | 'completed'
  | 'stopped';

export type TaskKind = 'lead' | 'agent' | 'run';
export type TaskState =
  | 'queued'
  | 'held'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'killing'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'unknown'
  | 'interrupted';

export type AutonomyNodeStatus = 'bet' | 'kept' | 'dead' | 'parked';

export type IdeaStatus = 'open' | 'testing' | 'parked' | 'promoted' | 'rejected';

export type MemoryKind =
  | 'fact'
  | 'hypothesis'
  | 'conclusion'
  | 'preference'
  | 'constraint'
  | 'question'
  | 'experience'
  | 'guide';

export type FeedbackKind =
  | 'note'
  | 'directive'
  | 'choice'
  | 'favorite'
  | 'reply'
  | 'correction';

export type ReplyState = 'working' | 'accepted' | 'deferred' | 'done' | 'resolved';

export type ControlAction =
  | 'pause'
  | 'drain'
  | 'stop'
  | 'emergency'
  | 'resume'
  | 'finish'
  | 'reconcile';

export interface Budget {
  seconds: number | null;
  parallel: number | null;
  runs: number | null;
  turns: number | null;
  task_seconds: number | null;
  gpus: number;
  gpu_hours?: number | null;
  cost_usd?: number | null;
}

export interface ExplorationScope { nodes: string[]; ideas: string[] }

export type Effort = '' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent';
export type WorkerRole='any'|'explore'|'review'|'rebut'|'verify'|'implement'|'recover';
export interface WorkerRoute { provider:Provider; model?:string; effort?:Effort; locked?:boolean }
export type WorkerRules=Partial<Record<WorkerRole,WorkerRoute>> & { explore_pool?: WorkerRoute[] };
export interface WorkTask {
  resumable:boolean;
  task:string; parent:string|null; node:string|null; state:TaskState; provider:Provider|null;
  instruction:string; role:WorkerRole|'run'; model:string; effort:Effort; context:ContextMode;
  summary:string; batch:string|null; usage:Record<string,number>; final_revision?:string;
  started:number|null; ended:number|null; depth:number;
}
export interface WorkItem {id:string; goal:string; owner:string; revision:string; tasks:WorkTask[]}
export interface Subagent {
  rules?:Partial<Record<WorkerRole,WorkerRoute>>;
  explore_pool?:WorkerRoute[];
  provider?: Provider | null;
  model?: string;
  effort?: Effort;
  instructions?: string;
}

export interface MissionSpec {
  efforts?: Partial<Record<Provider, Effort>>;
  subagent?: Subagent;
  scope?: ExplorationScope;
  goal: string;
  mode: MissionMode;
  providers: Provider[];
  models: Partial<Record<Provider, string>>;
  strategy: string;
  limits: Budget;
  ideas_only: boolean;
}

export interface MissionRow {
  version_ids?: string[];
  round?: number;
  round_started?: number;
  id: string;
  spec: MissionSpec;
  state: MissionState;
  created: number;
  changed: number;
  wake: number | null;
  reason: string;
  idle: number;
}

export interface TaskRow {
  id: string;
  mission: string;
  kind: TaskKind;
  state: TaskState;
  request: Record<string, unknown>;
  origin: string | null;
  node: string | null;
  created: number;
  started: number | null;
  ended: number | null;
  provider: Provider | null;
  session: string | null;
  revision: string | null;
  final_revision: string | null;
  summary: string;
  devices: string[];
  usage: Record<string, number>;
  deadline: number | null;
  exit_code: number | null;
}

export interface AnnotationLocation {
  artifact?: string;
  type?: 'rect' | 'curve' | 'text' | 'pdf' | '3d';
  // Image normalized rect [0,1]
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  label?: string;
  // Curve interval
  metric?: string;
  start?: number;
  end?: number;
  // Text excerpt
  quote?: string;
  range?: [number, number];
  // PDF 1-indexed page
  page?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface JournalEvent<T = any> {
  review?:string[];
  seq: number;
  id: string;
  mission: string;
  kind: string;
  source: string;
  created: number;
  body: T;
}

export interface IdeaBody {
  op: 'idea';
  text: string;
  mechanism: string;
  assumptions?: string;
  falsifier?: string;
  difference?: string;
  prediction: string;
  probe: string;
  sources: string[];
  replaces: string | null;
  status: IdeaStatus;
}

export interface ForkBody {
  op: 'fork';
  title: string;
  node: string;
  parent: string | null;
  contributions: Record<string, string>;
  idea: string | null;
  bet: string;
  criteria: string;
  revision: string | null;
}

export interface MemoryBody {
  op: 'memory';
  kind: MemoryKind;
  text: string;
  evidence: string[];
  applies: string;
  node: string | null;
  replaces: string | null;
  withdrawn: boolean;
  scope: 'project' | 'global';
}

export interface ProtocolBody {
  op: 'protocol';
  derived_from?:string;
  positive_label?:string|null;
  metrics?:Record<string,{expression:string;direction:'max'|'min'}>;
  request?:string;
  command?: string | null;
  dataset_version?: string;
  params?: RunParams;
  name: string;
  directions: Record<string, 'min' | 'max'>;
  dataset: string;
  split: string;
  conditions: string;
  evaluator: string | null;
  thresholds: Record<string, number>;
  supersedes: string | null;
}

export interface ScoreBody {
  op: 'score';
  run: string;
  protocol: string;
  values: Record<string, number>;
  text: string;
  evidence: string[];
  node?: string | null;
  origin?: 'human' | 'agent' | 'evaluator' | string;
  passes?: boolean | null;
}

export interface ArtifactBody {
  op: 'artifact';
  logical_path?: string;
  run: string;
  path: string;
  name: string;
  label: string;
  size: number;
  sha256: string;
  node: string | null;
  reference: boolean;
  preview_of: string | null;
  /** Demo-only inline payload when running offline preview mode. */
  demo_content?: string;
  demo_mime?: string;
}

export interface FeedbackBody {
  op: 'feedback';
  kind: FeedbackKind;
  targets: string[];
  text: string;
  winner: string | 'both' | 'neither' | 'skip' | null;
  location: AnnotationLocation;
  scope: 'once' | 'branch' | 'project';
}

export interface DecisionBody {
  op: 'decision';
  text: string;
  node: string | null;
  choices: string[];
  evidence: string[];
  blocking: boolean;
}

export interface ReplyBody {
  op: 'reply';
  target: string;
  text: string;
  state: ReplyState;
  results: string[];
}

export interface MessageBody {
  op: 'message';
  text: string;
  targets: string[];
  evidence: string[];
}

export interface VerdictBody {
  op: 'verdict';
  node: string;
  status: AutonomyNodeStatus;
  reason: string;
  evidence: string[];
}

export interface ProtocolFrontier {
  directions: Record<string, 'min' | 'max'>;
  fronts: Record<string, string[]>;
}

export interface AutonomyUsage {
  round_tasks?: { turns: number; runs: number };
  round_gpu?: { seconds: number; committed_seconds: number; estimated_usd: number|null; committed_usd: number|null };
  gpu_seconds: number;
  elapsed: number;
  reported_usd: number | null;
  tasks: Record<string, number>;
}

export interface AutonomyNode {
  queue?: { completed: number; total: number; running: number; step?: number; steps?: number };
  id: string;
  curve_summary?: import('../types').ResearchNode['curve_summary'];
  metrics_source?: string | null;
  metrics?: import('../types').MetricRow[];
  effective_metrics?: import('../types').MetricSpec[];
  metric_specs?: import('../types').MetricSpec[];
  debates?: import('../types').DebateNote[];
  parent: string | null;
  contributions?: Record<string, string>;
  title: string;
  status: AutonomyNodeStatus;
  signal?: 'waiting' | 'good' | 'bad' | 'mixed';
  bet?: string;
  verdict?: string;
  pass_criteria?: string;
  benchmark?: string;
  model?: string;
  created_at?: string;
  updated_at?: string;
  tags?: string[];
}

export interface Conversation {
  empty?:boolean;
  id: string;
  channel: string;
  title: string;
  goals: string[];
  versions: string[];
  tags: string[];
  pinned: boolean;
  archived: boolean;
  provider?: Provider;
  model: string;
  effort: Effort;
  busy: boolean;
  changed: number;
}

export interface ConversationChange extends Partial<Pick<Conversation,'title'|'goals'|'versions'|'tags'|'archived'|'pinned'|'provider'|'model'|'effort'|'channel'>> {
  action: 'new'|'edit'|'clear'|'compact'|'switch'|'fork'|'promote';
  transfer?: 'fresh'|'continue'|'review';
  note?: string;
  at?: string;
  task?: string;
}

export interface AutonomousLiveSummary {
  id: string;
  goal: string;
  state: 'active' | 'waiting';
  round: number;
  lead_task?: string | null;
  active_task?: string | null;
  started?: number | null;
  activity?: string;
  running_runs: number;
  running_agents?: number;
}

export interface AutonomyIndexResponse {
  autonomous_live?: AutonomousLiveSummary[];
  routing?:WorkerRules;
  conversations?: Conversation[];
  project_chat?: MissionRow | null;
  native_agent?: boolean;
  handoff_edits?:boolean;
  agy_local?: boolean;
  preview_plan?: {mission: string; cells: BatchCell[]};
  worker?: { running: boolean; pid: number | null };
  targets?: Record<string, { commands: string[]; evaluators: string[]; devices: string[]; remote: boolean; host?: string; reserved?: string[]; hourly_rate?: number | null }>;
  project?: {name: string; path: string; ideas: JournalEvent[]; artifacts: JournalEvent[]; decisions: JournalEvent[]; scores: JournalEvent[]};
  missions: MissionRow[];
  providers: Provider[];
  leases: Record<string, unknown> | {host:string; device:string; project:string; task:string; started:number}[];
  nodes: AutonomyNode[];
}

export interface AgentChat {
  provider: Provider;
  enabled: boolean;
  opened?: boolean;
  ready?: boolean;
  auto_view?: boolean;
  native?: boolean;
  id?: string;
  error?: string;
}

export type Outcome='testing'|'deferred'|'insufficient'|'implementation_failed'|'verified'|'refuted';
export type ReviewKind='claim'|'challenge'|'response'|'recheck'|'dissent'|'conclusion';
export type Exposure = 'blind' | 'scoped' | 'context';
export type DrawRoute = Pick<WorkerRoute, 'provider' | 'model' | 'effort'> & {
  perspective?: string; inputs?: string[]; exposure?: Exposure | null; strategy?: string; prompt?: string;
};
export interface DrawPreview extends Required<Omit<DrawRoute,'exposure'|'strategy'|'prompt'>> {
  context: ContextMode;
  prompt: string;
  signature: string;
}
export interface Draw {
  id:string; work?:string; instruction:string; method:string; count:number; completed:number;
  attempts?:number; conclusive_attempts?:number; observations?:number;
  failures:number; ideas:string[]; mechanisms:number; new:number; unclassified:number;
  outcomes:Partial<Record<Outcome | 'untested' | 'recheck',number>>;
}
export interface Exploration {
  ideas:Record<string,{mechanism:string;status:Outcome|'untested'|'recheck';ref?:string;text?:string;run?:string|null;new?:boolean}>;
  batches:Draw[];
  mechanisms:Record<string,number>;
  candidates?: {left:string; right:string; reason:string}[];
  minority?: string[];
}

export interface MissionSnapshot {
  exploration?:Exploration;
  work?:WorkItem[];
  directions?:WorkerRules;
  route_requests?:JournalEvent[];
  thread?: Pick<Conversation, 'id'|'channel'|'goals'|'tags'|'versions'|'title'> & { mode?:'fresh'|'review'|'continue'|'legacy' };
  earlier?: JournalEvent[];
  agent_chat?: AgentChat;
  codex_chat?: Omit<AgentChat, 'provider'>;
  mission: MissionRow;
  tasks: TaskRow[];
  events: JournalEvent[];
  pending: string[];
  memory: JournalEvent<MemoryBody>[];
  ideas: JournalEvent<IdeaBody>[];
  mechanisms: Record<string, number>;
  usage: AutonomyUsage;
  comparisons: Record<string, ProtocolFrontier>;
}

export interface TaskContextResponse {
  estimated_prompt_tokens?: number | null;
  prompt: string | null;
  sent: boolean;
  recorded?: boolean;
  revision: string | null;
}

export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  text: string;
  evidence: string[];
  applies: string;
  node: string | null;
  replaces: string | null;
  withdrawn: boolean;
  scope: 'project' | 'global';
  source?: string;
}

export interface BudgetPreviewResponse {
  limits: Budget;
  changes: Partial<Budget>;
  unparsed: string[];
  warnings: string[];
  deadline: number | null;
  strict_cost: boolean;
}

export interface StrategyInsight {
  strategy: string;
  method?: string;
  provider: string;
  model: string;
  context: string;
  perspective: string;
  counts: {
    tasks: number;
    attempts?: number;
    conclusive_attempts?: number;
    observations?: number;
    new_mechanisms?: number;
    ideas: number;
    mechanisms: number;
    nodes: number;
    runs: number;
    scored: number;
    kept: number;
    rejected: number;
    frontier_scores: number;
    verified?:number;
    refuted?:number;
    recheck?:number;
  };
  refs: Record<string, string[]>;
}

export interface LearnedPreference {
  candidate: string;
  wins: number;
  comparisons: number;
  scope: string;
  provisional: boolean;
  evidence: string[];
}

export interface MissionInsightsResponse {
  strategies: StrategyInsight[];
  mechanisms: Record<string, string[]>;
  unexplored: string[];
  preferences: LearnedPreference[];
}

export type RunParams = Record<string, string | number | boolean>;

export interface CheckpointBody {
  op: 'checkpoint';
  node: string;
  name: string;
  version: string;
  artifact?: string | null;
  params?: RunParams;
}

export interface BatchCommand {
  op: 'batch';
  name: string;
  nodes?: string[];
  checkpoints?: string[];
  protocols?: string[];
  command?: string | null;
  target: string;
  gpus?: number;
  timeout?: number | null;
  seeds: number[];
  params?: RunParams;
  axes?: Record<string, Array<string | number | boolean>>;
  cases?: RunParams[];
  force?: boolean;
  only?: string[];
  plan_id?: string;
  start?: boolean;
}

export interface BatchCell {
  key: string;
  node: string;
  checkpoint: string | null;
  protocol: string | null;
  command: string;
  params: RunParams;
  seed: number;
  variant: RunParams;
  code: string;
  task: string | null;
  attempts: string[];
  state: TaskState | 'missing' | 'invalid';
  score: string | null;
  eligible: boolean;
}

export interface BatchPlan {
  plan_id: string;
  cells: BatchCell[];
  count: number;
  remaining: number | null;
  blocked: string;
  over_budget: boolean;
  hourly_rate?: number | null;
  gpu_hours_per_run?: number;
}

export type AutonomyCommand =
  | {op:'argument'; kind:ReviewKind; text:string; target?:string; node?:string; evidence?:string[]; prediction?:string; probe?:string}
  | {op:'verification'; text:string; target?:string; predictions:Record<string,string>; outcomes:Record<string,Outcome>; evidence:string[]}
  | {op:'regroup'; ideas:string[]; mechanism:string; reason:string; proposal?:string; undo?:never}
  | {op:'regroup'; undo:string; reason:string}
  | {op:'assign'; decision:string; route?:WorkerRoute; remember?:boolean}
  | {op:'takeover'; work:string; thread:string; previous:string}
  | CheckpointBody
  | BatchCommand
  | { op: 'next_round'; instruction: string; limits: Budget }
  | { op: 'lead'; thread?:string; focus?:string; observation?:string; chat_id?:string; after_completion?: boolean; intent: 'discuss' | 'suggest' | 'execute' | 'evaluate'; text: string; targets: string[] }
  | {
      op: 'idea';
      text: string;
      mechanism?: string;
      assumptions?: string;
      falsifier?: string;
      difference?: string;
      prediction?: string;
      probe?: string;
      sources?: string[];
      replaces?: string | null;
      status?: IdeaStatus;
    }
  | {
      op: 'fork';
      combine?:string[];
      title: string;
      node: string;
      parent?: string | null;
      contributions?: Record<string, string>;
      idea?: string | null;
      bet?: string;
      criteria?: string;
      revision?: string | null;
    }
  | {
      op: 'memory';
      kind: MemoryKind;
      text: string;
      evidence?: string[];
      applies?: string;
      node?: string | null;
      replaces?: string | null;
      withdrawn?: boolean;
      scope?: 'project' | 'global';
    }
  | {
      op: 'dispatch';
      role?:WorkerRole;
      kind: 'agent' | 'run';
      instruction: string;
      node?: string | null;
      context?: ContextMode;
      inputs?: string[];
      provider?: Provider | null;
      model?: string;
      effort?: Effort;
      resume?: string | null;
      edit?: boolean;
      target?: string | null;
      command?: string | null;
      protocol?: string | null;
      idea?: string | null;
      gpus?: number;
      timeout?: number | null;
      params?: Record<string, string | number | boolean>;
      after?: string[];
    }
  | {
      op: 'protocol';
      command?: string | null;
      dataset_version?: string;
      params?: RunParams;
      name: string;
      directions?: Record<string, 'min' | 'max'>;
      dataset?: string;
      split?: string;
      conditions?: string;
      evaluator?: string | null;
      thresholds?: Record<string, number>;
      supersedes?: string | null;
    }
  | {
      op: 'score';
      run: string;
      protocol: string;
      values?: Record<string, number>;
      text?: string;
      evidence?: string[];
    }
  | {
      op: 'artifact';
      run: string;
      path: string;
      label?: string;
      reference?: boolean;
      preview_of?: string | null;
    }
  | {
      op: 'feedback';
      kind: FeedbackKind;
      targets: string[];
      text?: string;
      winner?: string | 'both' | 'neither' | 'skip' | null;
      location?: AnnotationLocation;
      scope?: 'once' | 'branch' | 'project';
    }
  | {
      op: 'decision';
      text: string;
      node?: string | null;
      choices?: string[];
      evidence?: string[];
      blocking?: boolean;
    }
  | {
      op: 'reply';
      target: string;
      text: string;
      state: ReplyState;
      results?: string[];
    }
  | {
      op: 'change';
      reason: string;
      scope?: ExplorationScope;
      goal?: string | null;
      strategy?: string | null;
      mode?: MissionMode | null;
      limits?: Partial<Budget> | null;
      budget_text?: string | null;
      providers?: Provider[] | null;
      models?: Partial<Record<Provider, string>> | null;
      efforts?: Partial<Record<Provider, Effort>>;
      subagent?: Subagent;
      wake_after?: number | null;
    }
  | {
      op: 'sample';
      role?: WorkerRole;
      routes?: DrawRoute[];
      grouping_review?: boolean;
      confirmations?: string[];
      method?:string;
      constraints?:string[];
      model?: string;
      effort?: Effort;
      inputs?: string[];
      instruction: string;
      count?: number;
      providers?: Provider[];
      perspectives?: string[];
      context?: ContextMode;
      node?: string | null;
    }
  | {
      op: 'handoff';
      task: string;
      provider: Provider;
      instruction?: string;
      model?: string;
      effort?: Effort;
    }
  | {
      op: 'control';
      action: ControlAction;
      node?: string | null;
      task?: string | null;
      note?: string;
    }
  | {
      op: 'message';
      text: string;
      targets?: string[];
      evidence?: string[];
    }
  | {
      op: 'verdict';
      node: string;
      status: AutonomyNodeStatus;
      reason: string;
      evidence: string[];
    };

export interface StartMissionPayload {
  efforts?: Partial<Record<Provider, Effort>>;
  subagent?: Subagent;
  draft?: boolean;
  scope?: ExplorationScope;
  goal: string;
  mode: MissionMode;
  providers: Provider[];
  models?: Partial<Record<Provider, string>>;
  strategy?: string;
  limits: Budget;
  budget_text?: string;
  ideas_only?: boolean;
}
