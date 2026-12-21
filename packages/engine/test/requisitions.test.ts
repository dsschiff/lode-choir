import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ECHO_REQUISITIONS,
  MOON_CONTRACTS,
  applyCommand,
  applyEchoRequisition,
  canAffordRequisition,
  createLegacyState,
  createRequisitionedRun,
  createRun,
  deserialize,
  deserializeLegacy,
  echoShardsForRun,
  evaluateMoonContract,
  getEchoRequisition,
  getRunRequisition,
  recordLegacyRun,
  refundEchoShardsForRequisition,
  replayWithRequisition,
  serialize,
  serializeLegacy,
  spendEchoShardsForRequisition,
  summarizeReplayShifts,
  type EchoRequisitionId,
  type RunMode,
} from '../src/index.ts';
import { playRun, type PolicyName } from './helpers.ts';

test('ECHO_REQUISITIONS defines three distinct warrants with escalating shard costs and clean copy', () => {
  assert.equal(ECHO_REQUISITIONS.length, 3);
  assert.equal(new Set(ECHO_REQUISITIONS.map((item) => item.id)).size, 3);
  assert.deepEqual(ECHO_REQUISITIONS.map((item) => item.cost), [2, 3, 4]);
  for (const item of ECHO_REQUISITIONS) {
    assert.ok(item.name.length > 0);
    assert.ok(item.description.length >= 24 && item.description.endsWith('.'));
    assert.ok(item.startingEffect.length >= 16 && item.startingEffect.endsWith('.'));
    assert.ok(!item.description.includes('—') && !item.startingEffect.includes('—'));
  }
});

test('applyEchoRequisition modifies shift-one state deterministically, survives save/resume, and prevents misuse', () => {
  const base = createRun({ seed: 'ECHO-WARRANT-01' });

  // Sounding Lead reveals all shift-one faults and adds +1 lumen, surviving commands without Sable and serialize/deserialize
  const lead = createRequisitionedRun({ seed: 'ECHO-WARRANT-01', requisitionId: 'sounding_lead' });
  assert.equal(getRunRequisition(lead), 'sounding_lead');
  assert.equal(lead.resources.lumen, base.resources.lumen + 1);
  assert.ok(lead.routeOffers.every((offer) => offer.revealed && offer.chartedRevealed));
  assert.match(lead.log.at(-1)!.text, /Sounding Lead/);
  const afterSelect = applyCommand(lead, { type: 'select_route', instanceId: lead.routeOffers[0]!.instanceId }).state;
  const afterAssign = applyCommand(afterSelect, { type: 'assign_crew', crewId: 'mara', slot: 0 }).state;
  assert.ok(afterAssign.routeOffers.every((offer) => offer.revealed && offer.chartedRevealed));
  const resumed = deserialize(serialize(afterAssign));
  assert.equal(getRunRequisition(resumed), 'sounding_lead');
  assert.ok(resumed.routeOffers.every((offer) => offer.revealed && offer.chartedRevealed));

  // Sealed Iron Rations adds +2 provisions
  const rations = createRequisitionedRun({ seed: 'ECHO-WARRANT-01', requisitionId: 'sealed_rations' });
  assert.equal(getRunRequisition(rations), 'sealed_rations');
  assert.equal(rations.resources.provisions, base.resources.provisions + 2);
  assert.equal(rations.resources.alloy, base.resources.alloy);
  assert.equal(rations.resources.lumen, base.resources.lumen);

  // Primed Heart Core starts Heart Engine at level 2
  const heart = createRequisitionedRun({ seed: 'ECHO-WARRANT-01', requisitionId: 'primed_heart' });
  assert.equal(getRunRequisition(heart), 'primed_heart');
  assert.equal(heart.modules.find((module) => module.id === 'heart_engine')!.level, 2);
  assert.equal(heart.resources.provisions, base.resources.provisions);
  assert.equal(heart.resources.alloy, base.resources.alloy);

  // Null requisition leaves baseline untouched
  const pure = createRequisitionedRun({ seed: 'ECHO-WARRANT-01', requisitionId: null });
  assert.deepEqual(pure, base);
  assert.equal(getRunRequisition(pure), null);

  // Guard rails: unknown id, double-apply, post-command apply
  assert.throws(() => applyEchoRequisition(base, 'counterfeit' as EchoRequisitionId), /Unknown requisition/);
  assert.throws(() => applyEchoRequisition(lead, 'sealed_rations'), /only be applied once/);
  const midShift = applyCommand(base, { type: 'select_route', instanceId: base.routeOffers[0]!.instanceId }).state;
  assert.throws(() => applyEchoRequisition(midShift, 'sealed_rations'), /only be applied once/);
});

test('shard spending prevents negative balances, supports prologue refund, and records provisioned runs transparently', () => {
  let legacy = createLegacyState();
  assert.equal(legacy.echoShards, 0);
  assert.equal(canAffordRequisition(legacy, null), true);
  assert.equal(canAffordRequisition(legacy, 'sounding_lead'), false);
  assert.throws(() => spendEchoShardsForRequisition(legacy, 'sounding_lead'), /Not enough Echo Shards/);

  legacy.echoShards = 5;
  const before = structuredClone(legacy);
  const spent = spendEchoShardsForRequisition(legacy, 'sealed_rations');
  assert.deepEqual(legacy, before, 'spendEchoShardsForRequisition must not mutate input');
  assert.equal(spent.echoShards, 2);
  assert.equal(canAffordRequisition(spent, 'sounding_lead'), true);
  assert.equal(canAffordRequisition(spent, 'sealed_rations'), false);

  const refunded = refundEchoShardsForRequisition(spent, 'sealed_rations');
  assert.equal(refunded.echoShards, 5);

  // Complete a provisioned run and verify RunRecord, Shift Dossier, and legacy persistence
  const run = playRun(createRequisitionedRun({ seed: 'CANTOR-OVERTURE-01', relicId: 'vesper_tuning_fork', requisitionId: 'sounding_lead' }), 'conservative', true, true);
  assert.equal(run.status, 'won');
  assert.equal(echoShardsForRun(run), 3);

  const afterSpend = spendEchoShardsForRequisition(legacy, 'sounding_lead');
  const recorded = recordLegacyRun(afterSpend, run);
  assert.equal(recorded.echoShards, 5 - 2 + 3);
  const entry = recorded.records[0]!;
  assert.equal(entry.requisitionId, 'sounding_lead');
  assert.equal(entry.echoShardsSpent, 2);

  // Shift Dossier deterministically replays provisioned run
  const dossier = summarizeReplayShifts(entry);
  assert.ok(dossier, 'provisioned run should produce a deterministic shift dossier');
  assert.equal(dossier.length, 7);
  assert.equal(dossier.at(-1)!.integrity, entry.integrity);
  assert.equal(dossier.at(-1)!.heartNotes, entry.heartNotes);

  // Legacy serialization round-trip preserves requisition metadata
  const roundTripped = deserializeLegacy(serializeLegacy(recorded));
  assert.deepEqual(roundTripped, recorded);
  assert.equal(roundTripped.records[0]!.requisitionId, 'sounding_lead');
  assert.equal(roundTripped.records[0]!.echoShardsSpent, 2);

  // Corrupted requisitionId is stripped without discarding the RunRecord
  const corrupted = JSON.parse(serializeLegacy(recorded)) as { legacy: { echoShards: number; records: Array<Record<string, unknown>> } };
  corrupted.legacy.echoShards = -4.5;
  corrupted.legacy.records[0]!.requisitionId = 'bogus_warrant';
  const cleaned = deserializeLegacy(JSON.stringify(corrupted));
  assert.equal(cleaned.echoShards, 0);
  assert.equal(cleaned.records.length, 1);
  assert.equal(cleaned.records[0]!.requisitionId, undefined);
  assert.equal(cleaned.records[0]!.echoShardsSpent, undefined);

  // Moon Contracts ignore provisioned runs so medals remain pure
  const contract = MOON_CONTRACTS[0]!;
  const contractProgress = evaluateMoonContract(contract, recorded.records);
  assert.deepEqual(contractProgress, { contractId: contract.id, attempts: 0, bestScore: null, medal: null });
});

test('200 matched seeds per cell confirm Echo Requisitions stay bounded and never trivialize Black Descent', () => {
  const policies: readonly PolicyName[] = ['conservative', 'balanced', 'aggressive'];
  const modes: readonly RunMode[] = ['standard', 'black_descent'];
  const requisitions: readonly (EchoRequisitionId | null)[] = [null, 'sounding_lead', 'sealed_rations', 'primed_heart'];
  const seeds = 200;

  const summary: Record<string, number> = {};

  for (const mode of modes) {
    for (const policy of policies) {
      const winsByReq = new Map<string, number>();
      for (const reqId of requisitions) {
        let wins = 0;
        for (let index = 0; index < seeds; index += 1) {
          const seed = `echo-sim-${index}`;
          const options = { seed, runMode: mode, ...(reqId ? { requisitionId: reqId } : {}) };
          const run = playRun(createRequisitionedRun(options), policy, true, true);
          assert.notEqual(run.status, 'playing');
          assert.equal(run.phase, 'complete');
          assert.ok(Object.values(run.resources).every((value) => value >= 0));
          assert.ok(run.crew.every((crew) => crew.strain >= 0 && crew.strain <= 6));
          assert.deepEqual(replayWithRequisition(options, run.commandTrace), run);
          if (run.status === 'won') wins += 1;
        }
        const key = `${mode}:${policy}:${reqId ?? 'pure'}`;
        winsByReq.set(reqId ?? 'pure', wins);
        summary[key] = wins;
      }

      const pureWins = winsByReq.get('pure')!;
      for (const reqId of ['sounding_lead', 'sealed_rations', 'primed_heart'] as const) {
        const reqWins = winsByReq.get(reqId)!;
        const deltaPct = ((reqWins - pureWins) / seeds) * 100;
        assert.ok(
          deltaPct <= 25,
          `${mode}/${policy}/${reqId} increased win rate by ${deltaPct.toFixed(1)} pts (${reqWins}/${seeds} vs pure ${pureWins}/${seeds})`,
        );
        assert.ok(
          deltaPct >= -5,
          `${mode}/${policy}/${reqId} unexpectedly hurt win rate by ${deltaPct.toFixed(1)} pts (${reqWins}/${seeds} vs pure ${pureWins}/${seeds})`,
        );
      }
    }

    // Even with the highest-tier requisition, aggressive Black Descent must stay challenging
    if (mode === 'black_descent') {
      for (const reqId of ['sounding_lead', 'sealed_rations', 'primed_heart'] as const) {
        const aggWins = summary[`black_descent:aggressive:${reqId}`]!;
        assert.ok(aggWins <= seeds * 0.2, `Black Descent aggressive with ${reqId} exceeded 20%: ${aggWins}/${seeds}`);
        const balWins = summary[`black_descent:balanced:${reqId}`]!;
        assert.ok(balWins <= seeds * 0.55, `Black Descent balanced with ${reqId} exceeded 55%: ${balWins}/${seeds}`);
      }
    }
  }

  console.info('echo-requisition-audit', JSON.stringify(summary));
  assert.ok(getEchoRequisition('sounding_lead')?.cost === 2);
});
