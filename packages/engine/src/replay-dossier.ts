import { CREW, ENDINGS, MODULES } from './data/content.ts';
import { applyCommand, selectGameView } from './engine.ts';
import { createRequisitionedRun } from './requisitions.ts';
import type {
  ContractMedal,
  CrewId,
  GameState,
  MoonContract,
  MoonContractProgress,
  ReplayChamberStaffing,
  ReplayShiftCrewState,
  ReplayShiftSummary,
  RunRecord,
} from './types.ts';

function crewName(crewId: CrewId): string {
  return CREW.find((member) => member.id === crewId)?.name ?? crewId;
}

function moduleName(moduleId: string): string {
  return MODULES.find((module) => module.id === moduleId)?.name ?? moduleId;
}

function snapshotCrew(state: GameState): ReplayShiftCrewState[] {
  return state.crew.map((member) => ({
    id: member.id,
    name: crewName(member.id),
    strain: member.strain,
    loyalty: member.loyalty,
    vowProgress: member.vowProgress,
    scar: member.scar,
    signatureUnlocked: member.signatureUnlocked,
  }));
}

function applyShiftEndSnapshot(entry: ReplayShiftSummary, state: GameState): void {
  entry.integrity = state.integrity;
  entry.maxIntegrity = selectGameView(state).maxIntegrity;
  entry.resources = { ...state.resources };
  entry.heartNotes = state.heartNotes;
  entry.crew = snapshotCrew(state);
}

/**
 * Pure deterministic shift-by-shift reconstruction of a trace-backed RunRecord.
 * Returns null if the record lacks a commandTrace, if replay throws, or if the
 * replayed terminal outcome disagrees with the archived record.
 */
export function summarizeReplayShifts(record: RunRecord): ReplayShiftSummary[] | null {
  if (!record.commandTrace || record.commandTrace.length === 0) return null;
  try {
    let state = createRequisitionedRun({
      seed: record.seed,
      runMode: record.runMode,
      ...(record.startingRelic ? { relicId: record.startingRelic } : {}),
      ...(record.requisitionId ? { requisitionId: record.requisitionId } : {}),
    });

    const shifts: ReplayShiftSummary[] = [];

    for (const command of record.commandTrace) {
      if (command.type === 'resolve_shift') {
        const preView = selectGameView(state);
        const selected = preView.routes.find((route) => route.instanceId === state.selectedRoute);
        if (!selected) return null;

        const staffing: ReplayChamberStaffing[] = preView.modules
          .filter((module) => module.assignedCrew !== null)
          .map((module) => ({
            slot: module.slot,
            moduleId: module.id,
            moduleName: module.name,
            level: module.level,
            crewId: module.assignedCrew!,
            crewName: crewName(module.assignedCrew!),
          }));

        const routeLeader = state.routeLeader;
        const routeLeaderName = routeLeader ? crewName(routeLeader) : null;
        const shiftNumber = state.shift;

        state = applyCommand(state, command).state;
        const postView = selectGameView(state);

        const summary: ReplayShiftSummary = {
          shift: shiftNumber,
          routeId: selected.routeId,
          routeTitle: selected.definition.title,
          routeKind: selected.definition.kind,
          staffing,
          routeLeader,
          routeLeaderName,
          eventTitle: null,
          eventChoiceLabel: null,
          workshopAction: null,
          integrity: state.integrity,
          maxIntegrity: postView.maxIntegrity,
          resources: { ...state.resources },
          heartNotes: state.heartNotes,
          crew: snapshotCrew(state),
          outcomeNote: state.status === 'lost' ? (state.endingText ?? 'Orison went dark.') : null,
        };
        shifts.push(summary);
      } else if (command.type === 'choose_event') {
        const preView = selectGameView(state);
        const activeEvent = preView.activeStoryEvent;
        const choice = activeEvent?.choices[command.choiceIndex];
        const targetShift = shifts.at(-1);

        state = applyCommand(state, command).state;

        if (targetShift && activeEvent && choice) {
          targetShift.eventTitle = activeEvent.title;
          targetShift.eventChoiceLabel = choice.label;
          applyShiftEndSnapshot(targetShift, state);
          if (state.status === 'lost') {
            targetShift.outcomeNote = state.endingText ?? 'Orison went dark.';
          }
        }
      } else if (
        command.type === 'build_module'
        || command.type === 'upgrade_module'
        || command.type === 'repair_citadel'
        || command.type === 'skip_development'
      ) {
        const targetShift = shifts.at(-1);
        let actionLabel: string;
        if (command.type === 'build_module') {
          actionLabel = `Built ${moduleName(command.moduleId)} (Chamber ${command.slot + 1})`;
        } else if (command.type === 'upgrade_module') {
          const existing = state.modules.find((module) => module.slot === command.slot);
          actionLabel = existing
            ? `Upgraded ${moduleName(existing.id)} to Lv ${existing.level + 1}`
            : `Upgraded Chamber ${command.slot + 1}`;
        } else if (command.type === 'repair_citadel') {
          actionLabel = 'Emergency hull repair';
        } else {
          actionLabel = 'Saved alloy';
        }

        state = applyCommand(state, command).state;

        if (targetShift) {
          targetShift.workshopAction = actionLabel;
          applyShiftEndSnapshot(targetShift, state);
        }
      } else if (command.type === 'choose_ending') {
        const targetShift = shifts.at(-1);
        const endingTitle = ENDINGS.find((ending) => ending.id === command.endingId)?.title ?? command.endingId;

        state = applyCommand(state, command).state;

        if (targetShift) {
          targetShift.outcomeNote = endingTitle;
          applyShiftEndSnapshot(targetShift, state);
        }
      } else {
        state = applyCommand(state, command).state;
      }
    }

    if (
      shifts.length === 0
      || state.status !== record.outcome
      || state.shift !== record.shift
      || state.ending !== record.ending
      || state.heartNotes !== record.heartNotes
      || state.integrity !== record.integrity
    ) {
      return null;
    }

    return shifts;
  } catch {
    return null;
  }
}

export const MOON_CONTRACTS: readonly MoonContract[] = [
  {
    id: 'cantor_overture',
    title: 'The Quiet Overture',
    seed: 'CANTOR-OVERTURE-01',
    runMode: 'standard',
    startingRelic: 'vesper_tuning_fork',
    premise: 'Orison enters Vesper already holding the first Heart Note, trading starting lumen for an early resonance lead.',
    targets: { bronze: 2800, silver: 3150, gold: 3425 },
  },
  {
    id: 'redline_claim',
    title: 'The Redline Claim',
    seed: 'VESPER-REDLINE-02',
    runMode: 'standard',
    startingRelic: 'heart_splinter',
    premise: 'A pressurized Heart crystal stocks the foundry with surplus alloy while Tamsin begins shift one already strained.',
    targets: { bronze: 2900, silver: 3200, gold: 3400 },
  },
  {
    id: 'oath_in_the_dark',
    title: 'Oath in the Dark',
    seed: 'BLACK-LATCH-09',
    runMode: 'black_descent',
    startingRelic: 'oathkeepers_latch',
    premise: 'Orison descends light into Black Descent faults, trusting Mara’s salvage latch to hold the hull through shift seven.',
    targets: { bronze: 3500, silver: 4000, gold: 4250 },
  },
];

export function medalForScore(
  contract: MoonContract,
  score: number,
  outcome: 'won' | 'lost' = 'won',
): ContractMedal | null {
  if (outcome !== 'won') return null;
  if (score >= contract.targets.gold) return 'gold';
  if (score >= contract.targets.silver) return 'silver';
  if (score >= contract.targets.bronze) return 'bronze';
  return null;
}

export function evaluateMoonContract(
  contract: MoonContract,
  records: readonly RunRecord[],
): MoonContractProgress {
  const matching = records.filter((record) =>
    record.scoreVersion === 2
    && record.seed === contract.seed
    && record.runMode === contract.runMode
    && record.startingRelic === contract.startingRelic
    && !record.requisitionId,
  );
  if (matching.length === 0) {
    return { contractId: contract.id, attempts: 0, bestScore: null, medal: null };
  }
  const bestScore = Math.max(...matching.map((record) => record.score));
  const wins = matching.filter((record) => record.outcome === 'won');
  const bestWinScore = wins.length > 0 ? Math.max(...wins.map((record) => record.score)) : null;
  return {
    contractId: contract.id,
    attempts: matching.length,
    bestScore,
    medal: bestWinScore !== null ? medalForScore(contract, bestWinScore, 'won') : null,
  };
}
