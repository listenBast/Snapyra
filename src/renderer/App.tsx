import React, { Suspense, lazy, useEffect } from 'react';

// Route-level code splitting: lightweight overlays (RecordBorder, RecordHud, ScrollHud, Pin)
// only parse and hold their own tiny ~2-10KB JS chunk instead of the entire app bundle.
const CaptureOverlay = lazy(() =>
  import('./windows/CaptureOverlay').then((m) => ({ default: m.CaptureOverlay }))
);
const DashboardWindow = lazy(() =>
  import('./windows/DashboardWindow').then((m) => ({ default: m.DashboardWindow }))
);
const PinWindow = lazy(() =>
  import('./windows/PinWindow').then((m) => ({ default: m.PinWindow }))
);
const RecordBorderWindow = lazy(() =>
  import('./windows/RecordBorderWindow').then((m) => ({ default: m.RecordBorderWindow }))
);
const RecordHudWindow = lazy(() =>
  import('./windows/RecordHudWindow').then((m) => ({ default: m.RecordHudWindow }))
);
const RecordPreviewWindow = lazy(() =>
  import('./windows/RecordPreviewWindow').then((m) => ({ default: m.RecordPreviewWindow }))
);
const ScrollHudWindow = lazy(() =>
  import('./windows/ScrollHudWindow').then((m) => ({ default: m.ScrollHudWindow }))
);

function applyHtmlTheme(resolved: 'light' | 'dark'): void {
  const root = document.documentElement;
  if (resolved === 'dark') {
    root.classList.add('dark');
    root.classList.remove('light');
  } else {
    root.classList.add('light');
    root.classList.remove('dark');
  }
}

export const App: React.FC = () => {
  const hash = window.location.hash || '#/dashboard';
  const route = hash.replace(/^#/, '').split('?')[0];

  useEffect(() => {
    const isSolid = route === '/dashboard' || route === '/record-preview' || route === '' || route === '/';
    document.documentElement.classList.toggle('solid-window', isSolid);
    const syncTheme = () => {
      void window.snapaura.getResolvedTheme().then(applyHtmlTheme);
    };
    syncTheme();
    const unsub = window.snapaura.onThemeChanged(applyHtmlTheme);
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onSystemChange = () => syncTheme();
    mq?.addEventListener?.('change', onSystemChange);
    return () => {
      unsub();
      mq?.removeEventListener?.('change', onSystemChange);
    };
  }, [route]);

  const content = (() => {
    switch (route) {
      case '/capture':
        return <CaptureOverlay />;
      case '/pin':
        return <PinWindow />;
      case '/record-border':
        return <RecordBorderWindow />;
      case '/record-hud':
        return <RecordHudWindow />;
      case '/record-preview':
        return <RecordPreviewWindow />;
      case '/scroll-hud':
        return <ScrollHudWindow />;
      case '/dashboard':
      default:
        return <DashboardWindow />;
    }
  })();

  return <Suspense fallback={null}>{content}</Suspense>;
};
