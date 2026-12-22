import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toDataURL } from 'qrcode';
import { ApiError, api } from '../lib/api';
import { PasswordInput } from './PasswordFields';
import { Badge, Button, Dialog, Field, FormError, Section, useToast } from './ui';

interface MfaStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesLeft: number;
  available: boolean;
}

/** Account page: turn two-step sign-in (authenticator app) on or off, and manage recovery codes. */
export function TwoStepSection({ hasPassword }: { hasPassword: boolean }) {
  const status = useQuery({ queryKey: ['mfa'], queryFn: () => api<MfaStatus>('/auth/mfa') });
  const [dialog, setDialog] = useState<'setup' | 'disable' | 'codes' | null>(null);
  const s = status.data;
  return (
    <Section
      title="Two-step sign-in"
      description="Ask for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy...) every time you sign in, so a stolen password alone is not enough."
      actions={s?.enabled ? <Badge tone="ok">On</Badge> : s ? <Badge>Off</Badge> : undefined}
    >
      {s && !s.available && <p className="text-sm text-muted">Two-step sign-in is not available on this server yet.</p>}
      {s?.available && !s.enabled && (
        <Button variant="primary" onClick={() => setDialog('setup')}>
          Turn on two-step sign-in
        </Button>
      )}
      {s?.enabled && (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Recovery codes left: <strong>{s.recoveryCodesLeft}</strong> of 10.{' '}
            {s.recoveryCodesLeft <= 3 && <span className="text-bad">Make new ones so you cannot get locked out.</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDialog('codes')}>Make new recovery codes</Button>
            <Button variant="danger" onClick={() => setDialog('disable')}>
              Turn off
            </Button>
          </div>
        </div>
      )}
      {dialog === 'setup' && <SetupDialog hasPassword={hasPassword} onClose={() => setDialog(null)} />}
      {dialog === 'disable' && (
        <ConfirmDialog kind="disable" hasPassword={hasPassword} onClose={() => setDialog(null)} />
      )}
      {dialog === 'codes' && <ConfirmDialog kind="codes" hasPassword={hasPassword} onClose={() => setDialog(null)} />}
    </Section>
  );
}

function useRefreshMfa() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['mfa'] });
    void qc.invalidateQueries({ queryKey: ['me'] });
  };
}

/** Step 1 password → step 2 scan and type a code → step 3 save the recovery codes. */
function SetupDialog({ hasPassword, onClose }: { hasPassword: boolean; onClose: () => void }) {
  const refresh = useRefreshMfa();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [qr, setQr] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () =>
      api<{ secret: string; otpauthUrl: string }>('/auth/mfa/setup', { method: 'POST', body: { password } }),
  });
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>('/auth/mfa/enable', { method: 'POST', body: { code } }),
    onSuccess: refresh,
  });
  const setup = start.data;
  useEffect(() => {
    if (!setup) return;
    // Drawn in the browser: the secret never goes to a QR-code service.
    void toDataURL(setup.otpauthUrl, { margin: 1, width: 192 }).then(setQr);
  }, [setup]);

  const startFields = start.error instanceof ApiError ? start.error.fields : {};
  const enableFields = enable.error instanceof ApiError ? enable.error.fields : {};

  if (enable.data) {
    return (
      <Dialog
        open
        onClose={onClose}
        title="Save your recovery codes"
        footer={
          <Button variant="primary" onClick={onClose}>
            I saved them
          </Button>
        }
      >
        <RecoveryCodes codes={enable.data.recoveryCodes} />
      </Dialog>
    );
  }

  if (!setup) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      start.mutate();
    };
    return (
      <Dialog open onClose={onClose} title="Turn on two-step sign-in">
        <form onSubmit={submit} className="flex flex-col gap-3 text-sm">
          <p>You need an authenticator app on your phone. {hasPassword && 'First, confirm your password.'}</p>
          <FormError message={start.error && !Object.keys(startFields).length ? start.error.message : null} />
          {hasPassword && (
            <Field label="Your password" error={startFields.password}>
              {(a) => (
                <PasswordInput
                  {...a}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={start.isPending} disabled={hasPassword && !password}>
              Continue
            </Button>
          </div>
        </form>
      </Dialog>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    enable.mutate();
  };
  return (
    <Dialog open onClose={onClose} title="Scan with your authenticator app">
      <form onSubmit={submit} className="flex flex-col gap-3 text-sm">
        <ol className="list-decimal space-y-1 pl-5">
          <li>In the app, add an account and scan this QR code.</li>
          <li>Type the 6-digit code the app shows.</li>
        </ol>
        <div className="flex justify-center">
          {qr ? (
            <img src={qr} alt="QR code for your authenticator app" width={192} height={192} className="rounded-md" />
          ) : (
            <div className="size-48 rounded-md bg-panel-2" aria-hidden />
          )}
        </div>
        <details>
          <summary className="cursor-pointer text-muted">Can't scan? Enter this key instead</summary>
          <code className="mt-1 block break-all rounded-md bg-panel-2 px-2 py-1 font-mono text-xs">
            {setup.secret.match(/.{1,4}/g)?.join(' ')}
          </code>
        </details>
        <FormError message={enable.error && !Object.keys(enableFields).length ? enable.error.message : null} />
        <Field label="6-digit code" error={enableFields.code}>
          {(a) => (
            <input
              {...a}
              className="input font-mono tracking-widest"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={enable.isPending} disabled={code.length !== 6}>
            Turn on
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Turning it off and making new recovery codes both need the password (if any) and a current code. */
function ConfirmDialog({
  kind,
  hasPassword,
  onClose,
}: {
  kind: 'disable' | 'codes';
  hasPassword: boolean;
  onClose: () => void;
}) {
  const refresh = useRefreshMfa();
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const act = useMutation({
    mutationFn: () =>
      api<{ recoveryCodes?: string[] }>(kind === 'disable' ? '/auth/mfa/disable' : '/auth/mfa/recovery-codes', {
        method: 'POST',
        body: { password, code },
      }),
    onSuccess: () => {
      refresh();
      if (kind === 'disable') {
        toast('Two-step sign-in is off');
        onClose();
      }
    },
  });
  const fields = act.error instanceof ApiError ? act.error.fields : {};
  if (act.data?.recoveryCodes) {
    return (
      <Dialog
        open
        onClose={onClose}
        title="Your new recovery codes"
        footer={
          <Button variant="primary" onClick={onClose}>
            I saved them
          </Button>
        }
      >
        <RecoveryCodes codes={act.data.recoveryCodes} />
      </Dialog>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.mutate();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={kind === 'disable' ? 'Turn off two-step sign-in?' : 'Make new recovery codes?'}
    >
      <form onSubmit={submit} className="flex flex-col gap-3 text-sm">
        <p>
          {kind === 'disable'
            ? 'Signing in will only need your password (or Google) again.'
            : 'Your old recovery codes stop working.'}
        </p>
        <FormError message={act.error && !Object.keys(fields).length ? act.error.message : null} />
        {hasPassword && (
          <Field label="Your password" error={fields.password}>
            {(a) => (
              <PasswordInput
                {...a}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Code from your app (or a recovery code)" error={fields.code}>
          {(a) => (
            <input
              {...a}
              className="input font-mono tracking-widest"
              autoComplete="one-time-code"
              maxLength={20}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={kind === 'disable' ? 'danger' : 'primary'}
            loading={act.isPending}
            disabled={!code || (hasPassword && !password)}
          >
            {kind === 'disable' ? 'Turn off' : 'Make new codes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const toast = useToast();
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`DeadLetter recovery codes\n\n${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'deadletter-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        If you lose your phone, each of these codes signs you in once. Keep them somewhere safe, like a password
        manager. <strong>They are shown only now.</strong>
      </p>
      <ul className="grid grid-cols-2 gap-1 rounded-md bg-panel-2 p-3 font-mono" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => toast('Copied'),
              () => toast('Could not copy; select the codes instead', 'bad'),
            )
          }
        >
          Copy
        </Button>
        <Button size="sm" onClick={download}>
          Download .txt
        </Button>
      </div>
    </div>
  );
}
