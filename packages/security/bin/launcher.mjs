// Starts a provider program on behalf of the engine. The SDKs hide the process they start, so this
// program stands in between. It reports itself, starts nothing until the engine has recorded it, and
// stops the program with everything it started when the engine asks or disappears.
//
// Plain JavaScript without dependencies, because it must run before anything is built.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { constants } from 'node:os';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const NOT_RELEASED = 70;
const RELEASE_TIMEOUT_MS = 10_000;

const {
  socket: address,
  token,
  command,
  insert,
  probe,
  killAfterMs,
} = JSON.parse(process.env.REVIEWLOOP_LAUNCH ?? '{}');
delete process.env.REVIEWLOOP_LAUNCH;
const given = process.argv.slice(2);

/** Adds our own arguments right after the subcommand they belong to. */
function finalArgs() {
  const at = insert ? given.indexOf(insert.after) + 1 : 0;
  return at > 0 ? [...given.slice(0, at), ...insert.args, ...given.slice(at)] : given;
}

function start(args, onExit) {
  const [program, ...fixed] = command;
  // A new group, so that everything the program starts can be stopped together.
  const child = spawn(program, [...fixed, ...args], { stdio: 'inherit', detached: true });
  child.once('error', (error) => {
    process.stderr.write(`cannot start the program: ${error.code}\n`);
    onExit(127);
  });
  child.once('exit', (code, signal) => {
    onExit(signal === null ? code : 128 + constants.signals[signal]);
  });
  return child;
}

function signalGroup(child, signal) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is gone.
  }
}

if (probe !== undefined && JSON.stringify(given) === JSON.stringify(probe)) {
  // A harmless question of the SDK, such as "exec --help". The SDK blocks the engine meanwhile.
  start(given, (code) => process.exit(code));
} else {
  let child;
  let timer;
  const gate = connect(address);
  const giveUp = setTimeout(() => process.exit(NOT_RELEASED), RELEASE_TIMEOUT_MS);

  const stop = () => {
    if (child === undefined) process.exit(NOT_RELEASED);
    if (timer !== undefined) return;
    signalGroup(child, 'SIGTERM');
    timer = setTimeout(() => signalGroup(child, 'SIGKILL'), killAfterMs);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop);

  gate.setEncoding('utf8');
  gate.once('connect', () => gate.write(`${token} ${process.pid}\n`));
  gate.once('data', (answer) => {
    clearTimeout(giveUp);
    if (answer !== 'go\n') process.exit(NOT_RELEASED);
    child = start(finalArgs(), (code) => {
      // What the program left behind must not go on.
      signalGroup(child, 'SIGKILL');
      process.exit(code);
    });
    gate.write(`started ${child.pid ?? 0}\n`);
  });
  gate.on('error', () => undefined);
  gate.on('close', stop);
}
