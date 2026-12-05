// What a guest's Wallet pass says. It is built from api.get_visit_status, so Wallet shows what
// the status page shows and no state or ETA rule is re-derived here (interface rule 2).
// No contact data, no guest name (I-13): a ticket, a line, a place, a state.
import { buildPkpass, type PassSigner } from '@qm/providers';
import { PASS_IMAGES } from './images.ts';
import { STRINGS, stringsFile } from './strings.ts';

/** The fields of api.visit_status this pass uses. */
export interface PassStatus {
  display_ticket: string;
  status: string;
  people_ahead: number | null;
  eta_state: string;
  eta_low: number | null;
  eta_high: number | null;
  counter_label: string | null;
  queue_name: string;
  location_name: string;
}

export interface PassConfig {
  passTypeId: string;
  teamId: string;
  /** Wallet appends /v1/... to this. https, no trailing slash. */
  webServiceUrl: string;
  /** The web app origin, no trailing slash; the pass links to `${appUrl}/v/${token}`. */
  appUrl: string;
}

const DONE = new Set(['served', 'no_show', 'cancelled', 'removed', 'expired']);

const statusKey = (s: string) =>
  s === 'called' ? 'STATUS_CALLED' : s === 'serving' ? 'STATUS_SERVING' : DONE.has(s) ? 'STATUS_DONE' : 'STATUS_WAITING';

/** The pass.json object for a visit. `token` is the guest's link token: it is also the pass's authenticationToken. */
export function passJson(status: PassStatus, serial: string, token: string, cfg: PassConfig) {
  const waiting = statusKey(status.status) === 'STATUS_WAITING';
  const secondary: object[] = [
    { key: 'queue', label: 'QUEUE', value: status.queue_name },
    { key: 'location', label: 'LOCATION', value: status.location_name },
  ];
  const auxiliary: object[] = [];
  if (waiting && status.people_ahead !== null) {
    auxiliary.push({ key: 'ahead', label: 'AHEAD', value: status.people_ahead, numberStyle: 'PKNumberStyleDecimal' });
  }
  if (waiting && status.eta_state === 'ok' && status.eta_low !== null && status.eta_high !== null) {
    auxiliary.push({ key: 'wait', label: 'WAIT_MIN', value: `${status.eta_low}–${status.eta_high}` });
  }
  if (status.counter_label && (status.status === 'called' || status.status === 'serving')) {
    auxiliary.push({ key: 'counter', label: 'COUNTER', value: status.counter_label });
  }
  return {
    formatVersion: 1,
    passTypeIdentifier: cfg.passTypeId,
    teamIdentifier: cfg.teamId,
    serialNumber: serial,
    authenticationToken: token,
    webServiceURL: cfg.webServiceUrl,
    organizationName: status.location_name,
    description: status.queue_name,
    logoText: status.location_name,
    // The pass holds the visit's link token: sharing it would hand over control of the visit.
    sharingProhibited: true,
    backgroundColor: 'rgb(15, 23, 42)',
    foregroundColor: 'rgb(255, 255, 255)',
    labelColor: 'rgb(148, 163, 184)',
    ...(DONE.has(status.status) ? { voided: true } : {}),
    generic: {
      primaryFields: [{ key: 'ticket', label: 'TICKET', value: status.display_ticket }],
      headerFields: [
        { key: 'status', label: 'STATUS', value: statusKey(status.status), changeMessage: 'STATUS_CHANGE' },
      ],
      secondaryFields: secondary,
      auxiliaryFields: auxiliary,
      backFields: [{ key: 'link', label: 'LINK', value: `${cfg.appUrl}/v/${token}` }],
    },
  };
}

/**
 * The signed .pkpass bytes. changeMessage STATUS_CHANGE (which contains %@) shows the new value of the status field, so each
 * state change appears on the lock screen as STATUS_CHANGE with the localised state.
 */
export async function buildGuestPass(
  status: PassStatus,
  serial: string,
  token: string,
  cfg: PassConfig,
  signer: PassSigner,
): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = { ...PASS_IMAGES };
  for (const [lang, table] of Object.entries(STRINGS)) {
    files[`${lang}.lproj/pass.strings`] = stringsFile(table);
  }
  return await buildPkpass(passJson(status, serial, token, cfg), files, signer);
}
