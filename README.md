# Harbor trajectory visualizer

A local browser interface for reviewing Harbor tasks, run results, and ATIF trajectories. The repository contains the application only; it does not include task definitions, trajectories, or a generated data snapshot.

The interface opens as an empty workspace. Data is loaded from a folder selected by the user and remains in browser memory until the page is refreshed.

## Requirements

- Node.js 22.13 or newer
- npm
- A Chromium-based browser with folder selection support
- Access to a Harbor data pack

## Quick start

```bash
git clone https://github.com/Lokshia/harbor-trajectory-visualizer.git
cd harbor-trajectory-visualizer
npm ci
npm run dev
```

Open the local URL printed in the terminal, usually `http://localhost:3000`.

The first screen should display `No data loaded`. This is the expected initial state.

## Load a Harbor folder

1. Click **Choose folder** in the top-right corner.
2. Select the Harbor pack root - the folder containing `tasks/` and, when available, `PACK_MANIFEST.json`.
3. Allow the browser to read the selected folder.
4. Wait for the completion message. The dashboard will then open on **Overview**.

Select the pack root, not the `tasks/` folder by itself. A supported pack normally follows this structure:

```text
harbor-pack/
  PACK_MANIFEST.json          optional
  tasks/
    <task-id>/
      task.toml
      instruction.md
      jobs/
        <run-id>/
          config.json
          result.json
          agent/
            trajectory.json
          artifacts/
```

For small folders, parsing may finish before the progress bar appears. Larger folders show separate indexing and run-parsing progress.

## Pages

| Page | Purpose | Basic use |
| --- | --- | --- |
| **Overview** | Summarizes tasks, runs, outcomes, rewards, and trajectory coverage. | Review the headline counts, outcome shares, coverage table, and tasks sorted by run count. |
| **Tasks** | Lists every task and its source metadata. | Search by task text, filter by source category, or select a row to open its trajectories. |
| **Trajectory** | Replays one run in chronological order. | Select a task and run, search the step list, then inspect messages, reasoning, tool calls, and observations. |
| **Compare** | Compares two runs from the same task. | Choose Run A and Run B to compare recorded metrics and the first 15 agent actions. |
| **Data quality** | Shows source formats, ATIF versions, and missing or empty trajectories. | Check whether a dataset is complete enough for analysis and identify runs that cannot be replayed. |

Category and difficulty values are read from each task's `task.toml`. They are source metadata, not classifications inferred by the application.

## Suggested test checklist

Use this sequence for a basic acceptance test:

- Open the application and confirm that the empty table framework is visible with `No data loaded`.
- Load a Harbor pack and confirm that the completion message reports tasks, runs, readable trajectories, and elapsed time.
- Check that **Overview** counts are consistent with the selected pack.
- Open **Tasks**, verify the task count, and try both search and category filtering.
- Select a task row and confirm that **Trajectory** opens a readable run.
- Change runs, search for a step, and inspect at least one tool call or observation.
- Open **Compare** and compare two runs from the same task.
- Open **Data quality** and review format counts and runs without replayable steps.
- Refresh the browser and confirm that the application returns to `No data loaded`.

## Data handling

The folder importer reads only the files needed for the interface:

- `task.toml`
- `instruction.md`
- job `config.json`
- job `result.json`
- `agent/trajectory.json`

Artifact filenames are counted, but artifact contents are not read. Selected files are not uploaded, changed, or stored by the application. The `public/data/` directory is ignored by Git to reduce the risk of committing a generated snapshot.

Supported trajectory shapes:

- ATIF v1.2, v1.5, v1.6, and v1.7
- Legacy step arrays
- Message/content conversation traces
- Empty, invalid, or unsupported traces retained as data-quality states

## Local production build

```bash
npm run build
npm run start
```

## Validation

```bash
npm test
```

The test command builds the application and runs the repository's automated checks.

## Troubleshooting

### `No Harbor tasks were found`

Select the folder above `tasks/`. Do not select an individual task or the `tasks/` directory itself.

### PowerShell blocks `npm.ps1`

Use the Windows command wrappers:

```powershell
npm.cmd ci
npm.cmd run dev
```

### Port 3000 is already in use

Use the alternative local URL printed by the development server.

### Loaded data disappears after refresh

This is expected. Folder data is intentionally kept in memory only. Select the folder again after a refresh or browser restart.

### A run appears in results but has no steps

Open **Data quality** and review its source state. The visualizer keeps empty and unsupported trajectories visible instead of silently dropping them.

## Current boundaries

- Recorded rewards are displayed as supplied and are not normalized across tasks.
- Category and difficulty labels are not standardized across vendors.
- Run comparison shows summaries and ordered actions; it does not attempt semantic step alignment.
- Annotation persistence and artifact previews are not included in the current two-day demo scope.
