import { useSession } from '../auth/api.ts';
import { useDisplayConfig, useDisplaySnapshot, useLocationTimeZone, useOnsiteCode } from './api.ts';
import { BoardView } from './BoardView.tsx';
import { useAnnounceSettings } from './announce/api.ts';
import { useStatusLabels } from '../../lib/statusLabels.ts';
import { useAnnouncements } from './announce/useAnnouncements.ts';
import { SoundGate } from './announce/SoundGate.tsx';
import { SlidePanel } from './signage/SlidePanel.tsx';
import { useDisplaySignage } from './signage/api.ts';
import { OnsiteCodePanel } from './OnsiteCodePanel.tsx';
import { useWakeLock } from './useWakeLock.ts';
import { useGuestWording } from '../i18n/useGuestWording.ts';

/**
 * The waiting-room TV for the paired device's location: per queue, who is being served at which
 * counter and who is next. Shows ticket numbers, and a first name only when the location turned
 * names on (the snapshot decides). New calls are highlighted for a few seconds. The call sound is
 * this screen's setting from Screens.
 */
export function DisplayBoard() {
  const { data: session } = useSession();
  const locationId = session?.user.app_metadata?.location_id as string | undefined;
  const snapshot = useDisplaySnapshot(locationId);
  // The board stays in its own language; only the business's wording applies.
  useGuestWording(snapshot.data ? { guest_text: snapshot.data.guest_text } : null);
  const timeZone = useLocationTimeZone(locationId);
  const onsite = useOnsiteCode(locationId);
  const announce = useAnnounceSettings(locationId);
  const statusLabels = useStatusLabels(locationId);
  const signage = useDisplaySignage(locationId);
  const config = useDisplayConfig(!!locationId);
  const mode = config.data?.sound ?? 'off';
  const sound = useAnnouncements(snapshot.data, undefined, announce, mode);
  useWakeLock();
  return (
    <>
      <BoardView
        snapshot={snapshot.data}
        failed={snapshot.isError}
        timeZone={timeZone.data}
        config={config.data}
        statusLabels={statusLabels}
        panel={(calling) => <SlidePanel slides={signage.data ?? []} calling={calling} />}
      />
      {mode !== 'off' && !sound.unlocked ? <SoundGate onUnlock={sound.unlock} /> : null}
      {onsite.data ? <OnsiteCodePanel onsite={onsite.data} /> : null}
    </>
  );
}
