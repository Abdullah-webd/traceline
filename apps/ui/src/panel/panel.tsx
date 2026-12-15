import type { ActionView, InvestigationView } from "@traceline/contracts";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { call, messageOf } from "../shared/api.ts";
import { Button, ease, Notice, Skeleton, span, useNow } from "../shared/ui.tsx";
import { Report } from "./report.tsx";
import "./panel.css";

interface State {
  investigation: InvestigationView | null;
  connected: { bitbucket: boolean };
  /** A sample incident: the code and wiki come from Traceline's sample shop. */
  sample?: boolean;
  shadowMode: boolean;
}

const working = (state: State | null) =>
  ["queued", "running"].includes(state?.investigation?.status ?? "") ||
  Boolean(state?.investigation?.actions.some((a) => a.status === "running"));

export function Panel() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyPolling = working(state);

  const refresh = useCallback(async () => {
    try {
      setState(await call<State>("/jira/panel/state"));
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Quick while something is happening, slow otherwise: a run may start from an assignment or a rule.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(
        async () => {
          if (!document.hidden) await refresh();
          if (!stopped) next();
        },
        busyPolling ? 1_500 : 20_000,
      );
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [refresh, busyPolling]);

  const act = async (path: string) => {
    setBusy(true);
    try {
      await call(path);
      await refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const investigate = () => act("/jira/panel/investigate");

  if (!state)
    return (
      <div className="panel">
        {error ? (
          <>
            <Notice tone="error">{error}</Notice>
            <Button onClick={refresh}>Try again</Button>
          </>
        ) : (
          <Skeleton lines={[30, 85, 60, 100, 100, 70]} />
        )}
      </div>
    );

  const run = state.investigation;
  const stage = !run
    ? "none"
    : ["queued", "running"].includes(run.status)
      ? "running"
      : run.dossier
        ? "report"
        : "stopped";
  const onAction = (action: ActionView) =>
    setState((s) =>
      s?.investigation
        ? {
            ...s,
            investigation: {
              ...s.investigation,
              actions: s.investigation.actions.map((a) => (a.id === action.id ? action : a)),
            },
          }
        : s,
    );

  return (
    <div className="panel">
      {error && <Notice tone="error">{error}</Notice>}
      {state.sample && (
        <Notice tone="info">
          Sample incident. Traceline reads these real tickets, and the sample shop's code and postmortems in place of
          your own.
        </Notice>
      )}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={stage}
          className="stage"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.2, ease }}
        >
          {stage === "none" && (
            <div className="empty">
              <h2>Find what caused this</h2>
              <p className="subtle">
                Traceline reads this ticket, the code merged before it, past postmortems and similar customer reports.
                It usually takes about half a minute.
              </p>
              {!state.connected.bitbucket && !state.sample && (
                <Notice tone="warning">
                  Bitbucket is not connected, so Traceline cannot check code changes. A Jira admin can connect it under
                  Apps, Traceline settings.
                </Notice>
              )}
              <Button look="primary" onClick={investigate} busy={busy}>
                Investigate this ticket
              </Button>
            </div>
          )}
          {stage === "running" && run && (
            <Running run={run} onCancel={() => act("/jira/panel/cancel")} canceling={busy} />
          )}
          {stage === "stopped" && run && (
            <div className="empty">
              <h2>{run.status === "canceled" ? "Investigation stopped" : "Investigation failed"}</h2>
              <p className="subtle">
                {run.status === "canceled"
                  ? "It was stopped before it finished. Nothing was changed."
                  : (run.error ?? "It ended without a result.")}
              </p>
              <Button look="primary" onClick={investigate} busy={busy}>
                Investigate again
              </Button>
            </div>
          )}
          {stage === "report" && run?.dossier && (
            <Report run={run} dossier={run.dossier} onAction={onAction} onAgain={investigate} again={busy} />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function Running({ run, onCancel, canceling }: { run: InvestigationView; onCancel: () => void; canceling: boolean }) {
  const now = useNow(1_000);

  const seconds = Math.max(0, Math.round((now - new Date(run.startedAt).getTime()) / 1000));
  return (
    <div className="running">
      <header>
        <h2>Investigating {run.issueKey}</h2>
        <span className="faint">{seconds < 90 ? `${seconds} s` : span(seconds * 1000)}</span>
        <Button look="quiet" onClick={onCancel} busy={canceling}>
          Stop
        </Button>
      </header>
      <ol className="steps" aria-live="polite">
        <AnimatePresence initial={false}>
          {run.progress.map((step, i) => (
            <motion.li
              key={`${step.at}-${step.text}`}
              className={i === run.progress.length - 1 ? "current" : ""}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.3, ease }}
            >
              <span className="knot" aria-hidden="true" />
              {step.text}
            </motion.li>
          ))}
        </AnimatePresence>
        {run.progress.length === 0 && <li className="current">Waiting to start</li>}
      </ol>
    </div>
  );
}
