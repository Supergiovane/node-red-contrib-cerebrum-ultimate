# Changelog

## 1.0.13 - January 2027

- **KNX devices of the ETS project**: when the KNX Ultimate gateway (8.6.0 or later) has an imported `.knxproj` file, Cerebrum knows the physical devices too. Every telegram in the KNX log now records the device that sent it and the devices linked to its group address, with their rooms, so you can ask "which button switched on the kitchen light?". Up to 5 devices are written per telegram; telegrams logged earlier are not changed.
- The ETS catalog used by the chat, by `knx_catalog` and by `knx_history` (MCP server) includes the devices: physical address, name, room, manufacturer, product, communication object and flags. You can also search by device name.
- Node settings: the header now says **Cerebrum Ultimate** and links the video playlist about AI and Cerebrum. Before, it still had the title and the videos of KNX Ultimate.

## 1.0.12 - 2026-12-04

- **ETS Access**: until you save a selection, every group address of the ETS catalog is enabled (readable and writable), including addresses added to ETS later. Before, nothing was exposed until you selected the addresses and pressed **Done**, so a new Cerebrum node showed no KNX devices to its chat and MCP clients. A saved selection is unchanged.
- MCP server, `home_list_states` works better with local models (LM Studio and similar): `all`, `*` or `tutti` as query list everything instead of searching that word; area names ignore case, spaces and underscores, and an area that does not exist is searched in the labels; an empty result explains why and lists the areas and sources to retry with. Every MCP tool now accepts numbers and booleans sent as text and `null` for arguments it does not use.
- MCP server: with a KNX gateway configured, `knx_catalog` and `knx_write` are published from the start, even while the ETS catalog is still loading after Node-RED starts; until it is ready they answer to retry in a minute. MCP clients read the tool list once, when they connect: a client connected right after a restart (LM Studio, for example) kept a list without the KNX tools and could not operate KNX devices.
- MCP server: `integrations_list` now lists KNX too, as built into Cerebrum, with the tools to use for it (`knx_catalog`, `knx_write`, `knx_history`). Before, a model that looked for KNX among the integrations did not find it and tried to operate KNX lights with `integration_write`.
- MCP server: when `integration_write` receives an unknown `providerId` (models often invent one for KNX, such as `KNX-System`), the error lists the valid providerIds and explains that KNX is operated with `knx_catalog` and then `knx_write`.
- MCP server, `knx_write` also accepts the exact ETS name of the object as `destination` (for example `Luce sala tecnica`), for clients such as LM Studio that show the model only tool names and parameters. A name that is not exact, or shared by more than one object, sends nothing: the error lists the candidates with their group addresses. Read-only and security objects are still refused.
- Fix **Compatible nodes detected** staying empty on a Cerebrum node just added to a flow, even with KNX Ultimate installed and a gateway already configured. Cerebrum asked Node-RED for the installed packages through an API that Node-RED does not give to nodes, so it never found any: it now reads them from Node-RED's own node registry. The same fix makes installed `-ultimate` packages visible again to the AI inventory, to JavaScript routines and to the migration backup.

## 1.0.11 - 2026-11-30

- **ETS Access** (the group addresses Cerebrum may use) has moved from the web page to the node settings: **Cerebrum (BETA)** tab, inside **KNX Ultimate** under **Compatible nodes detected**. Search, select, mark read-only and press **Done** to save. The saved selection is unchanged.
- Fix messages written by the node editor (compatible-node status, AI Education, model lists…) that always appeared in English: they now follow the editor language.

## 1.0.10 - 2026-11-30

- The MCP server settings now have their own **MCP server** tab in the node editor, after **AI assistant**.
- **Device control** is now on by default in new Cerebrum nodes, so MCP clients can operate KNX and the integrations right away; clients still ask you to approve each command, and alarms, locks, doors and gates are still refused. Existing nodes keep the tool groups already saved.
- MCP clients get a specific description of the Home Assistant read operations (`list-entities`, `read-entity`, `list-services`) instead of the generic one, and the arguments of the standard `write-entity` operation are now described.

## 1.0.9 - 2026-11-28

- New **Device control** in the MCP server, off by default. When you tick it, MCP clients can operate the house. `knx_write` writes the KNX group addresses that ETS Access leaves writable, after checking the value against the address's DPT; the command leaves on the KNX output, as in chat. `integration_write` runs the write operations that integrations declare. Today these are switching Home Assistant lights, switches and input_booleans, and TTS Ultimate announcements. Alarms, locks, doors, gates and security integrations are always refused. Clients ask the user to approve every command. At most 30 commands per minute, and each one is recorded in the operations log. See the [MCP server guide](https://www.maxsupervibe.com/docs/cerebrum-ultimate/).
- `integrations_list` shows each integration's write operations and their arguments when Device control is on.
- The integration contract supports write operations declared by Node-RED packages: `effect: 'write'` with a JSON schema. Cerebrum validates the arguments against the schema and calls the provider with a confirmed `authorization`.
- Boolean Logic Ultimate and TTS Ultimate now publish their nodes to Cerebrum.

## 1.0.8 - 2026-11-27

- New **MCP server**: Cerebrum can publish your home to Claude Desktop, Claude Code and other MCP clients at `/cerebrum/mcp` on Node-RED's HTTP server. It is off by default, requires an access token generated in the node settings and is read-only: device states across integrations, the KNX ETS catalog and telegram history, and connected integrations by default; household memory, JavaScript routines and cameras on request. Only KNX group addresses selected in ETS Access are visible, and every call is recorded in the operations log. See the [MCP server guide](https://www.maxsupervibe.com/docs/cerebrum-ultimate/).
- Integration operations can now carry a `title` and a `description`, which MCP clients show to their model. The standard operations have descriptions; a provider can describe them in its own words but cannot change their method, effect or safeguards. Existing integrations keep working unchanged.
- New `nodes/utils/cerebrumIntegration.js`: a dependency-free helper that other Node-RED packages copy to publish their devices to Cerebrum, read-only. Hue, Matter, Alarm, SIA, Hikvision, AlfaSinapsi and UniFi Ultimate use it; their states reach Cerebrum's chat, history, JavaScript routines and the MCP server.
- **Documentation:** README and documentation links now point to www.maxsupervibe.com.

## 1.0.7 - 2026-11-25

- Fix the editor's **flow generator** and **test plan generator**, which failed with "LLM calls are allowed only during a user chat…". These requests come from the user through the editor, so they are now authorized as user chat, as the function generator already was.

## 1.0.6 - 2026-11-03

- Anthropic: when the API rejects the conversation's structured-output schema as too large ("The compiled grammar is too large"), retry once without `output_config.format` and use the prompt-guided JSON reply, as other cloud providers already do. The rejection is remembered for that endpoint and model while the node runs.

## 1.0.5 - 2026-11-03

- Fix saving **ETS Access** in the Web page when the saved selection contains group addresses that are no longer in the gateway's ETS catalog. They were hidden from the list but still sent, so every save was rejected. The page now lists them in a notice and removes them on the next save; save errors appear next to the Save button instead of below the list.
- Recognize the context windows of current Claude models (1M tokens; 200K for Claude Haiku 4.5), including dated snapshots. Previously every Claude model fell back to an 8K budget unless **Maximum managed context (KB)** was set, so requests could fail with "Cerebrum context budget exhausted (8192 tokens)" before anything was sent.
- New Anthropic nodes default to `claude-opus-5-5`. Provider default URLs and models are defined once in the runtime and shared with the node editor; existing nodes keep their selected model.
- Reuse an unchanged KNX bus summary across consecutive reasoning steps for up to five seconds instead of rebuilding it for every step.
- Build provider request bodies (Ollama, Anthropic, OpenAI Responses, OpenAI-compatible/LM Studio) in a separate, unit-tested module. Requests are unchanged.
- Remove code for retired features that was no longer reachable: the AI Education compiler, the autonomous world-model engine and its runtime, comfort goals, behavior-pattern learning, legacy scheduled-task execution and unused GA role helpers. Validators for legacy autonomy checkpoints and observation journals remain, so old files still back up, restore and display.
- Restore the missing 1.0.2 changelog entry and describe the LM Studio changes released in 1.0.3.

## 1.0.4 - 2026-09-26

- Use native tool calls and ordinary final text for local LM Studio/Ollama chat, with a compact JSON fallback for models that explicitly reject tools. Retain the existing action validation, shared archive and clarification boundaries.
- Reduce local prompts, retrieve raw history on demand, and budget text/tool definitions separately from the persistent archive. Local chat defaults to reasoning off; explicit reasoning selections remain honored, including LM Studio `none`.
- Preserve streamed tool calls, reject incomplete/malformed calls before effects, and add an isolated opt-in LAN benchmark.

## 1.0.3 - 2026-09-26

- LM Studio now loads models with an automatic 8K context when no window is selected, retrying once at 4K if LM Studio reports insufficient resources. An explicitly selected window is honored and reported without repeated loads.
- Fall back to the LM Studio v0 model catalog when v1 is temporarily unavailable, and ignore embedding models in the model list.
- Local providers use the selected local context window only; the **Maximum managed context (KB)** field applies to cloud providers and is hidden for LM Studio/Ollama.

## 1.0.2 - 2026-09-26

- Place the AI provider endpoint directly below the provider selector in the node editor.
- Check each AI-authored JavaScript routine callback in QuickJS before saving it, so errors such as an unavailable `Intl` global can be corrected before activation.

## 1.0.1 - 2026-09-18

- Compare incoming household reports with the archive as it stood before receipt, so a new report is not presented as its own prior occurrence. Keep it immediately available to subsequent chats.
- Show receipt and assessment failures for household reports in the Operations view.

## 1.0.0 - 2026-09-18

- Keep submitted household reports available to Web and Telegram chat directly from the shared archive, including pending assessments and reports no longer in recent conversation. Distinguish reported faults from verified recovery when answering household status questions.
- Simplify node help in all six languages around everyday chat use.

## 0.4.1 — 2026-09-18

- Cerebrum now accepts inbound standard msg, even if a telegram adapter is selected. Seee html help.

## 0.4.0 — 2026-09-14

- Recover empty or incomplete chat replies and show clearer error messages.
- Improve scheduling reliability while keeping the timer lightweight.

## 0.3.8 — 2026-09-11

- Focus Cerebrum on user-requested JavaScript routines: remove active habit inference, behavioral episode consolidation, autonomous goals/research, periodic LLM reviews and automatic AI Education compilation. Prepare startup notifications locally without calling the model. Preserve current device data, requested routines and legacy backup files; old interval settings remain inactive after restart/restore.
- Add conversational routine clarification with a local no-action boundary, retain the request and answers across turns/restarts, and simplify the Web navigation to conversation, routines, saved instructions, device data and activity.
- Apply changed shared-history retention after a partial deploy even when only a follower restarts, and recheck policy changes during a running compaction. Retain stable archive IDs, current knowledge and per-node daily-file policies. Cover shortened/increased retention, concurrent policy changes and observation/episode expiry with regression tests; correct the documented maintenance cadence.
- Remove repeated instructions from the conversation log and duplicate device-state views. Keep complete editable memory, historical observations and legacy records in advanced file tools; align the neural map, sidebar and section contents with the request-driven workflow.

## 0.3.7 — 2026-09-10

- Avoid repeated full shared-archive scans when no records have expired, using an advisory timestamp checkpoint that is updated during appends and saved after retention checks and clean shutdown. Missing or stale checkpoints fall back to the validating scan; configured retention and evidence references are preserved. Added regression coverage for restart reuse, backdated appends, concurrent writes and checkpoint failures.
- Space derived home-memory Markdown saves from 10 to 60 seconds to reduce normalization and disk writes during live traffic. Raw events and observations remain immediately archived; explicit saves and shutdown persistence retain their existing behavior.
- Add a read-only Linux memory diagnostic and document live VM measurements, including reclaimable file cache, historical duplicate records and a 47% reduction in disk writes across comparable six-minute traffic windows. See [CPU and memory measurements](docs/cpu-performance.md).

## 0.3.6 — 2026-09-09

- Reduce snapshot/chat memory spikes by reading KNX, adapter and operation history in 64 KiB chunks instead of loading whole daily files and splitting them into arrays. Preserve full-range aggregate counts and select top counts without duplicating the complete counter table. Encode camera bytes as Base64 only in the sidebar HTTP response; Telegram/Node-RED still receive the original binary image. Added snapshot-request measurements and regression coverage for history boundaries, totals and image delivery.
- Bound live dashboard caches during ingestion, including graph correlations (500), rate series (300) and anomaly summaries (120). Previously graph/rate limits only ran when reading the dashboard, allowing background KNX traffic to retain large amounts of RAM. Expire stale graph/rate/history data on the local state tick, while preserving raw archives, observations and learned memory. Added an integration regression with the dashboard closed and RAM measurements to the ingestion benchmark.
- Relax background work: derived memory checkpoints every 10 seconds, state checks and AI Education polling every 30 seconds, gateway status polling every 5 seconds only when a gateway exists, and adapter-registry fallback checks every 60 seconds. Remove suspended legacy scheduler/proactive timers. Raw events remain immediately archived, saves keep their first deadline and flush at shutdown, and JavaScript automations retain their own deadline scheduler. See [CPU and memory measurements](docs/cpu-performance.md).

## 0.3.4 — 2026-09-09

- Reduced CPU use during live integration traffic: update only the affected home-memory collection and state/entity records, avoid repeated whole-registry normalization, and stop observation correlation scans at the time-window boundary. Preserve state freshness, raw archives, evidence links, learning and device permissions. Added regression coverage and a synthetic ingestion benchmark; see [CPU measurements](docs/cpu-performance.md).

## 0.3.3 — 2026-09-09

- Added a versioned, integration-neutral runtime capability contract with sanitized health, readiness and supported-operation snapshots for RED, KNX, Home Assistant, UniFi/camera and third-party adapters. Capability discovery does not grant device authority.
- Added persistent deterministic episodes derived from evidence-linked observations across integrations, plus non-destructive links between compatible habit and behaviour-pattern views.
- Added process-local capability leadership so Cerebrum nodes sharing household memory keep ingesting locally while avoiding duplicate periodic autonomous reasoning.
- Added vendor-neutral recorded-camera queries and exact event snapshots. Cerebrum can iteratively page normalized historical evidence, select an exact event and return its recorded JPEG without exposing provider credentials or substituting a live image; UniFi Protect supplies the operations through its selected runtime provider.
- Made UniFi Protect source-owned and live-only inside Cerebrum: unsolicited Protect output is ignored before generic observation/chat processing, camera events remain available to transient watches and local automations, historical pages are queried on demand, and raw payloads, event pages and JPEG bytes are excluded from Cerebrum archives, prompt-debug files and backups.

## 0.2.2 — 2026-09-09

- Added **Cerebrum Function (BETA)**, based on the official Node-RED Function editor and runtime, preserving lifecycle code, outputs, contexts, timers, async messaging, timeouts, the Function library and external modules. Included upstream attribution and Apache-2.0 license.
- Added prompt-based JavaScript generation and revision using the Cerebrum selected in **Setup**, with automatic selection and authorized ETS catalog inclusion. Show an animated wait icon while hiding the request/example fields; preview only proposed code and use light green/red apply/discard buttons. Applying opens the corresponding code tab. Protect edits made during generation and archive complete authoring turns.
- Added the read-only `cerebrum` API and Monaco/Ace completion for authorized KNX addresses, DPTs, observed integration states and saved automation metadata/source, including expanded editors. Local data reads require no model calls and follow current access configuration and redeployments.
- Added usage instructions, an importable example, generation/data/editor regression checks and Function runtime compatibility coverage for Node-RED 3 and 5.

## 0.2.1 — 2026-09-08

- Added configurable history retention under **AI Assistant**, defaulting to **30 days**, with no explanatory panel. Shared memory and daily KNX, adapter and operation archives are cleaned periodically; retained record references, saved instructions, learned habits and backup compatibility are preserved.

- Replaced Learning, Memory, Goals, Web Research and Operations detail cards with read-only textareas: one complete record per line with date/time and text. Removed expandable JSON/details, explanatory panels and list filters; world-model pages load into a single list. File editing and backups remain available.

- Simplified the JavaScript automations page: the title now leads directly to the toolbar, with explanatory text and compilation/review summaries removed. File controls and the source editor remain available.

- Added **History updates to LLM** in the node editor: **Only during user chat** is the default, including existing flows without the setting; **During chat and at an interval** additionally permits history and comfort reviews every **1–10080 minutes (up to seven days)**. Explicit `assistant.run` calls in active JavaScript functions remain independently authorized.
- Restricted model access to the authorized request and its tool follow-ups. An open Web page or saved Telegram session does not authorize background calls, and concurrent background work cannot borrow a chat's permission. Local observation, raw archives, learning and deterministic JavaScript functions continue without model calls.
- Made periodic reviews wait for their first interval and persist each attempt across restarts. Due reviews wait during active chat; missed intervals are not replayed and failures do not trigger immediate retries.
- Added full-period aggregate counts and bounded historical evidence to chat/review context while retaining the complete local archive. The interval controls when analysis starts; useful tool follow-ups may require multiple model calls, so it is not a token or spending cap.
- Deferred AI Education generation and Web UI retries to the next authorized chat or periodic review, with persisted waiting status. Startup notifications are generated locally without testing the model.
- Suspended legacy semantic schedules while retaining them for inspection and cancellation; new scheduled work must use real `.js` functions. Preserved existing device permissions, backup compatibility and pending user-requested camera analysis.

## 0.2.0 — 2026-09-08

- Added persistent **JavaScript automations** authored by Cerebrum from chat or explicit AI Education instructions. The Web UI displays actual functions with editable/downloadable `.js` source, active/paused/error status, last execution, pause/resume and deletion; no bundled sample files.
- Fixed missing `.js` generation after saving AI Education: compilation now runs on save and reconciles existing instructions after startup, with persistent progress/errors and explicit retry in the Web UI. Revision tracking avoids repeated model calls for unchanged instructions.
- Added a bounded QuickJS WebAssembly worker for local schedules and plugin event handlers without LLM calls, with durable memory/timers and existing device permission checks. Local `speak` delivers prepared TTS; scheduled `assistant.run` retrieves fresh weather/research summaries and calls the model only when triggered, using existing sensor reads, Web limits and cancellation checks.
- Archived source revisions and operations, and included JavaScript sources and runtime metadata in ZIP backups; restored functions start paused. Preserved manual edits, user pauses/deletions, revision conflict checks and cancellation of pending work.

## 0.1.5 — 2026-09-07

- Recognize the full 1,050,000-token GPT-5.5/GPT-5.5 Pro context window instead of falling back to 8,192 tokens. Added a free **Maximum managed context (KB)** editor field: zero follows the model maximum automatically, while positive values cap all conversational and autonomous requests without exceeding known or detected physical limits.
- Simplified the Web Learning screen to show learned instructions first, with conversations, observed behaviour and file tools in collapsed details. Memory, Goals, Web Research and Activity now keep primary information visible while filters, collection statistics and complete record details remain expandable.
- Fixed GA selection loss during ZIP migration: preserve flow-based access on the first export, copy current file-backed selections/read-only permissions into portable flows, recover legacy access from the source flow, and refresh the ETS screen after restore. Saved selections survive destination node/gateway changes and restarts, including while the catalog is unavailable.
- Added explicit current KNX capability diagnostics to every conversational pass and context fallback. Distinguishes missing gateways/catalogs, unconfigured or unmatched ETS selections, read-only objects and disabled commands from details awaiting retrieval; newly saved access supersedes older chat unavailability claims.

- Added a shared, append-only household archive for complete Web/Telegram conversations, KNX/integration observations, tool results and context changes, with immediate flush, archive search, record retrieval and full ZIP backup/restore.
- Shared recent conversation and durable memories across channels, migrated available V3 records, and updated the Learning views to native V4.
- Enabled explicitly requested actuator snapshots, kept complete saved values in prompts and retained memory across context retries. Removed fixed ETS/shared-memory/history retrieval-round counts, preserved evidence across Web and routine phases, and merged shared device observations into conversational awareness. Local retrieval uses an iterative, cancellable controller with unchanged-cycle detection; semantic details and world context scale with the model window. Autonomous reasoning can follow multiple local recall/research steps, including pagination, and records full reasoning/recall evidence to the shared archive.

## 0.1.2 — 2026-09-07

- Moved user-managed AI Education from the flow property to a per-node Markdown file, with automatic migration and file saving when pressing Done in the node editor. Cancel discards unsaved edits; save errors keep the editor open.
- Included AI Education in backup validation, restore and rollback, with recovery from older migration flows and preservation of destination instructions when an older backup contains none.

## 0.1.1 — 2026-09-07

- Fixed ZIP backups failing when retained histories exceed 256 MiB. Version 3 stores daily archives as separate ZIP entries, prepares downloads on disk and uses native browser downloads.
- Removed fixed ZIP upload/download and total archive byte limits. Restore stages uploads, decoded archives and rollback copies on disk, preserves integrity checks and keeps previous JSON/ZIP backups importable.

## 0.1.0 — 2026-09-07

- Unified the Web dashboard with the neural-map palette, reorganized navigation and responsive layouts, and made the Neural Map the default opening page while preserving direct links to other sections.
- Simplified the Node-RED editor by removing the redundant Cerebrum Learning panel and using the default Node-RED button colors.
- Removed Setup Doctor from the editor, Web dashboard and backend, including automatic provider probes, while preserving chat onboarding and integration discovery.
- Added direct ZIP backup downloads and ZIP restore, with the complete backup, ready-to-import Node-RED flows, package requirements and migration instructions in one archive. Previous version 1 and 2 JSON backups remain supported.
- Removed the separate flow-extraction button; migration flows are available directly as `cerebrum-flows.json` inside the ZIP. Restoring Cerebrum data remains separate from importing and deploying Node-RED flows.
- Added ZIP integrity and decompression-limit checks, plus regression coverage for damaged archives and complete restoration across node IDs and restarts. Updated translations, documentation and packaged Web assets.

## 0.0.11 — 2026-09-06

- Added autonomous observation, comfort goals and smart-home Web research guided by AI Education.
- Improved persistent memory, backup recovery and model context limits.
- Refreshed the Cerebrum Web pages with readable insights and animated brain navigation.
- Fixed authenticated Web summaries and automatic model endpoint selection.

## 0.0.10 — 2026-09-05

- Adapt OpenAI requests specifically for GPT-6 Astra: omit unsupported sampling/logprob parameters before the first request and map `none`/`minimal` reasoning to `low`, preserving other models and supported effort levels.
- Added version 2 Cerebrum backups with all retained KNX/adapter/operation archives, learning checkpoints and diagnostics, plus portable Node-RED flows, integration credentials, ETS data and package requirements. Cerebrum AI provider keys remain excluded.
- Added checked archive restoration across different node IDs, rollback on write failures, pending-write synchronization and chunked uploads for large backups. Version 1 imports remain supported.
- Added a Web flow-extraction action and migration instructions explaining how to restore node settings and the surrounding integrations.

## 0.0.9 — 2026-09-03

- Added an atomic checkpoint for home routines that are still being learned or awaiting confirmation, preserving every collected sample across Node-RED restarts.
- Kept confirmed, corrected, rejected and paused routines in the normal Web-editable Cerebrum Memory, while clearing their temporary acquisition checkpoint so deleted routines are not restored.
- Isolated memory recovery from unrelated startup archives so a history-loading problem cannot prevent learned routines from being restored.

## 0.0.8 — 2026-09-02

- Clarified the operations timeline with explicit direction badges for LLM/tool KNX commands, autonomous reads, outgoing local-interface telegrams, incoming bus traffic and commands that were never sent.
- Added a dedicated operation-status filter and distinct outcome colors, including green for sent operations and blue for observed events.
- Expanded the README with a prominent privacy notice for cloud AI providers, guidance for keeping data local and clearer wording for optional integrations.

## 0.0.7 — 2026-09-02

- Fixed autonomous KNX state refreshes in Universal mode so every `GroupValue_Read` carries the mandatory `msg.readstatus = true` flag and cannot fall through to a bus write.
- Added **Cerebrum Operations** beside Cerebrum Memory in the Web dashboard. It merges the last three days of KNX telegrams with a persistent audit of LLM requests, structured tools, KNX commands and reads, schedules, camera/TTS/memory actions, autonomous state refreshes, habit learning and proactive notifications.
- Added category totals, search, filters, outcome and duration indicators, expandable technical details, automatic refresh while open, fixed three-day audit retention and credential redaction.

## 0.0.6 — 2026-09-02

- Added a read-only `historyActions` tool that lets the conversational model autonomously query decoded KNX archive records by time range, source/destination, event, DPT and text, then refine the query in a second reasoning pass.
- Added an opt-in privileged local JavaScript tool for the conversational model. Generated synchronous code can inspect the live Node-RED runtime through direct `node` and `RED` access, and its bounded result is returned to the model for the next reasoning pass.
- Added explicit editor and documentation warnings that privileged JavaScript is not a security sandbox and that runtime results are sent to the configured AI provider.

## 0.0.5 — 2026-09-01

- Fixed Cerebrum web dashboard links under the Home Assistant add-on by preserving the dynamic Ingress prefix instead of routing requests to the Home Assistant root.

## 0.0.4 — 2026-09-01

- Added the branded Max Supervibe README, Cerebrum artwork, npm badges and a concise first-time-user guide.
- Added 15 safe, importable Node-RED example flows covering conversations, memory, schedules, Web intelligence, Home Assistant, Telegram, TTS and supervised KNX workflows.
- Expanded npm discovery metadata with AI, LLM, local AI, semantic memory, tool calling, human-in-the-loop and intelligent-automation keywords.

## 0.0.1 — 2026-09-01

- Extracted Cerebrum into the standalone `node-red-contrib-cerebrum-ultimate` package and introduced the new `cerebrumUltimate` node type.
- Made KNX Ultimate optional; Cerebrum starts and learns from other integrations without a KNX gateway, while reusing ETS/DPT metadata when a gateway is selected.
- Added an independent bounded storage root under `cerebrumultimatestorage`, with no migration from legacy assistant files.
- Added direct Home Assistant communication through Cerebrum output 6 and `ha-api`, Home Assistant add-on and round-trip detection, HUE/Matter/flow discovery, and a public adapter registry for third-party packages.
- Preserved supervised habit learning, read-only KNX enforcement, model-tested startup notification with `msg.boot = true`, autonomous tiered state refresh, complete Cerebrum import/export and dual readable/editor memory views.
- Hardened adapter, provider, timer, storage and output boundaries so integration failures cannot propagate as uncaught Node-RED exceptions.
- Unified optional integrations under **Compatible nodes detected**: KNX Ultimate and UniFi Protect now use native config-node selection/creation, while HUE, Matter, Home Assistant, TTS Ultimate and registered adapters report whether they are detected and active in chat. Each Cerebrum instance exposes only its selected UniFi Protect controller.
- Removed the remaining legacy product names from public text, translations, generated assets and internal standalone identifiers. Chat-adapter resources, memory headers, backup formats, utility modules, UI selectors, downloadable filenames and tests now use Cerebrum-native names; the initial `0.0.x` release intentionally provides no legacy format migration.
