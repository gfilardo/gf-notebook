---
id: when-architectural-objections-become-negotiable
title: "When architectural objections become negotiable"
author: "Giovanni Filardo"
slug: when-architectural-objections-become-negotiable
date: "2026-12-09"
description: "Organizations often change only when the cost of not changing becomes visible. What the contrasting reception of GraphQL and MCP reveals about enterprise architecture decisions."
tags:
  - architecture
  - API_design
  - AI
  - GraphQL
  - MCP
draft: false
featured: true
---

After years of building and reviewing APIs with REST, SOAP, and gRPC over Protocol Buffers, seeing the Model Context Protocol settle on JSON-RPC 2.0 over HTTP caught my attention—not because the protocol is exotic, but because its wire shape felt immediately familiar.

A remote MCP server over HTTP receives JSON-RPC 2.0 requests as `POST` calls to a single endpoint. First there is the single endpoint; then there is the envelope, with the meaningful operation—a method such as `tools/call`, a tool name, and its arguments—tucked inside the request body.

Anyone who has worked inside a large enterprise or a FinTech environment has seen that shape before. It is, in outline, the exact shape that stopped GraphQL in review after review.

Yet the organizational response could hardly be more different. The same architectural objections that produced a flat *"no"* for GraphQL produce a *"how do we do it?"* for MCP. The reason is not that MCP is easier or safer to operate. Two structural forces shift the balance: the cost of *not* adopting MCP is visible and immediate—*"without it, we're out of AI"*—while the cost of *not* adopting GraphQL stays buried in day-to-day coordination; and internal teams could push back on their own frontends in a way they cannot push back on external AI clients.

To be clear about what this essay is and is not: it is neither an argument for GraphQL nor an argument against MCP. Every architectural style is a trade-off, and GraphQL should not replace REST everywhere. The observation is narrower: in the specific situations where GraphQL genuinely fitted—several frontends drawing on the same underlying data with different field needs—it repeatedly ran into resistance. This is an essay about how organizations make technical decisions, not about which protocol is better.

## Where GraphQL fitted—and the cost nobody counted

When an API serves a single consumer with stable payloads, REST is hard to beat. The friction starts when several channels—web, mobile, partner portals, internal tools—read from the same domain model and each needs a slightly different slice of it.

Anyone who has worked on enterprise systems where consumers sit on different channels from the API provider has seen this pattern play out: two channels need the same resource with a single field difference between them, and GraphQL is off the table. Writing the code is trivial. The expensive part is agreeing on how to express that difference in REST. Over weeks of back-and-forth—often stretching to roughly a month—the same four options tend to surface:

1. **Let the client request the fields it wants**, via an explicit field-selection parameter.
2. **Expose a variant per field**, returning two different representations of the same field.
3. **Introduce a generic querying mechanism** on top of the REST endpoint.
4. **Have the client pass its channel identifier**, and let the backend decide what to return.

Option 4 is architecturally wrong: the backend ends up coupled to the frontend's rendering logic, and every new channel variation leaks further into service code. And yet reasonable teams often end up choosing it—and it is easy to see why. It requires the smallest immediate change to the REST contract: no custom query syntax to invent, validate, and secure; no schema proliferation to govern; no risk of opening an ad hoc projection mechanism that could later be abused. Under delivery pressure, it is the fastest and most contained way out of the deadlock.

What looks like a contained shortcut, however, turns into permanent coupling, accompanied by bespoke documentation and ongoing maintenance spent reinventing a narrow slice of field selection—the exact capability GraphQL provides as a standard through resolvers.

Put a conservative number on that invisible bill. Five engineers and architects across provider and consumer teams spending four hours a week over a month of meetings, design reviews, comment threads, and follow-up documentation adds up to 80 hours—**ten person-days** of senior engineering time. At typical European enterprise rates in 2026, that is roughly **€7,000 to €8,000** spent negotiating a single field difference—before counting the ongoing maintenance of the workaround. Multiply that by a handful of similar compromises over a year, and the figure stops looking small. Yet none of it shows up on a balance sheet. Nobody logs it as architectural debt. It dissolves into ordinary sprint velocity.

## Two gateways, two reactions

In the environments I worked in, resistance to GraphQL rarely came from the business. Business stakeholders were largely indifferent to how frontends fetched data. The resistance came from internal technical teams—API governance, security, and platform engineering—driven by unfamiliarity and by an existing ecosystem built around REST.

That reflex is not unique to GraphQL. On another large project, I designed a command-style API—the only non-RESTful one inside an otherwise resource-based REST enterprise. The use case clearly warranted commands rather than CRUD resources, and the API went on to be widely successful—yet it still met initial resistance simply because it departed from the house style.

With GraphQL, the objections were real, not invented. A single endpoint obscures the operation from gateways keyed on URL paths and HTTP verbs. A `200 OK` response can still carry partial errors in its body, complicating dashboards and alerts built around HTTP status codes. Authorization moves inward to fields and objects that a perimeter proxy does not understand. Open-ended queries introduce cost and depth risks that demand dedicated controls.

Real objections, however, can still be selectively applied—and they often serve as a convenient way to avoid changing established habits.

This is not an abstract pattern—it is one that comes up repeatedly in conversations with architects working across other companies. Not in every large enterprise, certainly, yet across FinTech and regulated industries it is familiar enough. Take a common topology with two separate API gateways: an external gateway for internet-facing clients, and an internal gateway for service-to-service traffic.

External traffic passes through an edge gateway enforcing coarse-grained authorization: given a token's claims, it allows or blocks a specific API operation paired with a specific HTTP verb. When GraphQL is proposed in that setup, the reaction that comes up again and again is immediate and dismissive: *"it's a mess, everything is POST to the same endpoint."* Rarely does the discussion get as far as evaluating persisted operations exposed via paths or headers, or pairing the gateway with a complementary policy layer. The single endpoint alone is enough to close the conversation.

Internal traffic passes through a separate internal gateway—the natural home for enterprise MCP servers. Every request is still a `POST` to a single endpoint, carrying the operation inside a JSON-RPC envelope. Yet across those same conversations, the single-endpoint concern rarely stops the initiative.

It is tempting to wave that contrast away by pointing out that one gateway sits at the external perimeter and the other sits inside the network. In a zero-trust architecture, that distinction does not excuse weaker controls: internal APIs require the same authentication, authorization, and policy rigor as external ones—arguably more so when the internal caller is an agent capable of chaining actions across core services. The threat vectors differ in kind, not in whether operation-level enforcement matters. Yet for GraphQL the single endpoint ends the discussion, while for MCP it becomes an engineering requirement to work through.

```mermaid#wide Same transport shape, opposite organizational posture.
flowchart LR
    G["GraphQL<br/>POST /graphql + operation in body"] --> EG["External gateway"]
    EG --> NO["'Everything goes through one endpoint.'"]

    M["Remote MCP over HTTP<br/>POST /mcp + JSON-RPC in body"] --> IG["Internal gateway"]
    IG --> HOW["'What does the gateway need to see?'"]
```

Nor can the difference be explained away by claiming that gateways fundamentally changed in the years between GraphQL and MCP. Gateways are the same kind of intermediary today as they were then. In fact, the MCP specification itself confirms that the single-endpoint problem did not vanish: the [2026-07-28 revision of MCP's Streamable HTTP transport](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture) requires clients to send `Mcp-Method` on every request and `Mcp-Name` on tool, resource, and prompt calls—and requires servers to reject requests whose headers disagree with the body—specifically so gateways and proxies can route, meter, and enforce policy without parsing JSON payloads.

A skeptical reviewer can fairly point out that those headers give a gateway something concrete to inspect, changing the proposal on the table. That concession is worth granting—because it sharpens the more revealing question: those headers were engineered *after* organizations decided to make MCP work, whereas when GraphQL came up, did reviews even get as far as evaluating persisted operations exposed through URL paths or headers? One review ended at the first objection; the other proceeded long enough for the objection to be engineered away.

## Why the same objections land differently

Two structural factors explain most of this divergence.

### Asymmetry of visible costs

The main thread is which costs an organization can see. Over-fetching, ad hoc query-string filters, channel switches baked into backend services, and weeks of coordination over minor payload variations are real inefficiencies, yet they are hard to put a number on. Because nobody sees them as a line item, organizations absorb them quietly for years.

The cost of *not* adopting MCP is visible to everyone. AI sits at the top of the executive agenda, and refusing to integrate carries an unmistakable perceived penalty: fall behind, or sit out the platform shift entirely.

In large organizations, **market pressure amplifies this asymmetry**. Perception and shareholder expectations turn hesitation into a visible strategic risk. Yet market pressure is an amplifier, not a separate cause. Smaller, more technically driven companies—such as FinTechs—tend to make architectural choices on technical grounds with far less board-level theater, and many of them still resisted GraphQL because of unfamiliarity and tooling friction. The underlying cost asymmetry holds even without market pressure.

### Who controls the client

The second factor is leverage over the consumer. With MCP, the API style is fixed externally by the specification and by the AI clients speaking it. Internal teams—even deeply technical ones—barely pause to debate whether JSON-RPC is their preferred transport. It arrives as a given.

With GraphQL, the client lived inside a web or mobile frontend that internal teams could influence. Because platform, API, and security teams sat across the table from the consumers, they had the leverage to say *"keep using REST"*—and they used it to slow adoption down.

## Answering the skeptic

A fair objection to this comparison is that GraphQL and MCP are not substitutes, and comparing their reception risks flattening genuine technical differences. That restraint is necessary.

**MCP is not "GraphQL for AI."** GraphQL lets a client compose arbitrary queries across a typed data graph. MCP exposes a curated set of capabilities—tools, resources, and prompts—to an agent. They solve different problems and carry different operational profiles.

A more common pushback is that **MCP passed because it is "just a wrapper" over existing REST APIs**. That argument breaks down quickly in an enterprise architecture. An MCP tool might sit in front of a REST service, a CLI command, or a SOAP operation on an enterprise service bus—it is still an API, and it still has to be secured. It also has to propagate the caller's identity and context faithfully to whatever sits behind it. Where enterprise APIs already sit behind an internal API gateway, the MCP server sits behind that same gateway. Wrapping an existing service does not shrink the security work; it adds another layer that must be authenticated, authorized, audited, and governed.

Nor is MCP inherently safer or easier to secure than GraphQL. An honest comparison cuts both ways: GraphQL allows authorization down to individual fields, which creates real complexity in resolvers, schema governance, and query-cost limits. MCP reasons per tool, which is coarser—but introduces risks GraphQL never had to contemplate: autonomous agents taking actions with real downstream side effects, and prompt injection turning untrusted data into unintended tool calls. GraphQL is more complex in granularity; MCP is riskier in consequences. Neither is easier to secure.

::: wide
| Dimension | GraphQL | MCP (over HTTP) |
| :--- | :--- | :--- |
| **Wire shape** | Single endpoint (`POST /graphql`); query or mutation inside the body. | Single endpoint (`POST /mcp`); JSON-RPC method and tool call inside the body. |
| **Intermediary friction** | Gateway cannot inspect operation from URL and verb alone. | Same body-hiding problem, mitigated via `Mcp-Method` and `Mcp-Name` headers. |
| **Errors in the response body** | HTTP `200 OK` can carry partial data alongside an `errors` array; status codes alone miss failures. | Errors surface at HTTP, in a JSON-RPC `error` object, or inside a tool result (`isError`); `200 OK` does not guarantee success. |
| **Security trade-off** | Complex granularity: field-level authorization, query depth, and cost control. | High consequence: coarser per-tool policy, acting agents, and prompt injection. |
| **Who sets the client contract** | Internal frontend teams—open to pushback from platform and API teams. | External standard and AI clients—treated as a given. |
| **Cost of not adopting** | Hidden in over-fetching, ad hoc parameters, and weeks of coordination. | Visible and immediate strategic risk. |
| **Typical review posture** | *"No—this does not fit our model."* | *"How do we make this safe to run?"* |
:::

Wider industry signals point in the same direction. GraphQL is far from dead when an organization chooses to commit to it: Shopify moved its [REST Admin API to legacy status](https://shopify.dev/docs/api/admin-rest) in October 2024 and required new public apps to use its GraphQL Admin API from April 2025. Meanwhile, Postman's [State of the API](https://www.postman.com/state-of-api/) reporting shows MCP moving rapidly into production—23.8% of respondents in 2026—even while only 24.8% report having dedicated security controls for AI agents. Organizations are not waiting for MCP to become easy or risk-free; they are deciding to work through the controls along the way.

## Rigor did not disappear—the posture did

None of this means that engineering discipline suddenly vanished for AI. In a large enterprise, MCP does not sail through architecture review. Security teams scrutinize identity propagation, tool scoping, audit trails, and blast radius with the same seriousness they apply to any other integration.

What changed is not the rigor. It is the willingness to stay in the room and work through the complications. With GraphQL, a real architectural friction became a reason to stop. With MCP, an equally serious set of complications became an engineering backlog to solve.

## Before the next architecture review

Because organizations consistently weigh visible costs over invisible ones, the same observation points to a different discipline depending on where you sit when a technical decision is made.

**If you are the one blocking a proposal**, separate two kinds of objection and write down which one you are making:

1. **A hard constraint:** we cannot operate this safely with any reasonable investment.
2. **A priced constraint:** we could build the controls, but the cost exceeds the value we see today.

A priced constraint is a reasonable judgment, not a failure—but it comes with an expiry date. Recorded honestly, it can be revisited when priorities shift. Left unexamined as *"that pattern doesn't work here,"* it hardens into folklore, right up until the organization rebuilds for the next technology the exact capabilities it once refused to touch.

**If you are the one proposing a change**, remember that technical cleanliness rarely wins against an invisible cost. If ten person-days spent debating workarounds for a single field difference never surface outside engineering threads, nobody holding the budget will see a problem worth solving. Put a number on the cost of inefficiency, or expect the status quo to win by default.

**If you hold the budget**, look at what your teams are already paying in coordination, workarounds, and duplicated effort—not only the line item attached to adopting something new. Funding an explicit architectural review that prices both sides of the trade-off is almost always cheaper than absorbing the invisible bill year after year.

---

Perhaps the most revealing aspect of MCP is not what it introduces architecturally, but what it tells us about the objections raised against earlier technologies. The costs did not necessarily disappear. The perceived value of paying them changed.

## References and further reading

- [Model Context Protocol architecture overview (2026-07-28)](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture) — protocol participants, Streamable HTTP transport, and intermediary headers (`Mcp-Method`, `Mcp-Name`).
- [GraphQL over HTTP specification](https://graphql.github.io/graphql-over-http/) — HTTP transport and status-code semantics for GraphQL responses.
- [Shopify REST Admin API reference](https://shopify.dev/docs/api/admin-rest) — legacy designation (October 2024) and GraphQL Admin API requirement for new public apps (April 2025).
- [Postman State of the API reports](https://www.postman.com/state-of-api/) — annual industry survey data covering REST, GraphQL, MCP production adoption, and agent security controls.

*Sources and specification details checked on December 9th, 2026.*
