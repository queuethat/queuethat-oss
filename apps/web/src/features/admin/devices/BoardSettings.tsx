import { Checkbox, Disclosure, Segmented, Select } from '@qm/ui';
import { useTranslation } from '../../../lib/translation.tsx';
import { BoardPreview } from './BoardPreview.tsx';
import { useSetDeviceDisplay, type DeviceDisplaySettings } from './api.ts';

interface BoardDevice {
  id: string;
  board_layout: string;
  board_theme: string;
  show_queue_names: boolean;
  sound_mode: string;
}

type Layout = NonNullable<DeviceDisplaySettings['layout']>;
type Theme = NonNullable<DeviceDisplaySettings['theme']>;

/**
 * How one waiting-room TV looks and sounds (#180), beside a live preview of its board. Each
 * change saves at once and shows in the preview straight away.
 */
export function BoardSettings({ locationId, device }: { locationId: string; device: BoardDevice }) {
  const { t } = useTranslation('admin');
  const save = useSetDeviceDisplay(locationId);
  const set = (settings: DeviceDisplaySettings) =>
    save.mutate({ deviceId: device.id, ...settings });
  const layout = device.board_layout as Layout;
  const theme = device.board_theme as Theme;
  return (
    <Disclosure title={t('devices.board.open')} className="w-full">
      <fieldset className="flex flex-col gap-4" data-testid="board-settings">
        <legend className="sr-only">{t('devices.board.legend')}</legend>
        <div className="flex flex-wrap items-end gap-4">
          <Segmented
            label={t('devices.board.layout.label')}
            value={layout}
            onChange={(value) => set({ layout: value as Layout })}
            options={(['focus', 'board', 'spotlight'] as const).map((value) => ({
              value,
              label: t(`devices.board.layout.${value}`),
            }))}
          />
          <Segmented
            label={t('devices.board.theme.label')}
            value={theme}
            onChange={(value) => set({ theme: value as Theme })}
            options={(['light', 'dark'] as const).map((value) => ({
              value,
              label: t(`devices.board.theme.${value}`),
            }))}
          />
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <Select
            label={t('devices.board.sound.label')}
            value={device.sound_mode}
            onChange={(event) =>
              set({ sound: event.target.value as DeviceDisplaySettings['sound'] })
            }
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
        </div>
        <p role="alert" className="font-medium text-danger-strong empty:hidden">
          {save.isError ? t('devices.errors.unknown') : null}
        </p>
      </fieldset>
      <BoardPreview
        locationId={locationId}
        layout={layout}
        theme={theme}
        showQueueNames={device.show_queue_names}
      />
    </Disclosure>
  );
}
