// Wallet localises a pass on the device from <lang>.lproj/pass.strings: field labels, field
// values that match a key, and change messages. The languages match the guest pages (EN/ES/DE/FR).
// Machine-translated like the rest of the guest copy; a native review is tracked with it.

export const STRING_KEYS = [
  'TICKET', 'STATUS', 'QUEUE', 'LOCATION', 'AHEAD', 'COUNTER', 'WAIT_MIN', 'LINK',
  'STATUS_WAITING', 'STATUS_CALLED', 'STATUS_SERVING', 'STATUS_DONE', 'STATUS_CHANGE',
] as const;
export type StringKey = (typeof STRING_KEYS)[number];

export const STRINGS: Record<'en' | 'es' | 'de' | 'fr', Record<StringKey, string>> = {
  en: {
    TICKET: 'TICKET', STATUS: 'STATUS', QUEUE: 'LINE', LOCATION: 'PLACE', AHEAD: 'AHEAD OF YOU',
    COUNTER: 'GO TO', WAIT_MIN: 'WAIT (MIN)', LINK: 'Live status',
    STATUS_WAITING: 'Waiting', STATUS_CALLED: 'Your turn', STATUS_SERVING: 'Being served', STATUS_DONE: 'Finished',
    STATUS_CHANGE: 'Queue update: %@',
  },
  es: {
    TICKET: 'TURNO', STATUS: 'ESTADO', QUEUE: 'FILA', LOCATION: 'LUGAR', AHEAD: 'ANTES DE TI',
    COUNTER: 'VE A', WAIT_MIN: 'ESPERA (MIN)', LINK: 'Estado en vivo',
    STATUS_WAITING: 'En espera', STATUS_CALLED: 'Es tu turno', STATUS_SERVING: 'Te están atendiendo', STATUS_DONE: 'Finalizado',
    STATUS_CHANGE: 'Actualización de la fila: %@',
  },
  de: {
    TICKET: 'NUMMER', STATUS: 'STATUS', QUEUE: 'SCHLANGE', LOCATION: 'ORT', AHEAD: 'VOR IHNEN',
    COUNTER: 'GEHEN SIE ZU', WAIT_MIN: 'WARTEZEIT (MIN)', LINK: 'Live-Status',
    STATUS_WAITING: 'Wartend', STATUS_CALLED: 'Sie sind dran', STATUS_SERVING: 'In Bearbeitung', STATUS_DONE: 'Abgeschlossen',
    STATUS_CHANGE: 'Warteschlange: %@',
  },
  fr: {
    TICKET: 'NUMÉRO', STATUS: 'STATUT', QUEUE: 'FILE', LOCATION: 'LIEU', AHEAD: 'AVANT VOUS',
    COUNTER: 'ALLEZ AU', WAIT_MIN: 'ATTENTE (MIN)', LINK: 'Statut en direct',
    STATUS_WAITING: 'En attente', STATUS_CALLED: 'À vous', STATUS_SERVING: 'En cours de service', STATUS_DONE: 'Terminé',
    STATUS_CHANGE: 'File d’attente : %@',
  },
};

/** The text of a pass.strings file. */
export function stringsFile(table: Record<StringKey, string>): Uint8Array {
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return new TextEncoder().encode(
    STRING_KEYS.map((k) => `"${k}" = "${esc(table[k])}";`).join('\n') + '\n',
  );
}
