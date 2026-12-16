import type { RouteDef } from '../http/registry';
import { authRoutes } from './auth';
import { orgRoutes } from './orgs';
import { projectRoutes } from './projects';
import { dashboardRoutes } from './dashboard';
import { insightRoutes } from './insights';
import { recoveryRoutes } from './recovery';

/** Every console API route. Tests iterate this list to prove tenant isolation for each org/project route. */
export const routes: RouteDef[] = [
  ...authRoutes,
  ...orgRoutes,
  ...projectRoutes,
  ...recoveryRoutes,
  ...dashboardRoutes,
  ...insightRoutes,
];
