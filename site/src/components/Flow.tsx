import { useEffect, useId, useState } from "react";
import type { Flow as FlowData } from "../data";

/** Clickable pipeline: pick a step to read what happens there, or play it end to end. */
export default function Flow({ flow }: { flow: FlowData }) {
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const id = useId();
  const n = flow.steps.length;

  useEffect(() => {
    if (!playing) return;
    const t = window.setInterval(() => {
      setAt((a) => {
        if (a >= n - 1) {
          setPlaying(false);
          return a;
        }
        return a + 1;
      });
    }, 2600);
    return () => window.clearInterval(t);
  }, [playing, n]);

  const step = flow.steps[at];

  return (
    <div className="rounded-xl border hairline bg-ink/60 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="marker">{flow.title}</h4>
        <button
          type="button"
          onClick={() => {
            if (playing) return setPlaying(false);
            setAt(0);
            setPlaying(true);
          }}
          className="tap press gap-2 font-mono text-xs uppercase tracking-[0.14em] text-signal"
        >
          <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
          {playing ? "Pause" : "Play the flow"}
        </button>
      </div>

      <ol className="mt-5 grid gap-2 md:grid-flow-col md:auto-cols-fr md:gap-0">
        {flow.steps.map((s, i) => {
          const done = i < at;
          const on = i === at;
          return (
            <li key={s.name} className="relative md:px-1">
              {i > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute left-[calc(-50%+1.1rem)] right-[calc(50%+1.1rem)] top-[1.35rem] hidden h-px transition-colors duration-500 md:block ${
                    i <= at ? "bg-signal" : "bg-paper/15"
                  }`}
                />
              )}
              <button
                type="button"
                aria-pressed={on}
                aria-controls={`${id}-detail`}
                onClick={() => {
                  setPlaying(false);
                  setAt(i);
                }}
                className="press group flex min-h-[44px] w-full items-center gap-3 rounded-lg px-1 py-1 text-left md:flex-col md:gap-2 md:text-center"
              >
                <span
                  className={`relative z-10 grid h-[2.2rem] w-[2.2rem] shrink-0 place-items-center rounded-full border font-mono text-xs press ${
                    on
                      ? "border-signal bg-signal text-ink shadow-[0_0_18px_rgba(127,214,230,0.55)]"
                      : done
                        ? "border-signal text-signal"
                        : "hairline text-paper-dim group-hover:border-signal/60"
                  }`}
                >
                  {i + 1}
                </span>
                <span className={`text-[0.82rem] leading-snug transition-colors ${on ? "text-paper" : "text-paper-dim"}`}>
                  {s.name}
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <div id={`${id}-detail`} aria-live="polite" className="mt-5 rounded-lg border hairline bg-ink-2 p-4 sm:p-5">
        <div key={at} className="flow-in">
        <p className="font-mono text-[0.7rem] uppercase tracking-[0.16em] text-signal">
          Step {at + 1} of {n}
        </p>
        <p className="mt-1 text-lg text-paper">{step.name}</p>
        <p className="mt-2 text-paper-dim">{step.text}</p>
        {step.tags && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Details">
            {step.tags.map((t) => (
              <li key={t} className="border hairline px-2 py-0.5 font-mono text-[0.68rem] text-paper-dim">
                {t}
              </li>
            ))}
          </ul>
        )}
        </div>
      </div>
    </div>
  );
}
