import { z } from 'zod';
import { listErrorGroups, projectOverview } from '@deadletter/core';
import { WORKER_STALE_MS, WORKERS_KEY } from '@deadletter/runtime';
import { agentsWithLastSeen } from '../http/agents';
import { requireProject } from '../http/context';
import { parse, route } from '../http/registry';

const pageQuery = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Read-only views for the dashboard, plus its live-update stream. */
export const dashboardRoutes = [
  route({
    method: 'get',
    path: '/projects/:projectId/overview',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Project home: counts per status, last 24 h, recent failures, top errors, setup progress',
    handler: (req, _res, deps) => projectOverview(deps.db, requireProject(req).project.id),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/error-groups',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Failures grouped by error, most recently seen first',
    handler: (req, _res, deps) => listErrorGroups(deps.db, requireProject(req).project.id, parse(pageQuery, req.query)),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/workers',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Agents connected to this project and the health of DeadLetter workers',
    handler: async (req, _res, deps) => {
      const alive = await deps.redis
        .zcount(WORKERS_KEY, Date.now() - WORKER_STALE_MS, '+inf')
        .catch(() => null as number | null);
      return {
        agents: await agentsWithLastSeen(deps.redis, requireProject(req).project.id),
        deadletterWorkers: alive,
      };
    },
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/stream',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Live updates (Server-Sent Events): "change" events list job ids that changed',
    handler: (req, res, deps) => {
      if (!deps.hub) throw new Error('live updates are not configured'); // programming error
      deps.hub.open(requireProject(req).project.id, res);
      return res;
    },
  }),
];
