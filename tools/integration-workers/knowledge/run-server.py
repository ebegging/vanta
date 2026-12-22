"""Start the isolated, authenticated Open WebUI knowledge service."""
from pathlib import Path
import argparse
import json
import os
import sys

parser = argparse.ArgumentParser()
parser.add_argument('--state-root', type=Path)
arguments = parser.parse_args()
root = (arguments.state_root or Path(__file__).resolve().parent).resolve(strict=True)
os.chdir(root)
settings = json.loads((root / 'runtime.json').read_text(encoding='utf-8'))
credentials = json.loads((root / 'credentials' / 'admin.json').read_text(encoding='utf-8'))
for key in list(os.environ):
    if key.startswith(('OPENAI_', 'AZURE_', 'GOOGLE_', 'ANTHROPIC_', 'VANTA_')):
        os.environ.pop(key)
os.environ.update(settings['environment'])
os.environ.update(WEBUI_SECRET_KEY=credentials['sessionSecret'], WEBUI_ADMIN_EMAIL=credentials['email'],
                  WEBUI_ADMIN_PASSWORD=credentials['password'], WEBUI_ADMIN_NAME='Vanta local knowledge')
from urllib.parse import urlsplit
endpoint = urlsplit(settings['environment'].get('WEBUI_URL', 'http://127.0.0.1:18810'))
if endpoint.scheme != 'http' or endpoint.hostname != '127.0.0.1' or endpoint.username or endpoint.password or endpoint.path not in ('', '/') or endpoint.query or endpoint.fragment:
    raise ValueError('Knowledge service must use a plain local HTTP origin')
sys.argv = ['open-webui', 'serve', '--host', '127.0.0.1', '--port', str(endpoint.port or 80)]
from open_webui import app
app()
