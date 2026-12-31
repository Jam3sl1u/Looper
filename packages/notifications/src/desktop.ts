import { execFile } from 'node:child_process';
import type { Notifier } from './deliver.js';

const TIMEOUT_MS = 10_000;

/** The program and arguments that show a notification. Text is always an argument, never code. */
export function desktopCommand(
  platform: NodeJS.Platform,
  { title, text }: { readonly title: string; readonly text: string },
): readonly [program: string, args: readonly string[]] {
  return platform === 'darwin'
    ? [
        '/usr/bin/osascript',
        [
          '-e',
          'on run argv',
          '-e',
          'display notification (item 1 of argv) with title (item 2 of argv)',
          '-e',
          'end run',
          text,
          title,
        ],
      ]
    : ['notify-send', ['--app-name=ReviewLoop', '--', title, text]];
}

export function createDesktopNotifier(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): Notifier {
  return (notification, signal) => {
    const [program, args] = desktopCommand(platform, notification);
    return new Promise((resolve, reject) => {
      execFile(program, args, { env, signal, timeout: TIMEOUT_MS }, (error) => {
        if (error) reject(new Error(`${program} failed`, { cause: error }));
        else resolve();
      });
    });
  };
}
