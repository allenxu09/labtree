export type DisplayTimezone = 'Asia/Shanghai' | 'local' | 'UTC';
export type DefaultViewTab = 'pulse' | 'explore' | 'overview' | 'charts' | 'storyline';

export interface UserPrefs {
  sparklineWindowMin: 5 | 10 | 30 | 60;
  defaultDiffOnly: boolean;
  defaultSmoothing: number;
  defaultSeriesMode: 'grouped' | 'seeds';
  sseEnabled: boolean;
  timezone: DisplayTimezone;
  defaultTab: DefaultViewTab;
  animationsEnabled: boolean;
  chartColumns: 2 | 3;
}

const STORAGE_KEY = 'labtree:prefs:v1';

export const DEFAULT_PREFS: UserPrefs = {
  sparklineWindowMin: 10,
  defaultDiffOnly: true,
  defaultSmoothing: 0.5,
  defaultSeriesMode: 'grouped',
  sseEnabled: true,
  timezone: 'Asia/Shanghai',
  defaultTab: 'pulse',
  animationsEnabled: true,
  chartColumns: 3,
};

export function loadUserPrefs(): UserPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveUserPrefs(next: UserPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}
