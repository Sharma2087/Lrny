// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// `visuallearner` — the command-line interface. The app also uses it: it spawns `process --config run.json --json`
// and reads the JSON-lines progress, so a crash or cancel here never takes down the UI.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CUSTOM_SPEECH } from '../shared/speech.ts';
import { listSpeechModels, VAD_MODEL } from '../core/asr/models.ts';
import { ensureModel } from '../core/asr/download.ts';
import { renderMermaid } from '../core/export/mermaid.ts';
import { withWorkflowWrite } from '../core/workflow-write.ts';
import { publishAutomation } from '../core/pipeline/publish.ts';
import { RebuildRequired } from '../core/pipeline/resume.ts';
import { refreshPack } from '../core/export/pack.ts';
import { renderStepsMd } from '../core/export/references.ts';
import { renderSkillMd } from '../core/export/skill.ts';
import { autoInstallApproved, installWorkflow, installedTargets, uninstallWorkflow } from '../core/export/install.ts';
import { setupSnippets, writeLibraryIndex } from '../core/export/index-files.ts';
import { renderProjectKnowledgeMd } from '../core/export/project.ts';
import { readyCounts, readyMessage } from '../core/ready.ts';
import { importVideo } from '../core/import.ts';
import { factCounts } from '../core/knowledge.ts';
import { listRecordings, listWorkflows, readWorkflow, recordingDir, updateSession, workflowDir, writeWorkflowJson } from '../core/library.ts';
import { withAudit } from '../core/llm/audit.ts';
import { engineDestination } from '../core/llm/destination.ts';
import { createProvider, providerLabel } from '../core/llm/index.ts';
import { ffmpegPath } from '../core/media/ffmpeg.ts';
import { modelsDir, rec } from '../core/paths.ts';
import { automateWorkflow } from '../core/pipeline/automate.ts';
import { runPipeline } from '../core/pipeline/run.ts';
import { createProject, listProjects, projectRecordings, readProject } from '../core/projects.ts';
import { readQuestions } from '../core/questions.ts';
import { editRecordingDetails } from '../core/recording-details.ts';
import { withRecordingWrite } from '../core/recording-write.ts';
import { projectSentFile, runAsk } from '../core/asks.ts';
import { BAND_LABEL, confidenceBand } from '../core/understanding.ts';
import { refreshReviewedAutomation } from '../core/export/automation.ts';
import { approveWorkflow } from '../core/review.ts';
import { InstallTarget, ProviderId, RunConfig, type ProgressEvent, type RunConfig as RunConfigT, type Settings, type Workflow } from '../core/schemas.ts';
import { assertLocalOnly, engine, libraryFrom, loadSettings } from '../core/settings.ts';
import { withApiEndpoint } from '../shared/engine-config.ts';
import { applyStoredKeys, readStoredKeys } from '../core/util/env.ts';
import { formatTime } from '../core/util/fs.ts';
import { isCancelled } from '../core/util/abort.ts';
import { EngineError } from '../core/llm/types.ts';

const HELP = `Lrny — turns screen recordings into workflows AI agents can follow.

Usage: visuallearner <command> [options]

  import <video> [--transcript f.vtt|f.srt] [--title t] [--notes n] [--project slug] --consent [--process]
  process <recording-dir|id> [--provider p] [--model m] [--perception p[:model]] [--reasoning p[:model]]
          [--max-frames n] [--install claude,codex,agents] [--merge slug] [--fresh stage,…] [--allow-rebuild] [--json]
  process --config run.json --json            (used by the app)
  merge <recording-dir|id> <workflow-slug>    merge another recording of the same task into a workflow
  list [--json]                               recordings and workflows
  show <slug> [--format skill|json|steps|mermaid]
  approve <slug>
  automate <slug> [--reasoning p[:model]] [--json]   write the automation brief and dry run again
  questions <slug>                            questions for the recording's owner (from dry runs and agents)
  ask <project> --question "…" [--reasoning p[:model]] [--json]   answer from the project's knowledge, with its sources
  project list | create <title> [--description d] | show <slug> [--drafts]
  project add <recording-dir|id> <slug> | remove <recording-dir|id>   (then process the recording to merge it)
  install <slug> --target agents               Codex and compatible agents (~/.agents/skills)
  install <slug> --target claude               Claude Code (~/.claude/skills)
  --target codex                               legacy $CODEX_HOME/skills destination
  uninstall <slug> --target claude,codex,agents
  models list | models download [id]
  mcp                                         MCP server over stdio for the whole library
  doctor                                      check ffmpeg, speech model, engines and library

Global: --library <dir> (default ~/Documents/VisualLearner, or $VL_LIBRARY)
Providers: claude-code, codex, anthropic, openai (OpenAI-compatible: --base-url), handoff (--handoff-dir)`;

type Flags = Record<string, string | boolean | undefined>;

/**
 * Set when the app runs this CLI in an Electron utility process (processing and briefs): the keys come as a message, and
 * the process must end itself when done, since the open port would keep it alive.
 */
interface ParentPort {
  once(event: 'message', listener: (e: { data: unknown }) => void): void;
}
const parentPort = (process as { parentPort?: ParentPort }).parentPort;

function keysFrom(port: ParentPort): Promise<void> {
  return new Promise((resolve) => port.once('message', (e) => resolve(applyStoredKeys(e.data))));
}

export interface DesktopCli { appPath: string; packaged: boolean }

/** Electron may terminate before a pipe drains unless both streams acknowledge the last write. */
export async function flushCliOutput(): Promise<void> {
  await Promise.all([process.stdout, process.stderr].map(stream => new Promise<void>(done => stream.write('', () => done()))));
}

async function main(argv: string[], desktop?: DesktopCli): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      library: { type: 'string' },
      transcript: { type: 'string' },
      title: { type: 'string' },
      notes: { type: 'string' },
      consent: { type: 'boolean' },
      process: { type: 'boolean' },
      provider: { type: 'string' },
      model: { type: 'string' },
      perception: { type: 'string' },
      reasoning: { type: 'string' },
      'base-url': { type: 'string' },
      'handoff-dir': { type: 'string' },
      'max-frames': { type: 'string' },
      install: { type: 'string' },
      merge: { type: 'string' },
      fresh: { type: 'string' },
      'allow-rebuild': { type: 'boolean' },
      config: { type: 'string' },
      json: { type: 'boolean' },
      format: { type: 'string' },
      target: { type: 'string' },
      yes: { type: 'boolean' },
      description: { type: 'string' },
      project: { type: 'string' },
      drafts: { type: 'boolean' },
      'api-key-env': { type: 'string' },
      question: { type: 'string' },
      'question-file': { type: 'string' },
      by: { type: 'string' },
      'keys-from-app': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      'mcp-stdio': { type: 'boolean' },
    },
  });
  const flags = values as Flags;
  const [cmd, ...args] = positionals;
  if (flags.help || !cmd) {
    console.log(HELP);
    return cmd || flags.help ? 0 : 1;
  }
  // The app hands over its stored API keys as a message (or on stdin), so they never show in this process's environment.
  if (flags['keys-from-app']) await (parentPort ? keysFrom(parentPort) : readStoredKeys(process.stdin));
  const settings = await loadSettings();
  const library = resolve(str(flags.library) ?? libraryFrom(settings));

  switch (cmd) {
    case 'import':
      return cmdImport(library, settings, args, flags);
    case 'process':
      return cmdProcess(library, settings, args[0], flags);
    case 'merge':
      return cmdProcess(library, settings, args[0], { ...flags, merge: args[1] });
    case 'list':
      return cmdList(library, flags);
    case 'show':
      return cmdShow(library, need(args[0], 'show <slug>'), str(flags.format) ?? 'skill');
    case 'approve': {
      const slug = need(args[0], 'approve <slug>');
      await withWorkflowWrite(library, slug, async () => {
        const before = await readWorkflow(library, slug);
        const wf = approveWorkflow(before, new Date());
        await writeWorkflowJson(library, wf);
        await refreshPack(library, wf);
        await refreshReviewedAutomation(library, before, wf, await readQuestions(library, slug));
        await writeLibraryIndex(library);
        const targets = settings.autoInstall;
        if (targets.length) await autoInstallApproved(library, slug, targets);
        console.log(`Approved ${slug}${targets.length ? ` and installed to ${targets.join(', ')}` : ''}.`);
      });
      return 0;
    }
    case 'install': {
      const slug = need(args[0], 'install <slug> --target claude,codex,agents');
      const targets = parseTargets(str(flags.target) ?? 'claude');
      const done = await withWorkflowWrite(library, slug, () => installWorkflow(library, slug, targets));
      console.log(`Installed ${slug}:\n${done.map((d) => `  ${d.target}: ${d.dir}`).join('\n')}`);
      return 0;
    }
    case 'uninstall': {
      const slug = need(args[0], 'uninstall <slug> --target claude,codex,agents');
      const targets = parseTargets(str(flags.target) ?? 'claude,codex,agents');
      await uninstallWorkflow(slug, targets);
      console.log(`Removed ${slug} from ${targets.join(', ')} (only copies Lrny installed).`);
      return 0;
    }
    case 'automate':
      return cmdAutomate(library, settings, need(args[0], 'automate <slug>'), flags);
    case 'ask':
      return cmdAsk(library, settings, need(args[0], 'ask <project> --question "…"'), flags);
    case 'questions':
      return cmdQuestions(library, need(args[0], 'questions <slug>'));
    case 'project':
      return cmdProject(library, args, flags);
    case 'models':
      return cmdModels(args, settings);
    case 'mcp': {
      const { runMcpServer } = await import('../mcp/server.ts');
      await runMcpServer({ library });
      return 0; // stdin closed and the MCP server disconnected
    }
    case 'doctor':
      return cmdDoctor(library, settings, desktop);
    default:
      throw new EngineError(`Unknown command “${cmd}”.`, 'Run `visuallearner --help` to see the commands.');
  }
}

const str = (v: unknown) => (typeof v === 'string' && v.length ? v : undefined);

function need(v: string | undefined, usage: string): string {
  if (!v) throw new EngineError('A required argument is missing.', `Usage: visuallearner ${usage}`);
  return v;
}

function parseTargets(s: string): InstallTarget[] {
  return s.split(',').map((t) => {
    const r = InstallTarget.safeParse(t.trim());
    if (!r.success) throw new EngineError(`Unknown install target “${t}”.`, 'Use agents for Codex and compatible agents, claude for Claude Code, or codex for its legacy folder.');
    return r.data;
  });
}

function resolveRecording(library: string, ref: string | undefined): string {
  if (!ref) throw new EngineError('Which recording?', 'Pass a recording folder or id (see `visuallearner list`).');
  if (existsSync(join(ref, 'session.json'))) return resolve(ref);
  const byId = recordingDir(library, ref);
  if (!isAbsolute(ref) && existsSync(join(byId, 'session.json'))) return byId;
  throw new EngineError(`Recording “${ref}” was not found.`, 'Pass a recording folder or an id from `visuallearner list`.');
}

function engineFrom(spec: string | undefined, fallback: Settings['engines']['perception'], flags: Flags) {
  if (!spec) return fallback;
  const [p, ...rest] = spec.split(':');
  const parsed = ProviderId.safeParse(p);
  if (!parsed.success) throw new EngineError(`Unknown provider “${p}”.`, 'Use claude-code, codex, anthropic, openai or handoff.');
  const baseUrl = str(flags['base-url']) ?? (parsed.data === fallback.provider ? fallback.baseUrl : null);
  return engine(parsed.data, rest.join(':') || str(flags.model) || null, {
    baseUrl,
    handoffDir: str(flags['handoff-dir']) ?? (parsed.data === fallback.provider ? fallback.handoffDir : null),
    apiKeyEnv: str(flags['api-key-env']) ?? (parsed.data === fallback.provider ? withApiEndpoint(fallback, baseUrl).apiKeyEnv : null),
  });
}

async function buildRunConfig(library: string, settings: Settings, recDir: string, flags: Flags): Promise<RunConfigT> {
  if (str(flags.config)) {
    const config = RunConfig.parse(JSON.parse(await readFile(str(flags.config) as string, 'utf8')));
    assertLocalOnly(settings, [config.engines.perception, config.engines.reasoning]);
    return config;
  }
  const provider = str(flags.provider);
  let perception = engineFrom(str(flags.perception) ?? provider, settings.engines.perception, flags);
  let reasoning = engineFrom(str(flags.reasoning) ?? provider, settings.engines.reasoning, flags);
  if (str(flags.model) && !str(flags.perception) && !str(flags.reasoning)) {
    perception = { ...perception, model: str(flags.model) as string };
    reasoning = { ...reasoning, model: str(flags.model) as string };
  }
  assertLocalOnly(settings, [perception, reasoning]);
  return {
    recordingDir: recDir,
    library,
    engines: { perception, reasoning },
    maxFrames: Number(str(flags['max-frames']) ?? settings.maxFrames),
    install: str(flags.install) ? parseTargets(str(flags.install) as string) : [],
    mergeInto: str(flags.merge) ? [str(flags.merge) as string] : [],
    speechModel: settings.speechModel,
    modelsDir: modelsDir(),
    fresh: str(flags.fresh)?.split(',').map((s) => s.trim()) ?? [],
  };
}

async function cmdImport(library: string, settings: Settings, args: string[], flags: Flags): Promise<number> {
  const video = need(args[0], 'import <video> --consent [--transcript file]');
  if (flags.consent !== true) throw new EngineError('Import requires consent.', 'Add --consent only after everyone agreed to be recorded and to this use.');
  const project = str(flags.project) ?? null;
  if (project && !(await readProject(library, project).catch(() => null))) {
    throw new EngineError(`There is no project “${project}”.`, 'Check the name with `visuallearner project list`, or create it with `visuallearner project create "<title>"`.');
  }
  const entry = await importVideo(library, {
    video: resolve(video),
    transcript: str(flags.transcript) ? resolve(str(flags.transcript) as string) : null,
    title: str(flags.title) ?? null,
    notes: str(flags.notes) ?? null,
    meetingConsent: Boolean(flags.consent),
    project,
  });
  if (flags.json) console.log(JSON.stringify({ type: 'imported', id: entry.id, dir: entry.dir }));
  else console.log(`Imported “${entry.session.title}” as ${entry.id}\n  ${entry.dir}`);
  if (flags.process) return cmdProcess(library, settings, entry.dir, flags);
  return 0;
}

async function cmdProcess(library: string, settings: Settings, ref: string | undefined, flags: Flags): Promise<number> {
  const config = str(flags.config) ? await buildRunConfig(library, settings, '', flags) : await buildRunConfig(library, settings, resolveRecording(library, ref), flags);
  const json = Boolean(flags.json);
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const started = Date.now();
  const emit = (e: ProgressEvent) => {
    if (json) {
      process.stdout.write(JSON.stringify(e) + '\n');
      return;
    }
    printProgress(e, started);
  };
  try {
    const out = await runPipeline(config, { signal: controller.signal, emit, speech: settings, allowRebuild: flags['allow-rebuild'] === true });
    if (!json) {
      console.log(`\nDone in ${formatTime(out.summary.seconds)} — ${out.summary.calls} model calls (${out.summary.cachedCalls} cached), ${out.summary.inputTokens + out.summary.outputTokens} tokens.`);
      for (const slug of out.workflows) console.log(`  workflow: ${join(library, 'workflows', slug)}`);
      const counts = await readyCounts(library, basename(config.recordingDir), out.workflows).catch(() => null);
      if (counts) console.log(`\n${readyMessage(counts).body}`);
    }
    return 0;
  } catch (err) {
    if (isCancelled(err)) {
      if (!json) console.error('\nCancelled. Finished stages are kept; run the same command to resume.');
      return 130;
    }
    throw err;
  }
}

async function cmdAutomate(library: string, settings: Settings, slug: string, flags: Flags): Promise<number> {
  const chosen = engineFrom(str(flags.reasoning) ?? str(flags.provider), settings.engines.reasoning, flags);
  const reasoning = { ...chosen, apiKeyEnv: str(flags['api-key-env']) ?? chosen.apiKeyEnv };
  assertLocalOnly(settings, [reasoning]);
  let wf: Workflow;
  try {
    wf = await readWorkflow(library, slug);
  } catch {
    throw new EngineError(`There is no readable workflow “${slug}”.`, 'Check the name with `visuallearner list`.');
  }
  const json = Boolean(flags.json);
  const started = Date.now();
  const emit = (e: ProgressEvent) => (json ? process.stdout.write(JSON.stringify(e) + '\n') : printProgress(e, started));
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  emit({ type: 'stage', stage: 'automate', status: 'start' });
  try {
    const asked = (await readQuestions(library, slug)).filter((q) => q.status !== 'answered').map((q) => q.question);
    // Masked and logged like processing: in the first recording the workflow came from, or (when that recording is
    // gone) in the workflow's own folder.
    const source = wf.sources[0] ? recordingDir(library, wf.sources[0].recordingId) : null;
    const log = source && existsSync(source) ? rec.sent(source) : join(workflowDir(library, slug), 'sent.jsonl');
    const provider = withAudit(createProvider(reasoning, { env: process.env }), log, engineDestination(reasoning, process.env));
    const r = await automateWorkflow(provider, wf, { signal: controller.signal, asked, onWarning: (m) => emit({ type: 'warning', stage: 'automate', message: m }) });
    const added = await publishAutomation(library, wf, r.automation);
    if (added === null) throw new Error('The workflow changed while its brief was being drafted. Run automate again for the latest version.');
    emit({ type: 'usage', ...r.usage });
    emit({ type: 'stage', stage: 'automate', status: 'done', seconds: (Date.now() - started) / 1000 });
    if (!json) console.log(`Wrote ${join(library, 'workflows', slug, 'AUTOMATION.md')} — dry run: ${r.automation.dryRun?.verdict ?? 'not run'}${added ? `, ${added} new question(s) (see \`visuallearner questions ${slug}\`)` : ''}.`);
    return 0;
  } catch (err) {
    if (isCancelled(err)) return 130;
    emit({ type: 'stage', stage: 'automate', status: 'failed', seconds: (Date.now() - started) / 1000 });
    if (json) emit({ type: 'error', stage: 'automate', message: (err as Error).message, fix: err instanceof EngineError ? err.fix : null });
    throw err;
  }
}

/**
 * One question about a project, answered by the reasoning engine from the project's own knowledge and workflows only.
 * Masked and logged like every other request, in the project's sent.jsonl; the question and its answer are kept in
 * asks.jsonl. The app passes the question in a file, so it is not on the command line for other programs to read.
 */
async function cmdAsk(library: string, settings: Settings, slug: string, flags: Flags): Promise<number> {
  const chosen = engineFrom(str(flags.reasoning) ?? str(flags.provider), settings.engines.reasoning, flags);
  const reasoning = { ...chosen, apiKeyEnv: str(flags['api-key-env']) ?? chosen.apiKeyEnv };
  assertLocalOnly(settings, [reasoning]);
  // The app writes { question, by } to a file; from a terminal, --question (or a plain-text --question-file) and --by.
  const file = str(flags['question-file']);
  const raw = (file ? await readFile(file, 'utf8') : (str(flags.question) ?? '')).trim();
  let fromFile: { question?: unknown; by?: unknown } = {};
  if (file && raw.startsWith('{')) {
    try {
      fromFile = JSON.parse(raw) as typeof fromFile;
    } catch {
      // plain text that happens to start with a brace
    }
  }
  const question = typeof fromFile.question === 'string' ? fromFile.question.trim() : raw;
  const asker = typeof fromFile.by === 'string' ? fromFile.by : (str(flags.by) ?? null);
  if (!question) throw new EngineError('There is no question.', 'Usage: visuallearner ask <project> --question "…"');
  try {
    await readProject(library, slug);
  } catch {
    throw new EngineError(`There is no readable project “${slug}”.`, 'Check the name with `visuallearner project list`.');
  }
  const json = Boolean(flags.json);
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const provider = withAudit(createProvider(reasoning, { env: process.env }), projectSentFile(library, slug), engineDestination(reasoning, process.env));
  try {
    const { entry } = await runAsk(provider, library, slug, question, { by: asker, signal: controller.signal });
    if (json) {
      process.stdout.write(JSON.stringify({ type: 'ask-result', entry }) + '\n');
      return 0;
    }
    console.log(`${entry.answer}\n\n${BAND_LABEL[confidenceBand(entry.confidence)]}.`);
    for (const c of entry.citations) console.log(`  [${c.id}] ${c.title}${c.status === 'draft' ? ' (draft, not reviewed)' : ''}${c.evidence ? ` — ${c.evidence}` : ''}`);
    for (const a of entry.assumptions) console.log(`  Assumed (${BAND_LABEL[confidenceBand(a.confidence)].toLowerCase()}): ${a.text}`);
    if (entry.missing) console.log(`\nNot covered by the project: ${entry.missing}`);
    return 0;
  } catch (err) {
    if (isCancelled(err)) return 130;
    if (json) process.stdout.write(JSON.stringify({ type: 'error', stage: 'automate', message: (err as Error).message, fix: err instanceof EngineError ? err.fix : null } satisfies ProgressEvent) + '\n');
    throw err;
  }
}

async function cmdQuestions(library: string, slug: string): Promise<number> {
  const qs = await readQuestions(library, slug);
  if (!qs.length) {
    console.log(`No questions for ${slug}.`);
    return 0;
  }
  for (const q of qs) {
    console.log(`${q.status.toUpperCase().padEnd(9)} ${q.question}${q.nodeId ? `  [${q.nodeId}]` : ''}  (${q.by ?? q.source}, ${q.askedAt.slice(0, 10)})`);
    if (q.answer) console.log(`          → ${q.answer}`);
  }
  return 0;
}

async function cmdProject(library: string, args: string[], flags: Flags): Promise<number> {
  const [sub, a, b] = args;
  switch (sub) {
    case 'list':
    case undefined: {
      const [projects, recs] = await Promise.all([listProjects(library), listRecordings(library)]);
      if (!projects.length) console.log('No projects yet. Create one with `visuallearner project create "<title>"`.');
      for (const p of projects) {
        const c = factCounts(p.project);
        console.log(`${p.slug}  ${p.project.title} — ${projectRecordings(recs, p.slug).length} recording(s), ${c.approved}/${c.total} facts approved${c.flagged ? `, ${c.flagged} flagged` : ''}`);
      }
      return 0;
    }
    case 'create': {
      const p = await createProject(library, need(a, 'project create <title>'), str(flags.description) ?? '');
      console.log(`Created project ${p.slug}\n  ${join(library, 'projects', p.slug)}`);
      return 0;
    }
    case 'show': {
      const p = await readProject(library, need(a, 'project show <slug>'));
      console.log(renderProjectKnowledgeMd(p, { includeDrafts: Boolean(flags.drafts) }));
      return 0;
    }
    case 'add':
    case 'remove': {
      const dir = resolveRecording(library, a);
      const slug = sub === 'add' ? need(b, 'project add <recording> <slug>') : null;
      const s = await withRecordingWrite(dir, async () => {
        if (slug) await readProject(library, slug);
        return updateSession(dir, session => editRecordingDetails(session, { project: slug }));
      });
      console.log(slug ? `Filed “${s.title}” under ${slug}. Run \`visuallearner process ${s.id}\` to merge its notes (cached stages are reused).` : `“${s.title}” is no longer filed under a project.`);
      return 0;
    }
    default:
      throw new EngineError(`Unknown project command “${sub}”.`, 'Use project list, create, show, add or remove.');
  }
}

const MODEL_STAGES = new Set(['perceive', 'segment', 'notes', 'extract', 'verify', 'automate']);

function printProgress(e: ProgressEvent, started: number): void {
  const at = `[${formatTime((Date.now() - started) / 1000)}]`;
  if (e.type === 'stage') {
    if (e.status === 'start') process.stderr.write(`${at} ${e.stage}…\n`);
    else process.stderr.write(`${at} ${e.stage} ${e.status}${e.seconds !== undefined ? ` (${e.seconds.toFixed(1)} s)` : ''}\n`);
  } else if (e.type === 'progress' && (e.message || MODEL_STAGES.has(e.stage))) process.stderr.write(`${at}   ${e.stage}: ${e.done}/${e.total}${e.message ? ` ${e.message}` : ''}\n`);
  else if (e.type === 'warning') process.stderr.write(`${at} warning: ${e.message}${e.fix ? `\n           fix: ${e.fix}` : ''}\n`);
  else if (e.type === 'log') process.stderr.write(`${at}   ${e.message}\n`);
  else if (e.type === 'error') process.stderr.write(`${at} error: ${e.message}${e.fix ? `\n         fix: ${e.fix}` : ''}\n`);
}

async function cmdList(library: string, flags: Flags): Promise<number> {
  const [recs, wfs] = await Promise.all([listRecordings(library), listWorkflows(library)]);
  if (flags.json) {
    console.log(JSON.stringify({ library, recordings: recs.map((r) => r.session), workflows: wfs.map((w) => w.workflow) }, null, 2));
    return 0;
  }
  console.log(`Library: ${library}\n\nRecordings (${recs.length})`);
  for (const r of recs) console.log(`  ${r.id}  ${r.session.status.padEnd(10)} ${r.session.media.durationSec ? formatTime(r.session.media.durationSec).padStart(6) : '     ?'}  ${r.session.title}${r.session.workflows.length ? `  → ${r.session.workflows.join(', ')}` : ''}`);
  console.log(`\nWorkflows (${wfs.length})`);
  for (const w of wfs) {
    const steps = w.workflow.nodes.filter((n) => n.type === 'action' || n.type === 'check').length;
    const decisions = w.workflow.nodes.filter((n) => n.type === 'decision').length;
    const installed = await installedTargets(w.slug);
    console.log(`  ${w.slug}  ${w.workflow.status.padEnd(8)} ${steps} steps, ${decisions} decisions${installed.length ? `  [${installed.join(', ')}]` : ''}  ${w.workflow.title}`);
  }
  return 0;
}

async function cmdShow(library: string, slug: string, format: string): Promise<number> {
  const wf = await readWorkflow(library, slug);
  if (format === 'json') console.log(JSON.stringify(wf, null, 2));
  else if (format === 'mermaid') console.log(renderMermaid(wf));
  else if (format === 'steps') console.log(renderStepsMd(wf));
  else if (format === 'skill') console.log(renderSkillMd(wf));
  else throw new EngineError(`Unknown format “${format}”.`, 'Use --format skill, json, steps or mermaid.');
  return 0;
}

async function cmdModels(args: string[], settings: Settings): Promise<number> {
  const dir = modelsDir();
  if (args[0] === 'download') {
    const id = args[1] ?? (settings.speechModel === CUSTOM_SPEECH ? VAD_MODEL : settings.speechModel);
    let last = 0;
    await ensureModel(dir, id, {
      onProgress: (p) => {
        const now = Date.now();
        if (now - last < 500 && p.received < p.total) return;
        last = now;
        process.stderr.write(`\r${id}: ${(p.received / 1e6).toFixed(0)} / ${(p.total / 1e6).toFixed(0)} MB   `);
      },
    });
    process.stderr.write('\n');
    console.log(`Speech model ${id} is ready in ${dir}.`);
    return 0;
  }
  for (const m of listSpeechModels(dir)) console.log(`${m.installed ? '✓' : ' '} ${m.id}  ${m.name}  ${(m.sizeBytes / 1e6).toFixed(0)} MB`);
  return 0;
}

async function cmdDoctor(library: string, settings: Settings, desktop?: DesktopCli): Promise<number> {
  let ok = true;
  const line = (good: boolean, label: string, detail: string, fix?: string | null) => {
    if (!good) ok = false;
    console.log(`${good ? '✓' : '✗'} ${label}: ${detail}${!good && fix ? `\n    fix: ${fix}` : ''}`);
  };
  try {
    line(true, 'ffmpeg', ffmpegPath());
  } catch (e) {
    line(false, 'ffmpeg', (e as Error).message);
  }
  let models: ReturnType<typeof listSpeechModels> = [];
  try {
    models = listSpeechModels(modelsDir(), undefined, true);
  } catch {
    models = [];
  }
  const speech = models.find((m) => m.id === (settings.speechModel === CUSTOM_SPEECH ? VAD_MODEL : settings.speechModel));
  line(Boolean(speech?.installed), 'speech model', speech?.installed ? `${speech.id} installed` : `${settings.speechModel} not downloaded`, 'Run `visuallearner models download`, or import videos with a .vtt/.srt transcript.');
  for (const role of ['perception', 'reasoning'] as const) {
    const cfg = settings.engines[role];
    try {
      assertLocalOnly(settings, [cfg]);
      const st = await createProvider(cfg).status();
      line(st.ok, `${role} engine (${providerLabel(cfg.provider)})`, st.message, st.fix);
    } catch (e) {
      line(false, `${role} engine (${providerLabel(cfg.provider)})`, (e as Error).message, e instanceof EngineError ? e.fix : null);
    }
  }
  line(true, 'library', library);
  // Under Electron the binary acts as Node only with ELECTRON_RUN_AS_NODE; the packaged app is its own MCP server.
  const script = process.argv[1] ?? 'visuallearner';
  const snippets = desktop
    ? setupSnippets(library, [process.execPath, ...(desktop.packaged ? [] : [desktop.appPath])], { args: ['--mcp-stdio'] })
    : !process.versions.electron
    ? setupSnippets(library, [process.execPath, script])
    : /app\.asar[\\/]/.test(script)
      ? setupSnippets(library, [process.execPath], { args: ['--mcp-stdio'] })
      : setupSnippets(library, [process.execPath, script], { serverEnv: { ELECTRON_RUN_AS_NODE: '1' } });
  console.log(`\nMCP setup — Claude Code:\n  ${snippets.claudeMcp}\n\nCodex:\n${snippets.codexMcp}\nRouter skill: ${snippets.routerSkillPath}`);
  return ok ? 0 : 1;
}

/** The same commands and output for a terminal, the packaged desktop binary and the isolated processing child. */
export async function runCli(argv: string[], desktop?: DesktopCli): Promise<number> {
  try { return await main(argv, desktop); }
  catch (err) {
    const fix = err instanceof RebuildRequired && !argv.includes('--config')
      ? 'Check saved work for ' + err.stage + '. Restore the original inputs or add --allow-rebuild to rerun affected stages. Additional model requests may be sent.'
      : err instanceof EngineError ? err.fix : null;
    const message = err instanceof Error ? err.message : String(err);
    if (argv.includes('--json')) process.stdout.write(JSON.stringify({ type: 'error', message, fix }) + '\n');
    else console.error(`Error: ${message}${fix ? `\nFix: ${fix}` : ''}`);
    return 1;
  }
}

// True under Node when this file is invoked directly, and in the standalone CLI bundle. False in Electron main.
if (import.meta.main) {
  void runCli(process.argv.slice(2)).then(async code => {
    process.exitCode = code;
    if (parentPort) {
      await flushCliOutput();
      process.exit(code);
    }
  });
}
