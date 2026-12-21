import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  MOON_CONTRACTS,
  ROUTES,
  STORY_EVENTS,
  applyCommand,
  createLegacyState,
  createRun,
  legalCommands,
  recordLegacyRun,
  serializeLegacy,
  type GameState,
} from '../../../packages/engine/src/index.ts';

function completeContractRun(seed: string, runMode: 'standard' | 'black_descent', relicId: 'vesper_tuning_fork' | 'heart_splinter' | 'oathkeepers_latch'): GameState {
  let state = createRun({ seed, runMode, relicId });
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
        const sa = (ca.integrityDelta ?? 0) * 5 - (ca.strainDelta ?? 0) * 3;
        const sb = (cb.integrityDelta ?? 0) * 5 - (cb.strainDelta ?? 0) * 3;
        return sb - sa;
      })[0]!;
      state = applyCommand(state, { type: 'choose_event', choiceIndex: best }).state;
    } else if (state.phase === 'development') {
      const commands = legalCommands(state);
      const repair = commands.find((c) => c.type === 'repair_citadel');
      const build = commands.find((c) => c.type === 'build_module' && c.moduleId === 'infirmary')
        ?? commands.find((c) => c.type === 'build_module' && c.moduleId === 'resonance_chamber');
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

test('Loadout Moon Contracts launch curated fixed-seed runs in one tap and track best medals', async ({ page }) => {
  await page.getByTestId('new-run').click();
  const contracts = page.getByTestId('moon-contracts');
  await expect(contracts).toBeVisible();
  for (const contract of MOON_CONTRACTS) {
    await expect(page.getByTestId(`contract-${contract.id}`)).toContainText(contract.title);
    await expect(page.getByTestId(`contract-${contract.id}`)).toContainText(`BRZ ${contract.targets.bronze}`);
  }

  // Launch Black Descent contract with Oathkeeper's Latch even before unlocking relics
  await page.getByTestId('launch-contract-oath_in_the_dark').click();
  await expect(page.getByTestId('prologue-screen')).toBeVisible();
  await page.getByTestId('enter-orison').click();
  const launched = await page.evaluate(() => window.__LODE_CHOIR__?.getState());
  expect(launched?.seed).toBe('BLACK-LATCH-09');
  expect(launched?.runMode).toBe('black_descent');
  expect(launched?.startingRelic).toBe('oathkeepers_latch');
  expect(launched?.integrity).toBe(12); // 11 Black Descent + 1 Latch

  // Record a completed Moon Contract victory and verify medal badge on Loadout
  const first = MOON_CONTRACTS[0]!;
  const wonRun = completeContractRun(first.seed, first.runMode, first.startingRelic!);
  expect(wonRun.status).toBe('won');
  const legacyPayload = serializeLegacy(recordLegacyRun(createLegacyState(), wonRun));
  await page.evaluate((payload) => {
    localStorage.removeItem('lode_choir_autosave_v1');
    localStorage.setItem('lode_choir_legacy_v1', payload);
  }, legacyPayload);
  await page.reload();
  await page.getByTestId('new-run').click();
  await expect(page.getByTestId(`contract-${first.id}`)).toContainText(/MEDAL/);
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations, JSON.stringify(scan.violations, null, 2)).toEqual([]);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
    const report = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      clipped: [...document.querySelectorAll<HTMLElement>('body *')].flatMap((element) => {
        const text = element.textContent?.trim();
        if (!text || element.children.length > 0 || element.classList.contains('sr-only') || element.getClientRects().length === 0) return [];
        const style = getComputedStyle(element);
        const isClipped = (['hidden', 'clip'].includes(style.overflowX) && element.scrollWidth > element.clientWidth + 1)
          || (['hidden', 'clip'].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 1);
        return isClipped ? [text.slice(0, 80)] : [];
      }),
    }));
    expect(report.overflow, `loadout moon contracts horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    expect(report.clipped, `loadout moon contracts clipped text at ${width}px`).toEqual([]);
  }
});

test('Chronicle opens Shift-by-Shift Expedition Dossier, copies challenge link, and survives backup restore', async ({ page }) => {
  const first = MOON_CONTRACTS[0]!;
  const wonRun = completeContractRun(first.seed, first.runMode, first.startingRelic!);
  expect(wonRun.status).toBe('won');
  const withTrace = recordLegacyRun(createLegacyState(), wonRun);
  // Also include a legacy record without commandTrace to confirm graceful omission
  withTrace.records.push({
    seed: 'ANCIENT-NO-TRACE',
    runMode: 'standard',
    outcome: 'lost',
    ending: null,
    shift: 3,
    heartNotes: 1,
    integrity: 0,
    startingRelic: null,
    scoreVersion: 1,
    baseScore: 300,
    scoreMultiplier: 1,
    score: 300,
    scars: 1,
    fulfilledVows: 0,
    crew: [],
  });
  await page.evaluate((payload) => localStorage.setItem('lode_choir_legacy_v1', payload), serializeLegacy(withTrace));
  await page.reload();

  await page.getByRole('button', { name: 'Chronicle' }).click();
  await expect(page.getByTestId('open-dossier-0')).toContainText('SHIFT DOSSIER (7)');
  await expect(page.getByTestId('open-dossier-1')).toHaveCount(0);

  await page.getByTestId('open-dossier-0').click();
  const dossier = page.getByTestId('replay-dossier');
  await expect(dossier).toBeVisible();
  await expect(page.getByTestId('dossier-shifts').locator('li')).toHaveCount(7);
  await expect(dossier).toContainText(first.seed);
  await expect(dossier).toContainText('SHIFT 1/7');
  await expect(dossier).toContainText('SHIFT 7/7');
  await expect(dossier).toContainText('Seal the Deep');

  const dossierScan = await new AxeBuilder({ page }).include('[data-testid="replay-dossier"]').analyze();
  expect(dossierScan.violations, JSON.stringify(dossierScan.violations, null, 2)).toEqual([]);

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `replay dossier horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (text: string) => { localStorage.setItem('copied-challenge-link', text); return Promise.resolve(); } },
  }));
  await page.getByTestId('copy-challenge-link').click();
  await expect(page.getByTestId('copy-challenge-link')).toHaveText('CHALLENGE LINK COPIED');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('copied-challenge-link'))).toContain(`seed=${first.seed}`);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('copied-challenge-link'))).toContain(`mode=${first.runMode}`);

  await page.getByRole('button', { name: 'RETURN TO CHRONICLE' }).click();
  await expect(dossier).toHaveCount(0);

  // Portable backup round-trip preserves commandTrace
  await page.getByRole('button', { name: /RETURN/ }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'CREATE BACKUP' }).click();
  const backup = await page.getByRole('textbox', { name: 'Progress backup text' }).inputValue();
  expect(backup).toContain('commandTrace');
  await page.evaluate(() => localStorage.removeItem('lode_choir_legacy_v1'));
  await page.getByRole('textbox', { name: 'Progress backup text' }).fill(backup);
  await page.getByRole('button', { name: /VALIDATE.*RESTORE/ }).click();
  await page.getByRole('button', { name: /RETURN/ }).click();
  await page.getByRole('button', { name: 'Chronicle' }).click();
  await expect(page.getByTestId('open-dossier-0')).toContainText('SHIFT DOSSIER (7)');
});
