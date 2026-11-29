import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Capability, capabilitiesOf, NO_CAPABILITIES } from './capabilities.tsx';

afterEach(cleanup);

describe('capabilities', () => {
  it('reads the list the database resolved; anything else promises nothing', () => {
    expect(capabilitiesOf({ capabilities: { texting: true } }).texting).toBe(true);
    expect(capabilitiesOf({ capabilities: { texting: false } }).texting).toBe(false);
    expect(capabilitiesOf({ capabilities: { texting: 'yes' } }).texting).toBe(false);
    expect(capabilitiesOf({ capabilities: null })).toEqual(NO_CAPABILITIES);
    expect(capabilitiesOf({})).toEqual(NO_CAPABILITIES);
    expect(capabilitiesOf(undefined)).toEqual(NO_CAPABILITIES);
  });

  it('shows what is behind a capability only where the location has it', () => {
    render(
      <>
        <Capability name="texting" of={{ capabilities: { texting: true } }} otherwise="no">
          <p>texts on</p>
        </Capability>
        <Capability name="texting" of={{ capabilities: { texting: false } }} otherwise="no texts">
          <p>hidden</p>
        </Capability>
      </>,
    );
    expect(screen.getByText('texts on')).toBeTruthy();
    expect(screen.queryByText('hidden')).toBeNull();
    expect(screen.getByText('no texts')).toBeTruthy();
  });
});
