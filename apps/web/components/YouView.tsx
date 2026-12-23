'use client';

import { useSessionOperation, useSessionState } from '../lib/sessionOperation';
import React, { useEffect, useMemo, useRef } from 'react';
import { LocationPicker } from './LocationPicker';
import { NotificationSettings } from './NotificationSettings';
import { ReminderSettings } from './ReminderSettings';
import { DayBuilderSettings } from './DayBuilderSettings';
import { ActivityDurationPreferences } from './ActivityDurationPreferences';
import { AvailabilitySettings } from './AvailabilitySettings';
import { DailyRhythmSettings } from './DailyRhythmSettings';
import { PREFERENCE_SECTION_IDS, preferenceSectionIdFromSearch } from '../lib/preferenceLinks';
import type { NotificationPrefs, AlertPermission } from '../lib/windowNotifications';
import { tokens, spacing, typography, radius, rem } from './theme';
import { PageHeader, SectionHeader, DestructiveButton } from './ui';
import { Icon, type IconName } from './Icon';
import { AssistantSignOutNotice } from './AssistantSignOutNotice';
import { downloadBound, downloadResultMessage } from '../lib/boundDownload';
import { isMyPeoplePresentationEnabled } from '../lib/myPeopleGate';

interface YouViewProps {
  userName: string;
  email: string;
  cityName: string;
  timezone: string;
  /** Location PR8 -- the same already-persisted coordinates `cityName`/
   * `timezone` above come from, threaded down to LocationPicker so it can
   * offer a direct "Confirm {cityName}" action. See LocationPicker's own
   * prop doc comment for why these are optional/independently validated. */
  latitude?: number | null;
  longitude?: number | null;
  /** Onboarding V1 PR 1 -- Location Trust Foundation. `false` means this
   * location has never been explicitly confirmed -- surfaced as a plain
   * "Not yet confirmed" qualifier on the existing Location & Time row,
   * never a blocker, never implying the opposite. */
  locationConfirmed: boolean;
  /** Lets a caller (the global location-trust disclosure banner) open
   * this view with the Location & Time panel already expanded, instead
   * of landing on a collapsed settings list the user then has to find
   * the right row in themselves. Read only on initial mount. */
  initialOpenPanel?: 'location';
  notificationPrefs: NotificationPrefs;
  onNotificationPrefsChange: (next: NotificationPrefs) => void;
  /** AURA-B5 -- device permission for window alerts ('unsupported' on the web), and the explicit request. */
  alertPermission?: AlertPermission;
  /** AURA-B5.1: this account's explicit "Turn on window alerts" choice. */
  alertsEnabled?: boolean;
  onRequestAlertPermission?: () => void;
  onTurnOffAlerts?: () => void;
  /** Aura Reminders V1 (brief section 14/15). */
  remindersEnabled: boolean;
  onRemindersEnabledChange: (next: boolean) => void;
  /** Intentional Day Builder V1 (brief section 6/35), extended by
   * Personalization Foundation V1's priorities/priorityPersonIds. */
  dayBuilderEnabled: boolean;
  dayBuilderMutedGroups: string[];
  dayBuilderPriorities: string[];
  dayBuilderPriorityPersonIds: string[];
  onDayBuilderPrefsChange: (
    next: Partial<{
      dayBuilderEnabled: boolean;
      dayBuilderMutedGroups: string[];
      dayBuilderPriorities: string[];
      dayBuilderPriorityPersonIds: string[];
    }>
  ) => void;
  onLocationChanged: (city: { cityName: string; latitude: number; longitude: number; timezone: string; locationConfirmedAt: string | null }) => void;
  onOpenChart: () => void;
  onOpenActivityLog: () => void;
  /** AURA-UX-02-I1 (D-2): Insights moved from the dock to You. */
  onOpenInsights?: () => void;
  /** AURA-UX-02-I2: "Your rhythm this week" moved from Home to You -> My Rhythm. */
  onOpenMyRhythm?: () => void;
  /** AURA-UX-02-I3: the private record of how days felt. */
  onOpenReflections?: () => void;
  onOpenPeople: () => void;
  /** Product Structure V2 (brief section 21): "Your Moments" is no longer a
   * primary You destination -- this now navigates into Plan's embedded
   * Your Moments section, a redirect rather than a dead end. */
  onOpenSharedMoments: () => void;
  onSignOut: () => void;
  /** AURA-AUTH-SESSION-01-I2 (D8): a sign-out request is in flight. */
  signingOut?: boolean;
  /** AURA-AUTH-SESSION-01-I2 (D8): shown when the server could not confirm the sign-out. */
  signOutError?: string | null;
  /**
   * AURA-AUTH-SESSION-01-I2-R6 (39271): the session is not verified (a sign-out is pending or could not
   * be confirmed). Everything on this screen stays visible but inert -- no setting, panel or link can
   * start an authenticated request -- except Sign out, the designated recovery path.
   */
  sessionLocked?: boolean;
  /** Aura Updates V1 -- unread moment-response count (brief section 9: "a
   * subtle unread indicator... a small dot" on the existing Shared Moments
   * entry, NOT a new nav item). Omitted or 0 renders no badge at all. */
  sharedMomentsUnreadCount?: number;
}

export function YouView({
  userName,
  email,
  cityName,
  timezone,
  latitude,
  longitude,
  locationConfirmed,
  initialOpenPanel,
  notificationPrefs,
  onNotificationPrefsChange,
  alertPermission,
  alertsEnabled,
  onRequestAlertPermission,
  onTurnOffAlerts,
  remindersEnabled,
  onRemindersEnabledChange,
  dayBuilderEnabled,
  dayBuilderMutedGroups,
  dayBuilderPriorities,
  dayBuilderPriorityPersonIds,
  onDayBuilderPrefsChange,
  onLocationChanged,
  onOpenChart,
  onOpenActivityLog,
  onOpenInsights,
  onOpenMyRhythm,
  onOpenReflections,
  onOpenPeople,
  onOpenSharedMoments,
  onSignOut,
  signingOut = false,
  signOutError = null,
  sessionLocked = false,
  sharedMomentsUnreadCount,
}: YouViewProps) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const sessionOp = useSessionOperation();
  // AURA-UX-02 You: one panel open at a time. Location & time keeps its own
  // conditional mount (as before); the preference panels stay mounted while
  // closed (`hidden`), so each loads once with the screen, exactly as when
  // they were always shown, and an unsaved edit survives closing its row.
  const [openSettingsPanel, setOpenSettingsPanel] = useSessionState<YouPanel | null>(initialOpenPanel ?? null);
  // AURA-PREF-01: `/?tab=you&section=availability|work-hours` (from Find a
  // Time and Plan My Day) opens "Work hours & availability" and scrolls to
  // that settings card.
  // Used once: the `section` parameter is then removed from the address, so a
  // later visit to You (or the location banner's own panel) is not overridden.
  // Read once per mount (a ref survives React's development double-run of effects).
  const deepLinkId = useRef<string | null>(typeof window === 'undefined' ? null : preferenceSectionIdFromSearch(window.location.search));
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const id = deepLinkId.current;
    if (!id) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('section');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    if (initialOpenPanel) return;
    setOpenSettingsPanel('hours');
    // Scroll once now and once after the settings cards have loaded
    // their data (their height changes as they render).
    const scroll = () => document.getElementById(id)?.scrollIntoView({ block: 'start' });
    const timers = [window.setTimeout(scroll, 0), window.setTimeout(scroll, 800)];
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);
  const [calendarCopyState, setCalendarCopyState] = useSessionState<'idle' | 'copied' | 'failed'>('idle');
  // AURA-ANDROID-REL-04 IR-01 (R4): in-app downloads are bound to the account
  // tapped under (lib/boundDownload.ts), never an ambient-cookie navigation.
  const [downloadNotice, setDownloadNotice] = useSessionState<string | null>(null);
  const [downloading, setDownloading] = useSessionState<'export' | 'calendar' | null>(null);
  const runDownload = async (kind: 'export' | 'calendar') => {
    if (downloading) return;
    setDownloading(kind);
    setDownloadNotice(null);
    try {
      const r = kind === 'export'
        ? await downloadBound('/api/users/export', 'myauramoment-export.json')
        : await downloadBound('/api/calendar/feed', 'auraschedule.ics');
      setDownloadNotice(downloadResultMessage(r));
    } finally {
      setDownloading(null);
    }
  };
  const calendarFeedUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/api/calendar/feed';
    return `${window.location.origin}/api/calendar/feed`;
  }, []);

  const handleCopyCalendarFeed = async () => {
    try {
      await navigator.clipboard.writeText(calendarFeedUrl);
      setCalendarCopyState('copied');
      window.setTimeout(() => setCalendarCopyState('idle'), 1800);
    } catch {
      setCalendarCopyState('failed');
      window.setTimeout(() => setCalendarCopyState('idle'), 1800);
    }
  };

  const toggleSettingsPanel = (panel: YouPanel) => {
    setOpenSettingsPanel((current) => (current === panel ? null : panel));
  };
  // Location, calendar, help and about mount only when open, so they are named in aria-controls only then.
  const KEPT_MOUNTED: YouPanel[] = ['rhythm', 'hours', 'notifications'];
  const rowFor = (panel: YouPanel) => ({
    disclosure: true,
    expanded: openSettingsPanel === panel,
    controls: KEPT_MOUNTED.includes(panel) || openSettingsPanel === panel ? `you-panel-${panel}` : undefined,
    onClick: () => toggleSettingsPanel(panel),
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xxl, paddingBottom: spacing.xxl, color: tokens.textPrimary }}>
      <PageHeader title="You" subtitle="Your life, your preferences and your account." />
      {/* I2-R6: inert while the session is not verified (see `sessionLocked`); Sign out below stays live. */}
      <div
        data-session-locked={sessionLocked ? 'true' : undefined}
        aria-disabled={sessionLocked || undefined}
        onClickCapture={sessionLocked ? blockWhileLocked : undefined}
        onKeyDownCapture={sessionLocked ? blockActivationKeyWhileLocked : undefined}
        style={sessionLockedRegionStyle}
      >
      <fieldset disabled={sessionLocked} style={sessionLockedFieldsetStyle}>

      {/* Profile (brief section 56) -- identity first: initial, name,
       * location (secondary), email (muted, tertiary). No card. */}
      <div data-you-profile style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
        <div aria-hidden="true" style={{ width: 52, height: 52, borderRadius: 26, flexShrink: 0, background: tokens.positiveSoft, display: 'flex', alignItems: 'center', justifyContent: 'center', color: tokens.accent, fontSize: rem(22), fontWeight: 800 }}>
          {userName.charAt(0).toUpperCase()}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ ...typography.sectionTitle, overflowWrap: 'anywhere' }}>{userName}</div>
          <div style={{ ...typography.meta, marginTop: 2 }}>{cityName} · {timezone}</div>
          <div style={{ ...typography.meta, marginTop: 2, overflowWrap: 'anywhere' }}>{email}</div>
        </div>
      </div>

      {/* My Life -- the things the user keeps in Aura. Each row opens its own
       * existing screen; nothing here repeats Home, Plan, Explore or Insights. */}
      <section aria-labelledby="you-my-life">
        <SectionHeading id="you-my-life">My Life</SectionHeading>
        <div style={groupStyle}>
          {/* Goals -> Planning Integration V1 PR B / Quick Capture V1 PR B: bare navigations to their own routes. */}
          <YouRow first icon="goal" title="My Goals" detail="What you're working toward" onClick={() => { sessionOp.navigate('/goals'); }} />
          <YouRow icon="plus" title="Things you want to do" detail="Capture it now, plan it when you're ready" onClick={() => { sessionOp.navigate('/captures'); }} />
          {onOpenMyRhythm && <YouRow icon="rhythm" title="My Rhythm" detail="Your weekly rhythms and this week's progress" onClick={onOpenMyRhythm} />}
          {/* AURA-MP-2 (D10): renamed only where the My People presentation flag is on (off in Production). */}
          {isMyPeoplePresentationEnabled() ? (
            <YouRow icon="people" title="My People" detail="The people who matter most" onClick={onOpenPeople} />
          ) : (
            <YouRow icon="people" title="People" detail="Manage the people you plan with" onClick={onOpenPeople} />
          )}
          {onOpenReflections && <YouRow icon="reflection" title="My Reflections" detail="Your days, in your own words" onClick={onOpenReflections} />}
          {/* AURA-UX-02-I1 (D-2): Insights, moved here from the navigation dock; "‹ You" returns here. */}
          {onOpenInsights && <YouRow icon="insights" title="Insights" detail="Patterns from your journey" onClick={onOpenInsights} />}
          {/* Product Structure V2: opens Plan's Moments section (a redirect, not a second copy). */}
          <YouRow icon="plan" title="Your Moments" detail="Moments you've created, in Plan" onClick={onOpenSharedMoments} badgeCount={sharedMomentsUnreadCount} />
          <YouRow icon="journal" title="Activity log" detail="What you've logged" onClick={onOpenActivityLog} />
          <YouRow icon="moon" title="Birth chart" detail="Your personal timing map" onClick={onOpenChart} />
        </div>
      </section>

      {/* My Preferences -- how Aura works for you. One row per area; each
       * opens in place. */}
      <section aria-labelledby="you-my-preferences">
        <SectionHeading id="you-my-preferences">My Preferences</SectionHeading>
        <div style={groupStyle}>
          <YouRow first icon="sunrise" title="Daily rhythm" detail="Day Builder ideas and preferred durations" {...rowFor('rhythm')} />
          <div id="you-panel-rhythm" hidden={openSettingsPanel !== 'rhythm'} style={panelStyle}>
            <DayBuilderSettings
              enabled={dayBuilderEnabled}
              mutedGroups={dayBuilderMutedGroups}
              priorities={dayBuilderPriorities}
              priorityPersonIds={dayBuilderPriorityPersonIds}
              onChange={onDayBuilderPrefsChange}
            />
            {/* Explicit Duration Preferences Controls + Consumption V1 -- a
             * self-contained panel (owns its own GET/PUT/DELETE). */}
            <PanelHeading>Preferred durations</PanelHeading>
            <ActivityDurationPreferences />
          </div>

          <YouRow icon="briefcase" title="Work hours & availability" detail="When you work and when you're free" {...rowFor('hours')} />
          <div id="you-panel-hours" hidden={openSettingsPanel !== 'hours'} style={panelStyle}>
            {/* Daily Rhythm V1 PR DR1 / Availability Context V1 PR H2 --
             * self-contained panels (each owns its own GET/PUT/DELETE). The
             * ids are the deep-link anchors (AURA-PREF-01). */}
            <div id={PREFERENCE_SECTION_IDS.workHours} style={{ scrollMarginTop: 18 }}>
              <PanelHeading first>Work hours</PanelHeading>
              <DailyRhythmSettings />
            </div>
            <div id={PREFERENCE_SECTION_IDS.availability} style={{ scrollMarginTop: 18 }}>
              <PanelHeading>Availability</PanelHeading>
              <AvailabilitySettings />
            </div>
          </div>

          <YouRow icon="location" title="Location & time" detail={locationConfirmed ? `${cityName} · ${timezone}` : `${cityName} · ${timezone} · Not yet confirmed`} {...rowFor('location')} />
          {openSettingsPanel === 'location' && (
            <div id="you-panel-location" style={panelStyle}>
              <p style={{ ...typography.meta, margin: `0 0 ${spacing.md}px` }}>
                Your selected location determines Panchang windows, calendar feed timing, and daily suggestions.
              </p>
              <LocationPicker
                currentCity={cityName}
                currentLatitude={latitude}
                currentLongitude={longitude}
                currentTimezone={timezone}
                onChanged={onLocationChanged}
              />
            </div>
          )}

          <YouRow icon="bell" title="Notifications" detail="Reminders and window alerts" {...rowFor('notifications')} />
          <div id="you-panel-notifications" hidden={openSettingsPanel !== 'notifications'} style={panelStyle}>
            <ReminderSettings enabled={remindersEnabled} onChange={onRemindersEnabledChange} />
            <NotificationSettings prefs={notificationPrefs} onChange={onNotificationPrefsChange} permission={alertPermission} enabled={alertsEnabled} onRequestPermission={onRequestAlertPermission} onTurnOff={onTurnOffAlerts} />
          </div>
        </div>
      </section>

      {/* My Account -- your data, help, and (below the locked region) sign out and delete. */}
      <section aria-labelledby="you-my-account">
        <SectionHeading id="you-my-account">My Account</SectionHeading>
        <div style={groupStyle}>
          <YouRow first icon="download" title="Export your data" detail={downloading === 'export' ? 'Preparing your download…' : 'Profile, plans, logs, reflections, people, groups and Moments'} onClick={() => void runDownload('export')} />
          {downloadNotice && (
            <div role="status" style={{ ...typography.meta, color: tokens.caution, padding: `${spacing.sm}px ${spacing.lg}px` }}>{downloadNotice}</div>
          )}
          <YouRow icon="plan" title="Calendar file" detail="Aura plans and Panchang windows as .ics" {...rowFor('calendar')} />
          {openSettingsPanel === 'calendar' && (
            <div id="you-panel-calendar" style={panelStyle}>
              <p style={{ ...typography.meta, margin: 0 }}>
                Export your upcoming Aura plans and today&apos;s Panchang windows as an `.ics` calendar file.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
                <button type="button" onClick={() => void runDownload('calendar')} disabled={downloading !== null} style={calendarPrimaryActionStyle}>
                  {downloading === 'calendar' ? 'Downloading…' : 'Download calendar'}
                </button>
                <button type="button" onClick={handleCopyCalendarFeed} style={calendarSecondaryActionStyle}>
                  {calendarCopyState === 'copied' ? 'Copied' : calendarCopyState === 'failed' ? 'Copy failed' : 'Copy link'}
                </button>
              </div>
            </div>
          )}
          <YouRow icon="help" title="Help & FAQ" detail="Learn more about Aura" {...rowFor('help')} />
          {openSettingsPanel === 'help' && (
            <div id="you-panel-help" style={panelStyle}>
              <HelpItem
                question="How does Aura choose a moment?"
                answer="Aura calculates Panchang windows for your location, scores the Muhurtham fit for the activity, then blends in time of day, duration, personal patterns, and logged outcomes."
              />
              <HelpItem
                question="Do I need birth details?"
                answer="No. Without birth details, Aura still uses location-based Panchang and Muhurtham timing. Birth details add a personal secondary signal when available."
              />
              <HelpItem
                question="Why log activities?"
                answer="Logs teach Insights which suggestions you actually follow and whether those windows line up with stronger days, streaks, and completion patterns."
              />
              <HelpItem
                question="Can I get my data out?"
                answer="Yes. Export your data downloads your profile settings, planned activities, logged activities, and daily check-ins as JSON."
              />
            </div>
          )}
          <YouRow icon="info" title="About Aura" detail="Version 1.0.0" {...rowFor('about')} />
          {openSettingsPanel === 'about' && (
            <div id="you-panel-about" style={panelStyle}>
              <div style={typography.bodyStrong}>Aura</div>
              <p style={{ ...typography.meta, marginTop: 6 }}>
                A personal timing assistant that turns Panchang and Muhurtham calculations into simple decisions: what to do now, when to plan something, and what your patterns are teaching you.
              </p>
              <div style={{ display: 'grid', gap: 6, marginTop: spacing.md, ...typography.meta }}>
                <span>Version 1.0.0</span>
                <span>Panchang Engine + Muhurta Fit Engine</span>
                <span>Your activity history stays tied to your account and can be exported any time.</span>
              </div>
            </div>
          )}
        </div>
      </section>

      </fieldset>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {/* AURA-MCP-REL-01-I1 (O-7): only a build that can serve MCP (the same inlined literal as
         * /api/mcp/connections; false in Production). It asks only while the session is verified and
         * stays visible through the sign-out itself. Its link is the way to Connected assistants. */}
        {(process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') && <AssistantSignOutNotice active={!sessionLocked} />}

        {signOutError && (
          <div role="alert" style={{ ...typography.body, color: tokens.textPrimary, textAlign: 'center' }}>
            {signOutError}
          </div>
        )}
        <DestructiveButton onClick={signingOut ? undefined : onSignOut} disabled={signingOut} style={{ width: '100%', minHeight: 44 }}>
          {signingOut ? 'Signing out…' : 'Sign out'}
        </DestructiveButton>
        {/* AURA-ACCOUNT-01-I1 (D1): You -> My Account -> Delete account, below Sign out. */}
        <a
          href="/account/delete"
          style={{ display: 'block', textAlign: 'center', minHeight: 44, lineHeight: '44px', color: tokens.danger, fontSize: rem(14), fontWeight: 600 }}
        >
          Delete account
        </a>
      </div>
    </div>
  );
}

type YouPanel = 'rhythm' | 'hours' | 'location' | 'notifications' | 'calendar' | 'help' | 'about';

// I2-R6: capture-phase block for the locked region (covers buttons, links and keyboard activation).
function blockWhileLocked(event: React.SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}
function blockActivationKeyWhileLocked(event: React.KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') blockWhileLocked(event);
}
const sessionLockedRegionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: spacing.xxl };
const sessionLockedFieldsetStyle: React.CSSProperties = { border: 0, margin: 0, padding: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: spacing.xxl };

/** One list per group (the Explore pattern): a single quiet surface, rows divided by a hairline. */
const groupStyle: React.CSSProperties = {
  background: tokens.cardBg,
  border: `1px solid ${tokens.cardBorder}`,
  borderRadius: radius.lg,
  boxShadow: tokens.cardShadow,
  boxSizing: 'border-box',
  overflow: 'hidden',
};

/** An opened row's content: flat, inside the same list (no card in a card). */
const panelStyle: React.CSSProperties = {
  borderTop: `1px solid ${tokens.borderSubtle}`,
  background: tokens.surfaceSubtle,
  padding: `${spacing.md}px ${spacing.lg}px ${spacing.lg}px`,
};

const calendarPrimaryActionStyle: React.CSSProperties = {
  minHeight: 44,
  border: `1px solid ${tokens.accentBorder}`,
  borderRadius: radius.md,
  background: tokens.positiveSoft,
  color: tokens.accent,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '0 16px',
  fontSize: rem(13),
  fontWeight: 700,
  cursor: 'pointer',
};

const calendarSecondaryActionStyle: React.CSSProperties = {
  ...calendarPrimaryActionStyle,
  border: `1px solid ${tokens.borderDefault}`,
  background: tokens.controlBg,
  color: tokens.textPrimary,
};

/** A group heading (h2): the page's three parts. */
function SectionHeading({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <div id={id}>
      <SectionHeader label={String(children)} />
    </div>
  );
}

/** A heading inside an opened row (h3). */
function PanelHeading({ children, first = false }: { children: React.ReactNode; first?: boolean }) {
  return <h3 style={{ ...typography.cardTitle, margin: first ? `0 0 ${spacing.sm}px` : `${spacing.lg}px 0 ${spacing.sm}px` }}>{children}</h3>;
}

/**
 * One row: icon, name, one line, and a chevron. A row that opens in place
 * says so (aria-expanded + aria-controls) and turns its chevron down.
 */
function YouRow({
  icon,
  title,
  detail,
  onClick,
  expanded,
  controls,
  disclosure = false,
  badgeCount,
  first = false,
}: {
  icon: IconName;
  title: string;
  detail: string;
  onClick: () => void;
  expanded?: boolean;
  controls?: string;
  /** Opens in place (aria-expanded) rather than going to another screen. */
  disclosure?: boolean;
  /** Aura Updates V1 -- a small unread-count pill next to the chevron.
   * Omitted or 0 renders nothing (brief section 9: subtle indicator only,
   * never a persistent zero). */
  badgeCount?: number;
  first?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={disclosure ? Boolean(expanded) : undefined}
      aria-controls={controls}
      data-you-row={title}
      style={{ display: 'flex', alignItems: 'center', gap: spacing.md, width: '100%', boxSizing: 'border-box', minHeight: 60, padding: `${spacing.md}px ${spacing.lg}px`, border: 'none', borderTop: first ? 'none' : `1px solid ${tokens.borderSubtle}`, background: 'transparent', color: tokens.textPrimary, textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
    >
      <span aria-hidden="true" style={{ width: 36, height: 36, borderRadius: 18, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: tokens.positiveSoft, color: tokens.accent }}>
        <Icon name={icon} size={18} />
      </span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ ...typography.bodyStrong, display: 'block', fontSize: rem(15) }}>{title}</span>
        <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>{detail}</span>
      </span>
      {Boolean(badgeCount) && (
        <span data-you-badge style={{ minWidth: 20, height: 20, borderRadius: 10, background: tokens.dangerAlt, color: tokens.textInverse, fontSize: rem(11), fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 6px', flexShrink: 0 }}>
          {badgeCount! > 9 ? '9+' : badgeCount}
          <span style={visuallyHidden}> unread</span>
        </span>
      )}
      <span aria-hidden="true" style={{ color: expanded ? tokens.accent : tokens.textMuted, display: 'flex', flexShrink: 0 }}>
        <Icon name={disclosure && expanded ? 'chevronDown' : 'chevronRight'} size={18} />
      </span>
    </button>
  );
}

const visuallyHidden: React.CSSProperties = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0 };

function HelpItem({ question, answer }: { question: string; answer: string }) {
  return (
    <div style={{ padding: `${spacing.sm}px 0`, borderBottom: `1px solid ${tokens.borderSubtle}` }}>
      <div style={typography.bodyStrong}>{question}</div>
      <p style={{ ...typography.meta, marginTop: 4 }}>{answer}</p>
    </div>
  );
}
