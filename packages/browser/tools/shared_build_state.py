"""Content identities and receipts for the one shared native Chromium build."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

from common import built_app
from stage_timing import stage

RECEIPT_VERSION = 2

# These resources are served directly from each task's development UI.
DEV_RESOURCES = {"chrome/browser/resources/webui_browser/hydra/" + name
                 for name in ("shell.ts", "shell.css", "api.ts", "layout.ts", "agent.ts", "agent.css")}
# Valid TypeScript and CSS, for a resource no packaged build has produced yet.
DEV_PLACEHOLDER = b"/* Development builds load this resource from the task UI (tools/ui.mjs). */\n"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(value, indent=2) + '\n')
    temporary.replace(path)


@contextlib.contextmanager
def build_lock(local):
    directory = local / 'shared-build'
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'lock').open('a') as handle:
        with stage('build.lock-wait', directory=str(directory)):
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print('Another shared build is running; waiting for it.', flush=True)
                fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


@contextlib.contextmanager
def try_build_lock(local):
    """Like build_lock, but yields False instead of waiting when another holder owns it."""
    directory = local / 'shared-build'
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'lock').open('a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def source_identity(root):
    overlay = {str(p.relative_to(root / 'overlay')): digest(p.read_bytes())
               for p in sorted((root / 'overlay').rglob('*'))
               if p.is_file() and str(p.relative_to(root / 'overlay')) not in DEV_RESOURCES}
    names = [line.strip() for line in (root / 'patches/series').read_text().splitlines()
             if line.strip() and not line.lstrip().startswith('#')]
    patch_list = [[name, digest((root / 'patches' / name).read_bytes())] for name in names]
    return {'overlay': overlay, 'patches': patch_list,
            'upstream': json.loads((root / 'upstream.json').read_text())['revision'],
            'args': digest((root / 'config/args.gn').read_bytes())}


def file_token(path):
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns]


def output_identity(src):
    out = src / 'out/Hydra'
    # Include all component libraries: patches can change components beyond chrome_dll.
    files = sorted(out.glob('*.dylib')) + [
        built_app(out)[1],
        out / 'obj/build/modules/system/module.pcm',
        src / 'third_party/llvm-build/Release+Asserts/bin/clang++',
    ]
    return {str(p.relative_to(src)): file_token(p) for p in files}


def checkout_identity(src, applied, patch_texts):
    names = set(applied['files']) - DEV_RESOURCES
    for text in patch_texts:
        for line in text.splitlines():
            if line.startswith(('+++ b/', '--- a/')):
                names.add(line[6:].split('\t')[0])
    return {name: digest((src / name).read_bytes()) if (src / name).is_file() else None
            for name in sorted(names)}


def read_receipt(local):
    try:
        return json.loads((local / 'shared-build/success.json').read_text())
    except (FileNotFoundError, ValueError):
        return None


def receipt_matches(receipt, identity, checkout, src):
    if (not receipt or receipt.get('version') != RECEIPT_VERSION or
            receipt.get('source') != identity or receipt.get('checkout') != checkout):
        return False
    try:
        return receipt.get('outputs') == output_identity(src)
    except FileNotFoundError:
        return False


def record_success(local, identity, checkout, src):
    atomic_json(local / 'shared-build/success.json', {
        'version': RECEIPT_VERSION, 'source': identity, 'checkout': checkout, 'outputs': output_identity(src),
        'completedAt': time.time(),
    })


def require_compatible(root, src, identity):
    actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=src, text=True).strip()
    if actual != identity['upstream']:
        raise RuntimeError('This task needs a different Chromium revision. Update the shared checkout manually before Run app.')
    if digest((src / 'out/Hydra/args.gn').read_bytes()) != identity['args']:
        raise RuntimeError('This task changes native build settings. Configure and rebuild the shared browser manually first.')
