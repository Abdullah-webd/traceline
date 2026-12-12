import type { ActionPreview, ActionView } from "@traceline/contracts";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { call, messageOf } from "../shared/api.ts";
import { Button, ease, Link, Notice, Reveal, Skeleton } from "../shared/ui.tsx";

const order: ActionView["type"][] = [
  "revert_pr",
  "hotfix_ticket",
  "link_duplicates",
  "status_update",
  "postmortem_draft",
];
const confirmLabel: Record<ActionView["type"], string> = {
  revert_pr: "Open the revert",
  hotfix_ticket: "Create the ticket",
  link_duplicates: "Link the tickets",
  status_update: "Send the update",
  postmortem_draft: "Create the draft",
};

export function Actions({ actions, onAction }: { actions: ActionView[]; onAction: (action: ActionView) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const sorted = [...actions].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  return (
    <section className="actions">
      <h3>What you can do now</h3>
      <ul>
        {sorted.map((action) => (
          <Action
            key={action.id}
            action={action}
            open={openId === action.id}
            onToggle={() => setOpenId(openId === action.id ? null : action.id)}
            onAction={(next) => {
              onAction(next);
              if (next.status !== "failed") setOpenId(null);
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function Action(props: {
  action: ActionView;
  open: boolean;
  onToggle: () => void;
  onAction: (action: ActionView) => void;
}) {
  const { action, open } = props;
  const done = action.status === "done";
  return (
    <li className={`action ${open ? "open" : ""}`}>
      <div className="action-row">
        <div>
          <p className="action-label">{action.label}</p>
          <AnimatePresence mode="wait" initial={false}>
            <motion.p
              key={action.status}
              className={action.status === "failed" ? "failed" : "subtle"}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              transition={{ duration: 0.2, ease }}
            >
              {done || action.status === "shadow" ? (
                <Link href={action.resultUrl}>{action.resultText ?? "Done"}</Link>
              ) : action.status === "failed" ? (
                action.error
              ) : (
                action.rationale
              )}
            </motion.p>
          </AnimatePresence>
        </div>
        {done ? (
          <Tick />
        ) : (
          <Button onClick={props.onToggle} aria-expanded={open} busy={action.status === "running"}>
            {open ? "Close" : action.status === "failed" ? "Review and retry" : "Review"}
          </Button>
        )}
      </div>
      <Reveal open={open && !done}>
        <Confirm action={action} onAction={props.onAction} />
      </Reveal>
    </li>
  );
}

const Tick = () => (
  <svg className="tick" viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="Done">
    <motion.path
      d="M5 12.5l4.5 4.5L19 7.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      initial={{ pathLength: 0 }}
      animate={{ pathLength: 1 }}
      transition={{ duration: 0.35, ease }}
    />
  </svg>
);

function Confirm({ action, onAction }: { action: ActionView; onAction: (action: ActionView) => void }) {
  const [preview, setPreview] = useState<ActionPreview | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    call<ActionPreview>(`/jira/panel/actions/${action.id}/preview`).then(
      (result) => {
        if (!alive.current) return;
        setPreview(result);
        setText(result.editableText ?? "");
      },
      (e) => alive.current && setError(messageOf(e)),
    );
    return () => {
      alive.current = false;
    };
  }, [action.id]);

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const body = { confirmToken: preview.confirmToken, ...(preview.editableText === null ? {} : { text }) };
      onAction(await call<ActionView>(`/jira/panel/actions/${action.id}/execute`, body));
    } catch (e) {
      setError(messageOf(e));
    }
    if (alive.current) setBusy(false);
  };

  return (
    <div className="confirm">
      {!preview && !error && <Skeleton lines={[70, 100, 45]} />}
      {preview && (
        <>
          <p>{preview.effect}</p>
          <dl>
            {preview.fields.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
          {preview.editableText !== null && (
            <label>
              <span>Message</span>
              <textarea value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />
            </label>
          )}
          {preview.diff && <Diff text={preview.diff} />}
          {preview.warnings.map((w) => (
            <Notice tone="warning" key={w}>
              {w}
            </Notice>
          ))}
          {preview.confirmToken && (
            <Button
              look="primary"
              onClick={confirm}
              busy={busy}
              disabled={preview.editableText !== null && text.trim() === ""}
            >
              {preview.shadowMode ? "Try it without changes" : confirmLabel[action.type]}
            </Button>
          )}
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

const Diff = ({ text }: { text: string }) => (
  <pre className="diff">
    {text
      .split("\n")
      .filter((line) => !/^(index |--- |\+\+\+ |new file|deleted file)/.test(line))
      .map((line, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines never reorder
          key={i}
          className={
            line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("diff ") ? "file" : ""
          }
        >
          {line.replace(/^diff --git a\/(\S+) .*/, "$1") || " "}
        </span>
      ))}
  </pre>
);
