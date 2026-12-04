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
import { isNotDispatchedError, isSessionFencedError } from '../lib/apiTransport';
import { isAttestedRejection, recordValidatorFor } from '../lib/writeOutcomeContract';
import { CONFIRMED_NOT_SHOWN_MESSAGE, NOT_SENT_MESSAGE, REFRESH_FAILED_MESSAGE, SessionWriteOutcomeError, UNCONFIRMED_WRITE_MESSAGE, isStaleOutcome, isUnconfirmedOutcome, useSessionOperation, useSessionState, useViewDelivery, useViewFetch } from '../lib/sessionOperation';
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

type Action = 'create' | 'update' | 'participants' | 'delete' | 'load';

/** The one place Moments requests are sent. Throws an Error with the user-facing message. */
async function momentsRequest<T>(fetchImpl: typeof fetch, method: string, url: string, action: Action, body?: unknown): Promise<T> {
  // AURA-AUTH-SESSION-01-I2 (write-outcome contract, same classes as Plan): never sent / confirmed failure (a
  // route-attested rejection) / confirmed success (2xx with the complete record) / UNCONFIRMED (anything else sent). A request is bound
  // to the caller's session operation: a stale dispatch is refused and a stale completion is withheld, never
  // turned into a successful null result.
  const isWrite = method !== 'GET';
  let res: Response;
  try {
    res = await fetchImpl(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  } catch (err) {
    if (isNotDispatchedError(err)) throw new SessionWriteOutcomeError('not_dispatched', NOT_SENT_MESSAGE);
    // Sent (or possibly sent) with no answer -- network failure, abort, or the session ended: never "nothing changed".
    if (isWrite) throw new SessionWriteOutcomeError(isSessionFencedError(err) ? 'stale' : 'unconfirmed', UNCONFIRMED_WRITE_MESSAGE);
    throw new Error(momentRequestErrorMessage(null, null, action));
  }
  let data: any = null;
  let unreadable = false;
  try {
    data = await res.json();
  } catch (err) {
    // The session ended before the body could be read: the completion is stale -- withheld, never a null success.
    if (isSessionFencedError(err)) throw new SessionWriteOutcomeError('stale', res.ok ? CONFIRMED_NOT_SHOWN_MESSAGE : UNCONFIRMED_WRITE_MESSAGE);
    unreadable = true;
  }
  // A non-2xx write is a confirmed rejection ONLY when the route attests the mutation did not occur
  // (lib/writeOutcomeContract.ts). Status or a readable JSON body alone prove nothing: a gateway, a
  // platform error or a failure after commit can produce either.
  if (!res.ok && isWrite && !isAttestedRejection(res)) throw new SessionWriteOutcomeError('unconfirmed', UNCONFIRMED_WRITE_MESSAGE);
  if (!res.ok) throw new SessionWriteOutcomeError('confirmed_failure', momentRequestErrorMessage(res.status, data?.error, action));
  // A record is delivered only when complete (every nested entry valid): a 2xx write without one is
  // UNCONFIRMED; a detail read without one is a load failure, never a malformed render.
  const validRecord = recordValidatorFor(method, url);
  if (validRecord && (unreadable || !validRecord(data))) {
    if (isWrite) throw new SessionWriteOutcomeError('unconfirmed', UNCONFIRMED_WRITE_MESSAGE);
    throw new Error(momentRequestErrorMessage(res.status, null, action));
  }
  return data as T;
}

function useSingleFlight() {
  const busy = useRef(false);
  const [running, setRunning] = useSessionState(false);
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
  /** 39310 (Android R26 F3): the server answered that Moments are switched off -- not loading, not empty, not failed. */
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
  // I2-R9: group-member reads bound to the originating session operation (a stale read is withheld).
  const sessionOp = useSessionOperation();
  // 40725: requests scoped to this view -- never dispatched after it ends, even after a session wait.
  const viewFetch = useViewFetch();
  const apiFetch = viewFetch.fetch;
  const [members, setMembers] = useSessionState<Map<string, MomentPersonRef[]>>(new Map());
  const [error, setError] = useSessionState('');
  const key = [...groupIds].sort().join(',');
  useEffect(() => {
    let cancelled = false;
    const missing = groupIds.filter((id) => !members.has(id));
    if (missing.length === 0) return;
    Promise.all(missing.map((id) => momentsRequest<{ members: MomentPersonRef[] }>(viewFetch.scoped(() => !cancelled), 'GET', `/api/groups/${id}`, 'load').then((g) => [id, g.members.map((m) => ({ id: m.id, name: m.name }))] as const)))
      .then((pairs) => { if (!cancelled) setMembers((prev) => new Map([...prev, ...pairs])); })
      .catch(() => { if (!cancelled) setError('Could not load the people in a selected group. Please try again.'); });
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
  const [query, setQuery] = useSessionState('');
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

export function MomentForm({ mode, moment, people, groups, initialGroupId, onSaved, onPersisted, onCancel }: {
  mode: 'ADD' | 'EDIT';
  moment?: MomentDetailView;
  people: MomentPersonRef[];
  groups: GroupOption[];
  /** "Plan a moment" from a group page starts with that group selected. */
  initialGroupId?: string;
  /** Navigation to the saved Moment: only while this form is still shown. */
  onSaved: (m: MomentDetailView) => void;
  /** A confirmed write changed the collection: reconcile it even if the form was left (while the session lives). */
  onPersisted?: () => void;
  onCancel: () => void;
}) {
  // I2-R9: requests bound to this component's originating session operation.
  const sessionOp = useSessionOperation();
  // 40725: requests scoped to this view -- never dispatched after it ends, even after a session wait.
  const viewFetch = useViewFetch();
  const apiFetch = viewFetch.fetch;
  const viewDeliver = useViewDelivery();
  const [title, setTitle] = useSessionState(moment?.title ?? '');
  const [description, setDescription] = useSessionState(moment?.description ?? '');
  const [activityId, setActivityId] = useSessionState<string | null>(moment?.activityId ?? null);
  const [allActivities, setAllActivities] = useSessionState(false);
  const activities = orderedMomentActivities();
  // The shortlist, plus the selected activity if it is further down.
  const shown = allActivities ? activities : activities.filter((id, i) => i < MOMENT_ACTIVITY_SHORTLIST || id === activityId);
  const [sel, setSel] = useSessionState<ParticipantSelection>({ groupIds: initialGroupId ? [initialGroupId] : [], personIds: [], excludedPersonIds: [], keepRemovedIds: [] });
  const [error, setError] = useSessionState('');
  const { running, run } = useSingleFlight();
  const { members, loading, error: membersError } = useGroupMembers(mode === 'ADD' ? sel.groupIds : []);
  const preview = useMemo(() => buildParticipantPreview(sel, people, groups, members), [sel, people, groups, members]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError('');
      try {
        if (mode === 'ADD') {
          if (loading) { setError('Still loading group members. Try again in a moment.'); return; }
          const b = buildMomentCreateBody({ title, description, activityId }, preview, sel);
          if (!b.ok) { setError(b.error); return; }
          const created = await momentsRequest<MomentDetailView>(apiFetch, 'POST', '/api/moments', 'create', b.body);
          // Confirmed: the collection is reconciled while the session lives; navigation only while this form is shown.
          sessionOp.deliver(() => onPersisted?.());
          viewDeliver(() => onSaved(created));
        } else if (moment) {
          const b = buildMomentPatchBody(moment, { title, description, activityId });
          if (!b.ok) { setError(b.error); return; }
          const saved = b.body ? await momentsRequest<MomentDetailView>(apiFetch, 'PATCH', `/api/moments/${moment.id}`, 'update', b.body) : moment;
          if (b.body) sessionOp.deliver(() => onPersisted?.());
          viewDeliver(() => onSaved(saved));
        }
      } catch (err) {
        // A stale completion (the session ended or was replaced) is withheld: no callback, no message.
        // Unconfirmed is reported as such; nothing is retried automatically.
        if (isStaleOutcome(err)) return;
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

export function MomentDetail({ momentId, people, groups, onEdit, onDeleted, onChanged, onOpenPerson }: {
  momentId: string;
  people: MomentPersonRef[];
  groups: GroupOption[];
  onEdit: (m: MomentDetailView) => void;
  onDeleted: () => void;
  onChanged: () => void;
  onOpenPerson: (personId: string) => void;
}) {
  // I2-R9: requests bound to this component's originating session operation.
  const sessionOp = useSessionOperation();
  // 40725: requests scoped to this view -- never dispatched after it ends, even after a session wait.
  const viewFetch = useViewFetch();
  const apiFetch = viewFetch.fetch;
  const viewDeliver = useViewDelivery();
  const [moment, setMoment] = useSessionState<MomentDetailView | null>(null);
  const [loadError, setLoadError] = useSessionState('');
  const [error, setError] = useSessionState('');
  const [notice, setNotice] = useSessionState('');
  const [editingPeople, setEditingPeople] = useSessionState(false);
  const [confirmingDelete, setConfirmingDelete] = useSessionState(false);
  const [reloadKey, setReloadKey] = useSessionState(0);
  // A failed RECONCILIATION read (after the first load) never replaces the view: the open picker, its
  // selection and the write's outcome message stay; only a note says the view may be out of date.
  const [refreshNote, setRefreshNote] = useSessionState('');
  const loadedId = useRef<string | null>(null);
  const { running, run } = useSingleFlight();
  const [sel, setSel] = useSessionState<ParticipantSelection | null>(null);
  const { members, loading, error: membersError } = useGroupMembers(editingPeople && sel ? sel.groupIds : []);
  const preview = useMemo(() => (sel && moment ? buildParticipantPreview(sel, people, groups, members, moment.participants) : []), [sel, moment, people, groups, members]);

  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    momentsRequest<MomentDetailView>(viewFetch.scoped(() => !cancelled), 'GET', `/api/moments/${momentId}`, 'load')
      .then((m) => { if (cancelled) return; loadedId.current = momentId; setRefreshNote(''); setMoment(m); })
      .catch((err: Error) => {
        if (cancelled) return;
        if (loadedId.current === momentId) setRefreshNote(REFRESH_FAILED_MESSAGE);
        else setLoadError(err.message);
      });
    return () => { cancelled = true; };
  }, [momentId, reloadKey]);

  const saveParticipants = () => run(async () => {
    if (!moment || !sel) return;
    setError('');
    if (loading) { setError('Still loading group members. Try again in a moment.'); return; }
    const b = buildParticipantsBody(preview, sel);
    if (!b.ok) { setError(b.error); return; }
    if (!participantsChanged(moment, b.body)) { setEditingPeople(false); return; }
    try {
      const updated = await momentsRequest<MomentDetailView>(apiFetch, 'PUT', `/api/moments/${moment.id}/participants`, 'participants', b.body);
      sessionOp.deliver(onChanged);
      viewDeliver(() => {
        setMoment(updated);
        setEditingPeople(false);
        setNotice('Saved.');
      });
    } catch (err) {
      if (isStaleOutcome(err)) return;
      setError(err instanceof Error ? err.message : momentRequestErrorMessage(null, null, 'participants'));
      setReloadKey((k) => k + 1);
    }
  });

  const remove = () => run(async () => {
    if (!moment) return;
    setError('');
    try {
      await momentsRequest(apiFetch, 'DELETE', `/api/moments/${moment.id}`, 'delete');
      sessionOp.deliver(onChanged);
      // Leaving the deleted Moment is navigation: never after Back / unmount.
      viewDeliver(onDeleted);
    } catch (err) {
      if (isStaleOutcome(err)) return;
      setError(err instanceof Error ? err.message : momentRequestErrorMessage(null, null, 'delete'));
      // Unconfirmed: show what the server has now (never a guess, never a retry).
      if (isUnconfirmedOutcome(err)) {
        setReloadKey((k) => k + 1);
        sessionOp.deliver(onChanged);
      }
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
        {refreshNote && <div role="status" data-testid="refresh-note" style={{ fontSize: 12, color: colors.textSecondary, marginTop: spacing.sm }}>{refreshNote}</div>}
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
      {refreshNote && <div role="status" data-testid="refresh-note" style={{ fontSize: 12, color: colors.textSecondary }}>{refreshNote}</div>}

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
