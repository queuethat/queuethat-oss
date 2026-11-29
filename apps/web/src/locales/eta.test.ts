import { ETA_MESSAGES_EN, formatEta, type EtaState, type Translate } from '@qm/domain';
import { describe, expect, it } from 'vitest';
import i18n from '../lib/i18n.ts';
import de from './de/eta.json';
import es from './es/eta.json';
import fr from './fr/eta.json';

// #484: the status page showed "eta.next" because the bundled namespace and formatEta's keys
// disagreed. Wire the real i18n instance, exactly as StatusPage does, and read every state.
describe('ETA wording through i18n', () => {
  const t = i18n.getFixedT(null, 'eta') as Translate;

  it.each(
    Object.keys(ETA_MESSAGES_EN)
      .map((key) => key.replace(/^eta\./, ''))
      .filter((key) => key !== 'under') as EtaState[],
  )('%s renders words, not its key', (state) => {
    const text = formatEta(state, 10, 20, t);
    expect(text).not.toMatch(/^eta\./);
    expect(text).toBe(
      ETA_MESSAGES_EN[`eta.${state}` as keyof typeof ETA_MESSAGES_EN]
        .replace('{{low}}', '10')
        .replace('{{high}}', '20'),
    );
  });

  it('a low end of 0 reads "Under N min" in every guest language', () => {
    expect(formatEta('ok', 0, 20, t)).toBe('Under 20 min');
    expect(formatEta('ok', 5, 20, t)).toBe('About 5–20 min');
    for (const [file, text] of [
      [es, 'Menos de 20 min'],
      [de, 'Unter 20 Min.'],
      [fr, 'Moins de 20 min'],
    ] as const) {
      const own: Translate = (key, vars) =>
        (file.eta[key.replace(/^eta\./, '') as keyof typeof file.eta] as string).replace(
          '{{high}}',
          String(vars?.high),
        );
      expect(formatEta('ok', 0, 20, own)).toBe(text);
    }
  });
});
