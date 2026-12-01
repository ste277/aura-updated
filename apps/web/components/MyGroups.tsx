'use client';

/**
 * AURA-MG-02-I1 (63009) -- My Groups screens inside My People (design
 * AURA-MG-01 §3: S1 list, S2 group detail, S3 new / edit group), on the
 * merged MG-1 API (/api/groups*). Shown only while My Groups is effective:
 * the public flag NEXT_PUBLIC_AURA_MY_GROUPS AND the server's
 * `x-aura-my-groups: enabled` (which itself requires My People on the
 * server). Nothing here creates a migration, a Moment or a plan.
 *
 * Writes happen only on an explicit Save / Remove / Delete; each action is
 * guarded against double submission (in-flight ref + disabled button), and
 * every failure leaves the screen showing the server's state.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as theme from './theme';
import { colors, spacing, typography } from './theme';
import { SurfaceCard, PrimaryButton, SecondaryButton, DestructiveButton, EmptyState, FieldLabel, FieldHint, TextInput, ActivityChip } from './ui';
import {
  GROUP_KIND_OPTIONS,
  PEOPLE_GROUP_LIMIT_PER_OWNER,
  PEOPLE_GROUP_MEMBER_LIMIT,
  PEOPLE_GROUP_NAME_MAX,
  buildGroupCreateBody,
  buildGroupPatchBody,
  deleteGroupConfirmation,
  filterPeople,
  groupKindIcon,
  groupKindLabel,
  groupRequestErrorMessage,
  memberCountLabel,
  membershipChanged,
  uniqueSorted,
  withoutMember,
  type GroupDetail,
  type GroupListItem,
  type PeopleGroupKind,
  type PickablePerson,
} from '../lib/myGroupsUi';
import { boundFetch, DispatchCanceledError, StaleAccountCompletionError, type AccountBinding } from '../lib/accountBoundFetch';
import { ordinaryReadScope } from '../lib/sessionRead';
import { AccountUnavailableError, isBindingCurrent } from '../lib/accountSession';
import { reconcileCollection, scopeFromBinding, useLiveness, useOperationHost, type OperationScope } from '../lib/operationScope';
import { NOT_SENT_MESSAGE, REFRESH_FAILED_MESSAGE, UNCONFIRMED_WRITE_MESSAGE } from '../lib/writeOutcomeMessages';
import { isAttestedRejection, recordValidatorFor } from '../lib/writeOutcomeContract';

type Action = 'create' | 'update' | 'members' | 'delete' | 'load';

/**
 * AURA-ANDROID-REL-04 (#392; write-outcome contract agreed with AUTH #407, 2026-11-30) -- the outcome of one
 * Groups write, classified HERE (the one funnel) and nowhere else:
 *   not-sent     refused before dispatch while the operation's account is current -> NOT_SENT_MESSAGE
 *   rejected     a route-ATTESTED non-mutation (X-Aura-Write-Outcome: not-applied, lib/writeOutcomeContract.ts) -> its message
 *   unconfirmed  dispatched without a valid answer: a failure after dispatch, a 2xx whose body is unreadable or
 *                fails the COMPLETE record contract (recordValidatorFor, nested entries included), or any other
 *                non-2xx (unattested: 5xx, gateway / proxy answers even as JSON) -> UNCONFIRMED_WRITE_MESSAGE
 *   stale        the operation is no longer live (R25, lib/operationScope.ts): its account / session changed, or the
 *                screen or originating view unmounted, or the user navigated away -- refused before dispatch, aborted,
 *                or completed after that -> NO UI effect at all (callers return before any state change). A write that
 *                was already dispatched is NOT cancelled or reversed by this: the server may have applied it.
 *   canceled     R26 (39304 F1): the operation ended BEFORE dispatch (view unmounted, the user navigated away, while
 *                the request was still being prepared -- Web Locks check included): NOTHING WAS SENT -> no UI effect,
 *                nothing reported to the host (a dispatched write is never reported as canceled)
 *                40717: a CONFIRMED write whose view ended (account and session still valid) is still reported to
 *                the host (scope.persisted), which refreshes or marks stale the affected list -- nothing else.
 * CONFIRMED is the normal return: 2xx and the contract holds (a record for POST / PATCH / PUT; any 2xx, with or
 * without a body, for DELETE). Writes are never retried.
 */
type WriteOutcome = 'not-sent' | 'rejected' | 'unconfirmed' | 'stale' | 'canceled';
class GroupsWriteOutcomeError extends Error {
  constructor(readonly outcome: WriteOutcome, message: string) { super(message); }
}
/** No UI effect at all: the operation ended (stale) or was canceled before dispatch (canceled). */
const isStaleOutcome = (e: unknown) => e instanceof GroupsWriteOutcomeError && (e.outcome === 'stale' || e.outcome === 'canceled');
const isUnconfirmedOutcome = (e: unknown) => e instanceof GroupsWriteOutcomeError && e.outcome === 'unconfirmed';
const outcome = (o: WriteOutcome, message = o === 'unconfirmed' ? UNCONFIRMED_WRITE_MESSAGE : o === 'not-sent' ? NOT_SENT_MESSAGE : '') => new GroupsWriteOutcomeError(o, message);

/** The one place Groups requests are sent. Writes need the OperationScope captured at operation initiation (R25) and are
 * sent with boundFetch under its account binding; a GET with a scope is a reconciliation read bound to that operation
 * (same classification for staleness). Unbound GETs use the global account-bound wrapper. */
async function groupsRequest<T>(method: string, url: string, action: Action, body?: unknown, scope?: OperationScope): Promise<T> {
  const write = method !== 'GET';
  if (write && !scope) throw outcome('not-sent'); // never an unbound write
  if (scope && !scope.isLive()) throw outcome('canceled'); // the operation ended before dispatch: nothing is sent
  let res: Response;
  const init: RequestInit = { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined };
  try {
    // R26 (39304 F1): the shared dispatch guard -- the operation's eligibility is re-checked synchronously right before
    // the transport call, after the Web Locks check (boundFetch / runActivityOperation).
    res = scope ? await boundFetch(scope.binding, url, init, undefined, { eligible: () => scope.isLive() }) : await fetch(url, init);
  } catch (e) {
    if (e instanceof DispatchCanceledError) throw outcome('canceled'); // never sent
    if (scope && (e instanceof StaleAccountCompletionError || !scope.isLive())) throw outcome('stale');
    if (scope && e instanceof AccountUnavailableError) throw outcome('not-sent'); // refused before dispatch, account still current
    if (write) throw outcome('unconfirmed'); // the request may have reached the server
    throw new Error(groupRequestErrorMessage(null, null, action));
  }
  let data: any = null, readable = true;
  try { data = await res.json(); } catch { readable = false; }
  if (scope && !isBindingCurrent(scope.binding)) throw outcome('stale'); // the account / session changed: nothing at all
  /** The operation's view ended (unmounted, navigated away) while the answer was on its way: no view effect. */
  const ended = () => !!scope && !scope.isLive();
  const fail = (e: Error): never => { throw ended() ? outcome('stale') : e; };
  if (!res.ok) {
    // REJECTED only when the route ATTESTS the mutation did not occur (X-Aura-Write-Outcome: not-applied + a
    // documented status; lib/writeOutcomeContract.ts, owned by AUTH #407). Any other non-2xx -- gateway / proxy
    // answers even as JSON, any 5xx, an unattested 4xx -- is UNCONFIRMED.
    if (write && !isAttestedRejection(res)) fail(outcome('unconfirmed'));
    const m = groupRequestErrorMessage(res.status, readable ? data?.error : null, action);
    fail(write ? outcome('rejected', m) : new Error(m));
  }
  // CONFIRMED needs the COMPLETE record (nested entries included) for every write and detail read that returns one;
  // a successful DELETE / collection read needs none (a bodyless 204 is fine).
  const validate = recordValidatorFor(method, url);
  if (validate && (!readable || !validate(data))) {
    if (write) fail(outcome('unconfirmed'));
    fail(new Error(groupRequestErrorMessage(res.status, null, action))); // an invalid detail record is a load error (the per-action text), never a render
  }
  if (!validate && method === 'GET' && (!readable || data === null || typeof data !== 'object')) fail(new Error(groupRequestErrorMessage(res.status, null, action)));
  // CONFIRMED. 40717: the host learns of it even if this view ended (it refreshes or marks stale the list).
  if (write) scope!.persisted('GROUPS');
  if (ended()) throw outcome('stale');
  return data as T;
}

/** A single in-flight guard per screen: a second tap while a write is running does nothing. */
function useSingleFlight() {
  const busy = useRef(false);
  const [running, setRunning] = useState(false);
  const run = async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    try { await work(); } finally { busy.current = false; setRunning(false); }
  };
  return { running, run };
}

function GroupAvatar({ kind }: { kind: string }) {
  return (
    <span aria-hidden style={{ width: 36, height: 36, flex: '0 0 36px', borderRadius: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: colors.relationshipSoft, fontSize: 18 }}>
      {groupKindIcon(kind)}
    </span>
  );
}

// ---------------------------------------------------------------- S1 list

export function MyGroupsList({ groups, error, onNewGroup, onOpenGroup, onRetry }: {
  groups: GroupListItem[] | null;
  error: string;
  onNewGroup: () => void;
  onOpenGroup: (id: string) => void;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <SurfaceCard>
        <div role="alert" style={theme.errorBoxStyle}>{error}</div>
        <SecondaryButton onClick={onRetry} style={{ marginTop: spacing.md }}>Try again</SecondaryButton>
      </SurfaceCard>
    );
  }
  if (groups === null) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;
  if (groups.length === 0) {
    return (
      <SurfaceCard>
        <EmptyState
          title="Group the people you spend time with"
          description="Family, friends, colleagues — put people in groups so planning together takes one tap. People can be in more than one group."
          action={<PrimaryButton onClick={onNewGroup}>+ New group</PrimaryButton>}
        />
      </SurfaceCard>
    );
  }
  const atLimit = groups.length >= PEOPLE_GROUP_LIMIT_PER_OWNER;
  return (
    <>
      <div style={typography.sectionEyebrow}>Groups</div>
      {groups.map((g) => (
        <SurfaceCard key={g.id}>
          <button type="button" data-testid="group-row" onClick={() => onOpenGroup(g.id)} style={rowButtonStyle} aria-label={`${g.name}, ${groupKindLabel(g.kind)}, ${memberCountLabel(g.memberCount)}`}>
            <span style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minWidth: 0 }}>
              <GroupAvatar kind={g.kind} />
              <span style={{ minWidth: 0, textAlign: 'left' }}>
                <span style={{ display: 'block', fontSize: 15, fontWeight: 800, color: colors.textPrimary, overflowWrap: 'anywhere' }}>{g.name}</span>
                <span style={{ display: 'block', fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{groupKindLabel(g.kind)} · {memberCountLabel(g.memberCount)}</span>
              </span>
            </span>
            <span aria-hidden style={{ color: colors.textMuted, fontSize: 18 }}>›</span>
          </button>
        </SurfaceCard>
      ))}
      <PrimaryButton onClick={onNewGroup} disabled={atLimit} style={{ width: '100%' }}>+ New group</PrimaryButton>
      {atLimit && <FieldHint>You have {PEOPLE_GROUP_LIMIT_PER_OWNER} groups, the most you can have. Delete one to add another.</FieldHint>}
    </>
  );
}

// ---------------------------------------------------------------- S3 new / edit

export function GroupForm({ mode, group, onSaved, onCancel }: {
  mode: 'ADD' | 'EDIT';
  group?: GroupDetail;
  /** R25: `scope` is the saving operation's root scope (the host navigates with it and reconciles under it). */
  onSaved: (group: GroupDetail, scope?: OperationScope) => void;
  onCancel: () => void;
}) {
  const host = useOperationHost();
  const alive = useLiveness();
  const [name, setName] = useState(group?.name ?? '');
  const [kind, setKind] = useState<PeopleGroupKind>(group?.kind ?? 'OTHER');
  const [error, setError] = useState('');
  const { running, run } = useSingleFlight();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError('');
      const scope = host.begin(alive); // captured at initiation, before any await
      if (!scope) { setError(NOT_SENT_MESSAGE); return; }
      try {
        if (mode === 'ADD') {
          const b = buildGroupCreateBody(name, kind);
          if (!b.ok) { setError(b.error); return; }
          onSaved(await groupsRequest<GroupDetail>('POST', '/api/groups', 'create', b.body, scope), scope.root);
        } else {
          if (!group) return;
          const b = buildGroupPatchBody(group, name, kind);
          if (!b.ok) { setError(b.error); return; }
          // Nothing changed: nothing is sent.
          onSaved(b.body ? await groupsRequest<GroupDetail>('PATCH', `/api/groups/${group.id}`, 'update', b.body, scope) : group, scope.root);
        }
      } catch (err) {
        if (isStaleOutcome(err)) return; // the operation ended (account, unmount, Back): no result for this screen
        setError(err instanceof Error ? err.message : groupRequestErrorMessage(null, null, mode === 'ADD' ? 'create' : 'update'));
      }
    });
  };

  return (
    <form data-testid="group-form" onSubmit={submit} style={theme.surfaceCardStyle} noValidate>
      <div style={typography.sectionEyebrow}>{mode === 'ADD' ? 'New group' : 'Edit group'}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
        <div>
          <FieldLabel htmlFor="group-name">Name</FieldLabel>
          <TextInput id="group-name" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={PEOPLE_GROUP_NAME_MAX * 2} placeholder="Family, Cricket friends, Book club…" autoComplete="off" />
          <FieldHint>Up to {PEOPLE_GROUP_NAME_MAX} characters. Only you can see it.</FieldHint>
        </div>
        <div>
          <FieldLabel>Kind</FieldLabel>
          <div role="group" aria-label="Kind" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: 6 }}>
            {GROUP_KIND_OPTIONS.map((k) => (
              <ActivityChip key={k.value} label={k.label} icon={k.icon} selected={kind === k.value} onClick={() => setKind(k.value)} />
            ))}
          </div>
        </div>
        <PrimaryButton type="submit" disabled={running} style={{ width: '100%', marginTop: 4 }}>
          {running ? 'Saving…' : mode === 'ADD' ? 'Create group' : 'Save changes'}
        </PrimaryButton>
        <SecondaryButton onClick={onCancel} disabled={running} style={{ width: '100%' }}>Cancel</SecondaryButton>
        {error && <div role="alert" style={theme.errorBoxStyle}>{error}</div>}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- S2 detail

export function GroupDetailView({ groupId, people, onEdit, onDeleted, onOpenPerson, onChanged, onAddPeopleInMyPeople, onPlanMoment, origin, originBinding }: {
  groupId: string;
  /** Everyone in My People (for the picker); null while loading. */
  people: PickablePerson[] | null;
  onEdit: (group: GroupDetail) => void;
  /** R25: `scope` is the deleting operation's root scope (its own navigation back to the list follows it). */
  onDeleted: (scope?: OperationScope) => void;
  onOpenPerson: (personId: string) => void;
  /** After an UNCONFIRMED delete (it may be gone): the host refreshes its collection under the ORIGINATING operation's
   * scope (confirmed writes go through scope.persisted, 40717); a returned 'failed' (or a rejection) is shown here as the couldn't-refresh warning while this view is live. */
  onChanged: (scope?: OperationScope) => unknown;
  /** R25: the scope of the write that opened this view (after a save): its first read is bound to it. */
  origin?: OperationScope;
  /** R24 compatibility: a bare binding of the write that opened this view (wrapped as a scope). */
  originBinding?: AccountBinding;
  /** No one in My People yet: go and add someone. */
  onAddPeopleInMyPeople: () => void;
  /** AURA-MG-03: start a new Moment with this group selected. */
  onPlanMoment?: (groupId: string) => void;
}) {
  const host = useOperationHost();
  const alive = useLiveness();
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [picking, setPicking] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  /** R25: the scope every read of this view goes through -- the originating write's for the first read after a save,
   * the latest write's for a reconciliation. It is NEVER consumed by an effect run, so a StrictMode replay (or any
   * re-run) reads under the same operation, and a stale operation reads nothing: it never falls back to the current
   * account. */
  const readScope = useRef<OperationScope | null>(origin ?? (originBinding ? scopeFromBinding(originBinding) : null));
  /** R24 (F2) / R25: a failed RECONCILIATION -- this record's read after a write, or the host's collection refresh --
   * never replaces the view: the open picker, its unsaved selection and the write's outcome message stay; the
   * couldn't-refresh warning is shown alongside. */
  const [detailRefreshFailed, setDetailRefreshFailed] = useState(false);
  const [listRefreshFailed, setListRefreshFailed] = useState(false);
  const reconcileError = detailRefreshFailed || listRefreshFailed ? REFRESH_FAILED_MESSAGE : '';
  const hasRecord = useRef(false);
  /** Show what the server has now (never a guess), read under the operation's own scope; nothing once it ended. */
  const reloadVia = (scope: OperationScope) => { if (!scope.isLive()) return; readScope.current = scope; setReloadKey((k) => k + 1); };
  const refreshList = (scope: OperationScope) => reconcileCollection(onChanged, scope, () => setListRefreshFailed(true));
  const { running, run } = useSingleFlight();

  useEffect(() => {
    let cancelled = false;
    // A read that follows a write (or a save) goes through the ORIGINATING operation's scope: it is not dispatched,
    // and its answer is not applied, once that operation is no longer live (another account, a re-login, unmounted,
    // navigated away).
    const origin = readScope.current;
    if (origin && !origin.isLive()) return () => { cancelled = true; };
    const reconciling = hasRecord.current; // the record is on screen: this is a reconciliation, not the first load
    if (!reconciling) setLoadError('');
    void (async () => {
      // R26 (39304 F2): an ORDINARY read (no originating write) is bound to this view's session as well
      // (lib/sessionRead.ts), and every read is bound to THIS effect run: a StrictMode replay or an unmount cancels it
      // before dispatch (the funnel's dispatch guard), never falling back to another account.
      const base = origin ?? (await ordinaryReadScope());
      if (base === 'moved' || cancelled) return;
      const scope = base ? base.with(() => !cancelled) : undefined;
      try {
        const x = await groupsRequest<GroupDetail>('GET', `/api/groups/${groupId}`, 'load', undefined, scope);
        if (cancelled || (scope && !scope.isLive())) return;
        hasRecord.current = true; setDetailRefreshFailed(false); setGroup(x);
      } catch (e) {
        const err = e as Error;
        if (cancelled || isStaleOutcome(err) || (scope && !scope.isLive())) return;
        if (reconciling) setDetailRefreshFailed(true); else setLoadError(err.message); // AUTH #407's wording
      }
    })();
    return () => { cancelled = true; };
  }, [groupId, reloadKey]);

  const replaceMembers = (ids: string[], done?: string) => run(async () => {
    if (!group) return;
    setError('');
    setNotice('');
    setListRefreshFailed(false);
    const scope = host.begin(alive); // captured at initiation, before any await
    if (!scope) { setError(NOT_SENT_MESSAGE); return; }
    try {
      const updated = await groupsRequest<GroupDetail>('PUT', `/api/groups/${group.id}/members`, 'members', { memberIds: uniqueSorted(ids) }, scope);
      setGroup(updated);
      setPicking(false);
      if (done) setNotice(done);
      // 40717: the funnel reported the confirmed write (scope.persisted): the host marks the list stale (this detail
      // is the active view) and it loads when the user returns to it.
    } catch (err) {
      if (isStaleOutcome(err)) return; // the operation ended: no result (and no reload) for this screen
      setError(err instanceof Error ? err.message : groupRequestErrorMessage(null, null, 'members'));
      // Show what the server has now, never a guess.
      reloadVia(scope);
    }
  });

  const remove = () => run(async () => {
    if (!group) return;
    setError('');
    setListRefreshFailed(false);
    const scope = host.begin(alive); // captured at initiation, before any await
    if (!scope) { setError(NOT_SENT_MESSAGE); return; }
    try {
      await groupsRequest('DELETE', `/api/groups/${group.id}`, 'delete', undefined, scope);
      // 40717: the funnel marked the list stale (scope.persisted); this write's own navigation shows it, so it loads once.
      onDeleted(scope.root);
    } catch (err) {
      if (isStaleOutcome(err)) return; // the operation ended: no result for this screen
      setError(err instanceof Error ? err.message : groupRequestErrorMessage(null, null, 'delete'));
      // Unconfirmed: it may be gone -- show the server's state (through this operation's scope) and refresh the list.
      if (isUnconfirmedOutcome(err)) { reloadVia(scope); refreshList(scope); }
    }
  });

  if (loadError) return <SurfaceCard><div role="alert" style={theme.errorBoxStyle}>{loadError}</div></SurfaceCard>;
  if (!group) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;

  if (picking) {
    return (
      <>
      <MemberPicker
        group={group}
        people={people}
        saving={running}
        error={error}
        onSave={(ids) => replaceMembers(ids, 'Saved.')}
        onCancel={() => { setPicking(false); setError(''); }}
        onAddPeopleInMyPeople={onAddPeopleInMyPeople}
      />
      {reconcileError && <div role="alert" data-testid="reconcile-error" style={{ ...theme.errorBoxStyle, marginTop: spacing.sm }}>{reconcileError}</div>}
      </>
    );
  }

  const memberIds = group.members.map((m) => m.id);
  return (
    <>
      <SurfaceCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
          <GroupAvatar kind={group.kind} />
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: colors.textPrimary, overflowWrap: 'anywhere', margin: 0 }}>{group.name}</h2>
            <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{groupKindLabel(group.kind)} · {memberCountLabel(group.memberCount)}</div>
          </div>
        </div>
        <PrimaryButton onClick={() => { setNotice(''); setError(''); setPicking(true); }} disabled={running} style={{ marginTop: spacing.lg, width: '100%' }}>
          {group.memberCount === 0 ? 'Add people' : 'Add or remove people'}
        </PrimaryButton>
        {onPlanMoment && group.memberCount > 0 && (
          <SecondaryButton onClick={() => onPlanMoment(group.id)} disabled={running} style={{ marginTop: spacing.sm, width: '100%' }}>Plan a Moment with {group.name}</SecondaryButton>
        )}
        <SecondaryButton onClick={() => onEdit(group)} disabled={running} style={{ marginTop: spacing.sm }}>Edit</SecondaryButton>
      </SurfaceCard>

      {notice && <div role="status" style={{ fontSize: 12, color: colors.positive }}>{notice}</div>}
      {error && <div role="alert" style={theme.errorBoxStyle}>{error}</div>}
      {reconcileError && <div role="alert" data-testid="reconcile-error" style={{ ...theme.errorBoxStyle, marginTop: spacing.sm }}>{reconcileError}</div>}

      <SurfaceCard>
        <div style={typography.sectionEyebrow}>People</div>
        {group.members.length === 0 ? (
          <div data-testid="group-empty" style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.sm, lineHeight: 1.6 }}>
            No one in this group yet. Add people from My People — they stay in My People and can be in other groups too.
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: `${spacing.sm}px 0 0`, padding: 0, display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            {group.members.map((m) => (
              <li key={m.id} data-testid="group-member" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, minHeight: 44 }}>
                <button type="button" onClick={() => onOpenPerson(m.id)} style={{ ...theme.linkButtonStyle, textAlign: 'left', overflowWrap: 'anywhere', fontSize: 14, minHeight: 44 }}>{m.name}</button>
                <button type="button" aria-label={`Remove ${m.name} from ${group.name}`} disabled={running} onClick={() => replaceMembers(withoutMember(memberIds, m.id), `${m.name} was removed from ${group.name}.`)} style={removeButtonStyle}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>

      <SurfaceCard>
        {!confirmingDelete ? (
          <button type="button" onClick={() => setConfirmingDelete(true)} style={dangerLinkStyle}>Delete group →</button>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            <div data-testid="group-delete-confirm" style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>{deleteGroupConfirmation(group.name, group.memberCount)}</div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <DestructiveButton onClick={remove} disabled={running}>{running ? 'Deleting…' : 'Yes, delete group'}</DestructiveButton>
              <SecondaryButton onClick={() => setConfirmingDelete(false)} disabled={running}>Cancel</SecondaryButton>
            </div>
          </div>
        )}
      </SurfaceCard>
    </>
  );
}

// ---------------------------------------------------------------- member picker

function MemberPicker({ group, people, saving, error, onSave, onCancel, onAddPeopleInMyPeople }: {
  group: GroupDetail;
  people: PickablePerson[] | null;
  saving: boolean;
  error: string;
  onSave: (ids: string[]) => void;
  onCancel: () => void;
  onAddPeopleInMyPeople: () => void;
}) {
  const current = useMemo(() => group.members.map((m) => m.id), [group]);
  const [picked, setPicked] = useState<string[]>(current);
  const [query, setQuery] = useState('');
  const visible = useMemo(() => filterPeople(people ?? [], query), [people, query]);
  const pickedSet = new Set(picked);
  const atLimit = picked.length >= PEOPLE_GROUP_MEMBER_LIMIT;
  const changed = membershipChanged(current, picked);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : atLimit ? p : [...p, id]));

  if (people === null) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;

  return (
    <SurfaceCard>
      <div data-testid="member-picker">
        <div style={typography.sectionEyebrow}>People in {group.name}</div>
        {people.length === 0 ? (
          <EmptyState
            title="No one in My People yet"
            description="Add someone to My People first, then come back to put them in this group."
            action={<PrimaryButton onClick={onAddPeopleInMyPeople}>+ Add person</PrimaryButton>}
          />
        ) : (
          <>
            <div style={{ marginTop: spacing.md }}>
              <FieldLabel htmlFor="member-search" visuallyHidden>Search people</FieldLabel>
              <TextInput id="member-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people" autoComplete="off" />
            </div>
            <div style={{ fontSize: 12, color: colors.textFaint, marginTop: spacing.sm }} aria-live="polite">
              {picked.length} selected{atLimit ? ` · ${PEOPLE_GROUP_MEMBER_LIMIT} is the most a group can have` : ''}
            </div>
            {visible.length === 0 ? (
              <div data-testid="member-search-empty" style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.md }}>No one matches “{query.trim()}”.</div>
            ) : (
              <ul style={{ listStyle: 'none', margin: `${spacing.sm}px 0 0`, padding: 0 }}>
                {visible.map((p) => {
                  const checked = pickedSet.has(p.id);
                  return (
                    <li key={p.id}>
                      <label data-testid="member-option" style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minHeight: 44, cursor: 'pointer', fontSize: 14, color: colors.textPrimary }}>
                        <input type="checkbox" checked={checked} disabled={!checked && atLimit} onChange={() => toggle(p.id)} style={{ width: 20, height: 20, flex: '0 0 20px' }} />
                        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          {p.name}
                          {p.relationshipLabel && <span style={{ color: colors.textFaint, fontSize: 12 }}> · {p.relationshipLabel}</span>}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
        {error && <div role="alert" style={{ ...theme.errorBoxStyle, marginTop: spacing.md }}>{error}</div>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, marginTop: spacing.lg }}>
          {people.length > 0 && (
            <PrimaryButton onClick={() => onSave(picked)} disabled={saving || !changed} style={{ width: '100%' }}>
              {saving ? 'Saving…' : 'Save'}
            </PrimaryButton>
          )}
          <SecondaryButton onClick={onCancel} disabled={saving} style={{ width: '100%' }}>Cancel</SecondaryButton>
        </div>
      </div>
    </SurfaceCard>
  );
}

// ---------------------------------------------------------------- person detail

/** The groups a person is in, on their My People page (MG-01 J2). */
export function PersonGroupsSection({ personName, groups, onOpenGroup }: {
  personName: string;
  groups: Array<{ id: string; name: string; kind: string }>;
  onOpenGroup?: (groupId: string) => void;
}) {
  return (
    <SurfaceCard>
      <div data-testid="person-groups">
        <div style={typography.sectionEyebrow}>Groups</div>
        {groups.length === 0 ? (
          <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.sm }}>{personName} isn&apos;t in a group yet.</div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
            {groups.map((g) => (
              <ActivityChip key={g.id} label={g.name} icon={groupKindIcon(g.kind)} onClick={onOpenGroup ? () => onOpenGroup(g.id) : undefined} />
            ))}
          </div>
        )}
      </div>
    </SurfaceCard>
  );
}

const rowButtonStyle: React.CSSProperties = {
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: spacing.md,
  minHeight: 44,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  font: 'inherit',
};

const removeButtonStyle: React.CSSProperties = {
  minHeight: 44,
  padding: '0 12px',
  border: `1px solid ${colors.borderSubtle}`,
  borderRadius: 10,
  background: 'transparent',
  color: colors.textMuted,
  fontSize: 12,
  fontWeight: 750,
  cursor: 'pointer',
  flex: '0 0 auto',
};

const dangerLinkStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: theme.colors.danger,
  fontSize: 13,
  fontWeight: 850,
  cursor: 'pointer',
  padding: 0,
  minHeight: 44,
};
