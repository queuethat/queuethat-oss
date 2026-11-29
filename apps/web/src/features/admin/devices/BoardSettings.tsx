import { Checkbox, Select } from '@qm/ui';
import { useTranslation } from '../../../lib/translation.tsx';
import { useSetDeviceDisplay, type DeviceDisplaySettings } from './api.ts';

interface BoardDevice {
  id: string;
  board_layout: string;
  board_theme: string;
  show_queue_names: boolean;
  sound_mode: string;
}

/** How one waiting-room TV looks and sounds (#180). Each change saves at once. */
export function BoardSettings({ locationId, device }: { locationId: string; device: BoardDevice }) {
  const { t } = useTranslation('admin');
  const save = useSetDeviceDisplay(locationId);
  const set = (settings: DeviceDisplaySettings) =>
    save.mutate({ deviceId: device.id, ...settings });
  return (
    <fieldset className="flex flex-wrap items-end gap-3" data-testid="board-settings">
      <legend className="sr-only">{t('devices.board.legend')}</legend>
      <Select
        label={t('devices.board.layout.label')}
        value={device.board_layout}
        onChange={(event) => set({ layout: event.target.value as DeviceDisplaySettings['layout'] })}
      >
        <option value="focus">{t('devices.board.layout.focus')}</option>
        <option value="board">{t('devices.board.layout.board')}</option>
        <option value="spotlight">{t('devices.board.layout.spotlight')}</option>
      </Select>
      <Select
        label={t('devices.board.theme.label')}
        value={device.board_theme}
        onChange={(event) => set({ theme: event.target.value as DeviceDisplaySettings['theme'] })}
      >
        <option value="light">{t('devices.board.theme.light')}</option>
        <option value="dark">{t('devices.board.theme.dark')}</option>
      </Select>
      <Select
        label={t('devices.board.sound.label')}
        value={device.sound_mode}
        onChange={(event) => set({ sound: event.target.value as DeviceDisplaySettings['sound'] })}
      >
        <option value="off">{t('devices.board.sound.off')}</option>
        <option value="chime">{t('devices.board.sound.chime')}</option>
        <option value="chime-speech">{t('devices.board.sound.speech')}</option>
      </Select>
      <Checkbox
        label={t('devices.board.queueNames')}
        checked={device.show_queue_names}
        onChange={(event) => set({ show_queue_names: event.target.checked })}
      />
      <p role="alert" className="w-full font-medium text-danger-strong empty:hidden">
        {save.isError ? t('devices.errors.unknown') : null}
      </p>
    </fieldset>
  );
}
