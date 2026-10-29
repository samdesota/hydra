"""Roll back native preparation until compilation can have changed its outputs."""
import json
import os
from pathlib import Path

from shared_build_state import checkout_identity, read_receipt, receipt_matches
from shared_build_sync import patch_texts


class Preparation:
    def __init__(self, repository, root, local, src, identity):
        self.local, self.src = local, src
        self.keep = False
        self.restore_graph = None
        applied = json.loads((local / 'applied.json').read_text())
        old = patch_texts(repository, root, local, applied['patches'])
        new = patch_texts(repository, root, local, dict(identity['patches']))
        names = set(applied['files']) | set(identity['overlay'])
        for text in [*old.values(), *new.values()]:
            for line in text.splitlines():
                if line.startswith(('+++ b/', '--- a/')):
                    names.add(line[6:].split('\t')[0])
        self.files = {}
        for name in names:
            relative = Path(name)
            if relative.is_absolute() or '..' in relative.parts or name.startswith('"'):
                raise RuntimeError(f'Unsupported native input path: {name}')
            self.capture(src / relative)
        self.capture(local / 'applied.json')
        self.receipt_path = local / 'shared-build/success.json'
        receipt = read_receipt(local)
        # Only a verified receipt may survive rollback; discard legacy/stale ones.
        checkout = checkout_identity(src, applied, old.values())
        self.receipt = (self.receipt_path.read_bytes() if receipt and
                        receipt.get('source', {}).get('upstream') == identity['upstream'] and
                        receipt.get('source', {}).get('args') == identity['args'] and
                        receipt_matches(receipt, receipt.get('source'), checkout, src) else None)
        self.previous_receipt = receipt

    def capture(self, path):
        if path.is_symlink():
            raise RuntimeError(f'Refusing to back up a symlink: {path}')
        self.files[path] = (path.read_bytes(), path.stat()) if path.exists() else None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        if self.keep:
            return
        self.receipt_path.unlink(missing_ok=True)
        for path, saved in self.files.items():
            if saved is None:
                path.unlink(missing_ok=True)
                continue
            data, stat = saved
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.exists() or path.read_bytes() != data:
                path.write_bytes(data)
            os.chmod(path, stat.st_mode)
            os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        # GN may have changed generated inputs and the graph. Regenerate for the
        # restored sources before making the old successful build reusable.
        if self.restore_graph:
            self.restore_graph()
        if self.receipt and receipt_matches(self.previous_receipt,
                self.previous_receipt['source'], self.previous_receipt['checkout'], self.src):
            self.receipt_path.write_bytes(self.receipt)
        print('Restored native inputs after preparation; no compilation was started.', flush=True)
