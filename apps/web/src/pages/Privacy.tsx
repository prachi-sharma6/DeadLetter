import { PLAN_LIMITS } from '@deadletter/shared/plans';
import { Contact, LegalPage, LegalSection } from '../components/LegalPage';

const FREE = PLAN_LIMITS.FREE;

/** Public privacy policy. Keep it true: update it whenever what the app stores or who it shares with changes. */
export default function Privacy() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro={
        <p>
          DeadLetter is a service for monitoring and recovering failed background jobs. This page explains, in plain
          words, what information it stores, why, who else handles it, and what you can do about it. It covers the
          website and dashboard at this address and the public API.
        </p>
      }
    >
      <LegalSection title="What we collect">
        <ul>
          <li>
            <strong>Your account:</strong> your name and email address. If you choose a password, we store only a
            one-way Argon2id hash of it, never the password itself. If you turn on two-step sign-in, we store your
            authenticator key encrypted, and only one-way hashes of your recovery codes.
          </li>
          <li>
            <strong>If you sign in with Google:</strong> your name, your email address, whether Google has verified that
            address, and your Google account ID. We never see your Google password, and we do not ask for access to your
            contacts, Gmail, Drive, calendar or any other Google data.
          </li>
          <li>
            <strong>Your workspace:</strong> the organizations, projects, queues, retry policies, alert rules and team
            members you set up, invitations you send, and API keys (stored as hashes, so we cannot read them back).
          </li>
          <li>
            <strong>Job data your app sends us:</strong> job names and IDs, queue names, timing, the job payload and
            result (up to {FREE.maxPayloadBytes / 1024} KB each), error messages, stack traces and log lines. You decide
            what your app sends. The SDK replaces common secret fields (such as passwords and tokens) with
            &quot;[REDACTED]&quot; before anything leaves your servers; please do not send other sensitive personal data
            in job payloads.
          </li>
          <li>
            <strong>Security records:</strong> for each signed-in session, the IP address and browser name, and an audit
            log of important actions (such as sign-ins, retries and membership changes) with the IP address.
          </li>
          <li>
            <strong>Error reports:</strong> when the app itself crashes, a technical report (the error, the page or
            route, and a request ID) so we can fix it.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="How we use it">
        <ul>
          <li>To run the service: sign you in, show your jobs, run retries and send the alerts you set up.</li>
          <li>To send emails you need: address verification, password resets, invitations and your alerts.</li>
          <li>To keep the service safe: rate limits, abuse prevention and the audit log.</li>
          <li>To find and fix bugs.</li>
        </ul>
        <p>
          We do not sell your information, show advertising, use advertising or analytics trackers, or use your data to
          train AI models.
        </p>
      </LegalSection>

      <LegalSection title="Information from Google">
        <p>
          When you choose &quot;Continue with Google&quot;, we receive only your basic profile (name, email address and
          Google account ID), through the <code className="font-mono text-sm">openid</code>,{' '}
          <code className="font-mono text-sm">email</code> and <code className="font-mono text-sm">profile</code>{' '}
          scopes. We use it only to create your account and sign you in. We do not share it with anyone else, use it for
          advertising, or transfer it except as needed to run the service.
        </p>
        <p>
          DeadLetter&apos;s use and transfer of information received from Google APIs adheres to the{' '}
          <a
            className="link"
            href="https://developers.google.com/terms/api-services-user-data-policy"
            target="_blank"
            rel="noreferrer"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. You can remove DeadLetter&apos;s access at any time at{' '}
          <a className="link" href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">
            myaccount.google.com/permissions
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection title="Cookies and browser storage">
        <ul>
          <li>One session cookie that keeps you signed in. It is required for the dashboard to work.</li>
          <li>
            A short-lived cookie (10 minutes) during Google sign-in, to make sure the reply really came from Google.
          </li>
          <li>
            A short-lived cookie (10 minutes) while you enter a two-step sign-in code, if you turned two-step sign-in
            on.
          </li>
          <li>Your light or dark theme choice, saved in your browser only.</li>
        </ul>
        <p>There are no advertising, analytics or third-party cookies.</p>
      </LegalSection>

      <LegalSection title="Who else handles your information">
        <p>We use these service providers to run DeadLetter. Each one only processes data to provide its service:</p>
        <ul>
          <li>Render: hosts the website, API and background worker (Singapore).</li>
          <li>Supabase: the PostgreSQL database that stores the data above (Singapore).</li>
          <li>Redis Cloud: short-lived queue and cache data (Singapore).</li>
          <li>Brevo: delivers emails (your email address and the email content).</li>
          <li>Sentry: receives error reports about the app itself.</li>
          <li>Google: only if you choose to sign in with Google.</li>
          <li>UptimeRobot and cron-job.org: check that the site is up. They receive no personal data.</li>
          <li>
            Have I Been Pwned: when you choose a password, we check whether it appeared in a known data breach. Only the
            first 5 characters of a one-way hash of the password are sent, never the password itself or your email.
          </li>
        </ul>
        <p>
          We may also disclose information if the law requires it, or to protect the service and its users from abuse.
        </p>
      </LegalSection>

      <LegalSection title="How long we keep it">
        <ul>
          <li>
            Job history, payloads, errors and logs: up to {FREE.retentionDays} days, then deleted automatically (sooner
            if the free database runs short of space).
          </li>
          <li>Audit log entries: one year.</li>
          <li>Sessions: until you sign out or they expire.</li>
          <li>Your account and workspace: until you delete them.</li>
        </ul>
        <p>Our providers may keep backups for a short time after deletion before they are overwritten.</p>
      </LegalSection>

      <LegalSection title="Your choices">
        <ul>
          <li>
            <strong>See your data:</strong> Account → &quot;Download my data&quot; gives you a copy of everything stored
            about your account.
          </li>
          <li>
            <strong>Correct it:</strong> change your name on the Account page.
          </li>
          <li>
            <strong>Delete it:</strong> Account → &quot;Delete account&quot; removes your account, and every
            organization where you are the only member, with its projects and jobs.
          </li>
          <li>
            <strong>Sign out everywhere:</strong> the Account page lists your sessions and can end any of them.
          </li>
        </ul>
        <p>
          For anything else, including questions about this policy, contact <Contact />.
        </p>
      </LegalSection>

      <LegalSection title="Security">
        <p>
          All traffic uses HTTPS. Passwords are hashed with Argon2id; session tokens, API keys and email links are
          stored only as hashes; webhook secrets are encrypted. No system is perfectly secure, so please report any
          problem you find through the security policy in the source repository.
        </p>
      </LegalSection>

      <LegalSection title="Children">
        <p>DeadLetter is a tool for software developers and is not meant for anyone under 16.</p>
      </LegalSection>

      <LegalSection title="Changes to this policy">
        <p>
          If this policy changes, we will update this page and the date at the top. For important changes we will also
          tell signed-in users in the app or by email.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
