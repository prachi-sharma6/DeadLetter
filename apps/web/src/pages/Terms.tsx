import { Link } from 'react-router';
import { PLAN_LIMITS } from '@deadletter/shared/plans';
import { Contact, LegalPage, LegalSection } from '../components/LegalPage';

const FREE = PLAN_LIMITS.FREE;

/** Public terms of service, in plain words. */
export default function Terms() {
  return (
    <LegalPage
      title="Terms of Service"
      intro={
        <p>
          These terms apply when you create an account on DeadLetter, use the dashboard, or send data to its API. By
          doing so you agree to them. If you use DeadLetter for a company, you agree on its behalf.
        </p>
      }
    >
      <LegalSection title="The service">
        <p>
          DeadLetter records the background jobs your app reports, groups failures by cause, sends alerts and lets you
          retry jobs. It is offered free of charge, within the limits of the free plan: {FREE.projectsPerOrg} projects
          and {FREE.membersPerOrg} members per organization, {FREE.jobsPerProjectPerDay.toLocaleString('en')} jobs per
          project per day, {FREE.retentionDays} days of history and {FREE.maxPayloadBytes / 1024} KB per payload. These
          limits may change.
        </p>
        <p>
          It runs on free hosting. There is no uptime guarantee, the first request after a quiet period can be slow, and
          DeadLetter should not be the only place where important data lives.
        </p>
      </LegalSection>

      <LegalSection title="Your account">
        <ul>
          <li>Give a real email address and keep your password and API keys safe.</li>
          <li>You are responsible for what happens under your account and your organizations.</li>
          <li>Tell us quickly if you think your account or an API key has been misused.</li>
          <li>You must be at least 16 years old.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Your data">
        <p>
          The data your app sends stays yours. You let DeadLetter store and process it only to provide the service to
          you: showing it, grouping it, alerting on it and running the retries you ask for. How we handle personal
          information is described in the{' '}
          <Link to="/privacy" className="link">
            Privacy Policy
          </Link>
          .
        </p>
        <p>
          You are responsible for having the right to send that data. Do not send passwords, payment card numbers,
          health records or other sensitive personal data in job payloads, errors or logs.
        </p>
      </LegalSection>

      <LegalSection title="Acceptable use">
        <p>Do not use DeadLetter to:</p>
        <ul>
          <li>break the law or store content you have no right to;</li>
          <li>attack, probe or overload the service, or try to reach other users&apos; data;</li>
          <li>get around rate limits or plan limits, for example with many accounts;</li>
          <li>send malware, spam, or anything meant to harm others.</li>
        </ul>
        <p>
          We may limit, suspend or delete accounts that break these rules, and will tell you why when we reasonably can.
        </p>
      </LegalSection>

      <LegalSection title="Ending your use">
        <p>
          You can stop at any time and delete your account from the Account page. We may stop offering the service; if
          we do, we will give notice in the app where possible so you can download your data first.
        </p>
      </LegalSection>

      <LegalSection title="No warranty">
        <p>
          DeadLetter is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind. We do
          not promise that it will be uninterrupted, error-free, or that alerts and retries will always run on time.
        </p>
      </LegalSection>

      <LegalSection title="Limitation of liability">
        <p>
          To the extent the law allows, DeadLetter and its operator are not liable for indirect or consequential losses,
          lost profits or lost data, and total liability for any claim is limited to the amount you paid for the service
          in the previous twelve months (which, on the free plan, is zero).
        </p>
      </LegalSection>

      <LegalSection title="Open source">
        <p>
          DeadLetter&apos;s source code is published on GitHub. These terms cover the hosted service at this address,
          not the code.
        </p>
      </LegalSection>

      <LegalSection title="Changes and contact">
        <p>
          We may update these terms. The date at the top shows the latest version; important changes will be announced
          in the app. Continuing to use DeadLetter after a change means you accept it. Questions: <Contact />.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
