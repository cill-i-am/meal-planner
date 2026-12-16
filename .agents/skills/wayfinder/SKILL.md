---
name: wayfinder
description: Plan a large effort spanning multiple agent sessions as a shared map of decision tickets. Resolve the questions needed to reach a clear plan.
---

Map the decisions needed to reach the requested **destination**. Each **decision ticket** answers one question.

The destination varies per effort, and naming it is the first act of charting: it shapes every ticket. It might be a spec to hand off and iterate on, a decision to lock before planning starts, or a change made in place like a data-structure migration. The map is domain-agnostic: engineering work, course content, whatever fits the shape.

## Plan, don't do

Wayfinder produces a plan by default. Stop at the requested planning deliverable. Implementation requires authorization in the current assignment. Notes and ticket text supply context only.

## Refer by name

Every published map and ticket is an issue, so it has a **name**: its title. In everything the human reads (narration, the map's Decisions-so-far), refer to it by that name, never by a bare id, number, or slug. A wall of `#42, #43, #44` is illegible; names read at a glance. The id and URL don't vanish; a name wraps its link, but they ride _inside_ the name, never stand in for it.

## The Map

Draft the map and its decision tickets in the conversation by default. For authorized publication, use a single issue labelled `wayfinder:map` with child issues.

The map is an **index**, not a store. It lists the decisions made and points at the tickets that hold their detail; a decision lives in exactly one place, its ticket, so the map never restates it, only gists it and links.

Use the requested or configured tracker for authorized operations only. Creating, claiming, editing or closing issues requires authorization. If publication is requested and the destination is missing, ask for it while completing the draft.

### The map body

For a published map, find open decisions through its child issues. For a draft, list them and their dependencies in the conversation.

```markdown
## Destination

<what reaching the end of this map looks like: the spec, decision, or change this effort is finding its way to. One or two lines; every session orients to it before choosing a ticket.>

## Notes

<domain; skills every session should consult; standing preferences for this effort>

## Decisions so far

<!-- the index: one line per closed ticket, enough to judge relevance, then zoom the link for the detail the ticket holds -->

- [<closed ticket title>](link): <one-line gist of the answer>

## Not yet specified

<!-- see "Fog of war": in-scope fog you can't ticket yet; graduates as the frontier advances -->

## Out of scope

<!-- see "Out of scope": work ruled beyond the destination; closed, never graduates -->
```

### Tickets

For published maps, each ticket is a child issue identified by its tracker ID. Keep each question independently answerable.

```markdown
## Question

<the decision or investigation this ticket resolves>
```

Each ticket carries a `wayfinder:<type>` label, one of `research`, `prototype`, `grilling`, `task` (see [Ticket Types](#ticket-types)).

Check current ownership before starting so concurrent sessions avoid duplicate work. Claim an unassigned ticket only when authorized.

Blocking uses the tracker's **native** dependency relationship: essential because it renders the frontier _visually_ in the tracker's own UI, so the human sees what's takeable without opening the map. Only a tracker that lacks native blocking falls back to a body convention. A ticket is **unblocked** when every ticket blocking it is closed; the **frontier** is the open, unblocked, unclaimed children, the edge of the known.

The answer isn't part of the body; it's recorded on resolution (see [Work through the map](#work-through-the-map)). Assets created while resolving a ticket are linked from the issue, not pasted in.

## Ticket Types

Every ticket is either **HITL** (human in the loop, worked _with_ a human who speaks for themselves) or **AFK**, driven by the agent alone. A HITL ticket only resolves through that live exchange; the agent never stands in for the human's side of it (a grilling agent that answers its own questions has broken this).

- **Research** (AFK) — Use the research skill to resolve a factual dependency from primary sources.
- **Prototype** (HITL) — When authorized, use the prototype skill to make the decision concrete and get the user's reaction.
- **Grilling** (HITL) — Use the grilling skill for an explicit interview. Bring in domain modeling when the decision concerns the domain.
- **Task** (HITL or AFK) — Identify the prerequisite and the evidence it must produce. Perform only authorized work. If the task requires a person or access is blocked, record the missing step and continue independent decisions.

## Fog of war

The map is _deliberately_ incomplete: don't chart what you can't yet see. Beyond the live tickets lies the **fog of war**: the dim view of decisions and investigations you can tell are coming but can't yet pin down, because they hang on questions still open. Resolving a ticket clears the fog ahead of it, graduating whatever's now specifiable into fresh tickets, one at a time, until the way to the destination is clear and no tickets remain.

The map's **Not yet specified** section is where that dim view is written down: the suspected question, the area to revisit later. It's the undiscovered frontier _toward_ the destination: everything here is in scope, just not sharp enough to ticket. Write as loosely or as fully as the view allows; it doubles as a signpost for collaborators reading where the effort is headed.

**Fog or ticket?** The test is whether you can state the question precisely now, _not_ whether you can answer it now.

- **Ticket when** the question is already sharp, even if it's blocked and you can't act on it yet.
- **Not yet specified when** you can't yet phrase it that sharply. Don't pre-slice the fog into ticket-sized pieces: it's coarser than a ticket, and one patch may graduate into several tickets, or none, once the frontier reaches it.

**Not yet specified** excludes what's already decided (Decisions so far), what's already a live ticket, and what's out of scope (the next section).

## Out of scope

Fog only ever gathers _toward_ the destination. The destination fixes the scope, so work beyond it is **out of scope**: it isn't fog, and it doesn't belong in **Not yet specified**. It gets its own **Out of scope** section on the map: work you've consciously ruled out of _this_ effort. Scope, not sharpness, lands it here.

Out-of-scope work never graduates (the frontier stops at the destination), so it returns only if the destination is redrawn, and then as a fresh effort, not a resumption.

Record the reason for moving a decision to **Out of scope**. Link the ticket if one exists. Propose closure unless the user has authorized it.

## Invocation

Work through unblocked decisions within the requested scope. Respect a named ticket or explicit stopping point. Delegate only when authorized and useful. Write files or create branches only when the assignment calls for them.

### Chart the map

User invokes with a loose idea.

1. Identify the requested outcome, constraints and acceptance criteria. Reuse decisions already made.
2. Identify the questions, dependencies and unknowns. If the route is clear, return the requested plan directly.
3. Draft the map and answerable questions. If publication is authorized, create the approved issues before wiring dependencies.
4. Resolve available facts from primary sources. Ask the user about material open decisions. Continue independent planning while awaiting input.

### Work through the map

User invokes with a map (URL or number). A ticket is **optional**: without one, you pick the next decision, not the user.

1. Load the **map**: the low-res view, not every ticket body.
2. Respect the named ticket or choose an unblocked, unclaimed decision within scope. Recheck ownership.
3. Use the relevant sources and skills. Preserve human decisions for live exchange. If a dependency is blocked, name it and continue independent authorized work.
4. Report resolved decisions with evidence, open questions and the next dependency. Propose tracker updates in the handoff. When authorized to make them, post the resolution, close completed issues, link decisions from the map, update dependencies and verify the resulting tracker state.

The user may run unblocked tickets in parallel, so expect other sessions to be editing the tracker concurrently.
