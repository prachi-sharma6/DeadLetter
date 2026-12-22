import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import data from './shots.json';

/**
 * The landing page's product tour: the real DeadLetter screens, one step at a time, with a pointer that moves to
 * each button and clicks it. Not a video: visitors can pause, step back and forth, or jump to any step.
 *
 * The screenshots and the button positions come from scripts/capture-tour.ts, which drives the real app.
 * Run it again after the screens change.
 */

type ShotName = keyof typeof data.shots;
/**
 * How long to stay on a screen. Routine clicks go by quickly; the screens that explain what DeadLetter is for
 * (the failed jobs, the cause, the retry that worked) stay up longer so they can be read.
 */
type Pace = 'quick' | 'normal' | 'slow';
type Frame = { shot: ShotName; pace: Pace; path: string; text: string };
type Step = { title: string; summary: string; frames: Frame[] };

const STEPS: Step[] = [
  {
    title: 'Sign up',
    summary: 'Create your free account',
    frames: [
      {
        shot: 'signup',
        pace: 'normal',
        path: '/signup',
        text: 'Type your name, your email and a password. The ticks turn green as your password gets strong enough. Then click Create account.',
      },
      {
        shot: 'overview-new',
        pace: 'quick',
        path: '/checkout',
        text: 'You land on your first project. A short checklist shows the three things to do next. Click API keys at the top.',
      },
    ],
  },
  {
    title: 'Get a key',
    summary: 'Get an API key for your app',
    frames: [
      {
        shot: 'keys',
        pace: 'quick',
        path: '/checkout/keys',
        text: 'An API key is like a password for your app. It lets your app send its jobs to DeadLetter. Click New key.',
      },
      {
        shot: 'keys-new',
        pace: 'quick',
        path: '/checkout/keys',
        text: 'Give the key a name so you remember where it is used, then click Create key.',
      },
      {
        shot: 'keys-copy',
        pace: 'normal',
        path: '/checkout/keys',
        text: 'Copy the key and keep it somewhere safe. It is only shown once.',
      },
    ],
  },
  {
    title: 'Connect',
    summary: 'Connect your app',
    frames: [
      {
        shot: 'connect',
        pace: 'normal',
        path: '/checkout/setup',
        text: 'Open Setup & SDK. Copy the install command and add a few lines to your app. The page shows you exactly what to paste.',
      },
      {
        shot: 'connect-copied',
        pace: 'slow',
        path: '/checkout/setup',
        text: 'That is all the setup. From now on, every background job your app runs shows up in DeadLetter by itself.',
      },
    ],
  },
  {
    title: 'Watch jobs',
    summary: 'See every job in one list',
    frames: [
      {
        shot: 'jobs',
        pace: 'normal',
        path: '/checkout/jobs',
        text: 'The Jobs page lists every job: what ran, what finished and what failed. Click Failed to see only the problems.',
      },
      {
        shot: 'jobs-failed',
        pace: 'slow',
        path: '/checkout/jobs?status=failed',
        text: 'Now only the jobs that need you are left. “Dead letter” means a job used up all its retries and stopped.',
      },
    ],
  },
  {
    title: 'Find the cause',
    summary: 'Find out why it failed',
    frames: [
      {
        shot: 'errors',
        pace: 'slow',
        path: '/checkout/errors',
        text: 'Errors puts failures with the same cause together, so 12 failures become one problem to fix. Click to see the details.',
      },
      {
        shot: 'errors-open',
        pace: 'slow',
        path: '/checkout/errors',
        text: 'The stack trace points to the exact line of code that broke. Here, the email server timed out.',
      },
    ],
  },
  {
    title: 'Get alerts',
    summary: 'Get told when something breaks',
    frames: [
      {
        shot: 'alerts',
        pace: 'quick',
        path: '/checkout/alerts',
        text: 'You do not have to keep checking. On the Alerts page, click New rule.',
      },
      {
        shot: 'alerts-new',
        pace: 'normal',
        path: '/checkout/alerts',
        text: 'Choose when to be told, like “a job runs out of retries”. Tick Email to get the alert in your inbox.',
      },
      {
        shot: 'alerts-email',
        pace: 'quick',
        path: '/checkout/alerts',
        text: 'Click Create rule.',
      },
      {
        shot: 'alerts-saved',
        pace: 'normal',
        path: '/checkout/alerts',
        text: 'Done. Next time a job fails for good, your team hears about it within seconds.',
      },
    ],
  },
  {
    title: 'Retry',
    summary: 'Fix it with one click',
    frames: [
      {
        shot: 'retry',
        pace: 'normal',
        path: '/checkout/jobs/receipt-2041',
        text: 'Once the email server is back, open the failed job and click Retry.',
      },
      {
        shot: 'retry-waiting',
        pace: 'quick',
        path: '/checkout/jobs/receipt-2041',
        text: 'DeadLetter asks your app to run the job again.',
      },
      {
        shot: 'retry-done',
        pace: 'slow',
        path: '/checkout/jobs/receipt-2041',
        text: 'The job ran again and completed. The customer gets their receipt, and nobody had to dig through logs.',
      },
    ],
  },
];

const IMAGES = import.meta.glob<string>('./*.webp', { eager: true, query: '?url', import: 'default' });
const imageOf = (shot: ShotName) => IMAGES[`./${shot}.webp`]!;

/** Every frame in order, with the step it belongs to. */
const FRAMES = STEPS.flatMap((step, s) =>
  step.frames.map((frame, f) => ({ ...frame, step: s, first: f === 0, target: data.shots[frame.shot].target })),
);
const firstFrameOf = (step: number) => FRAMES.findIndex((f) => f.step === step);

// Timing of one frame, in milliseconds.
const TIMING: Record<Pace, { settle: number; move: number; read: number }> = {
  // settle: look at the new screen before moving; move: the pointer's trip to the button; read: a frame
  // with nothing to click.
  quick: { settle: 250, move: 650, read: 1500 },
  normal: { settle: 700, move: 850, read: 2600 },
  slow: { settle: 2200, move: 950, read: 4500 },
};
const PRESS = 400; // the click

type Phase = 'look' | 'move' | 'press';

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function ProductTour() {
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('look');
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(false);
  const started = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);

  // Load the screenshots only when the tour is close, and play only while it is on screen.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const nearBy = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), {
      rootMargin: '800px 0px',
    });
    const onScreen = new IntersectionObserver(
      (e) => {
        const seen = e.some((x) => x.isIntersecting);
        setVisible(seen);
        // Start by itself the first time it scrolls into view, unless the visitor prefers less motion.
        if (seen && !started.current) {
          started.current = true;
          if (!prefersReducedMotion()) setPlaying(true);
        }
      },
      { threshold: 0.3 },
    );
    nearBy.observe(el);
    onScreen.observe(el);
    return () => {
      nearBy.disconnect();
      onScreen.disconnect();
    };
  }, []);

  const frame = FRAMES[index]!;

  // On narrow screens the step list scrolls sideways: keep the current step in sight.
  useEffect(() => {
    const ol = list.current;
    const item = ol?.children[frame.step] as HTMLElement | undefined;
    if (ol && item && ol.scrollWidth > ol.clientWidth) ol.scrollTo({ left: item.offsetLeft - 8, behavior: 'smooth' });
  }, [frame.step]);
  const last = index === FRAMES.length - 1;

  const goTo = useCallback((i: number) => {
    setIndex(Math.max(0, Math.min(FRAMES.length - 1, i)));
    setPhase('look');
    setFinished(false);
  }, []);

  // The timeline of one frame: look, move the pointer to the button, click, show the next screen.
  useEffect(() => {
    if (!playing || !visible) return;
    let wait: number;
    let next: () => void;
    if (!frame.target) {
      wait = TIMING[frame.pace].read;
      next = () => {
        if (last) {
          setPlaying(false);
          setFinished(true);
        } else goTo(index + 1);
      };
    } else if (phase === 'look') {
      wait = TIMING[frame.pace].settle;
      next = () => setPhase('move');
    } else if (phase === 'move') {
      wait = TIMING[frame.pace].move + 250;
      next = () => setPhase('press');
    } else {
      wait = PRESS;
      next = () => goTo(index + 1);
    }
    const timer = window.setTimeout(next, wait);
    return () => window.clearTimeout(timer);
  }, [playing, visible, phase, index, frame.target, frame.pace, last, goTo]);

  // Where the pointer is: on this frame's button once it has moved there, otherwise where it last clicked.
  const lastTarget = useMemo(() => {
    for (let i = index - 1; i >= 0; i--) if (FRAMES[i]!.target) return FRAMES[i]!.target;
    return null;
  }, [index]);
  const atButton = frame.target && (phase !== 'look' || !playing);
  const spot = atButton ? frame.target : lastTarget;
  const pointer = spot ? { x: spot.x + spot.w / 2, y: spot.y + spot.h * 0.62 } : { x: 50, y: 62 };

  const togglePlay = () => {
    if (finished) {
      goTo(0);
      setPlaying(true);
      return;
    }
    setPlaying((p) => !p);
  };

  return (
    <div ref={root} className="flex flex-col gap-4">
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="overflow-hidden rounded-xl border border-line bg-panel shadow-lg">
          <div aria-hidden className="flex items-center gap-3 border-b border-line bg-panel-2 px-4 py-2.5">
            <span className="flex gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-line" />
              <span className="h-2.5 w-2.5 rounded-full bg-line" />
              <span className="h-2.5 w-2.5 rounded-full bg-line" />
            </span>
            <span className="min-w-0 flex-1 truncate rounded-md border border-line bg-panel px-3 py-1 font-mono text-xs text-muted">
              deadletter.onrender.com{frame.path}
            </span>
          </div>
          <div className="relative overflow-hidden bg-bg" style={{ aspectRatio: `${data.width} / ${data.height}` }}>
            {near &&
              FRAMES.map((f, i) => (
                <img
                  key={f.shot}
                  src={imageOf(f.shot)}
                  alt={i === index ? `${STEPS[f.step]!.summary}: ${f.text}` : ''}
                  aria-hidden={i === index ? undefined : true}
                  width={data.width}
                  height={data.height}
                  decoding="async"
                  draggable={false}
                  className={`absolute inset-0 h-full w-full transition-opacity duration-500 ${
                    i === index ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              ))}
            {frame.target && atButton && (
              <span
                aria-hidden
                key={`ring-${index}`}
                className={`dl-tour-ring pointer-events-none absolute rounded-lg ${playing ? 'dl-tour-ring-late' : ''}`}
                style={{
                  left: `${frame.target.x}%`,
                  top: `${frame.target.y}%`,
                  width: `${frame.target.w}%`,
                  height: `${frame.target.h}%`,
                  ...({ '--move': `${TIMING[frame.pace].move}ms` } as CSSProperties),
                }}
              />
            )}
            <span
              aria-hidden
              className="dl-tour-pointer pointer-events-none absolute"
              style={
                {
                  left: `${pointer.x}%`,
                  top: `${pointer.y}%`,
                  '--move': `${TIMING[frame.pace].move}ms`,
                } as CSSProperties
              }
            >
              {phase === 'press' && <span key={`click-${index}`} className="dl-tour-click" />}
              <svg
                viewBox="0 0 24 24"
                className={`h-7 w-7 drop-shadow-md transition-transform duration-150 ${phase === 'press' ? 'scale-75' : ''}`}
              >
                <path
                  d="M4 2.5 L4 19.5 L8.6 15.4 L11.6 22 L14.6 20.7 L11.7 14.2 L18 14.2 Z"
                  fill="#0f172a"
                  stroke="#fff"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-panel p-4">
          <ol
            ref={list}
            className="relative flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0"
          >
            {STEPS.map((step, s) => {
              const current = s === frame.step;
              const done = s < frame.step || (finished && s === frame.step);
              return (
                <li key={step.title} className="shrink-0">
                  <button
                    type="button"
                    onClick={() => goTo(firstFrameOf(s))}
                    aria-current={current ? 'step' : undefined}
                    className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left lg:py-1.5 text-sm font-medium transition-colors ${
                      current
                        ? 'border-brand bg-brand/10 text-fg'
                        : 'border-line bg-panel text-muted hover:border-brand/50 hover:text-fg'
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                        done ? 'bg-ok text-white' : current ? 'bg-brand text-brand-fg' : 'bg-panel-2 text-muted'
                      }`}
                    >
                      {done ? <Check className="h-3.5 w-3.5" /> : s + 1}
                    </span>
                    <span className="whitespace-nowrap">
                      <span className="sr-only">Step {s + 1}: </span>
                      {step.title}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="flex flex-col gap-1.5 border-t border-line pt-4">
            <h3 className="font-display text-lg font-semibold">
              <span className="sr-only">
                Step {frame.step + 1} of {STEPS.length}:{' '}
              </span>
              {STEPS[frame.step]!.summary}
            </h3>
            <p key={index} className="dl-tour-text min-h-[6.5rem] text-[15px] leading-relaxed text-fg">
              {frame.text}
            </p>
          </div>
          <div className="flex items-center gap-1.5" aria-hidden>
            {FRAMES.map((f, i) =>
              f.step === frame.step ? (
                <span key={f.shot} className={`h-1.5 flex-1 rounded-full ${i <= index ? 'bg-brand' : 'bg-line'}`} />
              ) : null,
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => goTo(index - 1)}
              disabled={index === 0}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-panel text-fg hover:bg-panel-2 disabled:opacity-40"
            >
              <ChevronLeft aria-hidden className="h-5 w-5" />
              <span className="sr-only">Previous</span>
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg hover:bg-brand-hover"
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
            <button
              type="button"
              onClick={() => goTo(index + 1)}
              disabled={last}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-panel text-fg hover:bg-panel-2 disabled:opacity-40"
            >
              <ChevronRight aria-hidden className="h-5 w-5" />
              <span className="sr-only">Next</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
