"""Streaming package-content checks. Findings never contain matched values."""
import re

RULES = [
    ('private_key', re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----')),
    ('provider_token', re.compile(r'\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b')),
    ('credential_assignment', re.compile(r'''(?i)["']?(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|auth[_-]?token)["']?\s*[:=]\s*["']([A-Za-z0-9/+_=.-]{16,})["']''')),
]
SCOPE = 'All member bytes scanned for private-key headers, known token prefixes and credential assignments, including NUL-separated text. No claim that every possible secret is detectable.'


def scan(stream, name):
    tail = b''
    findings = set()
    while True:
        chunk = stream.read(1024 * 1024)
        if not chunk:
            break
        block = tail + chunk
        for text in (block.decode('latin1'), block.replace(b'\x00', b'').decode('latin1')):
            for rule, pattern in RULES:
                for match in pattern.finditer(text):
                    if rule == 'credential_assignment':
                        value = match.group(1)
                        if re.search(r'(?i)(?:example|placeholder|your[_-]|replace[_-]|changeme|redacted)', value) or not (re.search('[a-zA-Z]', value) and re.search('[0-9]', value)):
                            continue
                    findings.add(rule)
        tail = block[-16384:]
    return [dict(file=name, rule=rule) for rule in sorted(findings)]


def scan_archive(archive):
    findings = []
    for info in archive.infolist():
        if not info.is_dir():
            with archive.open(info) as member:
                findings.extend(scan(member, info.filename))
    if findings:
        # Metadata only: no secret excerpts or raw matched values in logs.
        import json
        raise ValueError('PACKAGE_SECRET_CONTENT: ' + json.dumps(dict(findings=findings, scope=SCOPE)))
    return dict(status='passed', scannedMembers=len(archive.infolist()), scope=SCOPE)
