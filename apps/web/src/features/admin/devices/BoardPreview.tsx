import { Segmented } from '@qm/ui';
import type { Database } from '@qm/db-types';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import { useCurrentOrg } from '../../auth/current.ts';
import { BoardView, type BoardConfig } from '../../display/BoardView.tsx';
import { brandingQuery, brandingUrl } from '../branding/api.ts';
import { locationSettingsQuery } from '../location/api.ts';
import { queuesQuery } from '../queues/api.ts';
import { PreviewFrame } from './PreviewFrame.tsx';

type Snapshot = Database['api']['CompositeTypes']['display_snapshot'];
type Sample = 'empty' | 'busy' | 'calling';

/** How often the "Calling" sample makes a new call: the big call shows, then the board rests. */
export const SAMPLE_CALL_EVERY_MS = 13_000;

/**
 * The real TV board with sample guests, drawn with one screen's layout, theme and queue names
 * (#180). The admin picks one or three queues, an empty, busy or calling room, and landscape or
 * portrait; the settings themselves come from the device row and show as soon as they change.
 */
export function BoardPreview({
  locationId,
  layout,
  theme,
  showQueueNames,
}: {
  locationId: string;
  layout: BoardConfig['layout'];
  theme: BoardConfig['theme'];
  showQueueNames: boolean;
}) {
  const { t } = useTranslation('admin');
  const org = useCurrentOrg();
  const location = useQuery(locationSettingsQuery(locationId)).data?.settings;
  const branding = useQuery({
    ...brandingQuery(org?.id ?? '', locationId),
    enabled: !!org,
  }).data;
  const queueNames = useQuery(queuesQuery(locationId)).data?.map((q) => q.name) ?? [];
  const [count, setCount] = useState<'1' | '3'>('3');
  const [sample, setSample] = useState<Sample>('busy');
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const calls = useSampleCalls(sample === 'calling', orientation);
  const { measure, width, height } = useFrameSize(orientation);

  const people = t('devices.board.preview.sample.people').split('|');
  const names = [
    t('devices.board.preview.sample.queue1'),
    t('devices.board.preview.sample.queue2'),
    t('devices.board.preview.sample.queue3'),
  ].map((sample, i) => queueNames[i] ?? sample);
  const snapshot = sampleSnapshot({
    queues: names.slice(0, Number(count)),
    people,
    counter: (n) => t('devices.board.preview.sample.counter', { n }),
    sample,
    calls,
    locationName: location?.name ?? '',
    namesEnabled: location?.displayNamesEnabled ?? true,
  });
  const config: BoardConfig = {
    layout,
    theme,
    showQueueNames,
    orgName: org?.name ?? '',
    logoUrl: branding?.logoPath ? brandingUrl(branding.logoPath) : null,
    hideProductBranding: branding?.hideProductBranding ?? false,
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby={`preview-${locationId}`}>
      <div>
        <h3 id={`preview-${locationId}`} className="font-semibold">
          {t('devices.board.preview.title')}
        </h3>
        <p className="text-sm text-muted">{t('devices.board.preview.hint')}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Segmented
          label={t('devices.board.preview.queues.label')}
          value={count}
          onChange={(v) => setCount(v as '1' | '3')}
          options={[
            { value: '1', label: t('devices.board.preview.queues.one') },
            { value: '3', label: t('devices.board.preview.queues.three') },
          ]}
        />
        <Segmented
          label={t('devices.board.preview.state.label')}
          value={sample}
          onChange={(v) => setSample(v as Sample)}
          options={(['empty', 'busy', 'calling'] as const).map((value) => ({
            value,
            label: t(`devices.board.preview.state.${value}`),
          }))}
        />
        <Segmented
          label={t('devices.board.preview.orientation.label')}
          value={orientation}
          onChange={(v) => setOrientation(v as 'landscape' | 'portrait')}
          options={(['landscape', 'portrait'] as const).map((value) => ({
            value,
            label: t(`devices.board.preview.orientation.${value}`),
          }))}
        />
      </div>
      <div ref={measure} className="w-full" data-testid="board-preview">
        {width > 0 ? (
          <PreviewFrame
            key={orientation}
            title={t('devices.board.preview.frame')}
            width={width}
            height={height}
          >
            <BoardView snapshot={snapshot} timeZone={location?.tz} config={config} preview />
          </PreviewFrame>
        ) : null}
      </div>
    </section>
  );
}

/**
 * How many sample calls have been made since "Calling" was picked: one right away (after the
 * frame has its first data, so it counts as new), then one every SAMPLE_CALL_EVERY_MS.
 */
function useSampleCalls(calling: boolean, orientation: string) {
  const [calls, setCalls] = useState(0);
  useEffect(() => {
    if (!calling) return;
    const bump = () => setCalls((n) => n + 1);
    const first = window.setTimeout(bump, 400);
    const every = window.setInterval(bump, SAMPLE_CALL_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [calling, orientation]);
  return calling ? calls : 0;
}

/** The frame fills the column's width at 16:9, or stands at 9:16 no taller than a phone's view. */
function useFrameSize(orientation: 'landscape' | 'portrait') {
  const [node, measure] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!node) return;
    // The observer reports the first size as soon as it starts watching.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  if (orientation === 'landscape') return { measure, width, height: Math.round((width * 9) / 16) };
  const tall = Math.min(width, 360);
  return { measure, width: tall, height: Math.round((tall * 16) / 9) };
}

interface SampleInput {
  queues: string[];
  people: string[];
  counter: (n: number) => string;
  sample: Sample;
  calls: number;
  locationName: string;
  namesEnabled: boolean;
}

/** A snapshot shaped like api.display_snapshot, from sample guests. */
export function sampleSnapshot(input: SampleInput): Snapshot {
  const { queues, people, counter, sample, calls } = input;
  const person = (i: number) => people[i % people.length] ?? '';
  const start = Date.UTC(2026, 0, 1, 9, 0);
  return {
    location_id: 'preview',
    location_name: input.locationName,
    names_enabled: input.namesEnabled,
    as_of: new Date().toISOString(),
    guest_text: {},
    queues: queues.map((name, q) => {
      const letter = String.fromCharCode(65 + q);
      const ticket = (n: number) => `${letter}${String(n).padStart(3, '0')}`;
      // Each sample call goes to the next queue in turn and takes the head of its line.
      const mine = sample === 'calling' ? Math.floor((calls - 1 - q) / queues.length) + 1 : 0;
      const served = Math.max(0, mine);
      const base = q * 3;
      const busy = sample !== 'empty';
      return {
        id: `preview-${q}`,
        name,
        state: 'open' as const,
        now_serving: busy
          ? [
              {
                display_ticket: ticket(1 + served),
                counter_label: counter(q + 1),
                first_name: person(base + served),
                called_at: new Date(start + served * 60_000).toISOString(),
              },
            ]
          : [],
        next_up: busy
          ? [1, 2, 3].map((k) => ({
              display_ticket: ticket(1 + served + k),
              counter_label: null,
              first_name: person(base + served + k),
              called_at: null,
            }))
          : [],
      };
    }),
  };
}
