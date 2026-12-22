"""Trusted, read-only ZIP directory inventory. Never opens member payloads."""
import hashlib
import json
import os
import stat
import struct
import sys
import zipfile
import zlib

# PKWARE APPNOTE 4.3: inspect directory records only, never ZipFile.infolist(),
# which allocates the complete directory before pagination can take effect.
END = struct.Struct('<4s4H2IH')
LOCATOR = struct.Struct('<4sIQI')
END64 = struct.Struct('<4sQ2H2I4Q')
CENTRAL = struct.Struct('<4s6H3I5H2I')


class UnsupportedArchive(Exception):
    pass


def invalid(message):
    raise zipfile.BadZipFile(message)


def read_exact(source, size, boundary):
    if size < 0 or source.tell() + size > boundary:
        invalid('Directory record crosses its declared boundary')
    value = source.read(size)
    if len(value) != size:
        invalid('Truncated directory record')
    return value


def directory(source, filesize):
    """Locate classic/ZIP64 directory bounds using small fixed-size reads."""
    if filesize < END.size:
        invalid('Missing end record')
    source.seek(filesize - END.size)
    tail = read_exact(source, END.size, filesize)
    end_at = filesize - END.size
    if tail[:4] != b'PK\x05\x06' or tail[-2:] != b'\0\0':
        start = max(0, filesize - END.size - 65535)
        source.seek(start)
        tail = read_exact(source, filesize - start, filesize)
        index = len(tail)
        while True:
            index = tail.rfind(b'PK\x05\x06', 0, index)
            if index < 0:
                invalid('Missing or truncated end record')
            if index + END.size <= len(tail):
                comment_size = struct.unpack_from('<H', tail, index + 20)[0]
                if index + END.size + comment_size == len(tail):
                    end_at = start + index
                    tail = tail[index:index + END.size]
                    break
    end = END.unpack(tail)
    disk, directory_disk, disk_count, count, size, offset = end[1:7]
    footer_at = end_at
    base = None
    if end_at >= LOCATOR.size:
        locator_at = end_at - LOCATOR.size
        source.seek(locator_at)
        locator = LOCATOR.unpack(read_exact(source, LOCATOR.size, end_at))
        if locator[0] == b'PK\x06\x07':
            if locator[1] != 0 or locator[3] != 1:
                raise UnsupportedArchive('Multi-disk ZIP archives require all volumes')
            relative = locator[2]
            candidates = [relative, locator_at - END64.size]
            record = None
            for position in dict.fromkeys(candidates):
                if position < 0 or position + END64.size > locator_at:
                    continue
                source.seek(position)
                candidate = END64.unpack(read_exact(source, END64.size, locator_at))
                if candidate[0] == b'PK\x06\x06' and candidate[1] >= 44 and position + 12 + candidate[1] == locator_at:
                    record, footer_at = candidate, position
                    break
            if record is None:
                invalid('Missing or inconsistent ZIP64 end record')
            base = footer_at - relative  # Supports prepended self-extractor data.
            if base < 0:
                invalid('Invalid ZIP64 locator offset')
            values = record[4:10]
            for classic, extended, sentinel in zip(end[1:7], values, (65535, 65535, 65535, 65535, 0xffffffff, 0xffffffff)):
                if classic not in (sentinel, extended):
                    invalid('Classic and ZIP64 end records disagree')
            disk, directory_disk, disk_count, count, size, offset = values
    # A classic archive may contain exactly 65535 records without ZIP64.
    # The all-ones value alone is not proof of a missing ZIP64 locator:
    # validate the entire declared span and record count below instead.
    if disk != 0 or directory_disk != 0 or disk_count != count:
        raise UnsupportedArchive('Multi-disk ZIP archives require all volumes')
    if base is None:
        base = footer_at - size - offset
    start = offset + base
    if base < 0 or start < 0 or start + size != footer_at or count > size // CENTRAL.size:
        invalid('Invalid central directory span or entry count')
    return start, footer_at, count, base


def record_metadata(source, boundary, base, directory_start):
    fields = CENTRAL.unpack(read_exact(source, CENTRAL.size, boundary))
    if fields[0] != b'PK\x01\x02':
        invalid('Invalid central directory signature')
    flags, method, crc, compressed, length = fields[3], fields[4], fields[7], fields[8], fields[9]
    name_size, extra_size, comment_size, disk, offset = fields[10], fields[11], fields[12], fields[13], fields[16]
    if source.tell() + name_size + extra_size + comment_size > boundary:
        invalid('Truncated variable directory fields')
    raw_name = read_exact(source, name_size, boundary)
    extra = read_exact(source, extra_size, boundary)
    read_exact(source, comment_size, boundary)
    name = raw_name.decode('utf-8' if flags & 0x800 else 'cp437')
    needed = [length == 0xffffffff, compressed == 0xffffffff, offset == 0xffffffff, disk == 65535]
    extended_values = [length, compressed, offset, disk]
    has_extra64 = False
    position = 0
    while position < len(extra):
        if position + 4 > len(extra):
            invalid('Truncated extra-field header')
        kind, size = struct.unpack_from('<HH', extra, position)
        position += 4
        if position + size > len(extra):
            invalid('Truncated extra field')
        data = extra[position:position + size]
        position += size
        if kind == 1:
            if has_extra64:
                invalid('Duplicate ZIP64 extra field')
            has_extra64 = True
            index = 0
            for slot, required in enumerate(needed):
                if required:
                    width = 4 if slot == 3 else 8
                    if index + width > len(data):
                        invalid('Missing ZIP64 extended value')
                    extended_values[slot] = int.from_bytes(data[index:index + width], 'little')
                    index += width
        elif kind == 0x7075:
            if len(data) < 5:
                invalid('Truncated Unicode path extra field')
            if data[0] == 1 and int.from_bytes(data[1:5], 'little') == zlib.crc32(raw_name):
                unicode_name = data[5:].decode('utf-8')
                if unicode_name:
                    name = unicode_name
    if any(needed) and not has_extra64:
        invalid('Missing ZIP64 extra field')
    length, compressed, offset, disk = extended_values
    offset += base
    if disk != 0:
        raise UnsupportedArchive('Multi-disk member metadata is not supported')
    if not name or '\0' in name or offset < base or offset + 30 + compressed > directory_start:
        invalid('Invalid member name or local-header bounds')
    return name, compressed, length, method, flags, crc, offset


def scan(source, filesize, spec):
    start, boundary, count, base = directory(source, filesize)
    source.seek(start)
    prefix, exact_entry = spec['prefix'], spec.get('exactEntry')
    offset, limit = spec['offset'], spec['limit']
    entries, matches, encrypted = [], 0, 0
    markers = dict(androidManifest=False, dexFiles=0, compiledResources=False, assets=False, nativeLibraries=False)
    for _ in range(count):
        name, compressed, length, method, flags, crc, header = record_metadata(source, boundary, base, start)
        encrypted += bool(flags & 1)
        markers['androidManifest'] |= name == 'AndroidManifest.xml'
        markers['compiledResources'] |= name == 'resources.arsc'
        markers['dexFiles'] += name.startswith('classes') and name.endswith('.dex')
        markers['assets'] |= name.startswith('assets/')
        markers['nativeLibraries'] |= name.startswith('lib/')
        if (name == exact_entry if exact_entry is not None else name.startswith(prefix)):
            if offset <= matches < offset + limit:
                entry = dict(name=name[:2048], nameTruncated=len(name) > 2048,
                             kind='directory' if name.endswith('/') else 'file',
                             compressedBytes=compressed, bytes=length, compressionMethod=method,
                             encrypted=bool(flags & 1), crc32=f'{crc:08x}', headerOffset=header)
                if len(name) > 2048:
                    entry['fullNameSha256'] = hashlib.sha256(name.encode('utf-8')).hexdigest()
                entries.append(entry)
            matches += 1
    if source.tell() < boundary:
        # The optional directory digital-signature record is metadata too.
        signature = read_exact(source, 6, boundary)
        if signature[:4] != b'PK\x05\x05':
            invalid('Unexpected records after the declared directory entries')
        read_exact(source, int.from_bytes(signature[4:], 'little'), boundary)
    if source.tell() != boundary:
        invalid('Central directory size does not match its records')
    next_offset = offset + len(entries)
    result = dict(success=True, status='inspected', metadataOnly=True, inventoryOnly=True,
                  format='apk-archive-candidate' if markers['androidManifest'] else 'zip', packageVerified=False,
                  entries=entries, totalEntries=count, matchedEntries=matches, prefix=prefix, offset=offset, limit=limit,
                  hasMore=next_offset < matches, nextOffset=next_offset if next_offset < matches else None,
                  encryptedEntries=encrypted, packageMarkers=markers, markerCountBasis='directory_entries',
                  metadataScan='streaming', directoryMetadataBytes=boundary-start,
                  memberPayloadsOpened=False, memberPayloadsDecoded=False, extracted=False,
                  message='Archive inventory only. Entry paths are inside the archive, not extracted filesystem paths. No member payload was opened or decoded, and no live service data was requested; package markers do not verify the app or its behavior.')
    if exact_entry is not None:
        result.update(entry=exact_entry, exists=matches > 0, unique=matches == 1,
                      locationKind=('missing_archive_entry' if matches == 0 else 'archive_entry' if matches == 1 else 'ambiguous_archive_entry'))
        if matches == 0:
            result['message'] = 'The exact case-sensitive entry name is absent from this archive directory. No archive contents were read and no filesystem path was created.'
        elif matches == 1:
            result['message'] = 'One exact case-sensitive archive member was found. This is virtual entry metadata, not a file on disk. No member payload was read or decoded, and no live data was requested.'
        else:
            result['code'] = 'LOCAL_ARCHIVE_ENTRY_AMBIGUOUS'
            result['message'] = 'Multiple archive members have this exact name. The lookup is ambiguous; no member was chosen and no payload was read or decoded. Returned records are metadata only.'
    return result


def error(code, message):
    return dict(success=False, recoverable=True, status="needs_context", code=code,
                message=message, metadataOnly=True, written=False)


def same(a, b):
    return (a.st_dev, a.st_ino, a.st_size, a.st_mtime_ns, a.st_ctime_ns) == (
        b.st_dev, b.st_ino, b.st_size, b.st_mtime_ns, b.st_ctime_ns)


def inventory(spec):
    filename = spec["path"]
    canonical = os.path.normcase(os.path.realpath(filename))
    if canonical != os.path.normcase(os.path.abspath(filename)):
        return error("LOCAL_INSPECTION_CHANGED", "The original path changed before archive inspection.")
    expected = spec["expected"]
    with open(filename, "rb") as source:
        before = os.fstat(source.fileno())
        if not stat.S_ISREG(before.st_mode) or any(str(value) != expected[key] for key, value in (
                ("ino", before.st_ino), ("size", before.st_size), ("mtimeNs", before.st_mtime_ns))):
            return error("LOCAL_INSPECTION_CHANGED", "The original changed before archive inspection.")
        try:
            result = scan(source, before.st_size, spec)
        except (zipfile.BadZipFile, UnicodeError, struct.error):
            result = error("LOCAL_ARCHIVE_INVALID", "This file does not contain a readable ZIP directory, or its directory is corrupt. No entries were extracted.")
        except UnsupportedArchive:
            result = error("LOCAL_ARCHIVE_UNSUPPORTED", "This directory spans multiple ZIP volumes. Select a complete single-volume archive; no partial inventory or extracted contents were returned.")
        after = os.fstat(source.fileno())
        # On Windows, some Python versions expose different ctime semantics
        # through stat(path) and fstat(handle). Compare two handles so the
        # complete identity/change-time check remains like-for-like.
        with open(filename, "rb") as named_source:
            named = os.fstat(named_source.fileno())
        if not same(before, after) or not same(before, named) or canonical != os.path.normcase(os.path.realpath(filename)):
            return error("LOCAL_INSPECTION_CHANGED", "The original changed during archive inspection. No stale metadata was returned.")
        return result


def main():
    try:
        spec = json.loads(sys.argv[1])
        if not isinstance(spec, dict) or not isinstance(spec.get("path"), str) or not os.path.isabs(spec["path"]):
            raise ValueError()
        if not isinstance(spec.get("prefix"), str) or len(spec["prefix"]) > 2048 or any(ord(ch) < 32 for ch in spec["prefix"]):
            raise ValueError()
        if type(spec.get("offset")) is not int or spec["offset"] < 0 or type(spec.get("limit")) is not int or not 1 <= spec["limit"] <= 1000:
            raise ValueError()
        if "exactEntry" in spec:
            entry = spec["exactEntry"]
            if not isinstance(entry, str) or not 1 <= len(entry) <= 2048 or any(ord(ch) < 32 or ord(ch) == 127 for ch in entry):
                raise ValueError()
            if spec["prefix"] != "" or spec["offset"] != 0 or spec["limit"] != 2:
                raise ValueError()
        result = inventory(spec)
    except (ValueError, KeyError, IndexError, TypeError):
        result = error("LOCAL_ARCHIVE_INPUT", "The archive inventory request is invalid.")
    except OSError:
        result = error("LOCAL_ARCHIVE_UNAVAILABLE", "The original archive is unavailable or changed. Select it again.")
    except Exception:
        result = error("LOCAL_ARCHIVE_FAILED", "The ZIP metadata could not be inspected. No entries were extracted.")
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()
