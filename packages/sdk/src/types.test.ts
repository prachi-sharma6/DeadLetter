import { describe, expect, it } from 'vitest';
import type { CommandView, EventResult as ServerEventResult, IngestEventInput } from '@deadletter/shared';
import type { AgentCommand } from './agent';
import type { DeadLetterEvent, EventResult } from './types';

// Compile-time contract: every event the SDK can build is accepted by the server's schema, and the SDK understands
// every result the server returns. `tsc -b` fails if the hand-written SDK types drift from the shared Zod schemas.
type Assert<T extends true> = T;
export type SdkEventsFitServer = Assert<DeadLetterEvent extends IngestEventInput ? true : false>;
export type ServerResultsFitSdk = Assert<ServerEventResult extends EventResult ? true : false>;
export type ServerCommandsFitSdk = Assert<CommandView extends AgentCommand ? true : false>;

describe('SDK types', () => {
  it('match the server schemas (checked by the type checker)', () => {
    expect(true).toBe(true);
  });
});
