"""Sign only the task's isolated runtime, retaining signatures on reused libraries."""
from stage_timing import measured
import json
import subprocess

from common import built_app
from shared_build_state import atomic_json
from signing import signing_targets
from signed_library_cache import cached_library


def identity(repository):
    config = repository / '.local/signing.json'
    return json.loads(config.read_text())['identity'] if config.exists() else '-'


@measured("runtime.sign")
def sign(repository, build, execute):
    out = build / '.local/chromium/src/out/Hydra'
    signer = identity(repository)
    state = build / '.local/runtime-signatures.json'
    previous = json.loads(state.read_text()) if state.exists() else {}
    saved = {}
    reused = 0
    targets = [*sorted(out.glob('*.dylib')), *signing_targets(built_app(out)[0])]
    print('Preparing the isolated macOS runtime signature…', flush=True)
    for target in targets:
        if target.is_symlink():
            raise RuntimeError(f'Refusing to sign a shared symlink: {target}')
        key = str(target.relative_to(out))
        # Bundle seals include nested files; verify the bundle rather than trusting a directory mtime.
        token = [signer, target.stat().st_size, target.stat().st_mtime_ns]
        if target.is_file() and previous.get(key) == token:
            saved[key] = token
            continue
        if target.is_dir():
            for attr in ('com.apple.FinderInfo', 'com.apple.ResourceFork'):
                subprocess.run(['xattr', '-r', '-d', attr, str(target)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        def sign_target():
            execute(['codesign', '--force', '--sign', signer, '--timestamp=none',
                     '--preserve-metadata=identifier,entitlements', target], out,
                    build / '.logs/signing' / (str(len(saved)) + '.log'), timeout=60)
        if target.parent == out and target.suffix == '.dylib':
            reused += cached_library(repository, target, signer, sign_target)
        else:
            sign_target()
        saved[key] = [signer, target.stat().st_size, target.stat().st_mtime_ns]
    atomic_json(state, saved)
    print(f'Reused {reused} signed component libraries; app bundles were signed for this runtime.', flush=True)
