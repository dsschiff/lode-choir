import { applyCommand, createRun } from './engine.ts';
import type {
  Command,
  CreateRunOptions,
  EchoRequisitionDefinition,
  EchoRequisitionId,
  GameState,
  LegacyState,
} from './types.ts';

export const REQUISITION_FLAG_PREFIX = 'requisition:';

export const ECHO_REQUISITIONS: readonly EchoRequisitionDefinition[] = [
  {
    id: 'sounding_lead',
    name: 'Sounding Lead',
    cost: 2,
    description: 'Weighted survey line dropped ahead of Orison’s legs before shift one.',
    startingEffect: 'Reveal all shift-one mission faults and start with +1 lumen.',
    summaryTag: 'SHIFT-1 FAULTS · +1 LUM',
  },
  {
    id: 'sealed_rations',
    name: 'Sealed Iron Rations',
    cost: 3,
    description: 'Soldered supply tins welded beside the Heart Engine pantry.',
    startingEffect: 'Start with +2 provisions.',
    summaryTag: '+2 PRO',
  },
  {
    id: 'primed_heart',
    name: 'Primed Heart Core',
    cost: 4,
    description: 'Pre-warmed growth trays bolted into Orison’s central chamber before launch.',
    startingEffect: 'Start with the Heart Engine at level 2.',
    summaryTag: 'HEART LV 2',
  },
] as const;

const REQUISITION_MAP = new Map<EchoRequisitionId, EchoRequisitionDefinition>(
  ECHO_REQUISITIONS.map((item) => [item.id, item]),
);

export function normalizeEchoRequisitionId(value: unknown): EchoRequisitionId | null {
  if (typeof value !== 'string') return null;
  return REQUISITION_MAP.has(value as EchoRequisitionId) ? (value as EchoRequisitionId) : null;
}

export function getEchoRequisition(
  id: EchoRequisitionId | string | null | undefined,
): EchoRequisitionDefinition | null {
  const normalized = normalizeEchoRequisitionId(id);
  return normalized ? REQUISITION_MAP.get(normalized) ?? null : null;
}

export function echoShardsForRun(run: Pick<GameState, 'heartNotes'>): number {
  return Math.max(1, run.heartNotes);
}

export function getRunRequisition(state: Pick<GameState, 'storyFlags'>): EchoRequisitionId | null {
  for (const flag of state.storyFlags) {
    if (!flag.startsWith(REQUISITION_FLAG_PREFIX)) continue;
    const id = normalizeEchoRequisitionId(flag.slice(REQUISITION_FLAG_PREFIX.length));
    if (id) return id;
  }
  return null;
}

export function canAffordRequisition(
  legacy: Pick<LegacyState, 'echoShards'>,
  requisitionId: EchoRequisitionId | null,
): boolean {
  if (requisitionId === null) return true;
  const definition = getEchoRequisition(requisitionId);
  return Boolean(definition && legacy.echoShards >= definition.cost);
}

export function spendEchoShardsForRequisition(
  legacy: LegacyState,
  requisitionId: EchoRequisitionId,
): LegacyState {
  const definition = getEchoRequisition(requisitionId);
  if (!definition) throw new Error(`Unknown requisition: ${String(requisitionId)}`);
  if (legacy.echoShards < definition.cost) {
    throw new Error(`Not enough Echo Shards for ${definition.name} (needs ${definition.cost}, have ${legacy.echoShards}).`);
  }
  const next = structuredClone(legacy);
  next.echoShards = Math.max(0, next.echoShards - definition.cost);
  return next;
}

export function refundEchoShardsForRequisition(
  legacy: LegacyState,
  requisitionId: EchoRequisitionId,
): LegacyState {
  const definition = getEchoRequisition(requisitionId);
  if (!definition) throw new Error(`Unknown requisition: ${String(requisitionId)}`);
  const next = structuredClone(legacy);
  next.echoShards += definition.cost;
  return next;
}

export function applyEchoRequisition(
  input: GameState,
  requisitionId: EchoRequisitionId | null | undefined,
): GameState {
  const state = structuredClone(input);
  if (!requisitionId) return state;
  const definition = getEchoRequisition(requisitionId);
  if (!definition) throw new Error(`Unknown requisition: ${String(requisitionId)}`);
  if (state.shift !== 1 || state.commandTrace.length > 0 || getRunRequisition(state) !== null) {
    throw new Error('Echo requisitions can only be applied once before shift one begins.');
  }

  if (definition.id === 'sounding_lead') {
    for (const offer of state.routeOffers) {
      offer.chartedRevealed = true;
      offer.revealed = true;
    }
    state.resources.lumen += 1;
  } else if (definition.id === 'sealed_rations') {
    state.resources.provisions += 2;
  } else if (definition.id === 'primed_heart') {
    const heart = state.modules.find((module) => module.id === 'heart_engine');
    if (heart && heart.level < 2) heart.level = 2;
  }

  state.storyFlags.push(`${REQUISITION_FLAG_PREFIX}${definition.id}`);
  state.logSeq += 1;
  state.log.push({
    seq: state.logSeq,
    shift: state.shift,
    kind: 'system',
    text: `Warrant drawn: ${definition.name} (${definition.cost} Echo Shards). ${definition.startingEffect}`,
  });
  if (state.log.length > 80) state.log.splice(0, state.log.length - 80);
  return state;
}

export interface CreateRequisitionedRunOptions extends CreateRunOptions {
  requisitionId?: EchoRequisitionId | null;
}

export function createRequisitionedRun(options: CreateRequisitionedRunOptions | string): GameState {
  if (typeof options === 'string') return createRun(options);
  const { requisitionId, ...runOptions } = options;
  return applyEchoRequisition(createRun(runOptions), requisitionId);
}

export function replayWithRequisition(
  options: CreateRequisitionedRunOptions | string,
  commands: readonly Command[],
): GameState {
  let state = createRequisitionedRun(options);
  for (const command of commands) state = applyCommand(state, command).state;
  return state;
}
