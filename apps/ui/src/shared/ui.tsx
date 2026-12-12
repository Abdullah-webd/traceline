import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type ButtonHTMLAttributes, type ReactNode, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./ui.css";
import { view } from "@forge/bridge";
import { openLink } from "./api.ts";

export const ease = [0.23, 1, 0.32, 1] as const;
export const settle = (index = 0) => ({
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.3, ease, delay: Math.min(index, 8) * 0.045 },
});

export function mount(app: ReactNode) {
  void view.theme.enable();
  createRoot(document.getElementById("root") as HTMLElement).render(
    <StrictMode>
      <MotionConfig reducedMotion="user">{app}</MotionConfig>
    </StrictMode>,
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { look?: "primary" | "plain" | "quiet"; busy?: boolean };
export function Button({ look = "plain", busy = false, children, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" className={`button ${look}`} disabled={disabled || busy} aria-busy={busy} {...rest}>
      <span className="button-text">{children}</span>
      {busy && <span className="spinner" aria-hidden="true" />}
    </button>
  );
}

export function Link({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        openLink(href);
      }}
    >
      {children}
    </a>
  );
}

/** Model text marks code with backticks. Everything else is shown as it is. */
export const Rich = ({ text }: { text: string }) =>
  text
    .split(/`([^`]+)`/)
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts never reorder
    .map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

export function Notice({
  tone = "info",
  children,
}: {
  tone?: "info" | "warning" | "error" | "success";
  children: ReactNode;
}) {
  return (
    <motion.div className={`notice ${tone}`} role={tone === "error" ? "alert" : "status"} {...settle()}>
      {children}
    </motion.div>
  );
}

/** Opens and closes by height, so what follows glides instead of jumping. */
export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="reveal"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0, transition: { duration: 0.18, ease } }}
          transition={{ duration: 0.26, ease }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Fold({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="fold">
      <button type="button" className="fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <motion.svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" animate={{ rotate: open ? 90 : 0 }}>
          <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </motion.svg>
        {title}
        {count !== undefined && <span className="count">{count}</span>}
      </button>
      <Reveal open={open}>{children}</Reveal>
    </section>
  );
}

export const Skeleton = ({ lines }: { lines: number[] }) => (
  <div className="skeleton" role="status" aria-label="Loading">
    {lines.map((width, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholder list
      <span key={i} style={{ width: `${width}%` }} />
    ))}
  </div>
);

const formats = { dateStyle: "medium", timeStyle: "short" } as const;
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, formats);

/** Re-renders now and then, for "2 min ago" texts. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function span(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}
