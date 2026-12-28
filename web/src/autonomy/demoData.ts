import type {
  AutonomyCommand,
  AutonomyIndexResponse,
  AutonomyNode,
  JournalEvent,
  MemoryRecord,
  MissionSnapshot,
  StartMissionPayload,
} from './types';

import { nodesForGoal } from './lineage.ts';
import { makeBirdSvg } from './brickBird.ts';

export const birdProject = '用更少的积木搭一只稳固的小鸟';
const shapeGoal = '优化轮廓与用砖量';

export function demoGoal(search: string) {
  const params = new URLSearchParams(search);
  const base = params.get('sample') === 'science' ? 'mission-demo-sci' : 'mission-demo-bird';
  const goal = params.get('goal');
  return goal?.startsWith(base + '-') ? goal : base;
}

export function demoUrl(path: string, mid: string | null) {
  const science = mid?.startsWith('mission-demo-sci');
  const params = new URLSearchParams({sample: science ? 'science' : 'bird'});
  if (!path.split('?')[0].endsWith('/versions') && mid && mid !== (science ? 'mission-demo-sci' : 'mission-demo-bird')) params.set('goal', mid);
  return path + (path.includes('?') ? '&' : '?') + params;
}

export interface DemoBundle {
  index: AutonomyIndexResponse;
  snapshots: Record<string, MissionSnapshot>;
  memories: MemoryRecord[];
  taskContexts: Record<string, { prompt: string | null; sent: boolean; revision: string | null }>;
  lastVisitedDefaultSec: number;
}

export function demoIndex(bundle: DemoBundle, mid: string | null): AutonomyIndexResponse {
  const science = !!mid?.startsWith('mission-demo-sci');
  const missions = bundle.index.missions.filter(m=>science === m.id.startsWith('mission-demo-sci'));
  const snapshots = missions.map(m=>bundle.snapshots[m.id]);
  const events = snapshots.flatMap(s=>s.events);
  const owned = new Set(events.filter(e=>e.kind==='fork').map(e=>e.body.node));
  return {
    ...bundle.index,
    missions: missions.map(m=>({...m, version_ids:nodesForGoal(bundle.index.nodes, bundle.snapshots[m.id]).map(n=>n.id)})),
    nodes: bundle.index.nodes.filter(n=>owned.has(n.id) || (science && n.id==='sci-base')),
    leases: science ? bundle.index.leases : [],
    targets: science ? bundle.index.targets : {local:{commands:['build_bird'],evaluators:['check'],devices:[],remote:false,host:'local'}},
    project: {
      name: science ? '小样本训练' : birdProject, path:'',
      ideas:snapshots.flatMap(s=>s.ideas),
      artifacts:events.filter(e=>e.kind==='artifact'),
      scores:events.filter(e=>e.kind==='score'),
      decisions:events.filter(e=>e.kind==='decision' && bundle.snapshots[e.mission].pending.includes(e.id)),
    },
  };
}

export function createDemoBundle(): DemoBundle {
  const now = Math.floor(Date.now() / 1000);
  const h = 3600;
  const lastVisit = now - 6 * h;

  const midBird = 'mission-demo-bird';
  const midSci = 'mission-demo-sci';

  const nodes: AutonomyNode[] = [
    {
      id: 'bird-a',
      parent: null,
      contributions: {},
      title: '版本 A · 精细曲面轮廓',
      status: 'kept',
      signal: 'good',
      bet: '采用密铺阶梯砖块最大化侧面轮廓还原度',
      verdict: '轮廓评分 0.93 且连接检查通过，但用了 328 块，偏重',
      pass_criteria: '连接检查通过，轮廓评分 ≥ 0.85',
      created_at: new Date((now - 10 * h) * 1000).toISOString(),
      updated_at: new Date((now - 3 * h) * 1000).toISOString(),
      tags: ['曲面堆叠', '高轮廓'],
    },
    {
      id: 'bird-b',
      parent: null,
      contributions: {},
      title: '版本 B · 简洁三角骨架',
      status: 'kept',
      signal: 'good',
      bet: '用三角受力骨架与双插销板精简砖数，保持稳固连接',
      verdict: '仅 216 块（简洁度受偏好认可），轮廓 0.87 且连接通过',
      pass_criteria: '连接检查通过，砖数尽量接近 200',
      created_at: new Date((now - 9 * h) * 1000).toISOString(),
      updated_at: new Date((now - 2.5 * h) * 1000).toISOString(),
      tags: ['三角骨架', '低砖数'],
    },
    {
      id: 'bird-c',
      parent: 'bird-b',
      contributions: {},
      title: '版本 C · 极简轻量化尝试',
      status: 'parked',
      signal: 'bad',
      bet: '进一步削减机翼内部连接砖，冲击 150 块以内',
      verdict: '仅 140 块但左翼悬空未通过连接检查，暂搁置待改连接结构',
      pass_criteria: '无悬空件，砖数 ≤ 160',
      created_at: new Date((now - 4 * h) * 1000).toISOString(),
      updated_at: new Date((now - 1.8 * h) * 1000).toISOString(),
      tags: ['极简', '连接失败'],
    },
    {
      id: 'bird-d',
      parent: 'bird-a',
      contributions: { 'bird-b': '复用三角骨架与双插销连接方式' },
      title: '版本 D · A 轮廓 + B 连接组合',
      status: 'bet',
      signal: 'waiting',
      bet: '保留 A 的背部与头部轮廓曲线，替换内部与腿部为 B 的三角连接骨架',
      verdict: '',
      pass_criteria: '轮廓 ≥ 0.90，砖数 ≤ 240，连接通过',
      created_at: new Date((now - 0.9 * h) * 1000).toISOString(),
      updated_at: new Date((now - 0.4 * h) * 1000).toISOString(),
      tags: ['双来源组合', '排队中'],
    },
    // Scientific research acceptance nodes (separate mission)
    {
      id: 'sci-base',
      parent: null,
      contributions: {},
      title: '旧小样本基线（原方法失败）',
      status: 'dead',
      signal: 'bad',
      bet: '标准梯度更新在小样本 regime 下不稳定',
      verdict: '适用范围：仅在样本数 < 2k 且无正则时发散，保留作为历史对照',
      benchmark: 'FewShot-Bench',
      model: 'Qwen-7B',
      created_at: new Date((now - 48 * h) * 1000).toISOString(),
      updated_at: new Date((now - 40 * h) * 1000).toISOString(),
      tags: ['小样本', '历史对照'],
    },
    {
      id: 'sci-stable',
      parent: 'sci-base',
      contributions: {},
      title: '稳定训练方法复验路线',
      status: 'bet',
      signal: 'good',
      bet: '引入 EMA + 梯度裁剪后条件已变，从原失败节点重开验证',
      verdict: 'seed-1/2 复验达标；seed-3 发生 OOM 仅标为执行失败，不否定假设',
      benchmark: 'FewShot-Bench',
      model: 'Qwen-7B',
      created_at: new Date((now - 5 * h) * 1000).toISOString(),
      updated_at: new Date((now - 0.5 * h) * 1000).toISOString(),
      tags: ['复验', '稳定训练'],
    },
  ];

  const birdIdeas: JournalEvent[] = [
    { seq: 2, id: 'idea-01', mission: midBird, kind: 'idea', source: 'lead-01', created: now - 9.5 * h, body: { op: 'idea', text: '密铺阶梯砖还原背部流线轮廓', mechanism: '轮廓堆叠', prediction: '轮廓分可超 0.92，砖数偏高', probe: '2D 侧面体素投影', sources: [], replaces: null, status: 'promoted' } },
    { seq: 3, id: 'idea-02', mission: midBird, kind: 'idea', source: 'lead-01', created: now - 9.4 * h, body: { op: 'idea', text: '三角受力骨架承重双腿与躯干', mechanism: '受力路径', prediction: '砖数降到 220 左右且零悬空', probe: '最小 30 块腿部承重测试', sources: [], replaces: null, status: 'promoted' } },
    { seq: 4, id: 'idea-03', mission: midBird, kind: 'idea', source: 'agent-02', created: now - 5.2 * h, body: { op: 'idea', text: '空心肋板减重外壳', mechanism: '受力路径', prediction: '保留外观体积但减少 40 块内部填充', probe: '单侧肋板抗弯校验', sources: ['bird-a'], replaces: null, status: 'open' } },
    { seq: 5, id: 'idea-04', mission: midBird, kind: 'idea', source: 'agent-02', created: now - 5.1 * h, body: { op: 'idea', text: 'SNOT 侧向凸点平滑胸腹过渡', mechanism: '连接结构', prediction: '减少阶梯锯齿感，省 15 块坡面砖', probe: '胸腹 2x4 侧接测试', sources: ['bird-a', 'bird-b'], replaces: null, status: 'testing' } },
    { seq: 6, id: 'idea-05', mission: midBird, kind: 'idea', source: 'agent-03', created: now - 4.8 * h, body: { op: 'idea', text: '单铰链可动翅膀接口（少数意见）', mechanism: '连接结构', prediction: '可能增加关节松动风险，但允许姿态微调', probe: '单翼 18 块低成本重力测试', sources: ['bird-c'], replaces: null, status: 'open' } },
    { seq: 7, id: 'idea-06', mission: midBird, kind: 'idea', source: 'agent-03', created: now - 4.5 * h, body: { op: 'idea', text: '尾羽对称配重防止前倾', mechanism: '重心平衡', prediction: '头部加细节后重心仍落在双脚支撑面内', probe: '质心投影计算', sources: ['bird-a'], replaces: null, status: 'open' } },
    { seq: 8, id: 'idea-07', mission: midBird, kind: 'idea', source: 'agent-03', created: now - 4.2 * h, body: { op: 'idea', text: '极简 140 块羽翼骨架', mechanism: '轮廓堆叠', prediction: '砖数最低但有悬空风险', probe: '连通分量检查', sources: ['bird-b'], replaces: null, status: 'rejected' } },
    { seq: 9, id: 'idea-08', mission: midBird, kind: 'idea', source: 'agent-04', created: now - 3.6 * h, body: { op: 'idea', text: '双层互锁底座替代厚实脚踝', mechanism: '重心平衡', prediction: '降低底座厚度同时抗倾覆', probe: '15 度倾斜测试', sources: ['bird-b'], replaces: null, status: 'open' } },
  ];

  // Expand to 18 ideas across 4 mechanisms matching FRONTEND_BRIEF.md example ("18 个想法，覆盖 4 种机制")
  const extraIdeas: [string, string, string, string][] = [
    ['轮廓堆叠', '弧面光面板覆盖背部主弧线', '轮廓平滑度提升 +0.03', '局部 20 块弧面拟合'],
    ['轮廓堆叠', '分段羽片错位叠层表达尾羽', '视觉层次感更强', '尾部局部渲染对比'],
    ['轮廓堆叠', '单色高反差喙部独立模块', '不增加主躯干砖数', '头部渲染小样'],
    ['受力路径', '脊柱中心梁贯通头尾', '消除中部剪切应力', '连通图割点分析'],
    ['受力路径', '双斜撑翼根承托长翼展', '解决 C 版本翅膀悬空', '翼根 24 块小样校验'],
    ['连接结构', 'Technic 销轴快拆翅膀模块', '便于跨版本替换机翼', '双销抗扭检查'],
    ['连接结构', '倒置托架衔接腹部底板', '封闭底部缝隙', '底板卡扣校验'],
    ['连接结构', '2x2 转角板加固颈部转折', '头部不再易脱落', '颈部单点受力测试'],
    ['重心平衡', '底座偏心锚定适配前倾啄食姿态', '支持动态姿势', '支撑多边形计算'],
    ['重心平衡', '腹部配重砖块拉低质心', '减少脚掌面积 25%', '质心高度核算'],
  ];
  extraIdeas.forEach(([mech, text, pred, probe], idx) => {
    birdIdeas.push({
      seq: 10 + idx,
      id: `idea-${String(idx + 9).padStart(2, '0')}`,
      mission: midBird,
      kind: 'idea',
      source: 'lead-01',
      created: now - (3.4 - idx * 0.12) * h,
      body: {
        op: 'idea',
        text,
        mechanism: mech,
        prediction: pred,
        probe,
        sources: idx % 2 === 0 ? ['bird-a'] : ['bird-b'],
        replaces: null,
        status: idx === 4 ? 'testing' : 'open',
      },
    });
  });

  const birdEvents: JournalEvent[] = [
    {
      seq: 1,
      id: 'start-bird',
      mission: midBird,
      kind: 'start',
      source: 'human',
      created: now - 10 * h,
      body: {
        goal: shapeGoal,
        mode: 'autonomous',
        providers: ['codex', 'claude'],
        models: {},
        strategy: 'auto',
        limits: { seconds: 28800, parallel: 3, runs: 30, turns: 40, task_seconds: 900, gpus: 0, gpu_hours: null, cost_usd: null },
        ideas_only: false,
      },
    },
    ...birdIdeas,
    {
      seq: 20,
      id: 'proto-bird-v1',
      mission: midBird,
      kind: 'protocol',
      source: 'human',
      created: now - 9.8 * h,
      body: {
        op: 'protocol',
        name: '积木小鸟结构与轮廓评测 v1',
        directions: { contour: 'max', bricks: 'min' },
        dataset: '参考剪影集 v1',
        split: '3 视角',
        conditions: '要求所有砖块连通、零悬空件',
        evaluator: 'brick_check',
        thresholds: { contour: 0.8 },
        supersedes: null,
      },
    },
    {
      seq: 21,
      id: 'fork-bird-a',
      mission: midBird,
      kind: 'fork',
      source: 'lead-01',
      created: now - 9.2 * h,
      body: { op: 'fork', title: '版本 A · 精细曲面轮廓', node: 'bird-a', parent: null, contributions: {}, idea: 'idea-01', bet: '高密度曲面堆叠', criteria: '轮廓 ≥ 0.90 且连接通过', revision: null },
    },
    {
      seq: 22,
      id: 'fork-bird-b',
      mission: midBird,
      kind: 'fork',
      source: 'lead-01',
      created: now - 8.8 * h,
      body: { op: 'fork', title: '版本 B · 简洁三角骨架', node: 'bird-b', parent: null, contributions: {}, idea: 'idea-02', bet: '简洁骨架优先降砖数', criteria: '砖数 ~200 且连接通过', revision: null },
    },
    {
      seq: 23,
      id: 'art-bird-a-render',
      mission: midBird,
      kind: 'artifact',
      source: 'run-a-02',
      created: now - 3.2 * h,
      body: {
        op: 'artifact',
        run: 'run-a-02',
        path: 'renders/bird_a_side.svg',
        name: 'bird_a_side.svg',
        label: '版本 A 侧面渲染图',
        size: 1842,
        sha256: 'demo-sha-bird-a',
        node: 'bird-a',
        reference: false,
        preview_of: null,
        demo_content: makeBirdSvg('A'),
        demo_mime: 'image/svg+xml',
      },
    },
    {
      seq: 24,
      id: 'art-bird-a-bom',
      mission: midBird,
      kind: 'artifact',
      source: 'run-a-02',
      created: now - 3.15 * h,
      body: {
        op: 'artifact',
        run: 'run-a-02',
        path: 'reports/bird_a_parts.csv',
        name: 'bird_a_parts.csv',
        label: '版本 A 零件清单 (CSV)',
        size: 420,
        sha256: 'demo-sha-bird-a-csv',
        node: 'bird-a',
        reference: false,
        preview_of: null,
        demo_content: 'part_id,part_name,zone,count,connected\n3001,Brick 2x4,torso,86,pass\n3040,Slope 45 2x1,back_contour,114,pass\n3023,Plate 1x2,wings,76,pass\n3004,Brick 1x2,legs,52,pass',
        demo_mime: 'text/csv',
      },
    },
    {
      seq: 25,
      id: 'score-bird-a',
      mission: midBird,
      kind: 'score',
      source: 'run-a-02',
      created: now - 3.1 * h,
      body: {
        op: 'score',
        run: 'run-a-02',
        protocol: 'proto-bird-v1',
        values: { contour: 0.93, bricks: 328 },
        text: '连接检查通过（0 悬空件，328 块，轮廓评分 0.93）',
        evidence: ['art-bird-a-render', 'art-bird-a-bom'],
        node: 'bird-a',
        origin: 'evaluator',
        passes: true,
      },
    },
    {
      seq: 26,
      id: 'art-bird-b-render',
      mission: midBird,
      kind: 'artifact',
      source: 'run-b-01',
      created: now - 2.6 * h,
      body: {
        op: 'artifact',
        run: 'run-b-01',
        path: 'renders/bird_b_side.svg',
        name: 'bird_b_side.svg',
        label: '版本 B 侧面渲染图',
        size: 1620,
        sha256: 'demo-sha-bird-b',
        node: 'bird-b',
        reference: false,
        preview_of: null,
        demo_content: makeBirdSvg('B'),
        demo_mime: 'image/svg+xml',
      },
    },
    {
      seq: 27,
      id: 'score-bird-b',
      mission: midBird,
      kind: 'score',
      source: 'run-b-01',
      created: now - 2.5 * h,
      body: {
        op: 'score',
        run: 'run-b-01',
        protocol: 'proto-bird-v1',
        values: { contour: 0.87, bricks: 216 },
        text: '连接检查通过（0 悬空件，216 块，轮廓评分 0.87，简洁度突出）',
        evidence: ['art-bird-b-render'],
        node: 'bird-b',
        origin: 'evaluator',
        passes: true,
      },
    },
    {
      seq: 28,
      id: 'fork-bird-c',
      mission: midBird,
      kind: 'fork',
      source: 'lead-01',
      created: now - 4 * h,
      body: { op: 'fork', title: '版本 C · 极简轻量化尝试', node: 'bird-c', parent: 'bird-b', contributions: {}, idea: 'idea-07', bet: '冲击 140 块极限轻量化', criteria: '砖数 ≤ 160 且无悬空', revision: null },
    },
    {
      seq: 29,
      id: 'art-bird-c-render',
      mission: midBird,
      kind: 'artifact',
      source: 'run-c-01',
      created: now - 1.9 * h,
      body: {
        op: 'artifact',
        run: 'run-c-01',
        path: 'renders/bird_c_check.svg',
        name: 'bird_c_check.svg',
        label: '版本 C 连接检查渲染（翅膀悬空）',
        size: 1410,
        sha256: 'demo-sha-bird-c',
        node: 'bird-c',
        reference: false,
        preview_of: null,
        demo_content: makeBirdSvg('C'),
        demo_mime: 'image/svg+xml',
      },
    },
    {
      seq: 30,
      id: 'art-bird-c-log',
      mission: midBird,
      kind: 'artifact',
      source: 'run-c-01',
      created: now - 1.85 * h,
      body: {
        op: 'artifact',
        run: 'run-c-01',
        path: 'logs/connectivity_c.md',
        name: 'connectivity_c.md',
        label: '版本 C 连通性校验报告',
        size: 380,
        sha256: 'demo-sha-bird-c-log',
        node: 'bird-c',
        reference: false,
        preview_of: null,
        demo_content: '# 连接检查失败详情\n\n- 总砖数：140\n- 连通分量：2（要求为 1）\n- 异常组件：`wing_left_assembly`（18 块）在坐标 `(x=0.28, y=0.36)` 处缺少底部或侧向插销，处于**悬空状态**。\n- 建议：借鉴 `bird-b` 的双斜撑翼根或回退删减步骤。',
        demo_mime: 'text/markdown',
      },
    },
    {
      seq: 31,
      id: 'score-bird-c',
      mission: midBird,
      kind: 'score',
      source: 'run-c-01',
      created: now - 1.8 * h,
      body: {
        op: 'score',
        run: 'run-c-01',
        protocol: 'proto-bird-v1',
        values: { contour: 0.78, bricks: 140 },
        text: '左翼有 18 块积木未连接，暂时搁置。',
        evidence: ['art-bird-c-render', 'art-bird-c-log'],
        node: 'bird-c',
        origin: 'evaluator',
        passes: false,
      },
    },
    {
      seq: 32,
      id: 'fb-combine-ab',
      mission: midBird,
      kind: 'feedback',
      source: 'human',
      created: now - 1.1 * h,
      body: {
        op: 'feedback',
        kind: 'directive',
        targets: ['bird-a', 'bird-b', 'art-bird-a-render', 'art-bird-b-render'],
        text: '保留 A 的轮廓和 B 的连接方式，别动当前最佳轮廓版本 A',
        winner: null,
        location: { type: 'rect', x: 0.24, y: 0.30, width: 0.44, height: 0.36, label: '背部轮廓与腿部骨架区' },
        scope: 'branch',
      },
    },
    {
      seq: 33,
      id: 'fork-bird-d',
      mission: midBird,
      kind: 'fork',
      source: 'lead-01',
      created: now - 0.9 * h,
      body: {
        op: 'fork',
        title: '版本 D · A 轮廓 + B 连接组合',
        node: 'bird-d',
        parent: 'bird-a',
        contributions: { 'bird-b': '复用三角骨架与双插销连接方式' },
        idea: 'idea-04',
        bet: '保留 A 轮廓曲面同时采用 B 的简洁连接结构',
        criteria: '轮廓 ≥ 0.90，砖数 ≤ 240，连接通过',
        revision: null,
      },
    },
    {
      seq: 34,
      id: 'reply-combine-ab',
      mission: midBird,
      kind: 'reply',
      source: 'lead-01',
      created: now - 0.85 * h,
      body: {
        op: 'reply',
        target: 'fb-combine-ab',
        state: 'accepted',
        text: '已锁定版本 A 不作修改，新建双来源组合节点 bird-d（主父 bird-a + 贡献来源 bird-b），并排入构建任务 run-d-01 等待执行槽位。',
        results: ['fork-bird-d', 'run-d-01'],
      },
    },
    {
      seq: 35,
      id: 'dec-brick-cap',
      mission: midBird,
      kind: 'decision',
      source: 'lead-01',
      created: now - 0.6 * h,
      body: {
        op: 'decision',
        text: '保留 A 的头部曲线需要 235 块积木。要把 D 的上限放宽到 240 块吗？',
        node: 'bird-d',
        choices: ['允许 D 放宽至 240 块', '严格压回 200 块以内', '先出两版小样对照'],
        evidence: ['score-bird-a', 'score-bird-b'],
        blocking: false,
      },
    },
    {
      seq: 36,
      id: 'mem-pref-clean',
      mission: midBird,
      kind: 'memory',
      source: 'human',
      created: now - 2.2 * h,
      body: {
        op: 'memory',
        kind: 'preference',
        text: '偏好版本 B 的简洁程度，不希望为了小幅轮廓提升堆叠过多冗余内部砖块',
        evidence: ['art-bird-b-render'],
        applies: birdProject,
        node: 'bird-b',
        replaces: null,
        withdrawn: false,
        scope: 'project',
      },
    },
    {
      seq: 37,
      id: 'mem-fact-wing',
      mission: midBird,
      kind: 'memory',
      source: 'run-c-01',
      created: now - 1.75 * h,
      body: {
        op: 'memory',
        kind: 'fact',
        text: '当总砖数压到 140 块且移除翼根双斜撑时，左翼 18 块组件会出现悬空无法通过连接检查',
        evidence: ['art-bird-c-log'],
        applies: '悬臂机翼结构',
        node: 'bird-c',
        replaces: null,
        withdrawn: false,
        scope: 'project',
      },
    },
    {
      seq: 38,
      id: 'mem-hyp-snot',
      mission: midBird,
      kind: 'memory',
      source: 'agent-02',
      created: now - 1.5 * h,
      body: {
        op: 'memory',
        kind: 'hypothesis',
        text: '使用 SNOT 侧向凸点平滑胸腹曲线有望在 230 块内达到 ≥ 0.91 的轮廓评分',
        evidence: ['idea-04'],
        applies: 'bird-d 组合路线',
        node: 'bird-d',
        replaces: null,
        withdrawn: false,
        scope: 'project',
      },
    },
  ];

  const birdSnapshot: MissionSnapshot = {
    mission: {
      id: midBird,
      spec: {
        goal: shapeGoal,
        mode: 'autonomous',
        providers: ['codex', 'claude'],
        models: { codex: 'gpt-5-codex', claude: 'claude-sonnet' },
        strategy: 'auto',
        limits: { seconds: 28800, parallel: 3, runs: 30, turns: 40, task_seconds: 900, gpus: 0, gpu_hours: null, cost_usd: null },
        ideas_only: false,
      },
      state: 'active',
      created: now - 10 * h,
      changed: now - 0.4 * h,
      wake: null,
      reason: '',
      idle: 0,
    },
    tasks: [
      {
        id: 'run-a-01',
        mission: midBird,
        kind: 'run',
        state: 'done',
        request: { op: 'dispatch', kind: 'run', node: 'bird-a', command: 'build_bird', params: { seed: 1, density: 'high' }, instruction: '初次曲面堆叠构建（352 块）' },
        origin: 'lead-01',
        node: 'bird-a',
        created: now - 8.5 * h,
        started: now - 8.4 * h,
        ended: now - 8.1 * h,
        provider: null,
        session: null,
        revision: 'rev-a1',
        final_revision: 'rev-a1',
        summary: '352 块，轮廓 0.91，连接通过（后续已由 run-a-02 精简）',
        devices: [],
        usage: {},
        deadline: null,
        exit_code: 0,
      },
      {
        id: 'run-a-02',
        mission: midBird,
        kind: 'run',
        state: 'done',
        request: { op: 'dispatch', kind: 'run', node: 'bird-a', command: 'build_bird', params: { seed: 2, density: 'high' }, instruction: '优化背部阶梯曲线并做连接检查' },
        origin: 'lead-01',
        node: 'bird-a',
        created: now - 3.6 * h,
        started: now - 3.5 * h,
        ended: now - 3.1 * h,
        provider: null,
        session: null,
        revision: 'rev-a2',
        final_revision: 'rev-a2',
        summary: '328 块，轮廓评分 0.93，连接检查通过',
        devices: [],
        usage: {},
        deadline: null,
        exit_code: 0,
      },
      {
        id: 'run-b-01',
        mission: midBird,
        kind: 'run',
        state: 'done',
        request: { op: 'dispatch', kind: 'run', node: 'bird-b', command: 'build_bird', params: { seed: 7, skeleton: 'tri' }, instruction: '三角受力骨架构建与校验' },
        origin: 'lead-01',
        node: 'bird-b',
        created: now - 3.0 * h,
        started: now - 2.9 * h,
        ended: now - 2.5 * h,
        provider: null,
        session: null,
        revision: 'rev-b1',
        final_revision: 'rev-b1',
        summary: '216 块，轮廓评分 0.87，连接检查通过',
        devices: [],
        usage: {},
        deadline: null,
        exit_code: 0,
      },
      {
        id: 'run-c-01',
        mission: midBird,
        kind: 'run',
        state: 'done',
        request: { op: 'dispatch', kind: 'run', node: 'bird-c', command: 'build_bird', params: { seed: 3, target_bricks: 140 }, instruction: '极简 140 块验证' },
        origin: 'lead-01',
        node: 'bird-c',
        created: now - 2.1 * h,
        started: now - 2.0 * h,
        ended: now - 1.8 * h,
        provider: null,
        session: null,
        revision: 'rev-c1',
        final_revision: 'rev-c1',
        summary: '进程正常退出；校验结果：140 块但左翼 18 块悬空未通过连接检查',
        devices: [],
        usage: {},
        deadline: null,
        exit_code: 0,
      },
      {
        id: 'run-d-01',
        mission: midBird,
        kind: 'run',
        state: 'queued',
        request: { op: 'dispatch', kind: 'run', node: 'bird-d', command: 'build_bird', inputs: ['fb-combine-ab', 'reply-combine-ab'], instruction: '组合 A 的轮廓与 B 的三角连接骨架，输出三视图与连接校验' },
        origin: 'lead-01',
        node: 'bird-d',
        created: now - 0.8 * h,
        started: null,
        ended: null,
        provider: null,
        session: null,
        revision: null,
        final_revision: null,
        summary: '排队中：等待本地渲染与校验槽位（当前 2/3 并行槽位由独立采样任务占用）',
        devices: [],
        usage: {},
        deadline: null,
        exit_code: null,
      },
      {
        id: 'agent-snot-01',
        mission: midBird,
        kind: 'agent',
        state: 'running',
        request: { op: 'dispatch', kind: 'agent', node: 'bird-d', context: 'focused', instruction: '设计 SNOT 胸腹过渡小样，核验与 B 骨架的接口尺寸' },
        origin: 'lead-01',
        node: 'bird-d',
        created: now - 0.5 * h,
        started: now - 0.45 * h,
        ended: null,
        provider: 'codex',
        session: 'sess-demo-snot',
        revision: 'rev-a2',
        final_revision: null,
        summary: '正在生成 2x4 侧接过渡件草图（独立于待决项，正常运行中）',
        devices: [],
        usage: {},
        deadline: now + 600,
        exit_code: null,
      },
      {
        id: 'agent-probe-wing',
        mission: midBird,
        kind: 'agent',
        state: 'running',
        request: { op: 'dispatch', kind: 'agent', node: 'bird-c', context: 'fresh', instruction: '针对少数意见（单铰链翼根）做 24 块低成本重力验证' },
        origin: 'lead-01',
        node: 'bird-c',
        created: now - 0.35 * h,
        started: now - 0.3 * h,
        ended: null,
        provider: 'claude',
        session: 'sess-demo-probe',
        revision: null,
        final_revision: null,
        summary: '独立采样运行中（fresh 上下文，不读取已有判词）',
        devices: [],
        usage: {},
        deadline: now + 700,
        exit_code: null,
      },
    ],
    events: birdEvents,
    pending: ['dec-brick-cap'],
    memory: birdEvents.filter((e) => e.kind === 'memory') as MissionSnapshot['memory'],
    ideas: birdIdeas as MissionSnapshot['ideas'],
    mechanisms: { 轮廓堆叠: 5, 受力路径: 4, 连接结构: 5, 重心平衡: 4 },
    usage: {
      gpu_seconds: 0,
      elapsed: 10 * h,
      reported_usd: null,
      tasks: { done: 4, queued: 1, running: 2 },
    },
    comparisons: {
      'proto-bird-v1': {
        directions: { contour: 'max', bricks: 'min' },
        fronts: {
          evaluator: ['score-bird-a', 'score-bird-b'],
        },
      },
    },
  };

  // Second mission: Scientific Research OOM + Re-open + Remote Unknown reconciliation showcase
  const sciEvents: JournalEvent[] = [
    {
      seq: 101,
      id: 'start-sci',
      mission: midSci,
      kind: 'start',
      source: 'human',
      created: now - 5 * h,
      body: {
        goal: '复验小样本训练的稳定性',
        mode: 'assisted',
        providers: ['codex'],
        models: {},
        strategy: '优先复验旧假设，保留原适用范围',
        limits: { seconds: 14400, parallel: 2, runs: 12, turns: 16, task_seconds: 1800, gpus: 2, gpu_hours: 8, cost_usd: null },
        ideas_only: false,
      },
    },
    {
      seq: 102,
      id: 'proto-sci-v2',
      mission: midSci,
      kind: 'protocol',
      source: 'human',
      created: now - 4.9 * h,
      body: {
        op: 'protocol',
        name: 'FewShot-Bench 清理后协议 v2',
        directions: { acc: 'max', variance: 'min' },
        dataset: 'FewShot-Bench',
        split: 'test-clean',
        conditions: '固定 3 seed，已剔除泄漏样本，与旧协议分开展示',
        evaluator: 'eval_fewshot',
        thresholds: { acc: 0.72 },
        supersedes: null,
      },
    },
    {
      seq: 103,
      id: 'fork-sci-stable',
      mission: midSci,
      kind: 'fork',
      source: 'human',
      created: now - 4.8 * h,
      body: { op: 'fork', title: '稳定训练方法复验路线', node: 'sci-stable', parent: 'sci-base', contributions: {}, idea: null, bet: 'EMA + 梯度裁剪改变原失败条件', criteria: 'acc ≥ 0.75 且 3 seed 方差 < 0.02', revision: null },
    },
    {
      seq: 104,
      id: 'score-sci-s1',
      mission: midSci,
      kind: 'score',
      source: 'run-sci-s1',
      created: now - 2.2 * h,
      body: {
        op: 'score',
        run: 'run-sci-s1',
        protocol: 'proto-sci-v2',
        values: { acc: 0.784, variance: 0.011 },
        text: 'seed 1/2 收敛稳定，超越原小样本失败基线（旧适用边界保留）',
        evidence: [],
        node: 'sci-stable',
        origin: 'evaluator',
        passes: true,
      },
    },
    {
      seq: 105,
      id: 'mem-sci-scope',
      mission: midSci,
      kind: 'memory',
      source: 'human',
      created: now - 2.0 * h,
      body: {
        op: 'memory',
        kind: 'conclusion',
        text: '原方法在无 EMA 条件下小样本发散的旧结论仍成立，新结果仅在启用 EMA+clip 后生效',
        evidence: ['score-sci-s1'],
        applies: 'FewShot-Bench < 2k 样本',
        node: 'sci-stable',
        replaces: null,
        withdrawn: false,
        scope: 'project',
      },
    },
  ];

  const sciSnapshot: MissionSnapshot = {
    mission: {
      id: midSci,
      spec: {
        goal: '复验小样本训练的稳定性',
        mode: 'assisted',
        providers: ['codex'],
        models: {},
        strategy: '优先复验旧假设，保留原适用范围',
        limits: { seconds: 14400, parallel: 2, runs: 12, turns: 16, task_seconds: 1800, gpus: 2, gpu_hours: 8, cost_usd: null },
        ideas_only: false,
      },
      state: 'active',
      created: now - 5 * h,
      changed: now - 0.5 * h,
      wake: null,
      reason: '',
      idle: 0,
    },
    tasks: [
      {
        id: 'run-sci-s1',
        mission: midSci,
        kind: 'run',
        state: 'done',
        request: { op: 'dispatch', kind: 'run', node: 'sci-stable', command: 'train', target: 'demo-gpu', gpus: 1, params: { seed: 1, ema: true } },
        origin: 'human',
        node: 'sci-stable',
        created: now - 4.5 * h,
        started: now - 4.4 * h,
        ended: now - 2.2 * h,
        provider: null,
        session: null,
        revision: 'rev-s1',
        final_revision: 'rev-s1',
        summary: 'seed 1 完成：acc=0.784, variance=0.011',
        devices: ['gpu0'],
        usage: {gpu_hourly_usd:1.8},
        deadline: null,
        exit_code: 0,
      },
      {
        id: 'run-sci-s3-oom',
        mission: midSci,
        kind: 'run',
        state: 'failed',
        request: { op: 'dispatch', kind: 'run', node: 'sci-stable', command: 'train', target: 'demo-gpu', gpus: 1, params: { seed: 3, batch_size: 64 } },
        origin: 'human',
        node: 'sci-stable',
        created: now - 1.6 * h,
        started: now - 1.5 * h,
        ended: now - 1.3 * h,
        provider: null,
        session: null,
        revision: 'rev-s1',
        final_revision: null,
        summary: 'CUDA Out of Memory (batch_size=64) — 仅记为执行失败，未证伪假设，建议减半 batch 重跑',
        devices: ['gpu1'],
        usage: {gpu_hourly_usd:1.8},
        deadline: null,
        exit_code: 137,
      },
      {
        id: 'run-sci-remote-chk',
        mission: midSci,
        kind: 'run',
        state: 'unknown',
        request: { op: 'dispatch', kind: 'run', node: 'sci-stable', command: 'train', target: 'demo-gpu', gpus: 1, params: { seed: 4, batch_size: 32 } },
        origin: 'human',
        node: 'sci-stable',
        created: now - 1.0 * h,
        started: now - 0.9 * h,
        ended: null,
        provider: null,
        session: null,
        revision: 'rev-s1',
        final_revision: null,
        summary: 'SSH 心跳超时，远端 gpu1 作业状态未确认（不可视为已停止，请用本地 CLI 核查后再对账）',
        devices: ['gpu1'],
        usage: {gpu_hourly_usd:1.8},
        deadline: null,
        exit_code: null,
      },
    ],
    events: sciEvents,
    pending: [],
    memory: sciEvents.filter((e) => e.kind === 'memory') as MissionSnapshot['memory'],
    ideas: [],
    mechanisms: {},
    usage: {
      gpu_seconds: 11880,
      elapsed: 5 * h,
      reported_usd: null,
      tasks: { done: 1, failed: 1, unknown: 1 },
    },
    comparisons: {
      'proto-sci-v2': {
        directions: { acc: 'max', variance: 'min' },
        fronts: { evaluator: ['score-sci-s1'] },
      },
    },
  };

  // Each objective has its own journal and branches, even when the versions share a letter.
  const moreGoals = [
    {
      key: 'balance', goal: '提升站立稳定性', criteria: '在 15° 斜面上保持直立',
      designs: [
        ['加宽脚掌', '脚掌增加两排支撑，倾斜 12° 后前倾。'],
        ['尾部配重', '将两块积木移至尾部，倾斜 16° 时仍能站稳。'],
      ],
    },
    {
      key: 'assembly', goal: '简化拼装步骤', criteria: '不超过 30 步，接头可直接安装',
      designs: [
        ['分体拼装', '分开搭建翅膀与躯干，合计 36 步。'],
        ['左右对称拼装', '两侧机翼共用相同的拼装顺序，合计 28 步。'],
      ],
    },
  ].map(({ key, goal, criteria, designs }, i): MissionSnapshot => {
    const id = midBird + '-' + key;
    const created = now - (4 - i) * h;
    const spec = { ...birdSnapshot.mission.spec, goal, mode: 'assisted' as const };
    const events: JournalEvent[] = [{ id: 'start-' + key, mission: id, created, seq: 1, kind: 'start', source: 'human', body: spec }];
    designs.forEach(([label, verdict], n) => {
      const node = 'bird-' + key + '-' + n;
      const title = '版本 ' + (n ? 'B' : 'A') + ' · ' + label;
      const at = created + (n+1)*600;
      const status = n ? 'kept' : 'parked';
      const parent = n ? 'bird-' + key + '-0' : null;
      nodes.push({ id: node, title, parent, contributions: {}, status, bet: label, verdict, pass_criteria: criteria,
        created_at: new Date(at*1000).toISOString(), updated_at: new Date((at+300)*1000).toISOString(), tags: [] });
      events.push(
        {id: 'fork-' + node, seq: 2+n*2, mission: id, created: at, kind:'fork', source:'human',
          body:{op:'fork',node,title,parent,contributions:{},bet:label,criteria}},
        {id: 'verdict-' + node, seq: 3+n*2, mission: id, created: at+300, kind:'verdict', source:'human',
          body:{op:'verdict',node,status,reason:verdict,evidence:[]}},
      );
    });
    return {
      mission: {id, spec, created, changed: created+1500, state:'completed', reason: criteria, wake:null, idle:0},
      events, tasks:[], pending:[], memory:[], ideas:[], mechanisms:{}, comparisons:{},
      usage:{elapsed:1500,gpu_seconds:0,reported_usd:null,tasks:{}},
    };
  });

  return {
    index: {
      missions: [birdSnapshot.mission, ...moreGoals.map(s => s.mission), sciSnapshot.mission],
      providers: ['codex', 'claude', 'agy'],
      targets: { 'demo-gpu': {commands: ['train'], evaluators: ['check'], devices: ['gpu0','gpu1'], remote: true, host:'demo-gpu', hourly_rate:1.8} },
      leases: [{host:'demo-gpu',device:'gpu1',project:'示例',task:'run-sci-remote-chk',started:now-h}],
      nodes,
    },
    snapshots: {
      [midBird]: birdSnapshot,
      ...Object.fromEntries(moreGoals.map(s=>[s.mission.id,s])),
      [midSci]: sciSnapshot,
    },
    memories: [
      { id: 'mem-pref-clean', kind: 'preference', text: '偏好版本 B 的简洁程度，不希望为了小幅轮廓提升堆叠过多冗余内部砖块', evidence: ['art-bird-b-render'], applies: birdProject, node: 'bird-b', replaces: null, withdrawn: false, scope: 'project', source: 'human' },
      { id: 'mem-fact-wing', kind: 'fact', text: '当总砖数压到 140 块且移除翼根双斜撑时，左翼 18 块组件会出现悬空无法通过连接检查', evidence: ['art-bird-c-log'], applies: '悬臂机翼结构', node: 'bird-c', replaces: null, withdrawn: false, scope: 'project', source: 'run-c-01' },
      { id: 'mem-hyp-snot', kind: 'hypothesis', text: '使用 SNOT 侧向凸点平滑胸腹曲线有望在 230 块内达到 ≥ 0.91 的轮廓评分', evidence: ['idea-04'], applies: 'bird-d 组合路线', node: 'bird-d', replaces: null, withdrawn: false, scope: 'project', source: 'agent-02' },
      { id: 'mem-sci-scope', kind: 'conclusion', text: '原方法在无 EMA 条件下小样本发散的旧结论仍成立，新结果仅在启用 EMA+clip 后生效', evidence: ['score-sci-s1'], applies: 'FewShot-Bench < 2k 样本', node: 'sci-stable', replaces: null, withdrawn: false, scope: 'project', source: 'human' },
    ],
    taskContexts: {
      'agent-snot-01': {
        sent: true,
        revision: 'rev-a2',
        prompt:
          '# Mission Goal\n' + shapeGoal + '\n\n# Context Mode: focused\nNode: bird-d (parent: bird-a, contribution: bird-b)\n\n# Human Directive\n保留 A 的轮廓和 B 的连接方式，别动当前最佳轮廓版本 A\n\n# Task\n设计 SNOT 胸腹过渡小样，核验与 B 骨架的接口尺寸。',
      },
      'agent-probe-wing': {
        sent: true,
        revision: null,
        prompt:
          '# Mission Goal\n' + shapeGoal + '\n\n# Context Mode: fresh (已隐藏历史判词与评分)\n# Task\n针对少数意见（单铰链翼根）做 24 块低成本重力验证，给出可证伪的承重判断。',
      },
      'run-d-01': {
        sent: false,
        revision: null,
        prompt: null,
      },
    },
    lastVisitedDefaultSec: lastVisit,
  };
}

/**
 * Local in-memory demo action executor (explicitly tagged as local demo simulation — never fakes background execution).
 */
export function applyDemoAction(
  bundle: DemoBundle,
  mid: string,
  cmd: AutonomyCommand,
): { next: DemoBundle; id: string } {
  const snap = bundle.snapshots[mid];
  if (!snap) throw new Error('未知演示探索');
  const now = Math.floor(Date.now() / 1000);
  const nextSeq = Math.max(0, ...snap.events.map((e) => e.seq)) + 1;
  const id = `${cmd.op}-demo-${Date.now().toString(36).slice(-5)}`;

  const nextEvents = [...snap.events];
  const nextTasks = [...snap.tasks];
  const nextNodes = [...bundle.index.nodes];
  const nextPending = new Set(snap.pending);
  let nextMission = { ...snap.mission, changed: now };

  const pushEvent = (kind: string, body: Record<string, unknown>, evId = id) => {
    nextEvents.push({
      seq: nextEvents.length ? nextEvents[nextEvents.length - 1].seq + 1 : nextSeq,
      id: evId,
      mission: mid,
      kind,
      source: 'human',
      created: now,
      body,
    });
  };

  if (cmd.op === 'lead') {
    pushEvent('lead', { ...cmd });
  } else if (cmd.op === 'protocol') {
    pushEvent('protocol', {directions: {}, thresholds:{}, ...cmd});
  } else if (cmd.op === 'sample' || cmd.op === 'handoff') {
    const count = cmd.op === 'sample' ? (cmd.count ?? 3) : 1;
    const old = cmd.op === 'handoff' ? nextTasks.find(t => t.id === cmd.task) : null;
    const members = Array.from({length:count}, (_,i) => {
      const providers = cmd.op === 'sample' ? cmd.providers?.length ? cmd.providers : nextMission.spec.providers : [cmd.provider];
      const perspective = cmd.op === 'sample' && cmd.perspectives?.length ? cmd.perspectives[i%cmd.perspectives.length] : '';
      const task = id+'-'+i;
      nextTasks.push({id:task, mission:mid, kind:'agent', state:'queued', request:{...cmd, perspective}, origin:'human',
        node:cmd.op==='sample' ? cmd.node??null : old?.node??null, created:now, started:null,ended:null,
        provider:providers[i%providers.length]??null,session:null,revision:null,final_revision:null,summary:'示例任务，未调用模型',devices:[],usage:{},deadline:null,exit_code:null});
      return {task,perspective};
    });
    pushEvent(cmd.op,cmd.op==='sample'?{...cmd,members}:{...cmd,previous:cmd.task,task:members[0].task});
  } else if (cmd.op === 'feedback') {
    pushEvent('feedback', {
      op: 'feedback',
      kind: cmd.kind,
      targets: cmd.targets,
      text: cmd.text || '',
      winner: cmd.winner ?? null,
      location: cmd.location ?? {},
      scope: cmd.scope ?? 'once',
    });
    nextPending.add(id);
  } else if (cmd.op === 'reply') {
    pushEvent('reply', {
      op: 'reply',
      target: cmd.target,
      text: cmd.text,
      state: cmd.state,
      results: cmd.results ?? [],
    });
    if (['accepted', 'deferred', 'done', 'resolved'].includes(cmd.state)) {
      nextPending.delete(cmd.target);
    }
  } else if (cmd.op === 'idea') {
    pushEvent('idea', {
      op: 'idea',
      text: cmd.text,
      mechanism: cmd.mechanism || '未分类',
      prediction: cmd.prediction || '',
      probe: cmd.probe || '',
      sources: cmd.sources ?? [],
      replaces: cmd.replaces ?? null,
      status: cmd.status ?? 'open',
    });
  } else if (cmd.op === 'fork') {
    if (nextNodes.some((n) => n.id === cmd.node)) {
      throw new Error(`节点 ${cmd.node} 已存在`);
    }
    nextNodes.push({
      id: cmd.node,
      parent: cmd.parent ?? null,
      contributions: cmd.contributions ?? {},
      title: cmd.title,
      status: 'bet',
      signal: 'waiting',
      bet: cmd.bet || '',
      pass_criteria: cmd.criteria || '',
      created_at: new Date(now * 1000).toISOString(),
      updated_at: new Date(now * 1000).toISOString(),
    });
    pushEvent('fork', {
      op: 'fork',
      title: cmd.title,
      node: cmd.node,
      parent: cmd.parent ?? null,
      contributions: cmd.contributions ?? {},
      idea: cmd.idea ?? null,
      bet: cmd.bet || '',
      criteria: cmd.criteria || '',
      revision: cmd.revision ?? null,
    });
  } else if (cmd.op === 'memory') {
    pushEvent('memory', {
      op: 'memory',
      kind: cmd.kind,
      text: cmd.text,
      evidence: cmd.evidence ?? [],
      applies: cmd.applies || '',
      node: cmd.node ?? null,
      replaces: cmd.replaces ?? null,
      withdrawn: cmd.withdrawn ?? false,
      scope: cmd.scope ?? 'project',
    });
  } else if (cmd.op === 'message') {
    pushEvent('message', {
      op: 'message',
      text: cmd.text,
      targets: cmd.targets ?? [],
      evidence: cmd.evidence ?? [],
    });
  } else if (cmd.op === 'decision') {
    pushEvent('decision', {
      op: 'decision',
      text: cmd.text,
      node: cmd.node ?? null,
      choices: cmd.choices ?? [],
      evidence: cmd.evidence ?? [],
      blocking: cmd.blocking ?? false,
    });
    nextPending.add(id);
  } else if (cmd.op === 'verdict') {
    pushEvent('verdict', {
      op: 'verdict',
      node: cmd.node,
      status: cmd.status,
      reason: cmd.reason,
      evidence: cmd.evidence,
    });
    const idx = nextNodes.findIndex((n) => n.id === cmd.node);
    if (idx >= 0) {
      nextNodes[idx] = { ...nextNodes[idx], status: cmd.status, verdict: cmd.reason };
    }
  } else if (cmd.op === 'change') {
    nextMission = {
      ...nextMission,
      spec: {
        ...nextMission.spec,
        goal: cmd.goal ?? nextMission.spec.goal,
        scope: cmd.scope ?? nextMission.spec.scope,
        strategy: cmd.strategy ?? nextMission.spec.strategy,
        mode: cmd.mode ?? nextMission.spec.mode,
        limits: cmd.limits ? { ...nextMission.spec.limits, ...cmd.limits } : nextMission.spec.limits,
        providers: cmd.providers ?? nextMission.spec.providers,
        models: cmd.models ?? nextMission.spec.models,
        efforts: cmd.efforts ?? nextMission.spec.efforts,
        subagent: cmd.subagent ?? nextMission.spec.subagent,
      },
    };
    pushEvent('change', cmd as unknown as Record<string, unknown>);
  } else if (cmd.op === 'control') {
    const scoped = Boolean(cmd.node || cmd.task);
    if (cmd.action === 'reconcile' && cmd.task) {
      for (let i = 0; i < nextTasks.length; i++) {
        if (nextTasks[i].id === cmd.task && nextTasks[i].state === 'unknown') {
          nextTasks[i] = { ...nextTasks[i], state: 'interrupted', ended: now, summary: cmd.note || '人工核实已中断' };
        }
      }
      pushEvent('reconciled', cmd as unknown as Record<string, unknown>);
    } else if (scoped) {
      for (let i = 0; i < nextTasks.length; i++) {
        const t = nextTasks[i];
        const match = cmd.task ? t.id === cmd.task : t.node === cmd.node;
        if (!match) continue;
        if (cmd.action === 'pause' && t.state === 'queued') nextTasks[i] = { ...t, state: 'held' };
        if (cmd.action === 'resume' && t.state === 'held') nextTasks[i] = { ...t, state: 'queued' };
        if (cmd.action === 'stop' || cmd.action === 'emergency') {
          if (t.state === 'queued' || t.state === 'held') nextTasks[i] = { ...t, state: 'cancelled', ended: now };
          else if (['running', 'starting', 'stopping'].includes(t.state)) {
            nextTasks[i] = { ...t, state: cmd.action === 'emergency' ? 'killing' : 'stopping' };
          }
        }
      }
      pushEvent('control', cmd as unknown as Record<string, unknown>);
    } else {
      const stateMap: Record<string, MissionSnapshot['mission']['state']> = {
        pause: 'paused',
        resume: 'active',
        drain: 'draining',
        stop: 'stopping',
        emergency: 'stopping',
        finish: 'finishing',
      };
      if (stateMap[cmd.action]) {
        nextMission = { ...nextMission, state: stateMap[cmd.action], reason: cmd.note || cmd.action };
      }
      if (cmd.action === 'stop' || cmd.action === 'emergency') {
        for (let i = 0; i < nextTasks.length; i++) {
          const t = nextTasks[i];
          if (t.state === 'queued' || t.state === 'held') nextTasks[i] = { ...t, state: 'cancelled', ended: now };
          else if (['running', 'starting', 'stopping'].includes(t.state)) {
            nextTasks[i] = { ...t, state: cmd.action === 'emergency' ? 'killing' : 'stopping' };
          }
        }
      }
      pushEvent('state', { state: nextMission.state, reason: nextMission.reason });
    }
  } else if (cmd.op === 'dispatch') {
    const taskId = `${cmd.kind}-demo-${Date.now().toString(36).slice(-4)}`;
    nextTasks.push({
      id: taskId,
      mission: mid,
      kind: cmd.kind,
      state: 'queued',
      request: cmd as unknown as Record<string, unknown>,
      origin: 'human',
      node: cmd.node ?? null,
      created: now,
      started: null,
      ended: null,
      provider: cmd.provider ?? null,
      session: null,
      revision: null,
      final_revision: null,
      summary: '示例任务，未执行',
      devices: [],
      usage: {},
      deadline: null,
      exit_code: null,
    });
    pushEvent('queued', { task: taskId, node: cmd.node ?? null, kind: cmd.kind }, taskId);
    return {
      id: taskId,
      next: rebuildDemoSnapshot(bundle, mid, nextMission, nextTasks, nextEvents, nextNodes, nextPending),
    };
  }

  return {
    id,
    next: rebuildDemoSnapshot(bundle, mid, nextMission, nextTasks, nextEvents, nextNodes, nextPending),
  };
}

export function createDemoMission(bundle: DemoBundle, spec: StartMissionPayload, science = false): { next: DemoBundle; id: string } {
  const now = Math.floor(Date.now() / 1000);
  const id = `mission-demo-${science?'sci':'bird'}-${Date.now().toString(36).slice(-5)}`;
  const mission: MissionSnapshot['mission'] = {
    id,
    spec: {
      goal: spec.goal,
      scope: spec.scope,
      mode: spec.mode,
      providers: spec.providers,
      efforts: spec.efforts,
      subagent: spec.subagent,
      models: spec.models ?? {},
      strategy: spec.strategy || 'auto',
      limits: spec.limits,
      ideas_only: Boolean(spec.ideas_only),
    },
    state: spec.draft ? 'draft' : 'active',
    created: now,
    changed: now,
    wake: null,
    reason: '',
    idle: 0,
  };
  const snap: MissionSnapshot = {
    mission,
    tasks: [],
    events: [
      {
        seq: 1,
        id: `start-${id}`,
        mission: id,
        kind: spec.draft ? 'draft' : 'start',
        source: 'human',
        created: now,
        body: mission.spec as unknown as Record<string, unknown>,
      },
    ],
    pending: [],
    memory: [],
    ideas: [],
    mechanisms: {},
    usage: { gpu_seconds: 0, elapsed: 0, reported_usd: null, tasks: {} },
    comparisons: {},
  };
  return {
    id,
    next: {
      ...bundle,
      index: {
        ...bundle.index,
        missions: [mission, ...bundle.index.missions],
      },
      snapshots: {
        ...bundle.snapshots,
        [id]: snap,
      },
    },
  };
}

function rebuildDemoSnapshot(
  bundle: DemoBundle,
  mid: string,
  mission: MissionSnapshot['mission'],
  tasks: MissionSnapshot['tasks'],
  events: JournalEvent[],
  nodes: AutonomyNode[],
  pending: Set<string>,
): DemoBundle {
  const activeOf = (kind: string) => {
    const entries = events.filter((e) => e.kind === kind);
    const replaced = new Set(entries.map((e) => (e.body as Record<string, unknown>).replaces).filter(Boolean));
    return entries.filter((e) => !replaced.has(e.id) && !(e.body as Record<string, unknown>).withdrawn);
  };
  const ideas = activeOf('idea') as MissionSnapshot['ideas'];
  const memory = activeOf('memory') as MissionSnapshot['memory'];
  const mechanisms: Record<string, number> = {};
  for (const i of ideas) {
    const k = i.body.mechanism || '未分类';
    mechanisms[k] = (mechanisms[k] || 0) + 1;
  }
  const taskCounts: Record<string, number> = {};
  for (const t of tasks) taskCounts[t.state] = (taskCounts[t.state] || 0) + 1;

  const updatedSnap: MissionSnapshot = {
    ...bundle.snapshots[mid],
    mission,
    tasks,
    events,
    pending: Array.from(pending),
    memory,
    ideas,
    mechanisms,
    usage: {
      ...bundle.snapshots[mid].usage,
      tasks: taskCounts,
    },
  };

  return {
    ...bundle,
    index: {
      ...bundle.index,
      nodes,
      missions: bundle.index.missions.map((m) => (m.id === mid ? mission : m)),
    },
    snapshots: {
      ...bundle.snapshots,
      [mid]: updatedSnap,
    },
    memories: memory.map((m) => ({
      id: m.id,
      ...m.body,
      source: m.source,
    })),
  };
}
