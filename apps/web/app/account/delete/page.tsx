import { AccountScoped } from '../../../components/AccountScoped';
import { AccountDeleteClient } from './AccountDeleteClient';

/**
 * AURA-ACCOUNT-01-I1 (3.1-3.8) -- the in-app deletion screen (You -> Settings
 * -> Delete account, and the public /delete-account page after verification).
 * The server HTML holds no account data; the client renders for the VERIFIED
 * account only.
 */
export const dynamic = 'force-dynamic';

export default function AccountDeletePage() {
  return <AccountScoped verified>{(account) => <AccountDeleteClient account={account} />}</AccountScoped>;
}
