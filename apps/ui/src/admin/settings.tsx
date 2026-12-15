import type { TenantConfig } from "@traceline/contracts";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { call, messageOf } from "../shared/api.ts";
import { Button, ease, Link, Notice, Skeleton, settle, when } from "../shared/ui.tsx";
import { Picker } from "./picker.tsx";
import "./settings.css";

interface Bitbucket {
  workspace: string;
  changes: number;
  latest: string | null;
  indexing: boolean;
  repos: string[];
}
interface State {
  config: TenantConfig;
  projects: { key: string; name: string }[];
  priorities: string[];
  spaces: { key: string; name: string }[] | null;
  bitbucket: Bitbucket | null;
  spentTodayUsd: number;
  activity: { type: string; payload: Record<string, unknown>; at: string }[];
  /** Projects where this person can create and edit tickets. */
  sampleProjects?: { key: string; name: string }[];
  samples?: Samples;
}
interface SampleOption {
  id: string;
  name: string;
  pitch: string;
}
interface RecentSample {
  issueKey: string;
  url: string;
  name: string;
  createdAt: string;
}
interface Samples {
  options: SampleOption[];
  recent: RecentSample[];
}

export function Settings() {
  const [state, setState] = useState<State | null>(null);
  const [config, setConfig] = useState<TenantConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await call<State>("/jira/admin/state");
      setState(next);
      setConfig(next.config);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!state || !config)
    return (
      <div className="settings">
        {error ? (
          <>
            <Notice tone="error">{error}</Notice>
            <Button onClick={load}>Try again</Button>
          </>
        ) : (
          <Skeleton lines={[40, 90, 100, 100, 60, 100]} />
        )}
      </div>
    );

  const set = <K extends keyof TenantConfig>(key: K, value: TenantConfig[K]) => {
    setConfig({ ...config, [key]: value });
    setSaved(false);
  };
  const setSpike = (value: Partial<TenantConfig["spike"]>) => set("spike", { ...config.spike, ...value });
  const dirty = JSON.stringify(config) !== JSON.stringify(state.config);
  const save = async () => {
    setBusy(true);
    setSaveError(null);
    try {
      const result = await call<{ config: TenantConfig }>("/jira/admin/config", config);
      setState({ ...state, config: result.config });
      setConfig(result.config);
      setSaved(true);
    } catch (e) {
      setSaveError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const projects = state.projects.map((p) => ({ value: p.key, label: p.name, hint: p.key }));
  const spaces = (state.spaces ?? []).map((s) => ({ value: s.key, label: s.name, hint: s.key }));
  const repos = [...new Set([...(state.bitbucket?.repos ?? []), ...config.serviceMap.map((m) => m.repo)])];

  return (
    <div className="settings">
      {state.samples && (
        <Group
          index={0}
          title="Try it with a sample incident"
          about="No incident to hand? Traceline creates a real incident and the customer reports behind it in a project you choose, then investigates it. The code and past postmortems it reads come from a sample shop, so nothing else needs to be connected."
        >
          <Sample
            samples={state.samples}
            projects={state.sampleProjects ?? state.projects}
            anyProjects={state.projects.length > 0}
            onCreated={(recent) => setState((s) => (s?.samples ? { ...s, samples: { ...s.samples, recent } } : s))}
          />
        </Group>
      )}
      {state.samples && (
        <div className="own-use">
          <h2>Using Traceline on your own incidents</h2>
          <p>
            The sample above is all you need to try Traceline. The sections below are for when you want it on your
            team's real incidents: they connect your own code and choose which tickets it investigates.
          </p>
        </div>
      )}

      <Group index={0} title="Bitbucket" about="Traceline reads merged code here and opens reverts for review.">
        <Connection
          bitbucket={state.bitbucket}
          onChange={(bitbucket) => {
            setState({ ...state, bitbucket });
            // The repositories belong to the connection, so fetch what the new one brings.
            void load();
          }}
        />
      </Group>

      <Group
        index={1}
        title="Automatic investigations"
        about="New tickets that match start an investigation on their own. Assigning a ticket to Traceline always works."
      >
        <Field label="Incident projects">
          <Picker
            options={projects}
            value={config.incidentProjects}
            onChange={(v) => set("incidentProjects", v)}
            empty="No projects, so nothing starts on its own"
          />
        </Field>
        <Field label="Priorities">
          <Picker
            options={state.priorities.map((p) => ({ value: p, label: p }))}
            value={config.incidentPriorities}
            onChange={(v) => set("incidentPriorities", v)}
            empty="Any priority"
          />
        </Field>
        <Text
          label="Ticket types"
          hint="Separate with commas. Leave empty for every type."
          value={config.incidentIssueTypes.join(", ")}
          onCommit={(v) =>
            set(
              "incidentIssueTypes",
              v
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean),
            )
          }
        />
        <Amount
          label="How far back to look for code changes"
          unit="hours"
          min={1}
          max={336}
          value={config.lookbackHours}
          onChange={(v) => set("lookbackHours", v)}
        />
      </Group>

      <Group
        index={2}
        title="Customer reports"
        about="When several customers describe the same problem, Traceline creates one incident and investigates it."
      >
        <Field label="Support projects">
          <Picker
            options={projects}
            value={config.supportProjects}
            onChange={(v) => set("supportProjects", v)}
            empty="No projects, so reports are not watched"
          />
        </Field>
        <Toggle
          label="Create an incident when reports pile up"
          checked={config.spike.enabled}
          onChange={(enabled) => setSpike({ enabled })}
        />
        <AnimatePresence initial={false}>
          {config.spike.enabled && (
            <motion.div
              className="nested"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.24, ease }}
            >
              <Amount
                label="Matching reports"
                unit="tickets"
                min={2}
                max={50}
                value={config.spike.threshold}
                onChange={(threshold) => setSpike({ threshold })}
              />
              <Amount
                label="Within"
                unit="minutes"
                min={1}
                max={240}
                value={config.spike.windowMinutes}
                onChange={(windowMinutes) => setSpike({ windowMinutes })}
              />
              <Select
                label="Create the incident in"
                value={config.spike.targetProject}
                options={projects}
                none="The first incident project"
                onChange={(targetProject) => setSpike({ targetProject })}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </Group>

      <Group
        index={3}
        title="Confluence"
        about="Past postmortems and runbooks often hold the fix. Drafts of new postmortems go here too."
      >
        {state.spaces === null ? (
          <Notice tone="warning">Confluence is not available. Install Traceline in Confluence to use it.</Notice>
        ) : (
          <>
            <Field label="Spaces to search">
              <Picker
                options={spaces}
                value={config.knowledgeSpaces}
                onChange={(v) => set("knowledgeSpaces", v)}
                empty="Every space Traceline can read"
              />
            </Field>
            <Select
              label="Create postmortem drafts in"
              value={config.postmortemSpace}
              options={spaces}
              none="Do not create drafts"
              onChange={(v) => set("postmortemSpace", v)}
            />
          </>
        )}
      </Group>

      {repos.length > 0 && (
        <Group
          index={4}
          title="Service names"
          about="If your team calls a service something other than its repository name, write that name here."
        >
          <div className="services">
            {repos.map((repo) => (
              <label key={repo}>
                <span>{repo}</span>
                <input
                  type="text"
                  placeholder={repo}
                  value={config.serviceMap.find((m) => m.repo === repo)?.service ?? ""}
                  onChange={(e) => {
                    const rest = config.serviceMap.filter((m) => m.repo !== repo);
                    const service = e.target.value;
                    set("serviceMap", service ? [...rest, { repo, service }] : rest);
                  }}
                />
              </label>
            ))}
          </div>
        </Group>
      )}

      <Group index={5} title="Limits" about="What Traceline may do, and how much it may spend.">
        <Toggle
          label="Shadow mode"
          hint="Investigate as usual, but change nothing: no reverts, tickets, links or messages."
          checked={config.shadowMode}
          onChange={(v) => set("shadowMode", v)}
        />
        <Toggle
          label="Comment on the ticket when an investigation finishes"
          hint="In service projects the comment is internal, so customers do not see it."
          checked={config.postComment}
          onChange={(v) => set("postComment", v)}
        />
        <Amount
          label="Daily AI budget"
          unit="US dollars"
          min={0}
          max={1000}
          value={config.dailyCostCapUsd}
          onChange={(v) => set("dailyCostCapUsd", v)}
          hint={`$${state.spentTodayUsd.toFixed(2)} used in the last 24 hours. Once it is used up, new investigations are refused until older ones no longer count.`}
        />
      </Group>

      <Group index={6} title="Recent activity" about="Changes Traceline made, and changes to these settings.">
        {state.activity.length ? (
          <ul className="activity">
            {state.activity.map((a) => (
              <li key={a.at + a.type}>
                <span>{describe(a)}</span>
                <time className="faint" dateTime={a.at}>
                  {when(a.at)}
                </time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="subtle">Nothing yet.</p>
        )}
      </Group>

      <AnimatePresence>
        {(dirty || saveError || saved) && (
          <motion.div
            className="save"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16, transition: { duration: 0.16 } }}
            transition={{ duration: 0.26, ease }}
            role="status"
          >
            <span className={saveError ? "failed" : ""}>
              {saveError ?? (dirty ? "You have unsaved changes" : "Settings saved")}
            </span>
            {dirty && (
              <>
                <Button
                  look="quiet"
                  onClick={() => {
                    setConfig(state.config);
                    setSaveError(null);
                  }}
                >
                  Discard
                </Button>
                <Button look="primary" onClick={save} busy={busy}>
                  Save
                </Button>
              </>
            )}
            {!dirty && (
              <Button look="quiet" onClick={() => setSaved(false)}>
                Close
              </Button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const verbs: Record<string, string> = {
  "settings.saved": "Settings saved",
  "bitbucket.connected": "Bitbucket connected",
  "bitbucket.disconnected": "Bitbucket disconnected",
  "spike.incident": "Incident created from customer reports",
  "spike.shadow": "Shadow mode: would have created an incident",
  "sample.created": "Sample incident created",
};
function describe({ type, payload }: State["activity"][number]): string {
  const known = verbs[type];
  if (known) return typeof payload.issueKey === "string" ? `${known}: ${payload.issueKey}` : known;
  const label = typeof payload.label === "string" ? payload.label : "Draft the postmortem";
  if (type.startsWith("action.done")) return `Done: ${label}`;
  if (type.startsWith("action.failed")) return `Failed: ${label}`;
  if (type.startsWith("action.shadow")) return `Shadow mode: ${label}`;
  return type;
}

function Connection({
  bitbucket,
  onChange,
}: {
  bitbucket: Bitbucket | null;
  onChange: (bitbucket: Bitbucket | null) => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const run = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      onChange((await call<{ bitbucket: Bitbucket | null }>(path, body)).bitbucket);
      setCode("");
      setSure(false);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AnimatePresence mode="wait" initial={false}>
      {bitbucket ? (
        <motion.div key="on" className="connection" {...settle()} exit={{ opacity: 0 }}>
          <p>
            Connected to <strong>{bitbucket.workspace}</strong>
          </p>
          <p className="subtle">
            {bitbucket.indexing
              ? "Reading the last 30 days of merged changes. This can take a few minutes."
              : `${bitbucket.changes} merged changes indexed in ${bitbucket.repos.length} repositories.${
                  bitbucket.latest ? ` Latest: ${when(bitbucket.latest)}.` : ""
                }`}
          </p>
          <div className="row">
            {sure ? (
              <>
                <span>Traceline will stop checking code changes. Disconnect?</span>
                <Button onClick={() => run("/jira/admin/disconnect", {})} busy={busy}>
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
          {error && <Notice tone="error">{error}</Notice>}
        </motion.div>
      ) : (
        <motion.form
          key="off"
          className="connection"
          {...settle()}
          exit={{ opacity: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            void run("/jira/admin/connect", { code });
          }}
        >
          <ol className="how">
            <li>Install Traceline for Bitbucket in your workspace.</li>
            <li>In Bitbucket, open the workspace settings, choose Traceline and create a connection code.</li>
            <li>Paste the code here.</li>
          </ol>
          <div className="row">
            <input
              type="text"
              aria-label="Connection code"
              placeholder="XXXX-XXXX-XXXX"
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <Button type="submit" look="primary" busy={busy} disabled={!code.trim()}>
              Connect
            </Button>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
        </motion.form>
      )}
    </AnimatePresence>
  );
}

function Sample({
  samples,
  projects,
  anyProjects,
  onCreated,
}: {
  samples: Samples;
  projects: { key: string; name: string }[];
  anyProjects: boolean;
  onCreated: (recent: RecentSample[]) => void;
}) {
  const [choice, setChoice] = useState(samples.options[0]?.id ?? "");
  const [project, setProject] = useState(projects[0]?.key ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ issueKey: string; url: string; reports: string[] } | null>(null);
  const projectId = useId();
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await call<{ issueKey: string; url: string; reports: string[]; recent: RecentSample[] }>(
        "/jira/admin/sample",
        { projectKey: project, sample: choice },
      );
      setCreated(result);
      onCreated(result.recent);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  if (!projects.length)
    return (
      <Notice tone="warning">
        {anyProjects
          ? "You cannot edit tickets in any project here, and Jira shows the Traceline panel only to people who can. Open Jira, choose Create, make a space from any template, then reload this page."
          : "This site has no Jira project yet, and the sample incident needs one to live in. Open Jira, choose Create, make a space from any template, then reload this page."}
      </Notice>
    );
  return (
    <div className="sample">
      <fieldset className="choices">
        <legend className="visually-hidden">Sample incident</legend>
        {samples.options.map((o) => (
          <label key={o.id} className="choice">
            <input type="radio" name="sample" value={o.id} checked={choice === o.id} onChange={() => setChoice(o.id)} />
            <span>
              <strong>{o.name}</strong>
              <span className="subtle">{o.pitch}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor={projectId}>Create the tickets in</label>
        <select id={projectId} value={project} onChange={(e) => setProject(e.target.value)}>
          {projects.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name} ({p.key})
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <Button look="primary" onClick={create} busy={busy} disabled={!choice || !project}>
          Create the sample incident
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {created && (
          <motion.div key={created.issueKey} {...settle()} exit={{ opacity: 0 }}>
            <Notice tone="success">
              Created <Link href={created.url}>{created.issueKey}</Link>
              {created.reports.length > 0 && ` and ${created.reports.length} customer reports`}. Traceline is
              investigating it now: open the ticket and look at the Traceline panel. It takes about half a minute.
            </Notice>
          </motion.div>
        )}
      </AnimatePresence>
      {error && <Notice tone="error">{error}</Notice>}
      {samples.recent.length > 0 && (
        <ul className="activity">
          {samples.recent.map((r) => (
            <li key={r.issueKey}>
              <span>
                <Link href={r.url}>{r.issueKey}</Link> {r.name}
              </span>
              <time className="faint" dateTime={r.createdAt}>
                {when(r.createdAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Form parts ---------- */
const Group = (props: { index: number; title: string; about: string; children: ReactNode }) => (
  <motion.section className="group" {...settle(props.index)}>
    <div>
      <h2>{props.title}</h2>
      <p className="subtle">{props.about}</p>
    </div>
    <div className="fields">{props.children}</div>
  </motion.section>
);

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <fieldset className="field">
    <legend>{label}</legend>
    {children}
  </fieldset>
);

function Text(props: { label: string; hint: string; value: string; onCommit: (value: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== props.value && props.onCommit(draft)}
      />
      <p className="faint">{props.hint}</p>
    </div>
  );
}

function Amount(props: {
  label: string;
  unit: string;
  min: number;
  max: number;
  value: number;
  hint?: string;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(String(props.value));
  useEffect(() => setDraft(String(props.value)), [props.value]);
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <span className="row">
        <input
          id={id}
          type="number"
          min={props.min}
          max={props.max}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const typed = Math.round(Number.parseFloat(draft));
            const value = Number.isNaN(typed) ? props.value : Math.min(props.max, Math.max(props.min, typed));
            setDraft(String(value));
            if (value !== props.value) props.onChange(value);
          }}
        />
        <span className="subtle">{props.unit}</span>
      </span>
      {props.hint && <p className="faint">{props.hint}</p>}
    </div>
  );
}

function Select(props: {
  label: string;
  value: string | null;
  options: { value: string; label: string; hint?: string }[];
  none: string;
  onChange: (value: string | null) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <select id={id} value={props.value ?? ""} onChange={(e) => props.onChange(e.target.value || null)}>
        <option value="">{props.none}</option>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.hint})
          </option>
        ))}
      </select>
    </div>
  );
}

function Toggle(props: { label: string; hint?: string; checked: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="toggle">
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        aria-labelledby={id}
        onClick={() => props.onChange(!props.checked)}
      >
        <motion.span animate={{ x: props.checked ? 16 : 0 }} transition={{ duration: 0.2, ease }} />
      </button>
      <div>
        <span id={id}>{props.label}</span>
        {props.hint && <p className="faint">{props.hint}</p>}
      </div>
    </div>
  );
}
