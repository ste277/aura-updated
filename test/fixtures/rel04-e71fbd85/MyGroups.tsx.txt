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
import { boundFetch, captureAccountBinding, StaleAccountCompletionError, type AccountBinding } from '../lib/accountBoundFetch';
import { AccountUnavailableError, isBindingCurrent } from '../lib/accountSession';

type Action = 'create' | 'update' | 'members' | 'delete' | 'load';

/**
 * AURA-ANDROID-REL-04 (#392 integration of MG-02): the account changed while a group write was being made. The
 * write was refused before dispatch, or its completion arrived for another account: the caller shows NO result.
 */
class StaleGroupsOperation extends Error {}
const isStale = (e: unknown) => e instanceof StaleGroupsOperation;

/** The account binding for a write, captured when the user acts (null: no verified account -- nothing is sent). */
function bindWrite(): AccountBinding | null {
  try { return captureAccountBinding(); } catch { return null; }
}
/** Shown when a write cannot be bound (signing in or out, or the account is not verified yet): nothing was sent. */
const ACCOUNT_NOT_READY = 'Your sign-in is changing, so nothing was saved. Try again in a moment.';

/** One request to /api/groups*. Resolves with the JSON body or throws an
 * Error carrying the user-facing message.
 *
 * AURA-ANDROID-REL-04 (#392 integration of MG-02): every WRITE (POST / PATCH / PUT / DELETE) is bound to the account
 * captured when the operation started (`binding`, required) and sent with boundFetch: a write whose account is no
 * longer current is refused before dispatch, and a completion that arrives after the account changed is reported
 * as StaleGroupsOperation so no screen shows its result. Reads use the global account-bound fetch wrapper. */
async function groupsRequest<T>(method: string, url: string, action: Action, body?: unknown, binding?: AccountBinding): Promise<T> {
  const write = method !== 'GET';
  if (write && !binding) throw new Error(groupRequestErrorMessage(null, null, action)); // never an unbound write
  let res: Response;
  const init: RequestInit = { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined };
  try {
    res = write ? await boundFetch(binding!, url, init) : await fetch(url, init);
  } catch (e) {
    // refused before dispatch, completed for another account, or aborted because the account changed: no result
    if (write && (e instanceof StaleAccountCompletionError || e instanceof AccountUnavailableError || !isBindingCurrent(binding!))) throw new StaleGroupsOperation();
    throw new Error(groupRequestErrorMessage(null, null, action));
  }
  const data = await res.json().catch(() => null);
  if (write && !isBindingCurrent(binding!)) throw new StaleGroupsOperation(); // the account changed while the body was read
  if (!res.ok) throw new Error(groupRequestErrorMessage(res.status, data?.error, action));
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
  onSaved: (group: GroupDetail) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [kind, setKind] = useState<PeopleGroupKind>(group?.kind ?? 'OTHER');
  const [error, setError] = useState('');
  const { running, run } = useSingleFlight();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError('');
      const binding = bindWrite();
      if (!binding) { setError(ACCOUNT_NOT_READY); return; }
      try {
        if (mode === 'ADD') {
          const b = buildGroupCreateBody(name, kind);
          if (!b.ok) { setError(b.error); return; }
          onSaved(await groupsRequest<GroupDetail>('POST', '/api/groups', 'create', b.body, binding));
        } else {
          if (!group) return;
          const b = buildGroupPatchBody(group, name, kind);
          if (!b.ok) { setError(b.error); return; }
          // Nothing changed: nothing is sent.
          onSaved(b.body ? await groupsRequest<GroupDetail>('PATCH', `/api/groups/${group.id}`, 'update', b.body, binding) : group);
        }
      } catch (err) {
        if (isStale(err)) return; // the account changed: no result for this screen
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

export function GroupDetailView({ groupId, people, onEdit, onDeleted, onOpenPerson, onChanged, onAddPeopleInMyPeople, onPlanMoment }: {
  groupId: string;
  /** Everyone in My People (for the picker); null while loading. */
  people: PickablePerson[] | null;
  onEdit: (group: GroupDetail) => void;
  onDeleted: () => void;
  onOpenPerson: (personId: string) => void;
  /** Membership or details changed: the list's counts should refresh. */
  onChanged: () => void;
  /** No one in My People yet: go and add someone. */
  onAddPeopleInMyPeople: () => void;
  /** AURA-MG-03: start a new Moment with this group selected. */
  onPlanMoment?: (groupId: string) => void;
}) {
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [picking, setPicking] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const { running, run } = useSingleFlight();

  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    groupsRequest<GroupDetail>('GET', `/api/groups/${groupId}`, 'load')
      .then((g) => { if (!cancelled) setGroup(g); })
      .catch((err: Error) => { if (!cancelled) setLoadError(err.message); });
    return () => { cancelled = true; };
  }, [groupId, reloadKey]);

  const replaceMembers = (ids: string[], done?: string) => run(async () => {
    if (!group) return;
    setError('');
    setNotice('');
    const binding = bindWrite();
    if (!binding) { setError(ACCOUNT_NOT_READY); return; }
    try {
      const updated = await groupsRequest<GroupDetail>('PUT', `/api/groups/${group.id}/members`, 'members', { memberIds: uniqueSorted(ids) }, binding);
      setGroup(updated);
      setPicking(false);
      if (done) setNotice(done);
      onChanged();
    } catch (err) {
      if (isStale(err)) return; // the account changed: no result (and no reload) for this screen
      setError(err instanceof Error ? err.message : groupRequestErrorMessage(null, null, 'members'));
      // Show what the server has now, never a guess.
      setReloadKey((k) => k + 1);
    }
  });

  const remove = () => run(async () => {
    if (!group) return;
    setError('');
    const binding = bindWrite();
    if (!binding) { setError(ACCOUNT_NOT_READY); return; }
    try {
      await groupsRequest('DELETE', `/api/groups/${group.id}`, 'delete', undefined, binding);
      onChanged();
      onDeleted();
    } catch (err) {
      if (isStale(err)) return; // the account changed: no result for this screen
      setError(err instanceof Error ? err.message : groupRequestErrorMessage(null, null, 'delete'));
    }
  });

  if (loadError) return <SurfaceCard><div role="alert" style={theme.errorBoxStyle}>{loadError}</div></SurfaceCard>;
  if (!group) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;

  if (picking) {
    return (
      <MemberPicker
        group={group}
        people={people}
        saving={running}
        error={error}
        onSave={(ids) => replaceMembers(ids, 'Saved.')}
        onCancel={() => { setPicking(false); setError(''); }}
        onAddPeopleInMyPeople={onAddPeopleInMyPeople}
      />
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
