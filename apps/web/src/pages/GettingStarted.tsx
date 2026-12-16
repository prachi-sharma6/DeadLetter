import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Activity } from 'lucide-react';
import { CodeBlock } from '../components/ui';
import { useMe } from '../lib/session';

const REPO = 'https://github.com/prachi-sharma6/DeadLetter';

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="card p-5" aria-labelledby={`step-${n}`}>
      <h2 id={`step-${n}`} className="font-medium">
        {n}. {title}
      </h2>
      <div className="mt-3 flex flex-col gap-3 text-sm">{children}</div>
    </section>
  );
}

/** Public walkthrough: from a new account to a recovered job, with the example app. */
export default function GettingStarted() {
  const me = useMe();
  const origin = location.origin;
  const hosted = origin === 'https://deadletter.onrender.com';
  const urlLine = hosted ? '' : `\nDEADLETTER_URL=${origin}`;
  return (
    <div className="min-h-full">
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4">
        <Link to="/" className="flex items-center gap-2 text-lg font-semibold">
          <Activity aria-hidden className="h-6 w-6 text-brand" /> DeadLetter
        </Link>
        <Link className="link text-sm" to={me.data ? '/' : '/signup'}>
          {me.data ? 'Open the dashboard' : 'Sign up free'}
        </Link>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pb-12">
        <div>
          <h1 className="text-2xl font-semibold">Getting started</h1>
          <p className="mt-1 text-muted">
            About five minutes: create an account, run the example BullMQ app, watch a job fail, and recover it.
          </p>
        </div>

        <Step n={1} title="Create your account">
          <p>
            <Link className="link" to="/signup">
              Sign up
            </Link>{' '}
            and click the link in the verification email (check spam if it hasn't arrived after a minute). Then create a
            project: <strong>Projects</strong> → <strong>New project</strong>, with the default pull mode.
          </p>
        </Step>

        <Step n={2} title="Create an API key">
          <p>
            In your project, open <strong>API keys</strong> → <strong>Create key</strong> with the default scopes. Copy
            it: it is shown once.
          </p>
        </Step>

        <Step n={3} title="Run the example app">
          <p>
            You need Node.js 24+ and Redis (for example{' '}
            <code className="rounded bg-panel-2 px-1">docker run -p 6379:6379 redis</code>).
          </p>
          <CodeBlock
            label="get the example"
            code={`git clone --depth 1 ${REPO}.git
cp -r DeadLetter/examples/bullmq-app deadletter-example
cd deadletter-example
npm install`}
          />
          <p>
            Create a file named <code className="rounded bg-panel-2 px-1">.env</code> in that folder:
          </p>
          <CodeBlock
            label=".env file"
            code={`DEADLETTER_API_KEY=dl_live_…   # your key${urlLine}\nREDIS_URL=redis://localhost:6379`}
          />
          <CodeBlock label="run" code="npm start" />
          <p className="text-muted">
            It enqueues six email jobs: four succeed (one after a retry), one fails for good (FAILED) and one keeps
            failing until it is dead-lettered.
          </p>
        </Step>

        <Step n={4} title="See the failure">
          <p>
            Open <strong>Jobs</strong> in the dashboard: <code className="rounded bg-panel-2 px-1">send-digest</code> is
            DEAD_LETTER after 3 attempts. Open it to see every attempt, the error and its stack trace.{' '}
            <strong>Errors</strong> groups failures by cause, and <strong>Overview</strong> shows the failure spike.
          </p>
        </Step>

        <Step n={5} title="Recover it">
          <p>
            The example then "deploys a fix" and asks DeadLetter to retry the dead job. The DeadLetter agent inside the
            app re-runs the original BullMQ job, and the job turns COMPLETED on attempt 4. Nothing had to be exposed to
            the internet (pull mode).
          </p>
          <p>
            In your own app you would press <strong>Retry</strong> on a job, or on a whole error group, after shipping
            the fix. Your project's <strong>Setup &amp; SDK</strong> page shows the code for your own workers.
          </p>
        </Step>

        <p className="text-sm text-muted">
          More: the{' '}
          <a className="link" href="/docs/api">
            HTTP API reference
          </a>{' '}
          (any language), and the{' '}
          <a className="link" href={`${REPO}/tree/main/packages/sdk#readme`} target="_blank" rel="noreferrer">
            SDK guide
          </a>
          .
        </p>
      </main>
    </div>
  );
}
