"""Create local credentials and a reviewable launch manifest; never print secrets."""
from __future__ import annotations

import argparse
import hashlib
from datetime import datetime, timedelta, timezone
import ipaddress
import json
from pathlib import Path
import secrets
import subprocess
import zipfile

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

ROOT = Path(__file__).resolve().parent
PINNED_COMMIT = "1bcba6019da8d70424b801c494d4e33d4993fc68"
PINNED_ARCHIVE_SHA256 = "f386a4ef5ebd5c9758ce222a203132eb91a0acc484ee8d39645f5baac3b8f46a"


def main() -> None:
    global ROOT
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--state-root")
    parser.add_argument("--archive")
    parser.add_argument("--base-port", type=int, default=18800)
    args = parser.parse_args()
    if not 1024 <= args.base_port <= 65533:
        raise ValueError("NOCA requires three consecutive ports between 1024 and 65535")
    browser = Path(args.browser).resolve(strict=True)
    source = Path(args.source).resolve(strict=True)
    if args.state_root:
        ROOT = Path(args.state_root).resolve(strict=True)
    if args.archive:
        archive = Path(args.archive).resolve(strict=True)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != PINNED_ARCHIVE_SHA256:
            raise RuntimeError("NOCA archive checksum differs from the reviewed release")
        prefix = "NOCA-" + PINNED_COMMIT + "/"
        with zipfile.ZipFile(archive) as bundle:
            for entry in bundle.infolist():
                if not entry.filename.startswith(prefix):
                    raise RuntimeError("Unexpected NOCA archive root")
                relative = entry.filename[len(prefix):]
                if not relative or entry.is_dir():
                    continue
                destination = (source / relative).resolve(strict=True)
                if not destination.is_relative_to(source) or destination.read_bytes() != bundle.read(entry):
                    raise RuntimeError("Extracted NOCA source differs from its reviewed archive")
        actual = PINNED_COMMIT
    else:
        actual = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip()
    if actual != PINNED_COMMIT:
        raise RuntimeError("NOCA source revision differs from the reviewed pinned commit")

    credentials = ROOT / "credentials"
    if not credentials.is_dir():
        raise RuntimeError("Create credentials directory with private Windows ACL before initialization")
    cert_file, key_file, token_file = [credentials / name for name in
                                     ("server-cert.pem", "server-key.pem", "service-auth-token")]
    if cert_file.exists() != key_file.exists():
        raise RuntimeError("TLS credential pair is incomplete; repair explicitly")
    if not cert_file.exists():
        key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Vanta local NOCA")])
        now = datetime.now(timezone.utc)
        certificate = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
                       .public_key(key.public_key()).serial_number(x509.random_serial_number())
                       .not_valid_before(now - timedelta(minutes=5))
                       .not_valid_after(now + timedelta(days=365))
                       .add_extension(x509.SubjectAlternativeName([
                           x509.DNSName("localhost"),
                           x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
                       .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
                       .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
                       .sign(key, hashes.SHA256()))
        key_file.write_bytes(key.private_bytes(serialization.Encoding.PEM,
                                              serialization.PrivateFormat.PKCS8,
                                              serialization.NoEncryption()))
        cert_file.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    if not token_file.exists():
        token_file.write_text(secrets.token_urlsafe(48) + "\n", encoding="ascii")

    for folder in ("logs", "temp", "browser/profile", "browser/downloads",
                   "cache", "config/browser-use", "pycache"):
        (ROOT / folder).mkdir(parents=True, exist_ok=True)
    environment = {
        "NOCA_SERVICE_AUTH_TOKEN_FILE": str(token_file),
        "NOCA_SERVICE_TLS_CERT_FILE": str(cert_file),
        "NOCA_SERVICE_TLS_KEY_FILE": str(key_file),
        "NOCA_SERVICE_TLS_CA_FILE": str(cert_file),
        "NOCA_SERVICE_AUTH_PUBLIC_DOCS": "false",
        "NOCA_LOG_DIR": str(ROOT / "logs"),
        "NOCA_BROWSER_ROOT": str(ROOT / "browser"),
        "BROWSER_EXECUTABLE_PATH": str(browser),
        "BROWSER_USER_DATA_DIR": str(ROOT / "browser/profile"),
        "BROWSER_DOWNLOADS_PATH": str(ROOT / "browser/downloads"),
        "BROWSER_USE_CONFIG_DIR": str(ROOT / "config/browser-use"),
        "BROWSER_HEADLESS": "true", "BROWSER_DISABLE_SECURITY": "false",
        "BROWSER_BYPASS_CSP": "false", "BROWSER_KEEP_ALIVE": "false",
        "ANONYMIZED_TELEMETRY": "false", "BROWSER_USE_CLOUD_SYNC": "false",
        "IN_DOCKER": "false", "MAX_SESSIONS": "1",
        "XDG_CONFIG_HOME": str(ROOT / "config"), "XDG_CACHE_HOME": str(ROOT / "cache"),
        "TEMP": str(ROOT / "temp"), "TMP": str(ROOT / "temp"),
        "PYTHONPYCACHEPREFIX": str(ROOT / "pycache"), "PYTHONDONTWRITEBYTECODE": "1",
        "TERMINAL_WORKING_DIRECTORY": str(ROOT), "TERMINAL_ENCODING": "utf-8",
        "COMPUTER_INTERACTION_HIDE_CONSOLE": "true",
        "BROWSER_USE_HIDE_CONSOLE": "true", "TERMINAL_USE_HIDE_CONSOLE": "true",
    }
    runtime = {"version": 1, "sourceRoot": str(source), "sourceCommit": actual,
               "environment": environment}
    (ROOT / "runtime.json").write_text(json.dumps(runtime, indent=2) + "\n", encoding="utf-8")
    client = {"version": 1, "enabled": True, "sourceRoot": str(source), "sourceCommit": actual,
              "pythonPath": str(ROOT / "venv/Scripts/python.exe"), "cwd": str(ROOT),
              "tls": {"caFile": str(cert_file), "certFile": str(cert_file), "keyFile": str(key_file)},
              "auth": {"tokenFile": str(token_file)},
              "controllers": {name: {"path": str(ROOT / "run-controller.py"), "args": [name], "port": port}
                              for name, port in (("computer",args.base_port), ("browser",args.base_port+1), ("terminal",args.base_port+2))}}
    (ROOT / "noca.config.json").write_text(json.dumps(client, indent=2) + "\n", encoding="utf-8")
    print("NOCA runtime manifest and private credentials are ready; no controllers started.")


if __name__ == "__main__":
    main()
