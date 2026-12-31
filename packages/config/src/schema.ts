import { type AgentRole, BillingMode, Effort, Severity } from '@reviewloop/contracts';
import { z } from 'zod';

// No section schema has a default. A default inside a layer would silently override the layer
// below it, so every default lives in config/defaults.yaml.

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 } as const;

/** `20s`, `15m` or `4h`, stored as milliseconds. */
export const Duration = z
  .string()
  .regex(/^[1-9]\d{0,4}[smh]$/, 'must be a duration such as 20s, 15m or 4h')
  .transform((text) => {
    const unit = text.slice(-1) as keyof typeof UNIT_MS;
    return Number(text.slice(0, -1)) * UNIT_MS[unit];
  });

const SeverityName = z
  .enum(['critical', 'high', 'medium', 'low', 'info'])
  .transform((name) => Severity.parse(name.toUpperCase()));

const Count = z.int().min(1).max(1_000_000);

/** Relative, without `..`, so that it cannot leave the directory it is looked up in. */
const RelativePath = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (path) => !/^[/~]|[\0\\]/.test(path) && !path.split('/').includes('..'),
    'must be a relative path without ".."',
  );
export const PathGlobs = z.array(RelativePath).max(200);

/** Selected on the command line and used as a file name. */
export const ProfileName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'must be a lower-case name with letters, digits and "-"');

const Agent = z.strictObject({
  provider: z.enum(['codex', 'claude']),
  // Passed to a provider program, so it must not look like an option.
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/, 'must be a model identifier'),
  /** Label for people. The engine uses `model`. */
  requestedModel: z.string().min(1).max(100),
  effort: Effort,
  prompt: RelativePath,
});
export const FINAL_REVIEW_POLICIES = ['off', 'risk-based', 'always'] as const; // least strict first
export const FinalReviewPolicy = z.enum(FINAL_REVIEW_POLICIES);
const FinalAgent = Agent.extend({ policy: FinalReviewPolicy });

const Agents = z.strictObject({
  initialReview: Agent,
  planning: Agent,
  implementation: Agent,
  followUp: Agent,
  finalVerification: FinalAgent,
} satisfies Record<AgentRole, z.ZodType>);

const providerHasModel = (a: { provider?: unknown; model?: unknown }): boolean =>
  a.provider === undefined || a.model !== undefined;
const PROVIDER_NEEDS_MODEL = 'a change of provider needs a model';
const AgentLayer = Agent.partial().refine(providerHasModel, PROVIDER_NEEDS_MODEL);
const AgentsLayer = z
  .strictObject({
    initialReview: AgentLayer,
    planning: AgentLayer,
    implementation: AgentLayer,
    followUp: AgentLayer,
    finalVerification: FinalAgent.partial().refine(providerHasModel, PROVIDER_NEEDS_MODEL),
  })
  .partial();
const AgentFlags = Agent.pick({ model: true, effort: true }).partial();
const AgentsFlags = z
  .strictObject({
    initialReview: AgentFlags,
    planning: AgentFlags,
    implementation: AgentFlags,
    followUp: AgentFlags,
    finalVerification: FinalAgent.pick({ model: true, effort: true, policy: true }).partial(),
  })
  .partial();

const Provider = z.strictObject({ billingMode: BillingMode });

const JobWorkflow = z.strictObject({
  maxIterations: Count,
  maxRepeatedFindingAttempts: Count,
  minimumActionableSeverity: SeverityName,
});
const Workflow = JobWorkflow.extend({ maxConcurrentJobs: Count.max(16) });

const Limits = z.strictObject({
  maxChangedFiles: Count,
  maxChangedLines: Count,
  maxFinalReviews: Count,
  jobActiveTime: Duration,
});
export const StageTimeouts = z.strictObject({
  review: Duration,
  planning: Duration,
  implementation: Duration,
  check: Duration,
  setup: Duration,
});
const Timeouts = StageTimeouts.extend({ healthProbe: Duration });
const RiskTriggers = z.strictObject({
  iterations: Count,
  changedLines: Count,
  changedFiles: Count,
  severity: SeverityName,
});

const Threshold = z.number().gt(0).max(1);
const Findings = z.strictObject({
  sameThreshold: Threshold,
  possibleDuplicateThreshold: Threshold,
});

export const CommandName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, 'must be a short name with letters, digits, "_", "-"');
const Text = z.string().regex(/^[^\0]*$/, 'must not contain a NUL character');
export const Argv = z
  .array(Text.max(4000))
  .min(1)
  .max(100)
  .refine((argv) => argv[0] !== '', 'must start with a program');
const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of a variable, not a value');

/** Exact, or everything below a domain. Never everything below a whole top-level domain. */
const Host = z
  .string()
  .max(200)
  .regex(
    /^(\*\.[a-z0-9-]+\.|([a-z0-9-]+\.)*)[a-z0-9-]+(:[1-9]\d{0,4})?$/i,
    'must be a host such as example.com, *.example.com or example.com:443',
  );
/** `true` allows the public package registries. A list allows these hosts instead. */
const Network = z.union([z.boolean(), z.array(Host).min(1).max(50)]);

const commandFields = {
  name: CommandName,
  argv: Argv.optional(),
  shell: z.literal(true).optional(),
  command: Text.min(1).max(4000).optional(),
  network: Network.default(false),
  env: z.array(EnvName).max(50).default([]),
  timeout: Duration.nullable().default(null),
};
interface CommandInput {
  argv?: string[] | undefined;
  shell?: true | undefined;
  command?: string | undefined;
}
const hasOneForm = (c: CommandInput): boolean =>
  c.shell === true
    ? c.command !== undefined && c.argv === undefined
    : c.argv !== undefined && c.command === undefined;
const ONE_FORM = 'needs either "argv", or "shell: true" with "command"';
/** Shows the shell in argv, so that whoever approves the command sees what really runs. */
const toArgv = ({ argv, command }: CommandInput): string[] =>
  argv ?? ['/bin/sh', '-c', command ?? ''];

const SetupCommand = z
  .strictObject(commandFields)
  .refine(hasOneForm, ONE_FORM)
  .transform((c) => ({
    name: c.name,
    argv: toArgv(c),
    shell: c.shell === true,
    network: c.network,
    env: c.env,
    /** Null means the timeout for this kind of command. */
    timeout: c.timeout,
  }));
const Check = z
  .strictObject({ ...commandFields, required: z.boolean().default(true) })
  .refine(hasOneForm, ONE_FORM)
  .transform((c) => ({
    name: c.name,
    argv: toArgv(c),
    shell: c.shell === true,
    network: c.network,
    env: c.env,
    timeout: c.timeout,
    required: c.required,
  }));
export type SetupCommand = z.infer<typeof SetupCommand>;
export type Check = z.infer<typeof Check>;

const on = z.literal(true, 'cannot be turned off in this release');
const off = z.literal(false, 'is not supported in this release');
const Git = z.strictObject({
  useWorktrees: on,
  checkpointCommits: on,
  autoPush: off,
  autoMerge: off,
  autoApply: off,
});
const Notifications = z.strictObject({
  onHumanInput: z.boolean(),
  onCompletion: z.boolean(),
  onFailure: z.boolean(),
  onRateLimit: z.boolean(),
});
const Sandbox = z.strictObject({ mode: z.literal('enforced') });

const version = z.literal(1, 'must be 1');

const settings = {
  providers: z.strictObject({ codex: Provider, claude: Provider }),
  workflow: Workflow,
  limits: Limits,
  timeouts: Timeouts,
  riskTriggers: RiskTriggers,
  findings: Findings,
  validation: z.strictObject({ allowWaivingNewFailures: z.boolean() }),
  setup: z.array(SetupCommand).max(50),
  checks: z.array(Check).max(50),
  riskPaths: PathGlobs,
  testGlobs: PathGlobs,
  git: Git,
  notifications: Notifications,
  sandbox: Sandbox,
};

/** config/defaults.yaml: everything except agents, which come from the profile. */
export const DefaultsFile = z.strictObject({ version, profile: ProfileName, ...settings });

/**
 * A profile can be selected by a job flag. It therefore must not change billing, the sandbox or
 * the commands that run.
 */
export const ProfileFile = z.strictObject({
  version,
  description: z.string().max(300),
  agents: Agents,
  workflow: JobWorkflow.partial().optional(),
  limits: Limits.partial().optional(),
  timeouts: Timeouts.partial().optional(),
  riskTriggers: RiskTriggers.partial().optional(),
});

/** The user's config file, and the user's own file for one repository. */
export const UserFile = z
  .strictObject({
    profile: ProfileName,
    agents: AgentsLayer,
    providers: z.strictObject({ codex: Provider, claude: Provider }).partial(),
    workflow: Workflow.partial(),
    limits: Limits.partial(),
    timeouts: Timeouts.partial(),
    riskTriggers: RiskTriggers.partial(),
    findings: Findings.partial(),
    validation: settings.validation.partial(),
    setup: settings.setup,
    checks: settings.checks,
    riskPaths: PathGlobs,
    testGlobs: PathGlobs,
    git: Git.partial(),
    notifications: Notifications.partial(),
    sandbox: Sandbox.partial(),
  })
  .partial()
  .extend({ version });

/** Flags on `start`, already turned into an object by the client. */
export const JobOverrides = z
  .strictObject({
    agents: AgentsFlags,
    workflow: JobWorkflow.partial(),
    limits: Limits.partial(),
    timeouts: Timeouts.partial(),
  })
  .partial();

export type EffectiveConfig = Omit<z.infer<typeof DefaultsFile>, 'version'> & {
  agents: z.infer<typeof Agents>;
};

const proposal = { name: CommandName, argv: Argv.optional(), timeout: Duration.optional() };

/**
 * `.reviewloop.yaml` in the reviewed repository. Untrusted: it may tighten policy or propose
 * commands. A shell string, network access and variable names are not even accepted here.
 */
export const RepositoryFile = z
  .strictObject({
    agents: z.strictObject({ finalVerification: z.strictObject({ policy: FinalReviewPolicy }) }),
    workflow: JobWorkflow.partial(),
    limits: Limits.partial(),
    timeouts: StageTimeouts.partial(),
    riskTriggers: RiskTriggers.partial(),
    riskPaths: PathGlobs,
    setup: z.array(z.strictObject(proposal)).max(20),
    checks: z.array(z.strictObject({ ...proposal, required: z.boolean().optional() })).max(50),
  })
  .partial()
  .extend({ version });
export type RepositoryFile = z.infer<typeof RepositoryFile>;
