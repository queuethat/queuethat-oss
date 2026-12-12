// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Clover API responses as documented at docs.clover.com (Customers API, OAuth v2). Hand-written from the
// reference, not recorded from a live account: no Clover account is used in this repo.
export const searchEmpty = { status: 200, body: { elements: [] } };
export const searchHit = {
  status: 200,
  body: { elements: [{ id: 'CUST1', metadata: { note: 'Prefers mornings' } }] },
};
export const created = { status: 200, body: { id: 'CUST2' } };
export const updated = { status: 200, body: { id: 'CUST1' } };
export const tokenOk = {
  status: 200,
  body: {
    access_token: 'new-access',
    refresh_token: 'new-refresh',
    access_token_expiration: 4070908800, // 2099-01-01
    refresh_token_expiration: 4102444800,
  },
};
export const unauthorized = {
  status: 401,
  body: { message: '401 Unauthorized', secret: 'secret detail' },
};
