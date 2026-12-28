import { useLayoutEffect, useState } from 'react';
import type { UserPrefs } from './prefs';

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useLayoutEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export function useAppearance(prefs: Pick<UserPrefs, 'theme' | 'animationsEnabled'>) {
  const prefersDark = useMedia('(prefers-color-scheme: dark)');
  const prefersReducedMotion = useMedia('(prefers-reduced-motion: reduce)');
  const theme = prefs.theme === 'system' ? (prefersDark ? 'dark' : 'light') : prefs.theme;
  const reducedMotion = prefersReducedMotion || !prefs.animationsEnabled;

  useLayoutEffect(() => {
    // Keep dialogs and portals rendered outside the app root in sync.
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('no-motion', reducedMotion);
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content', getComputedStyle(root).getPropertyValue('--page').trim(),
    );
  }, [theme, reducedMotion]);

  return { theme, reducedMotion };
}
