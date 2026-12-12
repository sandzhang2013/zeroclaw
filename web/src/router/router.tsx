import { Suspense } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import Layout from '../components/layout/Layout';
import {
  AcpConsole,
  AgentChat,
  AgentWorkspaceExplorer,
  AgentsList,
  Canvas,
  Config,
  Cron,
  Dashboard,
  Doctor,
  Integrations,
  Logs,
  FeedbackReviewPage,
  Pairing,
  Plugins,
  Quickstart,
  RunDetail,
  Runs,
  Skills,
  SopEditor,
  SopView,
  SopsList,
  McpToolsPage,
  Tools,
  WorkbenchPage,
} from './lazyPages';
import { canOpenDashboard, resolveWorkbenchUser } from '@/lib/platformUser';

function RouteFallback() {
  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <div
        className="h-8 w-8 rounded-full animate-spin border-2"
        style={{ borderColor: 'var(--pc-border)', borderTopColor: 'var(--pc-accent)' }}
      />
    </div>
  );
}

/** Config and logs stay on the ops dashboard. A signed-in ordinary user stays
 * on the workbench. No platform identity means the paired local dashboard. */
function OpsGate() {
  const user = resolveWorkbenchUser();
  if (user && !canOpenDashboard(user.role)) {
    return <Navigate to="/workbench" replace />;
  }
  return <Outlet />;
}

export const Router = () => (
  <Suspense fallback={<RouteFallback />}>
    <Routes>
      <Route path="/" element={<Navigate to="/workbench" replace />} />
      <Route path="/workbench/:alias?" element={<WorkbenchPage />} />
      <Route element={<OpsGate />}>
        <Route element={<Layout />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/agent" element={<Navigate to="/agents" replace />} />
          <Route path="/agents" element={<AgentsList />} />
          <Route path="/agent/:alias" element={<AgentChat />} />
          <Route path="/agent/:alias/new" element={<AgentChat />} />
          <Route path="/agent/:alias/workspace" element={<AgentWorkspaceExplorer />} />
          <Route path="/tools" element={<Tools />} />
          <Route path="/mcp-config" element={<McpToolsPage />} />
          <Route path="/cron" element={<Cron />} />
          <Route path="/skills" element={<Skills />} />
          <Route path="/sops" element={<SopsList />} />
          <Route path="/sops/new" element={<SopEditor />} />
          <Route path="/sops/:name" element={<SopView />} />
          <Route path="/sops/:name/edit" element={<SopEditor />} />
          <Route path="/runs" element={<Runs />} />
          <Route path="/runs/:sop/:runId" element={<RunDetail />} />
          <Route path="/integrations" element={<Integrations />} />
          <Route path="/plugins" element={<Plugins />} />
          <Route path="/memory" element={<Navigate to="/dashboard?tab=memories" replace />} />
          <Route path="/config" element={<Config />} />
          <Route path="/config/:section" element={<Config />} />
          <Route path="/config/:section/:type" element={<Config />} />
          <Route path="/config/:section/:type/:alias" element={<Config />} />
          <Route path="/setup/:section" element={<Config />} />
          <Route path="/logs" element={<Logs />} />
          <Route path="/feedback" element={<FeedbackReviewPage />} />
          <Route path="/doctor" element={<Doctor />} />
          <Route path="/pairing" element={<Pairing />} />
          <Route path="/canvas" element={<Canvas />} />
          <Route path="/acp-console" element={<AcpConsole />} />
          <Route path="/quickstart" element={<Quickstart />} />
          <Route path="*" element={<Navigate to="/workbench" replace />} />
        </Route>
      </Route>
    </Routes>
  </Suspense>
)
