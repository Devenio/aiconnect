// Verify the metadata and files npm will publish, rather than the workspace's source tree alone.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { runNpm } from './npmCommand.mjs';

const PACKAGES = ['design', 'core', 'react', 'elements'];
const REPOSITORY = 'git+https://github.com/tensorpass/aiconnect.git';

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

function exportPaths(value) {
  if (typeof value === 'string') {
    return [value];
  }
  return Object.values(value).flatMap(exportPaths);
}

function checkPackedFiles(manifest) {
  const [pack] = JSON.parse(runNpm([
    'pack', '--dry-run', '--json', '--ignore-scripts', '--workspace', manifest.name,
  ], { encoding: 'utf8' }));
  const files = new Set(pack.files.map(({ path }) => path));
  const expected = [
    'LICENSE', 'NOTICE', 'README.md',
    ...exportPaths(manifest.exports),
    ...Object.values(manifest.bin ?? {}),
  ];
  for (const file of expected) {
    assert(files.has(file.replace(/^\.\//, '')), `${manifest.name}: missing ${file} in tarball`);
  }
  console.log(`${manifest.name}@${manifest.version}: metadata and ${files.size} packed files checked`);
}

function checkMetadata({ manifest, folder, version }) {
  assert.equal(manifest.version, version, `${manifest.name}: version differs from root`);
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.publishConfig.access, 'public');
  assert.equal(manifest.repository.type, 'git');
  assert.equal(manifest.repository.url, REPOSITORY);
  assert.equal(manifest.repository.directory, `packages/${folder}`);
  for (const dependencies of [manifest.dependencies, manifest.devDependencies]) {
    for (const [name, dependencyVersion] of Object.entries(dependencies ?? {})) {
      if (name.startsWith('@tensorpass/aiconnect')) {
        assert.equal(dependencyVersion, version, `${manifest.name}: mismatched dependency ${name}`);
      }
    }
  }
}

// The MCP Registry records carry the release's version, which mcp-registry.yml writes again from the tag it
// publishes, so the files in the repository name the version of the latest release.
async function checkRegistryRecords(version) {
  const files = (await readdir('mcp-registry')).filter((file) => file.endsWith('.server.json'));
  assert(files.length > 0, 'mcp-registry: no server.json record');
  for (const file of files) {
    const record = await readJson(`mcp-registry/${file}`);
    assert.equal(record.version, version, `mcp-registry/${file}: version differs from root`);
    console.log(`${record.name}@${record.version}: registry record checked`);
  }
}

const root = await readJson('package.json');
assert.equal(root.private, true, 'The workspace root must never be published');
if (process.env.GITHUB_REF?.startsWith('refs/tags/')) {
  assert.equal(process.env.GITHUB_REF, `refs/tags/v${root.version}`, 'Release tag must match package versions');
}
// The Vue example installs the published package outside the workspace, so its version is checked by name.
const vueExample = await readJson('examples/vue/package.json');
assert.equal(vueExample.dependencies['@tensorpass/aiconnect'], root.version,
  'examples/vue: mismatched dependency @tensorpass/aiconnect');
for (const folder of PACKAGES) {
  const manifest = await readJson(`packages/${folder}/package.json`);
  checkMetadata({ manifest, folder, version: root.version });
  checkPackedFiles(manifest);
}
await checkRegistryRecords(root.version);
