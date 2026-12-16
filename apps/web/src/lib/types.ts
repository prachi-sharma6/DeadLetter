import type * as core from '@deadletter/core';
import type { JobStatus, MemberRole } from '@deadletter/shared';

/**
 * Response types derived from the server code itself (type-only imports: nothing from the server is bundled). JSON
 * turns Dates into strings, which `Jsonify` mirrors. If the server changes a response shape, the dashboard stops
 * compiling instead of breaking at runtime.
 */
export type Jsonify<T> = T extends Date
  ? string
  : T extends bigint
    ? string
    : T extends readonly (infer U)[]
      ? Jsonify<U>[]
      : T extends object
        ? { [K in keyof T]: Jsonify<T[K]> }
        : T;

type Out<F> = F extends (...args: never[]) => infer R ? Jsonify<Awaited<R>> : never;

export type { JobStatus, MemberRole };
export type User = Out<typeof core.publicUser>;
export type OrgSummary = Out<typeof core.listMyOrgs>[number];
export interface Me {
  user: User;
  orgs: OrgSummary[];
  emailConfigured: boolean;
}
export interface Org {
  id: string;
  name: string;
  slug: string;
  plan: string;
  role: MemberRole;
  createdAt: string;
}
export type Project = Out<typeof core.publicProject>;
export type ProjectWithRole = Project & { role: MemberRole };
export type Member = Out<typeof core.listMembers>[number];
export type Invite = Out<typeof core.listInvites>[number];
export type CreatedInvite = Out<typeof core.createInvite>;
export type ApiKey = Out<typeof core.publicApiKey>;
export type CreatedApiKey = Out<typeof core.createApiKey>;
export type Session = Out<typeof core.listActiveSessions>[number] & { current: boolean };

export type Overview = Out<typeof core.projectOverview>;
export type JobList = Out<typeof core.listJobs>;
export type JobRow = JobList['items'][number];
export type JobDetail = Out<typeof core.getJobDetail>;
export type ErrorGroupList = Out<typeof core.listErrorGroups>;
export type QueueRow = Out<typeof core.listQueues>[number];
export type Policy = Out<typeof core.publicPolicy>;
export type PolicyRevision = Out<typeof core.policyRevisions>[number];
export type Bulk = Out<typeof core.publicBulk>;
export type RecoverySettings = Out<typeof core.publicRecoverySettings>;
export type RecoveryResult = Out<typeof core.retryJob>;
export interface Workers {
  agents: { id: string; lastSeenAt: string }[];
  deadletterWorkers: number | null;
}
export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  result: string;
  metadata: unknown;
  ip: string | null;
  createdAt: string;
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type Analytics = Out<typeof core.projectAnalytics>;
export type AnalyticsPoint = Analytics['series'][number];
export type ErrorTrend = Out<typeof core.errorGroupTrend>;
export type AlertRule = Out<typeof core.publicAlertRule>;
export type AlertDeliveryPage = Out<typeof core.listAlertDeliveries>;
export type AlertSettings = Out<typeof core.alertSettings>;
export type Notifications = Out<typeof core.listNotifications>;
