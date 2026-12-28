import type { AliasGlossary } from '../types';

export function armLabel(arm: string, aliases?: AliasGlossary): string {
  return aliases?.arms?.[arm] || arm;
}

export function regimeLabel(regime: string, aliases?: AliasGlossary): string {
  if (!regime) return '—';
  return aliases?.regimes?.[regime] || regime;
}

export function waveGoal(wave: string, aliases?: AliasGlossary): string {
  return aliases?.waves?.[wave] || '';
}

export const workerSeedSuffix = /_(?:s(?:eed)?)?(\d+)$/i;

export function workerLabel(
  rawName: string,
  aliases?: AliasGlossary,
): { title: string; subtitle: string } {
  const arms = aliases?.arms || {};
  const regimes = aliases?.regimes || {};

  // Match longest arm & regime keys contained in worker name (e.g. qa_detfp20_subood_raw_penalty_2.0_43)
  const matchedArmKey = Object.keys(arms)
    .sort((a, b) => b.length - a.length)
    .find((k) => rawName.includes(k));
  const matchedRegimeKey = Object.keys(regimes)
    .sort((a, b) => b.length - a.length)
    .find((k) => rawName.includes(k));
  const seedMatch = rawName.match(workerSeedSuffix);

  if (!matchedArmKey && !matchedRegimeKey) {
    return { title: rawName, subtitle: '' };
  }
  const title = matchedArmKey ? arms[matchedArmKey] : rawName;
  const parts: string[] = [];
  if (matchedRegimeKey) parts.push(regimes[matchedRegimeKey]);
  if (seedMatch) parts.push(`Seed ${seedMatch[1]}`);
  return { title, subtitle: parts.join(' · ') };
}
