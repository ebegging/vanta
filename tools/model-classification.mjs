// Ollama cloud markers describe a model suffix or a bounded tag token, not an
// arbitrary substring or repository namespace (e.g. cloud-lab/local:latest).
function cloudName(value) {
  if (typeof value !== 'string') return false;
  const leaf = value.trim().split('/').at(-1);
  const separator = leaf.indexOf(':');
  const name = separator < 0 ? leaf : leaf.slice(0, separator);
  const tag = separator < 0 ? '' : leaf.slice(separator + 1);
  return /(?:^|[-_.])cloud$/i.test(name) || /(?:^|[-_.])cloud(?:$|[-_.])/i.test(tag);
}

export function isOllamaCloudModel(model) {
  if (typeof model === 'string') return cloudName(model);
  if (!model || typeof model !== 'object' || Array.isArray(model)) return false;
  return Boolean(model.remote_host || model.remote_model || model.details?.remote_host || model.details?.remote_model || model.provider === 'ollama-cloud')
    || cloudName(model.name) || cloudName(model.model);
}
