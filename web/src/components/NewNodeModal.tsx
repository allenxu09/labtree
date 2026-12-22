import { useState } from 'react';
import { GitBranchPlus, X } from 'lucide-react';
import { Button } from './ui/button';
import type { ResearchNode } from '../types';

interface NewNodeModalProps {
  nodes: ResearchNode[];
  defaultParentId: string | null;
  onClose: () => void;
  onCreate: (payload: {
    id: string;
    title: string;
    parent?: string | null;
    benchmark?: string;
    model?: string;
    bet?: string;
    pass_criteria?: string;
    metrics_source?: string;
  }) => Promise<void>;
}

export function NewNodeModal({ nodes, defaultParentId, onClose, onCreate }: NewNodeModalProps) {
  const nextIdx = nodes.length + 1;
  const [id, setId] = useState(`v${nextIdx}-`);
  const [title, setTitle] = useState(`v${nextIdx} · `);
  const [parent, setParent] = useState<string>(defaultParentId || '');
  const [benchmark, setBenchmark] = useState('');
  const [model, setModel] = useState('');
  const [bet, setBet] = useState('');
  const [passCriteria, setPassCriteria] = useState('');
  const [metricsSource, setMetricsSource] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id.trim() || !title.trim()) return;
    setSaving(true);
    setErr(null);
    try {
      await onCreate({
        id: id.trim(),
        title: title.trim(),
        parent: parent || null,
        benchmark: benchmark.trim(),
        model: model.trim(),
        bet: bet.trim(),
        pass_criteria: passCriteria.trim(),
        metrics_source: metricsSource.trim() || undefined,
      });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-lg rounded-xl border border-[#E5E8EB] bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between pb-3 border-b border-[#F0F2F5]">
          <div className="flex items-center gap-2">
            <GitBranchPlus className="h-4 w-4 text-[#1C74DD]" />
            <h3 className="text-[15px] font-semibold text-[#111827]">新建演化节点</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#374151] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3 text-[13.5px]">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-[#555555]">节点 ID *</label>
              <input
                type="text"
                required
                autoFocus
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="v6-new-idea"
                className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-[#555555]">父节点</label>
              <select
                value={parent}
                onChange={(e) => setParent(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#E5E8EB] bg-white px-2.5 py-1.5 text-[13px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
              >
                <option value="">（根节点）</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">节点标题 *</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：v6 · 冻结探针 + 新采样策略"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-[#555555]">Benchmark</label>
              <input
                type="text"
                value={benchmark}
                onChange={(e) => setBenchmark(e.target.value)}
                placeholder="例如：MATH-500"
                className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-[#555555]">模型</label>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="例如：Qwen3-8B"
                className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">核心假设（这一版在验证什么）</label>
            <input
              type="text"
              value={bet}
              onChange={(e) => setBet(e.target.value)}
              placeholder="一句话说明核心改动与预期"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">过关线（跑前约定的红线）</label>
            <input
              type="text"
              value={passCriteria}
              onChange={(e) => setPassCriteria(e.target.value)}
              placeholder="例如：Gap ≤ 5% 且 Pass-All 压过强敌 ≥ +3pp"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">实验输出目录（metrics_source，可选）</label>
            <input
              type="text"
              value={metricsSource}
              onChange={(e) => setMetricsSource(e.target.value)}
              placeholder="例如：runs_a100/v6_pilot"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 font-mono text-[12.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          {err && (
            <div className="rounded-md bg-[#fdf4f4] border border-[#eddcdc] px-3 py-2 text-[12.5px] text-[#8a2b26]">
              {err}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={saving || !id.trim() || !title.trim()}>
              {saving ? '创建中…' : '创建节点'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
