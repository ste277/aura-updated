'use client';

import { AccountScoped } from '../../../components/AccountScoped';
import { AccountDeleteClient } from './AccountDeleteClient';

/**
 * AURA-ACCOUNT-01 B6 -- the client boundary of /account/delete. The `verified` AccountScoped boundary takes a
 * render function of the verified account; a function cannot cross from a Server Component to a Client Component
 * (React Server Components refuse to serialize it: HTTP 500 in a production build), so the render prop lives
 * here, on the client side -- the same shape as the other verified pages (Goals, Captures, Plan Day).
 */
export function AccountDeleteScreen() {
  return <AccountScoped verified>{(account) => <AccountDeleteClient account={account} />}</AccountScoped>;
}
