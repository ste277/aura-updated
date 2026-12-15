import type { Metadata } from 'next';
import { DeleteAccountPublicClient } from './DeleteAccountPublicClient';

/**
 * AURA-ACCOUNT-01-I1 (R2, section 5) -- the PUBLIC account-deletion page: no
 * sign-in or app needed. Linked from the Play listing's Data safety form, the
 * privacy policy and the app's help. Verifying the email with intent=delete
 * never creates an account; if one exists, the user continues on
 * /account/delete with a fresh session (recent authentication satisfied).
 */
export const metadata: Metadata = { title: 'Delete your Aura account' };

export default function DeleteAccountPublicPage() {
  return <DeleteAccountPublicClient />;
}
