/** The phone's bottom tabs (U2, #212). */
export const PHONE_TABS = ['queue', 'today', 'inbox', 'more'] as const;
export type PhoneTab = (typeof PHONE_TABS)[number];

/** Height the bottom bar takes; the Call next dock sits above it (`--tabbar-h`). */
export const TABBAR_HEIGHT = '4rem';
