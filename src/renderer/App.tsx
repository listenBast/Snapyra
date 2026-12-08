import React, { useEffect } from 'react';
import { CaptureOverlay } from './windows/CaptureOverlay';
import { DashboardWindow } from './windows/DashboardWindow';
import { PinWindow } from './windows/PinWindow';
import { RecordBorderWindow } from './windows/RecordBorderWindow';
import { RecordHudWindow } from './windows/RecordHudWindow';
import { RecordPreviewWindow } from './windows/RecordPreviewWindow';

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
    void window.snapaura.getResolvedTheme().then(applyHtmlTheme);
    return window.snapaura.onThemeChanged(applyHtmlTheme);
  }, [route]);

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
    case '/dashboard':
    default:
      return <DashboardWindow />;
  }
};
