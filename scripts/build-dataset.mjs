import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packRoot = path.resolve(process.argv[2] ?? path.join(projectRoot, "..", "tbench-harbor-interview-pack"));
const taskRoot = path.join(packRoot, "tasks");
const outputRoot = path.join(projectRoot, "public", "data");
const trajectoryOutputRoot = path.join(outputRoot, "trajectories");

const readText = async (filePath) => {
  try { return await readFile(filePath, "utf8"); } catch { return null; }
};

const readJson = async (filePath) => {
  const text = await readText(filePath);
  if (text === null || text.trim() === "") return { value: null, error: "empty" };
  try { return { value: JSON.parse(text), error: null }; }
  catch (error) { return { value: null, error: error instanceof Error ? error.message : "invalid JSON" }; }
};

const asText = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
};

const firstNumber = (...values) => {
  for (const value of values) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
};

const parseTomlValue = (source, key) => source.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"))?.[1] ?? null;
const parseTomlArray = (source, key) => {
  const match = source.match(new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m"));
  return match ? [...match[1].matchAll(/"([^"]*)"/g)].map((item) => item[1]) : [];
};
const durationSeconds = (startedAt, finishedAt) => {
  if (!startedAt || !finishedAt) return null;
  const duration = (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000;
  return Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : null;
};

const normalizeToolCalls = (calls) => Array.isArray(calls) ? calls.map((call, index) => ({
  id: call?.tool_call_id ?? call?.id ?? `tool-${index + 1}`,
  name: call?.function?.name ?? call?.name ?? call?.tool_name ?? "tool",
  arguments: asText(call?.function?.arguments ?? call?.arguments ?? call?.args ?? call?.input),
})) : [];

const normalizeAtif = (trajectory) => trajectory.steps.map((step, index) => ({
  id: String(step.step_id ?? index + 1), index,
  role: step.source ?? step.role ?? "agent", timestamp: step.timestamp ?? null,
  message: asText(step.message ?? step.text ?? step.content),
  reasoning: asText(step.reasoning_content ?? step.reasoning ?? step.thought),
  toolCalls: normalizeToolCalls(step.tool_calls ?? step.toolCalls),
  observation: asText(step.observation ?? step.observations ?? step.result), metrics: step.metrics ?? null,
}));

const normalizeLegacy = (trajectory) => trajectory.map((step, index) => ({
  id: String(step?.index ?? index + 1), index,
  role: step?.role ?? step?.source ?? "agent", timestamp: step?.timestamp ?? null,
  message: asText(step?.text ?? step?.message ?? step?.content),
  reasoning: asText(step?.reasoning ?? step?.reasoning_content),
  toolCalls: normalizeToolCalls(step?.toolCalls ?? step?.tool_calls),
  observation: asText(step?.observation ?? step?.result ?? step?.edits), metrics: step?.metrics ?? null,
}));

const normalizeConversation = (trajectory) => trajectory.messages.map((message, index) => {
  const text = [], reasoning = [], toolCalls = [], observations = [];
  for (const part of Array.isArray(message.content) ? message.content : []) {
    if (typeof part === "string") text.push(part);
    else if (part?.type === "text") text.push(asText(part.text));
    else if (part?.type === "thinking") reasoning.push(asText(part.thinking ?? part.text));
    else if (part?.type === "tool_use") toolCalls.push({ id: part.id ?? `tool-${toolCalls.length + 1}`, name: part.name ?? "tool", arguments: asText(part.input) });
    else if (part?.type === "tool_result") observations.push(asText(part.content ?? part.output));
    else text.push(asText(part));
  }
  return { id: String(index + 1), index, role: message.role ?? "agent", timestamp: message.timestamp ?? null,
    message: text.join("\n\n"), reasoning: reasoning.join("\n\n"), toolCalls,
    observation: observations.join("\n\n"), metrics: message.metrics ?? null };
});

const normalizeTrajectory = (trajectory, parseError) => {
  if (parseError === "empty") return { format: "empty", schemaVersion: null, steps: [], issue: "Empty trajectory file" };
  if (parseError) return { format: "invalid", schemaVersion: null, steps: [], issue: `Invalid JSON: ${parseError}` };
  if (Array.isArray(trajectory) && trajectory.length === 0) return { format: "empty", schemaVersion: null, steps: [], issue: "Trajectory array contains no steps" };
  if (Array.isArray(trajectory)) return { format: "legacy", schemaVersion: null, steps: normalizeLegacy(trajectory), issue: null };
  if (trajectory && Array.isArray(trajectory.steps)) return { format: "atif", schemaVersion: trajectory.schema_version ?? "ATIF (unversioned)", steps: normalizeAtif(trajectory), issue: null };
  if (trajectory && Array.isArray(trajectory.messages)) return { format: "conversation", schemaVersion: null, steps: normalizeConversation(trajectory), issue: "Converted from message-based trace" };
  return { format: "unsupported", schemaVersion: trajectory?.schema_version ?? null, steps: [], issue: "Unsupported trajectory shape" };
};

const rewardFrom = (result) => {
  const rewards = result?.verifier_result?.rewards;
  if (typeof rewards === "number") return rewards;
  if (rewards && typeof rewards === "object") {
    const preferred = firstNumber(rewards.reward, rewards.score, rewards.total);
    if (preferred !== null) return preferred;
    for (const value of Object.values(rewards)) { const number = firstNumber(value); if (number !== null) return number; }
  }
  return firstNumber(result?.reward, result?.grade, result?.verifier_result?.reward);
};

const outcomeFrom = (result, reward) => {
  const status = String(result?.status ?? "").toLowerCase();
  if (result?.exception_info || ["error", "failed", "failure", "timeout"].includes(status)) return "failed";
  if (result?.passed === true || status === "passed" || (reward !== null && reward >= 0.999999)) return "passed";
  if (reward !== null && reward > 0) return "partial";
  if (reward === 0) return "failed";
  return status || "unknown";
};

const listArtifacts = async (jobPath) => {
  const counts = {};
  const walk = async (directory) => {
    let entries; try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const itemPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(itemPath);
      else { const extension = path.extname(entry.name).slice(1).toLowerCase() || "file"; counts[extension] = (counts[extension] ?? 0) + 1; }
    }
  };
  await walk(path.join(jobPath, "artifacts"));
  return counts;
};

const main = async () => {
  const manifestRead = await readJson(path.join(packRoot, "PACK_MANIFEST.json"));
  const manifest = Array.isArray(manifestRead.value) ? manifestRead.value : [];
  const manifestByTask = new Map(manifest.map((item) => [item.task, item]));
  const taskEntries = (await readdir(taskRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(trajectoryOutputRoot, { recursive: true });

  const tasks = [], allJobs = [];
  for (const taskEntry of taskEntries) {
    const taskId = taskEntry.name, taskPath = path.join(taskRoot, taskId), manifestTask = manifestByTask.get(taskId) ?? {};
    const toml = (await readText(path.join(taskPath, "task.toml"))) ?? "";
    const instruction = ((await readText(path.join(taskPath, "instruction.md"))) ?? "").trim();
    const jobEntries = (await readdir(path.join(taskPath, "jobs"), { withFileTypes: true })).filter((entry) => entry.isDirectory());
    const jobs = [];
    for (const jobEntry of jobEntries) {
      const jobId = jobEntry.name, jobPath = path.join(taskPath, "jobs", jobId);
      const [configRead, resultRead, trajectoryRead, artifacts] = await Promise.all([
        readJson(path.join(jobPath, "config.json")), readJson(path.join(jobPath, "result.json")),
        readJson(path.join(jobPath, "agent", "trajectory.json")), listArtifacts(jobPath),
      ]);
      const config = configRead.value ?? {}, result = resultRead.value ?? {};
      const normalized = normalizeTrajectory(trajectoryRead.value, trajectoryRead.error);
      const reward = rewardFrom(result);
      const agent = result?.agent_info?.name ?? result?.config?.agent?.name ?? config?.agent?.name ?? trajectoryRead.value?.agent?.name ?? "unknown";
      const model = result?.agent_info?.model_info?.name ?? result?.config?.agent?.model_name ?? config?.agent?.model_name ?? trajectoryRead.value?.agent?.model_name ?? "unknown";
      const startedAt = result?.started_at ?? normalized.steps.find((step) => step.timestamp)?.timestamp ?? null;
      const finishedAt = result?.finished_at ?? [...normalized.steps].reverse().find((step) => step.timestamp)?.timestamp ?? null;
      const toolCalls = normalized.steps.reduce((sum, step) => sum + step.toolCalls.length, 0);
      const id = createHash("sha1").update(`${taskId}/${jobId}`).digest("hex").slice(0, 14);
      const detail = { id, taskId, jobId, agent, model, reward, outcome: outcomeFrom(result, reward), format: normalized.format,
        schemaVersion: normalized.schemaVersion, issue: normalized.issue, steps: normalized.steps };
      await writeFile(path.join(trajectoryOutputRoot, `${id}.json`), JSON.stringify(detail), "utf8");
      const summary = { id, taskId, jobId, agent, model, reward, outcome: detail.outcome, format: normalized.format,
        schemaVersion: normalized.schemaVersion, trajectoryIssue: normalized.issue, trajectoryAvailable: normalized.steps.length > 0,
        steps: normalized.steps.length, toolCalls,
        inputTokens: firstNumber(result?.agent_result?.n_input_tokens, trajectoryRead.value?.final_metrics?.total_input_tokens),
        outputTokens: firstNumber(result?.agent_result?.n_output_tokens, trajectoryRead.value?.final_metrics?.total_output_tokens),
        cacheTokens: firstNumber(result?.agent_result?.n_cache_tokens, trajectoryRead.value?.final_metrics?.total_cache_tokens),
        costUsd: firstNumber(result?.agent_result?.cost_usd, trajectoryRead.value?.final_metrics?.total_cost_usd),
        durationSeconds: durationSeconds(startedAt, finishedAt), startedAt, finishedAt, artifacts,
        trajectoryUrl: `/data/trajectories/${id}.json` };
      jobs.push(summary); allJobs.push(summary);
    }
    jobs.sort((a, b) => (b.reward ?? -1) - (a.reward ?? -1) || b.steps - a.steps);
    tasks.push({ id: taskId, title: taskId.split("-").map((part) => part[0]?.toUpperCase() + part.slice(1)).join(" "),
      vendor: manifestTask.vendor_group ?? "Unknown vendor", category: parseTomlValue(toml, "category") ?? "uncategorized",
      difficulty: parseTomlValue(toml, "difficulty") ?? "unknown", keywords: parseTomlArray(toml, "keywords"),
      description: parseTomlValue(toml, "description") ?? instruction.split(/\n\n/)[0]?.replace(/^#+\s*/, "") ?? "",
      instruction, artifacts: manifestTask.artifacts ?? {}, declaredJobs: manifestTask.jobs ?? jobs.length,
      declaredFullTrajectories: manifestTask.full_trajectories ?? null, jobs });
  }

  const rewards = allJobs.map((job) => job.reward).filter((value) => typeof value === "number");
  const formats = Object.fromEntries([...new Set(allJobs.map((job) => job.format))].sort().map((format) => [format, allJobs.filter((job) => job.format === format).length]));
  const schemas = Object.fromEntries([...new Set(allJobs.map((job) => job.schemaVersion ?? "non-ATIF"))].sort().map((schema) => [schema, allJobs.filter((job) => (job.schemaVersion ?? "non-ATIF") === schema).length]));
  const dashboard = { generatedAt: new Date().toISOString(), dataset: { name: path.basename(packRoot), taskCount: tasks.length,
    runCount: allJobs.length, trajectoryCount: allJobs.filter((job) => job.trajectoryAvailable).length,
    atifCount: allJobs.filter((job) => job.format === "atif").length,
    totalSteps: allJobs.reduce((sum, job) => sum + job.steps, 0), totalToolCalls: allJobs.reduce((sum, job) => sum + job.toolCalls, 0),
    averageReward: rewards.length ? rewards.reduce((sum, value) => sum + value, 0) / rewards.length : null,
    outcomes: Object.fromEntries(["passed", "partial", "failed", "unknown"].map((outcome) => [outcome, allJobs.filter((job) => job.outcome === outcome).length])),
    formats, schemas }, tasks };
  await writeFile(path.join(outputRoot, "index.json"), JSON.stringify(dashboard), "utf8");
  console.log(`Indexed ${tasks.length} tasks, ${allJobs.length} runs, ${dashboard.dataset.trajectoryCount} readable trajectories.`);
};

await main();
