import { Button } from '@qm/ui';
import { useTranslation } from '../../../lib/translation.tsx';

/**
 * Browsers keep audio locked until a tap. When the screen's call sound is on (set under Screens)
 * and audio is still locked, as on a TV that just reloaded, this asks for that tap.
 */
export function SoundGate({ onUnlock }: { onUnlock: () => void }) {
  const { t } = useTranslation('display');
  return (
    <div className="fixed bottom-6 left-6 z-10" data-testid="sound-gate">
      <Button onClick={onUnlock} className="text-2xl">
        {t('announce.gate')}
      </Button>
    </div>
  );
}
