import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopViewportGuard } from './workbench/DesktopViewportGuard';
import { bootstrapWorkspaceSession } from './workbench/sessionBootstrap';
import { applyTheme, readTheme } from './workbench/shell/theme';
import './styles.css';
import './api-settings.css';
import './theme.css';

// The six-step workflow stays in the code but has no entry in the product UI; it opens only at /workflow.
const LazyLocalWorkbench = lazy(() => import('./modules/workflow-workbench/WorkflowWorkbench').then((module) => ({ default: module.WorkflowWorkbench })));
const LazyApiSettings = lazy(() => import('./workbench/api-settings/ApiSettingsPage').then((module) => ({ default: module.ApiSettingsPage })));
const LazyReskin = lazy(() => import('./workbench/reskin/ReskinPage').then((module) => ({ default: module.ReskinPage })));
const sessionBootstrap = bootstrapWorkspaceSession().catch(() => 'failed' as const);

applyTheme(readTheme());
// 一键换皮 is the home page; old addresses land there.
if (window.location.pathname === '/reskin' || window.location.pathname === '/history-projects') {
  window.history.replaceState(null, '', `/${window.location.search}${window.location.hash}`);
}

function Application() {
  if (window.location.pathname === '/api-settings') return <LazyApiSettings sessionBootstrap={sessionBootstrap} />;
  if (window.location.pathname === '/workflow') return <LazyLocalWorkbench />;
  return <LazyReskin sessionBootstrap={sessionBootstrap} />;
}

function RouteLoading() {
  return <main className="recovery-screen" data-route-loading="true" aria-busy="true"><p className="product-kicker">SPINE</p><h1>正在打开</h1><p>读取页面资源后马上就好。</p></main>;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <DesktopViewportGuard keepMounted><Suspense fallback={<RouteLoading />}><Application /></Suspense></DesktopViewportGuard>
  </React.StrictMode>,
);
