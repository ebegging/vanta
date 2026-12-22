"""Start the isolated, authenticated Open WebUI knowledge service."""
from pathlib import Path
import json
import os
import sys

root = Path(__file__).resolve().parent
os.chdir(root)
settings = json.loads((root / 'runtime.json').read_text(encoding='utf-8'))
credentials = json.loads((root / 'credentials' / 'admin.json').read_text(encoding='utf-8'))
for key in list(os.environ):
    if key.startswith(('OPENAI_', 'AZURE_', 'GOOGLE_', 'ANTHROPIC_', 'VANTA_')):
        os.environ.pop(key)
os.environ.update(settings['environment'])
os.environ.update(WEBUI_SECRET_KEY=credentials['sessionSecret'], WEBUI_ADMIN_EMAIL=credentials['email'],
                  WEBUI_ADMIN_PASSWORD=credentials['password'], WEBUI_ADMIN_NAME='Vanta local knowledge')
sys.argv = ['open-webui', 'serve', '--host', '127.0.0.1', '--port', '18810']
from open_webui import app
app()
