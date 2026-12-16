import { z } from 'zod';
import {
  alertSettings,
  analyticsCsv,
  createAlertRule,
  deleteAlertRule,
  errorGroupTrend,
  listAlertDeliveries,
  listAlertRules,
  listNotifications,
  markNotificationsRead,
  projectAnalytics,
  setSlackWebhook,
  testAlertRule,
  updateAlertRule,
  type AlertDeps,
} from '@deadletter/core';
import {
  alertRuleSchema,
  alertSettingsSchema,
  analyticsQuerySchema,
  markNotificationsReadSchema,
  updateAlertRuleSchema,
} from '@deadletter/shared';
import { requireAuth, requireProject, type AppDeps } from '../http/context';
import { ok, parse, route } from '../http/registry';
import { encryptionKey } from './recovery';

const pageQuery = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const alertDeps = (deps: AppDeps): AlertDeps => ({
  db: deps.db,
  mailer: deps.identity.mailer,
  encryptionKey: encryptionKey(deps),
  appOrigin: deps.config.APP_ORIGIN,
  allowPrivateNetworks: deps.config.WEBHOOK_ALLOW_PRIVATE_NETWORKS,
});

/** Analytics, error trends, alert rules and in-app notifications (Phase 6). */
export const insightRoutes = [
  route({
    method: 'get',
    path: '/projects/:projectId/analytics',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Throughput, failures, retries and durations over time (from per-minute rollups)',
    handler: (req, _res, deps) =>
      projectAnalytics(deps.db, requireProject(req).project.id, parse(analyticsQuerySchema, req.query)),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/analytics/export',
    scope: 'project',
    role: 'VIEWER',
    summary: 'The analytics time series as CSV',
    handler: async (req, res, deps) => {
      const q = parse(analyticsQuerySchema, req.query);
      const csv = analyticsCsv(await projectAnalytics(deps.db, requireProject(req).project.id, q));
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="deadletter-analytics-${q.range}.csv"`);
      res.send(csv);
      return res;
    },
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/error-groups/:groupId/trend',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Failures of one error group over time',
    handler: (req, _res, deps) =>
      errorGroupTrend(
        deps.db,
        requireProject(req).project.id,
        String(req.params.groupId),
        parse(analyticsQuerySchema, req.query).range,
      ),
  }),

  // ── alert rules ──
  route({
    method: 'get',
    path: '/projects/:projectId/alert-rules',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Alert rules of the project',
    handler: (req, _res, deps) => listAlertRules(deps.db, requireProject(req).project.id),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/alert-rules',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Create an alert rule',
    handler: async (req, res, deps) =>
      ok(
        res,
        await createAlertRule(deps.db, requireAuth(req).actor, requireProject(req), parse(alertRuleSchema, req.body)),
        201,
      ),
  }),
  route({
    method: 'patch',
    path: '/projects/:projectId/alert-rules/:ruleId',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Change an alert rule',
    handler: (req, _res, deps) =>
      updateAlertRule(
        deps.db,
        requireAuth(req).actor,
        requireProject(req),
        String(req.params.ruleId),
        parse(updateAlertRuleSchema, req.body),
      ),
  }),
  route({
    method: 'delete',
    path: '/projects/:projectId/alert-rules/:ruleId',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Delete an alert rule',
    handler: async (req, _res, deps) => {
      await deleteAlertRule(deps.db, requireAuth(req).actor, requireProject(req), String(req.params.ruleId));
      return { deleted: true };
    },
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/alert-rules/:ruleId/test',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Send a test alert through the rule’s channels and report each outcome',
    limits: [(req) => (req.auth ? [{ name: 'alert-test', limit: 10, windowMs: 3_600_000 }, req.auth.user.id] : null)],
    handler: (req, _res, deps) => testAlertRule(alertDeps(deps), requireProject(req), String(req.params.ruleId)),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/alert-deliveries',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Alert delivery log, newest first',
    handler: (req, _res, deps) =>
      listAlertDeliveries(deps.db, requireProject(req).project.id, parse(pageQuery, req.query)),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/alert-settings',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Alert channels configured for the project',
    handler: (req, _res, deps) => alertSettings(deps.db, requireProject(req).project.id, Boolean(encryptionKey(deps))),
  }),
  route({
    method: 'patch',
    path: '/projects/:projectId/alert-settings',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Set or remove the Slack incoming-webhook URL (stored encrypted)',
    handler: (req, _res, deps) =>
      setSlackWebhook(
        deps.db,
        requireAuth(req).actor,
        requireProject(req),
        parse(alertSettingsSchema, req.body).slackWebhookUrl,
        encryptionKey(deps),
      ),
  }),

  // ── in-app notifications ──
  route({
    method: 'get',
    path: '/projects/:projectId/notifications',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Recent in-app alerts and how many are unread',
    handler: (req, _res, deps) => listNotifications(deps.db, requireProject(req).project.id),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/notifications/read',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Mark notifications as read (for the whole team)',
    handler: (req, _res, deps) =>
      markNotificationsRead(deps.db, requireProject(req).project.id, parse(markNotificationsReadSchema, req.body)),
  }),
];
