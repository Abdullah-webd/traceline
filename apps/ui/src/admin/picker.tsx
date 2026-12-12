import { AnimatePresence, motion } from "motion/react";
import { useId, useRef, useState } from "react";
import { ease } from "../shared/ui.tsx";

interface Option {
  value: string;
  label: string;
  hint?: string;
}

/** Choose several from a long list: type to filter, arrows and Enter to add, Backspace to remove the last. */
export function Picker(props: {
  options: Option[];
  value: string[];
  onChange: (value: string[]) => void;
  empty: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const labelOf = (value: string) => props.options.find((o) => o.value === value)?.label ?? value;
  const words = query.toLowerCase();
  const left = props.options.filter(
    (o) => !props.value.includes(o.value) && `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(words),
  );
  const add = (option: Option | undefined) => {
    if (!option) return;
    props.onChange([...props.value, option.value]);
    setQuery("");
    setAt(0);
  };
  return (
    <div className="picker">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: clicking the box focuses the input inside it */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the input handles the keyboard */}
      <div className="picker-box" onClick={() => input.current?.focus()}>
        <AnimatePresence initial={false} mode="popLayout">
          {props.value.map((value) => (
            <motion.span
              layout
              key={value}
              className="chip"
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.92 }}
              transition={{ duration: 0.18, ease }}
            >
              {labelOf(value)}
              <button
                type="button"
                aria-label={`Remove ${labelOf(value)}`}
                onClick={() => props.onChange(props.value.filter((v) => v !== value))}
              >
                <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                  <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
        <input
          ref={input}
          role="combobox"
          aria-expanded={open}
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={open && left[at] ? `${id}-${at}` : undefined}
          aria-label="Add"
          placeholder={props.value.length ? "Add another" : props.empty}
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQuery(e.target.value);
            setAt(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              setAt((i) => Math.max(0, Math.min(left.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter") {
              e.preventDefault();
              add(left[at]);
            } else if (e.key === "Escape") setOpen(false);
            else if (e.key === "Backspace" && !query) props.onChange(props.value.slice(0, -1));
          }}
        />
      </div>
      <AnimatePresence>
        {open && (
          <motion.div
            id={id}
            role="listbox"
            aria-label="Options"
            tabIndex={-1}
            className="menu"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ duration: 0.16, ease }}
          >
            {left.map((option, i) => (
              <div
                key={option.value}
                id={`${id}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === at}
                // Keeps focus in the input, so the list does not close before the click lands.
                onPointerDown={(e) => {
                  e.preventDefault();
                  add(option);
                }}
                onPointerEnter={() => setAt(i)}
              >
                {option.label}
                {option.hint && <span className="faint">{option.hint}</span>}
              </div>
            ))}
            {left.length === 0 && <p className="subtle">Nothing matches</p>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
