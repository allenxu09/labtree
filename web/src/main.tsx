import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './components/ui/interactions.css';

const Page = /^\/design\/?$/.test(location.pathname)
  ? lazy(() => import('./components/DesignSystem'))
  : lazy(() => import('./App'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={<div className="grid h-dvh place-items-center text-sm text-ink-2">正在加载…</div>}>
      <Page/>
    </Suspense>
  </StrictMode>,
);
