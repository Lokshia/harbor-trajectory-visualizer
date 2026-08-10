"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { importHarborFolder } from "./import-folder";

type Job = {
  id: string; taskId: string; jobId: string; agent: string; model: string; reward: number | null;
  outcome: string; format: string; schemaVersion: string | null; trajectoryIssue: string | null;
  trajectoryAvailable: boolean; steps: number; toolCalls: number; inputTokens: number | null;
  outputTokens: number | null; cacheTokens: number | null; costUsd: number | null;
  durationSeconds: number | null; startedAt: string | null; finishedAt: string | null;
  artifacts: Record<string, number>; trajectoryUrl: string;
};
type Task = {
  id: string; title: string; vendor: string; category: string; difficulty: string; keywords: string[];
  description: string; instruction: string; artifacts: Record<string, number>; declaredJobs: number;
  declaredFullTrajectories: number | null; jobs: Job[];
};
type Dataset = {
  name: string; taskCount: number; runCount: number; trajectoryCount: number; atifCount: number;
  totalSteps: number; totalToolCalls: number; averageReward: number | null;
  outcomes: Record<string, number>; formats: Record<string, number>; schemas: Record<string, number>;
};
type DashboardData = { generatedAt: string; dataset: Dataset; tasks: Task[] };
type ToolCall = { id: string; name: string; arguments: string };
type Step = {
  id: string; index: number; role: string; timestamp: string | null; message: string; reasoning: string;
  toolCalls: ToolCall[]; observation: string; metrics: Record<string, unknown> | null;
};
type Trajectory = {
  id: string; taskId: string; jobId: string; agent: string; model: string; reward: number | null;
  outcome: string; format: string; schemaVersion: string | null; issue: string | null; steps: Step[];
};
type View = "overview" | "tasks" | "trajectory" | "compare" | "quality";
type ImportState = {
  kind: "loading" | "success" | "error";
  message: string;
  progress?: number;
};

const views: Array<[View, string]> = [
  ["overview", "Overview"], ["tasks", "Tasks"], ["trajectory", "Trajectory"],
  ["compare", "Compare"], ["quality", "Data quality"],
];

const number = (value: number | null | undefined) => value === null || value === undefined
  ? "—" : new Intl.NumberFormat("en-US").format(value);
const reward = (value: number | null) => value === null ? "—" : value.toFixed(3);
const duration = (seconds: number | null) => {
  if (seconds === null) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m` : `${seconds}s`;
};
const label = (value: string) => value.replaceAll("-", " ").replace(/\b\w/g, (character) => character.toUpperCase());
const meanReward = (jobs: Job[]) => {
  const values = jobs.map((job) => job.reward).filter((value): value is number => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
};
const EMPTY_DATA: DashboardData = {
  generatedAt: "",
  dataset: {
    name: "No data loaded", taskCount: 0, runCount: 0, trajectoryCount: 0, atifCount: 0,
    totalSteps: 0, totalToolCalls: 0, averageReward: null,
    outcomes: { passed: 0, partial: 0, failed: 0, unknown: 0 }, formats: {}, schemas: {},
  },
  tasks: [],
};

function Summary({ data }: { data: Dataset }) {
  const empty = data.runCount === 0 && data.taskCount === 0;
  const items = [
    ["Tasks", data.taskCount], ["Runs", data.runCount], ["Readable trajectories", data.trajectoryCount],
    ["ATIF trajectories", data.atifCount], ["Steps", data.totalSteps], ["Tool calls", data.totalToolCalls],
  ];
  return <dl className="summary">{items.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{empty ? "—" : number(value as number)}</dd></div>)}</dl>;
}

function OutcomeChart({ data }: { data: Dataset }) {
  const tones = ["#111111", "#555555", "#999999", "#dedede"];
  let cursor = 0;
  const rows = ["passed", "partial", "failed", "unknown"].map((outcome, index) => {
    const count = data.outcomes[outcome] ?? 0;
    const share = data.runCount ? count / data.runCount : 0;
    const start = cursor;
    cursor += share * 360;
    return { outcome, count, share, tone: tones[index], start, end: cursor };
  });
  const background = data.runCount ? `conic-gradient(${rows.map((row) => `${row.tone} ${row.start}deg ${row.end}deg`).join(", ")})` : "#fff";
  return <div className="outcome-composition"><div className="pie-column"><div className="outcome-pie" role="img" aria-label="Share of runs by outcome" style={{ background }} /><p><em>{data.runCount || "—"}</em> total runs</p></div><table className="outcome-key"><thead><tr><th>Outcome</th><th className="numeric">Run</th><th className="numeric">Share</th></tr></thead><tbody>{rows.map((row) => <tr key={row.outcome}><td><i style={{ background: data.runCount ? row.tone : "#fff" }} />{label(row.outcome)}</td><td className="numeric">{data.runCount ? row.count : "—"}</td><td className="numeric">{data.runCount ? `${(row.share * 100).toFixed(1)}%` : "—"}</td></tr>)}</tbody></table></div>;
}

function TaskTable({ tasks, openTask, limit }: { tasks: Task[]; openTask: (taskId: string) => void; limit?: number }) {
  const rows = limit ? tasks.slice(0, limit) : tasks;
  return <div className="table-scroll"><table className="interactive-table"><thead><tr><th>Task</th><th>Category</th><th>Difficulty</th><th className="numeric">Runs</th><th className="numeric">Mean reward</th><th className="numeric">Trajectories</th></tr></thead><tbody>{rows.length === 0 && <tr className="empty-row"><td colSpan={6}>No data loaded · choose a Harbor folder to begin</td></tr>}{rows.map((task) => {
    const available = task.jobs.filter((job) => job.trajectoryAvailable).length;
    return <tr key={task.id} tabIndex={0} onClick={() => openTask(task.id)} onKeyDown={(event) => { if (event.key === "Enter") openTask(task.id); }}><td><strong>{task.id}</strong><small>{task.vendor}</small></td><td>{task.category}</td><td>{task.difficulty}</td><td className="numeric">{task.jobs.length}</td><td className="numeric">{reward(meanReward(task.jobs))}</td><td className="numeric">{available} / {task.jobs.length}</td></tr>;
  })}</tbody></table></div>;
}

function Overview({ data, openTask, showTasks }: { data: DashboardData; openTask: (id: string) => void; showTasks: () => void }) {
  const sortedTasks = [...data.tasks].sort((a, b) => b.jobs.length - a.jobs.length);
  const empty = data.tasks.length === 0;
  const coverage = (value: number) => data.dataset.runCount ? `${(value / data.dataset.runCount * 100).toFixed(1)}%` : "—";
  return <>
    <section className="page-heading"><h2>Dataset overview</h2><p>{empty ? "The workspace is ready. Load a local Harbor folder to populate the analysis." : "A local, read-only view of task definitions, run results, and agent trajectories."}</p></section>
    {empty && <div className="empty-notice" role="status"><strong>No data loaded</strong><span>Use “Choose folder” to select the Harbor pack root. Files are analyzed locally and are never uploaded.</span></div>}
    <Summary data={data.dataset} />
    <div className="two-column overview-section">
      <section><h3>Run outcomes</h3><OutcomeChart data={data.dataset} /><p className="note">{empty ? "Mean reward and outcome shares will appear after a folder is loaded." : <>Mean reward <em>{reward(data.dataset.averageReward)}</em>. Rewards are shown as recorded and are not normalized across tasks.</>}</p></section>
      <section><h3>Trajectory coverage</h3><table><tbody><tr><th>Readable</th><td className="numeric">{empty ? "—" : data.dataset.trajectoryCount}</td><td>{coverage(data.dataset.trajectoryCount)}</td></tr><tr><th>Canonical ATIF</th><td className="numeric">{empty ? "—" : data.dataset.atifCount}</td><td>{coverage(data.dataset.atifCount)}</td></tr><tr><th>Adapted</th><td className="numeric">{empty ? "—" : data.dataset.trajectoryCount - data.dataset.atifCount}</td><td>{empty ? "No data loaded" : "Legacy or message format"}</td></tr><tr><th>Empty</th><td className="numeric">{empty ? "—" : data.dataset.runCount - data.dataset.trajectoryCount}</td><td>{empty ? "No data loaded" : "Result retained; no steps"}</td></tr></tbody></table></section>
    </div>
    <section className="overview-section tasks-section"><div className="section-row"><h3>Tasks by run count</h3><button className="link-button" onClick={showTasks}>View all tasks</button></div><TaskTable tasks={sortedTasks} openTask={openTask} limit={10} /></section>
  </>;
}

function Tasks({ tasks, openTask }: { tasks: Task[]; openTask: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const categories = [...new Set(tasks.map((task) => task.category))].sort();
  const filtered = tasks.filter((task) => (category === "all" || task.category === category) && `${task.id} ${task.description} ${task.keywords.join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  return <><section className="page-heading"><h2>Tasks</h2><p>{tasks.length ? "Select a row to open its runs and trajectories." : "Task definitions will appear here after a local folder is loaded."}</p></section><div className="filters"><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tasks" aria-label="Search tasks" disabled={!tasks.length} /><select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Filter by category" disabled={!tasks.length}><option value="all">All categories</option>{categories.map((value) => <option key={value}>{value}</option>)}</select><span>{tasks.length ? `${filtered.length} tasks` : "No data loaded"}</span></div><TaskTable tasks={filtered} openTask={openTask} /></>;
}

function useTrajectory(job: Job | undefined, cache: React.MutableRefObject<Map<string, Trajectory>>) {
  const [trajectory, setTrajectory] = useState<Trajectory | null>(null);
  useEffect(() => {
    if (!job) return;
    let active = true;
    const cached = cache.current.get(job.id);
    if (cached) { setTrajectory(cached); return () => { active = false; }; }
    setTrajectory(null);
    fetch(job.trajectoryUrl).then((response) => response.json()).then((value: Trajectory) => { cache.current.set(job.id, value); if (active) setTrajectory(value); });
    return () => { active = false; };
  }, [job, cache]);
  return trajectory;
}

function RunSummary({ job }: { job: Job }) {
  const fields = [["Outcome", label(job.outcome)], ["Reward", reward(job.reward)], ["Steps", job.steps], ["Tool calls", job.toolCalls], ["Duration", duration(job.durationSeconds)], ["Trace format", job.schemaVersion ?? label(job.format)], ["Input tokens", number(job.inputTokens)], ["Output tokens", number(job.outputTokens)]];
  return <table className="run-summary"><tbody><tr>{fields.map(([name]) => <th key={name}>{name}</th>)}</tr><tr>{fields.map(([name, value]) => <td key={name}>{value}</td>)}</tr></tbody></table>;
}

function TraceContent({ step }: { step: Step | undefined }) {
  if (!step) return <p className="empty">No step selected.</p>;
  return <div className="trace-content"><div className="step-title"><strong>Step {step.index + 1}</strong><span>source: {step.role}</span><span>{step.timestamp ? new Date(step.timestamp).toLocaleString() : "no timestamp"}</span></div>
    {step.message && <section><h4>Message</h4><pre>{step.message}</pre></section>}
    {step.reasoning && <section><h4>Reasoning</h4><pre>{step.reasoning}</pre></section>}
    {step.toolCalls.length > 0 && <section><h4>Tool calls ({step.toolCalls.length})</h4>{step.toolCalls.map((call) => <details open key={call.id}><summary>{call.name}</summary>{call.arguments && <pre>{call.arguments}</pre>}</details>)}</section>}
    {step.observation && <section><h4>Observation</h4><pre>{step.observation}</pre></section>}
  </div>;
}

function TrajectoryView({ tasks, task, jobId, setJobId, openTask, cache }: { tasks: Task[]; task: Task; jobId: string; setJobId: (id: string) => void; openTask: (id: string) => void; cache: React.MutableRefObject<Map<string, Trajectory>> }) {
  const job = task.jobs.find((value) => value.id === jobId) ?? task.jobs[0];
  const trajectory = useTrajectory(job, cache);
  const [stepIndex, setStepIndex] = useState(0);
  const [query, setQuery] = useState("");
  useEffect(() => setStepIndex(0), [job.id]);
  const steps = trajectory?.steps.filter((step) => `${step.message} ${step.reasoning} ${step.observation} ${step.toolCalls.map((call) => call.name).join(" ")}`.toLowerCase().includes(query.toLowerCase())) ?? [];
  return <><section className="page-heading"><h2>Trajectory</h2><p>Read the ordered messages, reasoning, tool calls, and observations for one run.</p></section>
    <div className="selectors"><label>Task<select value={task.id} onChange={(event) => openTask(event.target.value)}>{tasks.map((value) => <option key={value.id}>{value.id}</option>)}</select></label><label>Run<select value={job.id} onChange={(event) => setJobId(event.target.value)}>{task.jobs.map((value) => <option value={value.id} key={value.id}>{value.agent} / {value.model} / {value.jobId}</option>)}</select></label></div>
    <div className="task-description"><strong>{task.id}</strong><span>{task.category} · {task.difficulty} · {task.vendor}</span><p>{task.description}</p></div>
    <RunSummary job={job} />
    {!job.trajectoryAvailable ? <p className="empty">This run has a result but no replayable trajectory steps. {job.trajectoryIssue}</p> : !trajectory ? <p className="empty">Loading trajectory…</p> : <div className="trace-layout"><aside><input value={query} onChange={(event) => { setQuery(event.target.value); setStepIndex(0); }} placeholder="Search steps" aria-label="Search trajectory steps" /><p>{steps.length} of {trajectory.steps.length} steps</p><ol>{steps.map((step, index) => <li key={`${step.id}-${index}`}><button className={index === stepIndex ? "selected" : ""} onClick={() => setStepIndex(index)}><span>{step.index + 1}</span><strong>{step.role}</strong><small>{step.toolCalls.map((call) => call.name).join(", ") || step.message.slice(0, 55) || "empty step"}</small></button></li>)}</ol></aside><main><TraceContent step={steps[stepIndex]} /></main></div>}
  </>;
}

function Compare({ tasks, task, openTask, cache }: { tasks: Task[]; task: Task; openTask: (id: string) => void; cache: React.MutableRefObject<Map<string, Trajectory>> }) {
  const readable = task.jobs.filter((job) => job.trajectoryAvailable);
  const [leftId, setLeftId] = useState(readable[0]?.id ?? task.jobs[0]?.id);
  const [rightId, setRightId] = useState(readable[1]?.id ?? readable[0]?.id ?? task.jobs[0]?.id);
  const left = task.jobs.find((job) => job.id === leftId) ?? task.jobs[0];
  const right = task.jobs.find((job) => job.id === rightId) ?? task.jobs[0];
  const leftTrace = useTrajectory(left, cache);
  const rightTrace = useTrajectory(right, cache);
  const actions = (trace: Trajectory | null) => trace?.steps.filter((step) => step.role === "agent" && (step.toolCalls.length || step.reasoning || step.message)).slice(0, 15) ?? [];
  const metrics = [["Outcome", label(left.outcome), label(right.outcome)], ["Reward", reward(left.reward), reward(right.reward)], ["Steps", left.steps, right.steps], ["Tool calls", left.toolCalls, right.toolCalls], ["Duration", duration(left.durationSeconds), duration(right.durationSeconds)], ["Output tokens", number(left.outputTokens), number(right.outputTokens)], ["Format", left.schemaVersion ?? left.format, right.schemaVersion ?? right.format]];
  return <><section className="page-heading"><h2>Compare runs</h2><p>Compare two runs from the same task. Ordered actions are shown without semantic alignment.</p></section><div className="selectors three"><label>Task<select value={task.id} onChange={(event) => openTask(event.target.value)}>{tasks.map((value) => <option key={value.id}>{value.id}</option>)}</select></label><label>Run A<select value={left.id} onChange={(event) => setLeftId(event.target.value)}>{task.jobs.map((value) => <option value={value.id} key={value.id}>{value.agent} / {value.model} / {value.jobId}</option>)}</select></label><label>Run B<select value={right.id} onChange={(event) => setRightId(event.target.value)}>{task.jobs.map((value) => <option value={value.id} key={value.id}>{value.agent} / {value.model} / {value.jobId}</option>)}</select></label></div>
    <section><h3>Summary</h3><table><thead><tr><th>Metric</th><th>Run A</th><th>Run B</th></tr></thead><tbody>{metrics.map(([name, a, b]) => <tr key={name}><th>{name}</th><td>{a}</td><td>{b}</td></tr>)}</tbody></table></section>
    <section><h3>First 15 agent actions</h3><div className="compare-actions">{[actions(leftTrace), actions(rightTrace)].map((steps, column) => <ol key={column}>{steps.map((step) => <li key={`${step.id}-${step.index}`}><span>{step.index + 1}</span><div><strong>{step.toolCalls.map((call) => call.name).join(", ") || "agent response"}</strong><p>{(step.reasoning || step.message).slice(0, 220) || "No text captured"}</p></div></li>)}</ol>)}</div></section>
  </>;
}

function EmptyRunView({ mode }: { mode: "trajectory" | "compare" }) {
  const compare = mode === "compare";
  const fields = compare ? ["Metric", "Run A", "Run B"] : ["Outcome", "Reward", "Steps", "Tool calls", "Duration", "Trace format", "Input tokens", "Output tokens"];
  return <>
    <section className="page-heading"><h2>{compare ? "Compare runs" : "Trajectory"}</h2><p>{compare ? "Run comparisons will appear after a local folder is loaded." : "Ordered messages, reasoning, tool calls, and observations will appear here."}</p></section>
    <div className="empty-notice" role="status"><strong>No data loaded</strong><span>Choose a Harbor folder before selecting tasks and runs.</span></div>
    <div className={`selectors ${compare ? "three" : ""}`}><label>Task<select disabled><option>No data loaded</option></select></label><label>{compare ? "Run A" : "Run"}<select disabled><option>—</option></select></label>{compare && <label>Run B<select disabled><option>—</option></select></label>}</div>
    {compare ? <section><h3>Summary</h3><table><thead><tr>{fields.map((field) => <th key={field}>{field}</th>)}</tr></thead><tbody><tr className="empty-row"><td colSpan={3}>No run data available</td></tr></tbody></table></section>
      : <><table className="run-summary"><tbody><tr>{fields.map((field) => <th key={field}>{field}</th>)}</tr><tr>{fields.map((field) => <td key={field}>—</td>)}</tr></tbody></table><div className="trace-layout empty-trace"><aside><input disabled placeholder="Search steps" aria-label="Search trajectory steps" /><p>— steps</p></aside><main><p className="empty">No trajectory loaded.</p></main></div></>}
    {compare && <section><h3>First 15 agent actions</h3><div className="compare-actions empty-actions"><p>No Run A data</p><p>No Run B data</p></div></section>}
  </>;
}

function Quality({ data, openTask }: { data: DashboardData; openTask: (id: string) => void }) {
  const missing = data.tasks.flatMap((task) => task.jobs).filter((job) => !job.trajectoryAvailable);
  const formats = Object.entries(data.dataset.formats);
  const schemas = Object.entries(data.dataset.schemas);
  const empty = data.tasks.length === 0;
  return <><section className="page-heading"><h2>Data quality</h2><p>{empty ? "Format coverage and missing trajectory records will appear after data is loaded." : "Observed source formats and runs with missing trajectory steps."}</p></section>{empty && <div className="empty-notice" role="status"><strong>No data loaded</strong><span>Load a folder to inspect trajectory formats, ATIF versions, and missing steps.</span></div>}<div className="two-column"><section><h3>Trajectory formats</h3><table><thead><tr><th>Format</th><th className="numeric">Runs</th></tr></thead><tbody>{formats.length === 0 && <tr className="empty-row"><td colSpan={2}>No data loaded</td></tr>}{formats.map(([format, count]) => <tr key={format}><td>{format}</td><td className="numeric">{count}</td></tr>)}</tbody></table></section><section><h3>ATIF versions</h3><table><thead><tr><th>Schema</th><th className="numeric">Runs</th></tr></thead><tbody>{schemas.length === 0 && <tr className="empty-row"><td colSpan={2}>No data loaded</td></tr>}{schemas.map(([schema, count]) => <tr key={schema}><td>{schema}</td><td className="numeric">{count}</td></tr>)}</tbody></table></section></div><section><h3>Runs without replayable steps {empty ? "" : `(${missing.length})`}</h3><div className="table-scroll"><table className="interactive-table"><thead><tr><th>Task</th><th>Run</th><th>Agent</th><th>Model</th><th>Source state</th></tr></thead><tbody>{missing.length === 0 && <tr className="empty-row"><td colSpan={5}>{empty ? "No data loaded" : "No missing trajectories"}</td></tr>}{missing.map((job) => <tr key={job.id} onClick={() => openTask(job.taskId)}><td>{job.taskId}</td><td>{job.jobId}</td><td>{job.agent}</td><td>{job.model}</td><td>{job.trajectoryIssue ?? job.format}</td></tr>)}</tbody></table></div></section></>;
}

export default function Dashboard() {
  const [data, setData] = useState<DashboardData>(EMPTY_DATA);
  const [view, setView] = useState<View>("overview");
  const [taskId, setTaskId] = useState("");
  const [jobId, setJobId] = useState("");
  const [importState, setImportState] = useState<ImportState | null>(null);
  const [showImportStatus, setShowImportStatus] = useState(false);
  const cache = useRef(new Map<string, Trajectory>());
  const folderInput = useRef<HTMLInputElement>(null);
  const importDelay = useRef<number | null>(null);
  const importDismiss = useRef<number | null>(null);
  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
    folderInput.current?.setAttribute("directory", "");
    return () => {
      if (importDelay.current !== null) window.clearTimeout(importDelay.current);
      if (importDismiss.current !== null) window.clearTimeout(importDismiss.current);
    };
  }, []);
  const task = useMemo(() => data.tasks.find((value) => value.id === taskId) ?? data.tasks[0], [data, taskId]);
  const openTask = (id: string, nextView: View = "trajectory") => { const selected = data.tasks.find((value) => value.id === id); if (!selected) return; setTaskId(id); setJobId(selected.jobs.find((job) => job.trajectoryAvailable)?.id ?? selected.jobs[0]?.id ?? ""); setView(nextView); };
  const loadFolder = async (files: FileList | null) => {
    if (!files?.length) return;
    if (importDelay.current !== null) window.clearTimeout(importDelay.current);
    if (importDismiss.current !== null) window.clearTimeout(importDismiss.current);
    const startedAt = performance.now();
    setShowImportStatus(false);
    setImportState({ kind: "loading", message: `Reading ${files.length.toLocaleString()} file entries…`, progress: 0 });
    importDelay.current = window.setTimeout(() => setShowImportStatus(true), 500);
    try {
      const imported = await importHarborFolder(files, ({ phase, current, total, progress }) => {
        const count = `${current.toLocaleString()} / ${total.toLocaleString()}`;
        const message = phase === "indexing" ? `Indexing folder… ${count} file entries`
          : phase === "tasks" ? `Reading task definitions… ${count} tasks`
          : phase === "runs" ? `Parsing runs and trajectories… ${count} runs`
          : "Preparing dashboard…";
        setImportState({ kind: "loading", message, progress });
      });
      cache.current = new Map(imported.trajectories as Map<string, Trajectory>);
      setData(imported.data as DashboardData);
      const firstTask = [...imported.data.tasks].sort((a, b) => b.jobs.length - a.jobs.length)[0];
      setTaskId(firstTask.id);
      setJobId(firstTask.jobs.find((job) => job.trajectoryAvailable)?.id ?? firstTask.jobs[0]?.id ?? "");
      setView("overview");
      const elapsed = performance.now() - startedAt;
      const elapsedLabel = elapsed < 1000 ? `${Math.round(elapsed)} ms` : `${(elapsed / 1000).toFixed(1)} s`;
      if (importDelay.current !== null) window.clearTimeout(importDelay.current);
      setShowImportStatus(true);
      setImportState({ kind: "success", message: `Loaded ${imported.data.dataset.taskCount} tasks and ${imported.data.dataset.runCount} runs in ${elapsedLabel}. ${imported.data.dataset.trajectoryCount} readable trajectories · files remain local.` });
      importDismiss.current = window.setTimeout(() => { setImportState(null); setShowImportStatus(false); }, 6000);
    } catch (reason) {
      if (importDelay.current !== null) window.clearTimeout(importDelay.current);
      setShowImportStatus(true);
      setImportState({ kind: "error", message: reason instanceof Error ? reason.message : "Unable to read this folder." });
    } finally {
      if (folderInput.current) folderInput.current.value = "";
    }
  };
  const hasData = data.tasks.length > 0;
  return <><header className="site-header"><div><h1>Harbor trajectory visualizer</h1><p>{hasData ? <><em>{data.dataset.name}</em> · local folder · analyzed <em>{new Date(data.generatedAt).toLocaleString()}</em></> : <><em>No data loaded</em> · local-only workspace</>}</p></div><div className="header-actions"><nav>{views.map(([id, name]) => <button className={view === id ? "active" : ""} key={id} onClick={() => setView(id)}>{name}</button>)}</nav><button className="folder-button" disabled={importState?.kind === "loading"} onClick={() => folderInput.current?.click()}>{importState?.kind === "loading" ? "Reading…" : "Choose folder"}</button><input ref={folderInput} className="folder-input" type="file" multiple aria-label="Choose Harbor data folder" onChange={(event) => loadFolder(event.currentTarget.files)} /></div></header>{importState && (importState.kind !== "loading" || showImportStatus) && <div className={`import-status ${importState.kind}`} role={importState.kind === "error" ? "alert" : "status"}><div className="import-status-copy"><span>{importState.message}</span>{importState.kind === "loading" && <div className="import-progress" role="progressbar" aria-label="Folder analysis progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((importState.progress ?? 0) * 100)}><span style={{ width: `${Math.round((importState.progress ?? 0) * 100)}%` }} /></div>}</div><button aria-label="Dismiss import message" onClick={() => { setImportState(null); setShowImportStatus(false); }}>×</button></div>}<main className="page">
    {view === "overview" && <Overview data={data} openTask={openTask} showTasks={() => setView("tasks")} />}
    {view === "tasks" && <Tasks tasks={data.tasks} openTask={openTask} />}
    {view === "trajectory" && (task ? <TrajectoryView tasks={data.tasks} task={task} jobId={jobId} setJobId={setJobId} openTask={openTask} cache={cache} /> : <EmptyRunView mode="trajectory" />)}
    {view === "compare" && (task ? <Compare key={task.id} tasks={data.tasks} task={task} openTask={(id) => openTask(id, "compare")} cache={cache} /> : <EmptyRunView mode="compare" />)}
    {view === "quality" && <Quality data={data} openTask={openTask} />}
  </main></>;
}
