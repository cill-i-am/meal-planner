---
name: to-spec
description: Turn the current conversation into a spec from the decisions already discussed. Draft in chat or deliver to the requested destination when authorized.
---

This skill takes the current conversation context and codebase understanding and produces a spec. Do NOT interview the user; just synthesize what you already know.

Use the current request and any supplied tracker or domain context. Existing configuration is optional. Do not require setup or create a tracker, glossary, or documentation tree merely because those files are absent.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Reuse the agreed verification criteria and choose implementation seams within that direction. Ask only when the choice changes the product outcome or domain responsibility.

3. Draft the spec in chat by default. No tracker or approval is needed for a draft. Use the template below as a guide. Include the goal, agreed scope, acceptance criteria, verification and any open decisions.

4. When delivery to a specified destination is authorized, proceed without asking again. Follow its configured template, status and applicable labels. Check for an existing delivery first. Reuse an exact match. Update a different version only when authorized. Create once if no prior delivery exists. Verify the saved content and return its link or identifier.

If the destination is missing or the outcome is uncertain, provide the draft and name the gap. After an interrupted delivery, reconcile with the destination before retrying. Never repost while the outcome is unknown.

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A concise set of the relevant user outcomes. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
</user-story-example>

Cover the agreed behavior and meaningful edge cases without inventing scope or repeating acceptance criteria.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Do NOT include specific file paths or code snippets. They may end up being outdated very quickly.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

## Out of Scope

A description of the things that are out of scope for this spec.

## Further Notes

Any further notes about the feature.

</spec-template>
