// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Settings, in six sections with their own navigation (a list beside the page, a picker on narrow windows):
// Engines (sign-in status first, then the two roles), Privacy & data (where data goes, worded by
// core/llm/destination.ts), Recording (capture defaults and speech), Agents & integrations, Library & storage and
// Advanced. Changes save by themselves.
import { ReturnLink } from '../components/return-link.tsx';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { accountNote, engineDestination, OTHER_NETWORK_USE } from '../../core/llm/destination.ts';
import { useEngineRouting } from './destination-line.tsx';
import type { EngineConfig, InstallTarget, ProviderId, Settings } from '../../core/schemas.ts';
import type { EngineStatus, EngineTestResult, IntegrationSnippets } from '../../shared/api.ts';
import {
  IconBranch,
  IconCopy,
  IconEye,
  IconFolder,
  IconKey,
  IconKeyboard,
  IconLink,
  IconLock,
  IconMic,
  IconPointer,
  IconRefresh,
  IconShield,
  IconSpeaker,
  IconTerminal,
  IconUsers,
  IconWave,
  IconZap,
} from '../components/icons.tsx';
import { Badge, Button, Card, Field, FixText, Loading, Notice, ProgressBar, Select, StateBadge, TextInput, Toggle, cx } from '../components/ui.tsx';
import { bytes, elapsed, plural } from '../format.ts';
import { SpeechCard } from './speech-settings.tsx';
import { CUSTOM_SPEECH } from '../../shared/speech.ts';
import { PolicyNotice } from './policy-notice.tsx';
import { SECTION } from '../../shared/settings-sections.ts';
import { apiOrigin, connectionKey, engine, isKeyProvider, withApiEndpoint } from '../../shared/engine-config.ts';
export { SECTION };
import { SETTINGS_SECTIONS, routeHash, type SettingsSection } from '../../shared/routes.ts';
import { explainError, useApp, type Problem } from '../state.tsx';
import { TARGET_LABEL } from './library.tsx';

const PROVIDERS: { id: Exclude<ProviderId, 'fake'>; label: string }[] = [
  { id: 'claude-code', label: 'Claude Code (cloud provider)' },
  { id: 'codex', label: 'Codex (your sign-in)' },
  { id: 'anthropic', label: 'Anthropic API' },
  { id: 'openai', label: 'Custom endpoint' },
  { id: 'handoff', label: 'Hand-off folder' },
];

const ROLE_TEXT = {
  perception: { title: 'Read screenshots', text: 'A vision model identifies apps and controls.' },
  reasoning: { title: 'Write workflows', text: 'A reasoning model drafts steps and checks the evidence.' },
} as const;


type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function settingsConnections(s: Settings): string {
  return JSON.stringify([s.localOnly, connectionKey(s.engines.perception), connectionKey(s.engines.reasoning)]);
}

export function SettingsView({ section, saveBeforeExit }: { section: SettingsSection; saveBeforeExit: { current: (() => Promise<boolean>) | null } }) {
  const { api, navigate, notify } = useApp();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [discovery, setDiscovery] = useState<{ key: string; rows: EngineStatus[] | null } | null>(null);
  const persisted = useRef<Settings | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const latest = useRef<Settings | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const checks = useRef(0);
  const mounted = useRef(true);
  const dismissSaveError = useRef<(() => void) | null>(null);

  // Serialize writes. Only the latest draft can earn “Saved” or be used for a test.
  const flush = (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (saving.current) return saving.current;
    if (!latest.current || latest.current === persisted.current) return Promise.resolve(true);
    setSaveState('saving');
    const writeLatest = async () => {
      while (latest.current && latest.current !== persisted.current) {
        const sent: Settings = latest.current;
        try {
          const saved = await api.saveSettings(sent);
          persisted.current = saved;
          if (latest.current === sent) {
            latest.current = saved;
            setSettings(saved);
          }
        } catch (err) {
          if (latest.current !== sent) continue;
          setSaveState('error');
          const p = explainError(err, 'Change the value back, or press Retry.');
          dismissSaveError.current?.();
          dismissSaveError.current = notify({
            kind: 'error', message: `Settings not saved: ${p.message}`, fix: p.fix,
            action: { label: 'Retry', run: () => {
              if (mounted.current) void flush();
              else navigate({ view: 'settings', section });
            } },
          });
          return false;
        }
      }
      dismissSaveError.current?.();
      dismissSaveError.current = null;
      setSaveState('saved');
      return true;
    };
    saving.current = writeLatest().finally(() => { saving.current = null; });
    return saving.current;
  };

  const update = (fn: (s: Settings) => Settings) => {
    if (!latest.current) return;
    latest.current = fn(latest.current);
    setSettings(latest.current);
    setSaveState('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 400);
  };

  const loadEngines = async () => {
    const n = ++checks.current;
    if (!latest.current) return;
    const key = settingsConnections(latest.current);
    if (!await flush()) {
      if (n === checks.current) setDiscovery({ key, rows: null });
      return;
    }
    if (n !== checks.current || settingsConnections(latest.current) !== key) return;
    try {
      const rows = await api.getEngineStatus();
      if (n === checks.current) setDiscovery({ key, rows });
    } catch (err) {
      if (n !== checks.current) return;
      setDiscovery({ key, rows: null });
      const p = explainError(err, 'Press Refresh in a moment.');
      notify({ kind: 'error', message: p.message, fix: p.fix });
    }
  };

  useEffect(() => {
    mounted.current = true;
    api.getSettings().then(s => {
      if (!mounted.current) return;
      latest.current = persisted.current = s;
      setSettings(s);
    }, err => { if (mounted.current) setProblem(explainError(err, 'Quit and reopen Lrny.')); });
    return () => { mounted.current = false; ++checks.current; if (timer.current) void flush(); };
  }, []);

  // Settings can change which provider receives a recording. Wait for the
  // latest write before another view reads back the effective destination.
  useLayoutEffect(() => {
    saveBeforeExit.current = flush;
    return () => { saveBeforeExit.current = null; };
  }, [saveBeforeExit, section]);
  const discard = () => {
    if (saving.current || !persisted.current) return;
    latest.current = persisted.current;
    setSettings(persisted.current);
    dismissSaveError.current?.();
    dismissSaveError.current = null;
    setSaveState('idle');
  };

  const wanted = settings && section === 'engines' ? settingsConnections(settings) : null;
  useEffect(() => {
    if (!wanted) return;
    const t = setTimeout(() => void loadEngines(), 350);
    return () => clearTimeout(t);
  }, [wanted]);
  const current = discovery?.key === wanted ? discovery : null;
  const go = (s: SettingsSection) => navigate({ view: 'settings', section: s }, { replace: true });

  return (
    <div class="page">
      <ReturnLink />
      <header class="page-head">
        <div class="title-row">
          <h1>Settings</h1>
          <div class="settings-picker">
            <Field label="Settings section" htmlFor="settings-section">
              <Select id="settings-section" value={section} options={SETTINGS_SECTIONS.map((s) => ({ value: s, label: SECTION[s].label }))} onChange={go} />
            </Field>
          </div>
        </div>
        <span class="save-state" role="status">
          {saveState === 'idle' && <span class="small muted">{section === 'diagnostics' ? 'Reports stay on this computer unless you share them.' : section === 'policy' ? '' : 'Changes save automatically'}</span>}
          {saveState === 'saving' && <StateBadge tone="accent" busy>Saving…</StateBadge>}
          {saveState === 'saved' && <StateBadge tone="success">Saved</StateBadge>}
          {saveState === 'error' && <><StateBadge tone="danger">Not saved</StateBadge><Button size="sm" variant="ghost" onClick={discard}>Discard unsaved changes</Button></>}
        </span>
      </header>
      <div class="settings-layout">
        <nav class="settings-nav" aria-label="Settings sections">
          <ul>
            {SETTINGS_SECTIONS.map((s) => (
              <li key={s}>
                <a
                  href={routeHash({ view: 'settings', section: s })}
                  class={cx('settings-nav-item', s === section && 'is-active')}
                  aria-current={s === section ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    go(s);
                  }}
                >
                  {SECTION[s].label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div class="settings-body">
          <header class="settings-section-head">
            <h2>{SECTION[section].label}</h2>
            <p class="muted">{SECTION[section].intro}{(section === 'engines' || section === 'privacy') && <> <a href={routeHash({view:'settings',section:'policy'})}>Policy notice</a></>}</p>
          </header>
          {section === 'diagnostics' ? <DiagnosticReport /> : section === 'policy' ? <PolicyNotice /> : problem ? (
            <Notice tone="danger" title={problem.message} fix={problem.fix} />
          ) : !settings ? (
            <Loading />
          ) : section === 'engines' ? (
            <EnginesSection settings={settings} update={update} engines={current?.rows ?? null} discoveryFailed={!!current && !current.rows} reload={loadEngines} flush={flush} />
          ) : section === 'privacy' ? (
            <PrivacySection settings={settings} update={update} />
          ) : section === 'recording' ? (
            <RecordingSection settings={settings} update={update} />
          ) : section === 'agents' ? (
            <AgentsSection settings={settings} update={update} />
          ) : section === 'library' ? (
            <LibrarySection settings={settings} update={update} />
          ) : (
            <AdvancedSection settings={settings} update={update} />
          )}
        </div>
      </div>
    </div>
  );
}

interface SectionProps {
  settings: Settings;
  update: (fn: (s: Settings) => Settings) => void;
}

// ---------------------------------------------------------------------------
// Engines
// ---------------------------------------------------------------------------

function EnginesSection({ settings, update, engines, discoveryFailed, reload, flush }: SectionProps & { engines: EngineStatus[] | null; discoveryFailed: boolean; reload: () => Promise<void>; flush: () => Promise<boolean> }) {
  const [credentials, setCredentials] = useState<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  };
  const roleStatus = (cfg: EngineConfig) => engines?.find(e => e.connection === connectionKey(cfg)) ?? null;
  const credentialId = (cfg: EngineConfig) => isKeyProvider(cfg.provider) ? cfg.provider + '@' + apiOrigin(cfg.provider, cfg.baseUrl) : cfg.provider;
  const setRole = (role: 'perception' | 'reasoning', cfg: EngineConfig) => update((s) => ({ ...s, engines: { ...s.engines, [role]: cfg } }));
  return (
    <div class="stack-lg">
      <div class="role-grid">
        {(['perception', 'reasoning'] as const).map((role) => (
          <RoleCard key={role} role={role} cfg={settings.engines[role]} localOnly={settings.localOnly} status={roleStatus(settings.engines[role])} checking={engines === null && !discoveryFailed} credentialVersion={credentials[credentialId(settings.engines[role])] ?? 0} onChange={(cfg) => setRole(role, cfg)} flush={flush} />
        ))}
      </div>
      <Card
        title="Connections"
        actions={
          <Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} busy={refreshing} onClick={() => void refresh()}>
            Refresh
          </Button>
        }
      >
        {discoveryFailed ? <Notice tone="warning" title="Connection status unavailable" fix="Save your settings, then press Refresh." /> : engines === null ? (
          <Loading label="Checking engines…" />
        ) : (
          <ul class="engines">
            {engines
              .filter((e) => e.provider !== 'fake')
              .map((e) => (
                <EngineRow key={e.connection} e={e} onChanged={() => { const id = e.provider + '@' + e.keyOrigin; setCredentials(v => ({ ...v, [id]: (v[id] ?? 0) + 1 })); void refresh(); }} />
              ))}
          </ul>
        )}
        <p class="muted small">
          <IconLock size={12} /> Codex manages its own sign-in. For Claude processing, use Anthropic API or configure Claude Code with your organization’s cloud provider.
        </p>
      </Card>
    </div>
  );
}

function RoleCard({
  role,
  cfg,
  localOnly,
  status, checking, credentialVersion,
  onChange,
  flush,
}: {
  role: 'perception' | 'reasoning';
  cfg: EngineConfig;
  localOnly: boolean;
  status: EngineStatus | null;
  checking: boolean;
  credentialVersion: number;
  onChange: (cfg: EngineConfig) => void;
  flush: () => Promise<boolean>;
}) {
  const { navigate } = useApp();
  const dest = engineDestination(cfg, useEngineRouting());
  const account = accountNote(cfg.provider);
  const listId = `models-${role}`;
  return (
    <Card class="engine-role"
      actions={checking ? <StateBadge tone="accent" busy>Checking…</StateBadge> : <ConnectionStatus status={status} />}
      title={
        <>
          {role === 'perception' ? <IconEye size={15} /> : <IconBranch size={15} />} {ROLE_TEXT[role].title}
        </>
      }
    >
      <p class="muted small role-text">{ROLE_TEXT[role].text}</p>
      <div class="form">
        <Field label="Engine" htmlFor={`${role}-provider`}>
          <Select
            id={`${role}-provider`}
            value={cfg.provider === 'fake' ? 'claude-code' : cfg.provider}
            options={PROVIDERS.map((p) => ({
              value: p.id,
              label: localOnly && p.id !== 'openai' ? `${p.label} (not local)` : p.label,
              disabled: localOnly && p.id !== 'openai',
            }))}
            onChange={(provider) => onChange(engine(provider))}
          />
        </Field>
        {cfg.provider === 'handoff' ? (
          <Field label="Folder" htmlFor={`${role}-handoff`} hint="Lrny writes request files here; an interactive agent writes the answers next to them.">
            <TextInput id={`${role}-handoff`} value={cfg.handoffDir ?? ''} onInput={(v) => onChange({ ...cfg, handoffDir: v.trim() || null })} placeholder="~/Documents/VisualLearner/handoff" mono />
          </Field>
        ) : (
          <Field label="Model" htmlFor={`${role}-model`}>
            <TextInput id={`${role}-model`} value={cfg.model ?? ''} list={listId} onInput={(v) => onChange({ ...cfg, model: v.trim() || null })} placeholder="Engine default" mono />
            <datalist id={listId}>
              {(status?.models ?? []).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>
        )}
        {cfg.provider === 'openai' ? (
          <Field label="Endpoint URL" htmlFor={`${role}-url`} hint={<>
            Use an OpenAI-compatible URL. A blank URL selects OpenAI.
            <details class="endpoint-examples">
              <summary>Local server examples</summary>
              <div>Ollama <code>http://localhost:11434/v1</code></div>
              <div>LM Studio <code>http://localhost:1234/v1</code></div>
            </details>
          </>}>
            <TextInput id={`${role}-url`} value={cfg.baseUrl ?? ''} onInput={(v) => onChange(withApiEndpoint(cfg, v.trim() || null))} placeholder="https://api.openai.com/v1" mono type="url" />
          </Field>
        ) : null}
      </div>
      <div class="role-routing">
        <p class="role-dest">
          <Badge>{dest.local ? 'On this computer' : 'Leaves this computer'}</Badge>
          <span>
            Screenshots and transcripts go to {dest.where}.{' '}
            <button type="button" class="link" onClick={() => navigate({ view: 'settings', section: 'privacy' })}>
              Privacy & data
            </button>
          </span>
        </p>
        {account ? (
          <details key={cfg.provider} class="role-account">
            <summary>Account and billing</summary>
            <p>{account} <a href={routeHash({ view: 'settings', section: 'policy' })}>Policy notice</a></p>
          </details>
        ) : null}
        {localOnly && !dest.local ? (
          <Notice tone="warning" title="This engine isn’t local." fix={cfg.provider === 'openai' ? 'Enter a localhost base URL (Ollama, LM Studio or vLLM).' : 'Choose Custom endpoint and enter a localhost URL for Ollama, LM Studio or vLLM.'} />
        ) : null}
      </div>
      <TestCall key={JSON.stringify([cfg, localOnly, credentialVersion])} role={role} flush={flush} blocked={localOnly && !dest.local} />
    </Card>
  );
}

function ConnectionStatus({ status }: { status: EngineStatus | null }) {
  if (!status || status.unchecked) return <StateBadge title={status?.message}>Not checked</StateBadge>;
  return status.ok ? <StateBadge tone="success" title={status.message}>Available</StateBadge> : <StateBadge tone="warning" title={status.message}>Setup needed</StateBadge>;
}

function TestCall({ role, flush, blocked }: { role: 'perception' | 'reasoning'; flush: () => Promise<boolean>; blocked: boolean }) {
  const { api } = useApp();
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<EngineTestResult | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const active = useRef(true);
  useLayoutEffect(() => () => { active.current = false; }, []);
  const test = async () => {
    if (testing || blocked) return;
    setTesting(true);
    setResult(null);
    setUnsaved(false);
    try {
      const saved = await flush();
      if (!active.current) return;
      if (!saved) { setUnsaved(true); return; }
      const next = await api.testEngine(role);
      if (active.current) setResult(next);
    } catch (err) {
      if (active.current) setResult({ ok: false, message: err instanceof Error ? err.message : String(err), seconds: 0 });
    } finally {
      if (active.current) setTesting(false);
    }
  };
  const failure = result && !result.ok ? explainError(result.message, 'Check the engine settings and try again.') : null;
  return <div class="engine-test">
    <div class="engine-test-output" role="status" aria-atomic="true">
      {testing ? <StateBadge tone="accent" busy>Testing…</StateBadge> : result?.ok ? <>
        <StateBadge tone="success">Test passed</StateBadge>
        {result.model ? <span class="test-detail"><span class="test-timing">{elapsed(result.seconds)}</span><span class="test-model">{result.model}</span></span> : <span class="test-detail">{result.message}</span>}
      </> : failure ? <><StateBadge tone="danger">Test failed</StateBadge><span class="test-detail">{failure.message}</span><span class="test-detail"><FixText text={failure.fix} /></span></> :
        unsaved ? <><StateBadge tone="warning">Test not run</StateBadge><span class="test-detail">Save your settings, then try again.</span></> :
        blocked ? <StateBadge tone="warning">Test blocked</StateBadge> : <StateBadge>Not tested</StateBadge>}
    </div>
    <Button size="sm" disabled={testing || blocked} onClick={() => void test()} title="Send a short text request to this engine">{result ? 'Test again' : 'Test call'}</Button>
  </div>;
}

function EngineRow({ e, onChanged }: { e: EngineStatus; onChanged: () => void }) {
  const { api, attempt, notify } = useApp();
  const [signing, setSigning] = useState(false);
  const [signIn, setSignIn] = useState<{ command: string; opened: boolean } | null>(null);
  const doSignIn = async () => {
    setSigning(true);
    const res = await attempt(() => api.signIn(e.provider), `Sign in with the Codex CLI in Terminal, then press Refresh.`);
    setSigning(false);
    if (res) setSignIn(res);
  };
  const copy = async (text: string) => {
    if (await attempt(() => api.copyText(text).then(() => true), 'Select the command and copy it with the keyboard.')) notify({ kind: 'success', message: 'Copied the command.' });
  };
  return (
    <li class="engine">
      <div class="engine-main">
        <div class="engine-name">
          <strong>{e.label}</strong>
          {e.keyOrigin ? <span class="muted small">{e.keyOrigin}</span> : null}
          {e.version ? <span class="muted small">{e.version}</span> : null}
          <ConnectionStatus status={e} /><span class="engine-location">{e.local ? 'Local' : 'Cloud'}</span>
        </div>
        <div class="engine-msg">{e.message}</div>
        {!e.ok && e.fix ? (
          <div class="engine-fix">
            <span class="notice-fix-label">How to fix</span> <FixText text={e.fix} />
          </div>
        ) : null}
        {signIn ? (
          <div class="signin-note">
            <IconTerminal size={14} />
            {signIn.opened ? (
              <span>
                Terminal opened with <code>{signIn.command}</code>. Finish signing in there, then press Refresh.
              </span>
            ) : (
              <span>
                Run <code>{signIn.command}</code> in a terminal, then press Refresh.
              </span>
            )}
            <Button size="sm" variant="ghost" icon={<IconCopy size={13} />} label="Copy command" onClick={() => void copy(signIn.command)} />
          </div>
        ) : null}
        {e.keyEnvOverride ? <p class="muted small">This connection uses the <code>{e.keyEnvOverride}</code> environment key.</p> : isKeyProvider(e.provider) && e.keyOrigin ? <ApiKey provider={e.provider} origin={e.keyOrigin} hasKey={!!e.hasKey} onChanged={onChanged} /> : null}
      </div>
      {e.canSignIn ? (
        <Button size="sm" icon={<IconTerminal size={14} />} busy={signing} onClick={() => void doSignIn()}>
          {e.ok ? 'Sign in again' : 'Sign in'}
        </Button>
      ) : null}
    </li>
  );
}

function ApiKey({ provider, origin, hasKey, onChanged }: { origin: string; provider: 'anthropic' | 'openai'; hasKey: boolean; onChanged: () => void }) {
  const { api, attempt, notify, labels } = useApp();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (value: string | null) => {
    setBusy(true);
    const ok = await attempt(() => api.setApiKey(provider, value, origin).then(() => true), 'Paste the key again; it must be the whole key.');
    setBusy(false);
    if (ok === undefined) return;
    setKey('');
    notify({ kind: 'success', message: value ? `Key saved in ${labels.keychain}.` : 'Key removed.' });
    onChanged();
  };
  return (
    <div class="api-key">
      <IconKey size={14} class="muted" />
      <input
        class="input is-mono"
        type="password"
        value={key}
        placeholder={hasKey ? 'Replace saved key' : 'Paste a key for this server'}
        autocomplete="off"
        aria-label={`API key for ${origin}`}
        onInput={(e) => setKey(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && key.trim()) void save(key.trim());
        }}
      />
      <Button size="sm" disabled={!key.trim()} busy={busy} onClick={() => void save(key.trim())}>
        Save key
      </Button>
      {hasKey ? (
        <Button size="sm" variant="ghost" onClick={() => void save(null)}>
          Remove
        </Button>
      ) : null}
      <span class="api-key-note muted small">Saved only for this origin in {labels.keychain}.</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Privacy & data
// ---------------------------------------------------------------------------

function PrivacySection({ settings, update }: SectionProps) {
  const { api, attempt, labels, navigate, notify, library } = useApp();
  const dir = settings.library ?? library?.library ?? '';
  const routing = useEngineRouting();
  const roles = (['perception', 'reasoning'] as const).map((r) => ({ role: r, dest: engineDestination(settings.engines[r], routing) }));
  const nonLocal = roles.filter((r) => !r.dest.local).map((r) => ROLE_TEXT[r.role].title.toLowerCase());
  const forget = async () => {
    const done = await attempt(() => api.forgetLinkSignIns().then(() => true), 'Close the player and try again.');
    if (done) notify({ kind: 'success', message: 'Signed out of every site in the player.' });
  };
  return (
    <div class="stack-lg">
      <Card>
        <Toggle
          icon={<IconShield size={16} />}
          label="Keep everything on this computer"
          description="Only models running on this computer can be used: Ollama, LM Studio or vLLM on localhost. Cloud engines and the hand-off folder (whose agent may use the cloud) are switched off."
          checked={settings.localOnly}
          onChange={(v) => update((s) => ({ ...s, localOnly: v }))}
        />
        {settings.localOnly && nonLocal.length ? (
          <Notice
            tone="warning"
            title={`The ${nonLocal.join(' and ')} engine${nonLocal.length > 1 ? 's are' : ' is'} not local, so processing won’t start.`}
            fix="Pick OpenAI-compatible with a localhost URL in Engines."
            actions={
              <Button size="sm" onClick={() => navigate({ view: 'settings', section: 'engines' })}>
                Open Engines
              </Button>
            }
          />
        ) : null}
      </Card>

      <Card title="Where your data goes">
        <p class="muted small">When a recording is processed, its screenshots and transcript go to the engines below. Each recording lists what was actually sent under “Sent to engines”.</p>
        {settings.speechModel === CUSTOM_SPEECH && <Notice tone="warning" title={settings.localOnly ? 'Custom speech server blocked' : 'Your local speech server receives audio clips'}
          fix={settings.localOnly ? 'Choose a downloaded model in Recording to transcribe audio.' : 'Only use a server you trust. The server could save or forward speech.'}
          actions={<Button size="sm" onClick={() => navigate({ view: 'settings', section: 'recording' })}>Speech settings</Button>} />}
        <ul class="dest-list">
          {roles.map(({ role, dest }) => (
            <li key={role} class="dest">
              <span class="fact-icon">{role === 'perception' ? <IconEye size={16} /> : <IconBranch size={16} />}</span>
              <div class="dest-main">
                <div class="dest-head">
                  <span class="fact-title">
                    {ROLE_TEXT[role].title} · {dest.engine}
                  </span>
                  {dest.local ? <Badge>On this computer</Badge> : null}
                </div>
                <div class="fact-text">{dest.where}</div>
              </div>
            </li>
          ))}
        </ul>
        <div class="card-foot">
          <Button size="sm" variant="ghost" onClick={() => navigate({ view: 'settings', section: 'engines' })}>
            Change engines
          </Button>
        </div>
      </Card>

      <Card title="The only other network use">
        <ul class="facts-list">
          {OTHER_NETWORK_USE.map((u) => (
            <Fact key={u.what} icon={u.what === 'Nothing else' ? <IconLock size={16} /> : u.what === 'Links you open' ? <IconLink size={16} /> : <IconWave size={16} />} title={u.what}>
              {u.detail}
              {u.what === 'Links you open' ? (
                <>
                  {' '}
                  <button type="button" class="link" onClick={() => void forget()}>
                    Sign out of every site in the player
                  </button>
                </>
              ) : null}
            </Fact>
          ))}
        </ul>
      </Card>

      <Card title="On this computer">
        <ul class="facts-list">
          <Fact icon={<IconFolder size={16} />} title="Everything is plain files in your library folder">
            <button type="button" class="link is-mono" onClick={() => void attempt(() => api.revealPath(dir), `Open ${labels.fileManager} and go to your Documents folder.`)}>
              {dir || 'Documents/VisualLearner'}
            </button>{' '}
            holds the recordings, screenshots, transcripts and workflows. Delete a folder and it’s gone.
          </Fact>
          <Fact icon={<IconKey size={16} />} title={`API keys live in ${labels.keychain}`}>
            Stored encrypted and never shown again. Lrny never reads, stores or passes on your Claude.ai or ChatGPT sign-in. Claude Code and Codex manage it.
          </Fact>
          <Fact icon={<IconKeyboard size={16} />} title="Keystrokes are never recorded">
            Only shortcuts (like {api.platform === 'darwin' ? '⌘S' : 'Ctrl+S'}) and how many characters were typed. Field text is opt-in and never read from password fields.
          </Fact>
          <Fact icon={<IconUsers size={16} />} title="Meetings need consent">
            Recording system audio, recording a link or importing a meeting asks you to confirm that everyone agreed.
          </Fact>
        </ul>
      </Card>
    </div>
  );
}

function Fact({ icon, title, children }: { icon: ComponentChildren; title: string; children: ComponentChildren }) {
  return (
    <li class="fact">
      <span class="fact-icon">{icon}</span>
      <div>
        <div class="fact-title">{title}</div>
        <div class="fact-text">{children}</div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Recording: capture defaults, then speech
// ---------------------------------------------------------------------------

function RecordingSection({ settings, update }: SectionProps) {
  const c = settings.capture;
  const set = (k: keyof Settings['capture'], v: boolean) => update((s) => ({ ...s, capture: { ...s.capture, [k]: v } }));
  return (
    <div class="stack-lg">
      <Card title="New recordings start with">
        <p class="muted small">You can change these for each recording before you start it.</p>
        <Toggle icon={<IconMic size={16} />} label="Microphone" description="Your narration." checked={c.microphone} onChange={(v) => set('microphone', v)} />
        <Toggle icon={<IconSpeaker size={16} />} label="App audio" description="Include the selected app on supported Macs. Recording all computer audio always requires a separate choice." checked={c.systemAudio} onChange={(v) => set('systemAudio', v)} />
        <Toggle icon={<IconPointer size={16} />} label="Click tracking" description="Each click with its app and window." checked={c.clicks} onChange={(v) => set('clicks', v)} />
        <div class="sub-toggles">
          <Toggle label="Record the control clicked" description="The button or field name under the pointer." checked={c.controls} disabled={!c.clicks} onChange={(v) => set('controls', v)} />
          <Toggle label="Field text" description="First 200 characters of the clicked field; never from password fields." checked={c.fieldText} disabled={!c.clicks || !c.controls} onChange={(v) => set('fieldText', v)} />
        </div>
        <p class="privacy-line">
          <IconKeyboard size={14} /> Lrny can save shortcuts and character counts. It never logs individual keystrokes.
        </p>
      </Card>
      <Card title="While it records">
        <Toggle
          icon={<IconEye size={16} />}
          label="Show the recording controls"
          description="A small pill above your other windows with the time, Stop and Marker, and for a link the Silent / Listen switch. Shown while a link or a single window is recorded; never for a whole screen, where it would be in the picture."
          checked={settings.recordingPill}
          onChange={(v) => update((s) => ({ ...s, recordingPill: v }))}
        />
      </Card>
      <SpeechCard settings={settings} update={update} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agents & integrations
// ---------------------------------------------------------------------------

const TARGET_PATHS: Record<InstallTarget, string> = { claude: '~/.claude/skills', codex: '~/.codex/skills (legacy, or $CODEX_HOME/skills)', agents: '~/.agents/skills' };

function AgentsSection({ settings, update }: SectionProps) {
  const { api, attempt, notify, labels } = useApp();
  const [installing, setInstalling] = useState(false);
  const [installProblem, setInstallProblem] = useState<Problem | null>(null);
  const [installedAt, setInstalledAt] = useState<string | null>(null);
  const installCommand = async () => {
    if (installing) return;
    setInstalling(true);
    setInstallProblem(null);
    try {
      const path = await api.installCliTool();
      if (path) setInstalledAt(path);
    } catch (error) {
      setInstallProblem(explainError(error, 'Choose a writable folder for the command and try again.'));
    } finally { setInstalling(false); }
  };
  const [snippets, setSnippets] = useState<IntegrationSnippets | null>(null);
  useEffect(() => {
    api.getIntegrationSnippets().then(setSnippets, () => setSnippets(null));
  }, []);
  const toggle = (t: InstallTarget, on: boolean) => update((s) => ({ ...s, autoInstall: on ? [...new Set([...s.autoInstall, t])] : s.autoInstall.filter((x) => x !== t) }));
  const copy = async (text: string, what: string) => {
    if (await attempt(() => api.copyText(text).then(() => true), 'Select the text and copy it with the keyboard.')) notify({ kind: 'success', message: `Copied ${what}.` });
  };
  return (
    <div class="stack-lg">
      <Card title="Answers are saved under your name">
        <p class="muted small">When you answer a question or confirm an assumption, it becomes knowledge agents rely on, with who said so and when. Leave it empty to use this computer’s user name.</p>
        <TextInput label="Your name" value={settings.ownerName ?? ''} placeholder="e.g. Maya Chen" onInput={(v) => update((s) => ({ ...s, ownerName: v.trim() ? v : null }))} />
      </Card>
      <Card title="Add approved workflows automatically">
        <p class="muted small">When you approve a workflow it is copied to these agents, and approved edits refresh the copies. Lrny updates the folders it created.</p>
        {(['claude', 'agents', 'codex'] as const).map((t) => (
          <Toggle key={t} label={TARGET_LABEL[t]} description={`Copies approved workflows to ${TARGET_PATHS[t]}.`} checked={settings.autoInstall.includes(t)} onChange={(v) => toggle(t, v)} />
        ))}
      </Card>
      <Card title="Command-line tool" actions={<Button size="sm" busy={installing} icon={<IconTerminal size={14} />} onClick={() => void installCommand()}>Install command-line tool</Button>}>
        <p class="muted small">Use <code>visuallearner</code> from a terminal. Choose a folder on your PATH to run it by name.</p>
        {installProblem && <Notice tone="danger" title={installProblem.message} fix={installProblem.fix} />}
        {installedAt && !installProblem && <div class="command-installed" role="status">
          <div><StateBadge tone="success">Command installed</StateBadge><code>{installedAt}</code></div>
          <Button size="sm" variant="ghost" onClick={() => void copy(installedAt, 'the command path')}>Copy path</Button>
        </div>}
      </Card>
      <Card title="Let agents search the whole library">
        <p class="muted small">
          The Lrny MCP server gives agents <code>search_workflows</code>, <code>get_workflow</code>, <code>get_step</code> (with screenshots) and <code>get_knowledge</code>. It runs on this computer and only serves files inside
          your library. Agents can send questions with <code>report_gap</code> and propose successful run lessons with <code>report_workflow_result</code>. Review reports in Project → Knowledge. Only you can approve project facts.
        </p>
        {snippets ? (
          <>
            <Snippet label="Claude Code (run in a terminal)" code={snippets.claudeMcp} onCopy={() => void copy(snippets.claudeMcp, 'the Claude Code command')} />
            <Snippet label="Codex (add to ~/.codex/config.toml)" code={snippets.codexMcp} onCopy={() => void copy(snippets.codexMcp, 'the Codex config')} />
            <details class="about">
              <summary>
                <span>Other tools</span>
                <span class="muted small">Cursor, VS Code / Copilot, Gemini CLI, Claude Desktop, Perplexity</span>
              </summary>
              <div class="stack">
                <Snippet
                  label="Cursor (~/.cursor/mcp.json), Gemini CLI (~/.gemini/settings.json), Claude Desktop (Settings → Developer → Edit Config) — merge into the file"
                  code={snippets.jsonMcp}
                  onCopy={() => void copy(snippets.jsonMcp, 'the MCP entry')}
                />
                <Snippet label="VS Code / GitHub Copilot (.vscode/mcp.json in your workspace)" code={snippets.vscodeMcp} onCopy={() => void copy(snippets.vscodeMcp, 'the VS Code entry')} />
                <Snippet label="Perplexity’s Mac app (Settings → Connectors) and other tools that ask for a command" code={snippets.commandLine} onCopy={() => void copy(snippets.commandLine, 'the command')} />
                <p class="muted small">
                  These tools start the server on this computer. An agent can send the approved material it reads to its own model provider. For a hosted chat project, export the approved Markdown from the project’s Agents tab and add it as a project file. ChatGPT Work can also use a local folder you explicitly attach when your workspace permits that access.
                </p>
              </div>
            </details>
            <div class="router">
              <div>
                <div class="fact-title">Router skill</div>
                <div class="muted small">
                  <code>using-recorded-workflows</code> tells agents when to look in the library. It lives at <code>{snippets.routerSkillPath}</code>.
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => void attempt(() => api.revealPath(snippets.routerSkillPath), `Open ${labels.fileManager} and go to ${snippets.routerSkillPath}.`)}>
                {labels.reveal}
              </Button>
            </div>
          </>
        ) : (
          <Loading />
        )}
      </Card>
    </div>
  );
}

function Snippet({ label, code, onCopy }: { label: string; code: string; onCopy: () => void }) {
  return (
    <div class="snippet">
      <div class="snippet-head">
        <span class="small">{label}</span>
        <Button size="sm" variant="ghost" icon={<IconCopy size={13} />} onClick={onCopy}>
          Copy
        </Button>
      </div>
      <pre class="code">{code}</pre>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Library & storage
// ---------------------------------------------------------------------------

function LibrarySection({ settings }: SectionProps) {
  const { api, attempt, labels, library } = useApp();
  const dir = settings.library ?? library?.library ?? '';
  const reveal = (path: string) => void attempt(() => api.revealPath(path), `Open ${labels.fileManager} and go to ${path}.`);
  const folders: { name: string; what: string; count: number | null }[] = [
    { name: 'recordings', what: 'One folder per recording: the video, screenshots, transcript, meeting notes and sent.jsonl (what was sent to engines).', count: library?.recordings.length ?? null },
    { name: 'workflows', what: 'One folder per workflow: its steps, screenshots and the skill pack agents use.', count: library?.workflows.length ?? null },
    { name: 'projects', what: 'One folder per project: its facts, their history and KNOWLEDGE.md.', count: library?.projects.length ?? null },
  ];
  return (
    <div class="stack-lg">
      <Card
        title="Library folder"
        actions={
          <Button size="sm" variant="ghost" icon={<IconFolder size={14} />} onClick={() => reveal(dir)}>
            {labels.reveal}
          </Button>
        }
      >
        <p class="lib-path is-mono">{dir}</p>
        <p class="muted small">Lrny saves your work as ordinary files in this folder. You can open, back up or delete them.</p>
        <ul class="lib-folders">
          {folders.map((f) => (
            <li key={f.name}>
              <code>{f.name}/</code>
              <span class="muted small">{f.what}</span>
              {f.count !== null ? <span class="lib-count">{plural(f.count, f.name.slice(0, -1))}</span> : null}
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Outside the library">
        <p class="muted small">Settings and downloaded speech models are kept in Lrny’s app-data folder for your user account. API keys are in {labels.keychain}.</p>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Advanced
// ---------------------------------------------------------------------------

function AdvancedSection({ settings, update }: SectionProps) {
  const [frames, setFrames] = useState(String(settings.maxFrames));
  const bad = !Number.isFinite(Number(frames)) || Number(frames) < 10 || Number(frames) > 1000;
  return (
    <div class="stack-lg">
      <Card
        title={
          <>
            <IconZap size={15} /> Processing
          </>
        }
      >
        <Field label="Key frames per recording" htmlFor="max-frames" hint="More frames can capture finer detail and use more tokens. Resume keeps the earlier frame selection when you raise the limit. A lower limit may require reprocessing.">
          <div class="inline-input">
            <TextInput
              id="max-frames"
              type="number"
              value={frames}
              onInput={(v) => {
                setFrames(v);
                const n = Math.round(Number(v));
                if (Number.isFinite(n) && n >= 10 && n <= 1000) update((s) => ({ ...s, maxFrames: n }));
              }}
            />
            {bad ? <span class="field-error">Enter a number from 10 to 1000.</span> : null}
          </div>
        </Field>
      </Card>
    </div>
  );
}

function DiagnosticReport() {
  const { api, attempt, notify } = useApp();
  const [report, setReport] = useState('');
  const [busy, setBusy] = useState(false);
  const [detailed, setDetailed] = useState(false);
  const preview = async (includeDevice = detailed) => {
    setBusy(true);
    setReport('');
    const next = await attempt(() => api.previewDiagnostics(includeDevice ? 'detailed' : 'sanitized'), 'Try again after checking disk space.');
    setReport(next ?? '');
    setBusy(false);
  };
  const save = async () => {
    setBusy(true);
    const saved = await attempt(() => api.saveDiagnostics(report), 'Refresh the preview and save to a new file in a writable folder.');
    if (saved) notify({kind:'success',message:'Report saved. Share it only with someone you trust.'});
    setBusy(false);
  };
  const summary = report ? JSON.parse(report) as {
    detail: 'sanitized' | 'detailed';
    build?: { version: string; packaged?: boolean; ramMiB?: number; arch?: string };
    loggingIncomplete?: boolean;
    events: { event: string; phase?: string; at?: string; reason?: string; stage?: string; audio?: string }[];
  } : null;
  const last = summary?.events.findLast(row => row.event === 'failure' || row.event === 'unclean-exit' ||
    row.event === 'process-gone' || row.phase === 'failed' || row.event === 'deferred' || row.event === 'recovery');
  const message = last?.phase === 'failed' ? 'Couldn’t finish' : last?.event === 'recovery' ? 'Recovered recording' :
    last?.event === 'deferred' ? 'Processing on hold' : last?.event === 'unclean-exit' ? 'Unexpected shutdown' :
    last?.event === 'process-gone' ? 'Process ended' : 'Action failed';
  const full = summary?.detail === 'detailed';
  return <Card title="Diagnostic report">
    <p>Review up to 300 events from the past seven days, including audio checks, processing stages and recovery.</p>
    <p class="small muted">Both reports exclude user and computer names, device IDs, paths, recordings and transcripts.</p>
    <div class="diagnostic-options">
      <Toggle checked={detailed} disabled={busy} label="Include device details and exact times"
        description={detailed ? 'Detailed report. Adds hardware and OS details, a build hash, timestamps and exact resource readings. Share privately.'
          : 'Sanitized report. Keeps app versions, event order and approximate resource use.'}
        onChange={value => {
          setDetailed(value);
          if (report) void preview(value);
        }} />
    </div>
    <div class="diagnostic-actions">
      <Button busy={busy} variant={report ? 'secondary' : 'primary'} onClick={() => void preview()}>{report ? 'Refresh preview' : 'Preview report'}</Button>
      {report && full === detailed && <Button disabled={busy} variant="primary" onClick={() => void save()}>Save this report…</Button>}
    </div>
    {report && <>
      <div class="diagnostic-summary" role="status">
        {summary?.build && <p><strong>{full ? 'Detailed' : 'Sanitized'}</strong> · Lrny {summary.build.version} · {summary.build.packaged ? 'Packaged app' : 'Development build'}
          {full && summary.build.ramMiB != null && <> · {summary.build.arch} · {Math.round(summary.build.ramMiB / 1024)} GB RAM</>}</p>}
        {summary?.loggingIncomplete && <p class="capture-signal quiet">Logging was interrupted. Some events may be missing.</p>}
        {last && <p>{last.at ? new Date(last.at).toLocaleString() + ' · ' : ''}<strong>{message}</strong>
          {last.stage ? ' during ' + last.stage : ''}{last.reason === 'model' ? ' · Check speech setup' : last.reason ? ' · ' + last.reason : ''}
          {last.audio === 'signal' ? ' · Sound detected' : ''}</p>}
      </div>
      <p class="small muted">Review the exact JSON before saving.{full ? ' Timestamps use UTC.' : ' Events appear in order without timestamps.'}</p>
      <pre tabIndex={0} aria-label="Diagnostic report preview" class="diagnostic-preview">{report}</pre>
    </>}
  </Card>;
}
