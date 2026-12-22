import type { NodeStatus, SignalKind } from '../types';

export type PillTone = 'green' | 'orange' | 'red' | 'accent' | 'neutral';

export interface StatusDisplay {
  label: string;
  tone: PillTone;
  dotColor: string;
}

/** Restrained engineering-grade Chinese labels for experiment signals. */
export const SIGNAL_META: Record<SignalKind, StatusDisplay> = {
  good: { label: '已通过', tone: 'green', dotColor: '#2E7D32' },
  bad: { label: '未通过', tone: 'red', dotColor: '#C62828' },
  waiting: { label: '进行中', tone: 'orange', dotColor: '#B45309' },
  mixed: { label: '待定', tone: 'accent', dotColor: '#1C74DD' },
};

/** Restrained engineering-grade Chinese labels for hypothesis node lifecycle. */
export const NODE_STATUS_META: Record<NodeStatus, StatusDisplay> = {
  bet: { label: '进行中', tone: 'orange', dotColor: '#B45309' },
  kept: { label: '已采纳', tone: 'green', dotColor: '#2E7D32' },
  dead: { label: '已终止', tone: 'red', dotColor: '#C62828' },
  parked: { label: '已暂停', tone: 'neutral', dotColor: '#6B7280' },
};

/** Restrained labels for paper sync state. */
export const PAPER_SYNC_META: Record<
  'synced' | 'pending' | 'updated' | 'linked' | 'untracked',
  StatusDisplay
> = {
  synced: { label: '已同步', tone: 'green', dotColor: '#2E7D32' },
  pending: { label: '待更新', tone: 'orange', dotColor: '#B45309' },
  updated: { label: '有新提交', tone: 'accent', dotColor: '#1C74DD' },
  linked: { label: '已关联', tone: 'neutral', dotColor: '#6B7280' },
  untracked: { label: '未配置', tone: 'neutral', dotColor: '#9CA3AF' },
};
