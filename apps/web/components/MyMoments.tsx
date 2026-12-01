'use client';

/**
 * AURA-MG-03-I1 (63014) -- Moments inside My People: a Moments list, a New /
 * Edit Moment form, a participant picker with a live, deduplicated preview,
 * and a Moment page. Shown only while My Groups is effective (Moments share
 * the My Groups switches, MG-D8). No time, no plans, no sharing (MG-4+).
 *
 * Every write goes through momentsRequest and is single-flight. ACCOUNT
 * BINDING (owner-confirmed for #392 integration): like groupsRequest in
 * MyGroups.tsx, momentsRequest is the one place where Moment writes are sent,
 * so binding them to the account captured when the operation starts is a
 * change in this one function.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as theme from './theme';
import { colors, spacing, typography } from './theme';
import { SurfaceCard, PrimaryButton, SecondaryButton, DestructiveButton, EmptyState, FieldLabel, FieldHint, TextInput, TextAreaInput, ActivityChip } from './ui';
import { groupKindIcon } from '../lib/myGroupsUi';
import {
  MOMENT_ACTIVITY_SHORTLIST,
  MOMENT_DESCRIPTION_MAX,
  MOMENT_GROUP_LIMIT,
  MOMENT_PARTICIPANT_LIMIT,
  MOMENT_TITLE_MAX,
  buildMomentCreateBody,
  buildMomentPatchBody,
  buildParticipantPreview,
  buildParticipantsBody,
  deleteMomentConfirmation,
  momentActivityLabel,
  momentRequestErrorMessage,
  momentWithLine,
  orderedMomentActivities,
  participantsChanged,
  previewSourceLabel,
  removeFromPreview,
  selectionFromMoment,
  toggleGroup,
  togglePerson,
  type MomentDetailView,
  type MomentListView,
  type MomentPersonRef,
  type ParticipantSelection,
  type PreviewRow,
} from '../lib/myMomentsUi';
import { boundFetch, DispatchCanceledError, StaleAccountCompletionError, type AccountBinding } from '../lib/accountBoundFetch';
import { ordinaryReadScope } from '../lib/sessionRead';
import { AccountUnavailableError, isBindingCurrent } from '../lib/accountSession';
import { reconcileCollection, scopeFromBinding, useLiveness, useOperationHost, type OperationScope } from '../lib/operationScope';
import { NOT_SENT_MESSAGE, REFRESH_FAILED_MESSAGE, UNCONFIRMED_WRITE_MESSAGE } from '../lib/writeOutcomeMessages';
import { isAttestedRejection, recordValidatorFor } from '../lib/writeOutcomeContract';

type Action = 'create' | 'update' | 'participants' | 'delete' | 'load';

/**
 * AURA-ANDROID-REL-04 (#392; write-outcome contract agreed with AUTH #407, 2026-11-30) -- the outcome of one
 * Moments write, classified HERE (the one funnel) and nowhere else:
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
class MomentsWriteOutcomeError extends Error {
  constructor(readonly outcome: WriteOutcome, message: string) { super(message); }
}
/** No UI effect at all: the operation ended (stale) or was canceled before dispatch (canceled). */
const isStaleOutcome = (e: unknown) => e instanceof MomentsWriteOutcomeError && (e.outcome === 'stale' || e.outcome === 'canceled');
const isUnconfirmedOutcome = (e: unknown) => e instanceof MomentsWriteOutcomeError && e.outcome === 'unconfirmed';
const outcome = (o: WriteOutcome, message = o === 'unconfirmed' ? UNCONFIRMED_WRITE_MESSAGE : o === 'not-sent' ? NOT_SENT_MESSAGE : '') => new MomentsWriteOutcomeError(o, message);

/** The one place Moments requests are sent. Writes need the OperationScope captured at operation initiation (R25) and are
 * sent with boundFetch under its account binding; a GET with a scope is a reconciliation read bound to that operation
 * (same classification for staleness). Unbound GETs use the global account-bound wrapper. */
async function momentsRequest<T>(method: string, url: string, action: Action, body?: unknown, scope?: OperationScope): Promise<T> {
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
    throw new Error(momentRequestErrorMessage(null, null, action));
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
    const m = momentRequestErrorMessage(res.status, readable ? data?.error : null, action);
    fail(write ? outcome('rejected', m) : new Error(m));
  }
  // CONFIRMED needs the COMPLETE record (nested entries included) for every write and detail read that returns one;
  // a successful DELETE / collection read needs none (a bodyless 204 is fine).
  const validate = recordValidatorFor(method, url);
  if (validate && (!readable || !validate(data))) {
    if (write) fail(outcome('unconfirmed'));
    fail(new Error(momentRequestErrorMessage(res.status, null, action))); // an invalid detail record is a load error (the per-action text), never a render
  }
  if (!validate && method === 'GET' && (!readable || data === null || typeof data !== 'object')) fail(new Error(momentRequestErrorMessage(res.status, null, action)));
  // CONFIRMED. 40717: the host learns of it even if this view ended (it refreshes or marks stale the list).
  if (write) scope!.persisted('MOMENTS');
  if (ended()) throw outcome('stale');
  return data as T;
}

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

export interface GroupOption { id: string; name: string; kind: string; memberCount: number }

// ---------------------------------------------------------------- list

export function MyMomentsList({ moments, error, onNew, onOpen, onRetry, canCreate, unavailable = false }: {
  moments: MomentListView[] | null;
  error: string;
  /** R26 (39304 F3): the server answered that Moments are switched off -- not loading, not empty, not failed. */
  unavailable?: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRetry: () => void;
  /** False when My People is empty (nobody to plan with yet). */
  canCreate: boolean;
}) {
  if (error) {
    return (
      <SurfaceCard>
        <div role="alert" style={theme.errorBoxStyle}>{error}</div>
        <SecondaryButton onClick={onRetry} style={{ marginTop: spacing.md }}>Try again</SecondaryButton>
      </SurfaceCard>
    );
  }
  if (unavailable) return <SurfaceCard><div data-testid="moments-unavailable" style={{ fontSize: 13, color: colors.textSecondary }}>Moments aren&apos;t available right now.</div></SurfaceCard>;
  if (moments === null) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;
  if (moments.length === 0) {
    return (
      <SurfaceCard>
        <EmptyState
          title="Plan something together"
          description={canCreate ? 'A family dinner, a movie night, a trip — start a Moment with a group or a few people. Picking a time comes later.' : 'Add someone to My People first, then plan a Moment with them.'}
          action={canCreate ? <PrimaryButton onClick={onNew}>+ New Moment</PrimaryButton> : undefined}
        />
      </SurfaceCard>
    );
  }
  return (
    <>
      <div style={typography.sectionEyebrow}>Moments</div>
      {moments.map((m) => {
        const act = momentActivityLabel(m.activityId);
        return (
          <SurfaceCard key={m.id}>
            <button type="button" data-testid="moment-row" onClick={() => onOpen(m.id)} style={rowButtonStyle}>
              <span style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minWidth: 0 }}>
                <span aria-hidden style={iconStyle}>{act?.icon ?? '✨'}</span>
                <span style={{ minWidth: 0, textAlign: 'left' }}>
                  <span style={{ display: 'block', fontSize: 15, fontWeight: 800, color: colors.textPrimary, overflowWrap: 'anywhere' }}>{m.title}</span>
                  <span style={{ display: 'block', fontSize: 12, color: colors.textFaint, marginTop: 3, overflowWrap: 'anywhere' }}>{momentWithLine(m)}</span>
                </span>
              </span>
              <span aria-hidden style={{ color: colors.textMuted, fontSize: 18 }}>›</span>
            </button>
          </SurfaceCard>
        );
      })}
      <PrimaryButton onClick={onNew} disabled={!canCreate} style={{ width: '100%' }}>+ New Moment</PrimaryButton>
    </>
  );
}

// ---------------------------------------------------------------- participant picker

/** Loads (and caches) the members of each selected group. */
function useGroupMembers(groupIds: string[]) {
  const [members, setMembers] = useState<Map<string, MomentPersonRef[]>>(new Map());
  const [error, setError] = useState('');
  const key = [...groupIds].sort().join(',');
  useEffect(() => {
    let cancelled = false;
    const missing = groupIds.filter((id) => !members.has(id));
    if (missing.length === 0) return;
    void (async () => {
      // R26 (39304 F2): bound to this view's session and to this effect run (lib/sessionRead.ts; dispatch-guarded).
      const base = await ordinaryReadScope();
      if (base === 'moved' || cancelled) return;
      const scope = base ? base.with(() => !cancelled) : undefined;
      try {
        const pairs = await Promise.all(missing.map((id) => momentsRequest<{ members: MomentPersonRef[] }>('GET', `/api/groups/${id}`, 'load', undefined, scope).then((g) => [id, g.members.map((m) => ({ id: m.id, name: m.name }))] as const)));
        if (!cancelled && (!scope || scope.isLive())) setMembers((prev) => new Map([...prev, ...pairs]));
      } catch (e) {
        if (cancelled || isStaleOutcome(e) || (scope && !scope.isLive())) return;
        setError('Could not load the people in a selected group. Please try again.');
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { members, error, loading: groupIds.some((id) => !members.has(id)) && !error };
}

function ParticipantPicker({ sel, setSel, people, groups, historical, preview, membersLoading, membersError }: {
  sel: ParticipantSelection;
  setSel: (s: ParticipantSelection) => void;
  people: MomentPersonRef[];
  groups: GroupOption[];
  historical: MomentDetailView['groups'];
  preview: PreviewRow[];
  membersLoading: boolean;
  membersError: string;
}) {
  const [query, setQuery] = useState('');
  const q = query.normalize('NFC').trim().toLowerCase();
  const visiblePeople = q ? people.filter((p) => p.name.normalize('NFC').toLowerCase().includes(q)) : people;
  const chosen = new Set(sel.personIds);
  const keptGroupHistory = historical.filter((g) => g.removed && sel.keepRemovedIds.includes(g.id));
  return (
    <div data-testid="participant-picker" style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      {groups.length > 0 && (
        <div>
          <FieldLabel>Groups</FieldLabel>
          <div role="group" aria-label="Groups" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: 6 }}>
            {groups.map((g) => (
              <ActivityChip key={g.id} label={`${g.name} (${g.memberCount})`} icon={groupKindIcon(g.kind)} selected={sel.groupIds.includes(g.id)}
                onClick={() => { if (sel.groupIds.includes(g.id) || sel.groupIds.length < MOMENT_GROUP_LIMIT) setSel(toggleGroup(sel, g.id)); }} />
            ))}
            {keptGroupHistory.map((g) => (
              <ActivityChip key={g.id} label={`${g.name} (removed group) ✕`} selected onClick={() => setSel({ ...sel, keepRemovedIds: sel.keepRemovedIds.filter((id) => id !== g.id) })} />
            ))}
          </div>
        </div>
      )}
      <div>
        <FieldLabel htmlFor="moment-person-search">People</FieldLabel>
        <TextInput id="moment-person-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people" autoComplete="off" />
        <ul style={{ listStyle: 'none', margin: `${spacing.sm}px 0 0`, padding: 0, maxHeight: 280, overflowY: 'auto' }}>
          {visiblePeople.map((p) => (
            <li key={p.id}>
              <label data-testid="moment-person-option" style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minHeight: 44, cursor: 'pointer', fontSize: 14, color: colors.textPrimary }}>
                <input type="checkbox" checked={chosen.has(p.id)} onChange={() => setSel(togglePerson(sel, p.id))} style={{ width: 20, height: 20, flex: '0 0 20px' }} />
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{p.name}</span>
              </label>
            </li>
          ))}
          {visiblePeople.length === 0 && <li style={{ fontSize: 13, color: colors.textSecondary }}>No one matches “{query.trim()}”.</li>}
        </ul>
      </div>
      <div data-testid="participant-preview" aria-live="polite">
        <div style={typography.sectionEyebrow}>Who&apos;s in ({preview.length})</div>
        {membersLoading && <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 6 }}>Loading group members…</div>}
        {membersError && <div role="alert" style={{ ...theme.errorBoxStyle, marginTop: 6 }}>{membersError}</div>}
        {preview.length === 0 ? (
          <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 6 }}>Choose a group or some people. Someone in two groups is only counted once.</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: `${spacing.sm}px 0 0`, padding: 0 }}>
            {preview.map((r) => (
              <li key={r.key} data-testid="preview-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, minHeight: 44 }}>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere', fontSize: 14, color: r.removed ? colors.textMuted : colors.textPrimary }}>
                  {r.name}
                  <span style={{ fontSize: 12, color: colors.textFaint }}>
                    {r.removed ? ' · removed from My People' : r.via.length ? ` · ${r.via.map(previewSourceLabel).join(', ')}` : ''}
                  </span>
                </span>
                <button type="button" aria-label={`Take ${r.name} out`} onClick={() => setSel(removeFromPreview(sel, r))} style={smallButtonStyle}>Take out</button>
              </li>
            ))}
          </ul>
        )}
        {preview.length > MOMENT_PARTICIPANT_LIMIT && <FieldHint>{MOMENT_PARTICIPANT_LIMIT} people is the most a Moment can have.</FieldHint>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- new / edit form

export function MomentForm({ mode, moment, people, groups, initialGroupId, onSaved, onCancel }: {
  mode: 'ADD' | 'EDIT';
  moment?: MomentDetailView;
  people: MomentPersonRef[];
  groups: GroupOption[];
  /** "Plan a moment" from a group page starts with that group selected. */
  initialGroupId?: string;
  /** R25: `scope` is the saving operation's root scope (the host navigates with it and reconciles under it). */
  onSaved: (m: MomentDetailView, scope?: OperationScope) => void;
  onCancel: () => void;
}) {
  const host = useOperationHost();
  const alive = useLiveness();
  const [title, setTitle] = useState(moment?.title ?? '');
  const [description, setDescription] = useState(moment?.description ?? '');
  const [activityId, setActivityId] = useState<string | null>(moment?.activityId ?? null);
  const [allActivities, setAllActivities] = useState(false);
  const activities = orderedMomentActivities();
  // The shortlist, plus the selected activity if it is further down.
  const shown = allActivities ? activities : activities.filter((id, i) => i < MOMENT_ACTIVITY_SHORTLIST || id === activityId);
  const [sel, setSel] = useState<ParticipantSelection>({ groupIds: initialGroupId ? [initialGroupId] : [], personIds: [], excludedPersonIds: [], keepRemovedIds: [] });
  const [error, setError] = useState('');
  const { running, run } = useSingleFlight();
  const { members, loading, error: membersError } = useGroupMembers(mode === 'ADD' ? sel.groupIds : []);
  const preview = useMemo(() => buildParticipantPreview(sel, people, groups, members), [sel, people, groups, members]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError('');
      const scope = host.begin(alive); // captured at initiation, before any await
      if (!scope) { setError(NOT_SENT_MESSAGE); return; }
      try {
        if (mode === 'ADD') {
          if (loading) { setError('Still loading group members. Try again in a moment.'); return; }
          const b = buildMomentCreateBody({ title, description, activityId }, preview, sel);
          if (!b.ok) { setError(b.error); return; }
          onSaved(await momentsRequest<MomentDetailView>('POST', '/api/moments', 'create', b.body, scope), scope.root);
        } else if (moment) {
          const b = buildMomentPatchBody(moment, { title, description, activityId });
          if (!b.ok) { setError(b.error); return; }
          onSaved(b.body ? await momentsRequest<MomentDetailView>('PATCH', `/api/moments/${moment.id}`, 'update', b.body, scope) : moment, scope.root);
        }
      } catch (err) {
        if (isStaleOutcome(err)) return; // the operation ended (account, unmount, Back): no result for this screen
        setError(err instanceof Error ? err.message : momentRequestErrorMessage(null, null, mode === 'ADD' ? 'create' : 'update'));
      }
    });
  };

  return (
    <form data-testid="moment-form" onSubmit={submit} style={theme.surfaceCardStyle} noValidate>
      <div style={typography.sectionEyebrow}>{mode === 'ADD' ? 'New Moment' : 'Edit Moment'}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
        <div>
          <FieldLabel htmlFor="moment-title">What is it?</FieldLabel>
          <TextInput id="moment-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={MOMENT_TITLE_MAX * 2} placeholder="Family dinner, Movie night, Goa trip…" autoComplete="off" />
        </div>
        <div>
          <FieldLabel>Kind of activity (optional)</FieldLabel>
          <div role="group" aria-label="Kind of activity" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: 6 }}>
            {shown.map((id) => {
              const a = momentActivityLabel(id)!;
              return <ActivityChip key={id} label={a.title} icon={a.icon} selected={activityId === id} onClick={() => setActivityId(activityId === id ? null : id)} />;
            })}
          </div>
          {!allActivities && activities.length > shown.length && (
            <button type="button" onClick={() => setAllActivities(true)} style={{ ...theme.linkButtonStyle, marginTop: spacing.sm, minHeight: 44 }}>More activities ({activities.length - shown.length})</button>
          )}
        </div>
        <div>
          <FieldLabel htmlFor="moment-description">Notes (optional)</FieldLabel>
          <TextAreaInput id="moment-description" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={MOMENT_DESCRIPTION_MAX * 2} />
          <FieldHint>Only you can see this.</FieldHint>
        </div>
        {mode === 'ADD' && (
          <ParticipantPicker sel={sel} setSel={setSel} people={people} groups={groups} historical={[]} preview={preview} membersLoading={loading} membersError={membersError} />
        )}
        <PrimaryButton type="submit" disabled={running} style={{ width: '100%', marginTop: 4 }}>
          {running ? 'Saving…' : mode === 'ADD' ? 'Save Moment' : 'Save changes'}
        </PrimaryButton>
        <SecondaryButton onClick={onCancel} disabled={running} style={{ width: '100%' }}>Cancel</SecondaryButton>
        {error && <div role="alert" style={theme.errorBoxStyle}>{error}</div>}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Moment page

export function MomentDetail({ momentId, people, groups, onEdit, onDeleted, onChanged, onOpenPerson, origin, originBinding }: {
  momentId: string;
  people: MomentPersonRef[];
  groups: GroupOption[];
  onEdit: (m: MomentDetailView) => void;
  /** R25: `scope` is the deleting operation's root scope (its own navigation back to the list follows it). */
  onDeleted: (scope?: OperationScope) => void;
  /** After an UNCONFIRMED delete (it may be gone): the host refreshes its collection under the ORIGINATING operation's
   * scope (confirmed writes go through scope.persisted, 40717); a returned 'failed' (or a rejection)
   * is shown here as the couldn't-refresh warning while this view is live. */
  onChanged: (scope?: OperationScope) => unknown;
  /** R25: the scope of the write that opened this view (after a save): its first read is bound to it. */
  origin?: OperationScope;
  /** R24 compatibility: a bare binding of the write that opened this view (wrapped as a scope). */
  originBinding?: AccountBinding;
  onOpenPerson: (personId: string) => void;
}) {
  const host = useOperationHost();
  const alive = useLiveness();
  const [moment, setMoment] = useState<MomentDetailView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingPeople, setEditingPeople] = useState(false);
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
  const [sel, setSel] = useState<ParticipantSelection | null>(null);
  const { members, loading, error: membersError } = useGroupMembers(editingPeople && sel ? sel.groupIds : []);
  const preview = useMemo(() => (sel && moment ? buildParticipantPreview(sel, people, groups, members, moment.participants) : []), [sel, moment, people, groups, members]);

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
        const x = await momentsRequest<MomentDetailView>('GET', `/api/moments/${momentId}`, 'load', undefined, scope);
        if (cancelled || (scope && !scope.isLive())) return;
        hasRecord.current = true; setDetailRefreshFailed(false); setMoment(x);
      } catch (e) {
        const err = e as Error;
        if (cancelled || isStaleOutcome(err) || (scope && !scope.isLive())) return;
        if (reconciling) setDetailRefreshFailed(true); else setLoadError(err.message); // AUTH #407's wording
      }
    })();
    return () => { cancelled = true; };
  }, [momentId, reloadKey]);

  const saveParticipants = () => run(async () => {
    if (!moment || !sel) return;
    setError('');
    setListRefreshFailed(false);
    const scope = host.begin(alive); // captured at initiation, before any await
    if (!scope) { setError(NOT_SENT_MESSAGE); return; }
    if (loading) { setError('Still loading group members. Try again in a moment.'); return; }
    const b = buildParticipantsBody(preview, sel);
    if (!b.ok) { setError(b.error); return; }
    if (!participantsChanged(moment, b.body)) { setEditingPeople(false); return; }
    try {
      const updated = await momentsRequest<MomentDetailView>('PUT', `/api/moments/${moment.id}/participants`, 'participants', b.body, scope);
      setMoment(updated);
      setEditingPeople(false);
      setNotice('Saved.');
      // 40717: the funnel reported the confirmed write (scope.persisted): the host marks the list stale (this detail
      // is the active view) and it loads when the user returns to it.
    } catch (err) {
      if (isStaleOutcome(err)) return; // the operation ended: no result (and no reload) for this screen
      setError(err instanceof Error ? err.message : momentRequestErrorMessage(null, null, 'participants'));
      reloadVia(scope);
    }
  });

  const remove = () => run(async () => {
    if (!moment) return;
    setError('');
    setListRefreshFailed(false);
    const scope = host.begin(alive); // captured at initiation, before any await
    if (!scope) { setError(NOT_SENT_MESSAGE); return; }
    try {
      await momentsRequest('DELETE', `/api/moments/${moment.id}`, 'delete', undefined, scope);
      // 40717: the funnel marked the list stale (scope.persisted); this write's own navigation shows it, so it loads once.
      onDeleted(scope.root);
    } catch (err) {
      if (isStaleOutcome(err)) return; // the operation ended: no result for this screen
      setError(err instanceof Error ? err.message : momentRequestErrorMessage(null, null, 'delete'));
      // Unconfirmed: it may be gone -- show the server's state (through this operation's scope) and refresh the list.
      if (isUnconfirmedOutcome(err)) { reloadVia(scope); refreshList(scope); }
    }
  });

  if (loadError) return <SurfaceCard><div role="alert" style={theme.errorBoxStyle}>{loadError}</div></SurfaceCard>;
  if (!moment) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;

  if (editingPeople && sel) {
    return (
      <SurfaceCard>
        <div style={typography.sectionEyebrow}>People in {moment.title}</div>
        <FieldHint>Changing groups later never changes a saved Moment — only this does.</FieldHint>
        <div style={{ marginTop: spacing.md }}>
          <ParticipantPicker sel={sel} setSel={setSel} people={people} groups={groups} historical={moment.groups} preview={preview} membersLoading={loading} membersError={membersError} />
        </div>
        {error && <div role="alert" style={{ ...theme.errorBoxStyle, marginTop: spacing.md }}>{error}</div>}
        {reconcileError && <div role="alert" data-testid="reconcile-error" style={{ ...theme.errorBoxStyle, marginTop: spacing.sm }}>{reconcileError}</div>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, marginTop: spacing.lg }}>
          <PrimaryButton onClick={saveParticipants} disabled={running} style={{ width: '100%' }}>{running ? 'Saving…' : 'Save people'}</PrimaryButton>
          <SecondaryButton onClick={() => { setEditingPeople(false); setError(''); }} disabled={running} style={{ width: '100%' }}>Cancel</SecondaryButton>
        </div>
      </SurfaceCard>
    );
  }

  const act = momentActivityLabel(moment.activityId);
  const liveCount = moment.participants.length;
  return (
    <>
      <SurfaceCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
          <span aria-hidden style={iconStyle}>{act?.icon ?? '✨'}</span>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: colors.textPrimary, overflowWrap: 'anywhere', margin: 0 }}>{moment.title}</h2>
            <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{act ? `${act.title} · ` : ''}{liveCount === 1 ? '1 person' : `${liveCount} people`}</div>
          </div>
        </div>
        {moment.description && <div data-testid="moment-description" style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.md, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{moment.description}</div>}
        <FieldHint>Picking a time for this comes in a later update.</FieldHint>
        <PrimaryButton onClick={() => { setNotice(''); setError(''); setSel(selectionFromMoment(moment)); setEditingPeople(true); }} disabled={running} style={{ marginTop: spacing.lg, width: '100%' }}>Change people</PrimaryButton>
        <SecondaryButton onClick={() => onEdit(moment)} disabled={running} style={{ marginTop: spacing.sm }}>Edit</SecondaryButton>
      </SurfaceCard>

      {notice && <div role="status" style={{ fontSize: 12, color: colors.positive }}>{notice}</div>}
      {error && <div role="alert" style={theme.errorBoxStyle}>{error}</div>}
      {reconcileError && <div role="alert" data-testid="reconcile-error" style={{ ...theme.errorBoxStyle, marginTop: spacing.sm }}>{reconcileError}</div>}

      {moment.groups.length > 0 && (
        <SurfaceCard>
          <div data-testid="moment-groups">
            <div style={typography.sectionEyebrow}>Planned with</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
              {moment.groups.map((g) => <ActivityChip key={g.id} label={g.removed ? `${g.name} (removed group)` : g.name} />)}
            </div>
          </div>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <div style={typography.sectionEyebrow}>People</div>
        <ul style={{ listStyle: 'none', margin: `${spacing.sm}px 0 0`, padding: 0 }}>
          {moment.participants.map((p) => (
            <li key={p.id} data-testid="moment-participant" style={{ minHeight: 40, display: 'flex', alignItems: 'center' }}>
              {p.removed || !p.personId ? (
                <span style={{ fontSize: 14, color: colors.textMuted, overflowWrap: 'anywhere' }}>{p.name} <span style={{ fontSize: 12 }}>· removed from My People</span></span>
              ) : (
                <button type="button" onClick={() => onOpenPerson(p.personId!)} style={{ ...theme.linkButtonStyle, textAlign: 'left', fontSize: 14, minHeight: 40, overflowWrap: 'anywhere' }}>{p.name}</button>
              )}
            </li>
          ))}
        </ul>
      </SurfaceCard>

      <SurfaceCard>
        {!confirmingDelete ? (
          <button type="button" onClick={() => setConfirmingDelete(true)} style={dangerLinkStyle}>Delete Moment →</button>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            <div data-testid="moment-delete-confirm" style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>{deleteMomentConfirmation(moment.title)}</div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <DestructiveButton onClick={remove} disabled={running}>{running ? 'Deleting…' : 'Yes, delete Moment'}</DestructiveButton>
              <SecondaryButton onClick={() => setConfirmingDelete(false)} disabled={running}>Cancel</SecondaryButton>
            </div>
          </div>
        )}
      </SurfaceCard>
    </>
  );
}

const iconStyle: React.CSSProperties = { width: 36, height: 36, flex: '0 0 36px', borderRadius: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: colors.relationshipSoft, fontSize: 18 };
const rowButtonStyle: React.CSSProperties = { width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 44, padding: 0, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' };
const smallButtonStyle: React.CSSProperties = { minHeight: 44, padding: '0 12px', border: `1px solid ${colors.borderSubtle}`, borderRadius: 10, background: 'transparent', color: colors.textMuted, fontSize: 12, fontWeight: 750, cursor: 'pointer', flex: '0 0 auto' };
const dangerLinkStyle: React.CSSProperties = { border: 'none', background: 'transparent', color: theme.colors.danger, fontSize: 13, fontWeight: 850, cursor: 'pointer', padding: 0, minHeight: 44 };
