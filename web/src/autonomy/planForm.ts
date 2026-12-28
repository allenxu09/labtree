import type { BatchCommand, BatchPlan, RunParams } from './types';

export interface PlanForm {
  name: string;
  target: string;
  gpus: string;
  timeout: string;
  source: 'nodes' | 'checkpoints';
  nodes: string[];
  checkpoints: string[];
  operation: 'protocols' | 'command';
  protocols: string[];
  command: string;
  seeds: string;
  params: string;
  mode: 'fixed' | 'axes' | 'cases';
  axes: { name: string; values: string }[];
  cases: string[];
  force: boolean;
}

export function planForm(initial: BatchCommand): PlanForm {
  const axes = Object.entries(initial.axes ?? {}).map(([name, values]) => ({ name, values: JSON.stringify(values) }));
  const cases = (initial.cases ?? []).map(row => JSON.stringify(row));
  return {
    name: initial.name, target: initial.target, gpus: String(initial.gpus ?? 0), timeout: String(initial.timeout ?? ''),
    source: initial.nodes?.length ? 'nodes' : 'checkpoints',
    nodes: initial.nodes ?? [], checkpoints: initial.checkpoints ?? [],
    operation: initial.command ? 'command' : 'protocols',
    protocols: initial.protocols ?? [], command: initial.command ?? '',
    seeds: initial.seeds.join(', '), params: initial.params && Object.keys(initial.params).length ? JSON.stringify(initial.params) : '',
    mode: axes.length ? 'axes' : cases.length ? 'cases' : 'fixed',
    axes: axes.length ? axes : [{ name: '', values: '' }], cases: cases.length ? cases : [''],
    force: false,
  };
}

function json(text: string, label: string) {
  try { return JSON.parse(text); }
  catch { throw new Error(label + '需要有效的 JSON。'); }
}

function scalar(value: unknown) {
  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}

export function parameters(text: string, label: string): RunParams {
  const values = json(text.trim() || '{}', label);
  if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.values(values).every(scalar)) {
    throw new Error(label + '应为键值对象，值只能是文字、数字或布尔值。');
  }
  return values;
}

// Preview the whole expansion. Neither a previous receipt nor a launch choice belongs in this request.
export function previewCommand(form: PlanForm): BatchCommand {
  const seeds = form.seeds.trim().split(/[,，\s]+/);
  if (seeds.some(s => !/^\d+$/.test(s) || Number(s) > 4294967295)) {
    throw new Error('随机种子必须是 0 到 4294967295 之间的整数。');
  }
  if (new Set(seeds.map(Number)).size !== seeds.length) throw new Error('随机种子不能重复。');
  if (!form.name.trim()) throw new Error('请填写实验组名称。');
  if (!form[form.source].length) throw new Error(form.source === 'nodes' ? '请勾选方案。' : '请勾选评测输入。');
  if (!form[form.operation].length) throw new Error(form.operation === 'command' ? '请选择运行命令。' : '请选择要运行的基准。');
  if (!form.target) throw new Error('请选择执行机器。');
  if (!/^\d+$/.test(form.gpus)) throw new Error('GPU 数量应为非负整数。');
  if (form.timeout && (!/^\d+$/.test(form.timeout) || Number(form.timeout) < 1)) throw new Error('超时秒数应为正整数。');
  const command: BatchCommand = {
    op: 'batch', name: form.name.trim(), target: form.target, seeds: seeds.map(Number),
    gpus: Number(form.gpus), timeout: form.timeout ? Number(form.timeout) : null, force: form.force,
    [form.source]: form[form.source], [form.operation]: form[form.operation],
  };
  if (form.params.trim()) command.params = parameters(form.params, '固定参数');
  if (form.mode === 'cases') {
    if (form.cases.some(row => !row.trim())) throw new Error('请填写每一组参数，或删除空行。');
    command.cases = form.cases.map((row, i) => parameters(row, '第 ' + (i + 1) + ' 组参数'));
  }
  if (form.mode === 'axes') {
    const axes: NonNullable<BatchCommand['axes']> = {};
    for (const row of form.axes) {
      const name = row.name.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(name)) throw new Error('网格参数名应以字母或数字开头，可包含点、横线和下划线。');
      if (Object.hasOwn(axes, name)) throw new Error('网格参数名重复，请合并 ' + name + ' 的取值。');
      const values = json(row.values, name + ' 的取值');
      if (!Array.isArray(values) || !values.length || !values.every(scalar)) {
        throw new Error(name + ' 的取值应为非空数组，元素只能是文字、数字或布尔值。');
      }
      axes[name] = values;
    }
    command.axes = axes;
  }
  return command;
}

export function reviewSelection(plan: BatchPlan, requested?: string[]) {
  const wanted = requested ? new Set(requested) : null;
  const eligible = plan.cells.filter(c => c.eligible);
  const skipped = plan.cells.filter(c => !c.eligible);
  const only = eligible.filter(c => !wanted || wanted.has(c.key)).map(c => c.key);
  const omitted = wanted ? wanted.size - only.length : 0;
  let blocked = plan.blocked;
  if (plan.over_budget && plan.remaining != null && only.length <= plan.remaining) blocked = '';
  if (!blocked && !only.length) blocked = plan.count ? '请至少勾选一项运行。' : '本次没有可派发的运行。';
  return { only, omitted, blocked, eligible, skipped };
}
