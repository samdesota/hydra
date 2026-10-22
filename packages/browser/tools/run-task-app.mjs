// Build the task's UI, using the shared native build and an isolated task profile.
import {spawn} from 'node:child_process';
import {access, mkdir} from 'node:fs/promises';
import path from 'node:path';
import {validateDevResources} from './dev-resource-limits.mjs';
const worktree = process.env.FACTORY_WORKTREE, repository = process.env.FACTORY_REPO_ROOT;
if (!worktree || !repository) throw new Error('Run this action from Factory.');
const binary = path.join(repository, '.local/chromium/src/out/Hydra/Chromium.app/Contents/MacOS/Chromium');
await access(binary);
async function run(command, args) {
  const child = spawn(command, args, {cwd: worktree, stdio: 'inherit'});
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${signal || code}`)));
  });
}
await run(process.execPath, [path.join(worktree, 'packages/browser/tools/ui.mjs')]);
await validateDevResources(path.join(worktree, '.local/ui-dev'));
const profile = path.join(worktree, '.local/factory-app-profile'); await mkdir(profile, {recursive: true});
console.log('Launching task UI:', worktree);
console.log('Uses the shared native Chromium build; native source edits require rebuilding it.');
await run(binary, [`--user-data-dir=${profile}`, '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  `--hydra-ui-dir=${path.join(worktree, '.local/ui-dev')}`, '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank']);
