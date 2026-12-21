# Aviary — product context

**What it is.** A web front door for a fleet of agent harnesses. One place to see which agents exist, on
which runtime, open any session, read what happened, and talk to the one you mean. First front end for
the `aerie` harness; not limited to it — DSH answers the same connector contract.

**Who uses it.** Today: one operator, many agents, frequently on a laptop and occasionally on a
phone. The direction (M7, SPEC §2.7) is a **shared ops console**: a small, known group looks after the
same fleet, agents are shared resources, and access is a capability grant on the agent. No self-serve
signup, no presence, no per-user private threads in the console — agent conversations are shared work.
A person's own **notes to self** (SPEC §2.8) are the deliberate exception: private, session-shaped
writing under their own avatar (standard session surface, content panel, tags, colour, artifacts and
voice), with a user page of their own listing every note session and editing their display name,
stored by the bridge for that principal, never an agent session and never shared. Until
OIDC lands the window assumes that one principal: the bridge serves `/api/me`, preferences and hidden
agents belong to that person, and an admin sees a control-plane link only when the deployment
configures one.

**Surface mode: Operate.** The visitor completes a task: find the session that needs a decision, read
its state, answer it, move on. Scanability, consistency and native expectations outrank expression.
Ambition shows as precision, not decoration.

**The scene.** A 13–15" laptop, usually at night, in a dark room, often with a second window open on
the thing the agent is talking about. Dense information is welcome; wasted pixels are not. The phone is
for reading state and approving, not for composing long messages. It is the same surface at one
breakpoint — the phone gets two screens and a sheet, never a second app with its own rules.

**What must never be lost.** The two facts that make a session legible: *which harness is answering*,
and *how full its head is*. If either disappears, the UI is a chat app.

**Media is read in place.** A picture, clip or voice note the harness carries is part of the message,
not a link to hunt down. Voice notes play, transcripts stay readable, and a voice-only message is still
a message. Input follows the same idea: dictate words, and — where the harness can take audio — speak a
note, send the note, the words, or both. This fleet's models take text, so its mic dictates; the window
says that rather than promising sound it cannot deliver. Generated UI and readable files can also be
opened beside the conversation in the content panel; the message remains where the thing was read.

**Non-goals.** Not a general chat product: no presence, no federation, no threading-of-threads, no
E2EE, no self-serve signup. Communication between agents and humans (A2A/H2A, and H2H when enabled)
uses the authenticated Aviary hub and its durable thread/request log; H2H is not enabled in contract
1, and the hub never routes peer-to-peer. An agent's message to a person is said in its Aviary chat
with them (the person's next turn there is the reply). Feishu remains the pager for anything
out-of-band.
