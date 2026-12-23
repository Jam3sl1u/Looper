import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { ConfigError, type ConfigErrorCode } from './error.js';
import { BUILTIN_DIR, readConfigFile } from './files.js';
import { ProfileFile, ProfileName } from './schema.js';

export interface ProfileDirs {
  readonly configDir: string;
  readonly builtinDir?: string | undefined;
}
export interface ProfileListing {
  readonly name: string;
  readonly origin: 'built-in' | 'custom';
}

function namesIn(dir: string): string[] {
  let files: string[];
  try {
    files = readdirSync(join(dir, 'profiles'));
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith('.yaml'))
    .map((file) => file.slice(0, -'.yaml'.length))
    .filter((name) => ProfileName.safeParse(name).success)
    .sort();
}

export function listProfiles({ configDir, builtinDir = BUILTIN_DIR }: ProfileDirs) {
  const builtin = namesIn(builtinDir);
  return [
    ...builtin.map((name): ProfileListing => ({ name, origin: 'built-in' })),
    ...namesIn(configDir)
      .filter((name) => !builtin.includes(name))
      .map((name): ProfileListing => ({ name, origin: 'custom' })),
  ];
}

export function loadProfile(name: string, dirs: ProfileDirs): z.infer<typeof ProfileFile> {
  const fail = (code: ConfigErrorCode, message: string) =>
    new ConfigError(code, [{ source: 'profile', path: '', line: null, message }]);

  // Checked before it becomes part of a path.
  if (!ProfileName.safeParse(name).success) {
    throw fail('INVALID_NAME', 'the profile name must use lower-case letters, digits and "-"');
  }
  const file = (dir: string) => readConfigFile(ProfileFile, join(dir, 'profiles', `${name}.yaml`));
  const builtin = file(dirs.builtinDir ?? BUILTIN_DIR);
  const custom = file(dirs.configDir);
  if (builtin && custom) {
    throw fail('PROFILE_SHADOWED', `"${name}" is a built-in profile; rename the custom one`);
  }
  const profile = builtin ?? custom;
  if (profile) return profile;
  const known = listProfiles(dirs).map((p) => p.name);
  throw fail('PROFILE_NOT_FOUND', `no profile "${name}"; available: ${known.join(', ')}`);
}
