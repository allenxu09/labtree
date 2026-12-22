import { useEffect, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, Play, RefreshCw, Settings, X } from 'lucide-react';
import { fetchConfig, fetchDoctor, saveConfig, testGpuProbe } from '../api';
import type { DisplayTimezone, UserPrefs } from '../lib/prefs';
import { cn } from '../lib/utils';
import type { AutoSyncMode, DoctorResponse, GpuTestResponse } from '../types';
import { Button } from './ui/button';

interface SettingsModalProps {
  prefs: UserPrefs;
  onChangePrefs: (next: UserPrefs) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

type SettingsTab = 'gpu' | 'display' | 'project' | 'doctor';

const POLL_PRESETS = [5, 10, 15, 30, 60];
const SYNC_INTERVAL_PRESETS = [
  { sec: 60, label: '1 分钟' },
  { sec: 120, label: '2 分钟' },
  { sec: 180, label: '3 分钟' },
  { sec: 300, label: '5 分钟' },
];
const WINDOW_PRESETS: (5 | 10 | 30 | 60)[] = [5, 10, 30, 60];

export function SettingsModal({ prefs, onChangePrefs, onClose, onSaved }: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>('gpu');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [configPath, setConfigPath] = useState('');

  // Project & Paper fields
  const [name, setName] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [paperRepo, setPaperRepo] = useState('');
  const [figuresDir, setFiguresDir] = useState('');
  const [oursPatterns, setOursPatterns] = useState('');

  // GPU & Sync fields
  const [gpuLabel, setGpuLabel] = useState('GPU');
  const [gpuCmd, setGpuCmd] = useState('');
  const [rsyncCmd, setRsyncCmd] = useState('');
  const [intervalSec, setIntervalSec] = useState(10);
  const [timeoutSec, setTimeoutSec] = useState(12);
  const [autoSyncMode, setAutoSyncMode] = useState<AutoSyncMode>('event_and_periodic');
  const [autoSyncIntervalSec, setAutoSyncIntervalSec] = useState(120);
  const [autoSyncCooldownSec, setAutoSyncCooldownSec] = useState(45);

  // Probe test & Doctor
  const [testingProbe, setTestingProbe] = useState(false);
  const [probeResult, setProbeResult] = useState<GpuTestResponse | null>(null);
  const [doctor, setDoctor] = useState<DoctorResponse | null>(null);
  const [doctorLoading, setDoctorLoading] = useState(false);

  // Raw YAML
  const [rawYaml, setRawYaml] = useState('');

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const data = await fetchConfig();
      const c = data.config;
      setConfigPath(data.path);
      setName(c.name || '');
      setSubtitle(c.subtitle || '');
      setPaperRepo(c.paper_repo || '');
      setFiguresDir(c.figures_dir || '');
      setOursPatterns((c.ours_patterns || []).join(', '));
      setGpuLabel(c.gpu_probe?.label || 'GPU');
      setGpuCmd(c.gpu_probe?.command || '');
      setRsyncCmd(c.gpu_probe?.rsync_command || '');
      setIntervalSec(c.gpu_probe?.interval_seconds || 10);
      setTimeoutSec(c.gpu_probe?.timeout_seconds || 12);
      const effMode: AutoSyncMode =
        c.gpu_probe?.auto_sync === false
          ? 'off'
          : c.gpu_probe?.auto_sync_mode || 'event_and_periodic';
      setAutoSyncMode(effMode);
      setAutoSyncIntervalSec(c.gpu_probe?.auto_sync_interval_seconds || 120);
      setAutoSyncCooldownSec(c.gpu_probe?.auto_sync_cooldown_seconds || 45);
      setRawYaml(data.raw_yaml || '');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const runDoctor = async () => {
    setDoctorLoading(true);
    try {
      setDoctor(await fetchDoctor());
    } finally {
      setDoctorLoading(false);
    }
  };

  useEffect(() => {
    load();
    runDoctor();
  }, []);

  const handleTestProbe = async () => {
    setTestingProbe(true);
    setProbeResult(null);
    try {
      setProbeResult(await testGpuProbe(gpuCmd, timeoutSec));
    } catch (e) {
      setProbeResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setTestingProbe(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab === 'display') {
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 1600);
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      if (tab === 'doctor') {
        await saveConfig({ raw_yaml: rawYaml });
      } else if (tab === 'project') {
        await saveConfig({
          name,
          subtitle,
          paper_repo: paperRepo,
          figures_dir: figuresDir,
          ours_patterns: oursPatterns
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        });
      } else {
        await saveConfig({
          gpu_probe:
            gpuCmd.trim() || rsyncCmd.trim()
              ? {
                  label: gpuLabel.trim() || 'GPU',
                  command: gpuCmd.trim(),
                  rsync_command: rsyncCmd.trim(),
                  interval_seconds: Math.max(5, Number(intervalSec) || 10),
                  timeout_seconds: Math.max(3, Number(timeoutSec) || 12),
                  auto_sync: autoSyncMode !== 'off',
                  auto_sync_mode: autoSyncMode,
                  auto_sync_interval_seconds: Math.max(30, Number(autoSyncIntervalSec) || 120),
                  auto_sync_cooldown_seconds: Math.max(15, Number(autoSyncCooldownSec) || 45),
                }
              : null,
        });
      }
      await load();
      await runDoctor();
      await onSaved();
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 1800);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const updatePref = <K extends keyof UserPrefs>(key: K, val: UserPrefs[K]) => {
    onChangePrefs({ ...prefs, [key]: val });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-xl border border-[#E5E8EB] bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#F0F2F5] px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <Settings className="h-4 w-4 text-[#555555] shrink-0" />
            <h3 className="text-[15px] font-semibold text-[#111827]">设置</h3>
            {configPath && (
              <span className="hidden sm:inline font-mono text-[11.5px] text-[#9CA3AF] truncate">
                {configPath.replace(/^\/Users\/[^/]+/, '~')}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#374151] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-5 border-b border-[#F0F2F5] px-5 text-[13.5px] overflow-x-auto">
          {(
            [
              ['gpu', '监控与同步'],
              ['display', '视图偏好'],
              ['project', '项目与论文'],
              ['doctor', '体检与 YAML'],
            ] as [SettingsTab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setErr(null);
                setTab(k);
              }}
              className={cn(
                'relative py-2.5 whitespace-nowrap transition-colors cursor-pointer',
                tab === k
                  ? 'font-semibold text-[#111827] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#1C74DD]'
                  : 'text-[#6B7280] hover:text-[#111827]',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-[13.5px]">
            {loading ? (
              <div className="py-12 text-center text-[#9CA3AF]">加载配置…</div>
            ) : tab === 'gpu' ? (
              <>
                {/* Polling frequency quick selector */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[12.5px] font-medium text-[#555555]">GPU 轮询频率</label>
                    <span className="text-[12px] text-[#8C939D] tabular-nums">当前每 {intervalSec} 秒采样一次</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {POLL_PRESETS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setIntervalSec(sec)}
                        className={cn(
                          'rounded-md border px-3 py-1 text-[12.5px] font-medium tabular-nums transition cursor-pointer',
                          intervalSec === sec
                            ? 'border-[#111827] bg-[#111827] text-white'
                            : 'border-[#E5E8EB] bg-white text-[#374151] hover:bg-[#F9FAFB]',
                        )}
                      >
                        {sec}s
                      </button>
                    ))}
                    <input
                      type="number"
                      min={5}
                      max={300}
                      value={intervalSec}
                      onChange={(e) => setIntervalSec(Number(e.target.value))}
                      className="h-7 w-20 rounded-md border border-[#E5E8EB] px-2 text-[12.5px] tabular-nums text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                      title="自定义秒数"
                    />
                  </div>
                </div>

                {/* 3-mode Auto-Sync */}
                <div className="space-y-2">
                  <label className="block text-[12.5px] font-medium text-[#555555]">
                    远端 raw 数据自动拉取策略（`rsync`）
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ['off', '关闭', '仅手动点 Sync 或终端 labtree sync'],
                        ['event', '仅事件触发', '新 eval / Wave 完成 / 切换任务时拉取'],
                        ['event_and_periodic', '事件 + 训练期定时', '事件实时拉 + 跑任务期间定时补拉曲线'],
                      ] as [AutoSyncMode, string, string][]
                    ).map(([m, title, desc]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setAutoSyncMode(m)}
                        className={cn(
                          'rounded-lg border p-2.5 text-left transition cursor-pointer',
                          autoSyncMode === m
                            ? 'border-[#1C74DD] bg-[#F0F7FF]'
                            : 'border-[#E5E8EB] bg-white hover:bg-[#FAFAFB]',
                        )}
                      >
                        <div className="text-[13px] font-semibold text-[#111827]">{title}</div>
                        <div className="mt-0.5 text-[11.5px] leading-snug text-[#6B7280]">{desc}</div>
                      </button>
                    ))}
                  </div>

                  {autoSyncMode === 'event_and_periodic' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E8EB] bg-[#FAFAFB] px-3 py-2">
                      <span className="text-[12.5px] text-[#555555]">训练期定时拉取间隔（空闲自动暂停）</span>
                      <div className="flex items-center gap-1.5">
                        {SYNC_INTERVAL_PRESETS.map((p) => (
                          <button
                            key={p.sec}
                            type="button"
                            onClick={() => setAutoSyncIntervalSec(p.sec)}
                            className={cn(
                              'rounded border px-2.5 py-0.5 text-[12px] font-medium transition cursor-pointer',
                              autoSyncIntervalSec === p.sec
                                ? 'border-[#1C74DD] bg-[#1C74DD] text-white'
                                : 'border-[#E5E8EB] bg-white text-[#374151] hover:bg-[#F3F4F6]',
                            )}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Label, timeout, cooldown */}
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[12px] font-medium text-[#555555]">GPU 标签</label>
                    <input
                      type="text"
                      value={gpuLabel}
                      onChange={(e) => setGpuLabel(e.target.value)}
                      className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[13px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-[#555555]">探针超时（秒）</label>
                    <input
                      type="number"
                      min={3}
                      max={60}
                      value={timeoutSec}
                      onChange={(e) => setTimeoutSec(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[13px] tabular-nums text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-[#555555]">Sync 防抖（秒）</label>
                    <input
                      type="number"
                      min={15}
                      max={300}
                      value={autoSyncCooldownSec}
                      onChange={(e) => setAutoSyncCooldownSec(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[13px] tabular-nums text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Probe command + live test button */}
                <div>
                  <div className="flex items-center justify-between">
                    <label className="text-[12.5px] font-medium text-[#555555]">探针命令 (`gpu_probe.command`)</label>
                    <button
                      type="button"
                      disabled={testingProbe || !gpuCmd.trim()}
                      onClick={handleTestProbe}
                      className="inline-flex items-center gap-1 rounded border border-[#E5E8EB] bg-white px-2 py-0.5 text-[12px] font-medium text-[#1C74DD] hover:bg-[#F0F7FF] disabled:opacity-40 cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      <span>{testingProbe ? '测试中…' : '测试探针'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    value={gpuCmd}
                    onChange={(e) => setGpuCmd(e.target.value)}
                    placeholder="bash scripts/watch_gpu.sh --json"
                    className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                  />
                  {probeResult && (
                    <div
                      className={cn(
                        'mt-2 rounded-md border px-3 py-2 text-[12px] tabular-nums',
                        probeResult.ok
                          ? 'border-[#d5e4d9] bg-[#f1f8f2] text-[#2b6130]'
                          : 'border-[#eddcdc] bg-[#fdf4f4] text-[#8a2b26]',
                      )}
                    >
                      {probeResult.ok ? (
                        <span>
                          ✓ 探针正常（{probeResult.latency_ms}ms）· {probeResult.gpu_count} GPU ·{' '}
                          {probeResult.worker_count} 运行进程 · {probeResult.wave_count} 波次
                          {probeResult.node_id ? ` · node=${probeResult.node_id}` : ''}
                        </span>
                      ) : (
                        <span>✕ {probeResult.error}</span>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-[12.5px] font-medium text-[#555555]">
                    数据拉取命令 (`gpu_probe.rsync_command`)
                  </label>
                  <input
                    type="text"
                    value={rsyncCmd}
                    onChange={(e) => setRsyncCmd(e.target.value)}
                    placeholder="bash scripts/watch_gpu.sh --rsync"
                    className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                  />
                </div>
              </>
            ) : tab === 'display' ? (
              <div className="space-y-4">
                <div className="text-[12px] text-[#8C939D]">
                  视图偏好保存在浏览器本地，自动跨所有科研项目生效且即时应用。
                </div>

                {/* Sliding window */}
                <div className="flex items-center justify-between gap-4 py-1 border-b border-[#F0F2F5]">
                  <div>
                    <div className="font-medium text-[#111827]">GPU 折线滑动窗口</div>
                    <div className="text-[12px] text-[#8C939D]">控制 GPU 利用率与显存曲线的时间跨度</div>
                  </div>
                  <div className="inline-flex rounded-md border border-[#E5E8EB] bg-[#F8F9FA] p-0.5 text-[12px]">
                    {WINDOW_PRESETS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => updatePref('sparklineWindowMin', m)}
                        className={cn(
                          'rounded px-2.5 py-1 font-medium tabular-nums cursor-pointer',
                          prefs.sparklineWindowMin === m
                            ? 'bg-white text-[#111827] shadow-2xs'
                            : 'text-[#6B7280] hover:text-[#111827]',
                        )}
                      >
                        {m}m
                      </button>
                    ))}
                  </div>
                </div>

                {/* Default Diff Only */}
                <div className="flex items-center justify-between gap-4 py-1 border-b border-[#F0F2F5]">
                  <div>
                    <div className="font-medium text-[#111827]">超参默认「仅看差异」</div>
                    <div className="text-[12px] text-[#8C939D]">展开实验行时默认只高亮与其他实验不同的超参</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={prefs.defaultDiffOnly}
                    onChange={(e) => updatePref('defaultDiffOnly', e.target.checked)}
                    className="h-4 w-4 rounded accent-[#1C74DD] cursor-pointer"
                  />
                </div>

                {/* Default EMA Smoothing */}
                <div className="flex items-center justify-between gap-4 py-1 border-b border-[#F0F2F5]">
                  <div>
                    <div className="font-medium text-[#111827]">图表默认 EMA 平滑系数</div>
                    <div className="text-[12px] text-[#8C939D]">0 为不平滑，数值越大曲线越顺滑</div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <input
                      type="range"
                      min={0}
                      max={0.9}
                      step={0.1}
                      value={prefs.defaultSmoothing}
                      onChange={(e) => updatePref('defaultSmoothing', parseFloat(e.target.value))}
                      className="h-1.5 w-28 accent-[#1C74DD] cursor-pointer"
                    />
                    <span className="w-7 text-right font-mono text-[12.5px] text-[#111827] tabular-nums">
                      {prefs.defaultSmoothing.toFixed(1)}
                    </span>
                  </div>
                </div>

                {/* Default Curve Mode */}
                <div className="flex items-center justify-between gap-4 py-1 border-b border-[#F0F2F5]">
                  <div>
                    <div className="font-medium text-[#111827]">默认曲线聚合模式</div>
                    <div className="text-[12px] text-[#8C939D]">按方法取多 Seed 均值，或直接展开每个 Seed</div>
                  </div>
                  <div className="inline-flex rounded-md border border-[#E5E8EB] bg-[#F8F9FA] p-0.5 text-[12px]">
                    {(
                      [
                        ['grouped', '均值'],
                        ['seeds', '单 Seed'],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => updatePref('defaultSeriesMode', m)}
                        className={cn(
                          'rounded px-2.5 py-1 font-medium cursor-pointer',
                          prefs.defaultSeriesMode === m
                            ? 'bg-white text-[#111827] shadow-2xs'
                            : 'text-[#6B7280] hover:text-[#111827]',
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Timezone */}
                <div className="flex items-center justify-between gap-4 py-1 border-b border-[#F0F2F5]">
                  <div>
                    <div className="font-medium text-[#111827]">时间显示时区</div>
                    <div className="text-[12px] text-[#8C939D]">用于 GPU 滑动时间轴刻度</div>
                  </div>
                  <select
                    value={prefs.timezone}
                    onChange={(e) => updatePref('timezone', e.target.value as DisplayTimezone)}
                    className="h-8 rounded-md border border-[#E5E8EB] bg-white px-2.5 text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                  >
                    <option value="Asia/Shanghai">北京时间 (UTC+8)</option>
                    <option value="local">浏览器本地时区</option>
                    <option value="UTC">UTC</option>
                  </select>
                </div>

                {/* SSE live reload toggle */}
                <div className="flex items-center justify-between gap-4 py-1">
                  <div>
                    <div className="font-medium text-[#111827]">SSE 实时热加载</div>
                    <div className="text-[12px] text-[#8C939D]">CLI 写入或后台同步后 1 秒内自动刷新页面</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={prefs.sseEnabled}
                    onChange={(e) => updatePref('sseEnabled', e.target.checked)}
                    className="h-4 w-4 rounded accent-[#1C74DD] cursor-pointer"
                  />
                </div>
              </div>
            ) : tab === 'project' ? (
              <>
                <div className="grid grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[12.5px] font-medium text-[#555555]">项目名称</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[12.5px] font-medium text-[#555555]">副标题 / 目标会议</label>
                    <input
                      type="text"
                      value={subtitle}
                      onChange={(e) => setSubtitle(e.target.value)}
                      placeholder="例如：NeurIPS 2027"
                      className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[12.5px] font-medium text-[#555555]">论文仓库路径 (`paper_repo`)</label>
                  <input
                    type="text"
                    value={paperRepo}
                    onChange={(e) => setPaperRepo(e.target.value)}
                    placeholder="/path/to/paper-repo"
                    className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[12.5px] font-medium text-[#555555]">插图目录路径 (`figures_dir`)</label>
                  <input
                    type="text"
                    value={figuresDir}
                    onChange={(e) => setFiguresDir(e.target.value)}
                    placeholder="/path/to/figures"
                    className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[12.5px] font-medium text-[#555555]">
                    主方法高亮关键词（逗号分隔，`ours_patterns`）
                  </label>
                  <input
                    type="text"
                    value={oursPatterns}
                    onChange={(e) => setOursPatterns(e.target.value)}
                    placeholder="例如：adaptive_router, ours"
                    className="mt-1 w-full rounded-md border border-[#E5E8EB] px-3 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
                  />
                </div>
              </>
            ) : (
              <div className="space-y-4">
                {/* Doctor Panel */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-medium text-[#555555]">健康体检（Doctor）</span>
                    <button
                      type="button"
                      disabled={doctorLoading}
                      onClick={runDoctor}
                      className="inline-flex items-center gap-1 text-[12px] text-[#6B7280] hover:text-[#111827] cursor-pointer"
                    >
                      <RefreshCw className={cn('h-3 w-3', doctorLoading && 'animate-spin')} />
                      <span>重新检查</span>
                    </button>
                  </div>
                  <div className="divide-y divide-[#F0F2F5] rounded-lg border border-[#E5E8EB] bg-[#FAFAFB]">
                    {(doctor?.checks || []).map((c, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]">
                        <div className="flex items-center gap-2 shrink-0">
                          {c.ok ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#4e9553]" />
                          ) : (
                            <AlertCircle className="h-3.5 w-3.5 text-[#d0703c]" />
                          )}
                          <span className="font-medium text-[#111827]">{c.label}</span>
                        </div>
                        <span className="truncate font-mono text-[12px] text-[#6B7280]" title={c.detail}>
                          {c.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Raw config.yaml editor */}
                <div className="space-y-1.5">
                  <div className="text-[12.5px] font-medium text-[#555555]">
                    原始 <code className="font-mono">.labtree/config.yaml</code>
                  </div>
                  <textarea
                    rows={12}
                    value={rawYaml}
                    onChange={(e) => setRawYaml(e.target.value)}
                    spellCheck={false}
                    className="w-full rounded-lg border border-[#E5E8EB] bg-[#FAFAFB] p-3 font-mono text-[12px] leading-relaxed text-[#111827] focus:border-[#1C74DD] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            )}

            {err && (
              <div className="rounded-md border border-[#eddcdc] bg-[#fdf4f4] px-3 py-2 text-[12.5px] text-[#8a2b26]">
                {err}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-[#F0F2F5] px-5 py-3">
            <span className="text-[12.5px] text-[#4e9553]">
              {savedToast && (
                <span className="inline-flex items-center gap-1">
                  <Check className="h-3.5 w-3.5" />
                  已保存并生效
                </span>
              )}
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                关闭
              </Button>
              {tab !== 'display' && (
                <Button type="submit" disabled={saving || loading}>
                  {saving ? '保存中…' : '保存更改'}
                </Button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
