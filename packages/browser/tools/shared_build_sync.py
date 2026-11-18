"""Synchronize owned native inputs without resetting unrelated Chromium edits."""
from stage_timing import measured
import json
import os
from pathlib import Path
import subprocess
import tempfile

import patches
from shared_build_state import DEV_PLACEHOLDER, DEV_RESOURCES, atomic_json, digest


def patch_texts(repository, root, local, recorded):
    """Retain exact applied patches, including uncommitted patches, for switching tasks."""
    cache = local / 'shared-build/patches'
    cache.mkdir(parents=True, exist_ok=True)
    result = {}
    for name, sha in recorded.items():
        target = cache / (sha + '.patch')
        candidates = [target, root / 'patches' / name,
                      repository / 'packages/browser/patches' / name]
        data = next((p.read_bytes() for p in candidates
                     if p.is_file() and digest(p.read_bytes()) == sha), None)
        if data is None:
            relative = 'packages/browser/patches/' + name
            revisions = subprocess.check_output(
                ['git', 'log', '--all', '--format=%H', '--', relative],
                cwd=repository, text=True).splitlines()
            for revision in revisions:
                candidate = subprocess.run(['git', 'show', revision + ':' + relative],
                                           cwd=repository, capture_output=True)
                if candidate.returncode == 0 and digest(candidate.stdout) == sha:
                    data = candidate.stdout
                    break
        if data is None:
            raise RuntimeError(f'Cannot recover applied patch {name}. Preserve it before switching native builds.')
        target.write_bytes(data)
        result[name] = data.decode()
    return result


@measured("native.synchronize")
def synchronize(repository, root, local, src, identity):
    state = local / 'applied.json'
    recorded = json.loads(state.read_text())
    patches.verify_files(src, recorded)
    old_texts = patch_texts(repository, root, local, recorded['patches'])
    desired_patches = dict(identity['patches'])
    new_texts = patch_texts(repository, root, local, desired_patches)
    # Preserve packaged UI resources: task UI is loaded separately in development.
    desired_files = dict(identity['overlay'])
    # A resource added since the last packaged build gets a placeholder: development
    # runs serve it from the task UI, and `hydra.py build` packages the real one.
    placeholders = {}
    for name in DEV_RESOURCES:
        if name in recorded['files']:
            desired_files[name] = recorded['files'][name]
        else:
            placeholders[name] = DEV_PLACEHOLDER
            desired_files[name] = digest(DEV_PLACEHOLDER)
    changed = (list(recorded['patches'].items()) != list(desired_patches.items()) or
               recorded['files'] != desired_files)
    if not changed:
        return recorded, list(old_texts.values())
    # Check all destinations before changing patches or removing owned files.
    for name in desired_files:
        destination = src / name
        if destination.is_symlink() or (name not in recorded['files'] and destination.exists()):
            raise RuntimeError(f'Refusing to overwrite unowned Chromium file: {name}')
    updates = {}
    for name, sha in desired_files.items():
        if sha != recorded['files'].get(name):
            data = placeholders.get(name) or (root / 'overlay' / name).read_bytes()
            if digest(data) != sha:
                raise RuntimeError('Native source changed while preparing the build; retry Run app.')
            updates[name] = data
    # Invalidate before mutation, including interrupted or failed sync/builds.
    (local / 'shared-build/success.json').unlink(missing_ok=True)
    originals = {name: (src / name).read_bytes() for name in recorded['files']}
    with tempfile.TemporaryDirectory(prefix='hydra-patches-') as temp:
        directory = Path(temp)
        old_paths, new_paths = [], []
        for index, text in enumerate(old_texts.values()):
            p = directory / f'old-{index}.patch'; p.write_text(text); old_paths.append(p)
        for index, text in enumerate(new_texts.values()):
            p = directory / f'new-{index}.patch'; p.write_text(text); new_paths.append(p)
        # Reapplying a series may leave most files byte-identical. Keep their
        # timestamps so Ninja/Siso do not rebuild unaffected translation units.
        untouched = {}
        for name in patches.touched_paths([*old_paths, *new_paths]):
            path = src / name
            if path.is_file():
                untouched[name] = (path.read_bytes(), path.stat())
        switched = False
        try:
            if list(recorded['patches'].items()) != list(desired_patches.items()):
                patches.check(src, old_paths, reverse=True)
                patches.invoke(src, old_paths, reverse=True)
                try:
                    patches.check(src, new_paths)
                    patches.invoke(src, new_paths)
                except BaseException:
                    patches.invoke(src, old_paths)
                    raise
                switched = True
            for name in set(recorded['files']) - set(desired_files):
                (src / name).unlink()
            for name, data in updates.items():
                destination = src / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(data)
            updated = {'patches': desired_patches, 'files': desired_files}
            atomic_json(state, updated)
        except BaseException:
            if switched:
                patches.invoke(src, new_paths, reverse=True)
                patches.invoke(src, old_paths)
            for name in set(desired_files) - set(originals):
                (src / name).unlink(missing_ok=True)
            for name, data in originals.items():
                destination = src / name
                if not destination.exists() or destination.read_bytes() != data:
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    destination.write_bytes(data)
            raise
        finally:
            for name, (data, stat) in untouched.items():
                path = src / name
                if path.is_file() and path.read_bytes() == data:
                    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    return updated, list(new_texts.values())
