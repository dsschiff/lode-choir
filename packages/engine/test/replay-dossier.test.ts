import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENDINGS,
  MAX_ARCHIVED_COMMAND_TRACE,
  MOON_CONTRACTS,
  RELICS,
  createLegacyState,
  createRun,
  deserializeLegacy,
  evaluateMoonContract,
  medalForScore,
  recordLegacyRun,
  scoreRun,
  serializeLegacy,
  summarizeReplayShifts,
  type Command,
  type ReplayShiftSummary,
  type RunRecord,
} from '../src/index.ts';
import { playRun, type PolicyName } from './helpers.ts';

test('recordLegacyRun persists bounded commandTrace and survives legacy & backup round-trip', () => {
  const run = playRun(createRun({ seed: 'CANTOR-OVERTURE-01', relicId: 'vesper_tuning_fork' }), 'conservative', true, true);
  assert.equal(run.status, 'won');
  assert.ok(run.commandTrace.length > 0 && run.commandTrace.length <= MAX_ARCHIVED_COMMAND_TRACE);

  const legacy = recordLegacyRun(createLegacyState(), run);
  const archived = legacy.records[0]!;
  assert.deepEqual(archived.commandTrace, run.commandTrace);

  // Round-trip through serializeLegacy / deserializeLegacy
  const roundTripped = deserializeLegacy(serializeLegacy(legacy));
  assert.deepEqual(roundTripped, legacy);
  assert.deepEqual(roundTripped.records[0]!.commandTrace, run.commandTrace);

  // Round-trip through a portable backup JSON payload shape
  const portableBackup = JSON.stringify({
    game: 'lode-choir-backup',
    version: 1,
    autosave: null,
    legacy: serializeLegacy(legacy),
    settings: { muted: false, highContrast: false, reducedMotion: false, volume: 0.7 },
  });
  const parsedBackup = JSON.parse(portableBackup) as { legacy: string };
  assert.deepEqual(deserializeLegacy(parsedBackup.legacy), legacy);

  // Oversized commandTrace is safely omitted rather than truncating mid-run
  const oversized = structuredClone(run);
  oversized.commandTrace = Array.from({ length: MAX_ARCHIVED_COMMAND_TRACE + 1 }, () => ({ type: 'skip_development' } as Command));
  const afterOversized = recordLegacyRun(createLegacyState(), oversized);
  assert.equal(afterOversized.records[0]!.commandTrace, undefined);

  // Corrupted commandTrace entries are dropped safely without discarding the RunRecord
  const corruptedPayload = JSON.parse(serializeLegacy(legacy)) as { legacy: { records: Array<Record<string, unknown>> } };
  corruptedPayload.legacy.records[0]!.commandTrace = [{ type: 'illegal_opcode' }];
  const recovered = deserializeLegacy(JSON.stringify(corruptedPayload));
  assert.equal(recovered.records.length, 1);
  assert.equal(recovered.records[0]!.seed, run.seed);
  assert.equal(recovered.records[0]!.commandTrace, undefined);
});

test('legacy v1-v4 saves without commandTrace migrate cleanly and summarizeReplayShifts returns null', () => {
  for (const version of [1, 2, 3, 4] as const) {
    const legacyJson = JSON.stringify({
      version,
      runsCompleted: 1,
      echoShards: 3,
      endings: ['harmonize'],
      lore: ['orison_manifest'],
      relics: ['vesper_tuning_fork'],
      records: [
        {
          seed: `OLD-V${version}`,
          runMode: 'standard',
          outcome: 'won',
          ending: 'harmonize',
          shift: 7,
          heartNotes: 3,
          integrity: 8,
          startingRelic: null,
          scoreVersion: version >= 4 ? 2 : 1,
          score: 3100,
          scars: 0,
          fulfilledVows: 2,
        },
      ],
    });
    const migrated = deserializeLegacy(legacyJson);
    assert.equal(migrated.version, 4);
    assert.equal(migrated.records.length, 1);
    assert.equal(migrated.records[0]!.commandTrace, undefined);
    assert.equal(summarizeReplayShifts(migrated.records[0]!), null);
  }
});

test('summarizeReplayShifts deterministically reconstructs all shifts of winning and losing runs', () => {
  const run = playRun(createRun({ seed: 'CANTOR-OVERTURE-01', relicId: 'vesper_tuning_fork' }), 'conservative', true, true);
  assert.equal(run.status, 'won');
  const legacy = recordLegacyRun(createLegacyState(), run);
  const record = legacy.records[0]!;
  const before = structuredClone(record);

  const shifts = summarizeReplayShifts(record);
  assert.ok(shifts, 'expected deterministic shift dossier');
  assert.deepEqual(record, before, 'summarizeReplayShifts must not mutate record');
  assert.deepEqual(summarizeReplayShifts(record), shifts, 'summarizeReplayShifts must be deterministic');
  assert.equal(shifts.length, 7);

  for (let index = 0; index < shifts.length; index += 1) {
    const entry: ReplayShiftSummary = shifts[index]!;
    assert.equal(entry.shift, index + 1);
    assert.ok(entry.routeTitle.length > 0);
    assert.ok(['vein', 'ruin', 'refuge', 'rift'].includes(entry.routeKind));
    assert.ok(entry.staffing.length >= 1 && entry.staffing.length <= 3);
    assert.equal(entry.crew.length, 4);
    if (entry.shift < 7) {
      assert.ok(entry.eventTitle !== null && entry.eventTitle.length > 0, `shift ${entry.shift} should record event title`);
      assert.ok(entry.eventChoiceLabel !== null && entry.eventChoiceLabel.length > 0, `shift ${entry.shift} should record chosen option`);
    }
    if (entry.shift === 2 || entry.shift === 4) {
      assert.ok(entry.workshopAction !== null && entry.workshopAction.length > 0, `shift ${entry.shift} should record workshop decision`);
    }
  }

  assert.ok(shifts.some((entry) => entry.routeLeader !== null && entry.routeLeaderName !== null), 'expected at least one shift with a route leader');
  const finalShift = shifts.at(-1)!;
  assert.equal(finalShift.integrity, record.integrity);
  assert.equal(finalShift.heartNotes, record.heartNotes);
  assert.equal(finalShift.crew.filter((member) => member.vowProgress >= 3).length, record.fulfilledVows);
  assert.equal(finalShift.crew.filter((member) => Boolean(member.scar)).length, record.scars);
  const expectedEndingTitle = ENDINGS.find((ending) => ending.id === record.ending)?.title;
  assert.equal(finalShift.outcomeNote, expectedEndingTitle);

  // Early loss run via aggressive play on a Black Descent seed
  const simLost = playRun(createRun({ seed: 'VESPER-REDLINE-02', runMode: 'black_descent' }), 'aggressive', false, false);
  assert.equal(simLost.status, 'lost');
  const lostRecord = recordLegacyRun(createLegacyState(), simLost).records[0]!;
  const lostShifts = summarizeReplayShifts(lostRecord);
  assert.ok(lostShifts);
  assert.equal(lostShifts.length, lostRecord.shift);
  assert.ok(lostShifts.at(-1)!.outcomeNote);
  assert.equal(lostShifts.at(-1)!.integrity, lostRecord.integrity);
});

test('summarizeReplayShifts gracefully returns null on invalid, truncated, or mismatched traces', () => {
  const run = playRun(createRun({ seed: 'CANTOR-OVERTURE-01', relicId: 'vesper_tuning_fork' }), 'conservative', true, false);
  const valid = recordLegacyRun(createLegacyState(), run).records[0]!;

  // Truncated trace
  const truncated: RunRecord = { ...valid, commandTrace: valid.commandTrace!.slice(0, 5) };
  assert.equal(summarizeReplayShifts(truncated), null);

  // Illegal command in trace
  const illegal: RunRecord = { ...valid, commandTrace: [{ type: 'choose_ending', endingId: 'seal' }] };
  assert.equal(summarizeReplayShifts(illegal), null);

  // Mismatched seed
  const wrongSeed: RunRecord = { ...valid, seed: 'DIFFERENT-SEED' };
  assert.equal(summarizeReplayShifts(wrongSeed), null);

  // Mismatched outcome
  const wrongOutcome: RunRecord = { ...valid, outcome: 'lost' };
  assert.equal(summarizeReplayShifts(wrongOutcome), null);

  // Empty seed
  const emptySeed: RunRecord = { ...valid, seed: '   ' };
  assert.equal(summarizeReplayShifts(emptySeed), null);
});

test('MOON_CONTRACTS are calibrated via deterministic simulations and evaluated accurately', () => {
  assert.equal(MOON_CONTRACTS.length, 3);
  assert.equal(new Set(MOON_CONTRACTS.map((contract) => contract.id)).size, 3);
  assert.equal(new Set(MOON_CONTRACTS.map((contract) => contract.seed)).size, 3);
  assert.ok(MOON_CONTRACTS.some((contract) => contract.runMode === 'standard'));
  assert.ok(MOON_CONTRACTS.some((contract) => contract.runMode === 'black_descent'));

  const validRelics = new Set<string>(RELICS.map((relic) => relic.id));
  const policies: PolicyName[] = ['conservative', 'balanced', 'aggressive'];

  for (const contract of MOON_CONTRACTS) {
    assert.ok(contract.title.length > 0);
    assert.ok(contract.premise.length >= 24 && contract.premise.endsWith('.'));
    if (contract.startingRelic !== null) assert.ok(validRelics.has(contract.startingRelic));
    assert.ok(contract.targets.bronze >= 2500, `${contract.id} bronze target must exceed max loss`);
    assert.ok(contract.targets.bronze < contract.targets.silver);
    assert.ok(contract.targets.silver < contract.targets.gold);

    const winScores: number[] = [];
    for (const policy of policies) {
      for (const useLeaders of [false, true]) {
        for (const useCharts of [false, true]) {
          const end = playRun(
            createRun({
              seed: contract.seed,
              runMode: contract.runMode,
              ...(contract.startingRelic ? { relicId: contract.startingRelic } : {}),
            }),
            policy,
            useLeaders,
            useCharts,
          );
          if (end.status === 'won') winScores.push(scoreRun(end));
        }
      }
    }

    assert.ok(winScores.length >= 3, `${contract.id} should be reliably winnable across policies`);
    const maxWin = Math.max(...winScores);
    assert.ok(maxWin >= contract.targets.gold, `${contract.id} Gold target ${contract.targets.gold} must be achievable (best sim: ${maxWin})`);
    assert.ok(winScores.some((score) => score >= contract.targets.silver), `${contract.id} Silver target must be achievable`);
    assert.ok(winScores.some((score) => score >= contract.targets.bronze), `${contract.id} Bronze target must be achievable`);
  }

  // evaluateMoonContract & medalForScore
  const contract = MOON_CONTRACTS[0]!;
  assert.equal(medalForScore(contract, contract.targets.gold, 'lost'), null);
  assert.equal(medalForScore(contract, contract.targets.bronze - 1, 'won'), null);
  assert.equal(medalForScore(contract, contract.targets.bronze, 'won'), 'bronze');
  assert.equal(medalForScore(contract, contract.targets.silver, 'won'), 'silver');
  assert.equal(medalForScore(contract, contract.targets.gold, 'won'), 'gold');

  const emptyProgress = evaluateMoonContract(contract, []);
  assert.deepEqual(emptyProgress, { contractId: contract.id, attempts: 0, bestScore: null, medal: null });

  const winningRun = playRun(
    createRun({
      seed: contract.seed,
      runMode: contract.runMode,
      ...(contract.startingRelic ? { relicId: contract.startingRelic } : {}),
    }),
    'conservative',
    true,
    true,
  );
  let legacy = recordLegacyRun(createLegacyState(), winningRun);
  // Add a mismatched relic record with same seed that must be ignored
  const wrongRelicRun = playRun(createRun({ seed: contract.seed, runMode: contract.runMode }), 'conservative', false, false);
  legacy = recordLegacyRun(legacy, wrongRelicRun);
  // Add an archived v1 formula record that must be ignored
  legacy.records.push({
    ...legacy.records[0]!,
    startingRelic: contract.startingRelic,
    scoreVersion: 1,
    score: 9999,
  });

  const progress = evaluateMoonContract(contract, legacy.records);
  assert.equal(progress.attempts, 1);
  assert.equal(progress.bestScore, scoreRun(winningRun));
  assert.equal(progress.medal, 'gold');
});
