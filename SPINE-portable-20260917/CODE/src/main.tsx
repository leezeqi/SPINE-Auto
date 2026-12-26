import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopViewportGuard } from './workbench/DesktopViewportGuard';
import { bootstrapWorkspaceSession } from './workbench/sessionBootstrap';
import { applyTheme, readTheme } from './workbench/shell/theme';
import './theme.css';
import './api-settings.css';

const LazyApiSettings = lazy(() => import('./workbench/api-settings/ApiSettingsPage').then((module) => ({ default: module.ApiSettingsPage })));
const LazyReskin = lazy(() => import('./workbench/reskin/ReskinPage').then((module) => ({ default: module.ReskinPage })));
const sessionBootstrap = bootstrapWorkspaceSession().catch(() => 'failed' as const);

applyTheme(readTheme());

if (window.location.pathname !== '/' && window.location.pathname !== '/api-settings') {
  window.history.replaceState(null, '', `/${window.location.search}${window.location.hash}`);
}

function Application() {
  if (window.location.pathname === '/api-settings') return <LazyApiSettings sessionBootstrap={sessionBootstrap} />;
  return <LazyReskin sessionBootstrap={sessionBootstrap} />;
}

function RouteLoading() {
  return (
    <main className="recovery-screen" data-route-loading="true" aria-busy="true">
      <p className="product-kicker">SPINE STUDIO</p>
      <h1>正在启动换皮工作台</h1>
      <p>加载本地资源后立即就绪…</p>
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <DesktopViewportGuard keepMounted>
      <Suspense fallback={<RouteLoading />}>
        <Application />
      </Suspense>
    </DesktopViewportGuard>
  </React.StrictMode>,
);
