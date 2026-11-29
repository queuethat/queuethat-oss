import { useMemo, type ReactNode } from 'react';

/**
 * What a location can do, as the database resolved it from the plan and setup
 * (`api.get_location_public(...).capabilities`, built by `private.location_capabilities`).
 * Add a capability in that function and here, then gate screens with `Capability` or
 * `useCapabilities`; no screen reads entitlements or plan names itself. See docs/capabilities.md.
 */
export const CAPABILITIES = ['texting'] as const;

export type CapabilityName = (typeof CAPABILITIES)[number];
export type Capabilities = Readonly<Record<CapabilityName, boolean>>;

/** The answer while the payload is loading or missing: nothing is promised. */
export const NO_CAPABILITIES: Capabilities = { texting: false };

/** The capabilities in a payload that carries them; a missing or malformed list means none. */
export function capabilitiesOf(
  payload: { capabilities?: unknown } | null | undefined,
): Capabilities {
  const raw = payload?.capabilities;
  if (!raw || typeof raw !== 'object') return NO_CAPABILITIES;
  const list = raw as Record<string, unknown>;
  return { texting: list.texting === true };
}

/** `capabilitiesOf`, stable between renders while the payload's list is unchanged. */
export function useCapabilities(
  payload: { capabilities?: unknown } | null | undefined,
): Capabilities {
  const texting = capabilitiesOf(payload).texting;
  return useMemo(() => ({ texting }), [texting]);
}

/**
 * Renders `children` when the location has the capability, else `otherwise` (nothing by default).
 * `of` is the payload the screen already loaded.
 */
export function Capability({
  name,
  of,
  otherwise = null,
  children,
}: {
  name: CapabilityName;
  of: { capabilities?: unknown } | null | undefined;
  otherwise?: ReactNode;
  children: ReactNode;
}) {
  return <>{useCapabilities(of)[name] ? children : otherwise}</>;
}
