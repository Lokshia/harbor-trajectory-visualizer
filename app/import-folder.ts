type ToolCall = { id: string; name: string; arguments: string };
type Step = {
  id: string; index: number; role: string; timestamp: string | null; message: string; reasoning: string;
  toolCalls: ToolCall[]; observation: string; metrics: Record<string, unknown> | null;
};
export type ImportedTrajectory = {
  id: string; taskId: string; jobId: string; agent: string; model: string; reward: number | null;
  outcome: string; format: string; schemaVersion: string | null; issue: string | null; steps: Step[];
};
type FileGroup = { root: Map<string, File>; jobs: Map<string, Map<string, File>> };
export type ImportProgress = {
  phase: "indexing" | "tasks" | "runs" | "finalizing";
  current: number;
  total: number;
  progress: number;
};

const pathOf = (file: File) => (file.webkitRelativePath || file.name).replaceAll("\\", "/");
const asText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
};
const firstNumber = (...values: unknown[]) => {
  for (const value of values) { const parsed = Number(value); if (Number.isFinite(parsed)) return parsed; }
  return null;
};
const readJson = async (file?: File): Promise<{ value: any; error: string | null }> => {
  if (!file) return { value: null, error: "missing" };
  const text = await file.text();
  if (!text.trim()) return { value: null, error: "empty" };
  try { return { value: JSON.parse(text), error: null }; }
  catch (error) { return { value: null, error: error instanceof Error ? error.message : "invalid JSON" }; }
};
const tomlValue = (source: string, key: string) => source.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"))?.[1] ?? null;
const tomlArray = (source: string, key: string) => {
  const match = source.match(new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m"));
  return match ? [...match[1].matchAll(/"([^"]*)"/g)].map((item) => item[1]) : [];
};
const normalizeCalls = (calls: any): ToolCall[] => Array.isArray(calls) ? calls.map((call, index) => ({
  id: call?.tool_call_id ?? call?.id ?? `tool-${index + 1}`,
  name: call?.function?.name ?? call?.name ?? call?.tool_name ?? "tool",
  arguments: asText(call?.function?.arguments ?? call?.arguments ?? call?.args ?? call?.input),
})) : [];
const normalizeAtif = (trajectory: any): Step[] => trajectory.steps.map((step: any, index: number) => ({
  id: String(step.step_id ?? index + 1), index, role: step.source ?? step.role ?? "agent",
  timestamp: step.timestamp ?? null, message: asText(step.message ?? step.text ?? step.content),
  reasoning: asText(step.reasoning_content ?? step.reasoning ?? step.thought),
  toolCalls: normalizeCalls(step.tool_calls ?? step.toolCalls),
  observation: asText(step.observation ?? step.observations ?? step.result), metrics: step.metrics ?? null,
}));
const normalizeLegacy = (trajectory: any[]): Step[] => trajectory.map((step, index) => ({
  id: String(step?.index ?? index + 1), index, role: step?.role ?? step?.source ?? "agent",
  timestamp: step?.timestamp ?? null, message: asText(step?.text ?? step?.message ?? step?.content),
  reasoning: asText(step?.reasoning ?? step?.reasoning_content), toolCalls: normalizeCalls(step?.toolCalls ?? step?.tool_calls),
  observation: asText(step?.observation ?? step?.result ?? step?.edits), metrics: step?.metrics ?? null,
}));
const normalizeConversation = (trajectory: any): Step[] => trajectory.messages.map((message: any, index: number) => {
  const texts: string[] = [], reasoning: string[] = [], observations: string[] = [], toolCalls: ToolCall[] = [];
  for (const part of Array.isArray(message.content) ? message.content : []) {
    if (typeof part === "string") texts.push(part);
    else if (part?.type === "text") texts.push(asText(part.text));
    else if (part?.type === "thinking") reasoning.push(asText(part.thinking ?? part.text));
    else if (part?.type === "tool_use") toolCalls.push({ id: part.id ?? `tool-${toolCalls.length + 1}`, name: part.name ?? "tool", arguments: asText(part.input) });
    else if (part?.type === "tool_result") observations.push(asText(part.content ?? part.output));
    else texts.push(asText(part));
  }
  return { id: String(index + 1), index, role: message.role ?? "agent", timestamp: message.timestamp ?? null,
    message: texts.join("\n\n"), reasoning: reasoning.join("\n\n"), toolCalls,
    observation: observations.join("\n\n"), metrics: message.metrics ?? null };
});
const normalizeTrajectory = (value: any, error: string | null) => {
  if (error === "empty" || error === "missing") return { format: "empty", schemaVersion: null, steps: [] as Step[], issue: error === "missing" ? "Trajectory file is missing" : "Trajectory file is empty" };
  if (error) return { format: "invalid", schemaVersion: null, steps: [] as Step[], issue: `Invalid JSON: ${error}` };
  if (Array.isArray(value) && value.length === 0) return { format: "empty", schemaVersion: null, steps: [] as Step[], issue: "Trajectory array contains no steps" };
  if (Array.isArray(value)) return { format: "legacy", schemaVersion: null, steps: normalizeLegacy(value), issue: null };
  if (value && Array.isArray(value.steps)) return { format: "atif", schemaVersion: value.schema_version ?? "ATIF (unversioned)", steps: normalizeAtif(value), issue: null };
  if (value && Array.isArray(value.messages)) return { format: "conversation", schemaVersion: null, steps: normalizeConversation(value), issue: "Converted from message-based trace" };
  return { format: "unsupported", schemaVersion: value?.schema_version ?? null, steps: [] as Step[], issue: "Unsupported trajectory shape" };
};
const resultReward = (result: any) => {
  const rewards = result?.verifier_result?.rewards;
  if (typeof rewards === "number") return rewards;
  if (rewards && typeof rewards === "object") {
    const preferred = firstNumber(rewards.reward, rewards.score, rewards.total);
    if (preferred !== null) return preferred;
    for (const value of Object.values(rewards)) { const parsed = firstNumber(value); if (parsed !== null) return parsed; }
  }
  return firstNumber(result?.reward, result?.grade, result?.verifier_result?.reward);
};
const resultOutcome = (result: any, reward: number | null) => {
  const status = String(result?.status ?? "").toLowerCase();
  if (result?.exception_info || ["error", "failed", "failure", "timeout"].includes(status)) return "failed";
  if (result?.passed === true || status === "passed" || (reward !== null && reward >= .999999)) return "passed";
  if (reward !== null && reward > 0) return "partial";
  if (reward === 0) return "failed";
  return status || "unknown";
};
const durationSeconds = (start: unknown, finish: unknown) => {
  if (typeof start !== "string" || typeof finish !== "string") return null;
  const value = (Date.parse(finish) - Date.parse(start)) / 1000;
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
};
const artifactCounts = (files: Map<string, File>) => {
  const counts: Record<string, number> = {};
  for (const name of files.keys()) {
    if (!name.startsWith("artifacts/")) continue;
    const extension = name.split(".").pop()?.toLowerCase() || "file";
    counts[extension] = (counts[extension] ?? 0) + 1;
  }
  return counts;
};

export async function importHarborFolder(fileList: FileList, onProgress?: (progress: ImportProgress) => void) {
  const files = Array.from(fileList);
  if (!files.length) throw new Error("No files were selected.");
  const groups = new Map<string, FileGroup>();
  let manifestFile: File | undefined;
  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const file = files[fileIndex];
    const filePath = pathOf(file);
    if (filePath.endsWith("/PACK_MANIFEST.json") || filePath === "PACK_MANIFEST.json") manifestFile = file;
    if ((fileIndex + 1) % 50 === 0 || fileIndex === files.length - 1) {
      onProgress?.({ phase: "indexing", current: fileIndex + 1, total: files.length, progress: ((fileIndex + 1) / files.length) * 0.18 });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const match = filePath.match(/(?:^|\/)tasks\/([^/]+)\/(.+)$/);
    if (!match) continue;
    const [, taskId, remainder] = match;
    const group = groups.get(taskId) ?? { root: new Map(), jobs: new Map() };
    const jobMatch = remainder.match(/^jobs\/([^/]+)\/(.+)$/);
    if (jobMatch) {
      const jobFiles = group.jobs.get(jobMatch[1]) ?? new Map<string, File>();
      jobFiles.set(jobMatch[2], file);
      group.jobs.set(jobMatch[1], jobFiles);
    } else group.root.set(remainder, file);
    groups.set(taskId, group);
  }
  if (!groups.size) throw new Error("No Harbor tasks were found. Select the folder that contains tasks/.");

  const manifestRead = await readJson(manifestFile);
  const manifest = Array.isArray(manifestRead.value) ? manifestRead.value : [];
  const manifestByTask = new Map(manifest.map((item: any) => [item.task, item]));
  const firstPath = pathOf(files[0]);
  const rootName = firstPath.split("/")[0] || "selected-folder";
  const trajectories = new Map<string, ImportedTrajectory>();
  const tasks: any[] = [], allJobs: any[] = [];
  const totalTasks = groups.size;
  const totalJobs = [...groups.values()].reduce((sum, group) => sum + group.jobs.size, 0);
  let completedTasks = 0;
  let completedJobs = 0;
  let idCounter = 0;

  for (const [taskId, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const manifestTask: any = manifestByTask.get(taskId) ?? {};
    const toml = group.root.get("task.toml") ? await group.root.get("task.toml")!.text() : "";
    const instruction = group.root.get("instruction.md") ? (await group.root.get("instruction.md")!.text()).trim() : "";
    completedTasks += 1;
    onProgress?.({ phase: "tasks", current: completedTasks, total: totalTasks, progress: 0.18 + (completedTasks / totalTasks) * 0.12 });
    const jobs: any[] = [];
    for (const [jobId, jobFiles] of group.jobs) {
      const [configRead, resultRead, trajectoryRead] = await Promise.all([
        readJson(jobFiles.get("config.json")), readJson(jobFiles.get("result.json")), readJson(jobFiles.get("agent/trajectory.json")),
      ]);
      const config = configRead.value ?? {}, result = resultRead.value ?? {};
      const normalized = normalizeTrajectory(trajectoryRead.value, trajectoryRead.error);
      const jobReward = resultReward(result);
      const agent = result?.agent_info?.name ?? result?.config?.agent?.name ?? config?.agent?.name ?? trajectoryRead.value?.agent?.name ?? "unknown";
      const model = result?.agent_info?.model_info?.name ?? result?.config?.agent?.model_name ?? config?.agent?.model_name ?? trajectoryRead.value?.agent?.model_name ?? "unknown";
      const start = result?.started_at ?? normalized.steps.find((step) => step.timestamp)?.timestamp ?? null;
      const finish = result?.finished_at ?? [...normalized.steps].reverse().find((step) => step.timestamp)?.timestamp ?? null;
      const id = `local-${++idCounter}`;
      const detail: ImportedTrajectory = { id, taskId, jobId, agent, model, reward: jobReward, outcome: resultOutcome(result, jobReward),
        format: normalized.format, schemaVersion: normalized.schemaVersion, issue: normalized.issue, steps: normalized.steps };
      trajectories.set(id, detail);
      const summary = { id, taskId, jobId, agent, model, reward: jobReward, outcome: detail.outcome, format: detail.format,
        schemaVersion: detail.schemaVersion, trajectoryIssue: detail.issue, trajectoryAvailable: detail.steps.length > 0,
        steps: detail.steps.length, toolCalls: detail.steps.reduce((sum, step) => sum + step.toolCalls.length, 0),
        inputTokens: firstNumber(result?.agent_result?.n_input_tokens, trajectoryRead.value?.final_metrics?.total_input_tokens),
        outputTokens: firstNumber(result?.agent_result?.n_output_tokens, trajectoryRead.value?.final_metrics?.total_output_tokens),
        cacheTokens: firstNumber(result?.agent_result?.n_cache_tokens, trajectoryRead.value?.final_metrics?.total_cache_tokens),
        costUsd: firstNumber(result?.agent_result?.cost_usd, trajectoryRead.value?.final_metrics?.total_cost_usd),
        durationSeconds: durationSeconds(start, finish), startedAt: start, finishedAt: finish,
        artifacts: artifactCounts(jobFiles), trajectoryUrl: "" };
      jobs.push(summary); allJobs.push(summary);
      completedJobs += 1;
      onProgress?.({ phase: "runs", current: completedJobs, total: totalJobs, progress: 0.3 + (completedJobs / Math.max(totalJobs, 1)) * 0.68 });
      if (completedJobs % 10 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    jobs.sort((a, b) => (b.reward ?? -1) - (a.reward ?? -1) || b.steps - a.steps);
    tasks.push({ id: taskId, title: taskId.split("-").map((part) => part[0]?.toUpperCase() + part.slice(1)).join(" "),
      vendor: manifestTask.vendor_group ?? "Unknown vendor", category: tomlValue(toml, "category") ?? "uncategorized",
      difficulty: tomlValue(toml, "difficulty") ?? "unknown", keywords: tomlArray(toml, "keywords"),
      description: tomlValue(toml, "description") ?? instruction.split(/\n\n/)[0]?.replace(/^#+\s*/, "") ?? "",
      instruction, artifacts: manifestTask.artifacts ?? {}, declaredJobs: manifestTask.jobs ?? jobs.length,
      declaredFullTrajectories: manifestTask.full_trajectories ?? null, jobs });
  }
  const rewards = allJobs.map((job) => job.reward).filter((value): value is number => typeof value === "number");
  onProgress?.({ phase: "finalizing", current: 1, total: 1, progress: 0.99 });
  const formats = Object.fromEntries([...new Set<string>(allJobs.map((job) => job.format))].sort().map((format) => [format, allJobs.filter((job) => job.format === format).length]));
  const schemas = Object.fromEntries([...new Set<string>(allJobs.map((job) => job.schemaVersion ?? "non-ATIF"))].sort().map((schema) => [schema, allJobs.filter((job) => (job.schemaVersion ?? "non-ATIF") === schema).length]));
  const data = { generatedAt: new Date().toISOString(), dataset: { name: rootName, taskCount: tasks.length, runCount: allJobs.length,
    trajectoryCount: allJobs.filter((job) => job.trajectoryAvailable).length, atifCount: allJobs.filter((job) => job.format === "atif").length,
    totalSteps: allJobs.reduce((sum, job) => sum + job.steps, 0), totalToolCalls: allJobs.reduce((sum, job) => sum + job.toolCalls, 0),
    averageReward: rewards.length ? rewards.reduce((sum, value) => sum + value, 0) / rewards.length : null,
    outcomes: Object.fromEntries(["passed", "partial", "failed", "unknown"].map((outcome) => [outcome, allJobs.filter((job) => job.outcome === outcome).length])),
    formats, schemas }, tasks };
  onProgress?.({ phase: "finalizing", current: 1, total: 1, progress: 1 });
  return { data, trajectories };
}
