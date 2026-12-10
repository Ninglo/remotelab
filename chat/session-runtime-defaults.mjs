import { join } from 'node:path';
import { CONFIG_DIR } from '../lib/config.mjs';
import { readRecord } from '../lib/durable-records.mjs';
import { findRuntimeModelChoice, normalizeRuntimeProfile } from '../lib/runtime-profile.mjs';
import { getModelsForTool } from './models.mjs';

const file = join(CONFIG_DIR, 'session-runtime-defaults.json');

// Creation snapshots the selected profile. Re-read on each new Session so
// changing the instance policy does not require a service restart.
export async function readSessionRuntimeDefault(personId) {
  const value = await readRecord(file);
  if (value === null) return null;
  if (value.version !== 1 || (value.people !== undefined
    && (!value.people || typeof value.people !== 'object' || Array.isArray(value.people)))) {
    throw new Error('Invalid Session runtime defaults configuration');
  }
  const people = value.people || {};
  const configured = personId && Object.hasOwn(people, personId) ? people[personId] : value.default;
  if (configured === undefined) return null;
  const profile = normalizeRuntimeProfile(configured);
  const catalog = await getModelsForTool(profile.tool);
  const choice = findRuntimeModelChoice(catalog, profile.model);
  const reasoning = choice?.entry.reasoning;
  if (!choice || choice.variantEffort || (reasoning?.kind === 'enum'
    ? !reasoning.levels.includes(profile.effort)
    : profile.effort || configured.effort)) {
    throw new Error('The configured Session model or effort is unavailable');
  }
  return profile;
}
