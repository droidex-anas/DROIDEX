import type { ModelInfo } from '@droidex/protocol';

/** Ids and names as a model is spoken about: "GLM-5.3 Flash" is `custom:glm-5.3-flash`. */
export function modelAnswersTo(model: ModelInfo, wanted: string): boolean {
  const key = modelKey(wanted);
  return [model.id, model.alias, model.displayName].some((name) => name && modelKey(name) === key);
}

/** What two spellings of one name share. */
function modelKey(value: string): string {
  return value
    .replace(/^custom:/, '')
    .replace(/\[.*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}
