import type { ActionView, Dossier, Evidence, Hypothesis, InvestigationView } from "@traceline/contracts";
import { motion } from "motion/react";
import { Button, Fold, Link, Notice, Rich, settle, span, when } from "../shared/ui.tsx";
import { Actions } from "./actions.tsx";
import { LinkedWork } from "./linked-work.tsx";
import { Trace } from "./trace.tsx";

const sourceNames = { changes: "Code changes", knowledge: "Confluence", signals: "Other tickets", ownership: "Author" };
const confidence = { high: "High", medium: "Medium", low: "Low" };
const statusNames = { ok: "Checked", empty: "Nothing found", unavailable: "Not available" };

export function Report(props: {
  run: InvestigationView;
  dossier: Dossier;
  onAction: (action: ActionView) => void;
  onAgain: () => void;
  again: boolean;
}) {
  const { run, dossier } = props;
  const [top, ...others] = dossier.hypotheses;
  const evidence = new Map(run.evidence.map((e) => [e.id, e]));
  const missing = dossier.sources.filter((s) => s.status === "unavailable");
  const reports = run.evidence.filter((e) => e.kind === "duplicate");
  if (!top) return null;
  return (
    <article className="report">
      {run.shadowMode && <Notice>Shadow mode is on. Actions show what they would do, but change nothing.</Notice>}
      {missing.length > 0 && (
        <Notice tone="warning">
          This result is incomplete. Not available: {missing.map((s) => sourceNames[s.source]).join(", ")}.
        </Notice>
      )}

      <motion.header className="verdict" {...settle(0)}>
        <p className={`confidence ${top.confidence}`}>
          <Meter level={top.confidence} />
          {top.suspect || top.confidence !== "low"
            ? `${confidence[top.confidence]} confidence`
            : "Cause not established"}
        </p>
        <h2>
          <Rich text={top.title} />
        </h2>
        <p>
          <Rich text={top.mechanism} />
        </p>
        {top.suspect && <Suspect suspect={top.suspect} t0={dossier.t0} />}
      </motion.header>

      <motion.div {...settle(1)}>
        <Trace dossier={dossier} evidence={evidence} />
      </motion.div>

      <motion.div {...settle(2)}>
        <Actions actions={run.actions} onAction={props.onAction} />
      </motion.div>

      <motion.section {...settle(3)}>
        <h3>Why this is the likely cause</h3>
        <Details hypothesis={top} evidence={evidence} />
      </motion.section>

      {dossier.knownFix && (
        <motion.section className="known" {...settle(4)}>
          <h3>What worked last time</h3>
          <p>
            <Rich text={dossier.knownFix.text} /> <Cites ids={dossier.knownFix.evidenceIds} evidence={evidence} />
          </p>
        </motion.section>
      )}

      <motion.section {...settle(5)}>
        <h3>Impact</h3>
        <p>
          <Rich text={dossier.impact} />
        </p>
        {reports.length > 0 && (
          <ul className="tickets">
            {reports.map((e) => (
              <li key={e.id}>
                <Link href={e.url}>{e.title}</Link>
                <span className="faint">{e.observedAt && when(e.observedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </motion.section>

      <LinkedWork />

      <div>
        {others.length > 0 && (
          <Fold title="Other explanations" count={others.length}>
            <ul className="others">
              {others.map((h) => (
                <li key={h.rank}>
                  <h3>
                    <Rich text={h.title} />
                  </h3>
                  <p className="faint">{confidence[h.confidence]} confidence</p>
                  <p>
                    <Rich text={h.mechanism} />
                  </p>
                  {h.suspect && <Suspect suspect={h.suspect} t0={dossier.t0} />}
                  <Details hypothesis={h} evidence={evidence} />
                </li>
              ))}
            </ul>
          </Fold>
        )}
        <Fold title="Everything Traceline looked at" count={run.evidence.length}>
          <div className="looked">
            <dl className="sources">
              {dossier.sources.map((s) => (
                <div key={s.source}>
                  <dt>{sourceNames[s.source]}</dt>
                  <dd>
                    {statusNames[s.status]}. <span className="subtle">{s.detail}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <ul className="evidence">
              {run.evidence.map((e) => (
                <li key={e.id}>
                  <Link href={e.url}>{e.title}</Link>
                  <p className="subtle">
                    <Rich text={e.summary} />
                  </p>
                </li>
              ))}
            </ul>
            {dossier.notes.map((note) => (
              <p className="subtle" key={note}>
                {note}
              </p>
            ))}
          </div>
        </Fold>
      </div>

      <footer>
        <span className="faint">
          Finished {when(dossier.generatedAt)}, took{" "}
          {Math.round(
            (new Date(run.finishedAt ?? dossier.generatedAt).getTime() - new Date(run.startedAt).getTime()) / 1000,
          )}{" "}
          s. Written by AI, so check it before you act.
        </span>
        <Button look="quiet" onClick={props.onAgain} busy={props.again}>
          Investigate again
        </Button>
      </footer>
    </article>
  );
}

const Meter = ({ level }: { level: Hypothesis["confidence"] }) => (
  <span className="meter" aria-hidden="true">
    {["low", "medium", "high"].map((step, i) => (
      <i key={step} className={i <= ["low", "medium", "high"].indexOf(level) ? "on" : ""} />
    ))}
  </span>
);

function Suspect({ suspect, t0 }: { suspect: NonNullable<Hypothesis["suspect"]>; t0: string }) {
  const gap = new Date(t0).getTime() - new Date(suspect.mergedAt).getTime();
  return (
    <p className="suspect">
      <Link href={suspect.url}>
        {suspect.prId ? `PR #${suspect.prId}` : "Commit"}: {suspect.title}
      </Link>
      <span className="subtle">
        {suspect.repo}
        {suspect.authorName && `, by ${suspect.authorName}`}, merged{" "}
        {gap >= 0 ? `${span(gap)} before the first sign of trouble` : when(suspect.mergedAt)}
      </span>
    </p>
  );
}

function Details({ hypothesis, evidence }: { hypothesis: Hypothesis; evidence: Map<string, Evidence> }) {
  return (
    <div className="details">
      {hypothesis.codeReferences.map((r, i) => (
        <figure key={r.path + r.snippet}>
          {r.path !== hypothesis.codeReferences[i - 1]?.path && <figcaption>{r.path}</figcaption>}
          <pre>
            <code>{r.snippet}</code>
          </pre>
          <p>
            <Rich text={r.why} />
          </p>
        </figure>
      ))}
      <ul className="claims">
        {hypothesis.reasons.map((r) => (
          <li key={r.text}>
            <Rich text={r.text} /> <Cites ids={r.evidenceIds} evidence={evidence} />
          </li>
        ))}
      </ul>
      {hypothesis.counterEvidence.length > 0 && (
        <>
          <h3>What speaks against it</h3>
          <ul className="claims">
            {hypothesis.counterEvidence.map((r) => (
              <li key={r.text}>
                <Rich text={r.text} /> <Cites ids={r.evidenceIds} evidence={evidence} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const short = (e: Evidence) =>
  e.title.match(/^(PR #\d+|Commit \w+|[A-Z][A-Z0-9_]+-\d+)/)?.[0] ??
  (e.kind === "deployment"
    ? "Deployment"
    : e.kind === "owner"
      ? "Author"
      : e.title.length > 40
        ? `${e.title.slice(0, 38).trimEnd()}…`
        : e.title);

function Cites({ ids, evidence }: { ids: string[]; evidence: Map<string, Evidence> }) {
  const found = ids.flatMap((id) => evidence.get(id) ?? []);
  if (!found.length) return null;
  return (
    <span className="cites">
      {found.map((e) => (
        <span key={e.id} title={e.title}>
          <Link href={e.url}>{short(e)}</Link>
        </span>
      ))}
    </span>
  );
}
