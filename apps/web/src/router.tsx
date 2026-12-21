import type { ComponentType } from 'react';
import { createBrowserRouter } from 'react-router';
import { AppShell, RequireAuth } from './components/AppShell';
import { RouteError } from './pages/NotFound';

/**
 * Every page is its own chunk, loaded when first visited, so the first load only carries the shell (route-based code
 * splitting keeps the initial bundle small).
 */
const page = (load: () => Promise<{ default: ComponentType }>) => async () => ({ Component: (await load()).default });

export const router = createBrowserRouter([
  { path: '/login', lazy: page(() => import('./pages/auth/Login')) },
  { path: '/signup', lazy: page(() => import('./pages/auth/Signup')) },
  { path: '/forgot-password', lazy: page(() => import('./pages/auth/ForgotPassword')) },
  { path: '/reset-password', lazy: page(() => import('./pages/auth/ResetPassword')) },
  { path: '/verify-email', lazy: page(() => import('./pages/auth/VerifyEmail')) },
  { path: '/privacy', lazy: page(() => import('./pages/Privacy')), errorElement: <RouteError /> },
  { path: '/terms', lazy: page(() => import('./pages/Terms')), errorElement: <RouteError /> },
  { path: '/getting-started', lazy: page(() => import('./pages/GettingStarted')), errorElement: <RouteError /> },
  // Signed out: the landing page. Signed in: straight to the last project.
  { path: '/', lazy: page(() => import('./pages/Start')), errorElement: <RouteError /> },
  {
    element: <RequireAuth />,
    errorElement: <RouteError />,
    children: [
      { path: '/invite', lazy: page(() => import('./pages/auth/AcceptInvite')) },
      {
        element: <AppShell />,
        children: [
          { path: '/account', lazy: page(() => import('./pages/Account')) },
          { path: '/o/:orgId/projects', lazy: page(() => import('./pages/Projects')) },
          { path: '/o/:orgId/members', lazy: page(() => import('./pages/Members')) },
          { path: '/o/:orgId/audit', lazy: page(() => import('./pages/Audit')) },
          { path: '/o/:orgId/settings', lazy: page(() => import('./pages/OrgSettings')) },
          { path: '/o/:orgId/p/:projectId', lazy: page(() => import('./pages/Overview')) },
          { path: '/o/:orgId/p/:projectId/jobs', lazy: page(() => import('./pages/Jobs')) },
          { path: '/o/:orgId/p/:projectId/jobs/:jobId', lazy: page(() => import('./pages/JobDetail')) },
          { path: '/o/:orgId/p/:projectId/errors', lazy: page(() => import('./pages/Errors')) },
          { path: '/o/:orgId/p/:projectId/analytics', lazy: page(() => import('./pages/Analytics')) },
          { path: '/o/:orgId/p/:projectId/alerts', lazy: page(() => import('./pages/Alerts')) },
          { path: '/o/:orgId/p/:projectId/queues', lazy: page(() => import('./pages/Queues')) },
          { path: '/o/:orgId/p/:projectId/workers', lazy: page(() => import('./pages/Workers')) },
          { path: '/o/:orgId/p/:projectId/policies', lazy: page(() => import('./pages/Policies')) },
          { path: '/o/:orgId/p/:projectId/keys', lazy: page(() => import('./pages/ApiKeys')) },
          { path: '/o/:orgId/p/:projectId/settings', lazy: page(() => import('./pages/ProjectSettings')) },
          { path: '/o/:orgId/p/:projectId/docs', lazy: page(() => import('./pages/Docs')) },
          { path: '*', lazy: page(() => import('./pages/NotFound')) },
        ],
      },
    ],
  },
]);
