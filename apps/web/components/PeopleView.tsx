'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CITY_OPTIONS } from '../lib/cities';
import type { CityOption } from '../lib/cities';
import * as theme from './theme';
import { colors, spacing, typography } from './theme';
import { SurfaceCard, PrimaryButton, SecondaryButton, DestructiveButton, EmptyState, FieldLabel, FieldHint, TextInput, TextAreaInput, SelectInput, SegmentedControl } from './ui';
import { GroupDetailView, GroupForm, MyGroupsList, PersonGroupsSection } from './MyGroups';
import { MomentDetail, MomentForm, MyMomentsList } from './MyMoments';
import { momentRequestErrorMessage, type MomentDetailView, type MomentListView } from '../lib/myMomentsUi';
import { isMyGroupsClientEffective, isMyGroupsPresentationEnabled, myGroupsCapabilityHeaderValue, MY_GROUPS_CAPABILITY_HEADER } from '../lib/myGroupsGate';
import { groupRequestErrorMessage, type GroupDetail, type GroupListItem } from '../lib/myGroupsUi';
import { KeepInTouchSection } from './MyPeopleRhythms';
import { BirthplaceField, BIRTHPLACE_CHOSEN_VALUE, type BirthplacePlace } from './BirthplaceField';
import { ComingUpList, SpecialDaysSection, KIND_ICON, birthdayFromChartDate, formatSavedDay, occasionTitle, type OccasionRow, type UpcomingRow } from './MyPeopleOccasions';
import { COMING_UP_DAYS, LIST_NEXT_OCCASION_DAYS, personNextOccasionLine, planHandoffForPerson, type PersonPlanHandoff } from '../lib/myPeopleOccasionUi';
import { isMyPeopleClientEffective, isMyPeoplePresentationEnabled, MY_PEOPLE_CAPABILITY_HEADER } from '../lib/myPeopleGate';
import { isBindingCurrent } from '../lib/accountSession';
import { readFor } from '../lib/sessionRead';
import { isGroupList, isMomentList } from '../lib/writeOutcomeContract';
import { OperationHostContext, scopeFromBinding, useLiveness, useOperationHostFor, type AffectedList, type CollectionRefresh, type OperationScope } from '../lib/operationScope';
import type { AccountBinding } from '../lib/accountBoundFetch';

// R24 (F1) / R25 (39301) / R26 (39304): every read here is session-bound and dispatch-guarded -- lib/sessionRead.ts.

export type RelationshipType = 'PARTNER' | 'SPOUSE' | 'FAMILY' | 'FRIEND' | 'OTHER' | 'PARENT' | 'CHILD' | 'SIBLING';

export interface SavedPersonRow {
  id: string;
  name: string;
  relationshipType: RelationshipType;
  // AURA-MP-1: null for a person saved without birth details (all-or-none).
  // R1 F5: absent from the enabled list contract (present in legacy list and detail).
  birthDate?: string | null;
  birthTime?: string | null;
  birthTimezone?: string | null;
  birthCityName?: string | null;
  birthLatitude?: number | null;
  birthLongitude?: number | null;
  hasChartDetails?: boolean;
  // AURA-MP-2: present only while My People is effective (server + presentation flag).
  relationshipLabel?: string | null;
  nextOccasion?: { id: string; kind: 'BIRTHDAY' | 'ANNIVERSARY' | 'OTHER'; label: string | null; date: string; daysUntil: number } | null;
}

/** AURA-MP-1: true only when the person has complete birth (chart) details. */
export function personHasChartDetails(person: Partial<Pick<SavedPersonRow, 'birthDate' | 'birthTime' | 'birthTimezone' | 'hasChartDetails'>>): boolean {
  // R1 F5: the enabled list contract carries only hasChartDetails (no birth fields).
  if (typeof person.hasChartDetails === 'boolean') return person.hasChartDetails;
  return Boolean(person.birthDate && person.birthTime && person.birthTimezone);
}

/** R1 F2: what this screen may present -- the public flag AND the server's confirmation. */
function effectiveFromResponse(res: { headers?: { get(name: string): string | null } }): boolean {
  return isMyPeopleClientEffective(isMyPeoplePresentationEnabled(), res.headers?.get(MY_PEOPLE_CAPABILITY_HEADER) ?? null);
}

interface SavedPersonDetail extends SavedPersonRow {
  natalContext: { janmaNakshatra: string; janmaRashi: string; moonElement: string } | null;
  // AURA-MP-2: My People detail fields (absent while My People is off).
  notes?: string | null;
  occasions?: OccasionRow[];
  // AURA-MG-02: present only while My Groups is enabled on the server.
  groups?: Array<{ id: string; name: string; kind: string }>;
}

/** AURA-MP-2: "Friend", "Friend · Best friend", or the label alone for Other. */
function relationshipLine(person: Pick<SavedPersonRow, 'relationshipType' | 'relationshipLabel'>): string {
  const type = RELATIONSHIP_LABEL[person.relationshipType];
  if (!person.relationshipLabel) return type;
  // OTHER + a label ("Colleague") reads as the label alone (design D2).
  return person.relationshipType === 'OTHER' ? person.relationshipLabel : `${type} · ${person.relationshipLabel}`;
}

/** AURA-MP-2: initial-letter avatar (no photos, design 5.2). */
function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden style={{ width: 36, height: 36, flex: '0 0 36px', borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: colors.relationshipSoft, color: colors.relationship, fontWeight: 800, fontSize: 15 }}>
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

interface PeopleViewProps {
  onBack: () => void;
  /** AURA-MP-3 -- start Plan's Find a Time with this person (My People only). */
  onPlanWithPerson?: (handoff: PersonPlanHandoff) => void;
}

const RELATIONSHIP_OPTIONS: Array<{ value: RelationshipType; label: string; icon: string; myPeopleOnly?: boolean }> = [
  { value: 'PARTNER', label: 'Partner', icon: '❤️' },
  { value: 'SPOUSE', label: 'Spouse', icon: '💍' },
  { value: 'FAMILY', label: 'Family', icon: '👪' },
  { value: 'FRIEND', label: 'Friend', icon: '🤝' },
  { value: 'OTHER', label: 'Other', icon: '👤' },
  // AURA-MP-1 (D2): offered only while My People is on, but ALWAYS labelled,
  // so a person saved with one of these renders correctly when it is off.
  { value: 'PARENT', label: 'Parent', icon: '👪', myPeopleOnly: true },
  { value: 'CHILD', label: 'Child', icon: '👪', myPeopleOnly: true },
  { value: 'SIBLING', label: 'Sibling', icon: '👪', myPeopleOnly: true },
];

/** Exported so other screens that reference a SavedPerson (e.g. Muhurtham
 * Finder's "Us" person selector) render the same relationship icon/label
 * vocabulary instead of re-declaring it -- there is exactly one
 * relationship-type -> icon/label mapping in this app. */
export const RELATIONSHIP_LABEL: Record<RelationshipType, string> = Object.fromEntries(RELATIONSHIP_OPTIONS.map((o) => [o.value, o.label])) as Record<RelationshipType, string>;
export const RELATIONSHIP_ICON: Record<RelationshipType, string> = Object.fromEntries(RELATIONSHIP_OPTIONS.map((o) => [o.value, o.icon])) as Record<RelationshipType, string>;

// AURA-MG-02: DETAIL may be opened from a group (back returns there); the
// GROUP_* modes exist only while My Groups is effective.
type ViewMode =
  | { kind: 'LIST' }
  | { kind: 'ADD' }
  | { kind: 'DETAIL'; personId: string; fromGroupId?: string }
  | { kind: 'EDIT'; personId: string; fromGroupId?: string }
  | { kind: 'GROUP_ADD' }
  | { kind: 'GROUP_DETAIL'; groupId: string; origin?: OperationScope }
  | { kind: 'GROUP_EDIT'; group: GroupDetail }
  // AURA-MG-03: Moments share the My Groups switch (MG-D8).
  | { kind: 'MOMENT_ADD'; fromGroupId?: string }
  | { kind: 'MOMENT_DETAIL'; momentId: string; origin?: OperationScope }
  | { kind: 'MOMENT_EDIT'; moment: MomentDetailView };
type ListTab = 'PEOPLE' | 'GROUPS' | 'MOMENTS';

export function PeopleView({ onBack, onPlanWithPerson }: PeopleViewProps) {
  const [mode, setMode] = useState<ViewMode>({ kind: 'LIST' });
  /** R25: the navigation position (the current mode object; every navigation replaces it) and this screen's liveness
   * define the host part of every Groups / Moments operation (lib/operationScope.ts). `navigate` is the only way the
   * mode changes, so the position is current synchronously; an operation's OWN navigation (`navigateFor`) moves it
   * along, while a user's navigation (Back, another tab, opening something else) ends it. */
  const modeRef = useRef<ViewMode>(mode);
  const hostAlive = useLiveness();
  const host = useOperationHostFor(hostAlive, () => modeRef.current, (binding, list) => refreshAfterWrite(binding, list));
  const navigate = (m: ViewMode) => { modeRef.current = m; setMode(m); };
  const navigateFor = (scope: OperationScope | undefined, m: ViewMode) => { if (scope) host.followNavigation(scope, m); navigate(m); };
  const [people, setPeople] = useState<SavedPersonRow[] | null>(null);
  const [error, setError] = useState('');
  const [myPeopleEffective, setMyPeopleEffective] = useState(false);
  // R3: the SERVER's state decides which creations are valid (name-only is
  // valid only when the server has My People enabled); presentation only
  // decides which options are shown.
  const [serverEnabled, setServerEnabled] = useState(false);
  // AURA-MP-2: upcoming special days (My People only): 60 days for the list's
  // leap-day annotation; Coming up shows the first 30.
  const [upcoming, setUpcoming] = useState<UpcomingRow[]>([]);
  // AURA-MG-02: My Groups -- effective only with the public flag AND the
  // server's x-aura-my-groups: enabled (the server also requires My People).
  // With the public flag off, nothing here runs: no request, no UI.
  const [groupsEffective, setGroupsEffective] = useState(false);
  /** Current synchronously (40717 active-list check; the initial Moments load). */
  const groupsEffectiveRef = useRef(groupsEffective);
  groupsEffectiveRef.current = groupsEffective;
  const [groups, setGroups] = useState<GroupListItem[] | null>(null);
  const [groupsError, setGroupsError] = useState('');
  const [listTab, setListTabState] = useState<ListTab>('PEOPLE');
  /** R25 / 40717: the shown tab, current synchronously (like modeRef) so a confirmed write sees the active list. */
  const listTabRef = useRef<ListTab>('PEOPLE');
  const setListTab = (t: ListTab) => { listTabRef.current = t; setListTabState(t); };
  // AURA-MG-03: Moments (loaded only once My Groups is effective).
  const [moments, setMoments] = useState<MomentListView[] | null>(null);
  const [momentsError, setMomentsError] = useState('');
  /** R26 (39304 F3): Moments answered the feature-disabled 404 (distinct from failed, empty and loaded). */
  const [momentsUnavailable, setMomentsUnavailable] = useState(false);

  /** R25: a collection load never rejects. With a scope (a reconciliation after a write) it reports 'failed' for a
   * failed, malformed or unreachable answer -- the detail view shows the couldn't-refresh warning -- and 'suppressed'
   * once the operation ended (nothing is applied). Nothing is retried. */
  /** R25 (= AUTH #407 3edf90a4 / 39f74afb): a load applies only while it is the LATEST of its kind; the mount effect's
   * cleanup abandons in-flight loads, so a StrictMode replay's first (abandoned) load never applies or cascades. */
  const loadGen = useRef({ people: 0, groups: 0, moments: 0 });
  /**
   * 40721 (verification 40720; = AUTH #407): each list's load state -- unloaded | loading | loaded | failed (an empty
   * list is `loaded`). The ref decides synchronously; the state copy re-renders. Only the LATEST load of a kind sets
   * it; an abandoned or suppressed load restores what was there (a stuck `loading` becomes `unloaded`), so nothing shows
   * "Loading..." without a live request. A list that becomes active while `unloaded` starts its own load.
   */
  type ListStatus = 'unloaded' | 'loading' | 'loaded' | 'failed' | 'unavailable';
  /** R26 (39304 F3): the server's ACTUAL feature-disabled answer (lib/myGroupsRoutes notFoundWhileDisabled): a 404 that
   * carries `x-aura-my-groups: disabled`. Any other 404 is a load failure -- never empty or successful data. */
  const isDisabledAnswer = (res: Response) => res.status === 404 && res.headers?.get(MY_GROUPS_CAPABILITY_HEADER) === myGroupsCapabilityHeaderValue(false);
  const listStatusRef = useRef<Record<AffectedList, ListStatus>>({ GROUPS: 'unloaded', MOMENTS: 'unloaded' });
  const [listStatus, setListStatusState] = useState(listStatusRef.current);
  const setListStatus = (list: AffectedList, st: ListStatus) => {
    if (listStatusRef.current[list] === st) return;
    listStatusRef.current = { ...listStatusRef.current, [list]: st };
    setListStatusState(listStatusRef.current);
  };
  const statusTracker = (list: AffectedList, gen: number, latest: () => number) => {
    const before = listStatusRef.current[list];
    setListStatus(list, 'loading');
    return (r: CollectionRefresh): CollectionRefresh => {
      if (gen === latest()) setListStatus(list, r === 'ok' ? 'loaded' : r === 'failed' ? 'failed' : r === 'unavailable' ? 'unavailable' : before === 'loading' ? 'unloaded' : before);
      return r;
    };
  };
  /** `whileActive` (R26, the shared dispatch invariant with AUTH #407): a post-write refresh or an activation load is
   * sent only while its destination list is still the ACTIVE view at the dispatch point (40717). */
  const loadMoments = async (scope?: OperationScope, whileActive = false): Promise<CollectionRefresh> => {
    const gen = ++loadGen.current.moments;
    const stale = () => (!!scope && !scope.isLive()) || gen !== loadGen.current.moments;
    const done = statusTracker('MOMENTS', gen, () => loadGen.current.moments);
    if (stale()) return done('suppressed');
    setMomentsError('');
    try {
      // R26: dispatch-guarded -- not sent once this load is no longer the latest or PeopleView unmounted.
      const res = await readFor('/api/moments', scope, () => gen === loadGen.current.moments, hostAlive, () => !whileActive || activeListNow() === 'MOMENTS');
      if (res === null || stale()) return done('suppressed'); // R24: the originating operation is no longer valid
      // R26 (F3): switched off on the server -> UNAVAILABLE (shown as such; never "Loading..." without a request). As a
      // reconciliation it is a refresh that could not complete (the detail keeps its warning).
      if (isDisabledAnswer(res)) { setMoments(null); setMomentsUnavailable(true); return done('unavailable'); }
      if (!res.ok) { setMomentsError(momentRequestErrorMessage(res.status, null, 'load')); return done('failed'); }
      let list: unknown;
      try { list = await res.json(); } catch { list = undefined; }
      if (stale()) return done('suppressed');
      // AUTH #407's collection contract: a malformed / unreadable list is a load failure (generic text, never "offline").
      if (!isMomentList(list)) { setMomentsError(momentRequestErrorMessage(500, null, 'load')); return done('failed'); }
      setMoments(list as MomentListView[]);
      setMomentsUnavailable(false);
      return done('ok');
    } catch {
      if (stale()) return done('suppressed');
      setMomentsError(momentRequestErrorMessage(null, null, 'load'));
      return done('failed');
    }
  };

  const loadGroups = async (scope?: OperationScope, whileActive = false): Promise<CollectionRefresh> => {
    const gen = ++loadGen.current.groups;
    const stale = () => (!!scope && !scope.isLive()) || gen !== loadGen.current.groups;
    const done = statusTracker('GROUPS', gen, () => loadGen.current.groups);
    if (stale()) return done('suppressed');
    setGroupsError('');
    try {
      // R26: dispatch-guarded -- not sent once this load is no longer the latest or PeopleView unmounted.
      const res = await readFor('/api/groups', scope, () => gen === loadGen.current.groups, hostAlive, () => !whileActive || activeListNow() === 'GROUPS');
      if (res === null || stale()) return done('suppressed'); // R24: the originating operation is no longer valid
      // The ACTUAL disabled answer = switched off on the server: hide Groups entirely (R26 F3: UNAVAILABLE -- as a
      // reconciliation, a refresh that could not complete). Any other 404 falls through to a load failure.
      if (isDisabledAnswer(res)) { groupsEffectiveRef.current = false; setGroupsEffective(false); setListTab('PEOPLE'); return done('unavailable'); }
      // Any other failure came from the ENABLED path (a disabled server answers
      // 404 before anything else), so keep Groups visible with a retry.
      if (!res.ok) { groupsEffectiveRef.current = true; setGroupsEffective(true); setGroups(null); setGroupsError(groupRequestErrorMessage(res.status, null, 'load')); return done('failed'); }
      const effective = isMyGroupsClientEffective(isMyGroupsPresentationEnabled(), res.headers?.get(MY_GROUPS_CAPABILITY_HEADER) ?? null);
      groupsEffectiveRef.current = effective;
      setGroupsEffective(effective);
      if (!effective) { setListTab('PEOPLE'); return done('ok'); }
      let list: unknown;
      try { list = await res.json(); } catch { list = undefined; }
      if (stale()) return done('suppressed');
      // AUTH #407's collection contract: a malformed / unreadable list is a load failure (generic text, never "offline").
      if (!isGroupList(list)) { setGroups(null); setGroupsError(groupRequestErrorMessage(500, null, 'load')); return done('failed'); }
      setGroups(list as GroupListItem[]);
    } catch {
      if (stale()) return done('suppressed');
      setGroupsError(groupRequestErrorMessage(null, null, 'load'));
      return done('failed');
    }
    // 39299 / 40718: a Groups load loads ONLY Groups -- it never cascades into the (possibly inactive) Moments list.
    return done('ok');
  };

  const loadPeople = async () => {
    const gen = ++loadGen.current.people;
    const gone = () => gen !== loadGen.current.people; // abandoned (a newer load, or the mount effect cleaned up)
    setError('');
    try {
      const res = await readFor('/api/people', undefined, () => !gone(), hostAlive); // 39301 / R26: session-bound, dispatch-guarded
      if (res === null || gone()) return;
      if (!res.ok) throw new Error('Unable to load people.');
      const effective = effectiveFromResponse(res);
      setMyPeopleEffective(effective);
      setServerEnabled(res.headers?.get(MY_PEOPLE_CAPABILITY_HEADER) === 'enabled');
      const list = await res.json();
      if (gone()) return;
      setPeople(list);
      if (effective) {
        const up = await readFor(`/api/people/occasions/upcoming?days=${LIST_NEXT_OCCASION_DAYS}`, undefined, () => !gone(), hostAlive).catch(() => null);
        const upcomingRows = up && up.ok ? await up.json() : [];
        if (gone()) return;
        setUpcoming(upcomingRows);
        if (isMyGroupsPresentationEnabled()) { const g = await loadGroups(); if (!gone() && g === 'ok' && groupsEffectiveRef.current && listStatusRef.current.MOMENTS === 'unloaded') await loadMoments(); } // 39299 / 40721
      } else {
        setUpcoming([]);
        setGroupsEffective(false);
      }
    } catch (err) {
      if (gone()) return;
      setError(err instanceof Error ? err.message : 'Unable to load people.');
      setPeople([]);
    }
  };

  /**
   * AURA-ANDROID-REL-04 R25 / 40717 (39298; same rule as AUTH #407 39f74afb): a CONFIRMED write reports its affected
   * list (scope.persisted, only while its account and session are valid and this view is mounted). The list refreshes
   * immediately only while it is the ACTIVE view -- mode LIST with its tab shown -- bound to the originating session;
   * otherwise it is marked stale and loads fresh once when the user returns to it. Never navigates, reopens an editor
   * or changes the chosen tab; never retries a write. (Unconfirmed writes keep their own reconciliation.)
   * The stale mark keeps the originating write's binding: the load on return is that write's reconciliation, so it is
   * bound to that session like the immediate one (R24 F1), and dropped -- nothing is read -- once that session ended.
   */
  const activeListNow = (): ListTab | null => (modeRef.current.kind === 'LIST' ? (groupsEffectiveRef.current ? listTabRef.current : 'PEOPLE') : null);
  const activeList: ListTab | null = mode.kind === 'LIST' ? (groupsEffective ? listTab : 'PEOPLE') : null;
  const [staleLists, setStaleLists] = useState<Record<AffectedList, AccountBinding | null>>({ GROUPS: null, MOMENTS: null });
  const boundRefresh = (binding: AccountBinding, list: AffectedList) => {
    const scope = scopeFromBinding(binding).with(hostAlive); // read-only, bound to the originating session
    void (list === 'MOMENTS' ? loadMoments(scope, true) : loadGroups(scope, true)).then((r) => {
      // R26: refused at dispatch because the list stopped being the active view -- not a failure: its prior load state is
      // restored (by the load) and it is marked out of date, so it loads once on the next visit.
      if (r === 'suppressed' && hostAlive() && isBindingCurrent(binding) && activeListNow() !== list) setStaleLists((st) => (st[list] ? st : { ...st, [list]: binding }));
    });
  };
  const refreshAfterWrite = (binding: AccountBinding, list: AffectedList) => {
    if (!hostAlive()) return; // PeopleView left: nothing now; the next visit loads fresh
    if (activeListNow() === list) boundRefresh(binding, list);
    else setStaleLists((st) => (st[list] === binding ? st : { ...st, [list]: binding })); // the latest write's binding
  };
  // A list becoming active: loading -> nothing (no duplicates); stale -> one load (bound to the write's session; dropped
  // if it ended); never loaded -> its first load; failed -> keep the error and Try again; loaded (also empty) -> nothing.
  useEffect(() => {
    if (activeList !== 'GROUPS' && activeList !== 'MOMENTS') return;
    if (listStatusRef.current[activeList] === 'loading') return;
    const binding = staleLists[activeList];
    if (binding) {
      setStaleLists((st) => ({ ...st, [activeList]: null }));
      if (isBindingCurrent(binding)) { boundRefresh(binding, activeList); return; } // else: the session ended -- nothing for it
    }
    // An activation load is sent only while the list is still active (refused -> its state stays `unloaded`: next visit).
    if (listStatusRef.current[activeList] === 'unloaded') void (activeList === 'MOMENTS' ? loadMoments(undefined, true) : loadGroups(undefined, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeList, staleLists, listStatus]);

  useEffect(() => {
    loadPeople();
    // Abandon whatever this mount started (StrictMode replays the effect; an unmount ends it).
    return () => {
      const g = loadGen.current; g.people++; g.groups++; g.moments++;
      for (const l of ['GROUPS', 'MOMENTS'] as const) if (listStatusRef.current[l] === 'loading') setListStatus(l, 'unloaded'); // no "Loading..." without a live request
    };
  }, []);

  const toGroupsList = (scope?: OperationScope) => { setListTab('GROUPS'); navigateFor(scope, { kind: 'LIST' }); };
  const toMomentsList = (scope?: OperationScope) => { setListTab('MOMENTS'); navigateFor(scope, { kind: 'LIST' }); };
  // Back: a group screen returns to the Groups list; a person opened from a
  // group returns to that group; everything else returns to the list.
  const goBack = () => {
    if (mode.kind === 'LIST') return onBack();
    if (mode.kind === 'GROUP_DETAIL' || mode.kind === 'GROUP_ADD') return toGroupsList();
    if (mode.kind === 'GROUP_EDIT') return navigate({ kind: 'GROUP_DETAIL', groupId: mode.group.id });
    if (mode.kind === 'MOMENT_ADD' && mode.fromGroupId) return navigate({ kind: 'GROUP_DETAIL', groupId: mode.fromGroupId });
    if (mode.kind === 'MOMENT_ADD' || mode.kind === 'MOMENT_DETAIL') return toMomentsList();
    if (mode.kind === 'MOMENT_EDIT') return navigate({ kind: 'MOMENT_DETAIL', momentId: mode.moment.id });
    if (mode.kind === 'DETAIL' && mode.fromGroupId) return navigate({ kind: 'GROUP_DETAIL', groupId: mode.fromGroupId });
    if (mode.kind === 'EDIT') return navigate({ kind: 'DETAIL', personId: mode.personId, fromGroupId: mode.fromGroupId });
    navigate({ kind: 'LIST' });
  };
  const backLabel = mode.kind === 'LIST' ? 'You'
    : mode.kind === 'GROUP_EDIT' || (mode.kind === 'DETAIL' && mode.fromGroupId) ? 'Group'
    : mode.kind === 'GROUP_DETAIL' || mode.kind === 'GROUP_ADD' ? 'Groups'
    : mode.kind === 'MOMENT_ADD' && mode.fromGroupId ? 'Group'
    : mode.kind === 'MOMENT_ADD' || mode.kind === 'MOMENT_DETAIL' ? 'Moments'
    : mode.kind === 'MOMENT_EDIT' ? 'Moment'
    : myPeopleEffective ? 'My People' : 'People';
  const pickable = useMemo(() => (people ?? []).map((p) => ({ id: p.id, name: p.name, relationshipLabel: p.relationshipLabel ?? null })), [people]);
  const momentPeople = useMemo(() => (people ?? []).map((p) => ({ id: p.id, name: p.name })), [people]);
  const groupOptions = useMemo(() => (groups ?? []).map((g) => ({ id: g.id, name: g.name, kind: g.kind, memberCount: g.memberCount })), [groups]);

  return (
    <OperationHostContext.Provider value={host}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 24, fontFamily: 'sans-serif', color: '#f8fafc' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <button type="button" onClick={goBack} aria-label="Back" style={backButtonStyle}>
          <span style={{ fontSize: 16, lineHeight: 1 }}>←</span>
          {backLabel}
        </button>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0, lineHeight: 1.2 }}>{myPeopleEffective ? 'My People' : 'People'}</h1>
          <p style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>{myPeopleEffective ? 'The people who matter most.' : 'The people you plan with.'}</p>
        </div>
      </div>

      {mode.kind === 'LIST' && error && <div style={errorBoxStyle}>{error}</div>}

      {mode.kind === 'LIST' && groupsEffective && (
        <SegmentedControl<ListTab>
          ariaLabel="My People sections"
          options={[{ value: 'PEOPLE', label: 'People' }, { value: 'GROUPS', label: 'Groups' }, { value: 'MOMENTS', label: 'Moments' }]}
          value={listTab}
          onChange={(t) => setListTab(t)}
        />
      )}

      {mode.kind === 'LIST' && groupsEffective && listTab === 'GROUPS' && (
        <MyGroupsList
          groups={groups}
          error={groupsError}
          onNewGroup={() => navigate({ kind: 'GROUP_ADD' })}
          onOpenGroup={(id) => navigate({ kind: 'GROUP_DETAIL', groupId: id })}
          onRetry={() => loadGroups()}
        />
      )}

      {mode.kind === 'LIST' && groupsEffective && listTab === 'MOMENTS' && (
        <MyMomentsList
          moments={moments}
          error={momentsError}
          unavailable={momentsUnavailable}
          canCreate={(people?.length ?? 0) > 0}
          onNew={() => navigate({ kind: 'MOMENT_ADD' })}
          onOpen={(id) => navigate({ kind: 'MOMENT_DETAIL', momentId: id })}
          onRetry={() => loadMoments()}
        />
      )}

      {mode.kind === 'MOMENT_ADD' && (
        <MomentForm
          mode="ADD"
          people={momentPeople}
          groups={groupOptions}
          initialGroupId={mode.fromGroupId}
          onSaved={(m, s) => { navigateFor(s, { kind: 'MOMENT_DETAIL', momentId: m.id, origin: s }); }}
          onCancel={() => (mode.fromGroupId ? navigate({ kind: 'GROUP_DETAIL', groupId: mode.fromGroupId }) : toMomentsList())}
        />
      )}

      {mode.kind === 'MOMENT_EDIT' && (
        <MomentForm
          mode="EDIT"
          moment={mode.moment}
          people={momentPeople}
          groups={groupOptions}
          onSaved={(m, s) => { navigateFor(s, { kind: 'MOMENT_DETAIL', momentId: m.id, origin: s }); }}
          onCancel={() => navigate({ kind: 'MOMENT_DETAIL', momentId: mode.moment.id })}
        />
      )}

      {mode.kind === 'MOMENT_DETAIL' && (
        <MomentDetail
          key={mode.momentId}
          momentId={mode.momentId}
          origin={mode.origin}
          people={momentPeople}
          groups={groupOptions}
          onEdit={(m) => navigate({ kind: 'MOMENT_EDIT', moment: m })}
          onDeleted={(s) => toMomentsList(s)}
          onChanged={(s) => loadMoments(s)}
          onOpenPerson={(personId) => navigate({ kind: 'DETAIL', personId })}
        />
      )}

      {mode.kind === 'GROUP_ADD' && (
        <GroupForm
          mode="ADD"
          onSaved={(g, s) => { navigateFor(s, { kind: 'GROUP_DETAIL', groupId: g.id, origin: s }); }}
          onCancel={() => toGroupsList()}
        />
      )}

      {mode.kind === 'GROUP_EDIT' && (
        <GroupForm
          mode="EDIT"
          group={mode.group}
          onSaved={(g, s) => { navigateFor(s, { kind: 'GROUP_DETAIL', groupId: g.id, origin: s }); }}
          onCancel={() => navigate({ kind: 'GROUP_DETAIL', groupId: mode.group.id })}
        />
      )}

      {mode.kind === 'GROUP_DETAIL' && (
        <GroupDetailView
          key={mode.groupId}
          groupId={mode.groupId}
          origin={mode.origin}
          people={people === null ? null : pickable}
          onEdit={(g) => navigate({ kind: 'GROUP_EDIT', group: g })}
          onDeleted={(s) => toGroupsList(s)}
          onOpenPerson={(personId) => navigate({ kind: 'DETAIL', personId, fromGroupId: mode.groupId })}
          onChanged={(s) => loadGroups(s)}
          onAddPeopleInMyPeople={() => navigate({ kind: 'ADD' })}
          onPlanMoment={(groupId) => navigate({ kind: 'MOMENT_ADD', fromGroupId: groupId })}
        />
      )}

      {mode.kind === 'LIST' && (!groupsEffective || listTab === 'PEOPLE') && (
        <PeopleList
          people={people}
          myPeopleEffective={myPeopleEffective}
          upcoming={upcoming}
          onAddPerson={() => navigate({ kind: 'ADD' })}
          onViewPerson={(id) => navigate({ kind: 'DETAIL', personId: id })}
        />
      )}

      {mode.kind === 'ADD' && (
        <PersonForm
          mode="ADD"
          myPeopleEffective={myPeopleEffective}
          serverEnabled={serverEnabled}
          onSaved={() => {
            loadPeople();
            navigate({ kind: 'LIST' });
          }}
          onCancel={() => navigate({ kind: 'LIST' })}
        />
      )}

      {mode.kind === 'DETAIL' && (
        <PersonDetail
          key={mode.personId}
          personId={mode.personId}
          onPlanWithPerson={onPlanWithPerson}
          onEdit={() => navigate({ kind: 'EDIT', personId: mode.personId, fromGroupId: mode.fromGroupId })}
          onOpenGroup={groupsEffective ? (groupId) => navigate({ kind: 'GROUP_DETAIL', groupId }) : undefined}
          onDeleted={() => {
            // loadPeople also refreshes the groups' member counts.
            loadPeople();
            if (mode.fromGroupId) navigate({ kind: 'GROUP_DETAIL', groupId: mode.fromGroupId });
            else navigate({ kind: 'LIST' });
          }}
        />
      )}

      {mode.kind === 'EDIT' && (
        <PersonForm
          mode="EDIT"
          myPeopleEffective={myPeopleEffective}
          personId={mode.personId}
          onSaved={() => {
            loadPeople();
            navigate({ kind: 'DETAIL', personId: mode.personId, fromGroupId: mode.fromGroupId });
          }}
          onCancel={() => navigate({ kind: 'DETAIL', personId: mode.personId, fromGroupId: mode.fromGroupId })}
        />
      )}
    </div>
    </OperationHostContext.Provider>
  );
}

function PeopleList({ people, myPeopleEffective = false, upcoming = [], onAddPerson, onViewPerson }: { people: SavedPersonRow[] | null; myPeopleEffective?: boolean; upcoming?: UpcomingRow[]; onAddPerson: () => void; onViewPerson: (id: string) => void }) {
  if (people === null) {
    return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;
  }
  if (myPeopleEffective) return <MyPeopleList people={people} upcoming={upcoming} onAddPerson={onAddPerson} onViewPerson={onViewPerson} />;

  return (
    <>
      {people.length === 0 ? (
        <SurfaceCard>
          <EmptyState
            title="No people yet"
            description="Add someone you plan with -- a partner, family member, or friend -- to find shared moments."
            action={<PrimaryButton onClick={onAddPerson}>+ Add person</PrimaryButton>}
          />
        </SurfaceCard>
      ) : (
        <>
          <div style={typography.sectionEyebrow}>People you&apos;ve added</div>
          {people.map((person) => (
            <SurfaceCard key={person.id}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: spacing.md }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: colors.textPrimary }}>{RELATIONSHIP_ICON[person.relationshipType]} {person.name}</div>
                  <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{RELATIONSHIP_LABEL[person.relationshipType]}</div>
                </div>
                <SecondaryButton onClick={() => onViewPerson(person.id)} style={{ minHeight: 38, padding: '0 14px' }}>
                  View
                </SecondaryButton>
              </div>
            </SurfaceCard>
          ))}
        </>
      )}

      {people.length > 0 && <PrimaryButton onClick={onAddPerson} style={{ width: '100%' }}>+ Add person</PrimaryButton>}
    </>
  );
}

/** AURA-MP-2: the My People overview -- "Coming up" first, then the people (design 5.2). */
function MyPeopleList({ people, upcoming, onAddPerson, onViewPerson }: { people: SavedPersonRow[]; upcoming: UpcomingRow[]; onAddPerson: () => void; onViewPerson: (id: string) => void }) {
  if (people.length === 0) {
    return (
      <SurfaceCard>
        <EmptyState
          title="Keep the people who matter close"
          description="Add someone and Aura will remember their special days and help you find good times together."
          action={<PrimaryButton onClick={onAddPerson}>+ Add person</PrimaryButton>}
        />
      </SurfaceCard>
    );
  }
  return (
    <>
      <ComingUpList items={upcoming.filter((u) => u.daysUntil <= COMING_UP_DAYS)} onOpenPerson={onViewPerson} />
      <div style={typography.sectionEyebrow}>People</div>
      {people.map((person) => (
        <SurfaceCard key={person.id}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: spacing.md }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minWidth: 0 }}>
              <Avatar name={person.name} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: colors.textPrimary, overflowWrap: 'anywhere' }}>{person.name}</div>
                <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{relationshipLine(person)}</div>
                {person.nextOccasion && person.nextOccasion.daysUntil <= LIST_NEXT_OCCASION_DAYS && (
                  <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 3 }}>
                    {KIND_ICON[person.nextOccasion.kind]} {occasionTitle(person.nextOccasion.kind, person.nextOccasion.label)} · {personNextOccasionLine(person.nextOccasion, upcoming)}
                  </div>
                )}
              </div>
            </div>
            <SecondaryButton onClick={() => onViewPerson(person.id)} style={{ minHeight: 38, padding: '0 14px' }}>
              View
            </SecondaryButton>
          </div>
        </SurfaceCard>
      ))}
      <PrimaryButton onClick={onAddPerson} style={{ width: '100%' }}>+ Add person</PrimaryButton>
    </>
  );
}

function PersonDetail({ personId, onEdit, onDeleted, onPlanWithPerson, onOpenGroup }: { personId: string; onEdit: () => void; onDeleted: () => void; onPlanWithPerson?: (handoff: PersonPlanHandoff) => void; onOpenGroup?: (groupId: string) => void }) {
  const [person, setPerson] = useState<SavedPersonDetail | null>(null);
  const [error, setError] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // AURA-MP-2: My People sections only when the server AND presentation flag allow it.
  const [effective, setEffective] = useState(false);
  // AURA-MG-02: the person's groups -- only with the public flag AND the server's header.
  const [groupsEffective, setGroupsEffective] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // R26 (39304 F2): bound to this view's session and this effect run (lib/sessionRead.ts; dispatch-guarded).
    readFor(`/api/people/${personId}`, undefined, () => !cancelled)
      .then(async (res) => {
        if (res === null) return undefined; // not sent / the session changed: nothing to show
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Unable to load this person.');
        if (!cancelled) {
          setEffective(effectiveFromResponse(res));
          setGroupsEffective(isMyGroupsClientEffective(isMyGroupsPresentationEnabled(), res.headers?.get(MY_GROUPS_CAPABILITY_HEADER) ?? null));
        }
        return res.json();
      })
      .then((data: SavedPersonDetail | undefined) => {
        if (!cancelled && data !== undefined) setPerson(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [personId, reloadKey]);

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/people/${personId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Unable to delete this person.');
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete this person.');
      setDeleting(false);
    }
  };

  if (error) return <SurfaceCard><div style={errorBoxStyle}>{error}</div></SurfaceCard>;
  if (!person) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;

  // The chart (birth details) block: inside the header card on the legacy
  // screen; its own card after special days and the note in My People (5.4).
  const chartBlock = (
    <>
      <div style={{ ...typography.sectionEyebrow, marginTop: effective ? 0 : spacing.lg }}>{effective ? 'Chart details' : 'Birth details'}</div>
      {person.birthDate && person.birthTime ? (
        <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.sm, lineHeight: 1.7 }}>
          📅 {person.birthDate.slice(0, 10)} · ⏰ {person.birthTime}
          {person.birthCityName && <><br />📍 {person.birthCityName}</>}
        </div>
      ) : (
        // AURA-MP-1: a person may be saved without birth details.
        <div data-testid="person-no-birth-details" style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.sm, lineHeight: 1.7 }}>
          No birth details saved. Add them to include {person.name} in a shared Muhurtham.
        </div>
      )}

      {person.natalContext && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spacing.sm, marginTop: spacing.md }}>
          <PanchangaMiniCell label="Janma Rashi" value={person.natalContext.janmaRashi} />
          <PanchangaMiniCell label="Janma Nakshatra" value={person.natalContext.janmaNakshatra} />
        </div>
      )}
    </>
  );

  return (
    <>
      <SurfaceCard>
        {effective ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <Avatar name={person.name} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 18, fontWeight: 800, color: colors.textPrimary, overflowWrap: 'anywhere' }}>{person.name}</div>
              <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{relationshipLine(person)}</div>
            </div>
          </div>
        ) : (
          <>
            <div style={{ fontSize: 18, fontWeight: 800, color: colors.textPrimary }}>{RELATIONSHIP_ICON[person.relationshipType]} {person.name}</div>
            <div style={{ fontSize: 12, color: colors.textFaint, marginTop: 3 }}>{RELATIONSHIP_LABEL[person.relationshipType]}</div>
          </>
        )}

        {!effective && chartBlock}

        {effective && onPlanWithPerson && (
          // AURA-MP-3 (design 5.4) -- the single primary action. It only opens
          // Plan with the person preselected; nothing is saved until the user
          // picks and confirms a time there.
          <PrimaryButton onClick={() => onPlanWithPerson(planHandoffForPerson(person.id))} style={{ marginTop: spacing.lg, width: '100%' }}>
            Plan time with {person.name}
          </PrimaryButton>
        )}
        <SecondaryButton onClick={onEdit} style={{ marginTop: spacing.lg }}>
          Edit
        </SecondaryButton>
      </SurfaceCard>

      {effective && (
        <SpecialDaysSection
          personId={person.id}
          personName={person.name}
          occasions={person.occasions ?? []}
          chartBirthDate={person.birthDate ?? null}
          currentYear={new Date().getFullYear()}
          onChanged={() => setReloadKey((k) => k + 1)}
          onPlanOccasion={onPlanWithPerson}
        />
      )}

      {effective && <KeepInTouchSection personId={person.id} personName={person.name} />}

      {effective && groupsEffective && Array.isArray(person.groups) && (
        <PersonGroupsSection personName={person.name} groups={person.groups} onOpenGroup={onOpenGroup} />
      )}

      {effective && person.notes && (
        <SurfaceCard>
          <div style={typography.sectionEyebrow}>Private note</div>
          <div data-testid="person-notes" style={{ fontSize: 13, color: colors.textSecondary, marginTop: spacing.sm, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{person.notes}</div>
          <div style={{ fontSize: 11, color: colors.textFaint, marginTop: spacing.sm }}>🔒 Only you can see this.</div>
        </SurfaceCard>
      )}

      {effective && <SurfaceCard>{chartBlock}</SurfaceCard>}

      <SurfaceCard>
        {!confirmingDelete ? (
          <button type="button" onClick={() => setConfirmingDelete(true)} style={dangerLinkStyle}>
            Remove {person.name} →
          </button>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            <div style={{ fontSize: 12, color: colors.textSecondary }}>Remove {person.name}? Their details, notes and special days will be deleted{groupsEffective && person.groups && person.groups.length > 0 ? ', and they leave their groups' : ''}. Your plans stay in your calendar. This can&apos;t be undone.</div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <DestructiveButton onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Removing…' : 'Yes, remove'}
              </DestructiveButton>
              <SecondaryButton onClick={() => setConfirmingDelete(false)}>
                Cancel
              </SecondaryButton>
            </div>
          </div>
        )}
      </SurfaceCard>
    </>
  );
}

/**
 * R2 F1 (62009): the editor distinguishes four things and submits only the
 * second-to-last:
 *   1. ORIGINAL persisted values (snapshot from GET /api/people/:id);
 *   2. UI presentation defaults (e.g. a city select needs *some* value);
 *   3. EXPLICIT user edits (a field whose value differs from the original);
 *   4. explicit clearing (not offered by this legacy screen; the API supports
 *      `chart: null` only while My People is enabled).
 * An EDIT therefore sends only changed fields. The birth chart is all-or-none
 * by contract, so when the user edits ANY chart field the full chart is sent,
 * with every untouched part (timezone, city, coordinates) carried over from
 * the ORIGINAL record -- never from a presentation default. A save with no
 * changes sends nothing.
 */
const SAVED_LOCATION = '__saved_location__';
const NO_CITY = '';

/**
 * R4 (62014) -- the ONE field-handling contract for the Add and Edit forms:
 *
 *   untouched field        -> omitted (Add) / not sent (Edit); the API default
 *                             or the PERSISTED value stands (relationship on
 *                             Add -> API default OTHER; saved chart parts kept)
 *   explicitly changed     -> sent; for the all-or-none chart, the full chart
 *                             is sent with every untouched part taken from the
 *                             PERSISTED record
 *   explicitly cleared     -> "No location" clears city AND coordinates;
 *                             clearing the whole chart is API-only (chart:null)
 *   missing optional field -> stays missing; nothing is inferred (no default
 *                             city, coordinates, timezone or relationship)
 *   persisted values       -> the "saved location" is the saved city OR the
 *                             saved coordinates -- coordinates without a city
 *                             are a saved location too (never inferred absent)
 *   invalid combinations   -> refused before any request with an actionable
 *                             message; nothing is silently changed or dropped
 */
/** The API accepts coordinates only with a REGION timezone (one containing '/'). */
const timezoneAcceptsCoordinates = (tz: string) => tz.includes('/');

interface OriginalPerson {
  name: string;
  relationshipType: RelationshipType;
  birthDate: string; // 'YYYY-MM-DD' or ''
  birthTime: string; // 'HH:MM' or ''
  birthTimezone: string | null;
  birthCityName: string | null;
  birthLatitude: number | null;
  birthLongitude: number | null;
  // AURA-MP-2: My People fields (undefined = not presented -> never sent).
  relationshipLabel?: string | null;
  notes?: string | null;
}

/** What the form currently holds. `birthTimezone` is its OWN control (R3). */
export interface PersonFormValues {
  name: string;
  relationshipType: RelationshipType | ''; // '' = not specified (Add only) -> omitted, API default applies
  birthDate: string;
  birthTime: string;
  birthTimezone: string; // '' = not chosen
  birthCity: string; // SAVED_LOCATION | NO_CITY | a city name | BIRTHPLACE_CHOSEN_VALUE
  // AURA-LOCATION-01: the place found through search or manual entry, used
  // only while birthCity === BIRTHPLACE_CHOSEN_VALUE.
  birthPlace?: BirthplacePlace | null;
  // AURA-MP-2: present only while My People is effective. Untouched / empty on
  // Add -> omitted; on Edit sent only when changed (emptied -> null = cleared).
  relationshipLabel?: string;
  notes?: string;
}

/** AURA-MP-2: optional My People text fields, on the R4 contract. */
function myPeopleTextFields(values: PersonFormValues, original: OriginalPerson | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['relationshipLabel', 'notes'] as const) {
    const value = values[key];
    if (value === undefined) continue;
    const next = value.trim();
    if (!original) {
      if (next) out[key] = next;
    } else if (next !== (original[key] ?? '')) {
      out[key] = next ? next : null;
    }
  }
  return out;
}

type PayloadResult = { ok: true; body: Record<string, unknown> | null } | { ok: false; error: string };

/**
 * R3 (62011): birth location is OPTIONAL in the approved contract -- a chart
 * is the all-or-none trio birth date + time + TIMEZONE; city and
 * coordinates are optional extras. The timezone is therefore its own
 * control: choosing a city fills in that city's timezone (and supplies its
 * coordinates), but no city is ever required to supply a timezone, and no
 * city, coordinates or timezone is ever persisted unless the user chose it.
 */
function chartFromValues(values: PersonFormValues, cities: CityOption[], location: { city: string | null; latitude: number | null; longitude: number | null } | null): PayloadResult | { ok: true; chart: Record<string, unknown> } {
  if (!values.birthDate || !values.birthTime) return { ok: false, error: 'Add both a birth date and a birth time, and a birth time zone -- or leave them all empty.' };
  if (!values.birthTimezone) return { ok: false, error: 'Choose a birth time zone.' };
  const chart: Record<string, unknown> = { birthDate: values.birthDate, birthTime: values.birthTime, birthTimezone: values.birthTimezone };
  if (values.birthCity === BIRTHPLACE_CHOSEN_VALUE) {
    // AURA-LOCATION-01: a searched or manually entered place -- its own name
    // and coordinates, never matched against the list by name.
    if (!values.birthPlace) return { ok: false, error: 'Choose a birth location, or no location.' };
    Object.assign(chart, { birthCityName: values.birthPlace.cityName, birthLatitude: values.birthPlace.latitude, birthLongitude: values.birthPlace.longitude });
  } else if (values.birthCity !== NO_CITY && values.birthCity !== SAVED_LOCATION) {
    const chosen = cities.find((c) => c.cityName === values.birthCity);
    if (!chosen) return { ok: false, error: 'Choose a birth location from the list, or no location.' };
    Object.assign(chart, { birthCityName: chosen.cityName, birthLatitude: chosen.latitude, birthLongitude: chosen.longitude });
  } else if (values.birthCity === SAVED_LOCATION && location) {
    if (location.city) chart.birthCityName = location.city;
    if (location.latitude != null && location.longitude != null) Object.assign(chart, { birthLatitude: location.latitude, birthLongitude: location.longitude });
  }
  // R4 P2: the API accepts coordinates only with a region timezone. Refuse the
  // combination here, before any request -- never by dropping the location or
  // changing the chosen timezone.
  if (chart.birthLatitude != null && !timezoneAcceptsCoordinates(values.birthTimezone)) {
    return { ok: false, error: `The time zone "${values.birthTimezone}" can't be saved with a birth location. Choose a region time zone (for example Etc/UTC), or choose No location.` };
  }
  return { ok: true, chart };
}

/**
 * CREATE payload (R3). Name and relationship are always sent. Birth
 * information is sent only if the user entered any of it, and then as the
 * full trio (+ an explicitly chosen city's name and coordinates). With the
 * server's My People DISABLED the legacy contract requires birth
 * information; with it ENABLED a name-only person is valid.
 */
export function buildPersonCreatePayload(values: PersonFormValues, cities: CityOption[], serverEnabled: boolean): PayloadResult {
  // R4 P3: an untouched relationship is omitted -- the API default (OTHER) applies.
  const body: Record<string, unknown> = { name: values.name };
  if (values.relationshipType) body.relationshipType = values.relationshipType;
  Object.assign(body, myPeopleTextFields(values, null));
  const cityChosen = values.birthCity !== NO_CITY && values.birthCity !== SAVED_LOCATION;
  const anyChart = Boolean(values.birthDate || values.birthTime || values.birthTimezone || cityChosen);
  if (!anyChart) {
    if (!serverEnabled) return { ok: false, error: 'Add both a birth date and a birth time, and a birth time zone.' };
    return { ok: true, body };
  }
  const chart = chartFromValues(values, cities, null);
  if (!chart.ok) return chart;
  return { ok: true, body: { ...body, ...('chart' in chart ? chart.chart : {}) } };
}

/**
 * EDIT payload (R2 F1, extended in R3). Sends only fields the user changed.
 * Editing ANY birth field (date, time, timezone or city) sends the full
 * all-or-none chart; the untouched location (the SAVED city/coordinates, or
 * their absence) comes from the ORIGINAL record, never from a default. A
 * save with no changes sends nothing (null).
 */
export function buildPersonEditPayload(original: OriginalPerson, values: PersonFormValues, cities: CityOption[]): PayloadResult {
  const body: Record<string, unknown> = {};
  if (values.name !== original.name) body.name = values.name;
  if (values.relationshipType !== original.relationshipType) body.relationshipType = values.relationshipType;
  Object.assign(body, myPeopleTextFields(values, original));

  const hadChart = Boolean(original.birthDate && original.birthTime && original.birthTimezone);
  const initialCity = hasSavedLocation(original) ? SAVED_LOCATION : NO_CITY;
  const chartTouched =
    values.birthDate !== original.birthDate ||
    values.birthTime !== original.birthTime ||
    values.birthTimezone !== (original.birthTimezone ?? '') ||
    values.birthCity !== initialCity;

  if (chartTouched) {
    if (hadChart && (!values.birthDate || !values.birthTime)) return { ok: false, error: 'Birth date and birth time are both needed.' };
    const chart = chartFromValues(values, cities, { city: original.birthCityName, latitude: original.birthLatitude, longitude: original.birthLongitude });
    if (!chart.ok) return chart;
    if ('chart' in chart) Object.assign(body, chart.chart);
  }
  return { ok: true, body: Object.keys(body).length > 0 ? body : null };
}

/** R4 P1: a saved location is a saved city OR saved coordinates (a chart may hold coordinates without a city). */
function hasSavedLocation(original: OriginalPerson): boolean {
  const hadChart = Boolean(original.birthDate && original.birthTime && original.birthTimezone);
  return hadChart && Boolean(original.birthCityName || (original.birthLatitude != null && original.birthLongitude != null));
}

function savedLocationLabel(original: OriginalPerson): string {
  if (original.birthCityName) return `${original.birthCityName} (saved)`;
  return `Saved coordinates (${original.birthLatitude}, ${original.birthLongitude})`;
}

/**
 * IANA timezones for the independent birth-timezone control. R4 P2: UTC is
 * offered as its canonical region form Etc/UTC (equivalent, and accepted with
 * coordinates); zones without a region are not offered, except a value the
 * person already has saved (shown so it is never silently changed).
 */
function timezoneOptions(extra: Array<string | null | undefined>): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    zones = [];
  }
  if (zones.length === 0) zones = CITY_OPTIONS.map((c) => c.timezone);
  const offered = [...zones, 'Etc/UTC'].filter((z) => z.includes('/'));
  return Array.from(new Set([...offered, ...extra.filter((z): z is string => Boolean(z))])).sort();
}

/** Also reused by Plan's "+ Add someone" quick-add (AURA-MP-3), which needs the new person's id. */
export function PersonForm({ mode, personId, onSaved, onCancel, myPeopleEffective: listEffective = false, serverEnabled: listServerEnabled = false }: { mode: 'ADD' | 'EDIT'; personId?: string; onSaved: (createdId?: string) => void; onCancel: () => void; myPeopleEffective?: boolean; serverEnabled?: boolean }) {
  const [customCities, setCustomCities] = useState<CityOption[]>([]);
  const [name, setName] = useState('');
  // AURA-MP-2: optional My People fields (presented only while effective).
  const [relationshipLabel, setRelationshipLabel] = useState('');
  const [notes, setNotes] = useState('');
  // D3: copying the chart birth date into a birthday is ALWAYS an explicit choice (unchecked).
  const [copyBirthday, setCopyBirthday] = useState(false);
  // R4 P3: no relationship is pre-selected on Add.
  const [relationshipType, setRelationshipType] = useState<RelationshipType | ''>('');
  const [birthDate, setBirthDate] = useState('');
  const [birthTime, setBirthTime] = useState('');
  // R3: the timezone is its own control; nothing is pre-selected on ADD.
  const [birthTimezone, setBirthTimezone] = useState('');
  // R2 F1 / R3: no city is pre-selected as a silent default.
  const [birthCity, setBirthCity] = useState<string>(NO_CITY);
  // AURA-LOCATION-01: a searched/manual place -- held here, saved only with the form.
  const [birthPlace, setBirthPlace] = useState<BirthplacePlace | null>(null);
  const [original, setOriginal] = useState<OriginalPerson | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(mode === 'ADD');
  // AURA-MP-1: an EDIT of a person saved without birth details must not
  // demand them -- name/relationship can be changed on their own, and the
  // chart is then left untouched (PATCH is partial).
  const [hadChart, setHadChart] = useState(false);
  // R1 F2: My People options only when the public flag is on AND the server
  // confirmed it (list response for ADD, detail response for EDIT).
  const [detailEffective, setDetailEffective] = useState<boolean | null>(null);
  const myPeopleEnabled = detailEffective ?? listEffective;
  // R3: ADD needs birth information only where the SERVER's contract does
  // (My People disabled). An EDIT keeps a chart required only for a person
  // who already has one (it can be corrected, not dropped here).
  const chartRequired = mode === 'ADD' ? !listServerEnabled : hadChart;

  useEffect(() => {
    fetch('/api/cities/custom')
      .then((res) => (res.ok ? res.json() : []))
      .then((data: CityOption[]) => setCustomCities(data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (mode !== 'EDIT' || !personId) return;
    let cancelled = false;
    // R26 (39304 F2): bound to this view's session and this effect run (lib/sessionRead.ts; dispatch-guarded).
    readFor(`/api/people/${personId}`, undefined, () => !cancelled)
      .then(async (res) => {
        if (res === null || cancelled) return undefined; // not sent / the session changed / this run ended
        if (!res.ok) throw new Error('Unable to load this person.');
        setDetailEffective(effectiveFromResponse(res));
        return res.json();
      })
      .then((data: SavedPersonDetail | undefined) => {
        if (cancelled || data === undefined) return;
        const snapshot: OriginalPerson = {
          name: data.name,
          relationshipType: data.relationshipType,
          birthDate: data.birthDate ? data.birthDate.slice(0, 10) : '',
          birthTime: data.birthTime ?? '',
          birthTimezone: data.birthTimezone ?? null,
          birthCityName: data.birthCityName ?? null,
          birthLatitude: data.birthLatitude ?? null,
          birthLongitude: data.birthLongitude ?? null,
          relationshipLabel: data.relationshipLabel ?? null,
          notes: data.notes ?? null,
        };
        const withChart = personHasChartDetails(data);
        setOriginal(snapshot);
        setName(snapshot.name);
        setRelationshipLabel(snapshot.relationshipLabel ?? '');
        setNotes(snapshot.notes ?? '');
        setRelationshipType(snapshot.relationshipType);
        setHadChart(withChart);
        setBirthDate(snapshot.birthDate);
        setBirthTime(snapshot.birthTime);
        setBirthTimezone(snapshot.birthTimezone ?? '');
        setBirthCity(hasSavedLocation(snapshot) ? SAVED_LOCATION : NO_CITY);
        setLoaded(true);
      })
      .catch((err: Error) => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [mode, personId]);

  const combinedCities: CityOption[] = useMemo(
    () => [...CITY_OPTIONS, ...customCities.filter((cc) => !CITY_OPTIONS.some((co) => co.cityName === cc.cityName))],
    [customCities]
  );
  const zones = useMemo(() => timezoneOptions([original?.birthTimezone, birthPlace?.timezone, ...combinedCities.map((c) => c.timezone)]), [original, birthPlace, combinedCities]);

  /** Choosing a city fills in its timezone; choosing "no city" keeps the timezone. */
  const onCityChange = (value: string) => {
    setBirthCity(value);
    const chosen = combinedCities.find((c) => c.cityName === value);
    if (chosen) setBirthTimezone(chosen.timezone);
    else if (value === SAVED_LOCATION && original?.birthTimezone) setBirthTimezone(original.birthTimezone);
  };

  /** A searched/manual place fills in its timezone too; the Birth time zone control can still correct it. */
  const onPlaceChange = (place: BirthplacePlace) => {
    setBirthPlace(place);
    setBirthCity(BIRTHPLACE_CHOSEN_VALUE);
    setBirthTimezone(place.timezone);
  };

  const save = async (method: 'POST' | 'PATCH', url: string, body: Record<string, unknown>) => {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Unable to save this person.');
    return data as { id?: string };
  };
  // D3: offered only on Add, only while My People is effective, only for a complete chart date.
  const birthdayOffer = mode === 'ADD' && myPeopleEnabled ? birthdayFromChartDate(birthDate) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    const values: PersonFormValues = { name, relationshipType, birthDate, birthTime, birthTimezone, birthCity, birthPlace, ...(myPeopleEnabled ? { relationshipLabel, notes } : {}) };
    try {
      if (mode === 'EDIT') {
        if (!original || !personId) throw new Error('Unable to load this person.');
        const payload = buildPersonEditPayload(original, values, combinedCities);
        if (!payload.ok) throw new Error(payload.error);
        // Nothing changed: nothing is sent, nothing is written.
        if (payload.body) await save('PATCH', `/api/people/${personId}`, payload.body);
      } else {
        const payload = buildPersonCreatePayload(values, combinedCities, listServerEnabled);
        if (!payload.ok) throw new Error(payload.error);
        const created = await save('POST', '/api/people', payload.body!);
        if (birthdayOffer && copyBirthday && created.id) {
          try {
            await save('POST', `/api/people/${created.id}/occasions`, { kind: 'BIRTHDAY', month: birthdayOffer.month, day: birthdayOffer.day, year: birthdayOffer.year });
          } catch {
            // The person IS saved; say so rather than implying nothing happened.
            throw new Error(`${name.trim()} was saved, but the birthday wasn't. Add it from their page.`);
          }
        }
        onSaved(created.id);
        return;
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save this person.');
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) return <SurfaceCard><div style={{ fontSize: 12, color: colors.textFaint }}>Loading…</div></SurfaceCard>;

  const relationshipOptions = RELATIONSHIP_OPTIONS.filter((o) => !o.myPeopleOnly || myPeopleEnabled || o.value === relationshipType);

  return (
    <form onSubmit={handleSubmit} style={theme.surfaceCardStyle}>
      <div style={typography.sectionEyebrow}>{mode === 'ADD' ? 'Add someone' : 'Edit person'}</div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
        <div>
          <FieldLabel htmlFor="person-name">Name</FieldLabel>
          <TextInput id="person-name" required type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </div>

        <div>
          <FieldLabel htmlFor="person-relationship">Relationship</FieldLabel>
          <SelectInput id="person-relationship" value={relationshipType} onChange={(e) => setRelationshipType(e.target.value as RelationshipType | '')}>
            {mode === 'ADD' && <option value="">Not specified</option>}
            {relationshipOptions.map((o) => (
              <option key={o.value} value={o.value}>{o.icon} {o.label}</option>
            ))}
          </SelectInput>
        </div>

        {myPeopleEnabled && (
          <>
            <div>
              <FieldLabel htmlFor="person-relationship-label">What you call them (optional)</FieldLabel>
              <TextInput id="person-relationship-label" type="text" maxLength={40} value={relationshipLabel} placeholder="Amma, best friend, mentor…" onChange={(e) => setRelationshipLabel(e.target.value)} />
            </div>
            <div>
              <FieldLabel htmlFor="person-notes">Private note (optional)</FieldLabel>
              <TextAreaInput id="person-notes" rows={3} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
              <FieldHint>🔒 Only you can see this.</FieldHint>
            </div>
            <div style={{ ...typography.sectionEyebrow, marginTop: 4 }}>Chart details (optional)</div>
            <FieldHint>Only needed for shared Muhurtham timing. Never used to judge your relationship.</FieldHint>
          </>
        )}

        <div>
          <FieldLabel htmlFor="person-birth-date">Birth date</FieldLabel>
          <TextInput id="person-birth-date" required={chartRequired} type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
        </div>

        <div>
          <FieldLabel htmlFor="person-birth-time">Birth time</FieldLabel>
          <TextInput id="person-birth-time" required={chartRequired} type="time" value={birthTime} onChange={(e) => setBirthTime(e.target.value)} />
        </div>

        <div>
          <FieldLabel htmlFor="person-birth-timezone">Birth time zone</FieldLabel>
          <SelectInput id="person-birth-timezone" required={chartRequired} value={birthTimezone} onChange={(e) => setBirthTimezone(e.target.value)}>
            <option value="">{chartRequired ? 'Choose a time zone…' : 'Not set'}</option>
            {zones.map((z) => (
              <option key={z} value={z}>{z}</option>
            ))}
          </SelectInput>
        </div>

        <BirthplaceField
          id="person-birth-city"
          label="Birth location (optional)"
          value={birthCity}
          onValueChange={onCityChange}
          leadingOptions={[...(original && hasSavedLocation(original) ? [{ value: SAVED_LOCATION, label: savedLocationLabel(original) }] : []), { value: NO_CITY, label: 'No location' }]}
          quickOptions={combinedCities}
          place={birthPlace}
          onPlaceChange={onPlaceChange}
          timezoneHint="Birth time zone set from this place. You can change it above."
        />

        {birthdayOffer && (
          <label htmlFor="person-copy-birthday" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13, color: colors.textSecondary, lineHeight: 1.5, cursor: 'pointer' }}>
            <input id="person-copy-birthday" type="checkbox" checked={copyBirthday} onChange={(e) => setCopyBirthday(e.target.checked)} style={{ marginTop: 3 }} />
            <span>Also remember their birthday ({formatSavedDay(birthdayOffer.month, birthdayOffer.day, birthdayOffer.year)}). You can change it later.</span>
          </label>
        )}

        <PrimaryButton type="submit" disabled={saving} style={{ width: '100%', marginTop: 4 }}>
          {saving ? 'Saving…' : 'Save person'}
        </PrimaryButton>
        <SecondaryButton onClick={onCancel} style={{ width: '100%' }}>
          Cancel
        </SecondaryButton>
        {error && <div style={errorBoxStyle}>{error}</div>}
      </div>
    </form>
  );
}

function PanchangaMiniCell({ label, value }: { label: string; value: string }) {
  return (
    <div style={panchangaCellStyle}>
      <div style={{ fontSize: 9, color: '#94a3b8', fontFamily: 'var(--as-font-mono)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>{label}</div>
      <div style={{ fontSize: 12, fontWeight: 800, marginTop: 2 }}>{value}</div>
    </div>
  );
}

const backButtonStyle: React.CSSProperties = theme.backButtonStyle;

const dangerLinkStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: theme.colors.danger,
  fontSize: 13,
  fontWeight: 850,
  cursor: 'pointer',
  padding: 0,
};


const errorBoxStyle: React.CSSProperties = theme.errorBoxStyle;

const panchangaCellStyle: React.CSSProperties = theme.cellStyle;
