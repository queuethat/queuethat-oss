// wallet-pass entry point. The logic and its contract are in handler.ts.
// Dormant (every request answers 404) until the Pass Type ID is configured:
//   WALLET_PASS_TYPE_ID, WALLET_TEAM_ID, WALLET_PASS_CERT, WALLET_PASS_KEY, WALLET_WWDR_CERT (PEM),
//   PUBLIC_URL (the web app origin). Optional: PUBLIC_FUNCTIONS_URL (else SUPABASE_URL/functions/v1).
import { createClient } from '@supabase/supabase-js';
import { supabaseDeps } from './deps.ts';
import { createObserver } from '../_shared/observe.ts';
import { createWalletHandler } from './handler.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const observe = createObserver('wallet-pass', Deno.env.get('SENTRY_DSN'));
const configured = ['WALLET_PASS_TYPE_ID', 'WALLET_TEAM_ID', 'WALLET_PASS_CERT', 'WALLET_PASS_KEY', 'WALLET_WWDR_CERT', 'PUBLIC_URL']
  .every((name) => Deno.env.get(name));

const handler = configured
  ? createWalletHandler({
      ...supabaseDeps(createClient, {
        url: env('SUPABASE_URL'),
        serviceRoleKey: env('SUPABASE_SERVICE_ROLE_KEY'),
      }),
      config: {
        passTypeId: env('WALLET_PASS_TYPE_ID'),
        teamId: env('WALLET_TEAM_ID'),
        webServiceUrl: `${Deno.env.get('PUBLIC_FUNCTIONS_URL') ?? `${env('SUPABASE_URL')}/functions/v1`}/wallet-pass`,
        appUrl: env('PUBLIC_URL').replace(/\/+$/, ''),
      },
      signer: {
        certificate: env('WALLET_PASS_CERT'),
        privateKey: env('WALLET_PASS_KEY'),
        intermediates: [env('WALLET_WWDR_CERT')],
      },
      log: observe.log,
      error: observe.error,
    })
  : () => Promise.resolve(new Response('not found', { status: 404 }));

Deno.serve(observe.serve(handler));
