import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import {
  AlertsScreen,
  ConnectScreen,
  ErrorsScreen,
  JOB_ROWS,
  JobsScreen,
  KeysScreen,
  RetryScreen,
  SignupScreen,
  WORKER_CODE,
  type TourState,
} from './screens';

/**
 * The landing page's product tour. Copies of the real DeadLetter screens (see screens.tsx) are driven by a short
 * script per step: a pointer moves to a field or button, clicks it, and types, the way a person would. The panel
 * beside the screen says what each step is for and ticks off each action as it happens. The easy steps (sign up,
 * key, install) go quickly; the ones that need explaining (jobs, errors, alerts, retry) take their time.
 * With reduced motion nothing plays by itself, and picking a step shows its end state at once.
 */

/** The size the screens are laid out at; the stage is scaled to fit its column. */
const STAGE_W = 1180;
const STAGE_H = 700;

type Ctx = {
  /** Marks action `n` of the step as the one happening now (the ones before it are done). */
  at: (n: number) => void;
  /** Moves the pointer to the element marked data-t={target}. */
  move: (target: string) => Promise<void>;
  /** Presses the element under the pointer. */
  click: (target: string) => Promise<void>;
  /** Moves to a text box, clicks it and types into it, one letter at a time. */
  type: (target: string, field: keyof TourState, text: string) => Promise<void>;
  set: (patch: Partial<TourState>) => void;
  wait: (ms: number) => Promise<void>;
};

type Step = {
  title: string;
  path: string;
  /** Why this step matters, in plain words. */
  why: string;
  /** What the pointer does, one line per action. */
  actions: string[];
  /** quick: a routine step, done briskly. slow: worth a closer look. */
  pace: 'quick' | 'slow';
  /** How long the finished step stays up before the next one. */
  hold: number;
  screen: (s: TourState) => ReactNode;
  run: (c: Ctx) => Promise<void>;
};

const PACE = {
  quick: { move: 420, perChar: 22 },
  slow: { move: 700, perChar: 40 },
};

const PASSWORD = 'Receipts-2026!';

const STEPS: Step[] = [
  {
    title: 'Sign up',
    path: '/signup',
    why: 'Make a free account. It takes a few seconds, and Google sign-in works too.',
    actions: ['Type your name and email', 'Pick a password: each rule turns green', 'Click Create account'],
    pace: 'quick',
    hold: 400,
    screen: (s) => <SignupScreen s={s} />,
    run: async (c) => {
      c.at(0);
      await c.wait(200);
      await c.type('name', 'name', 'Asha Rao');
      await c.type('email', 'email', 'asha@acme.dev');
      c.at(1);
      c.set({ scrollY: 150 });
      await c.wait(300);
      await c.type('pw', 'pw', PASSWORD);
      await c.type('pw2', 'pw2', PASSWORD);
      c.at(2);
      await c.move('create');
      await c.click('create');
      c.set({ focus: undefined, creating: true });
      await c.wait(450);
    },
  },
  {
    title: 'Get a key',
    path: '/checkout/keys',
    why: 'An API key lets your app send its jobs to this project. It is shown only once, so copy it.',
    actions: ['Click New key and name it', 'Click Create key', 'Copy the key and keep it secret'],
    pace: 'quick',
    hold: 400,
    screen: (s) => <KeysScreen s={s} />,
    run: async (c) => {
      c.at(0);
      await c.wait(200);
      await c.move('new-key');
      await c.click('new-key');
      c.set({ keyDialog: 'new' });
      await c.wait(250);
      await c.type('key-name', 'keyName', 'production workers');
      c.at(1);
      await c.move('create-key');
      await c.click('create-key');
      c.set({ keyDialog: 'reveal', keyRow: true, focus: undefined });
      await c.wait(400);
      c.at(2);
      await c.move('copy-key');
      await c.click('copy-key');
      c.set({ keyCopied: true });
      await c.wait(450);
      await c.move('saved-it');
      await c.click('saved-it');
      c.set({ keyDialog: undefined });
      await c.wait(250);
    },
  },
  {
    title: 'Connect',
    path: '/checkout/docs',
    why: 'Install the SDK and add two lines to your worker. That is all the code you write.',
    actions: ['Copy the install command', 'Add two lines to your worker'],
    pace: 'quick',
    hold: 1000,
    screen: (s) => <ConnectScreen s={s} />,
    run: async (c) => {
      c.at(0);
      await c.wait(200);
      await c.move('copy-install');
      await c.click('copy-install');
      c.set({ installCopied: true });
      await c.wait(300);
      c.at(1);
      for (let i = 1; i <= WORKER_CODE.length; i += 8) {
        c.set({ codeChars: i });
        await c.wait(18);
      }
      c.set({ codeChars: WORKER_CODE.length });
    },
  },
  {
    title: 'Watch jobs',
    path: '/checkout/jobs',
    why: 'Every job your app runs shows up here within seconds. "Dead letter" means a job failed every try and gave up.',
    actions: [
      'Jobs appear live as your app runs them',
      'The red number counts jobs that need you',
      'Click Failed to see only those',
    ],
    pace: 'slow',
    hold: 2000,
    screen: (s) => <JobsScreen s={s} />,
    run: async (c) => {
      c.at(0);
      for (let i = 1; i <= JOB_ROWS; i++) {
        c.set({ jobRows: i });
        await c.wait(280);
      }
      c.at(1);
      await c.move('jobs-badge');
      await c.wait(1300);
      c.at(2);
      await c.move('failed-filter');
      await c.click('failed-filter');
      c.set({ failedView: true });
    },
  },
  {
    title: 'Find the cause',
    path: '/checkout/errors',
    why: 'Failures with the same cause are grouped. These 12 failures are one problem: the email server timed out.',
    actions: ['Same failures become one group', 'Open the stack trace', 'See the exact line that broke'],
    pace: 'slow',
    hold: 2200,
    screen: (s) => <ErrorsScreen s={s} />,
    run: async (c) => {
      c.at(0);
      await c.wait(300);
      await c.move('error-group');
      await c.wait(1500);
      c.at(1);
      await c.move('stack-toggle');
      await c.click('stack-toggle');
      c.set({ stackOpen: true });
      await c.wait(400);
      c.at(2);
      await c.move('stack-line');
    },
  },
  {
    title: 'Get alerts',
    path: '/checkout/alerts',
    why: 'No need to keep watching. One rule tells your team the moment a job gives up.',
    actions: [
      'Click New rule',
      'Tick Email so the team gets mailed too',
      'Click Create rule',
      'A job gives up: the bell rings',
    ],
    pace: 'slow',
    hold: 2000,
    screen: (s) => <AlertsScreen s={s} />,
    run: async (c) => {
      c.at(0);
      await c.wait(300);
      await c.move('new-rule');
      await c.click('new-rule');
      c.set({ ruleDialog: true });
      await c.wait(500);
      c.at(1);
      await c.move('rule-email');
      await c.click('rule-email');
      c.set({ ruleEmail: true });
      await c.wait(400);
      c.at(2);
      await c.move('create-rule');
      await c.click('create-rule');
      c.set({ ruleDialog: false, ruleSaved: true });
      await c.wait(900);
      c.at(3);
      c.set({ alertFired: true });
      await c.wait(500);
      await c.move('bell');
      await c.click('bell');
      c.set({ bellOpen: true });
    },
  },
  {
    title: 'Retry',
    path: '/checkout/jobs/receipt-2041',
    why: 'Once the cause is fixed, retry the job. It runs again on your own servers and you see each attempt.',
    actions: ['This job failed 3 times', 'Click Retry', 'Attempt 4 runs', 'Done: it completed'],
    pace: 'slow',
    hold: 2500,
    screen: (s) => <RetryScreen s={s} />,
    run: async (c) => {
      c.at(0);
      await c.wait(1200);
      c.at(1);
      await c.move('retry');
      await c.click('retry');
      c.set({ retry: 'retrying', toast: 'Retry scheduled' });
      c.at(2);
      await c.wait(1800);
      c.set({ retry: 'done' });
      c.at(3);
      await c.wait(900);
      c.set({ toast: undefined });
    },
  },
];

class Stopped extends Error {}
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function ProductTour() {
  const [step, setStep] = useState(0);
  const [action, setAction] = useState(0);
  const [state, setState] = useState<TourState>({});
  const [pointer, setPointer] = useState({ x: STAGE_W * 0.62, y: STAGE_H * 0.7, ms: 0 });
  const [clickAt, setClickAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);
  const [scale, setScale] = useState(0.8);
  const [instant] = useState(prefersReducedMotion);

  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const run = useRef(0);
  const playingRef = useRef(false);
  const visible = useRef(false);
  const started = useRef(false);

  // Fit the stage to its column.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(el.clientWidth / STAGE_W);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const play = useCallback(
    async (index: number) => {
      const token = ++run.current;
      const alive = () => {
        if (run.current !== token) throw new Stopped();
      };
      const held = () => !playingRef.current || !visible.current;
      let pace = PACE.quick;
      /** Waits `ms` of playing time: it stops counting while paused, and ends at once when another run starts. */
      const wait = async (ms: number) => {
        if (instant) return alive();
        let left = ms;
        while (left > 0 || held()) {
          const t = performance.now();
          await new Promise((r) => setTimeout(r, 30));
          alive();
          if (!held()) left -= performance.now() - t;
        }
      };
      const set = (patch: Partial<TourState>) => {
        alive();
        setState((s) => ({ ...s, ...patch }));
      };
      const at = (n: number) => {
        alive();
        setAction(n);
      };
      const move = async (target: string) => {
        await nextFrame();
        alive();
        const el = stage.current?.querySelector<HTMLElement>(`[data-t="${target}"]`);
        const root = stage.current?.getBoundingClientRect();
        if (!el || !root) return;
        const r = el.getBoundingClientRect();
        const k = root.width / STAGE_W;
        // Text boxes are clicked near the start of the text, everything else in the middle.
        const x = el.hasAttribute('data-input') ? r.left - root.left + 28 * k : r.left - root.left + r.width / 2;
        const y = r.top - root.top + r.height / 2;
        setPointer({ x: x / k, y: y / k, ms: instant ? 0 : pace.move });
        await wait(pace.move + 60);
      };
      const click = async (target: string) => {
        set({ pressed: target });
        if (!instant) setClickAt((n) => n + 1);
        await wait(140);
        set({ pressed: undefined });
        await wait(100);
      };
      const type = async (target: string, field: keyof TourState, text: string) => {
        await move(target);
        await click(target);
        set({ focus: target });
        if (instant) return set({ [field]: text });
        for (let i = 1; i <= text.length; i++) {
          set({ [field]: text.slice(0, i) });
          await wait(pace.perChar + ((i * 37) % 15));
        }
        await wait(80);
      };

      try {
        // Play from this step to the end, one step after another.
        for (let i = index; i < STEPS.length; i++) {
          alive();
          pace = PACE[STEPS[i]!.pace];
          setStep(i);
          setAction(0);
          setFinished(false);
          setState({});
          await STEPS[i]!.run({ at, move, click, type, set, wait });
          set({ focus: undefined });
          setAction(STEPS[i]!.actions.length);
          if (instant) return;
          await wait(STEPS[i]!.hold);
        }
        setFinished(true);
        setPlaying(false);
        playingRef.current = false;
      } catch (e) {
        if (!(e instanceof Stopped)) throw e;
      }
    },
    [instant],
  );

  const setPlay = (p: boolean) => {
    playingRef.current = p;
    setPlaying(p);
  };

  // Show the first step; start playing by itself the first time it scrolls into view.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    void play(0);
    const seen = new IntersectionObserver(
      (entries) => {
        visible.current = entries.some((e) => e.isIntersecting);
        if (visible.current && !started.current && !instant) {
          started.current = true;
          playingRef.current = true;
          setPlaying(true);
        }
      },
      { threshold: 0.35 },
    );
    seen.observe(el);
    const runs = run;
    return () => {
      seen.disconnect();
      runs.current++; // stop the script
    };
  }, [play, instant]);

  const goTo = (i: number) => {
    started.current = true;
    if (!instant) setPlay(true);
    void play(Math.max(0, Math.min(STEPS.length - 1, i)));
  };
  const toggle = () => {
    if (finished) return goTo(0);
    started.current = true;
    setPlay(!playingRef.current);
  };

  const current = STEPS[step]!;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="overflow-hidden rounded-xl border border-line bg-panel shadow-xl">
          <div aria-hidden className="flex items-center gap-3 border-b border-line bg-panel-2 px-4 py-2.5">
            <span className="flex gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
            </span>
            <span className="mx-auto w-full max-w-md truncate rounded-md border border-line bg-panel px-3 py-1 text-center font-mono text-xs text-muted">
              deadletter.onrender.com{current.path}
            </span>
            <span className="w-12" />
          </div>
          <div ref={box} className="relative overflow-hidden" style={{ height: STAGE_H * scale }}>
            <div
              ref={stage}
              aria-hidden
              inert
              className="absolute top-0 left-0 origin-top-left overflow-hidden select-none"
              style={{ width: STAGE_W, height: STAGE_H, transform: `scale(${scale})` }}
            >
              <div key={step} className="dl-tour-screen h-full">
                {current.screen(state)}
              </div>
              {!instant && (
                <div
                  className="dl-tour-pointer pointer-events-none absolute top-0 left-0 z-50"
                  style={{
                    transform: `translate(${pointer.x}px, ${pointer.y}px)`,
                    transitionDuration: `${pointer.ms}ms`,
                  }}
                >
                  {clickAt > 0 && <span key={`r${clickAt}`} className="dl-tour-click" />}
                  <svg
                    key={`p${clickAt}`}
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    className="dl-tour-arrow drop-shadow-md"
                  >
                    <path
                      d="M4 2.5 19.5 12l-7 1.6L9 20.5z"
                      fill="#fff"
                      stroke="#111"
                      strokeWidth="1.6"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="card flex flex-col p-5">
          <p className="font-mono text-xs font-semibold text-brand">
            Step {step + 1} of {STEPS.length}
          </p>
          <h3 key={`h${step}`} className="dl-tour-text mt-1 text-xl font-bold tracking-tight">
            {current.title}
          </h3>
          <p key={`w${step}`} className="dl-tour-text mt-2 text-sm leading-relaxed text-muted">
            {current.why}
          </p>
          <ol key={`a${step}`} className="mt-4 flex flex-col gap-2.5 border-t border-line pt-4">
            {current.actions.map((a, i) => {
              const done = i < action;
              const now = i === action;
              return (
                <li
                  key={a}
                  className={`flex items-start gap-2.5 text-sm transition-colors ${
                    done ? 'text-fg' : now ? 'font-semibold text-fg' : 'text-muted'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold transition-colors ${
                      done
                        ? 'bg-brand text-brand-fg'
                        : now
                          ? 'dl-tour-now border-2 border-brand text-brand'
                          : 'border border-line text-muted'
                    }`}
                  >
                    {done ? <Check aria-hidden className="h-3 w-3" /> : i + 1}
                  </span>
                  {a}
                </li>
              );
            })}
          </ol>
          <div className="mt-auto flex items-center gap-1.5 pt-5">
            <button
              type="button"
              onClick={() => goTo(step - 1)}
              disabled={step === 0}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-panel hover:bg-panel-2 disabled:opacity-40"
            >
              <ChevronLeft aria-hidden className="h-4 w-4" />
              <span className="sr-only">Previous step</span>
            </button>
            {!instant && (
              <button
                type="button"
                onClick={toggle}
                className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-sm font-semibold hover:bg-panel-2"
              >
                {finished ? (
                  <>
                    <RotateCcw aria-hidden className="h-4 w-4" /> Watch again
                  </>
                ) : playing ? (
                  <>
                    <Pause aria-hidden className="h-4 w-4" /> Pause
                  </>
                ) : (
                  <>
                    <Play aria-hidden className="h-4 w-4" /> Play
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => goTo(step + 1)}
              disabled={step === STEPS.length - 1}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-panel hover:bg-panel-2 disabled:opacity-40"
            >
              <ChevronRight aria-hidden className="h-4 w-4" />
              <span className="sr-only">Next step</span>
            </button>
          </div>
        </div>
      </div>

      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <button
              type="button"
              onClick={() => goTo(i)}
              aria-current={i === step ? 'step' : undefined}
              className={`flex h-full w-full flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                i === step
                  ? 'border-brand/60 bg-brand-soft text-fg'
                  : 'border-line bg-panel text-muted hover:border-brand/40 hover:text-fg'
              }`}
            >
              <span className="font-mono text-[11px]">{String(i + 1).padStart(2, '0')}</span>
              <span className="text-sm font-semibold">
                <span className="sr-only">Step {i + 1}: </span>
                {s.title}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
