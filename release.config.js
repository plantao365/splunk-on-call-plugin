// Branches `rc-*` publicam pré-releases (X.Y.Z-rc-nome.N) para teste antes do merge na main.
// O nome da branch vira o identificador do pré-release: só letras, dígitos e hífen.
const isCandidate = (process.env.GITHUB_REF_NAME ?? '').startsWith('rc-');

export default {
  branches: ['main', { name: 'rc-*', prerelease: true }],
  tagFormat: 'v${version}',
  plugins: [
    'semantic-release-gitmoji',
    // A RC não commita versão nem CHANGELOG na branch: evita conflito ao mesclar na main.
    !isCandidate && ['@semantic-release/changelog', { changelogFile: 'CHANGELOG.md' }],
    ['@semantic-release/npm', { npmPublish: true }],
    [
      '@semantic-release/exec',
      {
        prepareCmd:
          "sed -i 's/\"version\": \"[^\"]*\"/\"version\": \"${nextRelease.version}\"/' plantao365.plugin.json && npm run build && npx plantao-plugin sign splunk-on-call-${nextRelease.version}.p365 --key \"$RUNNER_TEMP/plugin-signing.pem\"",
      },
    ],
    !isCandidate && [
      '@semantic-release/git',
      {
        assets: ['CHANGELOG.md', 'package.json', 'package-lock.json', 'plantao365.plugin.json'],
        message: '🔖 chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
      },
    ],
    ['@semantic-release/github', { assets: [{ path: '*.p365' }, { path: '*.p365.sig' }] }],
  ].filter(Boolean),
};
