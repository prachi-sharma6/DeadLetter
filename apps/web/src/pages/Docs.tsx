import { Link } from 'react-router';
import { ExternalLink } from 'lucide-react';
import { CodeBlock, PageHeader, Section } from '../components/ui';
import { projectPath, useScope } from '../lib/session';

const HOSTED = 'https://deadletter.onrender.com';

export default function Docs() {
  const { orgId, projectId, project } = useScope();
  const origin = typeof location === 'undefined' ? HOSTED : location.origin;
  const env = `DEADLETTER_API_KEY=dl_live_…   # from API keys${origin === HOSTED ? '' : `\nDEADLETTER_URL=${origin}`}`;
  const push = project?.recoveryMode === 'PUSH';
  return (
    <>
      <PageHeader
        title="Setup & SDK"
        description="Connect your app in a few minutes. The SDK batches and retries in the background and never logs your key or job data."
        actions={
          <a className="link inline-flex items-center gap-1 text-sm" href="/docs/api" target="_blank" rel="noreferrer">
            API reference <ExternalLink aria-hidden className="h-3.5 w-3.5" />
          </a>
        }
      />
      <div className="flex flex-col gap-5">
        <Section title="1. Install and configure">
          <div className="flex flex-col gap-3 text-sm">
            <CodeBlock code="npm install @deadletter/sdk" label="install command" />
            <p>
              Create a key under{' '}
              <Link className="link" to={projectPath(orgId, projectId, '/keys')}>
                API keys
              </Link>{' '}
              and expose it to your app:
            </p>
            <CodeBlock code={env} label="environment" />
          </div>
        </Section>

        <Section title="2. Report your jobs" description="BullMQ is one line; anything else uses track().">
          <div className="flex flex-col gap-3 text-sm">
            <p className="font-medium">BullMQ</p>
            <CodeBlock
              label="BullMQ example"
              code={`import { Worker } from 'bullmq';
import { DeadLetter, instrumentBullMQ } from '@deadletter/sdk';

const dl = new DeadLetter(); // reads DEADLETTER_API_KEY
const worker = new Worker('emails', processEmail, { connection });
instrumentBullMQ(dl, worker);

process.on('SIGTERM', async () => {
  await worker.close();
  await dl.shutdown(); // sends what is still buffered
});`}
            />
            <p className="font-medium">Any other job runner</p>
            <CodeBlock
              label="track example"
              code={`await dl.track({ id: order.id, queue: 'orders', name: 'charge-card', payload: { orderId: order.id } }, async (ctx) => {
  ctx.log('charging card');
  await chargeCard(order);
});`}
            />
          </div>
        </Section>

        <Section
          title="3. Let DeadLetter run retries"
          description={
            push
              ? 'This project uses push mode: DeadLetter calls your webhook. Verify every request.'
              : 'This project uses pull mode: run the agent in your app (no open port needed).'
          }
        >
          {push ? (
            <CodeBlock
              label="webhook example"
              code={`import express from 'express';
import { verifyWebhook } from '@deadletter/sdk';

app.post('/deadletter', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!verifyWebhook(process.env.DEADLETTER_WEBHOOK_SECRET, req.headers, req.body.toString())) {
    return res.sendStatus(401);
  }
  const { job, payload, attempt } = JSON.parse(req.body.toString());
  await runJob(job.name, payload); // throw → 5xx → retried by your retry policy
  res.json({ ok: true });
});`}
            />
          ) : (
            <CodeBlock
              label="agent example"
              code={`import { bullmqRetryHandler } from '@deadletter/sdk';

const agent = dl.agent({
  handlers: {
    'charge-card': (payload, ctx) => chargeCard(payload), // by job name
    '*': bullmqRetryHandler(emailQueue), // BullMQ: retry the original job in place
  },
}).start();

// on shutdown: await agent.stop(); await dl.shutdown();`}
            />
          )}
          <p className="mt-3 text-sm text-muted">
            Change the mode in{' '}
            <Link className="link" to={projectPath(orgId, projectId, '/settings')}>
              Project settings
            </Link>
            . Retries follow your{' '}
            <Link className="link" to={projectPath(orgId, projectId, '/policies')}>
              retry policies
            </Link>
            .
          </p>
        </Section>

        <Section title="Other languages" description="The SDK wraps a small HTTP API; any language can call it.">
          <CodeBlock
            label="curl example"
            code={`curl ${origin}/v1/events \\
  -H "Authorization: Bearer $DEADLETTER_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"id":"evt-1","type":"job.failed","job":{"id":"order-42","queue":"orders","name":"charge-card"},
       "attempt":1,"error":{"type":"CardDeclined","message":"insufficient funds"},"willRetry":false}'`}
          />
        </Section>
      </div>
    </>
  );
}
