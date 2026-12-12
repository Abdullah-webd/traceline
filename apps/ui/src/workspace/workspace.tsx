import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { call, messageOf } from "../shared/api.ts";
import { Button, Link, Notice, Skeleton, settle, useNow, when } from "../shared/ui.tsx";
import "./workspace.css";

interface State {
  workspace: string | null;
  site: string | null;
  changes: number;
  latest: string | null;
  indexing: boolean;
}

export function Workspace() {
  const [state, setState] = useState<State | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(1_000);
  const left = code ? Math.max(0, Math.round((new Date(code.expiresAt).getTime() - now) / 1000)) : 0;

  const load = useCallback(async () => {
    try {
      setState(await call<State>("/bitbucket/page/state"));
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);
  useEffect(() => {
    void load();
    // Picks up the moment a Jira admin uses the code, and the progress of indexing.
    const timer = setInterval(() => !document.hidden && void load(), 5_000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  if (!state)
    return (
      <div className="workspace">
        {error ? <Notice tone="error">{error}</Notice> : <Skeleton lines={[40, 90, 70, 30]} />}
      </div>
    );
  return (
    <div className="workspace">
      <p className="subtle">
        Traceline investigates incidents in Jira. From this workspace it reads merged changes to find the one that
        caused a problem, and it can open a revert for your team to review. It never merges anything.
      </p>
      <AnimatePresence mode="wait" initial={false}>
        {state.site ? (
          <motion.section key="on" {...settle()} exit={{ opacity: 0 }}>
            <h2>Connected to Jira</h2>
            <p>
              <Link href={state.site}>{state.site.replace(/^https:\/\//, "")}</Link>
            </p>
            <div className="row">
              {sure ? (
                <>
                  <span>Investigations will no longer see code from this workspace. Disconnect?</span>
                  <Button
                    busy={busy}
                    onClick={() =>
                      run(async () => {
                        await call("/bitbucket/page/disconnect");
                        setSure(false);
                        await load();
                      })
                    }
                  >
                    Disconnect
                  </Button>
                  <Button look="quiet" onClick={() => setSure(false)}>
                    Keep it
                  </Button>
                </>
              ) : (
                <Button onClick={() => setSure(true)}>Disconnect</Button>
              )}
            </div>
          </motion.section>
        ) : (
          <motion.section key="off" {...settle()} exit={{ opacity: 0 }}>
            <h2>Connect to Jira</h2>
            <p>
              Create a code and give it to a Jira admin. They paste it in Jira, in the Traceline settings under Apps.
            </p>
            <AnimatePresence mode="wait" initial={false}>
              {code && left > 0 ? (
                <motion.div key={code.code} className="code" {...settle()} exit={{ opacity: 0 }}>
                  <output>{code.code}</output>
                  <Button
                    onClick={() =>
                      run(async () => {
                        await navigator.clipboard.writeText(code.code).catch(() => {
                          throw new Error("Copying is blocked here. Select the code and copy it.");
                        });
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2_000);
                      })
                    }
                  >
                    {copied ? "Copied" : "Copy"}
                  </Button>
                  <span className="faint">
                    Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
                  </span>
                </motion.div>
              ) : (
                <motion.div key="create" {...settle()} exit={{ opacity: 0 }}>
                  <Button
                    look="primary"
                    busy={busy}
                    onClick={() => run(async () => setCode(await call("/bitbucket/page/code")))}
                  >
                    Create a connection code
                  </Button>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.section>
        )}
      </AnimatePresence>
      {error && <Notice tone="error">{error}</Notice>}
      <section>
        <h2>Indexed changes</h2>
        <p>
          {state.indexing
            ? "Reading the last 30 days of merged changes. This can take a few minutes."
            : state.changes
              ? `${state.changes} merged changes.${state.latest ? ` Latest: ${when(state.latest)}.` : ""}`
              : "No merged changes in the last 30 days. New ones appear here within seconds of a merge."}
        </p>
        <p className="subtle">Diffs and author names are kept for 90 days and deleted when you uninstall the app.</p>
      </section>
    </div>
  );
}
