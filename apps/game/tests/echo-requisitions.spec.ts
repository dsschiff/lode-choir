import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  ECHO_REQUISITIONS,
  MOON_CONTRACTS,
  ROUTES,
  STORY_EVENTS,
  applyCommand,
  createLegacyState,
  createRequisitionedRun,
  legalCommands,
  recordLegacyRun,
  serializeLegacy,
  type EchoRequisitionId,
  type GameState,
} from '../../../packages/engine/src/index.ts';

function finishProvisionedRun(
  seed: string,
  requisitionId: EchoRequisitionId,
  relicId?: 'vesper_tuning_fork' | 'heart_splinter' | 'oathkeepers_latch',
): GameState {
  let state = createRequisitionedRun({ seed, runMode: 'standard', ...(relicId ? { relicId } : {}), requisitionId });
  const crewOrder = ['mara', 'orin', 'sable', 'tamsin'] as const;
  const moduleOrder = ['ward_array', 'infirmary', 'heart_engine', 'deep_drill', 'resonance_chamber', 'foundry'] as const;
  for (let step = 0; step < 80 && state.status === 'playing'; step += 1) {
    if (state.phase === 'planning') {
      const notesNeeded = Math.max(0, 3 - state.heartNotes);
      const urgent = state.shift >= 8 - notesNeeded;
      const ranked = [...state.routeOffers].sort((left, right) => {
        const l = ROUTES.find((r) => r.id === left.routeId)!;
        const r = ROUTES.find((c) => c.id === right.routeId)!;
        const lScore = (urgent ? l.noteProgress * 20 : l.noteProgress * 4) + Object.values(l.baseRewards).reduce((s, v) => s + (v ?? 0), 0) - l.hazard * 4;
        const rScore = (urgent ? r.noteProgress * 20 : r.noteProgress * 4) + Object.values(r.baseRewards).reduce((s, v) => s + (v ?? 0), 0) - r.hazard * 4;
        return rScore - lScore;
      });
      state = applyCommand(state, { type: 'select_route', instanceId: ranked[0]!.instanceId }).state;
      const activeCrew = state.crew
        .filter((crew) => crew.incapacitatedUntil <= state.shift)
        .sort((left, right) => crewOrder.indexOf(left.id) - crewOrder.indexOf(right.id));
      const modules = [...state.modules].sort((left, right) => moduleOrder.indexOf(left.id) - moduleOrder.indexOf(right.id));
      for (let index = 0; index < Math.min(3, activeCrew.length, modules.length); index += 1) {
        state = applyCommand(state, { type: 'assign_crew', crewId: activeCrew[index]!.id, slot: modules[index]!.slot }).state;
      }
      state = applyCommand(state, { type: 'resolve_shift' }).state;
    } else if (state.phase === 'event') {
      const event = STORY_EVENTS.find((candidate) => candidate.id === state.activeEvent)!;
      const legalChoices = legalCommands(state)
        .filter((command) => command.type === 'choose_event')
        .map((command) => command.choiceIndex);
      const best = legalChoices.sort((a, b) => {
        const ca = event.choices[a]!;
        const cb = event.choices[b]!;
        return ((cb.integrityDelta ?? 0) * 5 - (cb.strainDelta ?? 0) * 3)
          - ((ca.integrityDelta ?? 0) * 5 - (ca.strainDelta ?? 0) * 3);
      })[0]!;
      state = applyCommand(state, { type: 'choose_event', choiceIndex: best }).state;
    } else if (state.phase === 'development') {
      const commands = legalCommands(state);
      const repair = commands.find((c) => c.type === 'repair_citadel');
      const build = commands.find((c) => c.type === 'build_module' && c.moduleId === 'infirmary');
      if (repair && state.integrity <= 8) state = applyCommand(state, repair).state;
      else if (build) state = applyCommand(state, build).state;
      else state = applyCommand(state, { type: 'skip_development' }).state;
    } else if (state.phase === 'finale') {
      state = applyCommand(state, { type: 'choose_ending', endingId: 'seal' }).state;
    }
  }
  return state;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?no-sw=1');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('Echo Requisitions spend shards safely, refund on prologue abort, and never double-deduct on reload', async ({ page }) => {
  // Fresh profile: 0 Echo Shards, all three warrants disabled, No warrant selected
  await page.getByTestId('new-run').click();
  const section = page.getByTestId('echo-requisitions');
  await expect(section).toBeVisible();
  await expect(section).toContainText('ECHO SHARD RESERVE // 0 AVAILABLE');
  await expect(page.getByTestId('requisition-none').locator('input')).toBeChecked();
  for (const warrant of ECHO_REQUISITIONS) {
    await expect(page.getByTestId(`requisition-${warrant.id}`).locator('input')).toBeDisabled();
    await expect(page.getByTestId(`requisition-${warrant.id}`)).toContainText(`NEEDS ${warrant.cost} SHARDS`);
  }

  // Seed legacy with 5 Echo Shards
  const seededLegacy = { ...createLegacyState(), runsCompleted: 2, echoShards: 5 };
  await page.evaluate((payload) => localStorage.setItem('lode_choir_legacy_v1', payload), serializeLegacy(seededLegacy));
  await page.reload();

  // Chronicle displays visible Echo Shards balance
  await page.getByRole('button', { name: 'Chronicle' }).click();
  await expect(page.getByTestId('chronicle-shards')).toContainText('5');
  await expect(page.getByTestId('chronicle-shards')).toContainText('echo shards');
  await page.getByRole('button', { name: /RETURN/ }).click();

  // Loadout enables all three warrants and previews exact starting changes
  await page.getByTestId('new-run').click();
  await expect(page.getByTestId('echo-requisitions')).toContainText('ECHO SHARD RESERVE // 5 AVAILABLE');

  await page.getByRole('radio', { name: /Primed Heart Core/i }).check();
  await expect(page.locator('.loadout-preview')).toContainText('HEART LV 2');

  await page.getByRole('radio', { name: /Sealed Iron Rations/i }).check();
  await expect(page.locator('.loadout-preview')).toContainText('6 PRO');

  await page.getByRole('radio', { name: /Sounding Lead/i }).check();
  await expect(page.locator('.loadout-preview')).toContainText('3 LUM');
  await expect(page.locator('.loadout-preview')).toContainText('SHIFT-1 FAULTS');

  // Accessibility & responsive check on Loadout with Echo Requisitions
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations, JSON.stringify(scan.violations, null, 2)).toEqual([]);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `echo requisitions horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // Begin -> Prologue -> Abort back to setup must refund the 2 Echo Shards cleanly
  await page.getByTestId('begin-descent').click();
  await expect(page.getByTestId('prologue-screen')).toBeVisible();
  let shards = await page.evaluate(() => JSON.parse(localStorage.getItem('lode_choir_legacy_v1')!).legacy.echoShards);
  expect(shards).toBe(3);
  await page.getByRole('button', { name: /RETURN TO SETUP/i }).click();
  shards = await page.evaluate(() => JSON.parse(localStorage.getItem('lode_choir_legacy_v1')!).legacy.echoShards);
  expect(shards).toBe(5);
  await expect(page.getByTestId('echo-requisitions')).toContainText('ECHO SHARD RESERVE // 5 AVAILABLE');

  // Re-enter and start expedition: Sounding Lead deducts 2 shards (5 -> 3), reveals shift-1 faults, +1 lumen
  await page.getByTestId('begin-descent').click();
  await page.getByTestId('enter-orison').click();
  await expect(page.getByTestId('run-warrant')).toContainText('WARRANT // Sounding Lead');
  const activeState = await page.evaluate(() => window.__LODE_CHOIR__?.getState());
  expect(activeState?.resources.lumen).toBe(3);
  expect(activeState?.routeOffers.every((offer) => offer.revealed && offer.chartedRevealed)).toBe(true);

  // Reload and resume: shard balance must stay 3 (zero double-deduction) and shift-1 faults remain revealed
  await page.reload();
  await expect(page.getByTestId('continue-run')).toContainText('Sounding Lead');
  await page.getByTestId('continue-run').click();
  shards = await page.evaluate(() => JSON.parse(localStorage.getItem('lode_choir_legacy_v1')!).legacy.echoShards);
  expect(shards).toBe(3);
  const resumed = await page.evaluate(() => window.__LODE_CHOIR__?.getState());
  expect(resumed?.routeOffers.every((offer) => offer.revealed && offer.chartedRevealed)).toBe(true);
});

test('Provisioned runs record warrant metadata in Chronicle and Shift Dossier while keeping pure scores separate', async ({ page }) => {
  const contract = MOON_CONTRACTS[0]!;
  const provisionedWin = finishProvisionedRun(contract.seed, 'primed_heart', contract.startingRelic!);
  expect(provisionedWin.status).toBe('won');
  const legacy = recordLegacyRun({ ...createLegacyState(), echoShards: 4 }, provisionedWin);
  await page.evaluate((payload) => localStorage.setItem('lode_choir_legacy_v1', payload), serializeLegacy(legacy));
  await page.reload();

  // Moon Contract must NOT award a medal for a provisioned run
  await page.getByTestId('new-run').click();
  await expect(page.getByTestId(`contract-${contract.id}`)).toContainText('UNATTEMPTED');
  await page.getByRole('button', { name: /RETURN/ }).click();

  // Chronicle displays Echo Shards, keeps best standard pure ('—'), tags run PROVISIONED, and opens Shift Dossier
  await page.getByRole('button', { name: 'Chronicle' }).click();
  await expect(page.getByTestId('chronicle-shards')).toContainText('7');
  await expect(page.locator('.chronicle-summary span').filter({ hasText: 'best standard' })).toContainText('—');
  await expect(page.locator('.run-history').first()).toContainText('PROVISIONED');
  await expect(page.locator('.run-history').first()).toContainText('Primed Heart Core (−4 SHARDS)');

  await page.getByTestId('open-dossier-0').click();
  const dossier = page.getByTestId('replay-dossier');
  await expect(dossier).toBeVisible();
  await expect(dossier).toContainText('PROVISIONED: Primed Heart Core (−4 SHARDS)');
  await expect(page.getByTestId('dossier-shifts').locator('li')).toHaveCount(7);

  const chronicleScan = await new AxeBuilder({ page }).include('[data-testid="replay-dossier"]').analyze();
  expect(chronicleScan.violations, JSON.stringify(chronicleScan.violations, null, 2)).toEqual([]);
});
