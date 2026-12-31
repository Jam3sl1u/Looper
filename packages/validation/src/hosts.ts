/**
 * What `network: true` allows: where package managers get public packages. Git hosts are not among
 * them, because a command could also send something there.
 */
export const REGISTRY_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'repo.yarnpkg.com',
  'jsr.io',
  'npm.jsr.io',
  'pypi.org',
  'files.pythonhosted.org',
  'conda.anaconda.org',
  'repo.anaconda.com',
  'crates.io',
  'index.crates.io',
  'static.crates.io',
  'rubygems.org',
  'index.rubygems.org',
  'proxy.golang.org',
  'sum.golang.org',
  'repo.maven.apache.org',
  'repo1.maven.org',
  'plugins.gradle.org',
  'services.gradle.org',
  'maven.google.com',
  'dl.google.com',
  'api.nuget.org',
  'repo.packagist.org',
  'packagist.org',
  'repo.hex.pm',
  'pub.dev',
  'cdn.cocoapods.org',
] as const;

export const hostsFor = (network: boolean | readonly string[]): readonly string[] =>
  typeof network === 'boolean' ? (network ? REGISTRY_HOSTS : []) : network;
