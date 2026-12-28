"""Create a local source ZIP, verify every member, then publish without overwrite."""
import hashlib
import json
import os
import pathlib
import sys
import zipfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from package_secret_scan import scan_archive


def identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def run(spec):
    root = pathlib.Path(spec['root']).resolve(strict=True)
    destination = pathlib.Path(spec['destination'])
    temporary = pathlib.Path(spec['temporary'])
    if destination.parent != root or temporary.parent != root:
        raise ValueError('Archive output must remain in the project root')
    if destination.exists():
        raise FileExistsError('Archive destination already exists')

    def source(name):
        parts = pathlib.PurePosixPath(name).parts
        if not parts or name.startswith('/') or any(p in ('..', '.') for p in parts):
            raise ValueError('Invalid archive member path')
        current = root
        for part in parts:
            current = current / part
            if current.is_symlink() or getattr(os.path, 'isjunction', lambda _: False)(current):
                raise ValueError('Linked source paths cannot be packaged: ' + name)
        if not current.is_file() or not current.resolve(strict=True).is_relative_to(root):
            raise ValueError('Source must remain a regular project file: ' + name)
        return current

    entries = []
    versions = {}
    try:
        with open(temporary, 'xb') as output:
            with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
                for name in spec['files']:
                    target = source(name)
                    before = target.stat()
                    digest = hashlib.sha256()
                    with open(target, 'rb') as original:
                        opened = os.fstat(original.fileno())
                        # Windows stat(path) and fstat(handle) can expose different
                        # ctime semantics. Compare that field only handle-to-handle.
                        if identity(opened)[:4] != identity(before)[:4]:
                            raise RuntimeError('Source changed before packaging: ' + name)
                        info = zipfile.ZipInfo.from_file(target, name)
                        info.compress_type = zipfile.ZIP_DEFLATED
                        with archive.open(info, 'w', force_zip64=True) as member:
                            while chunk := original.read(1024 * 1024):
                                member.write(chunk)
                                digest.update(chunk)
                        if identity(os.fstat(original.fileno())) != identity(opened):
                            raise RuntimeError('Source changed during packaging: ' + name)
                    versions[name] = identity(opened)
                    entries.append(dict(file=name, bytes=before.st_size, sha256=digest.hexdigest()))
        with zipfile.ZipFile(temporary, 'r') as archive:
            secret_scan = scan_archive(archive)
            if archive.namelist() != spec['files']:
                raise RuntimeError('Archive membership mismatch')
            for entry in entries:
                digest = hashlib.sha256()
                with archive.open(entry['file']) as member:
                    while chunk := member.read(1024 * 1024):
                        digest.update(chunk)
                if digest.hexdigest() != entry['sha256']:
                    raise RuntimeError('Archive content verification failed: ' + entry['file'])
        for name, version in versions.items():
            with open(source(name), 'rb') as current:
                if identity(os.fstat(current.fileno())) != version:
                    raise RuntimeError('Source changed before archive publication: ' + name)
        digest = hashlib.sha256()
        with open(temporary, 'rb') as result:
            while chunk := result.read(1024 * 1024):
                digest.update(chunk)
        # Atomic no-clobber publication, including on Windows/NTFS.
        os.link(temporary, destination)
        return dict(success=True, verified=True, status='completed', fileCount=len(entries),
                    entries=entries, bytes=destination.stat().st_size, sha256=digest.hexdigest(),
                    verification='all_members_crc_and_sha256', secretScan=secret_scan)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        print(json.dumps(run(json.load(sys.stdin))))
    except Exception as exc:
        print(type(exc).__name__ + ': ' + str(exc), file=sys.stderr)
        sys.exit(1)
