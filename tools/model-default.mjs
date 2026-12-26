import {readFile, mkdir, writeFile, rename, unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

function settingError(message, status = 400) {
  return Object.assign(new Error(message), {status});
}

function validModelName(model) {
  return typeof model === 'string' && model.length <= 512 && !/[\s\u0000-\u001f\u007f]/u.test(model);
}

// Tags do not always contain capabilities. Known embedding families can still
// be excluded during synchronous default selection; updates verify /api/show.
export function isLocalDefaultCandidate(model) {
  if (!model || !validModelName(model.name) || !model.name) return false;
  if (model.provider && model.provider !== 'ollama') return false;
  if (model.remote_model || model.remote_host || /(?:^|[-:])cloud$/i.test(model.name)) return false;
  if (/^(?:lmstudio|basalt|strata):/i.test(model.name)) return false;
  const capabilities = model.capabilities;
  if (Array.isArray(capabilities) && capabilities.length) return capabilities.includes('completion');
  const families = [model.details?.family, ...(model.details?.families || [])].filter(value => typeof value === 'string');
  return !/(?:embed|bert|nomic-bert)/i.test([model.name, ...families].join(' '));
}

export function configuredLocalDefault(models, configuredModel) {
  return Array.isArray(models) ? models.find(model => model.name === configuredModel && isLocalDefaultCandidate(model))?.name || '' : '';
}

export async function createModelDefault({home, listModels, showModel, onWarning = () => {}}) {
  const filename = path.join(home, 'data', 'model-default.json');
  let configuredModel = '', writeQueue = Promise.resolve();
  try {
    const saved = JSON.parse(await readFile(filename, 'utf8'));
    if (saved?.schema !== 1 || !validModelName(saved.model)) throw settingError('Invalid model default file.');
    configuredModel = saved.model;
  } catch (error) {
    if (error.code !== 'ENOENT') onWarning('Saved model default could not be loaded; normal model selection remains available.');
  }

  async function save(model) {
    await mkdir(path.dirname(filename), {recursive:true});
    const temporary = filename + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify({schema:1, model}, null, 2) + '\n', {encoding:'utf8', mode:0o600, flag:'wx'});
      // Atomic replacement also tolerates brief Windows scanner sharing locks.
      for (let attempt = 0;; attempt++) {
        try { await rename(temporary, filename); break; }
        catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 10) throw error;
          await new Promise(resolve => setTimeout(resolve, 30 * (attempt + 1)));
        }
      }
      configuredModel = model;
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') onWarning('A model-default temporary file could not be removed.'); });
    }
    return {configuredDefaultModel:configuredModel};
  }

  async function validate(model) {
    if (!validModelName(model)) throw settingError('Choose an exact installed local Ollama model name, or an empty string to clear the default.');
    if (!model) return;
    let inventory;
    try { inventory = await listModels(); }
    catch { throw settingError('Ollama is unavailable; the saved model default was not changed.', 503); }
    const models = Array.isArray(inventory) ? inventory : inventory?.models;
    if (!Array.isArray(models)) throw settingError('Ollama did not return a valid installed model inventory; the saved default was not changed.', 503);
    const installed = models.find(item => item.name === model);
    if (!installed) throw settingError('This exact model is not installed in Ollama. Install it before choosing it as the default.');
    if (!isLocalDefaultCandidate(installed)) throw settingError('The default must be a local Ollama text-generation model, not a cloud, external-provider or embedding-only model.');
    let metadata = installed;
    if (!Array.isArray(installed.capabilities) || !installed.capabilities.length) {
      try { metadata = await showModel?.(model); }
      catch { throw settingError('The model capabilities could not be verified; the saved default was not changed.', 503); }
    }
    if (!metadata || metadata.remote_model || metadata.remote_host) throw settingError('The default must be a verified local Ollama text-generation model.');
    if (!Array.isArray(metadata.capabilities) || !metadata.capabilities.length) throw settingError('Ollama did not report this model’s capabilities; the saved default was not changed.', 503);
    if (!metadata.capabilities.includes('completion')) throw settingError('This model does not support text generation and cannot be the chat default.');
  }

  return {
    get configuredModel() { return configuredModel; },
    select(models) { return configuredLocalDefault(models, configuredModel); },
    set(model, options = {}) {
      const pending = writeQueue.catch(() => {}).then(async () => {
        if (Object.hasOwn(options, 'expectedCurrentModel')) {
          const expected = options.expectedCurrentModel === null ? '' : options.expectedCurrentModel;
          if (!validModelName(expected)) throw settingError('expectedCurrentModel must be the exact previous default or null.');
          if (expected !== configuredModel) throw settingError('The default model changed during comparison; the newer selection was preserved.', 409);
        }
        await validate(model);
        return save(model);
      });
      writeQueue = pending;
      return pending;
    }
  };
}
