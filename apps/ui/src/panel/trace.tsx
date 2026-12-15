import type { Dossier, Evidence, TimelineEntry } from "@traceline/contracts";
import { motion } from "motion/react";
import { Fragment } from "react";
import { ease, Link, span, when } from "../shared/ui.tsx";

const DRAW = 0.9;

/** The route from the suspect change to this ticket. The line draws in time order; each stop appears as it passes. */
export function Trace({ dossier, evidence }: { dossier: Dossier; evidence: Map<string, Evidence> }) {
  const top = dossier.hypotheses[0]?.suspect;
  const isSuspect = (e: TimelineEntry) =>
    e.kind === "change" && top != null && evidence.get(e.evidenceId ?? "")?.data.changeId === top.changeId;
  const stops = dossier.timeline;
  const from = stops.findIndex(isSuspect);
  const to = stops.findIndex((e) => e.kind === "incident");
  return (
    <section className="trace">
      <h3>How it unfolded</h3>
      <ol>
        {stops.map((stop, i) => {
          const hot = from >= 0 && i >= from && i < to;
          const next = stops[i + 1];
          const gap = next ? new Date(next.at).getTime() - new Date(stop.at).getTime() : 0;
          const delay = 0.15 + (i / stops.length) * DRAW;
          const key = `${stop.at}${stop.label}`;
          return (
            <Fragment key={key}>
              <motion.li
                className={`${stop.kind} ${isSuspect(stop) ? "culprit" : ""}`}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.3, ease, delay }}
              >
                <span className="knot" aria-hidden="true" />
                {next && (
                  <motion.span
                    className={`line ${hot ? "hot" : ""}`}
                    aria-hidden="true"
                    initial={{ scaleY: 0 }}
                    animate={{ scaleY: 1 }}
                    transition={{ duration: DRAW / stops.length + 0.15, ease, delay: delay + 0.05 }}
                  />
                )}
                <time dateTime={stop.at} title={when(stop.at)}>
                  {/* Day and time on their own lines, so "PM" never wraps away from its hour. */}
                  <span>{new Date(stop.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
                  <span>{new Date(stop.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
                </time>
                <span className="label">
                  <Link href={evidence.get(stop.evidenceId ?? "")?.url ?? null}>{stop.label}</Link>
                  {hot && isSuspect(stop) && gap >= 0 && to > 0 && (
                    <span className="gap">
                      {span(new Date(stops[to]?.at ?? stop.at).getTime() - new Date(stop.at).getTime())} before the
                      first sign
                    </span>
                  )}
                </span>
              </motion.li>
            </Fragment>
          );
        })}
      </ol>
    </section>
  );
}
