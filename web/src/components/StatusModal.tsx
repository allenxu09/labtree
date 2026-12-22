import { useState } from 'react';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import type { NodeStatus, ResearchNode, SignalKind } from '../types';

interface StatusModalProps {
  node: ResearchNode;
  onClose: () => void;
  onSave: (
    status: NodeStatus,
    verdict: string,
    signal: SignalKind,
    passCriteria: string,
    eta: string,
  ) => Promise<void>;
}

const SIGNALS: { value: SignalKind; label: string; dot: string }[] = [
  { value: 'good', label: '已通过', dot: 'bg-green' },
  { value: 'bad', label: '未通过', dot: 'bg-red' },
  { value: 'waiting', label: '进行中', dot: 'bg-orange' },
  { value: 'mixed', label: '待定', dot: 'bg-accent' },
];

const STATUSES: { value: NodeStatus; label: string }[] = [
  { value: 'bet', label: '进行中' },
  { value: 'kept', label: '已采纳' },
  { value: 'dead', label: '已终止' },
  { value: 'parked', label: '已暂停' },
];

export function StatusModal({ node, onClose, onSave }: StatusModalProps) {
  const [status, setStatus] = useState<NodeStatus>(node.status);
  const [signal, setSignal] = useState<SignalKind>(node.signal || 'waiting');
  const [passCriteria, setPassCriteria] = useState(node.pass_criteria || '');
  const [eta, setEta] = useState(node.eta || '');
  const [verdict, setVerdict] = useState(node.verdict || '');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(status, verdict.trim(), signal, passCriteria.trim(), eta.trim());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[1.5px]">
      <div className="w-full max-w-md rounded-[14px] bg-white p-5 shadow-overlay animate-pop-in">
        <div className="flex items-center justify-between pb-3 border-b border-line">
          <h3 className="text-[15px] font-semibold text-ink">更新节点状态 · {node.id}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#374151] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="mt-4 space-y-3.5">
          <div>
            <label className="block text-[12.5px] font-medium text-[#555555] mb-1.5">结果信号</label>
            <div className="grid grid-cols-2 gap-2">
              {SIGNALS.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  onClick={() => setSignal(s.value)}
                  className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-left text-[13px] font-medium transition cursor-pointer ${
                    signal === s.value
                      ? 'border-[#111827] bg-[#111827] text-white'
                      : 'border-[#E5E8EB] bg-white text-[#374151] hover:bg-[#F9FAFB]'
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${s.dot}`} />
                  <span>{s.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555] mb-1.5">节点状态</label>
            <div className="grid grid-cols-2 gap-2">
              {STATUSES.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => setStatus(o.value)}
                  className={`rounded-md border px-3 py-1.5 text-left text-[13px] font-medium transition cursor-pointer ${
                    status === o.value
                      ? 'border-[#111827] bg-[#111827] text-white'
                      : 'border-[#E5E8EB] bg-white text-[#374151] hover:bg-[#F9FAFB]'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">过关标准</label>
            <input
              type="text"
              value={passCriteria}
              onChange={(e) => setPassCriteria(e.target.value)}
              placeholder="例如：真误报下 Clean 压过 Penalty 2.0 且 Hack < 5%"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[13.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">
              预计完成时间 (ETA，北京时间)
            </label>
            <input
              type="text"
              value={eta}
              onChange={(e) => setEta(e.target.value)}
              placeholder="例如：21:30 · 约45m"
              className="mt-1 w-full rounded-md border border-[#E5E8EB] px-2.5 py-1.5 text-[13.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#555555]">一句话结论 / 死因</label>
            <textarea
              rows={2}
              value={verdict}
              onChange={(e) => setVerdict(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#E5E8EB] p-2.5 text-[13.5px] text-[#111827] focus:border-[#1C74DD] focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
