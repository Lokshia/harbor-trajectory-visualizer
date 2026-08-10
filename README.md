# Harbor trajectory visualizer

This is a local-first visualizer for Harbor tasks and agent trajectories. It reads a Harbor task folder in the browser, keeps incomplete runs visible, and supports analysis from dataset overview down to individual tool calls. The interface is intentionally monochrome and table-first so the data remains the focus.

## What it answers

- **Overview:** What is in this pack, how did the runs score, and how much trajectory evidence is actually readable?
- **Task explorer:** Which domains, tasks, agents, and models are represented?
- **Trajectory replay:** What message, reasoning, tool call, and observation occurred at each step?
- **Run comparison:** How did two attempts on the same task differ in score, cost signals, and early action sequence?
- **Data quality:** Which traces are canonical ATIF, adapted from another shape, or empty?

The repository intentionally contains no task or trajectory snapshot. It opens as an empty analysis workspace; each user chooses a local Harbor folder from the interface.

## Why these components exist

The platform deliberately separates outcome from evidence. Reward alone is not enough to explain an agent run, while a trajectory without source health can be misleading.

1. The overview provides a fast inventory and exposes trajectory coverage beside reward.
2. The task explorer makes every aggregate drillable instead of leaving users with disconnected charts.
3. Replay is the central diagnostic surface because it preserves the causal sequence of agent action and environment feedback.
4. Comparison is task-scoped and avoids claiming perfect semantic alignment between heterogeneous traces.
5. Data quality keeps missing and adapted records visible rather than silently filtering them out.

## Data handling

Raw Harbor data stays outside the application and remains read-only. The browser folder importer scans:

```text
tasks/<task>/
  task.toml
  instruction.md
  jobs/<run>/
    config.json
    result.json
    agent/trajectory.json
    artifacts/
```

It normalizes selected files in browser memory. Nothing is uploaded, written back to disk, or retained after the page is refreshed. `public/data/` is ignored by Git to reduce the risk of accidentally committing a generated snapshot.

Supported trajectory shapes:

- ATIF v1.2, v1.5, v1.6, and v1.7
- legacy step arrays
- message/content conversation traces
- empty or unsupported traces, retained as explicit quality states

No original task environment, solution, verifier source, or artifact payload is copied into the browser snapshot.

## Run locally

Requirements: Node.js 22.13 or newer.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Open a folder from the UI

Click **Choose folder** in the top-right corner and select the Harbor pack root—the folder that contains `tasks/` and, when available, `PACK_MANIFEST.json`.

The browser reads only `task.toml`, `instruction.md`, job configuration/results, and trajectory JSON. Artifact filenames are counted without reading their contents. Nothing is uploaded and no source file is changed. The selected dataset exists in memory until the page is refreshed.

## Validate

```bash
npm run build
node --test tests/rendered-html.test.mjs
```

## Current boundaries

- Metrics reflect the supplied files and are not normalized for task difficulty or sample imbalance.
- Mean reward compares observed runs; it is not a leaderboard claim.
- Legacy adapters preserve available content but cannot invent missing timestamps or token metrics.
- Run comparison aligns summaries and ordered actions, not semantic intent.
- Annotation persistence and artifact-native previews are natural next extensions but are not required for the two-day core demo.
