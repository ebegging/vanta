"""Independently verify an existing delivery against current eligible source files."""
import hashlib
import json
import os
import pathlib
import stat
import sys
import zipfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from package_secret_scan import scan_archive


def digest(stream):
    value = hashlib.sha256()
    while chunk := stream.read(1024 * 1024):
        value.update(chunk)
    return value.hexdigest()


def version(stream):
    info = os.fstat(stream.fileno())
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def run(spec):
    root = pathlib.Path(spec['root']).resolve(strict=True)
    target = pathlib.Path(spec['archive']).resolve(strict=True)
    expected = spec['files']
    if not expected or not target.is_relative_to(root):
        raise ValueError('No expected source files or archive outside project')
    entries = []
    with open(target, 'rb') as raw:
        before = version(raw)
        with zipfile.ZipFile(raw) as archive:
            names = archive.namelist()
            for info in archive.infolist():
                name = info.filename
                if (not name or name.startswith('/') or '\\' in name or ':' in name
                        or any(p in ('', '.', '..') for p in name.split('/'))
                        or stat.S_ISLNK(info.external_attr >> 16)
                        or name == target.relative_to(root).as_posix()):
                    raise ValueError('Unsafe or self-containing archive member: ' + name)
            if len(set(names)) != len(names) or set(names) != set(expected):
                raise ValueError('Archive membership does not match current eligible project files')
            secret_scan = scan_archive(archive)
            for name in expected:
                source = root.joinpath(*name.split('/'))
                cursor = source
                while cursor != root:
                    if cursor.is_symlink() or getattr(os.path, 'isjunction', lambda _: False)(cursor):
                        raise ValueError('Linked source cannot be verified')
                    cursor = cursor.parent
                with open(source, 'rb') as original:
                    original_version = version(original)
                    info = archive.getinfo(name)
                    if info.file_size != original_version[2]:
                        raise ValueError('Archive member size differs from current source: ' + name)
                    source_hash = digest(original)
                    with archive.open(name) as member:
                        member_hash = digest(member)
                    if source_hash != member_hash or version(original) != original_version:
                        raise ValueError('Archive member differs from current source: ' + name)
                entries.append(dict(file=name, sha256=member_hash, bytes=info.file_size))
        raw.seek(0)
        archive_hash = digest(raw)
        if version(raw) != before:
            raise ValueError('Archive changed during verification')
    return dict(success=True, verified=True, fileCount=len(entries), entries=entries,
                sha256=archive_hash, verification='independent_current_source_members_crc_sha256', secretScan=secret_scan)


if __name__ == '__main__':
    try:
        print(json.dumps(run(json.load(sys.stdin))))
    except Exception as exc:
        print(type(exc).__name__ + ': ' + str(exc), file=sys.stderr)
        sys.exit(1)
