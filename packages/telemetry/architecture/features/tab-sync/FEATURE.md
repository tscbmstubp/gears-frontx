---
description: Feature specification of telemetry tab sync: the broadcast channel a client with application connectors and a consent source opens at start, the consent and identity-reset messages it announces for the consent gate, how a tab applies another tab's message, and what stays out of reach.
---

# Feature: Tab Sync

- [x] `p1` - **ID**: `cpt-frontx-telemetry-featstatus-tab-sync`

<!-- toc -->

- [1. Feature Context](#1-feature-context)
  - [1.1 Overview](#11-overview)
  - [1.2 Purpose](#12-purpose)
  - [1.3 Actors](#13-actors)
  - [1.4 References](#14-references)
- [2. Actor Flows (CDSL)](#2-actor-flows-cdsl)
  - [Application Changes Consent In One Tab](#application-changes-consent-in-one-tab)
  - [Application Resets The User In One Tab](#application-resets-the-user-in-one-tab)
  - [Tab Sync Through The Client's Lifecycle](#tab-sync-through-the-clients-lifecycle)
  - [A Script Posts On The Channel](#a-script-posts-on-the-channel)
- [3. Processes / Business Logic (CDSL)](#3-processes--business-logic-cdsl)
  - [Channel Open At Start](#channel-open-at-start)
  - [Announce](#announce)
  - [Pending Announcements After The Start Pass](#pending-announcements-after-the-start-pass)
  - [Message Receipt](#message-receipt)
  - [Message Check](#message-check)
  - [Applying A Received Change](#applying-a-received-change)
  - [Channel Close At Destroy](#channel-close-at-destroy)
- [4. States (CDSL)](#4-states-cdsl)
  - [Tab Sync State Machine](#tab-sync-state-machine)
- [5. Definitions of Done](#5-definitions-of-done)
  - [Only In A Client With Application Connectors](#only-in-a-client-with-application-connectors)
  - [The Channel Name](#the-channel-name)
  - [The Channel Opens Before The Store Reads](#the-channel-opens-before-the-store-reads)
  - [A Message Carries Its Kind Only](#a-message-carries-its-kind-only)
  - [Own Consent Calls Are Announced](#own-consent-calls-are-announced)
  - [Own Resets Are Announced](#own-resets-are-announced)
  - [Pending Announcements](#pending-announcements)
  - [A Received Change Is Not Announced Again](#a-received-change-is-not-announced-again)
  - [Each Tab Applies A Received Reset Itself](#each-tab-applies-a-received-reset-itself)
  - [A Received Consent Message Goes To The Client](#a-received-consent-message-goes-to-the-client)
  - [Anything Else On The Channel Is Ignored](#anything-else-on-the-channel-is-ignored)
  - [A Forged Message](#a-forged-message)
  - [No Channel, Or A Channel That Fails](#no-channel-or-a-channel-that-fails)
  - [Nothing After Destroy](#nothing-after-destroy)
  - [Every Ordering Across Tabs Keeps The Three Promises](#every-ordering-across-tabs-keeps-the-three-promises)
  - [The Package's Tests And Artifact Checks Pass](#the-packages-tests-and-artifact-checks-pass)
- [6. Acceptance Criteria](#6-acceptance-criteria)

<!-- /toc -->

## 1. Feature Context

The feature-entry identifier the kit's template places here is deliberately absent. That identifier kind is owned by a DECOMPOSITION, and a layer member owns no DECOMPOSITION, so declaring one here would be a reference with no definition. `cpt-frontx-telemetry-featstatus-tab-sync` above carries this feature's identity instead.

### 1.1 Overview

Covers how a consent change and an identity reset that the application makes in one tab reach the application's other open tabs in the same browser. In a client with application connectors and a consent source, tab sync opens one broadcast channel at start. When the consent gate asks, it posts a message that says only which kind of change happened. It hands each message from another tab to the client. A reset message makes the receiving tab clear its identity and replace its own pair. A consent message makes the receiving client read the application's stored answer through the consent source, which the consent-source feature defines.

A few terms used throughout:
- A tab is one page of the application with its own client. Any page or frame of the same origin that opens a channel of the same name is another tab to it. A started tab is a tab whose client's `start()` has run and whose client is not destroyed.
- The pair is a tab's session identifier and device identifier. The identity is the user identity only: the identifier the application supplies through `identify` and that the shipped user-info path stamps.
- The channel is the one `BroadcastChannel` a client's tab sync opens. The shipped key builder, `getLocalStorageKey` in the package's utilities, makes its name from the scope `tab_sync` and the configured storage prefix: `telemetry_`, then the prefix and an underscore when a prefix is set, then `tab_sync`. With the prefix `shop` the name is `telemetry_shop_tab_sync`; with no prefix it is `telemetry_tab_sync`. The two storage keys come from the same builder, so clients that share the pair in browser storage share the channel, and applications on one origin with different prefixes do not hear each other.
- A tab message is a plain object whose field `kind` is `'consent'` for a consent change or `'reset'` for an identity reset. Tab sync posts a message with that one field and nothing else: no consent state, no identity, no pair, and no identifier of the message itself. A browser delivers each posted message once to each other channel of the same name, so a message needs no identity to be handled once, and a forged message could always carry a fresh one.
- A received value is a tab message when it is an object, not null and not an array, whose `kind` is one of the two kinds. Any other field is ignored and never read, so tabs that run different versions of the package keep hearing each other across a deployment. Anything else on the channel is not a tab message.
- An own change is a valid `setConsent` call or a `resetIdentity()` call that the application makes in this tab, including one a connector handler makes. A received change is one the client applies because of a message from another tab. While tab sync applies a received change, it is applying; a call a connector handler makes then takes effect in this tab and is not announced. Only own changes made while tab sync is not applying are announced.
- To announce is to post one tab message of a kind on the channel.
- The post-pending step is `cpt-frontx-telemetry-algo-tab-sync-post-pending`, which the client's start runs right after the consent gate's start pass. A pending announcement is an announcement the consent gate asks for before that step has run. That includes one asked for before start and one a connector handler triggers during the start pass. Tab sync keeps at most one per kind, in the order the first of each kind was asked for.
- The consent source is the synchronous function that the application supplies and that returns the answer it stored. The consent-source feature defines the option and every read of it. A client with application connectors and no consent source keeps its consent gate locked and does not open tab sync, as `cpt-frontx-telemetry-algo-consent-source-lock` defines.
- A client with application connectors is a client created with at least one connector the application supplies. The shipped collector is not an application connector.
- The effective state is the consent gate's effective consent state, as the consent-gate feature defines it.
- The reset time, the reset rule and absent are the identifier store's, as the identifier-storage feature defines them. After a reset, a stored session that started strictly before the tab's reset time is absent under the reset rule, and the tab does not take it up; one that started at the reset time or later is taken.
- A development notice is a console message that only the development build shows, through the dev inspector.

Tab sync has no public method. The client builds it in a client with application connectors, opens it at start when the client has a consent source, and closes it at destroy. The consent gate asks it to announce. In a locked client, one with application connectors and no consent source, tab sync drops every announcement the gate asks for and is never opened, as `cpt-frontx-telemetry-algo-consent-source-lock` defines. A client without application connectors has no tab sync and behaves as shipped.

How the parts connect:
- The client builds tab sync before the consent gate and gives the gate tab sync's announce, which the gate calls from `inst-chg-announce` and `inst-rst-announce`. A client without application connectors gives the gate none. The client tells tab sync at construction whether the gate is locked, so a locked client's tab sync drops each announcement.
- The client builds tab sync with the configured storage prefix, the shipped logger, the dev inspector, the client's destroyed state, and two client entry points: one that applies a received reset and one that takes the hand-off of a received consent change.
- The entry for a received reset calls the gate's identity reset as `resetIdentity()` does, with the origin marked as received. The gate's reset entry takes that origin, and a queued call carries it, so `inst-rst-announce` sees it.
- The entry for a consent hand-off belongs to the consent-source feature, `cpt-frontx-telemetry-algo-consent-source-message-read`. A client without a consent source opens no channel, so no hand-off reaches it.

Receipt is never re-entrant with this tab's own work. `start()`, `destroy()` and every consent gate operation run synchronously, and a browser delivers a posted message in a later task. So no message arrives during this tab's start, during its destroy, or while its gate runs an operation, including one inside a connector handler. A message is applied when it is received. The test stand-in delivers a message outside any client call for the same reason. A connector handler can still call `setConsent` or `resetIdentity()` while this tab applies a received change, since the gate passes changes to connectors then; tab sync is applying at that moment and does not announce the call, so messages cannot loop between tabs through connector handlers.

Why the channel opens before the consent gate's start pass. The start pass gives the identifier store its first mode, which is the store's first read of browser storage, and the client reads the consent source before it. A change another tab makes before the channel opens is therefore visible in what start reads, and a change made after it arrives as a message once start has returned.

What the tabs hold after a reset message. Every tab the message reaches makes its own new pair; the message carries none. A tab in memory keeps its new pair in memory. A tab in browser storage writes its new pair, so when the last tab to apply the reset is in browser storage, browser storage holds its pair. The other tabs in browser storage take up that session on their next session read, because a stored session that started at a tab's reset time or later is not absent under the reset rule. When the last tab to apply the reset is in memory, it removes both keys, as the limit on a reset reaching a tab without a grant says. Device identifiers differ in memory until the next page load, because a tab that has applied a reset takes over no stored device identifier; at the next page load every tab reads the stored one.

Limits, each with its consequence. They are stated here and not removed by this feature:
- No consent source. A client with application connectors and no consent source keeps its gate locked, with an effective state of denied whatever the application sets, and opens no channel, as `cpt-frontx-telemetry-dod-consent-source-missing` defines. Neither its consent changes nor its identity resets reach another tab, and it hears none from them. While it is started its effective state is denied, so it removes the stored pair of a granted tab, and a returning user's device identifier is lost at the next page load.
- No `BroadcastChannel`, or a channel that cannot be opened. Nothing crosses in either direction. A consent change and an identity reset stay in their own tab, and the application has to pass both to each tab itself. The other tabs keep stamping the earlier identity and their earlier device identifier for the page load; in browser storage their next session read picks up the session the resetting tab wrote.
- A change in flight. Between a change in one tab and the message's arrival in another, a record the other tab makes carries its earlier consent treatment, its earlier identity and its earlier pair. Two effects of that gap last for the rest of the page load: a session the other tab makes in the gap can be taken up by the tab that reset, and a page that loads in the gap, or a tab that is granted in it, can take over a device identifier the other tab stored. A session that started in the same millisecond in which a tab applies a reset is not from before that reset under the reset rule, so a tab can take up such a session even when another tab made it just before the reset. A granted tab can write the session back between a denial in another tab and the arrival of that message, and the device identifier too when a reset reaches it in that gap; it removes both when the message arrives and its source says denied.
- A reset reaching a tab without a grant, while tabs disagree on consent. A tab in memory removes both keys when it applies a reset, its own or another tab's. A granted tab writes its session again on its next refresh, but writes its device identifier again only after a failed write of it, so the stored device identifier is gone and that tab's device identifier is lost at its next page load. This happens only while tabs disagree on consent. The same removal is one of the ways a tab ends the exception in the second ordering promise.
- A call a connector handler makes while this tab applies a change from another tab. It takes effect in this tab and never reaches the other tabs.
- A tab closed or destroyed before a message reaches it. A tab closed before a reset message arrives can leave in browser storage the pair it wrote last, which the next page load reads. A granted tab closed before a denial message arrives leaves both keys until a client next starts without a grant.
- A consent call or a reset made before start. Its announcement is posted after the start pass, so until the tab starts the other tabs hear nothing of it. When the application stored a new answer for that consent call, the other tabs keep their earlier state until then. A tab closed or destroyed before it starts posts nothing, and the other tabs keep their earlier state until their next consent message or their next start.
- A page in the back/forward cache, or frozen or discarded by the browser. It receives no message while it is there. When it comes back it carries its earlier in-memory state, its consent state, its identity and its held pair, until its next consent call or reset. Its stored identifiers follow the identifier store's rules: in browser-storage mode its next session read takes up a valid stored session that is not absent under its reset rule, and its device identifier stays the one it holds. A discarded page that is loaded again is a new page load.
- Two consent changes in quick succession. A tab reads the answer as it is when it handles a message, so two changes can reach it as one. After a denial and an immediate grant it reads granted and never applies the denial.
- Other browsers, other browser profiles, other origins and other storage prefixes are not reached.
- `identify` is not carried. After a reset the other tabs are anonymous until their own application code identifies the user.
- Any script on the origin can post on the channel. A consent message it forges only makes each tab hand the change to its client, which reads the application's own answer again, so the script cannot change consent through the channel. A reset message has no such check. Any script on the origin can post one, and repeat it without limit. Each one makes every open tab clear the stamped user identifier, pass, hold or drop a cleared identity change to its connectors by its consent state, and replace its pair. That loses attribution and continuity and exposes no data, and the package puts no bound on it. The package's reporting surface gives a microfrontend no reset: neither the reporter nor the receiver offers one. A script on the origin that posts to the channel directly is outside what the package can prevent.

Out of scope:
- The consent source option, which `cpt-frontx-telemetry-flow-consent-source-start` and `cpt-frontx-telemetry-flow-consent-source-other-tab` cover: the option itself, its read at start, its read on a consent message and how the client applies the answer, and the locked gate of a client with application connectors and no source, which opens no channel and shows one development notice, as `cpt-frontx-telemetry-flow-consent-source-missing` defines. Here a consent message ends at the hand-off to the client. The consent-source feature also owns the end-to-end test that a consent change in one client reaches a second client, and the test that a state applied from the consent source is not announced.
- The catalog version.
- The event naming convention.
- The flow sequence number.

Not applicable to this feature:
- Authentication, authorization and audit: a tab message carries no credential and names no sender, and is trusted only as far as the limit on scripts above says; nothing is audited.
- User interface and accessibility: the feature has no user interface.
- Rollout and rollback: a client without application connectors has no tab sync, so there is nothing to switch on in stages.
- Sending: nothing leaves the browser. The channel reaches only pages of the same origin in the same browser profile.
- Persistence: tab sync stores nothing. The pending announcements live in memory until the start pass ends.
- Performance: a message costs one object check and at most one gate operation or one hand-off to the client. Tab sync runs no timer, polls nothing and reads no browser storage itself.
- Compliance: a message carries no personal data, and tab sync keeps nothing. The consent and reset rules it carries to other tabs are those of the requirements cited in section 1.2, which the consent-gate and identifier-storage features apply.
- Health and operations: tab sync runs no process of its own to monitor. A failed post or close goes to the shipped logger, and a channel that cannot be opened raises one development notice.

### 1.2 Purpose

Realizes the cross-tab half of the consent requirement and of the identity-reset requirement. A consent change made in one tab takes effect in the application's other open tabs without a reload, through the consent source. A reset made in one tab clears the identity and replaces the pair in every open tab it reaches. A consent message carries no state, so a script that posts on the channel cannot change consent.

The consent gate calls tab sync from two steps of the consent-gate feature: `inst-chg-announce` of `cpt-frontx-telemetry-algo-consent-gate-consent-change` and `inst-rst-announce` of `cpt-frontx-telemetry-algo-consent-gate-identity-reset`. Those steps are defined there. The client's start opens the channel after `inst-open-dispatch` of `cpt-frontx-telemetry-algo-connector-delivery-start` and before `cpt-frontx-telemetry-algo-consent-gate-start-pass`, and posts the pending announcements right after that start pass. The client's destroy closes the channel after `inst-attach-after-shipped-teardown` and before `inst-destroy-flush` of `cpt-frontx-telemetry-algo-connector-delivery-destroy`, first among the steps destroy adds.

Tab sync never throws into the application's call and holds a fixed amount in memory: at most two pending announcements.

**Requirements**: `cpt-frontx-telemetry-fr-consent-gate`, `cpt-frontx-telemetry-fr-identity-consent`, `cpt-frontx-telemetry-nfr-non-blocking-emission`

**Principles**: `cpt-frontx-telemetry-principle-shell-owns-application-state`, `cpt-frontx-telemetry-principle-recording-never-fails-caller`

**Components**: `cpt-frontx-telemetry-component-tab-sync`, `cpt-frontx-telemetry-component-client`, `cpt-frontx-telemetry-component-consent-gate`, `cpt-frontx-telemetry-component-identifier-store`, `cpt-frontx-telemetry-component-dev-inspector`

### 1.3 Actors

| Actor | Role in Feature |
|-------|-----------------|
| `cpt-frontx-telemetry-actor-application-developer` | Supplies connectors, stores the consent answer before telling the client, and changes consent or resets the user in one tab |
| `cpt-frontx-telemetry-actor-end-user` | Has several tabs of the application open, and answers consent or signs out in one of them |
| `cpt-frontx-telemetry-actor-shell` | Owns the only client of each tab, so the only tab sync of each tab |
| `cpt-frontx-telemetry-actor-microfrontend` | Runs script on the same origin, which can post on the channel; a forged message changes no consent state |
| `cpt-frontx-telemetry-actor-analytics-backend` | Receives records from every tab under that tab's consent state, identity and pair |

### 1.4 References

- **PRD**: [PRD.md](../../PRD.md)
- **Design**: [DESIGN.md](../../DESIGN.md), the tab sync component and the tab message in the domain model
- **Dependencies**: The consent-gate feature: its consent change and its identity reset ask tab sync to announce, and its identity reset applies a reset another tab reports. The identifier-storage feature: its identity reset makes each tab's own new pair, and its session read-through is how the tabs end on one session. The connector-delivery feature: its start and destroy name the points where the channel opens, the pending announcements are posted and the channel closes. The consent-source feature: what the client does with a consent message. Sibling features are named rather than cited by identifier, because the identifier kind that would name a feature belongs to a DECOMPOSITION.

## 2. Actor Flows (CDSL)

**Use cases**: `cpt-frontx-telemetry-usecase-connect-backend`

### Application Changes Consent In One Tab

- [x] `p1` - **ID**: `cpt-frontx-telemetry-flow-tab-sync-consent-change`

**Actor**: `cpt-frontx-telemetry-actor-application-developer`

**Realizes**: `cpt-frontx-telemetry-seq-connector-delivery-under-consent`

**Success Scenarios**:
- Two started tabs of one application have clients with connectors and consent sources. The end user denies consent in the first tab. The application stores the answer and calls `setConsent('denied')`. The first tab applies it and posts one consent message. The second tab receives it and tells its client, which reads the consent source and applies the answer, as the consent-source feature defines.
- The application calls `setConsent` with a state that leaves the effective state as it is. The tab still posts a consent message, so a receiving tab that disagrees reads the answer again, and a receiving tab in memory removes both keys again.
- The application calls `setConsent` one or more times before start. The tab posts one consent message right after the consent gate's start pass.

**Error Scenarios**:
- The second tab's client has no consent source: it opened no channel, so the message does not reach it, as `cpt-frontx-telemetry-dod-consent-source-missing` defines.
- The channel cannot be opened: nothing is posted, the development build shows one notice at start, and the change stays in the first tab.
- Posting throws: the failure goes to the shipped logger, the change stays in the first tab, and `setConsent` returns normally.
- The application calls `setConsent` with a value that is not a consent state, or after destroy: nothing is announced.
- The first tab's client has no consent source, so its gate is locked: tab sync drops the announcement and nothing is posted.

**Steps**:
1. [x] - `p1` - Application stores the end user's answer where every tab reads it, then calls `setConsent(state)` in the first tab - `inst-cc-call`
2. [x] - `p1` - The first tab's consent gate applies the change, and after the identifier store has acted it asks tab sync to announce a consent change, using `cpt-frontx-telemetry-algo-tab-sync-announce` - `inst-cc-announce`
3. [x] - `p1` - Tab sync posts a consent message, or keeps it pending and posts it right after the start pass, using `cpt-frontx-telemetry-algo-tab-sync-post-pending` - `inst-cc-post`
4. [x] - `p1` - In a later task, the second tab's tab sync receives the message, using `cpt-frontx-telemetry-algo-tab-sync-receive` - `inst-cc-receive`
5. [x] - `p1` - **IF** the value is a tab message, tab sync hands it to the client, using `cpt-frontx-telemetry-algo-tab-sync-apply` - `inst-cc-hand-off`
6. [x] - `p1` - The client reads the consent source and applies the answer, as the consent-source feature defines, and does not announce it - `inst-cc-read-source`
7. [x] - `p1` - **RETURN** nothing to the application in either tab - `inst-cc-return`

### Application Resets The User In One Tab

- [x] `p1` - **ID**: `cpt-frontx-telemetry-flow-tab-sync-reset`

**Actor**: `cpt-frontx-telemetry-actor-application-developer`

**Realizes**: `cpt-frontx-telemetry-seq-connector-delivery-under-consent`

**Success Scenarios**:
- A user signs out in the first tab and the application calls `resetIdentity()`. The first tab clears its identity, replaces its pair and posts one reset message. The second tab clears its identity, makes its own new pair, and passes, holds or drops a cleared identity change by its own effective state.
- Both tabs are granted. Each writes its own new pair, so browser storage holds the pair of the last tab to apply the reset, which is in browser storage. On its next session read the other tab takes up that session. Each tab keeps its own device identifier in memory until its next page load.
- The application calls `resetIdentity()` before start. The tab posts one reset message right after the consent gate's start pass.

**Error Scenarios**:
- The second tab is closed or destroyed before the message arrives: nothing changes there, and its last written pair may stay in browser storage, as section 1.1 states.
- The channel cannot be opened: the reset stays in the first tab.
- The second tab's gate throws while it applies the reset: tab sync catches the error and logs it through the shipped logger, and nothing reaches the channel.
- The second tab is not granted: it removes both keys, so the stored pair of a granted first tab is gone, as the limit on a reset reaching a tab without a grant says.
- A connector handler in the second tab calls `resetIdentity()` or `setConsent` while the reset is applied: the call takes effect in the second tab and is not announced.

**Steps**:
1. [x] - `p1` - Application calls `resetIdentity()` in the first tab - `inst-rr-call`
2. [x] - `p1` - The first tab's consent gate clears the stamped identifier and has the identifier store replace the pair, then asks tab sync to announce an identity reset, using `cpt-frontx-telemetry-algo-tab-sync-announce` - `inst-rr-announce`
3. [x] - `p1` - In a later task, the second tab's tab sync receives the message, using `cpt-frontx-telemetry-algo-tab-sync-receive` - `inst-rr-receive`
4. [x] - `p1` - **IF** the value is a tab message, the client applies the reset as a received change, using `cpt-frontx-telemetry-algo-tab-sync-apply` - `inst-rr-apply`
5. [x] - `p1` - The second tab's identifier store makes that tab's own new pair, using `cpt-frontx-telemetry-algo-identifier-storage-identity-reset`; nothing in the message is used for it - `inst-rr-new-pair`
6. [x] - `p1` - Records in the second tab carry no user identifier from the shipped user-info path and carry the new pair, until that tab's own application code identifies the user again - `inst-rr-record`
7. [x] - `p1` - **RETURN** nothing to the application in either tab - `inst-rr-return`

### Tab Sync Through The Client's Lifecycle

- [x] `p1` - **ID**: `cpt-frontx-telemetry-flow-tab-sync-lifecycle`

**Actor**: `cpt-frontx-telemetry-actor-application-developer`

**Success Scenarios**:
- The application creates a client with connectors and a consent source. The client builds tab sync, which opens nothing. The application starts the client: the channel opens after dispatch and before the consent gate's start pass, so before the identifier store first reads browser storage. Announcements asked for before then, and during the start pass, are posted right after the start pass.
- The application destroys the client. Tab sync closes the channel first among the steps destroy adds, before any connector is asked to flush. Nothing is announced after destroy, and nothing a closed channel would deliver is applied.

**Error Scenarios**:
- The browser has no `BroadcastChannel`, creating the channel throws, or listening to it throws: tab sync is unavailable for the page load, the pending announcements are dropped, start goes on without an error, and the development build shows one notice.
- The consent gate throws while it takes the result of the consent source read at start, or the start pass throws: the pending announcements are dropped, none is posted, and the same error reaches the caller of `start()`. The read itself never throws: a source that throws counts as denied and is logged, as the consent-source feature defines.
- A connector's handler destroys the client during start: destroy drops the pending announcements and none is posted.
- Start throws before the channel opens: tab sync stays not started and posts nothing for the page load; the client is single-use.
- Closing the channel throws: the failure goes to the shipped logger and destroy goes on.
- The application supplies no connector: the client has no tab sync and behaves as shipped.
- The application supplies connectors and no consent source, so the gate is locked: start does not open tab sync and does not run its post-pending step, tab sync drops every announcement, and it stays not started until destroy closes it without ever having constructed a channel, as `cpt-frontx-telemetry-algo-consent-source-lock` defines.

**Steps**:
1. [x] - `p1` - Developer creates the client with at least one application connector; the client builds tab sync, which opens no channel and posts nothing - `inst-lc-create`
2. [x] - `p1` - Developer may call `setConsent` or `resetIdentity()` before start; tab sync keeps a pending announcement of each kind, or drops it in a locked client - `inst-lc-before-start`
3. [x] - `p1` - Developer starts the client; after dispatch opens, **IF** the gate is not locked, tab sync opens the channel, using `cpt-frontx-telemetry-algo-tab-sync-open`. A locked client skips this step and opens no channel, as `cpt-frontx-telemetry-algo-consent-source-lock` defines - `inst-lc-open`
4. [x] - `p1` - **TRY** run the part of start between the channel open and the end of the consent gate's start pass: in a client that is not locked, the read at start of the consent source, `cpt-frontx-telemetry-algo-consent-source-start-read`, whose read never throws but whose hand-over of the result to the consent gate can; then `cpt-frontx-telemetry-algo-consent-gate-start-pass`, in which the identifier store takes its first mode - `inst-lc-start-pass`
5. [x] - `p1` - **CATCH** an error from that part: remember it, run `cpt-frontx-telemetry-algo-tab-sync-post-pending` with the start pass marked as thrown, which drops the pending announcements, then rethrow the same error unchanged; start ends there - `inst-lc-start-pass-threw`
6. [x] - `p1` - **IF** the client was destroyed during that part, start returns at once and does not run the post-pending step; destroy has dropped the pending announcements - `inst-lc-destroyed-in-pass`
7. [x] - `p1` - **ELSE IF** the gate is not locked, tab sync posts the pending announcements, using `cpt-frontx-telemetry-algo-tab-sync-post-pending`. A locked client skips this step; its tab sync kept nothing pending - `inst-lc-post-pending`
8. [x] - `p1` - Developer destroys the client; after the shipped teardown, tab sync closes the channel, using `cpt-frontx-telemetry-algo-tab-sync-close` - `inst-lc-close`
9. [x] - `p1` - **RETURN** nothing more from tab sync for the page load; the client is single-use - `inst-lc-return`

### A Script Posts On The Channel

- [x] `p2` - **ID**: `cpt-frontx-telemetry-flow-tab-sync-forged-message`

**Actor**: `cpt-frontx-telemetry-actor-microfrontend`

**Success Scenarios**:
- A script on the origin posts a value that is not a tab message. Every tab ignores it: nothing is applied, logged or shown.
- A script posts a consent message. Each tab hands it to its client, which reads the application's own answer again. No tab's consent state changes to anything but the application's stored answer.
- A script posts a reset message. Each tab applies it as a reset from another tab: the identity is cleared, a cleared identity change is passed, held or dropped by that tab's consent state, and the pair is replaced. Attribution and continuity are lost and nothing is exposed.

**Error Scenarios**:
- A script posts reset messages again and again: each one is applied, and the package puts no bound on them, as section 1.1 states.

**Steps**:
1. [x] - `p1` - A script opens a channel of the same name and posts a value - `inst-fg-post`
2. [x] - `p1` - Each started tab receives it, using `cpt-frontx-telemetry-algo-tab-sync-receive`, and checks it, using `cpt-frontx-telemetry-algo-tab-sync-check-message` - `inst-fg-check`
3. [x] - `p1` - **IF** the value is not a tab message, the tab ignores it - `inst-fg-ignore`
4. [x] - `p1` - **ELSE** the tab applies it as any message from another tab, using `cpt-frontx-telemetry-algo-tab-sync-apply` - `inst-fg-apply`
5. [x] - `p1` - **RETURN** nothing; nothing in the message sets a consent state, an identity or a pair - `inst-fg-return`

## 3. Processes / Business Logic (CDSL)

### Channel Open At Start

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-open`

The client's start calls this in a client with application connectors and a consent source, after `inst-open-dispatch` of `cpt-frontx-telemetry-algo-connector-delivery-start`. A client with application connectors and no consent source has a locked gate and does not call it, as `cpt-frontx-telemetry-algo-consent-source-lock` defines. It runs before the client reads the consent source, as the consent-source feature places that read, and before `cpt-frontx-telemetry-algo-consent-gate-start-pass`, so the channel is open before the identifier store first reads browser storage. Section 1.1 says why that order matters. The shipped start guards return before this point for a missing `window`, a second start and a start after destroy.

**Input**: Tab sync not started, with any pending announcements; the configured storage prefix

**Output**: Tab sync open, or unavailable for the page load

**Steps**:
1. [x] - `p1` - Make the channel name with the shipped key builder, `getLocalStorageKey`, from the scope `tab_sync` and the configured storage prefix - `inst-op-name`
2. [x] - `p1` - **IF** the environment has no `BroadcastChannel` constructor - `inst-op-check-present`
   1. [x] - `p1` - Set tab sync unavailable, forget the pending announcements, have the dev inspector show one development notice that consent changes and identity resets made in this tab do not reach the application's other tabs and theirs do not reach this one, so the application has to pass both to each tab, and **RETURN** nothing. Nothing is logged and nothing is thrown - `inst-op-absent`
3. [x] - `p1` - **TRY** create the channel with that name - `inst-op-create`
4. [x] - `p1` - **CATCH** a constructor that throws: set tab sync unavailable, forget the pending announcements, show the same development notice once, and **RETURN** nothing. Nothing is logged and nothing reaches the caller of `start()` - `inst-op-create-failed`
5. [x] - `p1` - **TRY** listen for the channel's `message` events with `cpt-frontx-telemetry-algo-tab-sync-receive`. Tab sync does not listen for `messageerror`, so a message the browser cannot deserialize is ignored - `inst-op-listen`
6. [x] - `p1` - **CATCH** a listener that cannot be attached: close the channel, logging a close that throws through the shipped logger, set tab sync unavailable, forget the pending announcements, show the same development notice once, and **RETURN** nothing - `inst-op-listen-failed`
7. [x] - `p1` - Set tab sync open - `inst-op-open`
8. [x] - `p1` - **RETURN** nothing; start goes on to the consent source read at start and the consent gate's start pass - `inst-op-return`

### Announce

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-announce`

The consent gate calls this in a client with application connectors: step `inst-chg-announce` of `cpt-frontx-telemetry-algo-consent-gate-consent-change` for every valid own `setConsent` call, and step `inst-rst-announce` of `cpt-frontx-telemetry-algo-consent-gate-identity-reset` for every own reset. Both steps come after the identifier store has acted and before anything reaches a connector. A browser delivers a posted message in a later task, so another tab handles it after this tab's gate operation has ended. A change applied because of another tab's message never reaches this algorithm, and a call a connector handler makes while that change is applied stops at `inst-an-check-applying`. In a locked client tab sync drops every announcement before these steps, as `inst-lk-drop-announcements` of `cpt-frontx-telemetry-algo-consent-source-lock` defines, so nothing is kept pending or posted.

**Input**: A kind: consent or reset

**Output**: One tab message posted, a pending announcement kept, or nothing

**Steps**:
1. [x] - `p1` - **IF** tab sync is closed or unavailable, **RETURN** nothing; nothing is announced after destroy, and nothing is announced without a channel - `inst-an-check-closed`
2. [x] - `p1` - **IF** tab sync is applying a received change, **RETURN** nothing. The call that asked, made by a connector handler during that application, has taken effect in this tab and is not announced, so messages cannot loop between tabs through connector handlers - `inst-an-check-applying`
3. [x] - `p1` - **IF** the pending announcements have not been posted yet, keep a pending announcement of this kind, unless one of this kind is already kept, and **RETURN** nothing. This holds before start and during the consent gate's start pass, also for a call a connector handler makes there: nothing is posted before the post-pending step runs - `inst-an-pending`
4. [x] - `p1` - **TRY** post a tab message with that kind and no other field - `inst-an-post`
5. [x] - `p1` - **CATCH** a post that throws: log it through the shipped logger and go on. The message is lost and is not posted again; nothing reaches the gate or the application - `inst-an-post-failed`
6. [x] - `p1` - **RETURN** nothing - `inst-an-return`

### Pending Announcements After The Start Pass

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-post-pending`

The client's start calls this at `inst-lc-post-pending` of `cpt-frontx-telemetry-flow-tab-sync-lifecycle`, right after `cpt-frontx-telemetry-algo-consent-gate-start-pass` returns and before `inst-install-page-listeners` of `cpt-frontx-telemetry-algo-connector-delivery-start`. It also calls this at `inst-lc-start-pass-threw`, when the consent gate throws while it takes the result of the consent source read at start or the start pass throws, with the start pass marked as thrown, before it rethrows that same error. When a connector destroyed the client during the start pass, start returns at once and does not call this: destroy has already closed tab sync and dropped the pending announcements. By this point the identifier store has its mode, its device identifier, and any reset called before start applied. The session is written later in start, by the first refresh. A tab that receives a message posted here acts in a later task, after this tab's start has returned.

**Input**: The pending announcements, and whether the start pass returned or threw

**Output**: Each pending announcement posted once, or all dropped; none left pending

**Steps**:
1. [x] - `p1` - **IF** tab sync is closed or unavailable, **RETURN** nothing; the pending announcements were dropped when it closed or when the channel failed to open - `inst-pp-check-closed`
2. [x] - `p1` - Take the pending announcements out, forget them, and mark them posted, so an announcement asked for from here on is posted at once - `inst-pp-take`
3. [x] - `p1` - **IF** the start pass threw, drop what was taken out and **RETURN** nothing; the client then rethrows the start pass's error unchanged - `inst-pp-check-threw`
4. [x] - `p1` - **FOR EACH** kind taken out, in the order the first of each kind was asked for - `inst-pp-each`
   1. [x] - `p1` - Post it as steps `inst-an-post` and `inst-an-post-failed` of `cpt-frontx-telemetry-algo-tab-sync-announce` do; a post that throws is logged and the next kind is still posted - `inst-pp-post`
5. [x] - `p1` - **RETURN** nothing; start goes on to install the page-lifecycle listeners - `inst-pp-return`

### Message Receipt

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-receive`

The channel's `message` listener calls this for each message that another channel of the same name posts, with the message event. A channel never receives its own posts, and a browser delivers each posted message once to each other channel. Delivery is a later task, so this never runs during this tab's start, its destroy or one of its gate operations, as section 1.1 says.

**Input**: A message event

**Output**: The event ignored, or the change handed to the client

**Steps**:
1. [x] - `p1` - **IF** tab sync is closed, or the client is destroyed, **RETURN** nothing. A browser delivers nothing to a closed channel; this guard keeps a late call from doing anything - `inst-rc-check-closed`
2. [x] - `p1` - Take the received value from the event's `data`; nothing else of the event is read - `inst-rc-data`
3. [x] - `p1` - **IF** the value is not a tab message, using `cpt-frontx-telemetry-algo-tab-sync-check-message`, **RETURN** nothing. Nothing is logged or shown, since any script on the origin can post anything - `inst-rc-check-shape`
4. [x] - `p1` - Apply its kind, using `cpt-frontx-telemetry-algo-tab-sync-apply` - `inst-rc-apply`
5. [x] - `p1` - **RETURN** nothing; nothing is thrown to the channel - `inst-rc-return`

### Message Check

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-check-message`

The message receipt calls this for every received value, the `data` of a message event. Only `kind` is read. A field the package does not know is ignored, so a tab keeps hearing a tab that runs another version of the package across a deployment.

**Input**: A received value

**Output**: Its kind, or not a tab message

**Steps**:
1. [x] - `p1` - **IF** the value is not an object, is null or is an array, **RETURN** not a tab message - `inst-ck-object`
2. [x] - `p1` - **IF** its `kind` is neither `'consent'` nor `'reset'`, including a value with no `kind`, **RETURN** not a tab message - `inst-ck-kind`
3. [x] - `p1` - **RETURN** its kind; no other field is read - `inst-ck-return`

### Applying A Received Change

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-apply`

The message receipt calls this. A received change goes through the same gate path as the client's own change, without the announce step, so it is never announced again. While it runs, tab sync is applying, so a call a connector handler makes during it is not announced either. No gate operation runs when a message arrives, so a received reset runs at once and never waits behind another operation.

**Input**: A kind: consent or reset

**Output**: The change handed to the client

**Steps**:
1. [x] - `p1` - Mark tab sync applying - `inst-ap-mark`
2. [x] - `p1` - **TRY** hand the change to the client, as below - `inst-ap-try`
   1. [x] - `p1` - **IF** the kind is reset - `inst-ap-check-reset`
      1. [x] - `p1` - Have the client apply a reset from another tab, through its entry for a received reset: it runs `cpt-frontx-telemetry-algo-consent-gate-identity-reset` as a call to `resetIdentity()` does, through the same gate entry and its operation queue, with the origin marked as received. The stamped identifier is cleared, the identifier store replaces the pair, using `cpt-frontx-telemetry-algo-identifier-storage-identity-reset`, and a cleared identity change is passed, held or dropped by this tab's effective state. The reset skips `inst-rst-announce` - `inst-ap-reset`
      2. [x] - `p1` - The store makes this tab's own new pair. The message carries no identifier, so the tabs do not share the new device identifier through it - `inst-ap-own-pair`
   2. [x] - `p1` - **ELSE** the kind is consent - `inst-ap-check-consent`
      1. [x] - `p1` - Tell the client that consent changed in another tab, through its entry for a consent hand-off. The client reads the consent source and applies the answer, as the consent-source feature defines, without announcing it - `inst-ap-consent`
3. [x] - `p1` - **CATCH** an error the client or the gate throws: log it through the shipped logger; nothing reaches the channel - `inst-ap-failed`
4. [x] - `p1` - Mark tab sync not applying, also after an error - `inst-ap-unmark`
5. [x] - `p1` - **RETURN** nothing - `inst-ap-return`

### Channel Close At Destroy

- [x] `p1` - **ID**: `cpt-frontx-telemetry-algo-tab-sync-close`

The client's destroy calls this after the shipped teardown, at `inst-attach-after-shipped-teardown` of `cpt-frontx-telemetry-algo-connector-delivery-destroy` and before `inst-destroy-flush`, so it is the first of the steps destroy adds. It runs whether or not a teardown hook or the final send threw. The client is destroyed from the moment `destroy()` begins, so the consent gate ignores every call from then on and asks for no announcement.

**Input**: Tab sync in any state

**Output**: Tab sync closed, with no pending announcement

**Steps**:
1. [x] - `p1` - **IF** tab sync is closed, **RETURN** nothing - `inst-cl-check-closed`
2. [x] - `p1` - Mark tab sync closed and forget the pending announcements - `inst-cl-mark`
3. [x] - `p1` - **IF** a channel is open, **TRY** stop listening to it - `inst-cl-stop`
4. [x] - `p1` - **CATCH** a throw from stopping: log it through the shipped logger and go on to the close - `inst-cl-stop-failed`
5. [x] - `p1` - **IF** a channel is open, **TRY** close it - `inst-cl-close`
6. [x] - `p1` - **CATCH** a close that throws: log it through the shipped logger; destroy goes on to the connectors' flush - `inst-cl-close-failed`
7. [x] - `p1` - **RETURN** nothing - `inst-cl-return`

## 4. States (CDSL)

### Tab Sync State Machine

- [x] `p1` - **ID**: `cpt-frontx-telemetry-state-tab-sync-channel`

**States**: not started, open, unavailable, closed

**Initial State**: not started

This machine is for a client with application connectors. A client without them has no tab sync. In a client with application connectors and no consent source, the gate is locked: start does not open tab sync and tab sync drops every announcement, so it stays not started with nothing pending until destroy closes it, as `cpt-frontx-telemetry-algo-consent-source-lock` defines. Closed is terminal. Unavailable lasts for the page load: tab sync does not try the channel again. Two flags sit beside the state and guard the transitions below: posted, which the post-pending step sets, and applying, which `cpt-frontx-telemetry-algo-tab-sync-apply` sets while it runs. When start throws before the channel opens, tab sync stays not started for the page load, since the client is single-use.

**Transitions**:
1. [x] - `p1` - **FROM** not started **TO** not started **WHEN** the consent gate asks for an announcement before start; a pending announcement of that kind is kept, unless the gate is locked - `inst-ch-pending`
2. [x] - `p1` - **FROM** not started **TO** open **WHEN** start creates the channel and listens to it, before the consent gate's start pass - `inst-ch-open`
3. [x] - `p1` - **FROM** not started **TO** unavailable **WHEN** start finds no `BroadcastChannel`, or creating or listening to the channel throws; the pending announcements are dropped and one development notice is shown - `inst-ch-unavailable`
4. [x] - `p1` - **FROM** open **TO** open **WHEN** the gate asks for an announcement and posted is not set; a pending announcement of that kind is kept - `inst-ch-open-open`
5. [x] - `p1` - **FROM** open **TO** open **WHEN** the post-pending step runs after a start pass that returned; the pending announcements are posted and posted is set - `inst-ch-post-pending`
6. [x] - `p1` - **FROM** open **TO** open **WHEN** the post-pending step runs after a start pass that threw; the pending announcements are dropped and posted is set - `inst-ch-drop-pending`
7. [x] - `p1` - **FROM** open **TO** open **WHEN** the gate asks for an announcement, posted is set and applying is not; the message is posted at once - `inst-ch-announce`
8. [x] - `p1` - **FROM** open **TO** open **WHEN** the gate asks for an announcement while applying is set; nothing is posted - `inst-ch-applying`
9. [x] - `p1` - **FROM** open **TO** open **WHEN** a tab message is received; applying is set, the change is handed to the client, and applying is cleared - `inst-ch-receive`
10. [x] - `p1` - **FROM** not started, open or unavailable **TO** closed **WHEN** destroy runs; the pending announcements are dropped, the channel is closed if one is open, and nothing is posted or applied afterwards - `inst-ch-close`

## 5. Definitions of Done

Unit tests use two stand-ins from the package's test helpers. The browser-storage stand-in is the one the identifier-storage tests use. The `BroadcastChannel` stand-in sits beside it, and links several clients that share one browser-storage stand-in. It delivers a message to every other instance of the same name and never to the poster, by calling each instance's `message` listener with an event whose `data` is the posted value. It delivers only outside any client call, as a browser does in a later task: at once when the test's call returns, or held per receiving instance and delivered as a separate step. An instance that is closed loses its held messages and receives nothing more, as in a browser. It records every construction, listener, post and close, can be absent from the environment, and can be made to throw from its constructor, its listener attachment, its post or its close. A test can also post from an instance of its own, as a script on the origin would. Tests on the tab sync module itself use a client stand-in, and read the tab sync state through an internal accessor that is not part of the public API.

### Only In A Client With Application Connectors

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-only-with-connectors`

A client without application connectors **MUST NOT** build tab sync, construct a channel or post anything, and **MUST** behave as shipped. A client with application connectors **MUST NOT** construct a channel or post anything before start. The channel is opened only in a client that also has a consent source: `cpt-frontx-telemetry-dod-consent-source-missing` defines that a client with application connectors and no consent source constructs no channel and posts nothing.

**Verification**: A unit test builds a client with only the collector, starts it, records, calls `setConsent` and `resetIdentity()`, and records again. It asserts the stand-in saw no construction, and that the records and the browser-storage content equal those of the same run with no `BroadcastChannel` in the environment. A test builds a client with a connector, calls `setConsent` and `resetIdentity()` before start, and asserts no construction and no post until start.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-open`
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-state-tab-sync-channel`
- `cpt-frontx-telemetry-flow-tab-sync-lifecycle`

**Touches**:
- Entities: `Tab message`

### The Channel Name

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-channel-name`

Tab sync **MUST** name the channel with the shipped key builder from the scope `tab_sync` and the configured storage prefix. Clients with the same prefix **MUST** hear each other, and clients with different prefixes **MUST NOT**.

**Verification**: Unit tests start a client with no prefix and one with the prefix `shop`, and assert the names `telemetry_tab_sync` and `telemetry_shop_tab_sync`. A test links two clients with the prefix `a` and one with `b`, resets in one `a` client, and asserts that only the other `a` client applies the reset.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-open`

**Touches**:
- Entities: `Tab message`

### The Channel Opens Before The Store Reads

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-open-before-store`

Start **MUST** construct the channel and listen to it after dispatch opens and before the consent gate's start pass, so before the identifier store first reads browser storage.

**Verification**: A unit test gives a spy on dispatch's open, the channel stand-in and the browser-storage stand-in one shared call log. It starts a client granted with a stored pair, and asserts the order: dispatch opens, the channel is constructed and listened to, then the first storage call.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-open`
- `cpt-frontx-telemetry-flow-tab-sync-lifecycle`

**Touches**:
- Entities: `Tab message`, `Identifier storage mode`

### A Message Carries Its Kind Only

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-message-shape`

Every posted message **MUST** be an object with exactly one field, `kind`. It **MUST NOT** carry a consent state, an identity, a pair or an identifier of the message.

**Verification**: A unit test identifies the user, grants, records, denies and resets in one client, with the stand-in recording every posted value. It asserts each value has exactly the field `kind`, with `'consent'` or `'reset'`, and that no string anywhere in any value equals the user identifier, a session or device identifier the client stamped, or any of the three consent states.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-announce`

**Touches**:
- Entities: `Tab message`

### Own Consent Calls Are Announced

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-announce-consent`

After the pending announcements are posted, every valid `setConsent` call the application makes while tab sync is not applying a received change **MUST** post one consent message, also when it leaves the effective state the same, after the identifier store has acted and before the change reaches a connector. A value that is not a consent state **MUST NOT** be announced. A call after destroy **MUST NOT** be announced.

**Verification**: Unit tests give the channel stand-in, the storage stand-in and a connector's consent handler one call log, and start a client. After a grant, the log shows the store's writes, then the post, then the connector's consent change. After a denial, it shows the removals, then the post, then the consent change. Two `setConsent('denied')` calls post two messages, and an invalid value posts none. A call after destroy, and a call from a destroy hook, post nothing.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-algo-consent-gate-consent-change`
- `cpt-frontx-telemetry-flow-tab-sync-consent-change`

**Touches**:
- Entities: `Tab message`, `TelemetryConsentState`

### Own Resets Are Announced

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-announce-reset`

After the pending announcements are posted, every `resetIdentity()` call made while tab sync is not applying a received change **MUST** post one reset message after the identifier store has replaced the pair and before a cleared identity change reaches a connector. A call after destroy **MUST NOT** be announced.

**Verification**: Unit tests give the stand-ins and a connector's identity handler one call log, reset a granted client, and assert the log shows the store's writes of the new pair, then the post, then the cleared identity change. They reset an unknown client and a denied client, and assert the log shows the store's removal of both keys, then the post, and no identity change at the connector. They destroy the client, reset, and assert no post.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-algo-consent-gate-identity-reset`
- `cpt-frontx-telemetry-flow-tab-sync-reset`

**Touches**:
- Entities: `Tab message`, `Session`

### Pending Announcements

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-pending`

Announcements asked for before the pending ones are posted, before start or during the consent gate's start pass, **MUST** be posted right after the start pass, one per kind, in the order the first of each kind was asked for, and nothing **MUST** be posted before then. They **MUST** be dropped, and none posted, when the start pass throws, when a connector destroys the client during start, and when the channel cannot be opened.

**Verification**: Unit tests call `resetIdentity()`, `setConsent('granted')` and `resetIdentity()` before start, and assert one reset message and then one consent message, both after the store's first storage call at start and before the page-lifecycle listeners are installed. A test has a connector's consent handler call `setConsent` during the start pass and asserts it joins the pending consent message, with nothing posted before the pending ones. A test calls `setConsent` and then `resetIdentity()` before start and asserts the consent message comes first. A test makes the post throw for the first pending kind and asserts one logger call and that the second kind is still posted. Tests call both kinds before start and then, in turn: make the start pass throw, by having a connector's consent handler call `resetIdentity()` during the start pass with `crypto.randomUUID` stubbed to throw, and assert no post and that `start()` throws that same error; have a connector destroy the client in its consent handler during the start pass; and make the channel unavailable. Each asserts no post.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-algo-tab-sync-post-pending`
- `cpt-frontx-telemetry-algo-tab-sync-open`
- `cpt-frontx-telemetry-algo-tab-sync-close`
- `cpt-frontx-telemetry-flow-tab-sync-lifecycle`

**Touches**:
- Entities: `Tab message`

### A Received Change Is Not Announced Again

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-no-echo`

A change a client applies because of a message from another tab **MUST NOT** be announced. A call a connector handler makes while that change is applied **MUST** take effect in its own tab and **MUST NOT** be announced. Messages never loop between tabs because of these two rules.

**Verification**: A unit test links three started clients, resets in the first, delivers every message until none is pending, and asserts exactly one reset message was posted in total and that the second and third clients posted nothing. A test gives a granted second client a connector whose identity handler calls `resetIdentity()` and then `setConsent('denied')` when it receives a cleared identity change. It resets in the first client, delivers, and asserts that the second client applied both calls, with a pair other than the one the received reset made and its consent denied, and that it posted nothing. A unit test on the tab sync module with a client stand-in delivers a consent message and asserts the client was told once and tab sync posted nothing. That a state the client applies from the consent source is not announced is tested end to end by `cpt-frontx-telemetry-dod-consent-source-other-tab`.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-apply`
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-algo-consent-gate-identity-reset`
- `cpt-frontx-telemetry-algo-consent-gate-consent-change`

**Touches**:
- Entities: `Tab message`

### Each Tab Applies A Received Reset Itself

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-received-reset`

On a reset message, the client **MUST** clear its identity and have the identifier store replace the pair through the consent gate's identity reset, as a call to `resetIdentity()` does, without announcing it. Each tab **MUST** make its own new pair. When the last tab to apply the reset is in browser storage, the stored pair **MUST** be its pair, the other tabs in browser storage **MUST** take up its session on their next session read, and each tab **MUST** keep its own device identifier in memory. A tab in memory that applies the reset **MUST** remove both keys. A throw from the gate while a received reset is applied **MUST** be caught and logged by tab sync. A tab whose page is running **MUST** apply the reset within one second of the call that made it, the limit the DESIGN fixes; a tab whose page the browser has suspended applies it when the browser next runs the page.

**Verification**: The package's browser end-to-end test opens two pages in one browser context, resets in the first and asserts that the second applies the reset within one second and then stamps a new pair. Unit tests link two granted clients that have identified the user, hold delivery, reset in the first, advance the fake clock one second and deliver to the second. They assert that the second's next records carry no `context_user_id` and a pair that neither client stamped before the reset, and that its connector received a cleared identity change. They assert browser storage holds the second client's pair, that the first client's next record carries the second's session and its own device identifier, and that a client started granted on the same storage afterwards carries the second's device identifier. A test delivers to two receiving clients without advancing the clock and asserts all three clients end on the stored session. With the second client unknown, its connector receives no identity change until a grant passes a cleared one. With it denied, nothing is passed and both keys are removed; the first client's next refresh writes its session again, and no device identifier is stored, as the limit on a reset reaching a tab without a grant says. A test makes the receiving gate throw while it applies the reset and asserts one logger call and no throw out of the stand-in's delivery.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-apply`
- `cpt-frontx-telemetry-algo-tab-sync-receive`
- `cpt-frontx-telemetry-algo-consent-gate-identity-reset`
- `cpt-frontx-telemetry-flow-tab-sync-reset`

**Touches**:
- Entities: `Session`, `Record`, `Tab message`

### A Received Consent Message Goes To The Client

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-received-consent`

On a consent message, tab sync **MUST** tell the client once per message received. What the client then does is defined by `cpt-frontx-telemetry-dod-consent-source-other-tab`. A client with no consent source opens no channel, so no consent message reaches it, as `cpt-frontx-telemetry-dod-consent-source-missing` defines.

**Verification**: A unit test on the tab sync module with a client stand-in delivers three consent messages and asserts three hand-offs. The client tests of what a client does with a consent message, and of a client with no consent source, belong to `cpt-frontx-telemetry-dod-consent-source-other-tab` and `cpt-frontx-telemetry-dod-consent-source-missing`.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-apply`
- `cpt-frontx-telemetry-flow-tab-sync-consent-change`

**Touches**:
- Entities: `Tab message`, `TelemetryConsentState`

### Anything Else On The Channel Is Ignored

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-ignores-other`

A value that is not a tab message **MUST** be ignored: no hand-off, nothing logged or shown. A tab message with fields besides `kind` **MUST** be applied, and those fields **MUST NOT** be read.

**Verification**: Unit tests on the tab sync module call its listener with events whose `data` is, in turn: null, a number, a string, an array, an object without `kind`, an object whose `kind` is another string, and one whose `kind` is a number. For each they assert no hand-off, no logger call and no development notice. A test delivers a reset message with an extra field defined by a getter that counts its reads, and asserts one hand-off and no read. A test fires a `messageerror` event on the stand-in and asserts nothing happens.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-check-message`
- `cpt-frontx-telemetry-algo-tab-sync-receive`

**Touches**:
- Entities: `Tab message`

### A Forged Message

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-forged`

A reset message a script posts **MUST** be applied like one from another tab. A consent message a script posts **MUST** only be handed to the client, which reads the application's own answer through its consent source, as `cpt-frontx-telemetry-dod-consent-source-other-tab` defines.

**Verification**: Unit tests link two started clients with consent sources that read one shared stored answer, which holds unknown. The first has `unsetCountsAsGranted` on, so it is granted, and the second is unknown; both are identified. They post a reset message from the test's own instance and assert that both clients' next records carry no `context_user_id` and a pair neither stamped before, that the granted client's connector received a cleared identity change and the unknown one's none. They post a consent message and assert that each client read its source once, that neither client's connector received anything and that each client's records follow its own state. A unit test on the tab sync module with a client stand-in asserts the consent message is handed to the client once.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-apply`
- `cpt-frontx-telemetry-flow-tab-sync-forged-message`

**Touches**:
- Entities: `Tab message`

### No Channel, Or A Channel That Fails

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-no-channel`

With no `BroadcastChannel` in the environment, a constructor that throws, or a listener that cannot be attached, the client **MUST** start without an error, **MUST** apply its own changes in its own tab, and **MUST** show one development notice in the development build and none in the production build. When the listener cannot be attached, the created channel **MUST** be closed. A post that throws **MUST** be logged through the shipped logger and **MUST NOT** reach the gate or the application. A close that throws **MUST** be logged, and destroy **MUST** go on.

**Verification**: Unit tests remove the stand-in from the environment, then make its constructor throw, then make its listener attachment throw, and for each start a development-build client and a production-build client. They assert start returns, the development build shows one notice and the production build none, `setConsent` and `resetIdentity()` still act in the client and reach its connector, and, for the listener case, the stand-in recorded a close. A test makes the post throw and asserts one logger call per failed post, a normal return from `setConsent` and `resetIdentity()`, and the change at the client's connector. A test makes the listener attachment and then the close of that same channel throw, and asserts one logger call, for the close, and one development notice. A test makes the close throw at destroy and asserts one logger call and that every connector was still flushed and shut down; a test makes stopping the listener throw and asserts one logger call and that the close still ran.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-open`
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-algo-tab-sync-close`

**Constraints**: `cpt-frontx-telemetry-constraint-browser-runtime`

**Touches**:
- Entities: `Tab message`

### Nothing After Destroy

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-destroy`

Destroy **MUST** close the channel after the shipped teardown, including the events manager's teardown and its final send, and before any connector is asked to flush or shut down. Stopping the listener and closing the channel **MUST** each get one try. After destroy begins, nothing **MUST** be announced, and a call of the listener **MUST** do nothing.

**Verification**: A unit test gives the stand-in, a destroy hook, a spy on the events manager's teardown and a connector's flush and shutdown handlers one event log, destroys the client, and asserts the order: the destroy hook, the events manager's teardown, the close, the flush request, the shutdown request. Tests call `setConsent` and `resetIdentity()` from a destroy hook and after destroy and assert no post. Since a browser delivers nothing to a closed channel, a test calls the listener the stand-in captured directly, after destroy, with an event whose `data` is a reset message, and asserts the client's connector receives nothing and the storage stand-in records no call.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-close`
- `cpt-frontx-telemetry-algo-tab-sync-receive`
- `cpt-frontx-telemetry-flow-tab-sync-lifecycle`

**Touches**:
- Entities: `Tab message`

### Every Ordering Across Tabs Keeps The Three Promises

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-ordering`

Tab sync and the tabs' identifier stores **MUST** keep three promises in every ordering of the tabs' events, within the limits of section 1.1 named here: a change in flight, a tab closed or destroyed before a message reaches it, and a reset reaching a tab without a grant.
- Once a reset message, posted by a tab or forged, has been delivered to a started tab, that tab never again stamps a device identifier that existed when the reset was made, nor a session identifier that existed then and started strictly before the moment the tab applied the reset. A session that started in that same millisecond is taken under the reset rule, as the change-in-flight limit says.
- While at least one tab is started and every started tab's effective state is not granted, browser storage holds neither key. The exception is a pair left behind: by a tab destroyed while its effective state was granted, or, with storage seeded, by an earlier page load. The exception lasts until a started tab removes both keys, which it does when it starts not granted, when it calls `setConsent` and its effective state is not granted afterwards, when it applies a consent message and its effective state is not granted afterwards, and when it applies a reset, its own or from a message, while not granted. The promise is checked after every event, whether or not a message is pending. Every tab in this test has a consent source that reads one shared stored answer, as `cpt-frontx-telemetry-dod-consent-source-ordering` defines, so a tab's state comes from its own application calls, its read at start and the consent messages it applies.
- A forged or malformed message never sets a tab's effective consent state to anything but the one its consent source gives when the tab reads it. A malformed message leads to no connector call and no browser-storage call.

**Verification**: The test drives real clients, each tab a client on one browser-storage stand-in and one channel stand-in with held delivery, under fake timers. Each test client has one connector whose `onRecord`, `onConsentChange` and `onIdentityChange` handlers are spies, so what reaches connectors is observable.

Events. Each tab's events are: start; `setConsent` granted, denied and unknown; `resetIdentity()`; record; destroy; a new client in a destroyed tab, as a page load; and deliver the next pending message to that tab, outside any client call. Consent and reset calls can come before start. The channel's events are a reset message, a consent message and a malformed value, each posted from the test's own instance and pending for every tab with an open channel. An event that cannot apply at its place is left out of a sequence, since that sequence does what the shorter one does: a start of a started tab, a record or a delivery in a tab that is not started, a delivery with nothing pending, a call in a destroyed tab, a new client in a tab that is not destroyed, and a channel event with no open channel. Tab symmetry is used: the first event of a sequence is always the first tab's. A destroyed tab's channel instance is closed, so its held messages are lost and a new client in that tab never receives them.

Parts, each its own test case with its own timeout, as in the identifier-storage ordering test:
- Exhaustive: every sequence of up to 4 events for two tabs and every sequence of up to 3 events for three tabs, with a fixed one-second gap between events and empty storage, once with `unsetCountsAsGranted` off and once on. That is in the order of ten thousand sequences for each setting. With three tabs and three events no message is delivered, so this part checks the second promise and the start and pending paths there; the targeted part below covers delivery among three tabs.
- Targeted: three started tabs, one reset in the first, and its message delivered to the second and third in both orders, with every combination of gaps of 0 ms and 1 ms between the reset and the two deliveries, then a record in each tab; once with the third tab granting before start, so all three are granted, and once with the third tab making no consent call before start, so it starts under the shared stored answer. A zero-millisecond case for the first promise: a tab makes a session through expiry at time t, another tab resets at t, and the message is delivered at t, so the same-millisecond exception is exercised. A zero-millisecond case for the second promise: a granted tab is destroyed and another tab starts not granted in the same millisecond.
- Random walk: 300 seeded walks of 24 events, for two tabs and for three. Each gap is drawn from 0 ms, 1 ms, one second, one minute and one second more than the session duration, as the identifier-storage ordering test does, so session expiry is exercised. The walk runs with empty storage and with a stored device identifier and a valid session, each with `unsetCountsAsGranted` off and on, one test case for each tab count and setting.

The first promise's oracle:
- The test keeps every session and device identifier made by any client or present in browser storage, as the identifier-storage ordering test does. Its `crypto.randomUUID` spy records each identifier with the fake clock's time at minting, which is the start time of a session made then. The seeded session's start time comes from its stored record.
- When a tab calls `resetIdentity()` after start, the test takes, at the call's entry and before the store makes the new pair, the set of identifiers that exist then, with each session's start time. It links that set to the reset message the stand-in records for that post.
- For resets called before start, which the tab posts as one pending announcement, the set is taken at the last such call. For a forged reset, it is taken when the test posts it.
- On delivery, the receiving tab's forbidden set grows by that set, less the sessions that started in the millisecond the tab applies the reset or later. The forbidden set applies to that tab from delivery until it is destroyed; a new client in that tab, a page load, starts with none.

The test checks the first promise on every record, the second after every event, and the third on every forged or malformed event and every delivery of a consent message, through the connector spies. The check that a consent change in one tab takes effect in the others is stated in `cpt-frontx-telemetry-dod-consent-source-ordering`. A broken promise fails the test and prints the ordering.

**Implements**:
- `cpt-frontx-telemetry-algo-tab-sync-receive`
- `cpt-frontx-telemetry-algo-tab-sync-apply`
- `cpt-frontx-telemetry-algo-tab-sync-announce`
- `cpt-frontx-telemetry-algo-tab-sync-post-pending`
- `cpt-frontx-telemetry-algo-tab-sync-check-message`
- `cpt-frontx-telemetry-algo-tab-sync-close`

**Touches**:
- Entities: `Session`, `Record`, `Identifier storage mode`, `Tab message`

### The Package's Tests And Artifact Checks Pass

- [x] `p1` - **ID**: `cpt-frontx-telemetry-dod-tab-sync-checks-pass`

The package's tests **MUST** keep passing, and `cfs validate` **MUST** report no error.

**Verification**: The package's test run passes in full, and `cfs validate` reports 0 errors.

**Touches**:
- Entities: `Record`

## 6. Acceptance Criteria

- [x] A client without application connectors has no tab sync and behaves as shipped; a client with them constructs no channel before start.
- [x] The channel's name comes from the shipped key builder with the scope `tab_sync` and the storage prefix, and clients with different prefixes do not hear each other.
- [x] The channel opens at start after dispatch opens and before the consent gate's start pass.
- [x] A posted message carries its kind and nothing else.
- [x] Every valid own `setConsent` call and every own `resetIdentity()` made while no received change is being applied is announced after the identifier store has acted and before the change reaches a connector; nothing is announced after destroy.
- [x] Announcements asked for before start or during the start pass are posted once per kind right after the start pass, and dropped when the consent gate throws while it takes the result of the consent source read at start or the start pass throws, with the same error reaching the caller, the client is destroyed during start or the channel cannot be opened.
- [x] A received change is never announced again, and a call a connector handler makes while it is applied takes effect in its own tab and is not announced.
- [x] A reset message makes the receiving tab clear its identity and make its own new pair through the consent gate's identity reset. When the last tab to apply it is in browser storage, the other tabs in browser storage end on its stored session; a tab in memory removes both keys.
- [x] A throw from the gate while a received reset is applied is caught and logged by tab sync and does not reach the channel.
- [x] A consent message is handed to the client, which reads the consent source as the consent-source feature defines.
- [x] Anything on the channel that is not a tab message is ignored, and fields besides `kind` are never read.
- [x] A forged reset message is applied like a real one, and a forged consent message only makes the client read the application's own answer.
- [x] When the channel cannot be opened, the client starts, its own changes act in its own tab, and the development build shows one notice; failed posts and closes are logged.
- [x] Destroy closes the channel first among the steps it adds, and nothing is applied afterwards.
- [x] The ordering test finds no ordering that breaks the three promises.
- [x] The package's tests pass and `cfs validate` reports no error.
